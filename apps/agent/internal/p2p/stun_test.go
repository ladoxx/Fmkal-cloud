package p2p

import (
	"encoding/binary"
	"net"
	"testing"
)

func buildSyntheticSTUNResponse(txID []byte, attrType uint16, attrVal []byte) []byte {
	paddedLen := (len(attrVal) + 3) &^ 3
	msgLen := 4 + paddedLen
	pkt := make([]byte, stunHeaderSize+msgLen)

	binary.BigEndian.PutUint16(pkt[0:2], stunBindingSuccessResponse)
	binary.BigEndian.PutUint16(pkt[2:4], uint16(msgLen))
	binary.BigEndian.PutUint32(pkt[4:8], stunMagicCookie)
	copy(pkt[8:20], txID)

	binary.BigEndian.PutUint16(pkt[20:22], attrType)
	binary.BigEndian.PutUint16(pkt[22:24], uint16(len(attrVal)))
	copy(pkt[24:24+len(attrVal)], attrVal)
	return pkt
}

func TestParseBindingResponseXORMappedIPv4(t *testing.T) {
	txID := []byte{0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c}
	wantIP := net.IPv4(203, 0, 113, 10).To4()
	var wantPort uint16 = 51820

	cookieBytes := make([]byte, 4)
	binary.BigEndian.PutUint32(cookieBytes, stunMagicCookie)

	attrVal := make([]byte, 8)
	attrVal[0] = 0x00
	attrVal[1] = stunFamilyIPv4
	binary.BigEndian.PutUint16(attrVal[2:4], wantPort^uint16(stunMagicCookie>>16))
	for i := 0; i < 4; i++ {
		attrVal[4+i] = wantIP[i] ^ cookieBytes[i]
	}

	pkt := buildSyntheticSTUNResponse(txID, stunAttrXORMappedAddress, attrVal)

	got, err := parseBindingResponse(pkt, txID)
	if err != nil {
		t.Fatalf("parseBindingResponse failed: %v", err)
	}
	want := "203.0.113.10:51820"
	if got != want {
		t.Fatalf("unexpected reflexive address: got %q, want %q", got, want)
	}
}

func TestParseBindingResponseXORMappedIPv6(t *testing.T) {
	txID := []byte{0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x80, 0x90, 0xa0, 0xb0, 0xc0}
	wantIP := net.ParseIP("2001:db8::1").To16()
	var wantPort uint16 = 44321

	mask := make([]byte, 16)
	binary.BigEndian.PutUint32(mask[0:4], stunMagicCookie)
	copy(mask[4:16], txID)

	attrVal := make([]byte, 20)
	attrVal[0] = 0x00
	attrVal[1] = stunFamilyIPv6
	binary.BigEndian.PutUint16(attrVal[2:4], wantPort^uint16(stunMagicCookie>>16))
	for i := 0; i < 16; i++ {
		attrVal[4+i] = wantIP[i] ^ mask[i]
	}

	pkt := buildSyntheticSTUNResponse(txID, stunAttrXORMappedAddress, attrVal)

	got, err := parseBindingResponse(pkt, txID)
	if err != nil {
		t.Fatalf("parseBindingResponse IPv6 failed: %v", err)
	}
	want := "[2001:db8::1]:44321"
	if got != want {
		t.Fatalf("unexpected IPv6 reflexive address: got %q, want %q", got, want)
	}
}

func TestParseBindingResponseMappedAddressFallback(t *testing.T) {
	txID := []byte{0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66}

	attrVal := make([]byte, 8)
	attrVal[0] = 0x00
	attrVal[1] = stunFamilyIPv4
	binary.BigEndian.PutUint16(attrVal[2:4], 12345)
	copy(attrVal[4:8], []byte{198, 51, 100, 42})

	pkt := buildSyntheticSTUNResponse(txID, stunAttrMappedAddress, attrVal)

	got, err := parseBindingResponse(pkt, txID)
	if err != nil {
		t.Fatalf("parseBindingResponse fallback failed: %v", err)
	}
	want := "198.51.100.42:12345"
	if got != want {
		t.Fatalf("unexpected fallback address: got %q, want %q", got, want)
	}
}

func TestParseBindingResponseErrors(t *testing.T) {
	txID := []byte{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}
	otherTxID := []byte{12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1}

	attrVal := make([]byte, 8)
	attrVal[1] = stunFamilyIPv4
	binary.BigEndian.PutUint16(attrVal[2:4], 8080)
	copy(attrVal[4:8], []byte{1, 2, 3, 4})

	pkt := buildSyntheticSTUNResponse(txID, stunAttrMappedAddress, attrVal)

	if _, err := parseBindingResponse(pkt, otherTxID); err == nil {
		t.Fatal("expected error for transaction id mismatch")
	}
	if _, err := parseBindingResponse(pkt[:10], txID); err == nil {
		t.Fatal("expected error for truncated header")
	}

	// Corrupt message type.
	badType := make([]byte, len(pkt))
	copy(badType, pkt)
	binary.BigEndian.PutUint16(badType[0:2], 0x0111)
	if _, err := parseBindingResponse(badType, txID); err == nil {
		t.Fatal("expected error for non-success message type")
	}
}

func TestDiscoverLocalIPs(t *testing.T) {
	ips := DiscoverLocalIPs()
	if ips == nil {
		t.Fatal("DiscoverLocalIPs returned nil slice")
	}
	for _, s := range ips {
		ip := net.ParseIP(s)
		if ip == nil || ip.To4() == nil {
			t.Fatalf("expected IPv4 address, got %q", s)
		}
		if ip.IsLoopback() {
			t.Fatalf("DiscoverLocalIPs must not return loopback address %q", s)
		}
	}
}
