package portguard

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
	"testing"
)

// run interprets the few instructions program uses.
func run(t *testing.T, p []insn, port uint16) bool {
	t.Helper()
	var r [3]int64
	for pc := 0; pc < len(p); pc++ {
		i := p[pc]
		d := i.regs & 15
		switch i.op {
		case 0x61:
			r[d] = int64(port>>8 | port<<8)
		case 0xdc:
			v := uint16(r[d])
			r[d] = int64(v>>8 | v<<8)
		case 0x15:
			if r[d] == int64(i.imm) {
				pc += int(i.off)
			}
		case 0xa5:
			if r[d] < int64(i.imm) {
				pc += int(i.off)
			}
		case 0x25:
			if r[d] > int64(i.imm) {
				pc += int(i.off)
			}
		case 0x05:
			pc += int(i.off)
		case 0xb7:
			r[d] = int64(i.imm)
		case 0x95:
			return r[0] == 1
		default:
			t.Fatalf("unknown instruction %x", i.op)
		}
	}
	t.Fatal("ran off the end")
	return false
}

func TestProgram(t *testing.T) {
	for own, cases := range map[uint16]map[uint16]bool{
		20001: {20001: true, 20000: false, 20002: false, 29999: false, 30000: true, 19999: true,
			3333: false, 3332: true, 3334: true, 2018: true, 2019: false, 2022: false, 2023: false, 2025: false, 2027: true, 0: true, 8080: true},
		0: {20001: false, 3333: false, 0: true, 65535: true},
	} {
		for port, want := range cases {
			if got := run(t, program(own), port); got != want {
				t.Errorf("own %d, bind %d: allowed=%v, want %v", own, port, got, want)
			}
		}
	}
}

func TestCgroupDir(t *testing.T) {
	mounts := "30 23 0:26 / /sys/fs/cgroup rw,nosuid shared:4 - cgroup2 cgroup2 rw\n"
	got, err := cgroupDir("0::/system.slice/ra-n-app.service\n", mounts)
	if err != nil || got != "/sys/fs/cgroup/system.slice/ra-n-app.service" {
		t.Fatalf("%q %v", got, err)
	}
	for _, self := range []string{"0::/\n", "0::/system.slice\n", "1:cpu:/x.service\n"} {
		if _, err := cgroupDir(self, mounts); err == nil {
			t.Errorf("%q was accepted", self)
		}
	}
	if _, err := cgroupDir("0::/a.service", "1 1 0:1 / / rw - ext4 /dev/sda rw\n"); err == nil {
		t.Error("no cgroup2 mount was accepted")
	}
}

// TestKernel asks the real kernel, where the tests may (root, cgroup v2).
func TestKernel(t *testing.T) {
	if p := os.Getenv("PORTGUARD_BIND"); p != "" {
		l, err := net.Listen("tcp", p)
		if errors.Is(err, syscall.EPERM) {
			fmt.Print("DENIED")
			os.Exit(0)
		}
		if err == nil {
			l.Close()
			fmt.Print("OK")
		}
		os.Exit(0)
	}
	root := ""
	for _, d := range []string{"/sys/fs/cgroup", "/sys/fs/cgroup/unified"} {
		if _, err := os.Stat(filepath.Join(d, "cgroup.controllers")); err == nil {
			root = d
			break
		}
	}
	dir := filepath.Join(root, "rootadmin-portguard-test-"+strconv.Itoa(os.Getpid()))
	if root == "" || os.Mkdir(dir, 0o755) != nil {
		t.Skip("needs root and cgroup v2")
	}
	defer os.Remove(dir)
	if err := attach(dir, 20001); errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.ENOSYS) {
		t.Skip("this kernel does not allow BPF here")
	} else if err != nil {
		t.Fatal(err)
	}
	cg, err := os.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer cg.Close()
	cases := map[string]string{
		"127.0.0.2:20001": "OK", "127.0.0.2:20002": "DENIED", "127.0.0.2:3333": "DENIED", "127.0.0.2:0": "OK",
	}
	if l, err := net.Listen("tcp", "[::1]:0"); err == nil { // not every machine has IPv6
		l.Close()
		cases["[::1]:20002"] = "DENIED"
		cases["[::]:3333"] = "DENIED"
	}
	for addr, want := range cases {
		cmd := exec.Command(os.Args[0], "-test.run=TestKernel")
		cmd.Env = append(os.Environ(), "PORTGUARD_BIND="+addr)
		cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: int(cg.Fd())}
		out, err := cmd.Output()
		if err != nil || string(out) != want {
			t.Errorf("bind %s: %q %v, want %s", addr, out, err, want)
		}
	}
}
