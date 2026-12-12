//go:build !(linux || darwin || freebsd)

package sysinfo

func diskUsage(string) (float64, float64) { return 0, 0 }
