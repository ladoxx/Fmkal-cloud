package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/fmkal/fmkal-agent/internal/config"
	agentcrypto "github.com/fmkal/fmkal-agent/internal/crypto"
	"github.com/fmkal/fmkal-agent/internal/disk"
	"github.com/fmkal/fmkal-agent/internal/fsjail"
	"github.com/fmkal/fmkal-agent/internal/wsclient"
)

const (
	// Version is the FMKAL Storage Agent semantic version.
	Version = "2.0.0.2"

	heartbeatInterval = 30 * time.Second
	rescanInterval    = 5 * time.Minute
	authTimeout       = 15 * time.Second
	initialBackoff    = 2 * time.Second
	maxBackoff        = 60 * time.Second
	maxIndexEntries   = 10_000
)

// AllowedRoot mirrors the server's DeviceAllowedRootDto wire representation.
type AllowedRoot struct {
	ID         string `json:"id"`
	DeviceID   string `json:"deviceId"`
	Label      string `json:"label"`
	LocalPath  string `json:"localPath"`
	IsReadOnly bool   `json:"isReadOnly"`
	IsActive   bool   `json:"isActive"`
}

type incomingMessage struct {
	Type         string        `json:"type"`
	Nonce        string        `json:"nonce,omitempty"`
	ServerTime   string        `json:"serverTime,omitempty"`
	DeviceID     string        `json:"deviceId,omitempty"`
	AllowedRoots []AllowedRoot `json:"allowedRoots,omitempty"`
	RootID       string        `json:"rootId,omitempty"`
	Message      string        `json:"message,omitempty"`
	Code         string        `json:"code,omitempty"`
}

type authResponseMsg struct {
	Type         string `json:"type"`
	DeviceID     string `json:"deviceId"`
	Signature    string `json:"signature"`
	AgentVersion string `json:"agentVersion"`
	OS           string `json:"os"`
	Arch         string `json:"arch"`
}

type heartbeatMsg struct {
	Type       string `json:"type"`
	TotalBytes uint64 `json:"totalBytes"`
	FreeBytes  uint64 `json:"freeBytes"`
}

type indexSnapshotMsg struct {
	Type    string              `json:"type"`
	RootID  string              `json:"rootId"`
	Entries []fsjail.IndexEntry `json:"entries"`
}

type authorizedRootPair struct {
	server AllowedRoot
	local  config.LocalRoot
}

// Runner manages the persistent WebSocket connection, Ed25519 authentication,
// periodic heartbeats, and local-first folder indexing.
type Runner struct {
	cfg    *config.Config
	logger *log.Logger

	rootsMu     sync.RWMutex
	serverRoots []AllowedRoot
}

// NewRunner creates a new Runner for cfg.
func NewRunner(cfg *config.Config, logger *log.Logger) *Runner {
	if logger == nil {
		logger = log.New(os.Stdout, "[fmkal-agent] ", log.LstdFlags)
	}
	return &Runner{
		cfg:    cfg,
		logger: logger,
	}
}

// Run executes the reconnecting agent loop until ctx is cancelled.
func (r *Runner) Run(ctx context.Context) error {
	if r.cfg.DeviceID == "" || r.cfg.PrivateKeyB64 == "" {
		return errors.New("agent is not paired; run 'fmkal-agent pair' first")
	}

	wsURL, err := r.cfg.DeriveWSURL()
	if err != nil {
		return err
	}

	r.logger.Printf("starting FMKAL Storage Agent v%s (%s/%s) device=%s", Version, runtime.GOOS, runtime.GOARCH, r.cfg.DeviceID)
	r.logger.Printf("local authorized folders: %d", len(r.cfg.LocalRoots))

	backoff := initialBackoff

	for {
		if ctx.Err() != nil {
			r.logger.Printf("shutdown requested, exiting")
			return nil
		}

		authenticated, err := r.runSession(ctx, wsURL)
		if ctx.Err() != nil {
			r.logger.Printf("agent stopped cleanly")
			return nil
		}

		if authenticated {
			backoff = initialBackoff
		}

		r.logger.Printf("session ended (%v); reconnecting in %s", err, backoff)

		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			r.logger.Printf("agent stopped during reconnect backoff")
			return nil
		case <-timer.C:
		}

		backoff *= 2
		if backoff > maxBackoff {
			backoff = maxBackoff
		}
	}
}

