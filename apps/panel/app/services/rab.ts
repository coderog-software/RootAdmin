import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { Transform, type TransformCallback } from 'node:stream'

/**
 * The RootAdmin backup format "RAB1", the same as the agent writes
 * (agent/internal/backup/crypt.go), so either side can read the other's files:
 *
 *   "RAB1" | salt (16) | chunk...
 *   chunk = header (uint32 BE: plaintext length, top bit set on the last chunk)
 *           | AES-256-GCM ciphertext | tag (16)
 *
 * The file key is HKDF-SHA256(master, salt, "rootadmin-backup-v1"); the nonce
 * is the chunk counter and the header is authenticated, so chunks cannot be
 * reordered, dropped or cut off without the decryption failing.
 */

const MAGIC = Buffer.from('RAB1')
const SALT = 16
const CHUNK = 64 * 1024
const LAST = 0x80000000
const TAG = 16
const INFO = 'rootadmin-backup-v1'

export const DAMAGED = 'backup is damaged, was cut short, or the key is wrong'

function fileKey(master: Buffer, salt: Buffer) {
  if (master.length !== 32) throw new Error('backup key must be 32 bytes')
  return Buffer.from(hkdfSync('sha256', master, salt, INFO, 32))
}

function nonce(n: number) {
  const b = Buffer.alloc(12)
  b.writeBigUInt64BE(BigInt(n), 4)
  return b
}

/** Encrypts a stream into RAB1. */
export class RabEncrypt extends Transform {
  #key: Buffer
  #n = 0
  #pending: Buffer[] = []
  #size = 0

  constructor(master: Buffer) {
    super()
    const salt = randomBytes(SALT)
    this.#key = fileKey(master, salt)
    this.push(Buffer.concat([MAGIC, salt]))
  }

  #seal(plain: Buffer, last: boolean) {
    const hdr = Buffer.alloc(4)
    hdr.writeUInt32BE((plain.length | (last ? LAST : 0)) >>> 0)
    const c = createCipheriv('aes-256-gcm', this.#key, nonce(this.#n++))
    c.setAAD(hdr)
    this.push(Buffer.concat([hdr, c.update(plain), c.final(), c.getAuthTag()]))
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.#pending.push(chunk)
    this.#size += chunk.length
    // Keep at least one byte back: the last chunk must carry the flag.
    if (this.#size > CHUNK) {
      let buf = Buffer.concat(this.#pending)
      while (buf.length > CHUNK) {
        this.#seal(buf.subarray(0, CHUNK), false)
        buf = buf.subarray(CHUNK)
      }
      this.#pending = [buf]
      this.#size = buf.length
    }
    cb()
  }

  _flush(cb: TransformCallback) {
    this.#seal(Buffer.concat(this.#pending), true)
    cb()
  }
}

/** Decrypts a RAB1 stream; fails on any damage, truncation or trailing data. */
export class RabDecrypt extends Transform {
  #master: Buffer
  #key: Buffer | null = null
  #buf: Buffer = Buffer.alloc(0)
  #n = 0
  #done = false

  constructor(master: Buffer) {
    super()
    this.#master = master
  }

  _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    try {
      if (this.#done) throw new Error(DAMAGED)
      this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk
      if (!this.#key) {
        if (this.#buf.length < MAGIC.length + SALT) return cb()
        if (!this.#buf.subarray(0, 4).equals(MAGIC)) throw new Error('not a RootAdmin backup file')
        this.#key = fileKey(this.#master, this.#buf.subarray(4, 4 + SALT))
        this.#buf = this.#buf.subarray(4 + SALT)
      }
      while (this.#buf.length >= 4) {
        if (this.#done) throw new Error(DAMAGED)
        const hdr = this.#buf.readUInt32BE(0)
        const size = (hdr & ~LAST) >>> 0
        if (size > CHUNK) throw new Error(DAMAGED)
        if (this.#buf.length < 4 + size + TAG) break
        const d = createDecipheriv('aes-256-gcm', this.#key, nonce(this.#n++))
        d.setAAD(this.#buf.subarray(0, 4))
        d.setAuthTag(this.#buf.subarray(4 + size, 4 + size + TAG))
        let plain: Buffer
        try {
          plain = Buffer.concat([d.update(this.#buf.subarray(4, 4 + size)), d.final()])
        } catch {
          throw new Error(DAMAGED)
        }
        this.push(plain)
        this.#buf = this.#buf.subarray(4 + size + TAG)
        if ((hdr & LAST) !== 0) this.#done = true
      }
      if (this.#done && this.#buf.length) throw new Error(DAMAGED)
      cb()
    } catch (error) {
      cb(error as Error)
    }
  }

  _flush(cb: TransformCallback) {
    cb(this.#done ? null : new Error(DAMAGED))
  }
}
