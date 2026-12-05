package wsclient

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"testing"
	"time"
)

func TestDialReadWriteAndPingPong(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	serverErrCh := make(chan error, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			serverErrCh <- err
			return
		}
		defer conn.Close()

		br := bufio.NewReader(conn)
		req, err := http.ReadRequest(br)
		if err != nil {
			serverErrCh <- fmt.Errorf("read request: %w", err)
			return
		}
		key := req.Header.Get("Sec-WebSocket-Key")
		accept := computeAcceptKey(key)

		resp := fmt.Sprintf(
			"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n",
			accept,
		)
		if _, err := io.WriteString(conn, resp); err != nil {
			serverErrCh <- err
			return
		}

		// Send a server Ping first; client ReadJSON must auto-reply Pong.
		pingPayload := []byte("hi")
		pingFrame := append([]byte{0x80 | OpcodePing, byte(len(pingPayload))}, pingPayload...)
		if _, err := conn.Write(pingFrame); err != nil {
			serverErrCh <- err
			return
		}

		// Expect masked Pong from client.
		op, pongData, masked, err := readServerSideFrame(br)
		if err != nil {
			serverErrCh <- fmt.Errorf("read pong: %w", err)
			return
		}
		if !masked || op != OpcodePong || string(pongData) != "hi" {
			serverErrCh <- fmt.Errorf("unexpected pong: masked=%v op=0x%x data=%q", masked, op, string(pongData))
			return
		}

		// Send JSON text frame to client.
		msg := []byte(`{"type":"auth.challenge","nonce":"deadbeef"}`)
		textFrame := make([]byte, 0, 2+len(msg))
		textFrame = append(textFrame, 0x80|OpcodeText, byte(len(msg)))
		textFrame = append(textFrame, msg...)
		if _, err := conn.Write(textFrame); err != nil {
			serverErrCh <- err
			return
		}

		// Read masked JSON response from client.
		op, clientData, masked, err := readServerSideFrame(br)
		if err != nil {
			serverErrCh <- fmt.Errorf("read client json: %w", err)
			return
		}
		if !masked || op != OpcodeText || string(clientData) != `{"ok":true}` {
			serverErrCh <- fmt.Errorf("unexpected client frame: masked=%v op=0x%x data=%q", masked, op, string(clientData))
			return
		}

		serverErrCh <- nil
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	wsURL := "ws://" + ln.Addr().String() + "/agent-ws"
	ws, err := Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("Dial failed: %v", err)
	}
	defer ws.Close()

	var incoming map[string]string
	if err := ws.ReadJSON(&incoming); err != nil {
		t.Fatalf("ReadJSON failed: %v", err)
	}
	if incoming["type"] != "auth.challenge" || incoming["nonce"] != "deadbeef" {
		t.Fatalf("unexpected incoming JSON: %+v", incoming)
	}

	if err := ws.WriteJSON(map[string]bool{"ok": true}); err != nil {
		t.Fatalf("WriteJSON failed: %v", err)
	}

	if err := <-serverErrCh; err != nil {
		t.Fatalf("server assertion failed: %v", err)
	}
}

func readServerSideFrame(br *bufio.Reader) (byte, []byte, bool, error) {
	var hdr [2]byte
	if _, err := io.ReadFull(br, hdr[:]); err != nil {
		return 0, nil, false, err
	}
	op := hdr[0] & 0x0f
	masked := hdr[1]&0x80 != 0
	length := uint64(hdr[1] & 0x7f)
	switch length {
	case 126:
		var ext [2]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, false, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err := io.ReadFull(br, ext[:]); err != nil {
			return 0, nil, false, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	var mask [4]byte
	if masked {
		if _, err := io.ReadFull(br, mask[:]); err != nil {
			return 0, nil, false, err
		}
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(br, payload); err != nil {
		return 0, nil, false, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= mask[i%4]
		}
	}
	return op, payload, masked, nil
}
