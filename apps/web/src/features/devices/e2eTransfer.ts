import type {
  DeviceFileEntryDto,
  E2EDownloadRequest,
  E2EDownloadResponse,
  E2EUploadChunkRequest,
  E2EUploadChunkResponse,
  E2EUploadInitRequest,
  E2EUploadInitResponse,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

const E2E_KDF_PREFIX = 'fmkal-e2e-v2:';
const E2E_X25519_PUBKEY_BYTES = 32;
const E2E_NONCE_BYTES = 12;
const E2E_GCM_TAG_BITS = 128;

export const E2E_CHUNK_SIZE = 512 * 1024; // 512 KiB
export const E2E_MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MiB

const textEncoder = new TextEncoder();

let cachedE2ESupportPromise: Promise<boolean> | null = null;

function buildRootBasePath(deviceId: string, rootId: string): string {
  return `/devices/${encodeURIComponent(deviceId)}/roots/${encodeURIComponent(rootId)}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  const SLICE_SIZE = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += SLICE_SIZE) {
    const slice = bytes.subarray(offset, offset + SLICE_SIZE);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) {
    return bytes as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export interface ClientX25519KeyPair {
  readonly privateKey: CryptoKey;
  readonly publicKeyB64: string;
}

export interface EncryptedE2EChunk {
  readonly nonceB64: string;
  readonly ciphertextB64: string;
}

export interface E2EDownloadResult {
  readonly blob: Blob;
  readonly fileName: string;
  readonly sha256: string;
}

/**
 * Checks whether the current browser context supports WebCrypto X25519 + AES-256-GCM.
 * Result is cached after the first invocation.
 */
export function isBrowserE2ESupported(): Promise<boolean> {
  if (cachedE2ESupportPromise) {
    return cachedE2ESupportPromise;
  }

  cachedE2ESupportPromise = (async () => {
    try {
      if (
        typeof globalThis.crypto === 'undefined' ||
        typeof globalThis.crypto.subtle === 'undefined' ||
        typeof globalThis.crypto.getRandomValues !== 'function'
      ) {
        return false;
      }

      const generated = await globalThis.crypto.subtle.generateKey(
        { name: 'X25519' },
        true,
        ['deriveBits'],
      );
      const keyPair = generated as CryptoKeyPair;
      if (!keyPair?.privateKey || !keyPair?.publicKey) {
        return false;
      }

      const rawPub = await globalThis.crypto.subtle.exportKey(
        'raw',
        keyPair.publicKey,
      );
      if (rawPub.byteLength !== E2E_X25519_PUBKEY_BYTES) {
        return false;
      }

      const importedPub = await globalThis.crypto.subtle.importKey(
        'raw',
        rawPub,
        { name: 'X25519' },
        false,
        [],
      );

      const sharedBits = await globalThis.crypto.subtle.deriveBits(
        { name: 'X25519', public: importedPub },
        keyPair.privateKey,
        256,
      );
      if (sharedBits.byteLength !== 32) {
        return false;
      }

      const aesKey = await globalThis.crypto.subtle.importKey(
        'raw',
        sharedBits,
        { name: 'AES-GCM' },
        false,
        ['encrypt', 'decrypt'],
      );

      const iv = globalThis.crypto.getRandomValues(
        new Uint8Array(E2E_NONCE_BYTES),
      );
      const aad = textEncoder.encode('probe:0');
      const cipher = await globalThis.crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: aad,
          tagLength: E2E_GCM_TAG_BITS,
        },
        aesKey,
        new Uint8Array(0),
      );
      await globalThis.crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: aad,
          tagLength: E2E_GCM_TAG_BITS,
        },
        aesKey,
        cipher,
      );

      return true;
    } catch {
      return false;
    }
  })();

  return cachedE2ESupportPromise;
}

/**
 * Generates an ephemeral X25519 keypair in the browser and exports the raw 32-byte public key as base64.
 */
export async function generateClientX25519KeyPair(): Promise<ClientX25519KeyPair> {
  const generated = await globalThis.crypto.subtle.generateKey(
    { name: 'X25519' },
    true,
    ['deriveBits'],
  );
  const keyPair = generated as CryptoKeyPair;
  if (!keyPair?.privateKey || !keyPair?.publicKey) {
    throw new Error('Failed to generate X25519 keypair');
  }

  const rawPubBuffer = await globalThis.crypto.subtle.exportKey(
    'raw',
    keyPair.publicKey,
  );
  const rawPubBytes = new Uint8Array(rawPubBuffer);
  if (rawPubBytes.byteLength !== E2E_X25519_PUBKEY_BYTES) {
    throw new Error(
      `Invalid X25519 public key length: ${rawPubBytes.byteLength}`,
    );
  }

  return {
    privateKey: keyPair.privateKey,
    publicKeyB64: bytesToBase64(rawPubBytes),
  };
}

/**
 * Derives an AES-256-GCM session key matching the Go agent KDF byte-for-byte:
 * SHA-256(UTF8("fmkal-e2e-v2:" + sessionId + ":") || X25519(privateKey, peerPub))
 */
export async function deriveE2ESessionKey(
  privateKey: CryptoKey,
  peerPubB64: string,
  sessionId: string,
): Promise<CryptoKey> {
  if (!peerPubB64.trim()) {
    throw new Error('Peer X25519 public key is empty');
  }
  if (!sessionId) {
    throw new Error('E2E session ID is empty');
  }

  const peerPubBytes = base64ToBytes(peerPubB64);
  if (peerPubBytes.byteLength !== E2E_X25519_PUBKEY_BYTES) {
    throw new Error(
      `Invalid peer X25519 public key length: ${peerPubBytes.byteLength}`,
    );
  }

  const peerPubKey = await globalThis.crypto.subtle.importKey(
    'raw',
    peerPubBytes,
    { name: 'X25519' },
    false,
    [],
  );

  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: 'X25519', public: peerPubKey },
    privateKey,
    256,
  );
  const sharedSecret = new Uint8Array(sharedBits);

  const prefixBytes = textEncoder.encode(`${E2E_KDF_PREFIX}${sessionId}:`);
  const kdfInput = new Uint8Array(
    prefixBytes.byteLength + sharedSecret.byteLength,
  );
  kdfInput.set(prefixBytes, 0);
  kdfInput.set(sharedSecret, prefixBytes.byteLength);

  const sessionKeyBytes = await globalThis.crypto.subtle.digest(
    'SHA-256',
    kdfInput,
  );

  return globalThis.crypto.subtle.importKey(
    'raw',
    sessionKeyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts a single chunk using AES-256-GCM with a random 12-byte IV and AAD = UTF8(sessionId + ":" + seq).
 */
export async function encryptE2EChunk(
  key: CryptoKey,
  plaintext: Uint8Array,
  sessionId: string,
  seq: number,
): Promise<EncryptedE2EChunk> {
  const nonce = globalThis.crypto.getRandomValues(
    new Uint8Array(E2E_NONCE_BYTES),
  );
  const aad = textEncoder.encode(`${sessionId}:${seq}`);

  const ciphertextBuffer = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      additionalData: aad,
      tagLength: E2E_GCM_TAG_BITS,
    },
    key,
    toArrayBufferBytes(plaintext),
  );

  return {
    nonceB64: bytesToBase64(nonce),
    ciphertextB64: bytesToBase64(new Uint8Array(ciphertextBuffer)),
  };
}

/**
 * Decrypts and authenticates a single AES-256-GCM chunk with AAD = UTF8(sessionId + ":" + seq).
 */
export async function decryptE2EChunk(
  key: CryptoKey,
  nonceB64: string,
  ciphertextB64: string,
  sessionId: string,
  seq: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const nonce = base64ToBytes(nonceB64);
  if (nonce.byteLength !== E2E_NONCE_BYTES) {
    throw new Error(`Invalid AES-GCM nonce length: ${nonce.byteLength}`);
  }
  const ciphertext = base64ToBytes(ciphertextB64);
  const aad = textEncoder.encode(`${sessionId}:${seq}`);

  const plaintextBuffer = await globalThis.crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: nonce,
      additionalData: aad,
      tagLength: E2E_GCM_TAG_BITS,
    },
    key,
    ciphertext,
  );

  return new Uint8Array(plaintextBuffer);
}

/**
 * Computes lowercase hex SHA-256 digest over concatenated byte chunks.
 */
export async function sha256Hex(chunks: Uint8Array[]): Promise<string> {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }

  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const digestBuffer = await globalThis.crypto.subtle.digest(
    'SHA-256',
    combined,
  );
  const digestBytes = new Uint8Array(digestBuffer);
  let hex = '';
  for (let i = 0; i < digestBytes.length; i += 1) {
    hex += digestBytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Downloads a file from a remote device root using zero-knowledge X25519 + AES-256-GCM E2E encryption,
 * decrypts chunks in the browser, and verifies SHA-256 integrity.
 */
export async function e2eDownloadFile(
  deviceId: string,
  rootId: string,
  path: string,
): Promise<E2EDownloadResult> {
  const { privateKey, publicKeyB64 } = await generateClientX25519KeyPair();

  const requestBody: E2EDownloadRequest = {
    path,
    clientEphemeralPubKey: publicKeyB64,
  };

  const response = await apiRequest<E2EDownloadResponse>(
    `${buildRootBasePath(deviceId, rootId)}/e2e-download`,
    {
      method: 'POST',
      body: requestBody,
    },
  );

  const sessionKey = await deriveE2ESessionKey(
    privateKey,
    response.agentEphemeralPubKey,
    response.sessionId,
  );

  const sortedChunks = [...response.chunks].sort((a, b) => a.seq - b.seq);
  const decryptedChunks: Uint8Array<ArrayBuffer>[] = [];

  for (let expectedSeq = 0; expectedSeq < sortedChunks.length; expectedSeq += 1) {
    const chunk = sortedChunks[expectedSeq]!;
    if (chunk.seq !== expectedSeq) {
      throw new Error(
        `Out-of-order E2E chunk sequence: expected ${expectedSeq}, got ${chunk.seq}`,
      );
    }

    const plaintext = await decryptE2EChunk(
      sessionKey,
      chunk.nonceB64,
      chunk.ciphertextB64,
      response.sessionId,
      chunk.seq,
    );
    decryptedChunks.push(plaintext);
  }

  const expectedSha256 = (response.sha256 ?? '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
    throw new Error('E2E download missing valid SHA-256 integrity digest');
  }
  const actualSha256 = await sha256Hex(decryptedChunks);
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `E2E download SHA-256 integrity mismatch: expected ${expectedSha256}, got ${actualSha256}`,
    );
  }

  const blob = new Blob(decryptedChunks);
  return {
    blob,
    fileName: response.fileName,
    sha256: actualSha256,
  };
}

/**
 * Uploads a file to a remote device root using zero-knowledge X25519 + AES-256-GCM E2E encryption
 * in 512 KiB chunks.
 */
export async function e2eUploadFile(
  deviceId: string,
  rootId: string,
  folderPath: string,
  file: File,
): Promise<DeviceFileEntryDto> {
  const { privateKey, publicKeyB64 } = await generateClientX25519KeyPair();
  const basePath = buildRootBasePath(deviceId, rootId);

  const initBody: E2EUploadInitRequest = {
    path: folderPath.trim(),
    fileName: file.name,
    totalBytes: file.size,
    clientEphemeralPubKey: publicKeyB64,
  };

  const initRes = await apiRequest<E2EUploadInitResponse>(
    `${basePath}/e2e-upload-init`,
    {
      method: 'POST',
      body: initBody,
    },
  );

  const sessionKey = await deriveE2ESessionKey(
    privateKey,
    initRes.agentEphemeralPubKey,
    initRes.uploadId,
  );

  const sendChunk = async (
    plaintext: Uint8Array,
    seq: number,
    done: boolean,
  ): Promise<E2EUploadChunkResponse> => {
    const encrypted = await encryptE2EChunk(
      sessionKey,
      plaintext,
      initRes.uploadId,
      seq,
    );

    const chunkBody: E2EUploadChunkRequest = {
      uploadId: initRes.uploadId,
      seq,
      nonceB64: encrypted.nonceB64,
      ciphertextB64: encrypted.ciphertextB64,
      done,
    };

    return apiRequest<E2EUploadChunkResponse>(`${basePath}/e2e-upload-chunk`, {
      method: 'POST',
      body: chunkBody,
    });
  };

  if (file.size === 0) {
    const finalRes = await sendChunk(new Uint8Array(0), 0, true);
    if (!finalRes.entry) {
      throw new Error('E2E upload completed without returning file entry');
    }
    return finalRes.entry;
  }

  let offset = 0;
  let seq = 0;

  while (offset < file.size) {
    const end = Math.min(offset + E2E_CHUNK_SIZE, file.size);
    const done = end >= file.size;
    const chunkBuffer = await file.slice(offset, end).arrayBuffer();
    const chunkRes = await sendChunk(new Uint8Array(chunkBuffer), seq, done);

    if (done) {
      if (!chunkRes.entry) {
        throw new Error('E2E upload completed without returning file entry');
      }
      return chunkRes.entry;
    }

    offset = end;
    seq += 1;
  }

  throw new Error('E2E upload did not reach completion');
}