func (r *Runner) runSession(ctx context.Context, wsURL string) (bool, error) {
	dialCtx, dialCancel := context.WithTimeout(ctx, authTimeout)
	defer dialCancel()

	headers := make(http.Header)
	headers.Set("User-Agent", fmt.Sprintf("fmkal-agent/%s (%s; %s)", Version, runtime.GOOS, runtime.GOARCH))

	r.logger.Printf("connecting to %s", wsURL)
	ws, err := wsclient.Dial(dialCtx, wsURL, headers)
	if err != nil {
		return false, fmt.Errorf("dial websocket: %w", err)
	}

	sessionCtx, sessionCancel := context.WithCancel(ctx)
	defer sessionCancel()

	// Ensure ws.Close() is called immediately if sessionCtx is cancelled.
	go func() {
		<-sessionCtx.Done()
		_ = ws.Close()
	}()

	// Step 1: Receive auth.challenge
	_ = ws.SetReadDeadline(time.Now().Add(authTimeout))
	var challenge incomingMessage
	if err := ws.ReadJSON(&challenge); err != nil {
		return false, fmt.Errorf("read auth.challenge: %w", err)
	}
	if challenge.Type != "auth.challenge" || challenge.Nonce == "" {
		return false, fmt.Errorf("expected auth.challenge, got type=%q", challenge.Type)
	}

	// Step 2: Sign "<deviceId>:<nonce>" with Ed25519 private key and send auth.response
	sigB64, err := agentcrypto.SignChallenge(r.cfg.PrivateKeyB64, r.cfg.DeviceID, challenge.Nonce)
	if err != nil {
		return false, fmt.Errorf("sign auth challenge: %w", err)
	}

	authResp := authResponseMsg{
		Type:         "auth.response",
		DeviceID:     r.cfg.DeviceID,
		Signature:    sigB64,
		AgentVersion: Version,
		OS:           runtime.GOOS,
		Arch:         runtime.GOARCH,
	}
	if err := ws.WriteJSON(authResp); err != nil {
		return false, fmt.Errorf("send auth.response: %w", err)
	}

	// Step 3: Receive auth.ok
	_ = ws.SetReadDeadline(time.Now().Add(authTimeout))
	var authOK incomingMessage
	if err := ws.ReadJSON(&authOK); err != nil {
		return false, fmt.Errorf("read auth.ok: %w", err)
	}
	if authOK.Type == "error" {
		return false, fmt.Errorf("server rejected auth: %s (%s)", authOK.Message, authOK.Code)
	}
	if authOK.Type != "auth.ok" {
		return false, fmt.Errorf("expected auth.ok, got type=%q", authOK.Type)
	}

	// Clear handshake deadline.
	_ = ws.SetReadDeadline(time.Time{})
	r.logger.Printf("authenticated as device %s (%d server roots)", r.cfg.DeviceID, len(authOK.AllowedRoots))

	r.setServerRoots(authOK.AllowedRoots)

	scanCh := make(chan struct{}, 1)
	triggerScan := func() {
		select {
		case scanCh <- struct{}{}:
		default:
		}
	}

	// Trigger immediate scan upon auth.ok.
	triggerScan()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		r.backgroundLoop(sessionCtx, ws, scanCh)
	}()

	// Steady-state read loop.
	var readErr error
	for {
		_, payload, err := ws.ReadMessage()
		if err != nil {
			readErr = err
			break
		}

		var msg incomingMessage
		if err := json.Unmarshal(payload, &msg); err != nil {
			r.logger.Printf("ignoring malformed server JSON: %v", err)
			continue
		}

		switch msg.Type {
		case "heartbeat.ack":
			// Heartbeat acknowledged.
		case "index.ack":
			r.logger.Printf("index snapshot acknowledged for root=%s", msg.RootID)
		case "roots.updated":
			r.logger.Printf("received roots.updated (%d server roots)", len(msg.AllowedRoots))
			r.setServerRoots(msg.AllowedRoots)
			triggerScan()
		case "error":
			r.logger.Printf("server error: %s (code=%s)", msg.Message, msg.Code)
		default:
			r.logger.Printf("unhandled server message type=%q", msg.Type)
		}
	}

	sessionCancel()
	_ = ws.Close()
	wg.Wait()

	return true, readErr
}

func (r *Runner) backgroundLoop(ctx context.Context, ws *wsclient.Conn, scanCh <-chan struct{}) {
	// Send an immediate heartbeat on connect.
	if err := r.sendHeartbeat(ws); err != nil {
		r.logger.Printf("initial heartbeat failed: %v", err)
		_ = ws.Close()
		return
	}

	hbTicker := time.NewTicker(heartbeatInterval)
	defer hbTicker.Stop()

	rescanTicker := time.NewTicker(rescanInterval)
	defer rescanTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-hbTicker.C:
			if err := r.sendHeartbeat(ws); err != nil {
				r.logger.Printf("heartbeat failed: %v", err)
				_ = ws.Close()
				return
			}
		case <-scanCh:
			if err := r.scanAndPublishAll(ctx, ws); err != nil {
				r.logger.Printf("index publish failed: %v", err)
				_ = ws.Close()
				return
			}
		case <-rescanTicker.C:
			if err := r.scanAndPublishAll(ctx, ws); err != nil {
				r.logger.Printf("periodic index publish failed: %v", err)
				_ = ws.Close()
				return
			}
		}
	}
}

