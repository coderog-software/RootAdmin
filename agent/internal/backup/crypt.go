// Package backup dumps add-on databases, encrypts the stream and stores it
// on S3-compatible storage or on this server's disk, and restores it
// (module M12). Every backup is encrypted before it leaves the agent.
package backup

import (
	"bufio"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

// File format (version 1):
//
//	"RAB1" | salt (16 bytes) | chunk...
//	chunk = uint32 big-endian header | AES-256-GCM ciphertext (+16-byte tag)
//
// The header holds the plaintext length (at most chunkSize) with the top bit
// set on the last chunk. The nonce is the chunk number, and the header is
// authenticated as additional data, so chunks cannot be reordered, dropped
// or cut off without decryption failing. The key is HKDF-SHA256 of the
// target's 32-byte key and the per-file salt.
const (
	magic     = "RAB1"
	saltSize  = 16
	chunkSize = 64 * 1024
	lastFlag  = 1 << 31
	hkdfInfo  = "rootadmin-backup-v1"
)

var errCorrupt = errors.New("backup is damaged, was cut short, or the key is wrong")

func fileKey(master, salt []byte) ([]byte, error) {
	if len(master) != 32 {
		return nil, errors.New("backup key must be 32 bytes")
	}
	return hkdf.Key(sha256.New, master, salt, hkdfInfo, 32)
}

func newGCM(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func nonce(n uint64) []byte {
	b := make([]byte, 12)
	binary.BigEndian.PutUint64(b[4:], n)
	return b
}

// Encrypt reads plaintext from r and writes the encrypted file to w.
func Encrypt(w io.Writer, r io.Reader, master []byte) error {
	salt := make([]byte, saltSize)
	if _, err := rand.Read(salt); err != nil {
		return err
	}
	key, err := fileKey(master, salt)
	if err != nil {
		return err
	}
	aead, err := newGCM(key)
	if err != nil {
		return err
	}
	if _, err := w.Write(append([]byte(magic), salt...)); err != nil {
		return err
	}
	br := bufio.NewReaderSize(r, chunkSize)
	buf := make([]byte, chunkSize)
	out := make([]byte, 0, 4+chunkSize+aead.Overhead())
	for n := uint64(0); ; n++ {
		k, err := io.ReadFull(br, buf)
		if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
			return err
		}
		// Last chunk when the source is exhausted (peek avoids an empty extra chunk).
		last := err != nil
		if !last {
			if _, perr := br.Peek(1); perr == io.EOF {
				last = true
			} else if perr != nil {
				return perr
			}
		}
		hdr := uint32(k)
		if last {
			hdr |= lastFlag
		}
		out = binary.BigEndian.AppendUint32(out[:0], hdr)
		out = aead.Seal(out, nonce(n), buf[:k], out[:4])
		if _, err := w.Write(out); err != nil {
			return err
		}
		if last {
			return nil
		}
	}
}

// decrypter streams plaintext out of an encrypted file.
type decrypter struct {
	r    io.Reader
	aead cipher.AEAD
	n    uint64
	buf  []byte
	pend []byte
	done bool
}

// Decrypt returns a reader of the plaintext. It fails at the first damaged
// chunk and reports a cut-off file as an error, never as a clean EOF.
func Decrypt(r io.Reader, master []byte) (io.Reader, error) {
	head := make([]byte, len(magic)+saltSize)
	if _, err := io.ReadFull(r, head); err != nil {
		return nil, errCorrupt
	}
	if string(head[:len(magic)]) != magic {
		return nil, fmt.Errorf("not a RootAdmin backup file")
	}
	key, err := fileKey(master, head[len(magic):])
	if err != nil {
		return nil, err
	}
	aead, err := newGCM(key)
	if err != nil {
		return nil, err
	}
	return &decrypter{r: r, aead: aead, buf: make([]byte, 4+chunkSize+aead.Overhead())}, nil
}

func (d *decrypter) Read(p []byte) (int, error) {
	for len(d.pend) == 0 {
		if d.done {
			return 0, io.EOF
		}
		if _, err := io.ReadFull(d.r, d.buf[:4]); err != nil {
			return 0, errCorrupt
		}
		hdr := binary.BigEndian.Uint32(d.buf[:4])
		size := int(hdr &^ lastFlag)
		if size > chunkSize {
			return 0, errCorrupt
		}
		ct := d.buf[4 : 4+size+d.aead.Overhead()]
		if _, err := io.ReadFull(d.r, ct); err != nil {
			return 0, errCorrupt
		}
		plain, err := d.aead.Open(ct[:0], nonce(d.n), ct, d.buf[:4])
		if err != nil {
			return 0, errCorrupt
		}
		d.n++
		d.pend = plain
		if hdr&lastFlag != 0 {
			d.done = true
			// Anything after the last chunk means the file was tampered with.
			if k, _ := d.r.Read(make([]byte, 1)); k > 0 {
				return 0, errCorrupt
			}
		}
	}
	n := copy(p, d.pend)
	d.pend = d.pend[n:]
	return n, nil
}
