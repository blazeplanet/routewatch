import type {
  AppSettings,
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

export interface TrackerBackupPayload {
  version: 1;
  exportedAt: string;
  app: 'RouteWatch' | 'Sketchy Tracker';
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  settings?: Partial<AppSettings>;
}

export interface EncryptedBackupEnvelope {
  format: 'sketchy-tracker-encrypted-v1';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-GCM';
  compression: 'gzip' | 'none';
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  createdAt: string;
  counts: {
    profiles: number;
    sightings: number;
    locationHistory: number;
    includesThumbnails: boolean;
  };
}

const PBKDF2_ITERATIONS = 310_000;

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function compressUtf8(text: string): Promise<{
  data: Uint8Array;
  compression: 'gzip' | 'none';
}> {
  const raw = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'undefined') {
    return { data: raw, compression: 'none' };
  }
  const stream = new Blob([raw])
    .stream()
    .pipeThrough(new CompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return { data: new Uint8Array(buffer), compression: 'gzip' };
}

async function decompressToUtf8(
  data: Uint8Array,
  compression: 'gzip' | 'none'
): Promise<string> {
  if (compression === 'none') {
    return new TextDecoder().decode(data);
  }
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress gzip-compressed backups.');
  }
  const stream = new Blob([toExactArrayBuffer(data)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new TextDecoder().decode(buffer);
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  if (!crypto?.subtle) {
    throw new Error('Web Crypto API is unavailable in this browser context.');
  }
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toExactArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  );
}

export async function createEncryptedBackup(params: {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  settings: AppSettings;
  passphrase: string;
  includeThumbnails: boolean;
}): Promise<EncryptedBackupEnvelope> {
  const {
    profiles,
    sightings,
    locationHistory,
    settings,
    passphrase,
    includeThumbnails,
  } = params;

  if (passphrase.length < 8) {
    throw new Error('Passphrase must be at least 8 characters long.');
  }

  // Strip heavy embeddings (regenerable) and optionally thumbnails to keep backup compact
  const compactProfiles = profiles.map((p) => {
    const { embedding: _dropEmbed, ...rest } = p;
    return rest;
  });

  const compactSightings = sightings.map((s) => ({
    ...s,
    thumbnailDataUrl: includeThumbnails ? s.thumbnailDataUrl : '',
  }));

  const payload: TrackerBackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    app: 'RouteWatch',
    profiles: compactProfiles as VehicleProfile[],
    sightings: compactSightings,
    locationHistory,
    settings: {
      storeUserLocationHistory: settings.storeUserLocationHistory,
      showUserHeatmap: settings.showUserHeatmap,
    },
  };

  const json = JSON.stringify(payload);
  const { data: compressed, compression } = await compressUtf8(json);

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS, ['encrypt']);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toExactArrayBuffer(iv) },
    key,
    toExactArrayBuffer(compressed)
  );

  return {
    format: 'sketchy-tracker-encrypted-v1',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-GCM',
    compression,
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
    createdAt: new Date().toISOString(),
    counts: {
      profiles: compactProfiles.length,
      sightings: compactSightings.length,
      locationHistory: locationHistory.length,
      includesThumbnails: includeThumbnails,
    },
  };
}

export function isEncryptedBackupEnvelope(
  parsed: unknown
): parsed is EncryptedBackupEnvelope {
  if (!parsed || typeof parsed !== 'object') return false;
  const obj = parsed as Record<string, unknown>;
  return (
    obj.format === 'sketchy-tracker-encrypted-v1' &&
    obj.cipher === 'AES-GCM' &&
    typeof obj.saltB64 === 'string' &&
    typeof obj.ivB64 === 'string' &&
    typeof obj.ciphertextB64 === 'string'
  );
}

export async function decryptBackupEnvelope(
  rawText: string,
  passphrase: string
): Promise<TrackerBackupPayload> {
  if (!passphrase) {
    throw new Error('Enter the backup passphrase to decrypt.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Selected file is not valid backup JSON.');
  }

  if (!isEncryptedBackupEnvelope(parsed)) {
    throw new Error('Unsupported file format. Choose a .stbak encrypted backup.');
  }

  const salt = base64ToBytes(parsed.saltB64);
  const iv = base64ToBytes(parsed.ivB64);
  const ciphertext = base64ToBytes(parsed.ciphertextB64);
  const iterations =
    typeof parsed.iterations === 'number' && parsed.iterations >= 10_000
      ? parsed.iterations
      : PBKDF2_ITERATIONS;

  const key = await deriveAesKey(passphrase, salt, iterations, ['decrypt']);

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toExactArrayBuffer(iv) },
      key,
      toExactArrayBuffer(ciphertext)
    );
  } catch {
    throw new Error('Incorrect passphrase or corrupted backup file.');
  }

  const jsonStr = await decompressToUtf8(
    new Uint8Array(plainBuf),
    parsed.compression === 'none' ? 'none' : 'gzip'
  );

  const payload = JSON.parse(jsonStr) as TrackerBackupPayload;
  if (
    !payload ||
    !Array.isArray(payload.profiles) ||
    !Array.isArray(payload.sightings) ||
    !Array.isArray(payload.locationHistory)
  ) {
    throw new Error('Decrypted backup is missing expected vehicle log tables.');
  }

  return payload;
}
