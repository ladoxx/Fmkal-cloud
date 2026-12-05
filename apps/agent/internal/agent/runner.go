package agent

import (
	"context"
	"crypto/ecdh"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/fmkal/fmkal-agent/internal/config"
	agentcrypto "github.com/fmkal/fmkal-agent/internal/crypto"
	"github.com/fmkal/fmkal-agent/internal/disk"
	"github.com/fmkal/fmkal-agent/internal/fsjail"
	"github.com/fmkal/fmkal-agent/internal/p2p"
	"github.com/fmkal/fmkal-agent/internal/syncwatch"
	"github.com/fmkal/fmkal-agent/internal/wsclient"
)

const (
	// Version is the FMKAL Storage Agent semantic version.
	Version = "2.0.1.2"

	heartbeatInterval     = 30 * time.Second
	watchInterval         = 20 * time.Second
	rescanInterval        = 5 * time.Minute
	authTimeout           = 15 * time.Second
	initialBackoff        = 2 * time.Second
	maxBackoff            = 60 * time.Second
	maxIndexEntries       = 10_000
	defaultReadChunkSize  = 512 * 1024  // 512 KiB
	maxReadChunkSize      = 1024 * 1024 // 1 MiB
	maxE2EReadFileBytes   = 50 << 20    // 50 MiB
	maxHashFileBytes      = 256 << 20   // 256 MiB
	maxConcurrentWrites   = 8
	maxWriteFileBytes     = 512 << 20 // 512 MiB
	defaultSTUNServer     = "stun.l.google.com:19302"
	stunTimeout           = 3 * time.Second
	stunCacheTTL          = 5 * time.Minute
	maxP2PSessions        = 32
	p2pSessionTTL         = 10 * time.Minute
	maxRemoteCandidates   = 64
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
	TotalBytes            int64             `json:"totalBytes,omitempty"`
	Seq                   int               `json:"seq,omitempty"`
	DataB64               string            `json:"dataB64,omitempty"`
	NonceB64              string            `json:"nonceB64,omitempty"`
	CiphertextB64         string            `json:"ciphertextB64,omitempty"`
	Done                  bool              `json:"done,omitempty"`
	SessionID             string            `json:"sessionId,omitempty"`
	SDP                   string            `json:"sdp,omitempty"`
	ICECandidates         []json.RawMessage `json:"iceCandidates,omitempty"`
	ICEServers            []json.RawMessage `json:"iceServers,omitempty"`
	ClientEphemeralPubKey string            `json:"clientEphemeralPubKey,omitempty"`
	Candidate             json.RawMessage   `json:"candidate,omitempty"`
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
	Type         string   `json:"type"`
	TotalBytes   uint64   `json:"totalBytes"`
	FreeBytes    uint64   `json:"freeBytes"`
	STUNEndpoint string   `json:"stunEndpoint,omitempty"`
	LocalIPs     []string `json:"localIps,omitempty"`
	E2ESupported bool     `json:"e2eSupported"`
}

type p2pICECandidate struct {
	Candidate string `json:"candidate"`
	Type      string `json:"type"`
	Address   string `json:"address"`
	Port      int    `json:"port,omitempty"`
	Protocol  string `json:"protocol"`
}

type p2pAnswerMsg struct {
	Type                 string            `json:"type"`
	ReqID                string            `json:"reqId"`
	SessionID            string            `json:"sessionId,omitempty"`
	OK                   bool              `json:"ok"`
	DirectSupported      bool              `json:"directSupported"`
	ICECandidates        []p2pICECandidate `json:"iceCandidates"`
	AgentEphemeralPubKey string            `json:"agentEphemeralPubKey,omitempty"`
	AgentEphemeralSig    string            `json:"agentEphemeralSig,omitempty"`
	STUNEndpoint         string            `json:"stunEndpoint,omitempty"`
	Reason               string            `json:"reason,omitempty"`
	Error                string            `json:"error,omitempty"`
}

