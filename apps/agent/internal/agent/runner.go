package agent

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"log"
	"net/http"
	"os"
	"runtime"
	"strings"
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
	Version = "2.0.0.3"

	heartbeatInterval    = 30 * time.Second
	rescanInterval       = 5 * time.Minute
	authTimeout          = 15 * time.Second
	initialBackoff       = 2 * time.Second
	maxBackoff           = 60 * time.Second
	maxIndexEntries      = 10_000
	defaultReadChunkSize = 512 * 1024  // 512 KiB
	maxReadChunkSize     = 1024 * 1024 // 1 MiB
	maxConcurrentWrites  = 8
	maxWriteFileBytes    = 512 << 20 // 512 MiB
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
	ReqID        string        `json:"reqId,omitempty"`
	RelativePath string        `json:"relativePath,omitempty"`
	FromPath     string        `json:"fromPath,omitempty"`
	ToPath       string        `json:"toPath,omitempty"`
	ChunkSize    int           `json:"chunkSize,omitempty"`
	TotalBytes   int64         `json:"totalBytes,omitempty"`
	Seq          int           `json:"seq,omitempty"`
	DataB64      string        `json:"dataB64,omitempty"`
	Done         bool          `json:"done,omitempty"`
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

type fsListResMsg struct {
	Type    string              `json:"type"`
	ReqID   string              `json:"reqId"`
	OK      bool                `json:"ok"`
	Entries []fsjail.IndexEntry `json:"entries"`
	Error   string              `json:"error,omitempty"`
}

