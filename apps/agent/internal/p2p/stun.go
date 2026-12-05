package p2p

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"time"
)

const (
	stunHeaderSize             = 20
	stunBindingRequest         = 0x0001
	stunBindingSuccessResponse = 0x0101
	stunMagicCookie            = 0x2112A442

	stunAttrMappedAddress    = 0x0001
	stunAttrXORMappedAddress = 0x0020

	stunFamilyIPv4 = 0x01
	stunFamilyIPv6 = 0x02

	defaultSTUNTimeout = 3 * time.Second
)

// DiscoverReflexiveAddress sends a pure-Go RFC 5389 STUN Binding Request over
// UDP to stunServer (e.g. "stun.l.google.com:19302") and returns the discovered
// server-reflexive "ip:port" address.
func DiscoverReflexiveAddress(stunServer string, timeout time.Duration) (string, error) {
	if stunServer == "" {
		return "", errors.New("stun server address is empty")
	}
	if timeout <= 0 {
		timeout = defaultSTUNTimeout
	}

	conn, err := net.DialTimeout("udp", stunServer, timeout)
	if err != nil {
		return "", fmt.Errorf("dial stun server %q: %w", stunServer, err)
	}
	defer func() { _ = conn.Close() }()

	if err := conn.SetDeadline(time.Now().Add(timeout)); err != nil {
		return "", fmt.Errorf("set stun deadline: %w", err)
	}

	req, txID, err := buildBindingRequest()
	if err != nil {
		return "", err
	}

	if _, err := conn.Write(req); err != nil {
		return "", fmt.Errorf("write stun binding request: %w", err)
	}

	buf := make([]byte, 1500)
	n, err := conn.Read(buf)
	if err != nil {
		return "", fmt.Errorf("read stun binding response: %w", err)
	}

	return parseBindingResponse(buf[:n], txID)
}

// buildBindingRequest constructs a 20-byte RFC 5389 STUN Binding Request header
// with a cryptographically random 12-byte transaction ID.
func buildBindingRequest() ([]byte, []byte, error) {
	pkt := make([]byte, stunHeaderSize)
	binary.BigEndian.PutUint16(pkt[0:2], stunBindingRequest)
	binary.BigEndian.PutUint16(pkt[2:4], 0)
	binary.BigEndian.PutUint32(pkt[4:8], stunMagicCookie)
	if _, err := rand.Read(pkt[8:20]); err != nil {
		return nil, nil, fmt.Errorf("generate stun transaction id: %w", err)
	}
	txID := make([]byte, 12)
	copy(txID, pkt[8:20])
	return pkt, txID, nil
}

// parseBindingResponse validates an RFC 5389 STUN Binding Success Response and
// decodes XOR-MAPPED-ADDRESS (0x0020), falling back to MAPPED-ADDRESS (0x0001).
func parseBindingResponse(pkt []byte, expectedTxID []byte) (string, error) {
	if len(pkt) < stunHeaderSize {
		return "", fmt.Errorf("stun response too short: got %d bytes, want at least %d", len(pkt), stunHeaderSize)
	}
	if len(expectedTxID) != 12 {
		return "", fmt.Errorf("invalid expected transaction id length: got %d, want 12", len(expectedTxID))
	}

	msgType := binary.BigEndian.Uint16(pkt[0:2])
	if msgType != stunBindingSuccessResponse {
		return "", fmt.Errorf("unexpected stun message type: 0x%04x", msgType)
	}

	msgLen := int(binary.BigEndian.Uint16(pkt[2:4]))
	if stunHeaderSize+msgLen > len(pkt) {
		return "", fmt.Errorf("truncated stun payload: header declares %d attribute bytes, packet has %d", msgLen, len(pkt)-stunHeaderSize)
	}

	cookie := binary.BigEndian.Uint32(pkt[4:8])
	if cookie != stunMagicCookie {
		return "", fmt.Errorf("invalid stun magic cookie: 0x%08x", cookie)
	}

	if !bytes.Equal(pkt[8:20], expectedTxID) {
		return "", errors.New("stun transaction id mismatch")
	}

	var fallbackAddr string
	offset := stunHeaderSize
	end := stunHeaderSize + msgLen

	for offset+4 <= end {
		attrType := binary.BigEndian.Uint16(pkt[offset : offset+2])
		attrLen := int(binary.BigEndian.Uint16(pkt[offset+2 : offset+4]))
		valStart := offset + 4
		valEnd := valStart + attrLen
		if valEnd > end {
			return "", fmt.Errorf("truncated stun attribute 0x%04x: length %d exceeds message bounds", attrType, attrLen)
		}

		val := pkt[valStart:valEnd]
		switch attrType {
		case stunAttrXORMappedAddress:
			addr, err := decodeXORMappedAddress(val, pkt[4:20])
			if err == nil {
				return addr, nil
			}
		case stunAttrMappedAddress:
			if fallbackAddr == "" {
				if addr, err := decodeMappedAddress(val); err == nil {
					fallbackAddr = addr
				}
			}
		}

		// Attributes are padded to 4-byte boundaries per RFC 5389 Section 15.
		paddedLen := (attrLen + 3) &^ 3
		offset = valStart + paddedLen
	}

	if fallbackAddr != "" {
		return fallbackAddr, nil
	}
	return "", errors.New("stun response missing XOR-MAPPED-ADDRESS and MAPPED-ADDRESS")
}

