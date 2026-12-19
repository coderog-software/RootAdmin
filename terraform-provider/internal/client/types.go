package client

// Views returned by the read API. Secrets are never part of them.

type EnvEntry struct {
	Environment string `json:"environment"`
	Key         string `json:"key"`
	Version     string `json:"version"`
}

type LinkEntry struct {
	AddonID string `json:"addonId"`
	Prefix  string `json:"prefix"`
}

type Project struct {
	ID                string      `json:"id"`
	Name              string      `json:"name"`
	Slug              string      `json:"slug"`
	RepoURL           string      `json:"repoUrl"`
	Branch            string      `json:"branch"`
	RootDir           string      `json:"rootDir"`
	ServerID          string      `json:"serverId"`
	CustomerID        *string     `json:"customerId"`
	ProductionDomain  *string     `json:"productionDomain"`
	PreviewDomain     *string     `json:"previewDomain"`
	ContainerPort     *int64      `json:"containerPort"`
	AutoDeploy        bool        `json:"autoDeploy"`
	HealthPath        *string     `json:"healthPath"`
	MemoryMb          *int64      `json:"memoryMb"`
	Cpus              *float64    `json:"cpus"`
	Replicas          int64       `json:"replicas"`
	SleepAfterMinutes *int64      `json:"sleepAfterMinutes"`
	HasGitToken       bool        `json:"hasGitToken"`
	Env               []EnvEntry  `json:"env"`
	Addons            []LinkEntry `json:"addons"`
}

type Addon struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	Slug       string  `json:"slug"`
	Kind       string  `json:"kind"`
	Version    string  `json:"version"`
	ServerID   string  `json:"serverId"`
	CustomerID *string `json:"customerId"`
	Status     string  `json:"status"`
	Host       string  `json:"host"`
	Port       int64   `json:"port"`
	Database   *string `json:"database"`
	Username   *string `json:"username"`
	MemoryMb   *int64  `json:"memoryMb"`
}

type Domain struct {
	ID        string  `json:"id"`
	Hostname  string  `json:"hostname"`
	ServerID  string  `json:"serverId"`
	Upstream  string  `json:"upstream"`
	Status    string  `json:"status"`
	ProjectID *string `json:"projectId"`
}

type Server struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Status   string  `json:"status"`
	Hostname *string `json:"hostname"`
}
