// Package sysinfo collects host facts and metrics from /proc and the OS.
// It reads files only; it never runs commands.
package sysinfo

import (
	"bufio"
	"os"
	"runtime"
	"strconv"
	"strings"
)

// Facts describe the host. They change rarely.
type Facts struct {
	Hostname     string `json:"hostname,omitempty"`
	OS           string `json:"os,omitempty"`
	Arch         string `json:"arch"`
	Kernel       string `json:"kernel,omitempty"`
	AgentVersion string `json:"agentVersion"`
	CPUs         int    `json:"cpus"`
	MemoryMB     int64  `json:"memoryMb,omitempty"`
}

// Metrics are sampled on every heartbeat.
type Metrics struct {
	Load           []float64 `json:"load,omitempty"`
	MemTotalMB     int64     `json:"memTotalMb,omitempty"`
	MemAvailableMB int64     `json:"memAvailableMb,omitempty"`
	DiskTotalGB    float64   `json:"diskTotalGb,omitempty"`
	DiskFreeGB     float64   `json:"diskFreeGb,omitempty"`
	UptimeSeconds  int64     `json:"uptimeSeconds,omitempty"`
}

// Root lets tests point /proc and /etc somewhere else.
var Root = "/"

func read(path string) string {
	b, err := os.ReadFile(Root + strings.TrimPrefix(path, "/"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// CollectFacts gathers host facts.
func CollectFacts(version string) Facts {
	host, _ := os.Hostname()
	total, _ := memInfo()
	return Facts{
		Hostname:     host,
		OS:           osName(),
		Arch:         runtime.GOARCH,
		Kernel:       read("/proc/sys/kernel/osrelease"),
		AgentVersion: version,
		CPUs:         runtime.NumCPU(),
		MemoryMB:     total,
	}
}

// CollectMetrics samples load, memory, disk and uptime.
func CollectMetrics() Metrics {
	m := Metrics{}
	if f := strings.Fields(read("/proc/loadavg")); len(f) >= 3 {
		for _, s := range f[:3] {
			if v, err := strconv.ParseFloat(s, 64); err == nil {
				m.Load = append(m.Load, v)
			}
		}
	}
	m.MemTotalMB, m.MemAvailableMB = memInfo()
	if f := strings.Fields(read("/proc/uptime")); len(f) > 0 {
		if v, err := strconv.ParseFloat(f[0], 64); err == nil {
			m.UptimeSeconds = int64(v)
		}
	}
	m.DiskTotalGB, m.DiskFreeGB = diskUsage("/")
	return m
}

// memInfo returns total and available memory in MB from /proc/meminfo.
func memInfo() (total, available int64) {
	sc := bufio.NewScanner(strings.NewReader(read("/proc/meminfo")))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 2 {
			continue
		}
		kb, err := strconv.ParseInt(f[1], 10, 64)
		if err != nil {
			continue
		}
		switch f[0] {
		case "MemTotal:":
			total = kb / 1024
		case "MemAvailable:":
			available = kb / 1024
		}
	}
	return total, available
}

// osName reads PRETTY_NAME from /etc/os-release.
func osName() string {
	for _, line := range strings.Split(read("/etc/os-release"), "\n") {
		if v, ok := strings.CutPrefix(line, "PRETTY_NAME="); ok {
			return strings.Trim(v, `"'`)
		}
	}
	return runtime.GOOS
}