func (r *Runner) sendHeartbeat(ws *wsclient.Conn) error {
	total, free := r.measureDiskUsage()
	return ws.WriteJSON(heartbeatMsg{
		Type:       "heartbeat",
		TotalBytes: total,
		FreeBytes:  free,
	})
}

func (r *Runner) measureDiskUsage() (uint64, uint64) {
	if len(r.cfg.LocalRoots) > 0 {
		for _, lr := range r.cfg.LocalRoots {
			if total, free, err := disk.Usage(lr.Path); err == nil {
				return total, free
			}
		}
	}
	if home, err := os.UserHomeDir(); err == nil {
		if total, free, err := disk.Usage(home); err == nil {
			return total, free
		}
	}
	if total, free, err := disk.Usage("."); err == nil {
		return total, free
	}
	return 0, 0
}

func (r *Runner) setServerRoots(roots []AllowedRoot) {
	r.rootsMu.Lock()
	defer r.rootsMu.Unlock()
	copied := make([]AllowedRoot, len(roots))
	copy(copied, roots)
	r.serverRoots = copied
}

func (r *Runner) matchAuthorizedRoots() []authorizedRootPair {
	r.rootsMu.RLock()
	serverRoots := make([]AllowedRoot, len(r.serverRoots))
	copy(serverRoots, r.serverRoots)
	r.rootsMu.RUnlock()

	type localEntry struct {
		canonical string
		root      config.LocalRoot
	}
	locals := make([]localEntry, 0, len(r.cfg.LocalRoots))
	for _, lr := range r.cfg.LocalRoots {
		canon, err := config.CanonicalPath(lr.Path)
		if err != nil {
			r.logger.Printf("skipping invalid local root %q: %v", lr.Path, err)
			continue
		}
		locals = append(locals, localEntry{canonical: canon, root: lr})
	}

	matched := make([]authorizedRootPair, 0, len(serverRoots))
	for _, sr := range serverRoots {
		if !sr.IsActive {
			continue
		}
		serverCanon, err := config.CanonicalPath(sr.LocalPath)
		if err != nil {
			r.logger.Printf("refusing server root %s (%q): invalid path: %v", sr.ID, sr.LocalPath, err)
			continue
		}

		var found *config.LocalRoot
		for i := range locals {
			if config.PathsEqual(locals[i].canonical, serverCanon) {
				found = &locals[i].root
				break
			}
		}
		if found == nil {
			// Enforce local-first user consent: never scan a folder not explicitly
			// authorized by the user in ~/.fmkal-agent/config.json.
			r.logger.Printf("SECURITY: refusing to scan server root %s (%q) — not locally authorized in config.json (run 'fmkal-agent add-folder %q' to authorize)", sr.ID, sr.LocalPath, sr.LocalPath)
			continue
		}

		matched = append(matched, authorizedRootPair{
			server: sr,
			local:  *found,
		})
	}
	return matched
}

func (r *Runner) scanAndPublishAll(ctx context.Context, ws *wsclient.Conn) error {
	pairs := r.matchAuthorizedRoots()
	if len(pairs) == 0 {
		return nil
	}

	for _, pair := range pairs {
		if ctx.Err() != nil {
			return ctx.Err()
		}

		jail, err := fsjail.New(pair.local.Path)
		if err != nil {
			r.logger.Printf("skipping root %s (%q): fsjail init failed: %v", pair.server.ID, pair.local.Path, err)
			continue
		}

		entries, err := jail.Scan(maxIndexEntries)
		if err != nil {
			r.logger.Printf("skipping root %s (%q): scan failed: %v", pair.server.ID, pair.local.Path, err)
			continue
		}

		r.logger.Printf("publishing index.snapshot for root=%s (%s): %d entries", pair.server.ID, pair.local.Label, len(entries))
		if err := ws.WriteJSON(indexSnapshotMsg{
			Type:    "index.snapshot",
			RootID:  pair.server.ID,
			Entries: entries,
		}); err != nil {
			return fmt.Errorf("send index.snapshot for root %s: %w", pair.server.ID, err)
		}
	}
	return nil
}
