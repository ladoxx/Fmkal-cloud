package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const (
	defaultDirName  = ".fmkal-agent"
	defaultFileName = "config.json"
	envConfigPath   = "FMKAL_AGENT_CONFIG"
)

// LocalRoot represents a directory explicitly authorized by the local user
// on this machine. The agent will never scan or expose a folder unless it is
// present in LocalRoots AND active on the server.
type LocalRoot struct {
	Path       string `json:"path"`
	Label      string `json:"label"`
	IsReadOnly bool   `json:"isReadOnly,omitempty"`
}

// Config holds persistent agent identity, server endpoints, and locally
// authorized storage folders.
type Config struct {
	ServerURL     string      `json:"serverUrl"`
	ServerWSURL   string      `json:"serverWsUrl"`
	DeviceID      string      `json:"deviceId"`
	DeviceName    string      `json:"deviceName"`
	PublicKeyB64  string      `json:"publicKeyB64"`
	PrivateKeyB64 string      `json:"privateKeyB64"`
	LocalRoots    []LocalRoot `json:"localRoots"`
}

// DefaultPath returns the default configuration file path
// (~/.fmkal-agent/config.json), or the FMKAL_AGENT_CONFIG override if set.
func DefaultPath() (string, error) {
	if custom := strings.TrimSpace(os.Getenv(envConfigPath)); custom != "" {
		return filepath.Abs(custom)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve user home directory: %w", err)
	}
	return filepath.Join(home, defaultDirName, defaultFileName), nil
}

// Load reads and parses the JSON configuration file at path.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse config %s: %w", path, err)
	}
	if cfg.LocalRoots == nil {
		cfg.LocalRoots = []LocalRoot{}
	}
	return &cfg, nil
}

// Save atomically writes cfg to path with restrictive file permissions (0600).
func Save(path string, cfg *Config) error {
	if cfg == nil {
		return errors.New("config is nil")
	}
	if cfg.LocalRoots == nil {
		cfg.LocalRoots = []LocalRoot{}
	}

	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config directory %s: %w", dir, err)
	}

	payload, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal config: %w", err)
	}
	payload = append(payload, '\n')

	tmp, err := os.CreateTemp(dir, "config-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp config file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil && runtime.GOOS != "windows" {
		_ = tmp.Close()
		return fmt.Errorf("chmod temp config file: %w", err)
	}

	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write temp config file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("sync temp config file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close temp config file: %w", err)
	}

	if err := os.Rename(tmpName, path); err != nil {
		// Fallback for older Windows filesystems where Rename may fail if target exists.
		if runtime.GOOS == "windows" {
			_ = os.Remove(path)
			if err2 := os.Rename(tmpName, path); err2 != nil {
				return fmt.Errorf("replace config file: %w", err2)
			}
		} else {
			return fmt.Errorf("rename config file: %w", err)
		}
	}

	if runtime.GOOS != "windows" {
		_ = os.Chmod(path, 0o600)
	}
	cleanup = false
	return nil
}

// DeriveWSURL returns the WebSocket endpoint URL for the agent. If ServerWSURL
// is explicitly configured it is returned directly; otherwise it is derived
// from ServerURL by replacing http->ws / https->wss and using path /agent-ws.
func (c *Config) DeriveWSURL() (string, error) {
	if ws := strings.TrimSpace(c.ServerWSURL); ws != "" {
		return ws, nil
	}
	raw := strings.TrimSpace(c.ServerURL)
	if raw == "" {
		return "", errors.New("serverUrl is not configured")
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", fmt.Errorf("invalid serverUrl %q: %w", raw, err)
	}
	switch strings.ToLower(u.Scheme) {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	case "ws", "wss":
		// already websocket scheme
	default:
		return "", fmt.Errorf("unsupported serverUrl scheme %q", u.Scheme)
	}
	u.Path = "/agent-ws"
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

// CanonicalPath resolves a filesystem path to an absolute, cleaned,
// symlink-resolved path when possible.
func CanonicalPath(p string) (string, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		return "", errors.New("path is empty")
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return filepath.Clean(abs), nil
	}
	return filepath.Clean(resolved), nil
}

// PathsEqual compares two canonical paths with OS-appropriate case sensitivity.
func PathsEqual(a, b string) bool {
	ca := filepath.Clean(a)
	cb := filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(ca, cb)
	}
	return ca == cb
}

// AddLocalRoot adds or updates a locally authorized folder in cfg.LocalRoots.
func (c *Config) AddLocalRoot(dirPath, label string, readOnly bool) (LocalRoot, error) {
	canonical, err := CanonicalPath(dirPath)
	if err != nil {
		return LocalRoot{}, err
	}
	info, err := os.Stat(canonical)
	if err != nil {
		return LocalRoot{}, fmt.Errorf("stat folder %q: %w", canonical, err)
	}
	if !info.IsDir() {
		return LocalRoot{}, fmt.Errorf("path %q is not a directory", canonical)
	}
	label = strings.TrimSpace(label)
	if label == "" {
		label = filepath.Base(canonical)
	}

	root := LocalRoot{
		Path:       canonical,
		Label:      label,
		IsReadOnly: readOnly,
	}

	for i, existing := range c.LocalRoots {
		if PathsEqual(existing.Path, canonical) {
			c.LocalRoots[i] = root
			return root, nil
		}
	}
	c.LocalRoots = append(c.LocalRoots, root)
	return root, nil
}

// RemoveLocalRoot removes a locally authorized folder by path.
func (c *Config) RemoveLocalRoot(dirPath string) bool {
	canonical, err := CanonicalPath(dirPath)
	if err != nil {
		canonical = filepath.Clean(strings.TrimSpace(dirPath))
	}
	filtered := make([]LocalRoot, 0, len(c.LocalRoots))
	removed := false
	for _, existing := range c.LocalRoots {
		if PathsEqual(existing.Path, canonical) || PathsEqual(existing.Path, dirPath) {
			removed = true
			continue
		}
		filtered = append(filtered, existing)
	}
	c.LocalRoots = filtered
	return removed
}
