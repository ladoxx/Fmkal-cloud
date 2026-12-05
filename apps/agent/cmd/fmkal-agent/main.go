package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/fmkal/fmkal-agent/internal/agent"
	"github.com/fmkal/fmkal-agent/internal/config"
	agentcrypto "github.com/fmkal/fmkal-agent/internal/crypto"
	"github.com/fmkal/fmkal-agent/internal/fsjail"
)

type pairRequest struct {
	PairingCode  string `json:"pairingCode"`
	Name         string `json:"name"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
	AgentVersion string `json:"agentVersion"`
	PublicKey    string `json:"publicKey"`
}

type pairResponse struct {
	Success bool `json:"success"`
	Message string `json:"message,omitempty"`
	Data    struct {
		Device struct {
			ID   string `json:"id"`
			Name string `json:"name"`
		} `json:"device"`
		ServerWSURL string `json:"serverWsUrl"`
	} `json:"data"`
}

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(1)
	}

	cmd := os.Args[1]
	args := os.Args[2:]

	var err error
	switch cmd {
	case "pair":
		err = runPair(args)
	case "add-folder":
		err = runAddFolder(args)
	case "list-folders":
		err = runListFolders()
	case "remove-folder":
		err = runRemoveFolder(args)
	case "start":
		err = runStart()
	case "version", "-v", "--version":
		fmt.Printf("fmkal-agent %s (%s/%s)\n", agent.Version, runtime.GOOS, runtime.GOARCH)
		return
	case "help", "-h", "--help":
		printUsage()
		return
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\n\n", cmd)
		printUsage()
		os.Exit(1)
	}

	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Printf(`FMKAL Cloud v2 Storage Agent (%s)

Usage:
  fmkal-agent pair <CODE> --server <URL> [--name "My PC"]
  fmkal-agent add-folder <PATH> [--label "Photos"] [--read-only]
  fmkal-agent list-folders
  fmkal-agent remove-folder <PATH>
  fmkal-agent start
  fmkal-agent version

Environment:
  FMKAL_AGENT_CONFIG   Override default config path (~/.fmkal-agent/config.json)
`, agent.Version)
}

func runPair(args []string) error {
	reordered := reorderFlagsFirst(args, map[string]bool{
		"--server": true,
		"-server":  true,
		"--name":   true,
		"-name":    true,
	})

	fs := flag.NewFlagSet("pair", flag.ContinueOnError)
	serverURL := fs.String("server", "", "FMKAL Cloud server base URL (e.g. https://cloud.fmkal.com)")
	deviceName := fs.String("name", "", "Friendly device name (defaults to hostname)")
	if err := fs.Parse(reordered); err != nil {
		return err
	}

	if fs.NArg() < 1 {
		return errors.New("missing pairing code: usage: fmkal-agent pair <CODE> --server https://cloud.fmkal.com [--name \"My PC\"]")
	}
	pairingCode := strings.TrimSpace(fs.Arg(0))
	if pairingCode == "" {
		return errors.New("pairing code cannot be empty")
	}

	baseURL := strings.TrimRight(strings.TrimSpace(*serverURL), "/")
	if baseURL == "" {
		return errors.New("--server is required (e.g. --server https://cloud.fmkal.com)")
	}

	name := strings.TrimSpace(*deviceName)
	if name == "" {
		host, err := os.Hostname()
		if err != nil || strings.TrimSpace(host) == "" {
			name = fmt.Sprintf("fmkal-%s-%s", runtime.GOOS, runtime.GOARCH)
		} else {
			name = host
		}
	}

	kp, err := agentcrypto.GenerateKeyPair()
	if err != nil {
		return err
	}

	reqBody := pairRequest{
		PairingCode:  pairingCode,
		Name:         name,
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
		AgentVersion: agent.Version,
		PublicKey:    kp.PublicKeyB64,
	}
	payload, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("encode pairing request: %w", err)
	}

	endpoint := baseURL + "/api/v1/devices/pair"
	httpClient := &http.Client{Timeout: 20 * time.Second}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("create pairing request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", fmt.Sprintf("fmkal-agent/%s", agent.Version))

	resp, err := httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("POST %s: %w", endpoint, err)
	}
	defer resp.Body.Close()

	bodyBytes, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("read pairing response: %w", err)
	}

	var parsed pairResponse
	_ = json.Unmarshal(bodyBytes, &parsed)

	if resp.StatusCode < 200 || resp.StatusCode >= 300 || !parsed.Success {
		msg := parsed.Message
		if msg == "" {
			msg = strings.TrimSpace(string(bodyBytes))
		}
		return fmt.Errorf("pairing failed (HTTP %d): %s", resp.StatusCode, msg)
	}

	if parsed.Data.Device.ID == "" {
		return errors.New("server returned empty device id")
	}

	cfgPath, err := config.DefaultPath()
	if err != nil {
		return err
	}

	// Preserve existing locally authorized roots if re-pairing.
	var existingRoots []config.LocalRoot
	if existing, err := config.Load(cfgPath); err == nil {
		existingRoots = existing.LocalRoots
	}

	cfg := &config.Config{
		ServerURL:     baseURL,
		ServerWSURL:   strings.TrimSpace(parsed.Data.ServerWSURL),
		DeviceID:      parsed.Data.Device.ID,
		DeviceName:    parsed.Data.Device.Name,
		PublicKeyB64:  kp.PublicKeyB64,
		PrivateKeyB64: kp.PrivateKeyB64,
		LocalRoots:    existingRoots,
	}
	if cfg.DeviceName == "" {
		cfg.DeviceName = name
	}

	if err := config.Save(cfgPath, cfg); err != nil {
		return fmt.Errorf("save config: %w", err)
	}

	fmt.Printf("Paired successfully!\n")
	fmt.Printf("  Device ID:   %s\n", cfg.DeviceID)
	fmt.Printf("  Device Name: %s\n", cfg.DeviceName)
	fmt.Printf("  Config:      %s\n", cfgPath)
	fmt.Printf("\nNext steps:\n")
	fmt.Printf("  1. Authorize a local folder: fmkal-agent add-folder /path/to/folder --label \"My Folder\"\n")
	fmt.Printf("  2. Start the storage agent:  fmkal-agent start\n")
	return nil
}

func runAddFolder(args []string) error {
	reordered := reorderFlagsFirst(args, map[string]bool{
		"--label": true,
		"-label":  true,
	})

	fs := flag.NewFlagSet("add-folder", flag.ContinueOnError)
	label := fs.String("label", "", "Display label for this folder")
	readOnly := fs.Bool("read-only", false, "Mark folder as read-only")
	if err := fs.Parse(reordered); err != nil {
		return err
	}

	if fs.NArg() < 1 {
		return errors.New("missing folder path: usage: fmkal-agent add-folder <PATH> [--label \"Photos\"]")
	}
	targetPath := fs.Arg(0)

	// Validate the directory via fsjail before persisting it.
	jail, err := fsjail.New(targetPath)
	if err != nil {
		return fmt.Errorf("validate folder: %w", err)
	}

	cfgPath, err := config.DefaultPath()
	if err != nil {
		return err
	}
	cfg, err := loadOrInitConfig(cfgPath)
	if err != nil {
		return err
	}

	chosenLabel := strings.TrimSpace(*label)
	if chosenLabel == "" {
		chosenLabel = filepath.Base(jail.Root())
	}

	root, err := cfg.AddLocalRoot(jail.Root(), chosenLabel, *readOnly)
	if err != nil {
		return err
	}
	if err := config.Save(cfgPath, cfg); err != nil {
		return fmt.Errorf("save config: %w", err)
	}

	fmt.Printf("Authorized local folder:\n")
	fmt.Printf("  Label:     %s\n", root.Label)
	fmt.Printf("  Path:      %s\n", root.Path)
	fmt.Printf("  Read-Only: %v\n", root.IsReadOnly)
	return nil
}

func runListFolders() error {
	cfgPath, err := config.DefaultPath()
	if err != nil {
		return err
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			fmt.Println("No folders authorized yet. Run 'fmkal-agent add-folder <PATH>' to add one.")
			return nil
		}
		return err
	}

	if len(cfg.LocalRoots) == 0 {
		fmt.Println("No folders authorized yet. Run 'fmkal-agent add-folder <PATH>' to add one.")
		return nil
	}

	fmt.Printf("Locally authorized folders (%d):\n", len(cfg.LocalRoots))
	for i, r := range cfg.LocalRoots {
		mode := "read-write"
		if r.IsReadOnly {
			mode = "read-only"
		}
		fmt.Printf("  %d. [%s] %s (%s)\n", i+1, r.Label, r.Path, mode)
	}
	return nil
}

func runRemoveFolder(args []string) error {
	if len(args) < 1 {
		return errors.New("missing folder path: usage: fmkal-agent remove-folder <PATH>")
	}
	targetPath := args[0]

	cfgPath, err := config.DefaultPath()
	if err != nil {
		return err
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return err
	}

	if !cfg.RemoveLocalRoot(targetPath) {
		return fmt.Errorf("folder %q is not in authorized folders list", targetPath)
	}
	if err := config.Save(cfgPath, cfg); err != nil {
		return fmt.Errorf("save config: %w", err)
	}

	fmt.Printf("Removed folder %q from local authorization.\n", targetPath)
	return nil
}

func runStart() error {
	cfgPath, err := config.DefaultPath()
	if err != nil {
		return err
	}
	cfg, err := config.Load(cfgPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("config not found at %s; run 'fmkal-agent pair <CODE> --server <URL>' first", cfgPath)
		}
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	logger := log.New(os.Stdout, "[fmkal-agent] ", log.LstdFlags)
	runner := agent.NewRunner(cfg, logger)
	return runner.Run(ctx)
}

func loadOrInitConfig(cfgPath string) (*config.Config, error) {
	cfg, err := config.Load(cfgPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return &config.Config{LocalRoots: []config.LocalRoot{}}, nil
		}
		return nil, err
	}
	return cfg, nil
}

// reorderFlagsFirst moves flags before positional arguments so users can write
// either `pair CODE --server URL` or `pair --server URL CODE`.
func reorderFlagsFirst(args []string, valueFlags map[string]bool) []string {
	var flags []string
	var positionals []string

	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positionals = append(positionals, args[i+1:]...)
			break
		}
		if strings.HasPrefix(arg, "-") && arg != "-" {
			flags = append(flags, arg)
			if !strings.Contains(arg, "=") && valueFlags[arg] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
		} else {
			positionals = append(positionals, arg)
		}
	}
	return append(flags, positionals...)
}
