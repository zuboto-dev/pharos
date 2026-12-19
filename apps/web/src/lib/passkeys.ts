import { redirectIfLoginRequired } from './serverInfo';

export interface PasskeySummary {
  id: string;
  label: string;
  coseAlg: number;
  transports: string[];
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeysListResponse {
  supported: boolean;
  reason?: string;
  rpId?: string;
  passkeys: PasskeySummary[];
}

export function browserSupportsPasskeys(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.credentials?.create === 'function'
  );
}

export function suggestPasskeyLabel(): string {
  if (typeof navigator === 'undefined') return 'Passkey';
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone Passkey';
  if (/iPad/i.test(ua)) return 'iPad Passkey';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac Touch ID';
  if (/Windows/i.test(ua)) return 'Windows Hello';
  if (/Android/i.test(ua)) return 'Android Passkey';
  return 'Browser Passkey';
}

function base64UrlToBuffer(str: string): ArrayBuffer {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = window.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function bufferToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const json = (await res.json()) as { error?: unknown };
    if (typeof json?.error === 'string' && json.error.trim()) return json.error.trim();
  } catch {
    // Ignore parse failures
  }
  return fallback;
}

export async function fetchPasskeys(signal?: AbortSignal): Promise<PasskeysListResponse> {
  const res = await fetch('/api/auth/passkeys', {
    headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
    cache: 'no-store',
    ...(signal ? { signal } : {}),
  });
  if (res.status === 401) {
    await redirectIfLoginRequired(res);
    throw new Error('Session expired');
  }
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Could not load passkeys'));
  }
  const json = (await res.json()) as Partial<PasskeysListResponse>;
  return {
    supported: Boolean(json.supported),
    ...(typeof json.reason === 'string' ? { reason: json.reason } : {}),
    ...(typeof json.rpId === 'string' ? { rpId: json.rpId } : {}),
    passkeys: Array.isArray(json.passkeys) ? json.passkeys : [],
  };
}

interface RegisterOptionsPayload {
  challengeId: string;
  options: {
    challenge: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    pubKeyCredParams: Array<{ type: 'public-key'; alg: number }>;
    timeout?: number;
    attestation?: AttestationConveyancePreference;
    authenticatorSelection?: AuthenticatorSelectionCriteria;
    excludeCredentials?: Array<{
      type: 'public-key';
      id: string;
      transports?: AuthenticatorTransport[];
    }>;
  };
}

export async function registerPasskey(label: string, accessKey: string): Promise<PasskeySummary> {
  if (!browserSupportsPasskeys()) {
    throw new Error('This browser does not support passkeys.');
  }
  const cleanKey = accessKey.trim();
  if (!cleanKey) {
    throw new Error('Enter your workspace access key to confirm registration.');
  }
  const optRes = await fetch('/api/auth/passkeys/register/options', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Pharos-UI': '1',
    },
    body: JSON.stringify({ accessKey: cleanKey }),
  });
  if (optRes.status === 401 && (await redirectIfLoginRequired(optRes))) {
    throw new Error('Session expired');
  }
  if (!optRes.ok) {
    throw new Error(await readErrorMessage(optRes, 'Could not start passkey registration.'));
  }
  const { challengeId, options } = (await optRes.json()) as RegisterOptionsPayload;

  const publicKey: PublicKeyCredentialCreationOptions = {
    challenge: base64UrlToBuffer(options.challenge),
    rp: options.rp,
    user: {
      id: base64UrlToBuffer(options.user.id),
      name: options.user.name,
      displayName: options.user.displayName,
    },
    pubKeyCredParams: options.pubKeyCredParams,
    timeout: options.timeout ?? 60_000,
    attestation: options.attestation ?? 'none',
    authenticatorSelection: options.authenticatorSelection ?? {
      residentKey: 'preferred',
      userVerification: 'preferred',
    },
    excludeCredentials: (options.excludeCredentials ?? []).map((cred) => ({
      type: 'public-key',
      id: base64UrlToBuffer(cred.id),
      ...(cred.transports && cred.transports.length > 0 ? { transports: cred.transports } : {}),
    })),
  };

  let created: Credential | null;
  try {
    created = await navigator.credentials.create({ publicKey });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotAllowedError') {
      throw new Error('Passkey prompt was canceled or timed out.');
    }
    if (name === 'InvalidStateError') {
      throw new Error('This device passkey is already registered.');
    }
    throw new Error(err instanceof Error ? err.message : 'Passkey registration failed.');
  }

  if (!created || created.type !== 'public-key') {
    throw new Error('No passkey credential returned by the browser.');
  }
  const pkCred = created as PublicKeyCredential;
  const response = pkCred.response as AuthenticatorAttestationResponse;
  const transports =
    typeof response.getTransports === 'function' ? response.getTransports() : [];

  const verifyRes = await fetch('/api/auth/passkeys/register/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Pharos-UI': '1',
    },
    body: JSON.stringify({
      challengeId,
      label: label.trim() || suggestPasskeyLabel(),
      credential: {
        id: pkCred.id,
        rawId: bufferToBase64Url(pkCred.rawId),
        type: pkCred.type,
        response: {
          clientDataJSON: bufferToBase64Url(response.clientDataJSON),
          attestationObject: bufferToBase64Url(response.attestationObject),
          transports,
        },
      },
    }),
  });
  if (verifyRes.status === 401) {
    await redirectIfLoginRequired(verifyRes);
    throw new Error('Session expired');
  }
  if (!verifyRes.ok) {
    throw new Error(await readErrorMessage(verifyRes, 'Passkey verification failed.'));
  }
  const verified = (await verifyRes.json()) as { passkey: PasskeySummary };
  return verified.passkey;
}

export async function renamePasskey(id: string, label: string): Promise<PasskeySummary> {
  const res = await fetch(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Pharos-UI': '1',
    },
    body: JSON.stringify({ label }),
  });
  if (res.status === 401) {
    await redirectIfLoginRequired(res);
    throw new Error('Session expired');
  }
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Could not rename passkey.'));
  }
  const json = (await res.json()) as { passkey: PasskeySummary };
  return json.passkey;
}

export async function deletePasskey(id: string): Promise<void> {
  const res = await fetch(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json', 'X-Pharos-UI': '1' },
  });
  if (res.status === 401) {
    await redirectIfLoginRequired(res);
    throw new Error('Session expired');
  }
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Could not remove passkey.'));
  }
}
