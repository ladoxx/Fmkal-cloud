package crypto

import (
	"crypto/ed25519"
	"encoding/base64"
	"testing"
)

func TestGenerateAndSignVerifyChallenge(t *testing.T) {
	kp, err := GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair failed: %v", err)
	}

	pub, err := DecodePublicKey(kp.PublicKeyB64)
	if err != nil {
		t.Fatalf("DecodePublicKey failed: %v", err)
	}
	if len(pub) != ed25519.PublicKeySize {
		t.Fatalf("unexpected public key size: got %d, want %d", len(pub), ed25519.PublicKeySize)
	}

	priv, err := DecodePrivateKey(kp.PrivateKeyB64)
	if err != nil {
		t.Fatalf("DecodePrivateKey failed: %v", err)
	}
	if len(priv) != ed25519.PrivateKeySize {
		t.Fatalf("unexpected private key size: got %d, want %d", len(priv), ed25519.PrivateKeySize)
	}

	deviceID := "11111111-2222-3333-4444-555555555555"
	nonce := "a1b2c3d4e5f60718293a4b5c6d7e8f90"

	sig, err := SignChallenge(kp.PrivateKeyB64, deviceID, nonce)
	if err != nil {
		t.Fatalf("SignChallenge failed: %v", err)
	}

	ok, err := VerifyChallenge(kp.PublicKeyB64, deviceID, nonce, sig)
	if err != nil {
		t.Fatalf("VerifyChallenge failed: %v", err)
	}
	if !ok {
		t.Fatal("VerifyChallenge returned false for valid signature")
	}

	// Tampered nonce must fail verification.
	ok, err = VerifyChallenge(kp.PublicKeyB64, deviceID, nonce+"ff", sig)
	if err != nil {
		t.Fatalf("VerifyChallenge returned unexpected error: %v", err)
	}
	if ok {
		t.Fatal("VerifyChallenge returned true for tampered nonce")
	}

	// Tampered deviceID must fail verification.
	ok, err = VerifyChallenge(kp.PublicKeyB64, "other-device", nonce, sig)
	if err != nil {
		t.Fatalf("VerifyChallenge returned unexpected error: %v", err)
	}
	if ok {
		t.Fatal("VerifyChallenge returned true for tampered deviceID")
	}

	// Different keypair must fail verification.
	other, err := GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair (other) failed: %v", err)
	}
	ok, err = VerifyChallenge(other.PublicKeyB64, deviceID, nonce, sig)
	if err != nil {
		t.Fatalf("VerifyChallenge returned unexpected error: %v", err)
	}
	if ok {
		t.Fatal("VerifyChallenge returned true for wrong public key")
	}
}

func TestInvalidKeyInputs(t *testing.T) {
	if _, err := DecodePublicKey("not-valid-base64!!!"); err == nil {
		t.Fatal("expected error for invalid base64 public key")
	}
	shortKey := base64.StdEncoding.EncodeToString([]byte("too-short"))
	if _, err := DecodePublicKey(shortKey); err == nil {
		t.Fatal("expected error for wrong-length public key")
	}
	if _, err := DecodePrivateKey(shortKey); err == nil {
		t.Fatal("expected error for wrong-length private key")
	}

	kp, err := GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair failed: %v", err)
	}
	if _, err := SignChallenge(kp.PrivateKeyB64, "", "nonce"); err == nil {
		t.Fatal("expected error for empty deviceID")
	}
	if _, err := SignChallenge(kp.PrivateKeyB64, "device", ""); err == nil {
		t.Fatal("expected error for empty nonce")
	}
}
