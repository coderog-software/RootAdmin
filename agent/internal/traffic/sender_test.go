package traffic

import (
	"net"
	"os/user"
	"testing"
)

func TestSenderIsTheOtherEndsUser(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	out, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	in, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	me, err := user.Current()
	if err != nil {
		t.Skip(err)
	}
	if name, ok := sender(in); !ok || name != me.Username {
		t.Fatalf("sender = %q %v, want %q", name, ok, me.Username)
	}
}
