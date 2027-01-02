package traffic

import (
	"bufio"
	"net"
	"net/netip"
	"os"
	"os/user"
	"strconv"
	"strings"
)

// procNet is where Linux lists TCP sockets with the user that owns them.
const procNet = "/proc/net/"

// sender names the user on the other end of a loopback connection (the user
// id if it has no name). ok is false when the kernel does not list it, for
// example because it is closed already.
func sender(conn net.Conn) (name string, ok bool) {
	// The other end's socket has our two addresses the other way round.
	local, err1 := netip.ParseAddrPort(conn.RemoteAddr().String())
	remote, err2 := netip.ParseAddrPort(conn.LocalAddr().String())
	if err1 != nil || err2 != nil {
		return "", false
	}
	for _, table := range []string{"tcp", "tcp6"} {
		uid, found := socketOwner(procNet+table, local, remote)
		if !found {
			continue
		}
		if u, err := user.LookupId(uid); err == nil {
			return u.Username, true
		}
		return uid, true
	}
	return "", false
}

// socketOwner finds the row of a connection by its two ports. Both ends are
// on this machine, so the pair of ports is enough.
func socketOwner(file string, local, remote netip.AddrPort) (uid string, found bool) {
	f, err := os.Open(file)
	if err != nil {
		return "", false
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		c := strings.Fields(sc.Text()) // sl local remote st tx:rx tr:tm retr uid ...
		if len(c) < 8 || !hasPort(c[1], local.Port()) || !hasPort(c[2], remote.Port()) {
			continue
		}
		return c[7], true
	}
	return "", false
}

func hasPort(hexAddr string, port uint16) bool {
	_, p, ok := strings.Cut(hexAddr, ":")
	n, err := strconv.ParseUint(p, 16, 16)
	return ok && err == nil && uint16(n) == port
}