type p2pSession struct {
	sessionID             string
	agentPriv             *ecdh.PrivateKey
	agentPubB64           string
	clientEphemeralPubKey string
	sessionKey            []byte
	remoteCandidates      []json.RawMessage
	createdAt             time.Time
	lastActivity          time.Time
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

type fsHashResMsg struct {
	Type      string `json:"type"`
	ReqID     string `json:"reqId"`
	OK        bool   `json:"ok"`
	SHA256    string `json:"sha256,omitempty"`
	SizeBytes *int64 `json:"sizeBytes,omitempty"`
	MtimeMs   int64  `json:"mtimeMs,omitempty"`
	Error     string `json:"error,omitempty"`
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

type fsReadE2EChunkMsg struct {
	Type                 string `json:"type"`
	ReqID                string `json:"reqId"`
	Seq                  int    `json:"seq"`
	AgentEphemeralPubKey string `json:"agentEphemeralPubKey,omitempty"`
	NonceB64             string `json:"nonceB64"`
	CiphertextB64        string `json:"ciphertextB64"`
	Done                 bool   `json:"done"`
	TotalBytes           *int64 `json:"totalBytes,omitempty"`
	SHA256               string `json:"sha256,omitempty"`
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

type fsWriteE2EReadyMsg struct {
	Type                 string `json:"type"`
	ReqID                string `json:"reqId"`
	OK                   bool   `json:"ok"`
	AgentEphemeralPubKey string `json:"agentEphemeralPubKey,omitempty"`
	AgentEphemeralSig    string `json:"agentEphemeralSig,omitempty"`
	Error                string `json:"error,omitempty"`
}

type fsWriteE2EAckMsg struct {
	Type      string `json:"type"`
	ReqID     string `json:"reqId"`
	OK        bool   `json:"ok"`
	Done      bool   `json:"done"`
	SizeBytes *int64 `json:"sizeBytes,omitempty"`
	SHA256    string `json:"sha256,omitempty"`
	MtimeMs   int64  `json:"mtimeMs,omitempty"`
	Error     string `json:"error,omitempty"`
}

type activeWrite struct {
	reqID        string
	rootID       string
	relPath      string
	tmpPath      string
	finalPath    string
	file         *os.File
	hasher       hash.Hash
	expectedSz   int64
	written      int64
	nextSeq      int
	lastActivity time.Time
	e2eKey       []byte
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

	netMu         sync.Mutex
	stunEndpoint  string
	stunUpdatedAt time.Time
	stunInFlight  bool

	p2pMu       sync.Mutex
	p2pSessions map[string]*p2pSession

	readSem     chan struct{}
	syncTracker *syncwatch.Tracker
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
		p2pSessions:  make(map[string]*p2pSession),
		readSem:      make(chan struct{}, 8),
		syncTracker:  syncwatch.NewTracker(),
	}
}

func (r *Runner) signEphemeralKey(sessionID, clientPub, agentPub string) string {
	priv, err := agentcrypto.DecodePrivateKey(r.cfg.PrivateKeyB64)
	if err != nil {
		return ""
	}
	msg := fmt.Sprintf("fmkal-e2e-v2-auth:%s:%s:%s", sessionID, clientPub, agentPub)
	return agentcrypto.Sign(priv, []byte(msg))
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

	// Kick off non-blocking STUN discovery on startup so reflexive endpoint
	// is ready for early heartbeats and P2P signaling offers.
	r.refreshSTUNAsync()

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
		case "fs.hash":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				select {
				case r.readSem <- struct{}{}:
					defer func() { <-r.readSem }()
				case <-sessionCtx.Done():
					return
				}
				r.handleFSHash(sessionCtx, ws, m)
			}(msg)
		case "fs.read.start":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				select {
				case r.readSem <- struct{}{}:
					defer func() { <-r.readSem }()
				case <-sessionCtx.Done():
					return
				}
				r.handleFSReadStart(sessionCtx, ws, m)
			}(msg)
		case "fs.read.e2e.start":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				select {
				case r.readSem <- struct{}{}:
					defer func() { <-r.readSem }()
				case <-sessionCtx.Done():
					return
				}
				r.handleFSReadE2EStart(sessionCtx, ws, m)
			}(msg)
		case "fs.write.start":
			r.handleFSWriteStart(ws, msg)
		case "fs.write.chunk":
			r.handleFSWriteChunk(ws, msg)
		case "fs.write.e2e.start":
			r.handleFSWriteE2EStart(ws, msg)
		case "fs.write.e2e.chunk":
			r.handleFSWriteE2EChunk(ws, msg)
		case "p2p.offer":
			wg.Add(1)
			go func(m incomingMessage) {
				defer wg.Done()
				r.handleP2POffer(ws, m)
			}(msg)
		case "p2p.ice":
			r.handleP2PICE(msg)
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
	r.cleanupP2PSessions()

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

	watchTicker := time.NewTicker(watchInterval)
	defer watchTicker.Stop()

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
		case <-watchTicker.C:
			if err := r.watchAndPublishChanged(ctx, ws); err != nil {
				r.logger.Printf("change-watch index publish failed: %v", err)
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
	r.refreshSTUNAsync()
	total, free := r.measureDiskUsage()
	stunEp := r.cachedSTUNEndpoint()
	localIPs := p2p.DiscoverLocalIPs()
	return ws.WriteJSON(heartbeatMsg{
		Type:         "heartbeat",
		TotalBytes:   total,
		FreeBytes:    free,
		STUNEndpoint: stunEp,
		LocalIPs:     localIPs,
		E2ESupported: true,
	})
}

