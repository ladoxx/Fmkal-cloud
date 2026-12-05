package p2p

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
)

const (
	// e2eKeySize is the 32-byte key size for AES-256-GCM.
	e2eKeySize = 32
	// e2eKDFPrefix domain-separates FMKAL Cloud v2 E2E session keys.
	e2eKDFPrefix = "fmkal-e2e-v2:"
)

// NewEphemeralKeyPair generates a fresh X25519 ephemeral keypair and returns
// the private key along with the raw 32-byte public key encoded in standard base64.
func NewEphemeralKeyPair() (*ecdh.PrivateKey, string, error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return nil, "", fmt.Errorf("generate x25519 ephemeral keypair: %w", err)
	}
	pubB64 := base64.StdEncoding.EncodeToString(priv.PublicKey().Bytes())
	return priv, pubB64, nil
}

// DeriveSessionKey performs X25519 ECDH between priv and the peer's base64-encoded
// raw 32-byte public key, then derives a 32-byte AES-256 session key via:
// SHA-256("fmkal-e2e-v2:" + sessionID + ":" + sharedSecret).
func DeriveSessionKey(priv *ecdh.PrivateKey, peerPubB64 string, sessionID string) ([]byte, error) {
	if priv == nil {
		return nil, errors.New("ephemeral private key is nil")
	}
	if peerPubB64 == "" {
		return nil, errors.New("peer public key is empty")
	}
	if sessionID == "" {
		return nil, errors.New("session id is empty")
	}

	peerPubBytes, err := base64.StdEncoding.DecodeString(peerPubB64)
	if err != nil {
		return nil, fmt.Errorf("decode peer public key base64: %w", err)
	}

	peerPub, err := ecdh.X25519().NewPublicKey(peerPubBytes)
	if err != nil {
		return nil, fmt.Errorf("parse peer x25519 public key: %w", err)
	}

	sharedSecret, err := priv.ECDH(peerPub)
	if err != nil {
		return nil, fmt.Errorf("compute x25519 shared secret: %w", err)
	}

	h := sha256.New()
	_, _ = h.Write([]byte(e2eKDFPrefix))
	_, _ = h.Write([]byte(sessionID))
	_, _ = h.Write([]byte(":"))
	_, _ = h.Write(sharedSecret)
	return h.Sum(nil), nil
}

// EncryptChunk encrypts plaintext with AES-256-GCM using a fresh 12-byte random
// nonce and optional associated authenticated data (aad).
func EncryptChunk(key []byte, plaintext []byte, aad []byte) (nonceB64 string, ciphertextB64 string, err error) {
	if len(key) != e2eKeySize {
		return "", "", fmt.Errorf("invalid aes-256 key length: got %d, want %d", len(key), e2eKeySize)
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return "", "", fmt.Errorf("init aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", fmt.Errorf("init aes-gcm: %w", err)
	}

	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", "", fmt.Errorf("generate gcm nonce: %w", err)
	}

	ciphertext := gcm.Seal(nil, nonce, plaintext, aad)
	return base64.StdEncoding.EncodeToString(nonce), base64.StdEncoding.EncodeToString(ciphertext), nil
}

// DecryptChunk decrypts and authenticates a base64-encoded AES-256-GCM chunk
// using the given 32-byte key, base64-encoded 12-byte nonce, and optional aad.
func DecryptChunk(key []byte, nonceB64 string, ciphertextB64 string, aad []byte) ([]byte, error) {
	if len(key) != e2eKeySize {
		return nil, fmt.Errorf("invalid aes-256 key length: got %d, want %d", len(key), e2eKeySize)
	}

	nonce, err := base64.StdEncoding.DecodeString(nonceB64)
	if err != nil {
		return nil, fmt.Errorf("decode nonce base64: %w", err)
	}
	ciphertext, err := base64.StdEncoding.DecodeString(ciphertextB64)
	if err != nil {
		return nil, fmt.Errorf("decode ciphertext base64: %w", err)
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("init aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init aes-gcm: %w", err)
	}

	if len(nonce) != gcm.NonceSize() {
		return nil, fmt.Errorf("invalid gcm nonce length: got %d, want %d", len(nonce), gcm.NonceSize())
	}

	plaintext, err := gcm.Open(nil, nonce, ciphertext, aad)
	if err != nil {
		return nil, fmt.Errorf("decrypt aes-gcm chunk: %w", err)
	}
	return plaintext, nil
}
