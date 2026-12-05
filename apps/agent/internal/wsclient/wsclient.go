package wsclient

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	// RFC 6455 WebSocket opcodes.
	OpcodeContinuation byte = 0x0
	OpcodeText         byte = 0x1
	OpcodeBinary       byte = 0x2
	OpcodeClose        byte = 0x8
	OpcodePing         byte = 0x9
	OpcodePong         byte = 0xA

	wsGUID                 = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
	defaultMaxMessageBytes = 16 << 20 // 16 MiB
)

// Conn is a pure-Go RFC 6455 WebSocket client connection.
type Conn struct {
	conn            net.Conn
	br              *bufio.Reader
	writeMu         sync.Mutex
	closeOnce       sync.Once
	maxMessageBytes int64
}

// Dial connects to a ws:// or wss:// endpoint and performs the RFC 6455
// HTTP/1.1 WebSocket upgrade handshake.
func Dial(ctx context.Context, rawURL string, headers http.Header) (*Conn, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("wsclient: parse url: %w", err)
	}

	scheme := strings.ToLower(u.Scheme)
	var useTLS bool
	var defaultPort string
	switch scheme {
	case "ws":
		useTLS = false
		defaultPort = "80"
	case "wss":
		useTLS = true
		defaultPort = "443"
	default:
		return nil, fmt.Errorf("wsclient: unsupported scheme %q", u.Scheme)
	}

	host := u.Hostname()
	if host == "" {
		return nil, errors.New("wsclient: missing host in url")
	}

	// Enforce wss:// for public/remote servers unless FMKAL_ALLOW_INSECURE_WS=true
	if !useTLS && !isLocalOrPrivateHost(host) && !strings.EqualFold(strings.TrimSpace(os.Getenv("FMKAL_ALLOW_INSECURE_WS")), "true") {
		return nil, fmt.Errorf("wsclient: refusing insecure ws:// connection to remote host %q (use wss:// or set FMKAL_ALLOW_INSECURE_WS=true)", host)
	}
	port := u.Port()
	if port == "" {
		port = defaultPort
	}
	addr := net.JoinHostPort(host, port)

	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
	}
	rawConn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("wsclient: dial %s: %w", addr, err)
	}

	conn := rawConn
	if useTLS {
		tlsConn := tls.Client(rawConn, &tls.Config{
			ServerName: host,
			MinVersion: tls.VersionTLS12,
		})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = rawConn.Close()
			return nil, fmt.Errorf("wsclient: tls handshake: %w", err)
		}
		conn = tlsConn
	}

	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	} else {
		_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
	}

	keyBytes := make([]byte, 16)
	if _, err := rand.Read(keyBytes); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: generate key: %w", err)
	}
	wsKey := base64.StdEncoding.EncodeToString(keyBytes)

	reqURI := u.RequestURI()
	if reqURI == "" {
		reqURI = "/"
	}

	var reqBuf strings.Builder
	fmt.Fprintf(&reqBuf, "GET %s HTTP/1.1\r\n", reqURI)
	fmt.Fprintf(&reqBuf, "Host: %s\r\n", u.Host)
	reqBuf.WriteString("Upgrade: websocket\r\n")
	reqBuf.WriteString("Connection: Upgrade\r\n")
	fmt.Fprintf(&reqBuf, "Sec-WebSocket-Key: %s\r\n", wsKey)
	reqBuf.WriteString("Sec-WebSocket-Version: 13\r\n")
	for k, vals := range headers {
		lk := strings.ToLower(k)
		if lk == "host" || lk == "upgrade" || lk == "connection" || lk == "sec-websocket-key" || lk == "sec-websocket-version" {
			continue
		}
		for _, v := range vals {
			fmt.Fprintf(&reqBuf, "%s: %s\r\n", k, v)
		}
	}
	reqBuf.WriteString("\r\n")

	if _, err := io.WriteString(conn, reqBuf.String()); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: write upgrade request: %w", err)
	}

	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodGet})
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: read upgrade response: %w", err)
	}
	if resp.Body != nil {
		_ = resp.Body.Close()
	}

	if resp.StatusCode != http.StatusSwitchingProtocols {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: unexpected upgrade status %d %s", resp.StatusCode, resp.Status)
	}
	if !strings.EqualFold(strings.TrimSpace(resp.Header.Get("Upgrade")), "websocket") {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: invalid Upgrade header %q", resp.Header.Get("Upgrade"))
	}
	if !headerContainsToken(resp.Header.Get("Connection"), "upgrade") {
		_ = conn.Close()
		return nil, fmt.Errorf("wsclient: invalid Connection header %q", resp.Header.Get("Connection"))
	}
	expectedAccept := computeAcceptKey(wsKey)
	if strings.TrimSpace(resp.Header.Get("Sec-WebSocket-Accept")) != expectedAccept {
		_ = conn.Close()
		return nil, errors.New("wsclient: Sec-WebSocket-Accept mismatch")
	}

	// Clear handshake deadline for steady-state framing.
	_ = conn.SetDeadline(time.Time{})

	return &Conn{
		conn:            conn,
		br:              br,
		maxMessageBytes: defaultMaxMessageBytes,
	}, nil
}

