package crypto

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
)

// KeyPair stores a device's Ed25519 keypair in standard base64 encoding.
// PublicKeyB64 encodes the raw 32-byte Ed25519 public key.
// PrivateKeyB64 encodes the 64-byte Ed25519 private key.
type KeyPair struct {
	PublicKeyB64  string
	PrivateKeyB64 string
}

// GenerateKeyPair creates a fresh cryptographically secure Ed25519 keypair.
func GenerateKeyPair() (*KeyPair, error) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate ed25519 keypair: %w", err)
	}
	return &KeyPair{
		PublicKeyB64:  base64.StdEncoding.EncodeToString(pub),
		PrivateKeyB64: base64.StdEncoding.EncodeToString(priv),
	}, nil
}

// DecodePublicKey decodes a base64-encoded raw 32-byte Ed25519 public key.
func DecodePublicKey(pubB64 string) (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.DecodeString(pubB64)
	if err != nil {
		return nil, fmt.Errorf("decode public key base64: %w", err)
	}
	if len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("invalid ed25519 public key length: got %d, want %d", len(raw), ed25519.PublicKeySize)
	}
	return ed25519.PublicKey(raw), nil
}

// DecodePrivateKey decodes a base64-encoded Ed25519 private key (64-byte full
// key or 32-byte seed).
func DecodePrivateKey(privB64 string) (ed25519.PrivateKey, error) {
	raw, err := base64.StdEncoding.DecodeString(privB64)
	if err != nil {
		return nil, fmt.Errorf("decode private key base64: %w", err)
	}
	switch len(raw) {
	case ed25519.PrivateKeySize:
		return ed25519.PrivateKey(raw), nil
	case ed25519.SeedSize:
		return ed25519.NewKeyFromSeed(raw), nil
	default:
		return nil, fmt.Errorf("invalid ed25519 private key length: got %d, want %d or %d", len(raw), ed25519.PrivateKeySize, ed25519.SeedSize)
	}
}

// challengePayload builds the canonical UTF-8 payload signed during WebSocket auth.
func challengePayload(deviceID, nonce string) ([]byte, error) {
	if deviceID == "" {
		return nil, errors.New("deviceID is empty")
	}
	if nonce == "" {
		return nil, errors.New("nonce is empty")
	}
	return []byte(deviceID + ":" + nonce), nil
}

// SignChallenge signs the UTF-8 bytes of "<deviceID>:<nonce>" with the
// base64-encoded Ed25519 private key and returns a base64-encoded signature.
func SignChallenge(privB64, deviceID, nonce string) (string, error) {
	priv, err := DecodePrivateKey(privB64)
	if err != nil {
		return "", err
	}
	msg, err := challengePayload(deviceID, nonce)
	if err != nil {
		return "", err
	}
	sig := ed25519.Sign(priv, msg)
	return base64.StdEncoding.EncodeToString(sig), nil
}

// VerifyChallenge verifies a base64-encoded Ed25519 signature over
// "<deviceID>:<nonce>" against the base64-encoded raw 32-byte public key.
func VerifyChallenge(pubB64, deviceID, nonce, sigB64 string) (bool, error) {
	pub, err := DecodePublicKey(pubB64)
	if err != nil {
		return false, err
	}
	msg, err := challengePayload(deviceID, nonce)
	if err != nil {
		return false, err
	}
	sig, err := base64.StdEncoding.DecodeString(sigB64)
	if err != nil {
		return false, fmt.Errorf("decode signature base64: %w", err)
	}
	if len(sig) != ed25519.SignatureSize {
		return false, fmt.Errorf("invalid ed25519 signature length: got %d, want %d", len(sig), ed25519.SignatureSize)
	}
	return ed25519.Verify(pub, msg, sig), nil
}