func decodeXORMappedAddress(val []byte, cookieAndTxID []byte) (string, error) {
	if len(val) < 4 {
		return "", errors.New("xor-mapped-address too short")
	}
	family := val[1]
	xPort := binary.BigEndian.Uint16(val[2:4])
	port := xPort ^ uint16(stunMagicCookie>>16)

	switch family {
	case stunFamilyIPv4:
		if len(val) < 8 {
			return "", errors.New("ipv4 xor-mapped-address too short")
		}
		ip := make(net.IP, 4)
		for i := 0; i < 4; i++ {
			ip[i] = val[4+i] ^ cookieAndTxID[i]
		}
		return net.JoinHostPort(ip.String(), strconv.Itoa(int(port))), nil

	case stunFamilyIPv6:
		if len(val) < 20 {
			return "", errors.New("ipv6 xor-mapped-address too short")
		}
		ip := make(net.IP, 16)
		for i := 0; i < 16; i++ {
			ip[i] = val[4+i] ^ cookieAndTxID[i]
		}
		return net.JoinHostPort(ip.String(), strconv.Itoa(int(port))), nil

	default:
		return "", fmt.Errorf("unsupported xor-mapped-address family: 0x%02x", family)
	}
}

func decodeMappedAddress(val []byte) (string, error) {
	if len(val) < 4 {
		return "", errors.New("mapped-address too short")
	}
	family := val[1]
	port := binary.BigEndian.Uint16(val[2:4])

	switch family {
	case stunFamilyIPv4:
		if len(val) < 8 {
			return "", errors.New("ipv4 mapped-address too short")
		}
		ip := net.IPv4(val[4], val[5], val[6], val[7])
		return net.JoinHostPort(ip.String(), strconv.Itoa(int(port))), nil

	case stunFamilyIPv6:
		if len(val) < 20 {
			return "", errors.New("ipv6 mapped-address too short")
		}
		ip := make(net.IP, 16)
		copy(ip, val[4:20])
		return net.JoinHostPort(ip.String(), strconv.Itoa(int(port))), nil

	default:
		return "", fmt.Errorf("unsupported mapped-address family: 0x%02x", family)
	}
}

// DiscoverLocalIPs returns sorted, deduplicated non-loopback unicast IPv4
// addresses assigned to local network interfaces.
func DiscoverLocalIPs() []string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return []string{}
	}

	seen := make(map[string]struct{})
	ips := make([]string, 0)

	for _, addr := range addrs {
		ipNet, ok := addr.(*net.IPNet)
		if !ok || ipNet.IP == nil {
			continue
		}
		ip4 := ipNet.IP.To4()
		if ip4 == nil {
			continue
		}
		if ip4.IsLoopback() || !ip4.IsGlobalUnicast() {
			continue
		}
		s := ip4.String()
		if _, dup := seen[s]; dup {
			continue
		}
		seen[s] = struct{}{}
		ips = append(ips, s)
	}

	sort.Strings(ips)
	return ips
}
