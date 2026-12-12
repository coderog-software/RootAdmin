//go:build linux || darwin || freebsd

package sysinfo

import (
	"math"
	"syscall"
)

func diskUsage(path string) (totalGB, freeGB float64) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0
	}
	gb := func(blocks uint64) float64 {
		return math.Round(float64(blocks)*float64(st.Bsize)/(1<<30)*10) / 10
	}
	return gb(st.Blocks), gb(st.Bavail)
}
