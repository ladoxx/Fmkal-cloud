package p2p

import (
	"bytes"
	"encoding/base64"
	"testing"
)

func TestE2EKeyAgreementAndChunkRoundtrip(t *testing.T) {
	alicePriv, alicePubB64, err := NewEphemeralKeyPair()
	if err != nil {
		t.Fatalf("alice NewEphemeralKeyPair failed: %v", err)
	}
	bobPriv, bobPubB64, err := NewEphemeralKeyPair()
	if err != nil {
		t.Fatalf("bob NewEphemeralKeyPair failed: %v", err)
	}

	sessionID := "sess-2026-test-001"
	aliceKey, err := DeriveSessionKey(alicePriv, bobPubB64, sessionID)
	if err != nil {
		t.Fatalf("alice DeriveSessionKey failed: %v", err)
	}
	bobKey, err := DeriveSessionKey(bobPriv, alicePubB64, sessionID)
	if err != nil {
		t.Fatalf("bob DeriveSessionKey failed: %v", err)
	}

	if len(aliceKey) != 32 {
		t.Fatalf("unexpected session key length: got %d, want 32", len(aliceKey))
	}
	if !bytes.Equal(aliceKey, bobKey) {
		t.Fatal("derived session keys do not match between peers")
	}

	// Different sessionID must derive a different key.
	otherKey, err := DeriveSessionKey(alicePriv, bobPubB64, "sess-2026-test-002")
	if err != nil {
		t.Fatalf("DeriveSessionKey (other session) failed: %v", err)
	}
	if bytes.Equal(aliceKey, otherKey) {
		t.Fatal("different session IDs derived the same key")
	}

	plaintext := []byte("FMKAL Cloud v2 end-to-end encrypted storage chunk payload")
	aad := []byte("req-42:seq-0")

	nonceB64, ctB64, err := EncryptChunk(aliceKey, plaintext, aad)
	if err != nil {
		t.Fatalf("EncryptChunk failed: %v", err)
	}

	decrypted, err := DecryptChunk(bobKey, nonceB64, ctB64, aad)
	if err != nil {
		t.Fatalf("DecryptChunk failed: %v", err)
	}
	if !bytes.Equal(decrypted, plaintext) {
		t.Fatalf("decrypted plaintext mismatch: got %q, want %q", decrypted, plaintext)
	}
}

func TestE2ETamperRejection(t *testing.T) {
	alicePriv, alicePubB64, err := NewEphemeralKeyPair()
	if err != nil {
		t.Fatalf("alice NewEphemeralKeyPair failed: %v", err)
	}
	bobPriv, bobPubB64, err := NewEphemeralKeyPair()
	if err != nil {
		t.Fatalf("bob NewEphemeralKeyPair failed: %v", err)
	}

	key, err := DeriveSessionKey(alicePriv, bobPubB64, "sess-tamper")
	if err != nil {
		t.Fatalf("DeriveSessionKey failed: %v", err)
	}
	otherKey, err := DeriveSessionKey(bobPriv, alicePubB64, "sess-other")
	if err != nil {
		t.Fatalf("DeriveSessionKey (other) failed: %v", err)
	}

	plaintext := []byte("sensitive user file bytes")
	aad := []byte("chunk-0")

	nonceB64, ctB64, err := EncryptChunk(key, plaintext, aad)
	if err != nil {
		t.Fatalf("EncryptChunk failed: %v", err)
	}

	// 1. Tampered ciphertext must be rejected.
	ctRaw, err := base64.StdEncoding.DecodeString(ctB64)
	if err != nil {
		t.Fatalf("decode ciphertext: %v", err)
	}
	ctRaw[0] ^= 0xff
	tamperedCT := base64.StdEncoding.EncodeToString(ctRaw)
	if _, err := DecryptChunk(key, nonceB64, tamperedCT, aad); err == nil {
		t.Fatal("expected error for tampered ciphertext")
	}

	// 2. Tampered nonce must be rejected.
	nonceRaw, err := base64.StdEncoding.DecodeString(nonceB64)
	if err != nil {
		t.Fatalf("decode nonce: %v", err)
	}
	nonceRaw[0] ^= 0x01
	tamperedNonce := base64.StdEncoding.EncodeToString(nonceRaw)
	if _, err := DecryptChunk(key, tamperedNonce, ctB64, aad); err == nil {
		t.Fatal("expected error for tampered nonce")
	}

	// 3. Mismatched AAD must be rejected.
	if _, err := DecryptChunk(key, nonceB64, ctB64, []byte("chunk-1")); err == nil {
		t.Fatal("expected error for mismatched AAD")
	}

	// 4. Wrong key must be rejected.
	if _, err := DecryptChunk(otherKey, nonceB64, ctB64, aad); err == nil {
		t.Fatal("expected error for wrong key")
	}

	// 5. Invalid key/nonce lengths must return error without panicking.
	if _, _, err := EncryptChunk([]byte("short"), plaintext, aad); err == nil {
		t.Fatal("expected error for short key on encrypt")
	}
	if _, err := DecryptChunk([]byte("short"), nonceB64, ctB64, aad); err == nil {
		t.Fatal("expected error for short key on decrypt")
	}
	shortNonce := base64.StdEncoding.EncodeToString([]byte{1, 2, 3})
	if _, err := DecryptChunk(key, shortNonce, ctB64, aad); err == nil {
		t.Fatal("expected error for short nonce on decrypt")
	}
}
