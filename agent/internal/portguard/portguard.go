// Package portguard keeps a native project off the loopback ports of the
// panel, the agent and other projects (ADR 0042). It attaches a tiny BPF
// program to the cgroup of the service it runs in, which the kernel asks on
// every bind().
//
// systemd's SocketBindDeny does the same, but only where systemd is built
// with BPF_FRAMEWORK: Debian 12 and Ubuntu 22.04 and 24.04 ignore it.
// The program is written out here because the agent uses no libraries.
package portguard

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"github.com/coderog-software/rootadmin/agent/internal/container"
)

// Agent is where the installer puts the agent.
const Agent = "/usr/local/bin/rootadmin-agent"

// Reserved are the port ranges a project may not listen on, its own aside.
var Reserved = [][2]uint16{
	{2019, 2026},                           // Caddy's old admin port, the agent, the mail server
	{3333, 3333},                           // the panel
	{container.MinPort, container.MaxPort}, // copies of projects
}

// ExecStartPre is the unit setting that guards a service before its program
// starts. "+" runs it as root outside the service's sandbox. "-" lets the
// app start where the kernel refuses BPF (some containers) and after going
// back to an agent without this command. port 0 means no port of its own.
func ExecStartPre(port int) string {
	return fmt.Sprintf("ExecStartPre=-+%s port-guard %d", Agent, port)
}

// insn is struct bpf_insn: opcode, registers (dst | src<<4), jump offset, constant.
type insn struct {
	op, regs uint8
	off      int16
	imm      int32
}

// program allows a bind unless its port is reserved and not own.
func program(own uint16) []insn {
	const (
		loadWord = 0x61 // r = *(u32 *)(r + off)
		toBE     = 0xdc // the port arrives in network order
		jeq      = 0x15
		jlt      = 0xa5
		jgt      = 0x25
		mov      = 0xb7
		exit     = 0x95
		userPort = 24 // offsetof(struct bpf_sock_addr, user_port)
	)
	p := []insn{
		{op: loadWord, regs: 2 | 1<<4, off: userPort},
		{op: toBE, regs: 2, imm: 16},
	}
	if own != 0 {
		// To "allow", filled in below.
		p = append(p, insn{op: jeq, regs: 2, imm: int32(own)})
	}
	for _, r := range Reserved {
		p = append(p,
			insn{op: jlt, regs: 2, off: 2, imm: int32(r[0])},
			insn{op: jgt, regs: 2, off: 1, imm: int32(r[1])},
			insn{op: 0x05}) // to "deny", filled in below
	}
	allow := len(p)
	p = append(p, insn{op: mov, imm: 1}, insn{op: exit}, insn{op: mov, imm: 0}, insn{op: exit})
	for i := range p {
		if p[i].op == 0x05 {
			p[i].off = int16(allow + 2 - i - 1)
		}
		if p[i].op == jeq {
			p[i].off = int16(allow - i - 1)
		}
	}
	return p
}

// Attach guards the cgroup this process runs in. The program stays until
// systemd removes the cgroup, when the service stops.
func Attach(own int) error {
	if own != 0 && (own < container.MinPort || own > container.MaxPort) {
		return fmt.Errorf("port %d is not a project port", own)
	}
	dir, err := ownCgroup()
	if err != nil {
		return err
	}
	return attach(dir, uint16(own))
}

func attach(dir string, own uint16) error {
	cg, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer cg.Close()
	for _, at := range []uint32{8, 9} { // BPF_CGROUP_INET4_BIND, BPF_CGROUP_INET6_BIND
		prog, err := load(program(own), at)
		if err != nil {
			return fmt.Errorf("loading the port guard: %w", err)
		}
		attr := struct{ target, prog, kind, flags uint32 }{uint32(cg.Fd()), uint32(prog), at, 2} // BPF_F_ALLOW_MULTI
		_, err = bpf(8, unsafe.Pointer(&attr), unsafe.Sizeof(attr))                              // BPF_PROG_ATTACH
		_ = syscall.Close(prog)
		if err != nil {
			return fmt.Errorf("attaching the port guard to %s: %w", dir, err)
		}
	}
	return nil
}

func load(p []insn, attachType uint32) (int, error) {
	license := []byte("Apache-2.0\x00")
	// The start of union bpf_attr for BPF_PROG_LOAD.
	attr := struct {
		progType, insnCnt   uint32
		insns, license      uint64
		logLevel, logSize   uint32
		logBuf              uint64
		kernVersion, flags  uint32
		name                [16]byte
		ifindex, attachType uint32
	}{
		progType: 18, // BPF_PROG_TYPE_CGROUP_SOCK_ADDR
		insnCnt:  uint32(len(p)),
		insns:    uint64(uintptr(unsafe.Pointer(&p[0]))),
		license:  uint64(uintptr(unsafe.Pointer(&license[0]))),
		name:     [16]byte{'r', 'a', '_', 'p', 'o', 'r', 't', 's'}, attachType: attachType,
	}
	fd, err := bpf(5, unsafe.Pointer(&attr), unsafe.Sizeof(attr)) // BPF_PROG_LOAD
	runtime.KeepAlive(p)
	runtime.KeepAlive(license)
	return fd, err
}

func bpf(cmd uintptr, attr unsafe.Pointer, size uintptr) (int, error) {
	nr := map[string]uintptr{"amd64": 321, "arm64": 280}[runtime.GOARCH]
	if nr == 0 || binary.NativeEndian.Uint16([]byte{1, 0}) != 1 {
		return -1, errors.New("not supported on this CPU")
	}
	fd, _, errno := syscall.Syscall(nr, cmd, uintptr(attr), size)
	if errno != 0 {
		return -1, errno
	}
	return int(fd), nil
}

func ownCgroup() (string, error) {
	self, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return "", err
	}
	mounts, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return "", err
	}
	return cgroupDir(string(self), string(mounts))
}

// cgroupDir finds the folder of this process's cgroup v2. It refuses
// anything but a service, so that a mistake never limits the whole server.
func cgroupDir(self, mounts string) (string, error) {
	path := ""
	for _, l := range strings.Split(self, "\n") {
		if p, ok := strings.CutPrefix(l, "0::"); ok {
			path = p
		}
	}
	if !strings.HasSuffix(path, ".service") {
		return "", fmt.Errorf("port-guard runs inside a systemd service, not in %q", path)
	}
	for _, l := range strings.Split(mounts, "\n") {
		before, after, ok := strings.Cut(l, " - ")
		f := strings.Fields(before)
		if ok && len(f) > 4 && strings.HasPrefix(after, "cgroup2 ") {
			return filepath.Join(f[4], path), nil
		}
	}
	return "", errors.New("cgroup v2 is not mounted")
}