func isLocalOrPrivateHost(host string) bool {
	lower := strings.ToLower(strings.TrimSpace(host))
	if lower == "localhost" || strings.HasSuffix(lower, ".local") {
		return true
	}
	ip := net.ParseIP(lower)
	if ip == nil {
		return false
	}
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast()
}

// SetReadDeadline sets the read deadline on the underlying network connection.
func (c *Conn) SetReadDeadline(t time.Time) error {
	return c.conn.SetReadDeadline(t)
}

// SetWriteDeadline sets the write deadline on the underlying network connection.
func (c *Conn) SetWriteDeadline(t time.Time) error {
	return c.conn.SetWriteDeadline(t)
}

// ReadMessage reads the next complete data message (text or binary),
// automatically handling interleaved ping/pong and close control frames.
func (c *Conn) ReadMessage() (byte, []byte, error) {
	var msgOpcode byte
	var fragments []byte
	inFragment := false

	for {
		fin, opcode, payload, err := c.readFrame()
		if err != nil {
			return 0, nil, err
		}

		switch opcode {
		case OpcodePing:
			_ = c.writeFrame(OpcodePong, payload)
			continue
		case OpcodePong:
			continue
		case OpcodeClose:
			// Echo a normal close frame on a best-effort basis.
			_ = c.writeCloseFrame(1000)
			return 0, nil, io.EOF
		case OpcodeText, OpcodeBinary:
			if inFragment {
				return 0, nil, errors.New("wsclient: unexpected data frame during fragmentation")
			}
			if fin {
				return opcode, payload, nil
			}
			inFragment = true
			msgOpcode = opcode
			fragments = append(fragments[:0], payload...)
		case OpcodeContinuation:
			if !inFragment {
				return 0, nil, errors.New("wsclient: unexpected continuation frame")
			}
			if int64(len(fragments))+int64(len(payload)) > c.maxMessageBytes {
				return 0, nil, errors.New("wsclient: fragmented message exceeds max size")
			}
			fragments = append(fragments, payload...)
			if fin {
				return msgOpcode, fragments, nil
			}
		default:
			return 0, nil, fmt.Errorf("wsclient: unsupported opcode 0x%x", opcode)
		}
	}
}

// ReadJSON reads the next WebSocket message and decodes it as JSON into v.
func (c *Conn) ReadJSON(v any) error {
	_, payload, err := c.ReadMessage()
	if err != nil {
		return err
	}
	if err := json.Unmarshal(payload, v); err != nil {
		return fmt.Errorf("wsclient: decode json: %w", err)
	}
	return nil
}

// WriteJSON marshals v as JSON and sends it in a masked RFC 6455 text frame.
func (c *Conn) WriteJSON(v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return fmt.Errorf("wsclient: encode json: %w", err)
	}
	return c.writeFrame(OpcodeText, payload)
}

// WritePing sends a masked RFC 6455 ping frame.
func (c *Conn) WritePing(payload []byte) error {
	if len(payload) > 125 {
		return errors.New("wsclient: ping payload exceeds 125 bytes")
	}
	return c.writeFrame(OpcodePing, payload)
}

// Close sends a WebSocket close frame and closes the underlying connection.
func (c *Conn) Close() error {
	var closeErr error
	c.closeOnce.Do(func() {
		_ = c.writeCloseFrame(1000)
		closeErr = c.conn.Close()
	})
	return closeErr
}

