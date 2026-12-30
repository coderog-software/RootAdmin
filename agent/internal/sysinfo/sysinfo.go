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
	// AccessLog: request counts reach the panel, so it can tell idle
	// projects (M16). Wake: the wake page runs, so they can sleep.
	AccessLog bool `json:"accessLog,omitempty"`
	Wake      bool `json:"wake,omitempty"`
	// Docker: container work (builds, apps, databases) runs here.
	// DockerInstall: the panel may install Docker here (M19).
	Docker        bool `json:"docker"`
	DockerInstall bool `json:"dockerInstall,omitempty"`
	// Native: projects can build and run here without Docker (M19).
	Native bool `json:"native,omitempty"`
	// Mail is the engine version of the mail server here, and MailLatest the
	// one this agent would install. MailLatest is empty when mail is not
	// allowed on this server (M21).
	Mail       string `json:"mail,omitempty"`
	MailLatest string `json:"mailLatest,omitempty"`
	// AgentUpdate: the panel may update this agent. PanelHost: the panel is
	// installed here, and rootadmin-update moves both.
	AgentUpdate bool `json:"agentUpdate,omitempty"`
	PanelHost   bool `json:"panelHost,omitempty"`
}

// Metrics are sampled on every heartbeat.
type Metrics struct {
	Load           []float64 `json:"load,omitempty"`
	MemTotalMB     int64     `json:"memTotalMb,omitempty"`
	MemAvailableMB int64     `json:"memAvailableMb,omitempty"`
	DiskTotalGB    float64   `json:"diskTotalGb,omitempty"`
	DiskFreeGB     float64   `json:"diskFreeGb,omitempty"`
	UptimeSeconds  int64     `json:"uptimeSeconds,omitempty"`
	// CPUPercent is busy time across all cores since the last sample (M11).
	CPUPercent *float64 `json:"cpuPercent,omitempty"`
	// Containers RootAdmin manages, sampled when Docker features are on.
	Containers []ContainerStat `json:"containers,omitempty"`
}

// ContainerStat is one container's resource use at sample time.
type ContainerStat struct {
	Name       string  `json:"name"`
	CPUPercent float64 `json:"cpuPercent"`
	MemMB      float64 `json:"memMb"`
	MemPercent float64 `json:"memPercent"`
}

// CPU turns /proc/stat counters into a busy percentage between two calls.
type CPU struct {
	idle, total uint64
}

// Percent returns busy time since the previous call; false on the first call.
func (c *CPU) Percent() (float64, bool) {
	f := strings.Fields(strings.SplitN(read("/proc/stat"), "\n", 2)[0])
	if len(f) < 5 || f[0] != "cpu" {
		return 0, false
	}
	var idle, total uint64
	for i, s := range f[1:] {
		v, err := strconv.ParseUint(s, 10, 64)
		if err != nil {
			return 0, false
		}
		total += v
		if i == 3 || i == 4 { // idle and iowait
			idle += v
		}
	}
	prevIdle, prevTotal := c.idle, c.total
	c.idle, c.total = idle, total
	if prevTotal == 0 || total <= prevTotal {
		return 0, false
	}
	busy := float64((total-prevTotal)-(idle-prevIdle)) / float64(total-prevTotal) * 100
	return float64(int(busy*10+0.5)) / 10, true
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