func (r *Runner) cachedSTUNEndpoint() string {
	r.netMu.Lock()
	defer r.netMu.Unlock()
	return r.stunEndpoint
}

func (r *Runner) refreshSTUNAsync() {
	r.netMu.Lock()
	if r.stunInFlight || (!r.stunUpdatedAt.IsZero() && time.Since(r.stunUpdatedAt) < stunCacheTTL) {
		r.netMu.Unlock()
		return
	}
	r.stunInFlight = true
	r.netMu.Unlock()

	go func() {
		ep, err := p2p.DiscoverReflexiveAddress(defaultSTUNServer, stunTimeout)
		now := time.Now()

		r.netMu.Lock()
		r.stunInFlight = false
		r.stunUpdatedAt = now
		if err == nil && ep != "" {
			r.stunEndpoint = ep
		}
		r.netMu.Unlock()

		if err != nil {
			r.logger.Printf("p2p stun discovery (%s) failed: %v", defaultSTUNServer, err)
			return
		}
		r.logger.Printf("p2p stun reflexive endpoint discovered: %s", ep)
	}()
}

func (r *Runner) getOrRefreshSTUN(stunServer string) string {
	if stunServer == "" {
		stunServer = defaultSTUNServer
	}

	r.netMu.Lock()
	if r.stunEndpoint != "" && !r.stunUpdatedAt.IsZero() && time.Since(r.stunUpdatedAt) < stunCacheTTL {
		ep := r.stunEndpoint
		r.netMu.Unlock()
		return ep
	}
	r.netMu.Unlock()

	ep, err := p2p.DiscoverReflexiveAddress(stunServer, stunTimeout)
	now := time.Now()
	if err != nil {
		r.logger.Printf("p2p stun refresh (%s) failed: %v", stunServer, err)
		return r.cachedSTUNEndpoint()
	}

	r.netMu.Lock()
	r.stunEndpoint = ep
	r.stunUpdatedAt = now
	r.netMu.Unlock()
	return ep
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
	return r.publishSnapshots(ctx, ws, false)
}

func (r *Runner) watchAndPublishChanged(ctx context.Context, ws *wsclient.Conn) error {
	return r.publishSnapshots(ctx, ws, true)
}