func (c *Conn) readFrame() (fin bool, opcode byte, payload []byte, err error) {
	var hdr [2]byte
	if _, err := io.ReadFull(c.br, hdr[:]); err != nil {
		return false, 0, nil, err
	}

	fin = hdr[0]&0x80 != 0
	if hdr[0]&0x70 != 0 {
		return false, 0, nil, errors.New("wsclient: non-zero RSV bits not supported")
	}
	opcode = hdr[0] & 0x0f
	masked := hdr[1]&0x80 != 0
	length := uint64(hdr[1] & 0x7f)

	isControl := opcode >= 0x8
	if isControl && !fin {
		return false, 0, nil, errors.New("wsclient: fragmented control frame")
	}

	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(c.br, ext[:]); err != nil {
			return false, 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
		if length&(1<<63) != 0 {
			return false, 0, nil, errors.New("wsclient: invalid 64-bit frame length")
		}
	}

	if isControl && length > 125 {
		return false, 0, nil, errors.New("wsclient: control frame payload exceeds 125 bytes")
	}
	if length > uint64(c.maxMessageBytes) {
		return false, 0, nil, fmt.Errorf("wsclient: frame payload %d exceeds max %d", length, c.maxMessageBytes)
	}

	var maskKey [4]byte
	if masked {
		if _, err := io.ReadFull(c.br, maskKey[:]); err != nil {
			return false, 0, nil, err
		}
	}

	payload = make([]byte, length)
	if length > 0 {
		if _, err := io.ReadFull(c.br, payload); err != nil {
			return false, 0, nil, err
		}
		if masked {
			for i := range payload {
				payload[i] ^= maskKey[i%4]
			}
		}
	}

	return fin, opcode, payload, nil
}

func (c *Conn) writeCloseFrame(statusCode uint16) error {
	var body [2]byte
	binary.BigEndian.PutUint16(body[:], statusCode)
	return c.writeFrameWithTimeout(OpcodeClose, body[:], 2*time.Second)
}

func (c *Conn) writeFrame(opcode byte, payload []byte) error {
	return c.writeFrameWithTimeout(opcode, payload, 30*time.Second)
}

func (c *Conn) writeFrameWithTimeout(opcode byte, payload []byte, timeout time.Duration) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()

	if timeout > 0 {
		_ = c.conn.SetWriteDeadline(time.Now().Add(timeout))
		defer func() { _ = c.conn.SetWriteDeadline(time.Time{}) }()
	}

	var maskKey [4]byte
	if _, err := rand.Read(maskKey[:]); err != nil {
		return fmt.Errorf("wsclient: generate mask key: %w", err)
	}

	n := len(payload)
	header := make([]byte, 0, 14)
	header = append(header, 0x80|opcode) // FIN=1

	switch {
	case n <= 125:
		header = append(header, 0x80|byte(n)) // MASK=1
	case n <= 65535:
		header = append(header, 0x80|126)
		var ext [2]byte
		binary.BigEndian.PutUint16(ext[:], uint16(n))
		header = append(header, ext[:]...)
	default:
		header = append(header, 0x80|127)
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		header = append(header, ext[:]...)
	}

	header = append(header, maskKey[:]...)

	frame := make([]byte, len(header)+n)
	copy(frame, header)
	for i := 0; i < n; i++ {
		frame[len(header)+i] = payload[i] ^ maskKey[i%4]
	}

	if err := writeAll(c.conn, frame); err != nil {
		return fmt.Errorf("wsclient: write frame: %w", err)
	}
	return nil
}

func writeAll(w io.Writer, data []byte) error {
	for len(data) > 0 {
		n, err := w.Write(data)
		if err != nil {
			return err
		}
		data = data[n:]
	}
	return nil
}

func computeAcceptKey(key string) string {
	h := sha1.New()
	_, _ = io.WriteString(h, key+wsGUID)
	return base64.StdEncoding.EncodeToString(h.Sum(nil))
}

func headerContainsToken(headerVal, token string) bool {
	for _, part := range strings.Split(headerVal, ",") {
		if strings.EqualFold(strings.TrimSpace(part), token) {
			return true
		}
	}
	return false
}
