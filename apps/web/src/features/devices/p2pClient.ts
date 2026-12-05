import type { IceServerConfigDto } from '@fmkal/shared';
import { getP2PIceConfig, negotiateP2POffer } from './devicesApi';

export interface P2PProbeResult {
  readonly transportMode: 'p2p' | 'relay_fallback';
  readonly sessionId: string;
  readonly stunEndpoint: string | null;
  readonly e2eVerified: boolean;
  readonly localCandidateCount: number;
  readonly remoteCandidateCount: number;
  readonly latencyMs: number;
  readonly reason?: string;
}

const ICE_GATHER_TIMEOUT_MS = 2500;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

async function generateClientEphemeralPubKey(): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    return undefined;
  }

  try {
    const generated = await crypto.subtle.generateKey(
      { name: 'X25519' },
      true,
      ['deriveBits'],
    );

    if (!generated || typeof generated !== 'object' || !('publicKey' in generated)) {
      return undefined;
    }

    const rawBuffer = await crypto.subtle.exportKey('raw', generated.publicKey);
    const bytes = new Uint8Array(rawBuffer);
    if (bytes.byteLength !== 32) {
      return undefined;
    }

    return bytesToBase64(bytes);
  } catch {
    // Browser does not support X25519 WebCrypto (or non-secure context)
    return undefined;
  }
}

function mapIceServers(servers: readonly IceServerConfigDto[]): RTCIceServer[] {
  return servers.map((server) => {
    const mapped: RTCIceServer = { urls: server.urls };
    if (server.username) {
      mapped.username = server.username;
    }
    if (server.credential) {
      mapped.credential = server.credential;
    }
    return mapped;
  });
}

function gatherLocalIceCandidates(
  pc: RTCPeerConnection,
  timeoutMs: number,
): Promise<string[]> {
  return new Promise<string[]>((resolve) => {
    const candidates: string[] = [];
    let settled = false;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timerId);
      pc.removeEventListener('icecandidate', handleIceCandidate);
      pc.removeEventListener('icegatheringstatechange', handleGatheringChange);
      resolve(candidates);
    };

    const handleIceCandidate = (event: RTCPeerConnectionIceEvent): void => {
      if (event.candidate?.candidate) {
        candidates.push(event.candidate.candidate);
      } else if (event.candidate === null) {
        finish();
      }
    };

    const handleGatheringChange = (): void => {
      if (pc.iceGatheringState === 'complete') {
        finish();
      }
    };

    const timerId = window.setTimeout(finish, timeoutMs);

    pc.addEventListener('icecandidate', handleIceCandidate);
    pc.addEventListener('icegatheringstatechange', handleGatheringChange);

    if (pc.iceGatheringState === 'complete') {
      finish();
    }
  });
}

export async function probeDeviceP2PConnection(
  deviceId: string,
): Promise<P2PProbeResult> {
  const startedAt = nowMs();
  const elapsedMs = (): number => Math.max(1, Math.round(nowMs() - startedAt));

  let pc: RTCPeerConnection | null = null;

  try {
    const [iceConfig, clientEphemeralPubKey] = await Promise.all([
      getP2PIceConfig(),
      generateClientEphemeralPubKey(),
    ]);

    if (typeof RTCPeerConnection === 'undefined') {
      return {
        transportMode: 'relay_fallback',
        sessionId: '',
        stunEndpoint: null,
        e2eVerified: false,
        localCandidateCount: 0,
        remoteCandidateCount: 0,
        latencyMs: elapsedMs(),
        reason: 'webrtc_unavailable',
      };
    }

    const iceServers = mapIceServers(iceConfig.iceServers ?? []);
    pc = new RTCPeerConnection({ iceServers });
    pc.createDataChannel('fmkal-e2e', { ordered: true });

    const gatheringPromise = gatherLocalIceCandidates(pc, ICE_GATHER_TIMEOUT_MS);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    const localCandidates = await gatheringPromise;
    const sdp = pc.localDescription?.sdp ?? offer.sdp ?? '';

    const answer = await negotiateP2POffer(deviceId, {
      sdp,
      iceCandidates: localCandidates,
      ...(clientEphemeralPubKey ? { clientEphemeralPubKey } : {}),
    });

    return {
      transportMode: answer.transportMode,
      sessionId: answer.sessionId,
      stunEndpoint: answer.stunEndpoint ?? null,
      e2eVerified: Boolean(clientEphemeralPubKey && answer.agentEphemeralPubKey),
      localCandidateCount: localCandidates.length,
      remoteCandidateCount: answer.iceCandidates?.length ?? 0,
      latencyMs: elapsedMs(),
      reason: answer.reason,
    };
  } catch (error: unknown) {
    return {
      transportMode: 'relay_fallback',
      sessionId: '',
      stunEndpoint: null,
      e2eVerified: false,
      localCandidateCount: 0,
      remoteCandidateCount: 0,
      latencyMs: elapsedMs(),
      reason: error instanceof Error ? error.message : 'probe_failed',
    };
  } finally {
    if (pc) {
      try {
        pc.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