func (r *Runner) publishSnapshots(ctx context.Context, ws *wsclient.Conn, onlyChanged bool) error {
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

		if onlyChanged && !r.syncTracker.HasChanged(pair.server.ID, entries) {
			continue
		}

		if onlyChanged {
			r.logger.Printf("local changes detected in root=%s (%s): publishing index.snapshot (%d entries)", pair.server.ID, pair.local.Label, len(entries))
		} else {
			r.logger.Printf("publishing index.snapshot for root=%s (%s): %d entries", pair.server.ID, pair.local.Label, len(entries))
		}
		if err := ws.WriteJSON(indexSnapshotMsg{
			Type:    "index.snapshot",
			RootID:  pair.server.ID,
			Entries: entries,
		}); err != nil {
			return fmt.Errorf("send index.snapshot for root %s: %w", pair.server.ID, err)
		}
		r.syncTracker.MarkSynced(pair.server.ID, entries)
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

func (r *Runner) handleFSHash(ctx context.Context, ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsHashResMsg{
			Type:  "fs.hash.res",
			ReqID: msg.ReqID,
			OK:    false,
			Error: errMsg,
		})
	}

	jail, _, err := r.authorizeRoot(msg.RootID, false)
	if err != nil {
		sendErr(err.Error())
		return
	}

	f, info, err := jail.OpenRead(msg.RelativePath)
	if err != nil {
		sendErr(err.Error())
		return
	}
	defer func() { _ = f.Close() }()

	if info.IsDir() {
		sendErr("cannot hash a directory")
		return
	}
	if info.Size() > maxHashFileBytes {
		sendErr(fmt.Sprintf("file size %d exceeds max hash limit %d", info.Size(), maxHashFileBytes))
		return
	}

	if ctx.Err() != nil {
		return
	}

	hasher := sha256.New()
	written, err := io.Copy(hasher, io.LimitReader(f, maxHashFileBytes+1))
	if err != nil {
		sendErr(fmt.Sprintf("hash file: %v", err))
		return
	}
	if written > maxHashFileBytes {
		sendErr(fmt.Sprintf("file size exceeds max hash limit %d", maxHashFileBytes))
		return
	}

	sizeBytes := written
	_ = ws.WriteJSON(fsHashResMsg{
		Type:      "fs.hash.res",
		ReqID:     msg.ReqID,
		OK:        true,
		SHA256:    hex.EncodeToString(hasher.Sum(nil)),
		SizeBytes: &sizeBytes,
		MtimeMs:   info.ModTime().UnixMilli(),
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

func (r *Runner) handleFSReadE2EStart(ctx context.Context, ws *wsclient.Conn, msg incomingMessage) {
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

	if strings.TrimSpace(msg.ClientEphemeralPubKey) == "" {
		sendErr("missing clientEphemeralPubKey")
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, false)
	if err != nil {
		sendErr(err.Error())
		return
	}

	agentPriv, agentPubB64, err := p2p.NewEphemeralKeyPair()
	if err != nil {
		sendErr(fmt.Sprintf("generate ephemeral keypair: %v", err))
		return
	}

	sessionKey, err := p2p.DeriveSessionKey(agentPriv, msg.ClientEphemeralPubKey, msg.ReqID)
	if err != nil {
		sendErr(fmt.Sprintf("derive e2e session key: %v", err))
		return
	}

	f, info, err := jail.OpenRead(msg.RelativePath)
	if err != nil {
		sendErr(err.Error())
		return
	}
	defer func() { _ = f.Close() }()

	if info.Size() > maxE2EReadFileBytes {
		sendErr(fmt.Sprintf("file size %d exceeds max e2e read limit %d", info.Size(), maxE2EReadFileBytes))
		return
	}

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
			if totalRead+int64(n) > maxE2EReadFileBytes {
				sendErr(fmt.Sprintf("file size exceeds max e2e read limit %d", maxE2EReadFileBytes))
				return
			}
			_, _ = hasher.Write(buf[:n])
			totalRead += int64(n)
			aad := []byte(fmt.Sprintf("%s:%d", msg.ReqID, seq))
			nonceB64, ciphertextB64, encErr := p2p.EncryptChunk(sessionKey, buf[:n], aad)
			if encErr != nil {
				sendErr(fmt.Sprintf("encrypt chunk: %v", encErr))
				return
			}
			pubKey := ""
			if seq == 0 {
				pubKey = agentPubB64
			}
			if err := ws.WriteJSON(fsReadE2EChunkMsg{
				Type:                 "fs.read.e2e.chunk",
				ReqID:                msg.ReqID,
				Seq:                  seq,
				AgentEphemeralPubKey: pubKey,
				NonceB64:             nonceB64,
				CiphertextB64:        ciphertextB64,
				Done:                 false,
			}); err != nil {
				return
			}
			seq++

		case errors.Is(readErr, io.ErrUnexpectedEOF):
			if totalRead+int64(n) > maxE2EReadFileBytes {
				sendErr(fmt.Sprintf("file size exceeds max e2e read limit %d", maxE2EReadFileBytes))
				return
			}
			_, _ = hasher.Write(buf[:n])
			totalRead += int64(n)
			aad := []byte(fmt.Sprintf("%s:%d", msg.ReqID, seq))
			nonceB64, ciphertextB64, encErr := p2p.EncryptChunk(sessionKey, buf[:n], aad)
			if encErr != nil {
				sendErr(fmt.Sprintf("encrypt chunk: %v", encErr))
				return
			}
			pubKey := ""
			if seq == 0 {
				pubKey = agentPubB64
			}
			total := totalRead
			_ = ws.WriteJSON(fsReadE2EChunkMsg{
				Type:                 "fs.read.e2e.chunk",
				ReqID:                msg.ReqID,
				Seq:                  seq,
				AgentEphemeralPubKey: pubKey,
				NonceB64:             nonceB64,
				CiphertextB64:        ciphertextB64,
				Done:                 true,
				TotalBytes:           &total,
				SHA256:               hex.EncodeToString(hasher.Sum(nil)),
			})
			return

		case errors.Is(readErr, io.EOF):
			aad := []byte(fmt.Sprintf("%s:%d", msg.ReqID, seq))
			nonceB64, ciphertextB64, encErr := p2p.EncryptChunk(sessionKey, []byte{}, aad)
			if encErr != nil {
				sendErr(fmt.Sprintf("encrypt chunk: %v", encErr))
				return
			}
			pubKey := ""
			if seq == 0 {
				pubKey = agentPubB64
			}
			total := totalRead
			_ = ws.WriteJSON(fsReadE2EChunkMsg{
				Type:                 "fs.read.e2e.chunk",
				ReqID:                msg.ReqID,
				Seq:                  seq,
				AgentEphemeralPubKey: pubKey,
				NonceB64:             nonceB64,
				CiphertextB64:        ciphertextB64,
				Done:                 true,
				TotalBytes:           &total,
				SHA256:               hex.EncodeToString(hasher.Sum(nil)),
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

	if len(w.e2eKey) > 0 {
		abortLocked("write request requires e2e encrypted chunks")
		return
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

	if w.expectedSz >= 0 && w.written != w.expectedSz {
		_ = w.file.Close()
		_ = os.Remove(w.tmpPath)
		sendErr(fmt.Sprintf("e2e upload size mismatch: expected %d bytes, got %d", w.expectedSz, w.written))
		return
	}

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

func (r *Runner) reapStaleWritesLocked(now time.Time) {
	for id, aw := range r.activeWrites {
		if now.Sub(aw.lastActivity) > 2*time.Minute {
			if aw.file != nil {
				_ = aw.file.Close()
			}
			if aw.tmpPath != "" {
				_ = os.Remove(aw.tmpPath)
			}
			delete(r.activeWrites, id)
		}
	}
}

func (r *Runner) handleFSWriteE2EStart(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsWriteE2EReadyMsg{
			Type:  "fs.write.e2e.ready",
			ReqID: msg.ReqID,
			OK:    false,
			Error: errMsg,
		})
	}

	if msg.TotalBytes < 0 || msg.TotalBytes > maxWriteFileBytes {
		sendErr(fmt.Sprintf("file size %d exceeds max limit %d", msg.TotalBytes, maxWriteFileBytes))
		return
	}

	if strings.TrimSpace(msg.ClientEphemeralPubKey) == "" {
		sendErr("missing clientEphemeralPubKey")
		return
	}

	jail, _, err := r.authorizeRoot(msg.RootID, true)
	if err != nil {
		sendErr(err.Error())
		return
	}

	r.writesMu.Lock()
	r.reapStaleWritesLocked(time.Now())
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

	agentPriv, agentPubB64, err := p2p.NewEphemeralKeyPair()
	if err != nil {
		sendErr(fmt.Sprintf("generate ephemeral keypair: %v", err))
		return
	}

	sessionKey, err := p2p.DeriveSessionKey(agentPriv, msg.ClientEphemeralPubKey, msg.ReqID)
	if err != nil {
		sendErr(fmt.Sprintf("derive e2e session key: %v", err))
		return
	}

	tmpPath, finalPath, f, err := jail.CreateTempWrite(msg.RelativePath, msg.ReqID)
	if err != nil {
		sendErr(err.Error())
		return
	}

	now := time.Now()
	r.writesMu.Lock()
	r.reapStaleWritesLocked(now)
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
		e2eKey:       sessionKey,
	}
	r.writesMu.Unlock()

	_ = ws.WriteJSON(fsWriteE2EReadyMsg{
		Type:                 "fs.write.e2e.ready",
		ReqID:                msg.ReqID,
		OK:                   true,
		AgentEphemeralPubKey: agentPubB64,
		AgentEphemeralSig:    r.signEphemeralKey(msg.ReqID, msg.ClientEphemeralPubKey, agentPubB64),
	})
}

func (r *Runner) handleFSWriteE2EChunk(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(fsWriteE2EAckMsg{
			Type:  "fs.write.e2e.ack",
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
	if len(w.e2eKey) != 32 {
		r.writesMu.Unlock()
		sendErr("write request is not initialized for e2e")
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

	aad := []byte(fmt.Sprintf("%s:%d", msg.ReqID, msg.Seq))
	plaintext, err := p2p.DecryptChunk(w.e2eKey, msg.NonceB64, msg.CiphertextB64, aad)
	if err != nil {
		r.logger.Printf("e2e write chunk decrypt failed reqId=%s seq=%d: %v", msg.ReqID, msg.Seq, err)
		abortLocked("e2e decryption failed")
		return
	}

	if w.written+int64(len(plaintext)) > maxWriteFileBytes {
		abortLocked(fmt.Sprintf("upload exceeds max file size %d", maxWriteFileBytes))
		return
	}

	if len(plaintext) > 0 {
		if _, err := w.file.Write(plaintext); err != nil {
			abortLocked(fmt.Sprintf("write chunk: %v", err))
			return
		}
		_, _ = w.hasher.Write(plaintext)
		w.written += int64(len(plaintext))
	}

	w.nextSeq++

	if !msg.Done {
		r.writesMu.Unlock()
		_ = ws.WriteJSON(fsWriteE2EAckMsg{
			Type:  "fs.write.e2e.ack",
			ReqID: msg.ReqID,
			OK:    true,
			Done:  false,
		})
		return
	}

	delete(r.activeWrites, msg.ReqID)
	r.writesMu.Unlock()

	if w.expectedSz >= 0 && w.written != w.expectedSz {
		_ = w.file.Close()
		_ = os.Remove(w.tmpPath)
		sendErr(fmt.Sprintf("e2e upload size mismatch: expected %d bytes, got %d", w.expectedSz, w.written))
		return
	}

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
	_ = ws.WriteJSON(fsWriteE2EAckMsg{
		Type:      "fs.write.e2e.ack",
		ReqID:     msg.ReqID,
		OK:        true,
		Done:      true,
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

func (r *Runner) handleP2POffer(ws *wsclient.Conn, msg incomingMessage) {
	if msg.ReqID == "" {
		return
	}

	sessionID := strings.TrimSpace(msg.SessionID)
	if sessionID == "" {
		sessionID = msg.ReqID
	}

	sendErr := func(errMsg string) {
		_ = ws.WriteJSON(p2pAnswerMsg{
			Type:            "p2p.answer",
			ReqID:           msg.ReqID,
			SessionID:       sessionID,
			OK:              false,
			DirectSupported: false,
			ICECandidates:   []p2pICECandidate{},
			Error:           errMsg,
		})
	}

	// Discover local LAN host candidates and refresh/read STUN reflexive endpoint.
	localIPs := p2p.DiscoverLocalIPs()
	stunServer := extractSTUNServer(msg.ICEServers)
	stunEndpoint := r.getOrRefreshSTUN(stunServer)

	candidates := make([]p2pICECandidate, 0, len(localIPs)+1)
	for i, ip := range localIPs {
		candidates = append(candidates, p2pICECandidate{
			Candidate: fmt.Sprintf("candidate:host-%d 1 udp 2122260223 %s 0 typ host", i+1, ip),
			Type:      "host",
			Address:   ip,
			Port:      0,
			Protocol:  "udp",
		})
	}
	if stunEndpoint != "" {
		if host, portStr, err := net.SplitHostPort(stunEndpoint); err == nil {
			port, _ := strconv.Atoi(portStr)
			candidates = append(candidates, p2pICECandidate{
				Candidate: fmt.Sprintf("candidate:srflx-1 1 udp 1686052607 %s %d typ srflx", host, port),
				Type:      "srflx",
				Address:   host,
				Port:      port,
				Protocol:  "udp",
			})
		}
	}

	// Generate ephemeral X25519 keypair and derive AES-256-GCM session key if client key is provided.
	agentPriv, agentPubB64, err := p2p.NewEphemeralKeyPair()
	if err != nil {
		sendErr(fmt.Sprintf("generate ephemeral keypair: %v", err))
		return
	}

	var sessionKey []byte
	if msg.ClientEphemeralPubKey != "" {
		sessionKey, err = p2p.DeriveSessionKey(agentPriv, msg.ClientEphemeralPubKey, sessionID)
		if err != nil {
			sendErr(fmt.Sprintf("derive e2e session key: %v", err))
			return
		}
	}

	remoteCands := make([]json.RawMessage, 0, len(msg.ICECandidates))
	for _, c := range msg.ICECandidates {
		if len(remoteCands) >= maxRemoteCandidates {
			break
		}
		copied := make(json.RawMessage, len(c))
		copy(copied, c)
		remoteCands = append(remoteCands, copied)
	}

	now := time.Now()
	r.p2pMu.Lock()
	r.reapP2PSessionsLocked(now)
	if _, exists := r.p2pSessions[sessionID]; !exists && len(r.p2pSessions) >= maxP2PSessions {
		r.evictOldestP2PSessionLocked()
	}
	r.p2pSessions[sessionID] = &p2pSession{
		sessionID:             sessionID,
		agentPriv:             agentPriv,
		agentPubB64:           agentPubB64,
		clientEphemeralPubKey: msg.ClientEphemeralPubKey,
		sessionKey:            sessionKey,
		remoteCandidates:      remoteCands,
		createdAt:             now,
		lastActivity:          now,
	}
	r.p2pMu.Unlock()

	r.logger.Printf("p2p.offer session=%s localIps=%d stun=%q e2eKeyReady=%t", sessionID, len(localIPs), stunEndpoint, len(sessionKey) == 32)

	// Direct WebRTC DataChannel hook point: pure-Go agent currently advertises
	// verified STUN/LAN candidates + X25519 E2E session key with seamless encrypted relay fallback.
	_ = ws.WriteJSON(p2pAnswerMsg{
		Type:                 "p2p.answer",
		ReqID:                msg.ReqID,
		SessionID:            sessionID,
		OK:                   true,
		DirectSupported:      false,
		ICECandidates:        candidates,
		AgentEphemeralPubKey: agentPubB64,
		AgentEphemeralSig:    r.signEphemeralKey(sessionID, msg.ClientEphemeralPubKey, agentPubB64),
		STUNEndpoint:         stunEndpoint,
		Reason:               "E2E_RELAY_READY",
	})
}

func (r *Runner) handleP2PICE(msg incomingMessage) {
	sessionID := strings.TrimSpace(msg.SessionID)
	if sessionID == "" || len(msg.Candidate) == 0 {
		return
	}

	now := time.Now()
	r.p2pMu.Lock()
	r.reapP2PSessionsLocked(now)
	sess, ok := r.p2pSessions[sessionID]
	if ok {
		sess.lastActivity = now
		if len(sess.remoteCandidates) < maxRemoteCandidates {
			copied := make(json.RawMessage, len(msg.Candidate))
			copy(copied, msg.Candidate)
			sess.remoteCandidates = append(sess.remoteCandidates, copied)
		}
		count := len(sess.remoteCandidates)
		r.p2pMu.Unlock()
		r.logger.Printf("p2p.ice stored remote candidate for session=%s (total=%d)", sessionID, count)
		return
	}
	r.p2pMu.Unlock()
	r.logger.Printf("p2p.ice ignored candidate for unknown/expired session=%s", sessionID)
}

func (r *Runner) reapP2PSessionsLocked(now time.Time) {
	for id, sess := range r.p2pSessions {
		if now.Sub(sess.lastActivity) > p2pSessionTTL {
			delete(r.p2pSessions, id)
		}
	}
}

func (r *Runner) evictOldestP2PSessionLocked() {
	var oldestID string
	var oldestTime time.Time
	for id, sess := range r.p2pSessions {
		if oldestID == "" || sess.lastActivity.Before(oldestTime) {
			oldestID = id
			oldestTime = sess.lastActivity
		}
	}
	if oldestID != "" {
		delete(r.p2pSessions, oldestID)
	}
}

func (r *Runner) cleanupP2PSessions() {
	r.p2pMu.Lock()
	defer r.p2pMu.Unlock()
	for id := range r.p2pSessions {
		delete(r.p2pSessions, id)
	}
}

// extractSTUNServer inspects RTCIceServer JSON entries and returns the first
// valid "host:port" STUN server address, or defaultSTUNServer if none found.
func extractSTUNServer(iceServers []json.RawMessage) string {
	for _, raw := range iceServers {
		var entry struct {
			URLs json.RawMessage `json:"urls"`
		}
		if err := json.Unmarshal(raw, &entry); err != nil || len(entry.URLs) == 0 {
			continue
		}

		var urls []string
		var single string
		if err := json.Unmarshal(entry.URLs, &single); err == nil {
			urls = []string{single}
		} else if err := json.Unmarshal(entry.URLs, &urls); err != nil {
			continue
		}

		for _, u := range urls {
			u = strings.TrimSpace(u)
			lower := strings.ToLower(u)
			if !strings.HasPrefix(lower, "stun:") {
				continue
			}
			addr := strings.TrimPrefix(u[5:], "//")
			if addr == "" {
				continue
			}
			if _, _, err := net.SplitHostPort(addr); err == nil {
				return addr
			}
			return net.JoinHostPort(addr, "3478")
		}
	}
	return defaultSTUNServer
}