type fsOpResMsg struct {
	Type  string `json:"type"`
	ReqID string `json:"reqId"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type fsReadChunkMsg struct {
	Type       string `json:"type"`
	ReqID      string `json:"reqId"`
	Seq        int    `json:"seq"`
	DataB64    string `json:"dataB64"`
	Done       bool   `json:"done"`
	TotalBytes *int64 `json:"totalBytes,omitempty"`
	SHA256     string `json:"sha256,omitempty"`
}

type fsReadErrorMsg struct {
	Type  string `json:"type"`
	ReqID string `json:"reqId"`
	Error string `json:"error"`
}

type fsWriteResMsg struct {
	Type      string `json:"type"`
	ReqID     string `json:"reqId"`
	OK        bool   `json:"ok"`
	SizeBytes *int64 `json:"sizeBytes,omitempty"`
	SHA256    string `json:"sha256,omitempty"`
	MtimeMs   int64  `json:"mtimeMs,omitempty"`
	Error     string `json:"error,omitempty"`
}

type activeWrite struct {
	reqID      string
	rootID     string
	relPath    string
	tmpPath    string
	finalPath  string
	file       *os.File
	hasher     hash.Hash
	expectedSz   int64
	written      int64
	nextSeq      int
	lastActivity time.Time
}

type authorizedRootPair struct {
	server AllowedRoot
	local  config.LocalRoot
}

// Runner manages the persistent WebSocket connection, Ed25519 authentication,
// periodic heartbeats, local-first folder indexing, and remote file RPCs.
type Runner struct {
	cfg    *config.Config
	logger *log.Logger

	rootsMu     sync.RWMutex
	serverRoots []AllowedRoot

	writesMu     sync.Mutex
	activeWrites map[string]*activeWrite
}

// NewRunner creates a new Runner for cfg.
func NewRunner(cfg *config.Config, logger *log.Logger) *Runner {
	if logger == nil {
		logger = log.New(os.Stdout, "[fmkal-agent] ", log.LstdFlags)
	}
	return &Runner{
		cfg:          cfg,
		logger:       logger,
		activeWrites: make(map[string]*activeWrite),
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
		case "fs.list":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleFSList(ws, m)
			}(msg)
		case "fs.mkdir":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleFSMkdir(ws, m)
			}(msg)
		case "fs.delete":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleFSDelete(ws, m)
			}(msg)
		case "fs.move":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleFSMove(ws, m)
			}(msg)
		case "fs.read.start":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleFSReadStart(sessionCtx, ws, m)
			}(msg)
		case "fs.write.start":
			r.handleFSWriteStart(ws, msg)
		case "fs.write.chunk":
			r.handleFSWriteChunk(ws, msg)
		case "error":
			r.logger.Printf("server error: %s (code=%s)", msg.Message, msg.Code)
		default:
			r.logger.Printf("unhandled server message type=%q", msg.Type)
		}
	}

	sessionCancel()
	_ = ws.Close()
	wg.Wait()
	r.cleanupActiveWrites()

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

func (r *Runner) authorizeRoot(rootID string, requireWrite bool) (*fsjail.Jail, authorizedRootPair, error) {
	if strings.TrimSpace(rootID) == "" {
		return nil, authorizedRootPair{}, errors.New("missing rootId")
	}

	pairs := r.matchAuthorizedRoots()
	for _, pair := range pairs {
		if pair.server.ID == rootID {
			if requireWrite && (pair.server.IsReadOnly || pair.local.IsReadOnly) {
				return nil, authorizedRootPair{}, errors.New("root is read-only")
			}
			jail, err := fsjail.New(pair.local.Path)
			if err != nil {
				return nil, authorizedRootPair{}, fmt.Errorf("init root jail: %w", err)
			}
			return jail, pair, nil
		}
	}

	return nil, authorizedRootPair{}, errors.New("root not found or not locally authorized")
}

func (r *Runner) handleFSList(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, false)
	if err != nil {
		_ = ws.WriteJSON(fsListResMsg{
			Type:    "fs.list.res",
			ReqID:   msg.ReqID,
			OK:      false,
			Entries: []fsjail.IndexEntry{},
			Error:   err.Error(),
		})
		return
	}

	entries, err := jail.ListDir(msg.RelativePath)
	if err != nil {
		_ = ws.WriteJSON(fsListResMsg{
			Type:    "fs.list.res",
			ReqID:   msg.ReqID,
			OK:      false,
			Entries: []fsjail.IndexEntry{},
			Error:   err.Error(),
		})
		return
	}

	_ = ws.WriteJSON(fsListResMsg{
		Type:    "fs.list.res",
		ReqID:   msg.ReqID,
		OK:      true,
		Entries: entries,
	})
}

func (r *Runner) handleFSMkdir(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, true)
	if err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	if err := jail.MkdirAll(msg.RelativePath); err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	_ = ws.WriteJSON(fsOpResMsg{
		Type:  "fs.op.res",
		ReqID: msg.ReqID,
		OK:    true,
	})
}

func (r *Runner) handleFSDelete(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, true)
	if err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	if err := jail.Remove(msg.RelativePath); err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	_ = ws.WriteJSON(fsOpResMsg{
		Type:  "fs.op.res",
		ReqID: msg.ReqID,
		OK:    true,
	})
}

func (r *Runner) handleFSMove(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, true)
	if err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	if err := jail.Move(msg.FromPath, msg.ToPath); err != nil {
		_ = ws.WriteJSON(fsOpResMsg{
			Type:  "fs.op.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: err.Error(),
		})
		return
	}

	_ = ws.WriteJSON(fsOpResMsg{
		Type:  "fs.op.res",
		ReqID: msg.ReqID,
		OK:    true,
	})
}

func (r *Runner) handleFSReadStart(ctx context.Context, ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsReadErrorMsg{
			Type:  "fs.read.error",
			ReqID: msg.ReqID,
			Error: errMsg,
		})
	}

	jail, _, err := r.authorizeRoot(msg.RootID, false)
	if err != nil {
		sendErr(err.Error())
		return
	}

	f, _, err := jail.OpenRead(msg.RelativePath)
	if err != nil {
		sendErr(err.Error())
		return
	}
	defer func() { _ = f.Close() }()

	chunkSize := msg.ChunkSize
	if chunkSize <= 0 {
		chunkSize = defaultReadChunkSize
	}
	if chunkSize > maxReadChunkSize {
		chunkSize = maxReadChunkSize
	}

	buf := make([]byte, chunkSize)
	hasher := sha256.New()
	var totalRead int64
	seq := 0

	for {
		if ctx.Err() != nil {
			return
		}

		n, readErr := io.ReadFull(f, buf)
		switch {
		case readErr == nil:
			_, _ = hasher.Write(buf[:n])
			totalRead += int64(n)
			if err := ws.WriteJSON(fsReadChunkMsg{
				Type:    "fs.read.chunk",
				ReqID:   msg.ReqID,
				Seq:     seq,
				DataB64: base64.StdEncoding.EncodeToString(buf[:n]),
				Done:    false,
			}); err != nil {
				return
			}
			seq++

		case errors.Is(readErr, io.ErrUnexpectedEOF):
			_, _ = hasher.Write(buf[:n])
			totalRead += int64(n)
			total := totalRead
			_ = ws.WriteJSON(fsReadChunkMsg{
				Type:       "fs.read.chunk",
				ReqID:      msg.ReqID,
				Seq:        seq,
				DataB64:    base64.StdEncoding.EncodeToString(buf[:n]),
				Done:       true,
				TotalBytes: &total,
				SHA256:     hex.EncodeToString(hasher.Sum(nil)),
			})
			return

		case errors.Is(readErr, io.EOF):
			total := totalRead
			_ = ws.WriteJSON(fsReadChunkMsg{
				Type:       "fs.read.chunk",
				ReqID:      msg.ReqID,
				Seq:        seq,
				DataB64:    "",
				Done:       true,
				TotalBytes: &total,
				SHA256:     hex.EncodeToString(hasher.Sum(nil)),
			})
			return

		default:
			sendErr(fmt.Sprintf("read file: %v", readErr))
			return
		}
	}
}

func (r *Runner) handleFSWriteStart(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsWriteResMsg{
			Type:  "fs.write.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: errMsg,
		})
	}

	if msg.TotalBytes < 0 || msg.TotalBytes > maxWriteFileBytes {
		sendErr(fmt.Sprintf("file size %d exceeds max limit %d", msg.TotalBytes, maxWriteFileBytes))
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, true)
	if err != nil {
		sendErr(err.Error())
		return
	}

	r.writesMu.Lock()
	if _, exists := r.activeWrites[msg.ReqID]; exists {
		r.writesMu.Unlock()
		sendErr("duplicate write request id")
		return
	}
	if len(r.activeWrites) >= maxConcurrentWrites {
		r.writesMu.Unlock()
		sendErr("too many concurrent uploads")
		return
	}
	r.writesMu.Unlock()

	tmpPath, finalPath, f, err := jail.CreateTempWrite(msg.RelativePath, msg.ReqID)
	if err != nil {
		sendErr(err.Error())
		return
	}

	r.writesMu.Lock()
	// Reap stale uploads (>2m idle) so stalled clients cannot leak slots or temp files.
	now := time.Now()
	for id, aw := range r.activeWrites {
		if now.Sub(aw.lastActivity) > 2*time.Minute {
			_ = aw.file.Close()
			_ = os.Remove(aw.tmpPath)
			delete(r.activeWrites, id)
		}
	}
	if _, exists := r.activeWrites[msg.ReqID]; exists {
		r.writesMu.Unlock()
		_ = f.Close()
		_ = os.Remove(tmpPath)
		sendErr("duplicate write request id")
		return
	}
	if len(r.activeWrites) >= maxConcurrentWrites {
		r.writesMu.Unlock()
		_ = f.Close()
		_ = os.Remove(tmpPath)
		sendErr("too many concurrent uploads")
		return
	}
	r.activeWrites[msg.ReqID] = &activeWrite{
		reqID:        msg.ReqID,
		rootID:       msg.RootID,
		relPath:      msg.RelativePath,
		tmpPath:      tmpPath,
		finalPath:    finalPath,
		file:         f,
		hasher:       sha256.New(),
		expectedSz:   msg.TotalBytes,
		written:      0,
		nextSeq:      0,
		lastActivity: now,
	}
	r.writesMu.Unlock()
}

func (r *Runner) handleFSWriteChunk(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsWriteResMsg{
			Type:  "fs.write.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: errMsg,
		})
	}

	r.writesMu.Lock()
	w, ok := r.activeWrites[msg.ReqID]
	if !ok {
		r.writesMu.Unlock()
		sendErr("unknown write request")
		return
	}
	w.lastActivity = time.Now()

	abortLocked := func(errMsg string) {
		delete(r.activeWrites, msg.ReqID)
		r.writesMu.Unlock()
		if w.file != nil {
			_ = w.file.Close()
		}
		if w.tmpPath != "" {
			_ = os.Remove(w.tmpPath)
		}
		sendErr(errMsg)
	}

	if msg.Seq != w.nextSeq {
		abortLocked(fmt.Sprintf("out-of-order chunk: expected seq %d, got %d", w.nextSeq, msg.Seq))
		return
	}

	if msg.DataB64 != "" {
		raw, err := base64.StdEncoding.DecodeString(msg.DataB64)
		if err != nil {
			abortLocked(fmt.Sprintf("decode base64 chunk: %v", err))
			return
		}
		if w.written+int64(len(raw)) > maxWriteFileBytes {
			abortLocked(fmt.Sprintf("upload exceeds max file size %d", maxWriteFileBytes))
			return
		}
		if _, err := w.file.Write(raw); err != nil {
			abortLocked(fmt.Sprintf("write chunk: %v", err))
			return
		}
		_, _ = w.hasher.Write(raw)
		w.written += int64(len(raw))
	}

	w.nextSeq++

	if !msg.Done {
		r.writesMu.Unlock()
		return
	}

	delete(r.activeWrites, msg.ReqID)
	r.writesMu.Unlock()

	if err := w.file.Sync(); err != nil {
		_ = w.file.Close()
		_ = os.Remove(w.tmpPath)
		sendErr(fmt.Sprintf("sync temp file: %v", err))
		return
	}
	if err := w.file.Close(); err != nil {
		_ = os.Remove(w.tmpPath)
		sendErr(fmt.Sprintf("close temp file: %v", err))
		return
	}

	if err := os.Rename(w.tmpPath, w.finalPath); err != nil {
		_ = os.Remove(w.tmpPath)
		sendErr(fmt.Sprintf("commit file: %v", err))
		return
	}

	var mtimeMs int64
	if st, err := os.Stat(w.finalPath); err == nil {
		mtimeMs = st.ModTime().UnixMilli()
	} else {
		mtimeMs = time.Now().UnixMilli()
	}

	size := w.written
	_ = ws.WriteJSON(fsWriteResMsg{
		Type:      "fs.write.res",
		ReqID:     msg.ReqID,
		OK:        true,
		SizeBytes: &size,
		SHA256:    hex.EncodeToString(w.hasher.Sum(nil)),
		MtimeMs:   mtimeMs,
	})
}

func (r *Runner) cleanupActiveWrites() {
	r.writesMu.Lock()
	defer r.writesMu.Unlock()

	for id, w := range r.activeWrites {
		if w.file != nil {
			_ = w.file.Close()
		}
		if w.tmpPath != "" {
			_ = os.Remove(w.tmpPath)
		}
		delete(r.activeWrites, id)
	}
}
