// Zero-external-dependency WebCrypto engine for the zero-install Pharmacy Vault, encrypted
// backups/restores, encrypted kiosk inbox envelopes, and offline compressed encrypted QR codes
// (PSQ1 / PSV1). The access-code word list is a local ASCII module.
// Works identically in modern browsers and Node 22+ without any bundler or third-party package.
export const VAULT_FORMAT_VERSION = 1;
export const DEFAULT_KDF_ITERATIONS = 600_000;
export const MIN_KDF_ITERATIONS = 310_000;
export const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const TOKEN_64 = /^[a-f0-9]{64}$/;
const TOKEN_32 = /^[a-f0-9]{32}$/;
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function toBase64Url(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(value) {
  if (typeof value !== 'string' || !value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error('vault-encoding-invalid');
  }
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function hex(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return [...view].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function unhex(value) {
  if (typeof value !== 'string' || value.length % 2 !== 0 || !/^[a-f0-9]*$/i.test(value)) {
    throw new Error('vault-hex-invalid');
  }
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha256Hex(text) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return hex(digest);
}

function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

function publicCoordinate(jwk, name) {
  if (!jwk || jwk.kty !== 'EC' || jwk.crv !== 'P-256') throw new Error('vault-key-invalid');
  if (typeof jwk[name] !== 'string' || jwk[name].length < 20) throw new Error('vault-key-invalid');
  return jwk[name];
}

export function publicJwk(jwk) {
  return { kty: 'EC', crv: 'P-256', x: publicCoordinate(jwk, 'x'), y: publicCoordinate(jwk, 'y') };
}

export async function keyIdFor(jwk) {
  return (await sha256Hex(canonicalJson(publicJwk(jwk)))).slice(0, 32);
}

export function encodePublicKeyCompact(jwk) {
  const pub = publicJwk(jwk);
  return `${pub.x}.${pub.y}`;
}

export function decodePublicKeyCompact(value) {
  if (typeof value !== 'string') throw new Error('vault-key-invalid');
  const parts = value.trim().split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]{30,64}$/.test(parts[0]) || !/^[A-Za-z0-9_-]{30,64}$/.test(parts[1])) {
    throw new Error('vault-key-invalid');
  }
  return { kty: 'EC', crv: 'P-256', x: parts[0], y: parts[1] };
}

/** Generate a human-readable 140-bit recovery key (PS-XXXX-...). */
export function generateRecoveryKey() {
  const bytes = randomBytes(28);
  let chars = '';
  for (let i = 0; i < bytes.length; i += 1) chars += RECOVERY_ALPHABET[bytes[i] & 31];
  return `PS-${chars.match(/.{1,4}/g).join('-')}`;
}

export function normalizeRecoveryKey(value) {
  if (typeof value !== 'string') return '';
  let clean = value.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.startsWith('PS')) clean = clean.slice(2);
  if (clean.length !== 28) return '';
  for (const ch of clean) if (!RECOVERY_ALPHABET.includes(ch)) return '';
  return `PS-${clean.match(/.{1,4}/g).join('-')}`;
}

async function derivePbkdf2AesKey(secret, saltBytes, iterations, usages = ['encrypt', 'decrypt']) {
  if (!Number.isInteger(iterations) || iterations < MIN_KDF_ITERATIONS || iterations > 5_000_000) {
    throw new Error('vault-kdf-invalid');
  }
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(String(secret)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

export async function wrapBytesWithSecret(rawBytes, secret, aad, iterations = DEFAULT_KDF_ITERATIONS) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derivePbkdf2AesKey(secret, salt, iterations, ['encrypt']);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) },
    key,
    rawBytes,
  );
  return {
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64Url(salt) },
    iv: toBase64Url(iv),
    ct: toBase64Url(new Uint8Array(ct)),
  };
}

export async function unwrapBytesWithSecret(wrap, secret, aad) {
  if (!wrap || !wrap.kdf || typeof wrap.iv !== 'string' || typeof wrap.ct !== 'string') {
    throw new Error('vault-wrap-invalid');
  }
  const iterations = Number(wrap.kdf.iterations);
  const salt = fromBase64Url(wrap.kdf.salt);
  const iv = fromBase64Url(wrap.iv);
  const key = await derivePbkdf2AesKey(secret, salt, iterations, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) },
    key,
    fromBase64Url(wrap.ct),
  );
  return new Uint8Array(plain);
}

export async function importAesGcmKey(rawBytes) {
  if (!(rawBytes instanceof Uint8Array) || rawBytes.length !== 32) throw new Error('vault-key-invalid');
  return crypto.subtle.importKey('raw', rawBytes, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptAesGcm(aesKey, aad, plaintextBytes) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) },
    aesKey,
    plaintextBytes,
  );
  return { iv: toBase64Url(iv), ct: toBase64Url(new Uint8Array(ct)) };
}

async function decryptAesGcm(aesKey, aad, ivStr, ctStr) {
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64Url(ivStr), additionalData: enc.encode(String(aad)) },
    aesKey,
    fromBase64Url(ctStr),
  );
  return new Uint8Array(plain);
}

async function streamTransform(bytes, TransformCtor) {
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  const reader = stream.readable.pipeThrough(new TransformCtor()).getReader();
  const writePromise = writer.write(bytes).then(() => writer.close());
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function compressBytes(bytes) {
  if (typeof CompressionStream === 'function') {
    return streamTransform(bytes, CompressionStream.bind(null, 'deflate-raw'));
  }
  return bytes;
}

export async function decompressBytes(bytes) {
  if (typeof DecompressionStream === 'function') {
    return streamTransform(bytes, DecompressionStream.bind(null, 'deflate-raw'));
  }
  return bytes;
}

function validatePassphrase(passphrase) {
  if (typeof passphrase !== 'string' || passphrase.length < 12) throw new Error('vault-passphrase-too-short');
  if (passphrase.length > 256) throw new Error('vault-passphrase-too-long');
}

/**
 * Initialize a brand-new encrypted pharmacy vault metadata document along with an unlocked VMK,
 * ECDH P-256 inbox identity (for iPad/QR submissions), and a single-display recovery key.
 */
export async function createVaultMeta({
  pharmacy,
  passphrase = '',
  accessMode = 'passphrase',
  iterations = DEFAULT_KDF_ITERATIONS,
  acknowledgeDirectOpenRisk = false,
}) {
  const mode = accessMode === 'direct' ? 'direct' : 'passphrase';
  if (mode === 'passphrase') validatePassphrase(passphrase);
  if (mode === 'direct' && acknowledgeDirectOpenRisk !== true) {
    throw new Error('DIRECT_OPEN_RISK_ACK_REQUIRED');
  }
  if (!pharmacy || typeof pharmacy.name !== 'string' || !pharmacy.name.trim()) {
    throw new Error('vault-pharmacy-invalid');
  }
  const vaultId = hex(randomBytes(16));
  const rawVmk = randomBytes(32);
  const vmk = await importAesGcmKey(rawVmk);
  const recoveryKey = generateRecoveryKey();

  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const inboxPrivateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const inboxPublicJwk = publicJwk(await crypto.subtle.exportKey('jwk', pair.publicKey));
  const keyId = await keyIdFor(inboxPublicJwk);

  const wrappedPrivate = await encryptAesGcm(
    vmk,
    `inbox-key|${vaultId}|${keyId}`,
    enc.encode(JSON.stringify(inboxPrivateJwk)),
  );
  let passphraseWrap = null;
  let directWrap = null;
  let directKey = null;
  // Passwordless `direct` mode is strictly scoped to local/shared-folder ACLs on trusted team
  // workstations (never LAN servers, remote vaults, or portable .psbackup.enc exports); the
  // unauthenticated directKey is an obfuscation wrap only, assuming OS filesystem ACLs guard the folder.
  if (mode === 'direct') {
    const rawDirect = randomBytes(32);
    try {
      const aesDirect = await importAesGcmKey(rawDirect);
      directWrap = await encryptAesGcm(aesDirect, `vmk|direct|${vaultId}`, rawVmk);
      directKey = toBase64Url(rawDirect);
    } finally {
      rawDirect.fill(0);
    }
  } else {
    passphraseWrap = await wrapBytesWithSecret(rawVmk, passphrase, `vmk|passphrase|${vaultId}`, iterations);
  }
  const recoveryWrap = await wrapBytesWithSecret(rawVmk, recoveryKey, `vmk|recovery|${vaultId}`, iterations);
  const rawVmkCopy = new Uint8Array(rawVmk);
  rawVmk.fill(0);
  rawVmkCopy.fill(0);

  const meta = {
    format: 'pharmasoins-vault-meta',
    version: VAULT_FORMAT_VERSION,
    accessMode: mode,
    ...(mode === 'direct' ? { directOpenRiskAcknowledgedAt: new Date().toISOString() } : {}),
    vaultId,
    createdAt: new Date().toISOString(),
    pharmacy: {
      name: pharmacy.name.trim().slice(0, 120),
      ...(pharmacy.street ? { street: String(pharmacy.street).trim().slice(0, 200) } : {}),
      ...(pharmacy.city ? { city: String(pharmacy.city).trim().slice(0, 120) } : {}),
      ...(pharmacy.province ? { province: String(pharmacy.province).trim().slice(0, 2).toUpperCase() } : {}),
      ...(pharmacy.postalCode ? { postalCode: String(pharmacy.postalCode).trim().slice(0, 12).toUpperCase() } : {}),
      address: String(pharmacy.address ?? '').trim().slice(0, 240),
      phone: String(pharmacy.phone ?? '').trim().slice(0, 40),
      fax: String(pharmacy.fax ?? '').trim().slice(0, 40),
      email: String(pharmacy.email ?? '').trim().slice(0, 120),
      applicantName: String(pharmacy.applicantName ?? '').trim().slice(0, 120),
      termsVersion: String(pharmacy.termsVersion ?? '').trim().slice(0, 40),
    },
    ...(passphraseWrap ? { passphraseWrap } : { passphraseWrap: null }),
    ...(directWrap ? { directWrap, directKey } : {}),
    recoveryWrap,
    inboxIdentity: {
      keyId,
      publicJwk: inboxPublicJwk,
      wrappedPrivateJwk: wrappedPrivate,
    },
    kiosk: {
      enabled: false,
      mode: 'qr',
      pairingTokenHash: null,
      updatedAt: null,
    },
  };
  return { meta, vmk, inboxPrivateJwk, recoveryKey };
}

/** True when the opened metadata uses the local passwordless direct-open wrap. */
export function isVaultPasswordless(meta) {
  return Boolean(
    meta
    && meta.accessMode === 'direct'
    && meta.directWrap
    && typeof meta.directKey === 'string',
  );
}

async function unwrapRawVmkWithMeta(meta, secret = '') {
  const value = String(secret ?? '');
  if (!value && meta.accessMode === 'direct' && meta.directWrap && typeof meta.directKey === 'string') {
    try {
      const aesDirect = await importAesGcmKey(fromBase64Url(meta.directKey));
      const rawVmk = await decryptAesGcm(aesDirect, `vmk|direct|${meta.vaultId}`, meta.directWrap.iv, meta.directWrap.ct);
      return { rawVmk, unlockedWith: 'direct' };
    } catch {
      return null;
    }
  }
  if (!value) return null;
  if (meta.passphraseWrap) {
    try {
      const rawVmk = await unwrapBytesWithSecret(meta.passphraseWrap, value, `vmk|passphrase|${meta.vaultId}`);
      return { rawVmk, unlockedWith: 'passphrase' };
    } catch { /* fall through to recovery */ }
  }
  const normalizedRecovery = normalizeRecoveryKey(value);
  if (normalizedRecovery && meta.recoveryWrap) {
    try {
      const rawVmk = await unwrapBytesWithSecret(meta.recoveryWrap, normalizedRecovery, `vmk|recovery|${meta.vaultId}`);
      return { rawVmk, unlockedWith: 'recovery' };
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * Unlock `vault.meta.json` using either direct folder mode, staff passphrase, or offline recovery key.
 */
export async function unlockVaultMeta(meta, secret = '') {
  if (!meta || meta.format !== 'pharmasoins-vault-meta' || meta.version !== VAULT_FORMAT_VERSION || !TOKEN_32.test(meta.vaultId ?? '')) {
    throw new Error('vault-meta-invalid');
  }
  const opened = await unwrapRawVmkWithMeta(meta, secret);
  if (!opened?.rawVmk) throw new Error('vault-unlock-failed');
  const { rawVmk, unlockedWith } = opened;

  let vmk;
  let inboxPrivateJwk;
  try {
    vmk = await importAesGcmKey(rawVmk);
    const id = meta.inboxIdentity;
    if (!id || typeof id.keyId !== 'string' || !id.wrappedPrivateJwk) throw new Error('vault-meta-invalid');
    const privBytes = await decryptAesGcm(
      vmk,
      `inbox-key|${meta.vaultId}|${id.keyId}`,
      id.wrappedPrivateJwk.iv,
      id.wrappedPrivateJwk.ct,
    );
    inboxPrivateJwk = JSON.parse(dec.decode(privBytes));
    if (
      !inboxPrivateJwk
      || inboxPrivateJwk.kty !== 'EC'
      || inboxPrivateJwk.crv !== 'P-256'
      || typeof inboxPrivateJwk.x !== 'string'
      || typeof inboxPrivateJwk.y !== 'string'
      || typeof inboxPrivateJwk.d !== 'string'
    ) {
      throw new Error('vault-meta-invalid');
    }
    if (
      id.publicJwk
      && (id.publicJwk.x !== inboxPrivateJwk.x || id.publicJwk.y !== inboxPrivateJwk.y)
    ) {
      throw new Error('vault-inbox-key-mismatch');
    }
  } catch (err) {
    if (err?.message === 'vault-inbox-key-mismatch') throw err;
    throw new Error('vault-unlock-failed');
  } finally {
    rawVmk.fill(0);
  }
  const inboxPublicJwk = { kty: 'EC', crv: 'P-256', x: inboxPrivateJwk.x, y: inboxPrivateJwk.y };
  return { vmk, inboxPrivateJwk, inboxPublicJwk, unlockedWith };
}

/**
 * Switch vault access mode between `'direct'` (passwordless shared folder) and `'passphrase'`,
 * or rotate an existing passphrase while keeping the Vault Master Key and encrypted backups intact.
 */
export async function setVaultAccessMode(meta, {
  currentSecret = '',
  accessMode,
  newPassphrase = '',
  iterations = DEFAULT_KDF_ITERATIONS,
} = {}) {
  if (!meta || meta.format !== 'pharmasoins-vault-meta' || meta.version !== VAULT_FORMAT_VERSION || !TOKEN_32.test(meta.vaultId ?? '')) {
    throw new Error('vault-meta-invalid');
  }
  const targetMode = accessMode === 'direct' ? 'direct' : 'passphrase';
  if (targetMode === 'direct' && meta.remoteSync?.enabled) {
    throw new Error('vault-remote-requires-password');
  }
  if (targetMode === 'passphrase') validatePassphrase(newPassphrase);
  const opened = await unwrapRawVmkWithMeta(meta, currentSecret);
  if (!opened?.rawVmk) throw new Error('vault-unlock-failed');
  const rawVmk = opened.rawVmk;
  try {
    if (targetMode === 'direct') {
      const rawDirect = randomBytes(32);
      try {
        const aesDirect = await importAesGcmKey(rawDirect);
        const directWrap = await encryptAesGcm(aesDirect, `vmk|direct|${meta.vaultId}`, rawVmk);
        return {
          ...meta,
          accessMode: 'direct',
          passphraseWrap: null,
          directWrap,
          directKey: toBase64Url(rawDirect),
        };
      } finally {
        rawDirect.fill(0);
      }
    }
    const passphraseWrap = await wrapBytesWithSecret(rawVmk, newPassphrase, `vmk|passphrase|${meta.vaultId}`, iterations);
    const nextMeta = { ...meta, accessMode: 'passphrase', passphraseWrap };
    delete nextMeta.directWrap;
    delete nextMeta.directKey;
    return nextMeta;
  } finally {
    rawVmk.fill(0);
  }
}

/**
 * Re-wrap the vault master key under a new passphrase (accepting the current passphrase, direct
 * folder access, or the offline recovery key).
 */
export async function changeVaultPassphrase(meta, currentSecret, newPassphrase, iterations = DEFAULT_KDF_ITERATIONS) {
  return setVaultAccessMode(meta, {
    currentSecret,
    accessMode: 'passphrase',
    newPassphrase,
    iterations,
  });
}

export async function sealEvent(vmk, vaultId, event) {
  if (!TOKEN_32.test(vaultId ?? '') || !event || typeof event.id !== 'string' || !Number.isFinite(event.ts)) {
    throw new Error('vault-event-invalid');
  }
  const aad = `event|${vaultId}|${event.id}|${event.ts}`;
  const sealed = await encryptAesGcm(vmk, aad, enc.encode(canonicalJson(event)));
  return { v: VAULT_FORMAT_VERSION, id: event.id, ts: event.ts, ...sealed };
}

export async function openEvent(vmk, vaultId, sealed) {
  if (!TOKEN_32.test(vaultId ?? '') || !sealed || sealed.v !== VAULT_FORMAT_VERSION
      || typeof sealed.id !== 'string' || !Number.isFinite(sealed.ts)) {
    throw new Error('vault-event-invalid');
  }
  const aad = `event|${vaultId}|${sealed.id}|${sealed.ts}`;
  const plain = await decryptAesGcm(vmk, aad, sealed.iv, sealed.ct);
  const event = JSON.parse(dec.decode(plain));
  if (event.id !== sealed.id || event.ts !== sealed.ts) throw new Error('vault-event-tampered');
  return event;
}

export async function sealSnapshot(vmk, vaultId, snapshot) {
  if (!TOKEN_32.test(vaultId ?? '') || !snapshot || !Number.isInteger(snapshot.revision)) {
    throw new Error('vault-snapshot-invalid');
  }
  const rawBytes = enc.encode(canonicalJson(snapshot));
  const compression = typeof CompressionStream === 'function' ? 'deflate-raw' : 'none';
  const payloadBytes = compression === 'deflate-raw' ? await compressBytes(rawBytes) : rawBytes;
  const aad = compression === 'deflate-raw'
    ? `snapshot|${vaultId}|${snapshot.revision}|deflate-raw`
    : `snapshot|${vaultId}|${snapshot.revision}`;
  const sealed = await encryptAesGcm(vmk, aad, payloadBytes);
  return {
    v: VAULT_FORMAT_VERSION,
    revision: snapshot.revision,
    createdAt: snapshot.createdAt ?? new Date().toISOString(),
    ...(compression === 'deflate-raw' ? { compression } : {}),
    ...sealed,
  };
}

export async function openSnapshot(vmk, vaultId, sealed) {
  if (!TOKEN_32.test(vaultId ?? '') || !sealed || sealed.v !== VAULT_FORMAT_VERSION || !Number.isInteger(sealed.revision)) {
    throw new Error('vault-snapshot-invalid');
  }
  if (sealed.compression !== undefined && sealed.compression !== 'none' && sealed.compression !== 'deflate-raw') {
    throw new Error('vault-snapshot-invalid');
  }
  const compressed = sealed.compression === 'deflate-raw';
  const aad = compressed
    ? `snapshot|${vaultId}|${sealed.revision}|deflate-raw`
    : `snapshot|${vaultId}|${sealed.revision}`;
  const raw = await decryptAesGcm(vmk, aad, sealed.iv, sealed.ct);
  const plain = compressed ? await decompressBytes(raw) : raw;
  const snapshot = JSON.parse(dec.decode(plain));
  if (snapshot.revision !== sealed.revision) throw new Error('vault-snapshot-tampered');
  return snapshot;
}

function buildBackupHeader(state, meta, sha256, extra) {
  return {
    format: 'pharmasoins-vault-backup',
    version: extra.version,
    ...(extra.authMode ? { authMode: extra.authMode } : {}),
    ...(extra.compression ? { compression: extra.compression } : {}),
    vaultId: meta.vaultId,
    pharmacy: meta.pharmacy,
    exportedAt: new Date().toISOString(),
    revision: Number.isInteger(state.revision) ? state.revision : 0,
    counts: {
      cases: Array.isArray(state.cases) ? state.cases.length : 0,
      followUps: Array.isArray(state.followUps) ? state.followUps.length : 0,
    },
    ...(extra.kdf ? { kdf: extra.kdf } : {}),
    ...(extra.vaultMeta ? { vaultMeta: extra.vaultMeta } : {}),
    ...(extra.vmkWrap ? { vmkWrap: extra.vmkWrap } : {}),
    sha256,
  };
}

export async function exportEncryptedBackup(state, meta, backupPassphrase, iterations = DEFAULT_KDF_ITERATIONS) {
  validatePassphrase(backupPassphrase);
  if (!meta || !TOKEN_32.test(meta.vaultId ?? '')) throw new Error('vault-meta-invalid');
  const payload = canonicalJson(state);
  const sha256 = await sha256Hex(payload);
  const salt = randomBytes(16);
  const header = buildBackupHeader(state, meta, sha256, {
    version: VAULT_FORMAT_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64Url(salt) },
  });
  const key = await derivePbkdf2AesKey(backupPassphrase, salt, iterations, ['encrypt']);
  const sealed = await encryptAesGcm(key, canonicalJson(header), enc.encode(payload));
  return { ...header, ...sealed };
}

/**
 * Create a self-contained v2 encrypted backup bound to the pharmacy's Vault Master Key.
 * Allows instant automatic/1-click backups without asking for a second passphrase and restores
 * seamlessly using either the vault passphrase, offline recovery key, or an unlocked VMK.
 */
export async function exportVaultKeyBackup(state, meta, vmk) {
  const hasWrap = Boolean(meta?.passphraseWrap || (meta?.accessMode === 'direct' && meta?.directWrap && meta?.directKey));
  if (!meta || !TOKEN_32.test(meta.vaultId ?? '') || !vmk || !hasWrap || !meta.recoveryWrap) {
    throw new Error('vault-meta-invalid');
  }
  // Never embed unauthenticated directKey/directWrap inside portable `.psbackup.enc` archives:
  // restoring externally must require the pharmacy passphrase, active VMK, or recovery key PS-….
  const embeddedMeta = { ...meta };
  if (embeddedMeta.directKey || embeddedMeta.directWrap || embeddedMeta.accessMode === 'direct') {
    delete embeddedMeta.directKey;
    delete embeddedMeta.directWrap;
    embeddedMeta.accessMode = embeddedMeta.passphraseWrap ? 'passphrase' : 'recovery-only';
  }
  const payload = canonicalJson(state);
  const sha256 = await sha256Hex(payload);
  const rawDataKey = randomBytes(32);
  let header;
  let sealed;
  try {
    const dataKey = await importAesGcmKey(rawDataKey);
    const vmkWrap = await encryptAesGcm(vmk, `backup-vmk|${meta.vaultId}|${sha256}`, rawDataKey);
    const compression = typeof CompressionStream === 'function' ? 'deflate-raw' : 'none';
    const compressed = compression === 'deflate-raw' ? await compressBytes(enc.encode(payload)) : enc.encode(payload);
    header = buildBackupHeader(state, embeddedMeta, sha256, {
      version: 2,
      authMode: 'vault-key',
      compression,
      vaultMeta: embeddedMeta,
      vmkWrap,
    });
    sealed = await encryptAesGcm(dataKey, canonicalJson(header), compressed);
  } finally {
    rawDataKey.fill(0);
  }
  return { ...header, ...sealed };
}

export async function inspectAndOpenBackup(backupObj, backupPassphrase = '', opts = {}) {
  if (!backupObj || backupObj.format !== 'pharmasoins-vault-backup' || !TOKEN_64.test(backupObj.sha256 ?? '')) {
    throw new Error('backup-invalid');
  }
  if (backupObj.version === 2 && backupObj.authMode === 'vault-key') {
    if (!TOKEN_32.test(backupObj.vaultId ?? '') || !backupObj.vaultMeta || !backupObj.vmkWrap) {
      throw new Error('backup-invalid');
    }
    const header = {
      format: backupObj.format,
      version: backupObj.version,
      authMode: backupObj.authMode,
      compression: backupObj.compression,
      vaultId: backupObj.vaultId,
      pharmacy: backupObj.pharmacy,
      exportedAt: backupObj.exportedAt,
      revision: backupObj.revision,
      counts: backupObj.counts,
      vaultMeta: backupObj.vaultMeta,
      vmkWrap: backupObj.vmkWrap,
      sha256: backupObj.sha256,
    };
    const aadVmk = `backup-vmk|${backupObj.vaultId}|${backupObj.sha256}`;
    let rawDataKey = null;
    if (opts?.vmk && (!opts.expectedVaultId || opts.expectedVaultId === backupObj.vaultId)) {
      try {
        rawDataKey = await decryptAesGcm(opts.vmk, aadVmk, backupObj.vmkWrap.iv, backupObj.vmkWrap.ct);
      } catch {
        rawDataKey = null;
      }
    }
    if (!rawDataKey && String(backupPassphrase ?? '')) {
      try {
        const unlocked = await unlockVaultMeta(backupObj.vaultMeta, backupPassphrase);
        rawDataKey = await decryptAesGcm(unlocked.vmk, aadVmk, backupObj.vmkWrap.iv, backupObj.vmkWrap.ct);
      } catch {
        rawDataKey = null;
      }
    }
    if (!rawDataKey) throw new Error('backup-decrypt-failed');
    let plainText;
    try {
      const dataKey = await importAesGcmKey(rawDataKey);
      const rawBytes = await decryptAesGcm(dataKey, canonicalJson(header), backupObj.iv, backupObj.ct);
      const outBytes = backupObj.compression === 'deflate-raw' ? await decompressBytes(rawBytes) : rawBytes;
      plainText = dec.decode(outBytes);
    } catch {
      throw new Error('backup-decrypt-failed');
    } finally {
      rawDataKey.fill(0);
    }
    if ((await sha256Hex(plainText)) !== backupObj.sha256) throw new Error('backup-corrupted');
    return { header, state: JSON.parse(plainText) };
  }
  if (backupObj.version !== VAULT_FORMAT_VERSION || !backupObj.kdf) {
    throw new Error('backup-invalid');
  }
  const header = {
    format: backupObj.format,
    version: backupObj.version,
    vaultId: backupObj.vaultId,
    pharmacy: backupObj.pharmacy,
    exportedAt: backupObj.exportedAt,
    revision: backupObj.revision,
    counts: backupObj.counts,
    kdf: backupObj.kdf,
    sha256: backupObj.sha256,
  };
  let plainText;
  try {
    const key = await derivePbkdf2AesKey(
      String(backupPassphrase ?? ''),
      fromBase64Url(backupObj.kdf.salt),
      Number(backupObj.kdf.iterations),
      ['decrypt'],
    );
    const plainBytes = await decryptAesGcm(key, canonicalJson(header), backupObj.iv, backupObj.ct);
    plainText = dec.decode(plainBytes);
  } catch {
    throw new Error('backup-decrypt-failed');
  }
  if ((await sha256Hex(plainText)) !== backupObj.sha256) throw new Error('backup-corrupted');
  return { header, state: JSON.parse(plainText) };
}

async function deriveInboxKey(privateJwk, peerPublicJwk, { submissionId, vaultId, ephemeralPublic, staticPublic }) {
  const privKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pubKey = await crypto.subtle.importKey('jwk', publicJwk(peerPublicJwk), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, privKey, 256);
  const salt = await crypto.subtle.digest('SHA-256', enc.encode(`${submissionId}|${vaultId}|${ephemeralPublic.x}|${staticPublic.x}`));
  const hkdfBase = await crypto.subtle.importKey('raw', shared, { name: 'HKDF' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('pharmasoins-vault-inbox-v1') },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Seal a tablet/kiosk consultation submission to a pharmacy's P-256 public key.
 * No server holds the decryption key; only the unlocked pharmacy vault can open it.
 */
export async function sealInboxSubmission(recipientPublicJwk, vaultId, submission) {
  if (!TOKEN_32.test(vaultId ?? '') || !submission || typeof submission !== 'object') {
    throw new Error('inbox-submission-invalid');
  }
  const recipient = publicJwk(recipientPublicJwk);
  const keyId = await keyIdFor(recipient);
  const submissionId = typeof submission.submissionId === 'string' && /^[a-f0-9]{16,64}$/.test(submission.submissionId)
    ? submission.submissionId
    : hex(randomBytes(16));
  const sentAt = submission.sentAt ?? new Date().toISOString();
  const payloadObj = { ...submission, submissionId, sentAt };

  const ephPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPriv = await crypto.subtle.exportKey('jwk', ephPair.privateKey);
  const ephPub = publicJwk(await crypto.subtle.exportKey('jwk', ephPair.publicKey));
  const key = await deriveInboxKey(ephPriv, recipient, {
    submissionId, vaultId, ephemeralPublic: ephPub, staticPublic: recipient,
  });
  const sealed = await encryptAesGcm(key, `inbox|${vaultId}|${submissionId}|${keyId}`, enc.encode(canonicalJson(payloadObj)));
  return {
    v: VAULT_FORMAT_VERSION,
    alg: 'P-256+HKDF-SHA256+AES-256-GCM',
    vaultId,
    submissionId,
    keyId,
    sentAt,
    ephemeral: ephPub,
    ...sealed,
  };
}

export async function openInboxSubmission(privateJwk, vaultId, sealed) {
  if (!TOKEN_32.test(vaultId ?? '') || !sealed || sealed.v !== VAULT_FORMAT_VERSION
      || sealed.alg !== 'P-256+HKDF-SHA256+AES-256-GCM' || sealed.vaultId !== vaultId
      || typeof sealed.submissionId !== 'string' || !sealed.ephemeral) {
    throw new Error('inbox-envelope-invalid');
  }
  const recipient = publicJwk(privateJwk);
  const keyId = await keyIdFor(recipient);
  if (sealed.keyId !== keyId) throw new Error('inbox-key-mismatch');
  const ephPub = publicJwk(sealed.ephemeral);
  const key = await deriveInboxKey(privateJwk, ephPub, {
    submissionId: sealed.submissionId, vaultId, ephemeralPublic: ephPub, staticPublic: recipient,
  });
  try {
    const plain = await decryptAesGcm(key, `inbox|${vaultId}|${sealed.submissionId}|${keyId}`, sealed.iv, sealed.ct);
    const parsed = JSON.parse(dec.decode(plain));
    if (parsed.submissionId !== sealed.submissionId) throw new Error('inbox-tampered');
    return parsed;
  } catch {
    throw new Error('inbox-open-failed');
  }
}

export const PIN_QR_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PIN_RANGE = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
function randomSixDigitPin() {
  for (let i = 0; i < 8; i += 1) {
    const val = crypto.getRandomValues(new Uint32Array(1))[0];
    if (val < PIN_RANGE) return String(val % 1_000_000).padStart(6, '0');
  }
  return String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
}

// BIP39 French wordlist, normalized to ASCII lowercase and de-duplicated. Kept inline so the
// static browser module stays import-free like the rest of the relay modules.
const ACCESS_CODE_WORDS = Object.freeze(['abaisser',
  'abandon',
  'abdiquer',
  'abeille',
  'abolir',
  'aborder',
  'aboutir',
  'aboyer',
  'abrasif',
  'abreuver',
  'abriter',
  'abroger',
  'abrupt',
  'absence',
  'absolu',
  'absurde',
  'abusif',
  'abyssal',
  'academie',
  'acajou',
  'acarien',
  'accabler',
  'accepter',
  'acclamer',
  'accolade',
  'accroche',
  'accuser',
  'acerbe',
  'achat',
  'acheter',
  'aciduler',
  'acier',
  'acompte',
  'acquerir',
  'acronyme',
  'acteur',
  'actif',
  'actuel',
  'adepte',
  'adequat',
  'adhesif',
  'adjectif',
  'adjuger',
  'admettre',
  'admirer',
  'adopter',
  'adorer',
  'adoucir',
  'adresse',
  'adroit',
  'adulte',
  'adverbe',
  'aerer',
  'aeronef',
  'affaire',
  'affecter',
  'affiche',
  'affreux',
  'affubler',
  'agacer',
  'agencer',
  'agile',
  'agiter',
  'agrafer',
  'agreable',
  'agrume',
  'aider',
  'aiguille',
  'ailier',
  'aimable',
  'aisance',
  'ajouter',
  'ajuster',
  'alarmer',
  'alchimie',
  'alerte',
  'algebre',
  'algue',
  'aliener',
  'aliment',
  'alleger',
  'alliage',
  'allouer',
  'allumer',
  'alourdir',
  'alpaga',
  'altesse',
  'alveole',
  'amateur',
  'ambigu',
  'ambre',
  'amenager',
  'amertume',
  'amidon',
  'amiral',
  'amorcer',
  'amour',
  'amovible',
  'amphibie',
  'ampleur',
  'amusant',
  'analyse',
  'anaphore',
  'anarchie',
  'anatomie',
  'ancien',
  'aneantir',
  'angle',
  'angoisse',
  'anguleux',
  'animal',
  'annexer',
  'annonce',
  'annuel',
  'anodin',
  'anomalie',
  'anonyme',
  'anormal',
  'antenne',
  'antidote',
  'anxieux',
  'apaiser',
  'aperitif',
  'aplanir',
  'apologie',
  'appareil',
  'appeler',
  'apporter',
  'appuyer',
  'aquarium',
  'aqueduc',
  'arbitre',
  'arbuste',
  'ardeur',
  'ardoise',
  'argent',
  'arlequin',
  'armature',
  'armement',
  'armoire',
  'armure',
  'arpenter',
  'arracher',
  'arriver',
  'arroser',
  'arsenic',
  'arteriel',
  'article',
  'aspect',
  'asphalte',
  'aspirer',
  'assaut',
  'asservir',
  'assiette',
  'associer',
  'assurer',
  'asticot',
  'astre',
  'astuce',
  'atelier',
  'atome',
  'atrium',
  'atroce',
  'attaque',
  'attentif',
  'attirer',
  'attraper',
  'aubaine',
  'auberge',
  'audace',
  'audible',
  'augurer',
  'aurore',
  'automne',
  'autruche',
  'avaler',
  'avancer',
  'avarice',
  'avenir',
  'averse',
  'aveugle',
  'aviateur',
  'avide',
  'avion',
  'aviser',
  'avoine',
  'avouer',
  'avril',
  'axial',
  'axiome',
  'badge',
  'bafouer',
  'bagage',
  'baguette',
  'baignade',
  'balancer',
  'balcon',
  'baleine',
  'balisage',
  'bambin',
  'bancaire',
  'bandage',
  'banlieue',
  'banniere',
  'banquier',
  'barbier',
  'baril',
  'baron',
  'barque',
  'barrage',
  'bassin',
  'bastion',
  'bataille',
  'bateau',
  'batterie',
  'baudrier',
  'bavarder',
  'belette',
  'belier',
  'belote',
  'benefice',
  'berceau',
  'berger',
  'berline',
  'bermuda',
  'besace',
  'besogne',
  'betail',
  'beurre',
  'biberon',
  'bicycle',
  'bidule',
  'bijou',
  'bilan',
  'bilingue',
  'billard',
  'binaire',
  'biologie',
  'biopsie',
  'biotype',
  'biscuit',
  'bison',
  'bistouri',
  'bitume',
  'bizarre',
  'blafard',
  'blague',
  'blanchir',
  'blessant',
  'blinder',
  'blond',
  'bloquer',
  'blouson',
  'bobard',
  'bobine',
  'boire',
  'boiser',
  'bolide',
  'bonbon',
  'bondir',
  'bonheur',
  'bonifier',
  'bonus',
  'bordure',
  'borne',
  'botte',
  'boucle',
  'boueux',
  'bougie',
  'boulon',
  'bouquin',
  'bourse',
  'boussole',
  'boutique',
  'boxeur',
  'branche',
  'brasier',
  'brave',
  'brebis',
  'breche',
  'breuvage',
  'bricoler',
  'brigade',
  'brillant',
  'brioche',
  'brique',
  'brochure',
  'broder',
  'bronzer',
  'brousse',
  'broyeur',
  'brume',
  'brusque',
  'brutal',
  'bruyant',
  'buffle',
  'buisson',
  'bulletin',
  'bureau',
  'burin',
  'bustier',
  'butiner',
  'butoir',
  'buvable',
  'buvette',
  'cabanon',
  'cabine',
  'cachette',
  'cadeau',
  'cadre',
  'cafeine',
  'caillou',
  'caisson',
  'calculer',
  'calepin',
  'calibre',
  'calmer',
  'calomnie',
  'calvaire',
  'camarade',
  'camera',
  'camion',
  'campagne',
  'canal',
  'caneton',
  'canon',
  'cantine',
  'canular',
  'capable',
  'caporal',
  'caprice',
  'capsule',
  'capter',
  'capuche',
  'carabine',
  'carbone',
  'caresser',
  'caribou',
  'carnage',
  'carotte',
  'carreau',
  'carton',
  'cascade',
  'casier',
  'casque',
  'cassure',
  'causer',
  'caution',
  'cavalier',
  'caverne',
  'caviar',
  'cedille',
  'ceinture',
  'celeste',
  'cellule',
  'cendrier',
  'censurer',
  'central',
  'cercle',
  'cerebral',
  'cerise',
  'cerner',
  'cerveau',
  'cesser',
  'chagrin',
  'chaise',
  'chaleur',
  'chambre',
  'chance',
  'chapitre',
  'charbon',
  'chasseur',
  'chaton',
  'chausson',
  'chavirer',
  'chemise',
  'chenille',
  'chequier',
  'chercher',
  'cheval',
  'chien',
  'chiffre',
  'chignon',
  'chimere',
  'chiot',
  'chlorure',
  'chocolat',
  'choisir',
  'chose',
  'chouette',
  'chrome',
  'chute',
  'cigare',
  'cigogne',
  'cimenter',
  'cinema',
  'cintrer',
  'circuler',
  'cirer',
  'cirque',
  'citerne',
  'citoyen',
  'citron',
  'civil',
  'clairon',
  'clameur',
  'claquer',
  'classe',
  'clavier',
  'client',
  'cligner',
  'climat',
  'clivage',
  'cloche',
  'clonage',
  'cloporte',
  'cobalt',
  'cobra',
  'cocasse',
  'cocotier',
  'coder',
  'codifier',
  'coffre',
  'cogner',
  'cohesion',
  'coiffer',
  'coincer',
  'colere',
  'colibri',
  'colline',
  'colmater',
  'colonel',
  'combat',
  'comedie',
  'commande',
  'compact',
  'concert',
  'conduire',
  'confier',
  'congeler',
  'connoter',
  'consonne',
  'contact',
  'convexe',
  'copain',
  'copie',
  'corail',
  'corbeau',
  'cordage',
  'corniche',
  'corpus',
  'correct',
  'cortege',
  'cosmique',
  'costume',
  'coton',
  'coude',
  'coupure',
  'courage',
  'couteau',
  'couvrir',
  'coyote',
  'crabe',
  'crainte',
  'cravate',
  'crayon',
  'creature',
  'crediter',
  'cremeux',
  'creuser',
  'crevette',
  'cribler',
  'crier',
  'cristal',
  'critere',
  'croire',
  'croquer',
  'crotale',
  'crucial',
  'cruel',
  'crypter',
  'cubique',
  'cueillir',
  'cuillere',
  'cuisine',
  'cuivre',
  'culminer',
  'cultiver',
  'cumuler',
  'cupide',
  'curatif',
  'curseur',
  'cyanure',
  'cycle',
  'cylindre',
  'cynique',
  'daigner',
  'damier',
  'danger',
  'danseur',
  'dauphin',
  'debattre',
  'debiter',
  'deborder',
  'debrider',
  'debutant',
  'decaler',
  'decembre',
  'dechirer',
  'decider',
  'declarer',
  'decorer',
  'decrire',
  'decupler',
  'dedale',
  'deductif',
  'deesse',
  'defensif',
  'defiler',
  'defrayer',
  'degager',
  'degivrer',
  'deglutir',
  'degrafer',
  'dejeuner',
  'delice',
  'deloger',
  'demander',
  'demeurer',
  'demolir',
  'denicher',
  'denouer',
  'dentelle',
  'denuder',
  'depart',
  'depenser',
  'dephaser',
  'deplacer',
  'deposer',
  'deranger',
  'derober',
  'desastre',
  'descente',
  'desert',
  'designer',
  'desobeir',
  'dessiner',
  'destrier',
  'detacher',
  'detester',
  'detourer',
  'detresse',
  'devancer',
  'devenir',
  'deviner',
  'devoir',
  'diable',
  'dialogue',
  'diamant',
  'dicter',
  'differer',
  'digerer',
  'digital',
  'digne',
  'diluer',
  'dimanche',
  'diminuer',
  'dioxyde',
  'directif',
  'diriger',
  'discuter',
  'disposer',
  'dissiper',
  'distance',
  'divertir',
  'diviser',
  'docile',
  'docteur',
  'dogme',
  'doigt',
  'domaine',
  'domicile',
  'dompter',
  'donateur',
  'donjon',
  'donner',
  'dopamine',
  'dortoir',
  'dorure',
  'dosage',
  'doseur',
  'dossier',
  'dotation',
  'douanier',
  'double',
  'douceur',
  'douter',
  'doyen',
  'dragon',
  'draper',
  'dresser',
  'dribbler',
  'droiture',
  'duperie',
  'duplexe',
  'durable',
  'durcir',
  'dynastie',
  'eblouir',
  'ecarter',
  'echarpe',
  'echelle',
  'eclairer',
  'eclipse',
  'eclore',
  'ecluse',
  'ecole',
  'economie',
  'ecorce',
  'ecouter',
  'ecraser',
  'ecremer',
  'ecrivain',
  'ecrou',
  'ecume',
  'ecureuil',
  'edifier',
  'eduquer',
  'effacer',
  'effectif',
  'effigie',
  'effort',
  'effrayer',
  'effusion',
  'egaliser',
  'egarer',
  'ejecter',
  'elaborer',
  'elargir',
  'electron',
  'elegant',
  'elephant',
  'eleve',
  'eligible',
  'elitisme',
  'eloge',
  'elucider',
  'eluder',
  'emballer',
  'embellir',
  'embryon',
  'emeraude',
  'emission',
  'emmener',
  'emotion',
  'emouvoir',
  'empereur',
  'employer',
  'emporter',
  'emprise',
  'emulsion',
  'encadrer',
  'enchere',
  'enclave',
  'encoche',
  'endiguer',
  'endosser',
  'endroit',
  'enduire',
  'energie',
  'enfance',
  'enfermer',
  'enfouir',
  'engager',
  'engin',
  'englober',
  'enigme',
  'enjamber',
  'enjeu',
  'enlever',
  'ennemi',
  'ennuyeux',
  'enrichir',
  'enrobage',
  'enseigne',
  'entasser',
  'entendre',
  'entier',
  'entourer',
  'entraver',
  'enumerer',
  'envahir',
  'enviable',
  'envoyer',
  'enzyme',
  'eolien',
  'epaissir',
  'epargne',
  'epatant',
  'epaule',
  'epicerie',
  'epidemie',
  'epier',
  'epilogue',
  'epine',
  'episode',
  'epitaphe',
  'epoque',
  'epreuve',
  'eprouver',
  'epuisant',
  'equerre',
  'equipe',
  'eriger',
  'erosion',
  'erreur',
  'eruption',
  'escalier',
  'espadon',
  'espece',
  'espiegle',
  'espoir',
  'esprit',
  'esquiver',
  'essayer',
  'essence',
  'essieu',
  'essorer',
  'estime',
  'estomac',
  'estrade',
  'etagere',
  'etaler',
  'etanche',
  'etatique',
  'eteindre',
  'etendoir',
  'eternel',
  'ethanol',
  'ethique',
  'ethnie',
  'etirer',
  'etoffer',
  'etoile',
  'etonnant',
  'etourdir',
  'etrange',
  'etroit',
  'etude',
  'euphorie',
  'evaluer',
  'evasion',
  'eventail',
  'evidence',
  'eviter',
  'evolutif',
  'evoquer',
  'exact',
  'exagerer',
  'exaucer',
  'exceller',
  'excitant',
  'exclusif',
  'excuse',
  'executer',
  'exemple',
  'exercer',
  'exhaler',
  'exhorter',
  'exigence',
  'exiler',
  'exister',
  'exotique',
  'expedier',
  'explorer',
  'exposer',
  'exprimer',
  'exquis',
  'extensif',
  'extraire',
  'exulter',
  'fable',
  'fabuleux',
  'facette',
  'facile',
  'facture',
  'faiblir',
  'falaise',
  'fameux',
  'famille',
  'farceur',
  'farfelu',
  'farine',
  'farouche',
  'fasciner',
  'fatal',
  'fatigue',
  'faucon',
  'fautif',
  'faveur',
  'favori',
  'febrile',
  'feconder',
  'federer',
  'felin',
  'femme',
  'femur',
  'fendoir',
  'feodal',
  'fermer',
  'feroce',
  'ferveur',
  'festival',
  'feuille',
  'feutre',
  'fevrier',
  'fiasco',
  'ficeler',
  'fictif',
  'fidele',
  'figure',
  'filature',
  'filetage',
  'filiere',
  'filleul',
  'filmer',
  'filou',
  'filtrer',
  'financer',
  'finir',
  'fiole',
  'firme',
  'fissure',
  'fixer',
  'flairer',
  'flamme',
  'flasque',
  'flatteur',
  'fleau',
  'fleche',
  'fleur',
  'flexion',
  'flocon',
  'flore',
  'fluctuer',
  'fluide',
  'fluvial',
  'folie',
  'fonderie',
  'fongible',
  'fontaine',
  'forcer',
  'forgeron',
  'formuler',
  'fortune',
  'fossile',
  'foudre',
  'fougere',
  'fouiller',
  'foulure',
  'fourmi',
  'fragile',
  'fraise',
  'franchir',
  'frapper',
  'frayeur',
  'fregate',
  'freiner',
  'frelon',
  'fremir',
  'frenesie',
  'frere',
  'friable',
  'friction',
  'frisson',
  'frivole',
  'froid',
  'fromage',
  'frontal',
  'frotter',
  'fruit',
  'fugitif',
  'fuite',
  'fureur',
  'furieux',
  'furtif',
  'fusion',
  'futur',
  'gagner',
  'galaxie',
  'galerie',
  'gambader',
  'garantir',
  'gardien',
  'garnir',
  'garrigue',
  'gazelle',
  'gazon',
  'geant',
  'gelatine',
  'gelule',
  'gendarme',
  'general',
  'genie',
  'genou',
  'gentil',
  'geologie',
  'geometre',
  'geranium',
  'germe',
  'gestuel',
  'geyser',
  'gibier',
  'gicler',
  'girafe',
  'givre',
  'glace',
  'glaive',
  'glisser',
  'globe',
  'gloire',
  'glorieux',
  'golfeur',
  'gomme',
  'gonfler',
  'gorge',
  'gorille',
  'goudron',
  'gouffre',
  'goulot',
  'goupille',
  'gourmand',
  'goutte',
  'graduel',
  'graffiti',
  'graine',
  'grand',
  'grappin',
  'gratuit',
  'gravir',
  'grenat',
  'griffure',
  'griller',
  'grimper',
  'grogner',
  'gronder',
  'grotte',
  'groupe',
  'gruger',
  'grutier',
  'gruyere',
  'guepard',
  'guerrier',
  'guide',
  'guimauve',
  'guitare',
  'gustatif',
  'gymnaste',
  'gyrostat',
  'habitude',
  'hachoir',
  'halte',
  'hameau',
  'hangar',
  'hanneton',
  'haricot',
  'harmonie',
  'harpon',
  'hasard',
  'helium',
  'hematome',
  'herbe',
  'herisson',
  'hermine',
  'heron',
  'hesiter',
  'heureux',
  'hiberner',
  'hibou',
  'hilarant',
  'histoire',
  'hiver',
  'homard',
  'hommage',
  'homogene',
  'honneur',
  'honorer',
  'honteux',
  'horde',
  'horizon',
  'horloge',
  'hormone',
  'horrible',
  'houleux',
  'housse',
  'hublot',
  'huileux',
  'humain',
  'humble',
  'humide',
  'humour',
  'hurler',
  'hydromel',
  'hygiene',
  'hymne',
  'hypnose',
  'idylle',
  'ignorer',
  'iguane',
  'illicite',
  'illusion',
  'image',
  'imbiber',
  'imiter',
  'immense',
  'immobile',
  'immuable',
  'impact',
  'imperial',
  'implorer',
  'imposer',
  'imprimer',
  'imputer',
  'incarner',
  'incendie',
  'incident',
  'incliner',
  'incolore',
  'indexer',
  'indice',
  'inductif',
  'inedit',
  'ineptie',
  'inexact',
  'infini',
  'infliger',
  'informer',
  'infusion',
  'ingerer',
  'inhaler',
  'inhiber',
  'injecter',
  'injure',
  'innocent',
  'inoculer',
  'inonder',
  'inscrire',
  'insecte',
  'insigne',
  'insolite',
  'inspirer',
  'instinct',
  'insulter',
  'intact',
  'intense',
  'intime',
  'intrigue',
  'intuitif',
  'inutile',
  'invasion',
  'inventer',
  'inviter',
  'invoquer',
  'ironique',
  'irradier',
  'irreel',
  'irriter',
  'isoler',
  'ivoire',
  'ivresse',
  'jaguar',
  'jaillir',
  'jambe',
  'janvier',
  'jardin',
  'jauger',
  'jaune',
  'javelot',
  'jetable',
  'jeton',
  'jeudi',
  'jeunesse',
  'joindre',
  'joncher',
  'jongler',
  'joueur',
  'jouissif',
  'journal',
  'jovial',
  'joyau',
  'joyeux',
  'jubiler',
  'jugement',
  'junior',
  'jupon',
  'juriste',
  'justice',
  'juteux',
  'juvenile',
  'kayak',
  'kimono',
  'kiosque',
  'label',
  'labial',
  'labourer',
  'lacerer',
  'lactose',
  'lagune',
  'laine',
  'laisser',
  'laitier',
  'lambeau',
  'lamelle',
  'lampe',
  'lanceur',
  'langage',
  'lanterne',
  'lapin',
  'largeur',
  'larme',
  'laurier',
  'lavabo',
  'lavoir',
  'lecture',
  'legal',
  'leger',
  'legume',
  'lessive',
  'lettre',
  'levier',
  'lexique',
  'lezard',
  'liasse',
  'liberer',
  'libre',
  'licence',
  'licorne',
  'liege',
  'lievre',
  'ligature',
  'ligoter',
  'ligue',
  'limer',
  'limite',
  'limonade',
  'limpide',
  'lineaire',
  'lingot',
  'lionceau',
  'liquide',
  'lisiere',
  'lister',
  'lithium',
  'litige',
  'littoral',
  'livreur',
  'logique',
  'lointain',
  'loisir',
  'lombric',
  'loterie',
  'louer',
  'lourd',
  'loutre',
  'louve',
  'loyal',
  'lubie',
  'lucide',
  'lucratif',
  'lueur',
  'lugubre',
  'luisant',
  'lumiere',
  'lunaire',
  'lundi',
  'luron',
  'lutter',
  'luxueux',
  'machine',
  'magasin',
  'magenta',
  'magique',
  'maigre',
  'maillon',
  'maintien',
  'mairie',
  'maison',
  'majorer',
  'malaxer',
  'malefice',
  'malheur',
  'malice',
  'mallette',
  'mammouth',
  'mandater',
  'maniable',
  'manquant',
  'manteau',
  'manuel',
  'marathon',
  'marbre',
  'marchand',
  'mardi',
  'maritime',
  'marqueur',
  'marron',
  'marteler',
  'mascotte',
  'massif',
  'materiel',
  'matiere',
  'matraque',
  'maudire',
  'maussade',
  'mauve',
  'maximal',
  'mechant',
  'meconnu',
  'medaille',
  'medecin',
  'mediter',
  'meduse',
  'meilleur',
  'melange',
  'melodie',
  'membre',
  'memoire',
  'menacer',
  'mener',
  'menhir',
  'mensonge',
  'mentor',
  'mercredi',
  'merite',
  'merle',
  'messager',
  'mesure',
  'metal',
  'meteore',
  'methode',
  'metier',
  'meuble',
  'miauler',
  'microbe',
  'miette',
  'mignon',
  'migrer',
  'milieu',
  'million',
  'mimique',
  'mince',
  'mineral',
  'minimal',
  'minorer',
  'minute',
  'miracle',
  'miroiter',
  'missile',
  'mixte',
  'mobile',
  'moderne',
  'moelleux',
  'mondial',
  'moniteur',
  'monnaie',
  'monotone',
  'monstre',
  'montagne',
  'monument',
  'moqueur',
  'morceau',
  'morsure',
  'mortier',
  'moteur',
  'motif',
  'mouche',
  'moufle',
  'moulin',
  'mousson',
  'mouton',
  'mouvant',
  'multiple',
  'munition',
  'muraille',
  'murene',
  'murmure',
  'muscle',
  'museum',
  'musicien',
  'mutation',
  'muter',
  'mutuel',
  'myriade',
  'myrtille',
  'mystere',
  'mythique',
  'nageur',
  'nappe',
  'narquois',
  'narrer',
  'natation',
  'nation',
  'nature',
  'naufrage',
  'nautique',
  'navire',
  'nebuleux',
  'nectar',
  'nefaste',
  'negation',
  'negliger',
  'negocier',
  'neige',
  'nerveux',
  'nettoyer',
  'neurone',
  'neutron',
  'neveu',
  'niche',
  'nickel',
  'nitrate',
  'niveau',
  'noble',
  'nocif',
  'nocturne',
  'noirceur',
  'noisette',
  'nomade',
  'nombreux',
  'nommer',
  'normatif',
  'notable',
  'notifier',
  'notoire',
  'nourrir',
  'nouveau',
  'novateur',
  'novembre',
  'novice',
  'nuage',
  'nuancer',
  'nuire',
  'nuisible',
  'numero',
  'nuptial',
  'nuque',
  'nutritif',
  'obeir',
  'objectif',
  'obliger',
  'obscur',
  'observer',
  'obstacle',
  'obtenir',
  'obturer',
  'occasion',
  'occuper',
  'ocean',
  'octobre',
  'octroyer',
  'octupler',
  'oculaire',
  'odeur',
  'odorant',
  'offenser',
  'officier',
  'offrir',
  'ogive',
  'oiseau',
  'oisillon',
  'olfactif',
  'olivier',
  'ombrage',
  'omettre',
  'onctueux',
  'onduler',
  'onereux',
  'onirique',
  'opale',
  'opaque',
  'operer',
  'opinion',
  'opportun',
  'opprimer',
  'opter',
  'optique',
  'orageux',
  'orange',
  'orbite',
  'ordonner',
  'oreille',
  'organe',
  'orgueil',
  'orifice',
  'ornement',
  'orque',
  'ortie',
  'osciller',
  'osmose',
  'ossature',
  'otarie',
  'ouragan',
  'ourson',
  'outil',
  'outrager',
  'ouvrage',
  'ovation',
  'oxyde',
  'oxygene',
  'ozone',
  'paisible',
  'palace',
  'palmares',
  'palourde',
  'palper',
  'panache',
  'panda',
  'pangolin',
  'paniquer',
  'panneau',
  'panorama',
  'pantalon',
  'papaye',
  'papier',
  'papoter',
  'papyrus',
  'paradoxe',
  'parcelle',
  'paresse',
  'parfumer',
  'parler',
  'parole',
  'parrain',
  'parsemer',
  'partager',
  'parure',
  'parvenir',
  'passion',
  'pasteque',
  'paternel',
  'patience',
  'patron',
  'pavillon',
  'pavoiser',
  'payer',
  'paysage',
  'peigne',
  'peintre',
  'pelage',
  'pelican',
  'pelle',
  'pelouse',
  'peluche',
  'pendule',
  'penetrer',
  'penible',
  'pensif',
  'penurie',
  'pepite',
  'peplum',
  'perdrix',
  'perforer',
  'periode',
  'permuter',
  'perplexe',
  'persil',
  'perte',
  'peser',
  'petale',
  'petit',
  'petrir',
  'peuple',
  'pharaon',
  'phobie',
  'phoque',
  'photon',
  'phrase',
  'physique',
  'piano',
  'pictural',
  'piece',
  'pierre',
  'pieuvre',
  'pilote',
  'pinceau',
  'pipette',
  'piquer',
  'pirogue',
  'piscine',
  'piston',
  'pivoter',
  'pixel',
  'pizza',
  'placard',
  'plafond',
  'plaisir',
  'planer',
  'plaque',
  'plastron',
  'plateau',
  'pleurer',
  'plexus',
  'pliage',
  'plomb',
  'plonger',
  'pluie',
  'plumage',
  'pochette',
  'poesie',
  'poete',
  'pointe',
  'poirier',
  'poisson',
  'poivre',
  'polaire',
  'policier',
  'pollen',
  'polygone',
  'pommade',
  'pompier',
  'ponctuel',
  'ponderer',
  'poney',
  'portique',
  'position',
  'posseder',
  'posture',
  'potager',
  'poteau',
  'potion',
  'pouce',
  'poulain',
  'poumon',
  'pourpre',
  'poussin',
  'pouvoir',
  'prairie',
  'pratique',
  'precieux',
  'predire',
  'prefixe',
  'prelude',
  'prenom',
  'presence',
  'pretexte',
  'prevoir',
  'primitif',
  'prince',
  'prison',
  'priver',
  'probleme',
  'proceder',
  'prodige',
  'profond',
  'progres',
  'proie',
  'projeter',
  'prologue',
  'promener',
  'propre',
  'prospere',
  'proteger',
  'prouesse',
  'proverbe',
  'prudence',
  'pruneau',
  'psychose',
  'public',
  'puceron',
  'puiser',
  'pulpe',
  'pulsar',
  'punaise',
  'punitif',
  'pupitre',
  'purifier',
  'puzzle',
  'pyramide',
  'quasar',
  'querelle',
  'question',
  'quietude',
  'quitter',
  'quotient',
  'racine',
  'raconter',
  'radieux',
  'ragondin',
  'raideur',
  'raisin',
  'ralentir',
  'rallonge',
  'ramasser',
  'rapide',
  'rasage',
  'ratisser',
  'ravager',
  'ravin',
  'rayonner',
  'reactif',
  'reagir',
  'realiser',
  'reanimer',
  'recevoir',
  'reciter',
  'reclamer',
  'recolter',
  'recruter',
  'reculer',
  'recycler',
  'rediger',
  'redouter',
  'refaire',
  'reflexe',
  'reformer',
  'refrain',
  'refuge',
  'regalien',
  'region',
  'reglage',
  'regulier',
  'reiterer',
  'rejeter',
  'rejouer',
  'relatif',
  'relever',
  'relief',
  'remarque',
  'remede',
  'remise',
  'remonter',
  'remplir',
  'remuer',
  'renard',
  'renfort',
  'renifler',
  'renoncer',
  'rentrer',
  'renvoi',
  'replier',
  'reporter',
  'reprise',
  'reptile',
  'requin',
  'reserve',
  'resineux',
  'resoudre',
  'respect',
  'rester',
  'resultat',
  'retablir',
  'retenir',
  'reticule',
  'retomber',
  'retracer',
  'reunion',
  'reussir',
  'revanche',
  'revivre',
  'revolte',
  'revulsif',
  'richesse',
  'rideau',
  'rieur',
  'rigide',
  'rigoler',
  'rincer',
  'riposter',
  'risible',
  'risque',
  'rituel',
  'rival',
  'riviere',
  'rocheux',
  'romance',
  'rompre',
  'ronce',
  'rondin',
  'roseau',
  'rosier',
  'rotatif',
  'rotor',
  'rotule',
  'rouge',
  'rouille',
  'rouleau',
  'routine',
  'royaume',
  'ruban',
  'rubis',
  'ruche',
  'ruelle',
  'rugueux',
  'ruiner',
  'ruisseau',
  'ruser',
  'rustique',
  'rythme',
  'sabler',
  'saboter',
  'sabre',
  'sacoche',
  'safari',
  'sagesse',
  'saisir',
  'salade',
  'salive',
  'salon',
  'saluer',
  'samedi',
  'sanction',
  'sanglier',
  'sarcasme',
  'sardine',
  'saturer',
  'saugrenu',
  'saumon',
  'sauter',
  'sauvage',
  'savant',
  'savonner',
  'scalpel',
  'scandale',
  'scelerat',
  'scenario',
  'sceptre',
  'schema',
  'science',
  'scinder',
  'score',
  'scrutin',
  'sculpter',
  'seance',
  'secable',
  'secher',
  'secouer',
  'secreter',
  'sedatif',
  'seduire',
  'seigneur',
  'sejour',
  'selectif',
  'semaine',
  'sembler',
  'semence',
  'seminal',
  'senateur',
  'sensible',
  'sentence',
  'separer',
  'sequence',
  'serein',
  'sergent',
  'serieux',
  'serrure',
  'serum',
  'service',
  'sesame',
  'sevir',
  'sevrage',
  'sextuple',
  'sideral',
  'siecle',
  'sieger',
  'siffler',
  'sigle',
  'signal',
  'silence',
  'silicium',
  'simple',
  'sincere',
  'sinistre',
  'siphon',
  'sirop',
  'sismique',
  'situer',
  'skier',
  'social',
  'socle',
  'sodium',
  'soigneux',
  'soldat',
  'soleil',
  'solitude',
  'soluble',
  'sombre',
  'sommeil',
  'somnoler',
  'sonde',
  'songeur',
  'sonnette',
  'sonore',
  'sorcier',
  'sortir',
  'sosie',
  'sottise',
  'soucieux',
  'soudure',
  'souffle',
  'soulever',
  'soupape',
  'source',
  'soutirer',
  'souvenir',
  'spacieux',
  'spatial',
  'special',
  'sphere',
  'spiral',
  'stable',
  'station',
  'sternum',
  'stimulus',
  'stipuler',
  'strict',
  'studieux',
  'stupeur',
  'styliste',
  'sublime',
  'substrat',
  'subtil',
  'subvenir',
  'succes',
  'sucre',
  'suffixe',
  'suggerer',
  'suiveur',
  'sulfate',
  'superbe',
  'supplier',
  'surface',
  'suricate',
  'surmener',
  'surprise',
  'sursaut',
  'survie',
  'suspect',
  'syllabe',
  'symbole',
  'symetrie',
  'synapse',
  'syntaxe',
  'systeme',
  'tabac',
  'tablier',
  'tactile',
  'tailler',
  'talent',
  'talisman',
  'talonner',
  'tambour',
  'tamiser',
  'tangible',
  'tapis',
  'taquiner',
  'tarder',
  'tarif',
  'tartine',
  'tasse',
  'tatami',
  'tatouage',
  'taupe',
  'taureau',
  'taxer',
  'temoin',
  'temporel',
  'tenaille',
  'tendre',
  'teneur',
  'tenir',
  'tension',
  'terminer',
  'terne',
  'terrible',
  'tetine',
  'texte',
  'theme',
  'theorie',
  'therapie',
  'thorax',
  'tibia',
  'tiede',
  'timide',
  'tirelire',
  'tiroir',
  'tissu',
  'titane',
  'titre',
  'tituber',
  'toboggan',
  'tolerant',
  'tomate',
  'tonique',
  'tonneau',
  'toponyme',
  'torche',
  'tordre',
  'tornade',
  'torpille',
  'torrent',
  'torse',
  'tortue',
  'totem',
  'toucher',
  'tournage',
  'tousser',
  'toxine',
  'traction',
  'trafic',
  'tragique',
  'trahir',
  'train',
  'trancher',
  'travail',
  'trefle',
  'tremper',
  'tresor',
  'treuil',
  'triage',
  'tribunal',
  'tricoter',
  'trilogie',
  'triomphe',
  'tripler',
  'triturer',
  'trivial',
  'trombone',
  'tronc',
  'tropical',
  'troupeau',
  'tuile',
  'tulipe',
  'tumulte',
  'tunnel',
  'turbine',
  'tuteur',
  'tutoyer',
  'tuyau',
  'tympan',
  'typhon',
  'typique',
  'tyran',
  'ubuesque',
  'ultime',
  'ultrason',
  'unanime',
  'unifier',
  'union',
  'unique',
  'unitaire',
  'univers',
  'uranium',
  'urbain',
  'urticant',
  'usage',
  'usine',
  'usuel',
  'usure',
  'utile',
  'utopie',
  'vacarme',
  'vaccin',
  'vagabond',
  'vague',
  'vaillant',
  'vaincre',
  'vaisseau',
  'valable',
  'valise',
  'vallon',
  'valve',
  'vampire',
  'vanille',
  'vapeur',
  'varier',
  'vaseux',
  'vassal',
  'vaste',
  'vecteur',
  'vedette',
  'vegetal',
  'vehicule',
  'veinard',
  'veloce',
  'vendredi',
  'venerer',
  'venger',
  'venimeux',
  'ventouse',
  'verdure',
  'verin',
  'vernir',
  'verrou',
  'verser',
  'vertu',
  'veston',
  'veteran',
  'vetuste',
  'vexant',
  'vexer',
  'viaduc',
  'viande',
  'victoire',
  'vidange',
  'video',
  'vignette',
  'vigueur',
  'vilain',
  'village',
  'vinaigre',
  'violon',
  'vipere',
  'virement',
  'virtuose',
  'virus',
  'visage',
  'viseur',
  'vision',
  'visqueux',
  'visuel',
  'vital',
  'vitesse',
  'viticole',
  'vitrine',
  'vivace',
  'vivipare',
  'vocation',
  'voguer',
  'voile',
  'voisin',
  'voiture',
  'volaille',
  'volcan',
  'voltiger',
  'volume',
  'vorace',
  'vortex',
  'voter',
  'vouloir',
  'voyage',
  'voyelle',
  'wagon',
  'xenon',
  'yacht',
  'zebre',
  'zenith',
  'zeste',
  'zoologie']);

// Unambiguous Base32 alphabet: 0/O and 1/I removed, so verbal/handwritten codes stay readable.
const PIN_QR_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function normalizePinQrCode(raw) {
  return String(raw ?? '').replace(/[\s-]+/g, '').toUpperCase();
}

const WORD_CODE_MIN = 2;
const WORD_CODE_MAX = 8;
const WORD_CODE_DEFAULT = 4;

/** Return a lowercase hyphen-joined word code when the input looks like 2-8 words. */
export function normalizeWordCode(raw) {
  const tokens = String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[\s\u2010-\u2015-]+/)
    .filter(Boolean);
  if (tokens.length < WORD_CODE_MIN || tokens.length > WORD_CODE_MAX) return null;
  if (!tokens.every((token) => /^[a-z]{3,12}$/.test(token))) return null;
  return tokens.join('-');
}

export function generateWordCode(count = WORD_CODE_DEFAULT) {
  const size = ACCESS_CODE_WORDS.length;
  const total = Math.max(WORD_CODE_MIN, Math.min(WORD_CODE_MAX, Number(count) || WORD_CODE_DEFAULT));
  const picks = crypto.getRandomValues(new Uint16Array(total));
  return [...picks].map((value) => ACCESS_CODE_WORDS[value % size]).join('-');
}

export function normalizeHybridCode(raw) {
  const tokens = String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[\s\u2010-\u2015-]+/)
    .filter(Boolean);
  if (tokens.length !== 3) return null;
  const [w1, w2, suffixRaw] = tokens;
  if (!/^[a-z]{3,12}$/i.test(w1) || !/^[a-z]{3,12}$/i.test(w2)) return null;
  const suffix = suffixRaw.toUpperCase();
  if (!/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/.test(suffix)) return null;
  return `${w1.toLowerCase()}-${w2.toLowerCase()}-${suffix}`;
}

function randomBase32Chars(length) {
  const alphabet = PIN_QR_ALPHABET;
  const size = alphabet.length; // 32 chars
  // 256 % 32 === 0, so `byte & 31` is already unbiased; rejection sampling keeps this
  // correct even if the alphabet size ever changes to a non-power-of-two.
  const limit = Math.floor(256 / size) * size;
  const chars = [];
  while (chars.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length - chars.length));
    for (const byte of bytes) {
      if (byte >= limit) continue;
      chars.push(alphabet[byte & (size - 1)]);
      if (chars.length === length) break;
    }
  }
  return chars.join('');
}

export function generateHybridAccessCode(wordCount = 2, suffixLength = 5) {
  const words = generateWordCode(wordCount);
  const suffix = randomBase32Chars(suffixLength);
  return `${words}-${suffix}`;
}

export function formatPinQrCode(raw) {
  const hybridCode = normalizeHybridCode(raw);
  if (hybridCode) return hybridCode;
  const wordCode = normalizeWordCode(raw);
  if (wordCode) return wordCode;
  const normalized = normalizePinQrCode(raw);
  if (/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{12}$/.test(normalized)) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}-${normalized.slice(8, 12)}`;
  }
  if (/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{10}$/.test(normalized)) {
    return `${normalized.slice(0, 5)}-${normalized.slice(5, 10)}`;
  }
  if (/^\d{6}$/.test(normalized)) {
    return `${normalized.slice(0, 3)} ${normalized.slice(3, 6)}`;
  }
  return String(raw ?? '').trim();
}

export function generatePinQrSecret(length = 12) {
  return formatPinQrCode(randomBase32Chars(length));
}

/**
 * Self-contained compressed + access-code-encrypted QR payload (`PSQ1:...`) requiring zero server
 * storage. When no `pin` is supplied, a 2-word + 5 unambiguous Base32 code (~47 bits, stretched with
 * 600,000 PBKDF2-SHA256 iterations) is generated and returned separately so it can be handed to
 * the patient out-of-band.
 */
export async function encodePinQr(form, { pin, iterations = DEFAULT_KDF_ITERATIONS, ttlMs = PIN_QR_DEFAULT_TTL_MS, nowMs = Date.now() } = {}) {
  const chosenPin = pin === undefined ? generateHybridAccessCode() : String(pin).trim();
  const hybridCode = normalizeHybridCode(chosenPin);
  const wordCode = hybridCode ? null : normalizeWordCode(chosenPin);
  const kdfPin = hybridCode ?? wordCode ?? normalizePinQrCode(chosenPin);
  const base32 = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8,16}$/.test(kdfPin);
  // Legacy numeric PIN fixtures stay decodable for backwards compatibility.
  const legacyNumeric = /^\d{4,12}$/.test(kdfPin);
  if (!hybridCode && !wordCode && !base32 && !legacyNumeric) throw new Error('pin-qr-pin-invalid');
  if (!Number.isInteger(iterations) || iterations < MIN_KDF_ITERATIONS) throw new Error('vault-kdf-invalid');

  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = Number.isFinite(ttlMs) && ttlMs > 0
    ? new Date(nowMs + ttlMs).toISOString()
    : undefined;
  const rawJson = enc.encode(canonicalJson({ v: 1, createdAt, ...(expiresAt ? { expiresAt } : {}), form }));
  const compressed = await compressBytes(rawJson);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await derivePbkdf2AesKey(kdfPin, salt, iterations, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`PSQ1|${iterations}`) },
    key,
    compressed,
  ));
  const packed = new Uint8Array(1 + 4 + 16 + 12 + ct.length);
  packed[0] = 1;
  new DataView(packed.buffer).setUint32(1, iterations, false);
  packed.set(salt, 5);
  packed.set(iv, 21);
  packed.set(ct, 33);
  return {
    payload: `PSQ1:${toBase64Url(packed)}`,
    pin: formatPinQrCode(chosenPin),
    ...(expiresAt ? { expiresAt } : {}),
  };
}

export async function decodePinQr(text, pin, { nowMs = Date.now(), allowExpired = false } = {}) {
  if (typeof text !== 'string' || !text.trim().startsWith('PSQ1:')) throw new Error('pin-qr-invalid');
  const packed = fromBase64Url(text.trim().slice(5));
  if (packed.length < 33 + 16 || packed[0] !== 1) throw new Error('pin-qr-invalid');
  const iterations = new DataView(packed.buffer, packed.byteOffset, packed.byteLength).getUint32(1, false);
  if (iterations < MIN_KDF_ITERATIONS || iterations > 5_000_000) throw new Error('pin-qr-invalid');
  const salt = packed.slice(5, 21);
  const iv = packed.slice(21, 33);
  const ct = packed.slice(33);
  const candidates = [];
  const hybridCode = normalizeHybridCode(pin);
  if (hybridCode) candidates.push(hybridCode);
  const wordCode = normalizeWordCode(pin);
  if (wordCode && !candidates.includes(wordCode)) candidates.push(wordCode);
  const legacyCode = normalizePinQrCode(pin);
  if (legacyCode && !candidates.includes(legacyCode)) candidates.push(legacyCode);
  let decompressed = null;
  for (const candidate of candidates) {
    try {
      const key = await derivePbkdf2AesKey(candidate, salt, iterations, ['decrypt']);
      const plain = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(`PSQ1|${iterations}`) },
        key,
        ct,
      ));
      decompressed = await decompressBytes(plain);
      break;
    } catch {
      // Try the next supported code shape (word code or legacy Base32/numeric).
    }
  }
  if (!decompressed) throw new Error('pin-qr-decrypt-failed');
  const parsed = JSON.parse(dec.decode(decompressed));
  if (!allowExpired && typeof parsed?.expiresAt === 'string') {
    const exp = Date.parse(parsed.expiresAt);
    if (Number.isFinite(exp) && exp < nowMs) throw new Error('pin-qr-expired');
  }
  return parsed;
}

function padP256Coordinate(bytes) {
  if (bytes.length > 32) throw new Error('vault-key-invalid');
  if (bytes.length === 32) return bytes;
  const out = new Uint8Array(32);
  out.set(bytes, 32 - bytes.length);
  return out;
}

function swapAsciiCase(value) {
  return String(value).replace(/[A-Za-z]/g, (ch) => (ch <= 'Z' ? ch.toLowerCase() : ch.toUpperCase()));
}

/**
 * Self-contained compressed + ECDH-encrypted QR payload (`PSV1:...`) addressed to a specific pharmacy vault.
 * Uses compact binary v2 framing (109-byte header + ciphertext) to avoid double base64url overhead.
 */
export async function encodeVaultQr(form, recipientPublicJwk, vaultId, { ttlMs = PIN_QR_DEFAULT_TTL_MS, nowMs = Date.now(), submissionId = null } = {}) {
  if (!TOKEN_32.test(vaultId ?? '')) throw new Error('vault-qr-invalid');
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = Number.isFinite(ttlMs) && ttlMs > 0
    ? new Date(nowMs + ttlMs).toISOString()
    : undefined;
  const compressed = await compressBytes(enc.encode(canonicalJson({ v: 1, createdAt, ...(expiresAt ? { expiresAt } : {}), form })));
  const recipient = publicJwk(recipientPublicJwk);
  const kid = await keyIdFor(recipient);
  const cleanSid = typeof submissionId === 'string' ? submissionId.trim().toLowerCase() : '';
  const hasExplicitSid = TOKEN_32.test(cleanSid);
  const sidBytes = hasExplicitSid ? unhex(cleanSid) : randomBytes(16);
  const sid = hasExplicitSid ? cleanSid : hex(sidBytes);
  const kidBytes = unhex(kid);
  const ephPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const ephPriv = await crypto.subtle.exportKey('jwk', ephPair.privateKey);
  const ephPub = publicJwk(await crypto.subtle.exportKey('jwk', ephPair.publicKey));
  const ephX = padP256Coordinate(fromBase64Url(ephPub.x));
  const ephY = padP256Coordinate(fromBase64Url(ephPub.y));
  const key = await deriveInboxKey(ephPriv, recipient, {
    submissionId: sid, vaultId, ephemeralPublic: ephPub, staticPublic: recipient,
  });
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(`PSV1|${vaultId}|${sid}|${kid}`) },
    key,
    compressed,
  ));
  const packed = new Uint8Array(109 + ct.length);
  packed[0] = 2;
  packed.set(sidBytes, 1);
  packed.set(kidBytes, 17);
  packed.set(ephX, 33);
  packed.set(ephY, 65);
  packed.set(iv, 97);
  packed.set(ct, 109);
  return `PSV1:${toBase64Url(packed)}`;
}

export async function decodeVaultQr(text, privateJwk, vaultId, { nowMs = Date.now(), allowExpired = false } = {}) {
  if (typeof text !== 'string' || !text.trim().startsWith('PSV1:') || !TOKEN_32.test(vaultId ?? '')) {
    throw new Error('vault-qr-invalid');
  }
  let raw;
  try {
    raw = fromBase64Url(text.trim().slice(5));
  } catch {
    throw new Error('vault-qr-invalid');
  }
  let sid;
  let kid;
  let ephPub;
  let ivBytes;
  let ctBytes;
  if (raw[0] === 2) {
    if (raw.length < 109 + 16) throw new Error('vault-qr-invalid');
    sid = hex(raw.subarray(1, 17));
    kid = hex(raw.subarray(17, 33));
    ephPub = {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(raw.subarray(33, 65)),
      y: toBase64Url(raw.subarray(65, 97)),
    };
    ivBytes = raw.subarray(97, 109);
    ctBytes = raw.subarray(109);
  } else if (raw[0] === 0x7b) {
    let envObj;
    try {
      envObj = JSON.parse(dec.decode(raw));
    } catch {
      throw new Error('vault-qr-invalid');
    }
    if (!envObj || envObj.v !== 1 || typeof envObj.sid !== 'string'
        || !Array.isArray(envObj.e) || envObj.e.length !== 2
        || typeof envObj.iv !== 'string' || typeof envObj.ct !== 'string') {
      throw new Error('vault-qr-invalid');
    }
    sid = envObj.sid;
    kid = envObj.kid;
    ephPub = { kty: 'EC', crv: 'P-256', x: envObj.e[0], y: envObj.e[1] };
    try {
      ivBytes = fromBase64Url(envObj.iv);
      ctBytes = fromBase64Url(envObj.ct);
    } catch {
      throw new Error('vault-qr-invalid');
    }
  } else {
    throw new Error('vault-qr-invalid');
  }
  const recipient = publicJwk(privateJwk);
  const expectedKid = await keyIdFor(recipient);
  if (kid !== expectedKid) throw new Error('vault-qr-wrong-pharmacy');
  const key = await deriveInboxKey(privateJwk, ephPub, {
    submissionId: sid, vaultId, ephemeralPublic: ephPub, staticPublic: recipient,
  });
  let decompressed;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes, additionalData: enc.encode(`PSV1|${vaultId}|${sid}|${kid}`) },
      key,
      ctBytes,
    );
    decompressed = await decompressBytes(new Uint8Array(plain));
  } catch {
    throw new Error('vault-qr-decrypt-failed');
  }
  const parsed = JSON.parse(dec.decode(decompressed));
  if (!allowExpired && typeof parsed?.expiresAt === 'string') {
    const exp = Date.parse(parsed.expiresAt);
    if (Number.isFinite(exp) && exp < nowMs) throw new Error('vault-qr-expired');
  }
  return { submissionId: sid, ...parsed };
}

export function extractQrPayload(text) {
  const value = String(text ?? '').trim();
  if (!value) return '';
  if (/^PS(?:Q1|V1):[A-Za-z0-9_-]+$/.test(value)) return value;
  if (TOKEN_64.test(value)) return value;
  const fromParams = (rawQuery) => {
    const clean = String(rawQuery ?? '').replace(/^[?#]/, '');
    if (!clean) return '';
    const params = new URLSearchParams(clean);
    const q = (params.get('q') ?? '').trim();
    if (/^PSQ1:[A-Za-z0-9_-]+$/.test(q)) return q;
    const v = (params.get('v') ?? '').trim();
    if (/^PSV1:[A-Za-z0-9_-]+$/.test(v)) return v;
    const r = (params.get('r') ?? '').trim();
    if (TOKEN_64.test(r)) return r;
    return '';
  };
  if (value.startsWith('#') || value.startsWith('q=') || value.startsWith('v=') || value.startsWith('r=')) {
    const found = fromParams(value);
    if (found) return found;
  }
  try {
    const parsed = new URL(value);
    const found = fromParams(parsed.hash) || fromParams(parsed.search);
    if (found) return found;
  } catch { /* ignore non-URL */ }
  // Recover payloads from USB HID barcode wedges with mismatched keyboard layouts (e.g. Windows fr-CA `É`/`é`) or Caps Lock.
  const directToken = value.match(/(?:^|[^A-Za-z0-9_-])(PS(?:Q1|V1))(?::|%3[Aa])([A-Za-z0-9_-]{16,})(?=$|[\s&#])/);
  if (directToken) return `${directToken[1]}:${directToken[2]}`;
  const capsToken = value.match(/(?:^|[^A-Za-z0-9_-])(ps(?:q1|v1))(?::|%3[Aa])([A-Za-z0-9_-]{16,})(?=$|[\s&#])/);
  if (capsToken) return `${capsToken[1].toUpperCase()}:${swapAsciiCase(capsToken[2])}`;
  const relayMatch = value.match(/(?:^|[^A-Za-z0-9_-])(?:r|case|R|CASE)=([a-fA-F0-9]{64})(?=$|[\s&#])/);
  if (relayMatch) return relayMatch[1].toLowerCase();
  if (/^[A-F0-9]{64}$/.test(value)) return value.toLowerCase();
  return '';
}

export function parseQrPayloadKind(text) {
  const value = extractQrPayload(text);
  if (!value) return 'unknown';
  if (value.startsWith('PSQ1:')) return 'pin-qr';
  if (value.startsWith('PSV1:')) return 'vault-qr';
  if (TOKEN_64.test(value)) return 'relay-ref';
  return 'unknown';
}

const REMOTE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Normalize and validate an email address used for opt-in zero-knowledge remote access.
 */
export function normalizeRemoteEmail(email) {
  const clean = String(email ?? '').trim().toLowerCase();
  if (!clean || clean.length > 254 || !REMOTE_EMAIL_RE.test(clean)) {
    throw new Error('remote-email-invalid');
  }
  return clean;
}

/**
 * Generate a 16-byte random salt (base64url) for client-side remote auth key derivation.
 */
export function generateRemoteAuthSalt() {
  return toBase64Url(randomBytes(16));
}

/**
 * Derive a domain-separated remote login verifier independent of the vault's VMK so the server
 * can authenticate remote sessions without ever learning the passphrase or encryption key.
 */
export async function deriveRemoteAuthKey({
  email,
  passphrase,
  authSalt,
  iterations = DEFAULT_KDF_ITERATIONS,
}) {
  const normalizedEmail = normalizeRemoteEmail(email);
  if (typeof passphrase !== 'string' || !passphrase) throw new Error('vault-passphrase-invalid');
  if (!Number.isInteger(iterations) || iterations < MIN_KDF_ITERATIONS || iterations > 5_000_000) {
    throw new Error('vault-kdf-invalid');
  }
  const saltBytes = fromBase64Url(authSalt);
  if (saltBytes.length < 16) throw new Error('remote-salt-invalid');
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(`remote-auth-v1|${normalizedEmail}|${passphrase}`),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: saltBytes, iterations, hash: 'SHA-256' },
    baseKey,
    256,
  );
  return toBase64Url(new Uint8Array(bits));
}

/**
 * Seal the remote sync token under the Vault Master Key so lab workstations share mirror access.
 */
export async function sealRemoteSyncToken(vmk, vaultId, token) {
  if (!TOKEN_32.test(vaultId ?? '') || typeof token !== 'string' || !token.trim()) {
    throw new Error('remote-sync-token-invalid');
  }
  return encryptAesGcm(vmk, `remote-sync-token|${vaultId}`, enc.encode(JSON.stringify({ token: token.trim() })));
}

/**
 * Unseal the remote sync token from `meta.remoteSync.sealedToken` using the unlocked VMK.
 */
export async function unsealRemoteSyncToken(vmk, vaultId, sealed) {
  if (!TOKEN_32.test(vaultId ?? '') || !sealed || typeof sealed.iv !== 'string' || typeof sealed.ct !== 'string') {
    throw new Error('remote-sync-token-invalid');
  }
  const plain = await decryptAesGcm(vmk, `remote-sync-token|${vaultId}`, sealed.iv, sealed.ct);
  const parsed = JSON.parse(dec.decode(plain));
  if (!parsed || typeof parsed.token !== 'string' || !parsed.token.trim()) {
    throw new Error('remote-sync-token-invalid');
  }
  return parsed.token.trim();
}

/**
 * Rotate the offline `PS-...` recovery key while keeping the VMK and encrypted records intact.
 */
export async function rotateVaultRecoveryKey(meta, currentSecret = '', iterations = DEFAULT_KDF_ITERATIONS) {
  if (!meta || meta.format !== 'pharmasoins-vault-meta' || meta.version !== VAULT_FORMAT_VERSION || !TOKEN_32.test(meta.vaultId ?? '')) {
    throw new Error('vault-meta-invalid');
  }
  const opened = await unwrapRawVmkWithMeta(meta, currentSecret);
  if (!opened?.rawVmk) throw new Error('vault-unlock-failed');
  const rawVmk = opened.rawVmk;
  try {
    const recoveryKey = generateRecoveryKey();
    const recoveryWrap = await wrapBytesWithSecret(rawVmk, recoveryKey, `vmk|recovery|${meta.vaultId}`, iterations);
    return {
      meta: { ...meta, recoveryWrap },
      recoveryKey,
    };
  } finally {
    rawVmk.fill(0);
  }
}

/**
 * Compute the deterministic zero-knowledge public-inbox mailbox identifier for a pharmacy's
 * vaultId and ECDH P-256 compact public key.
 */
export async function computePublicInboxMailboxId(vaultId, compactPk) {
  if (!TOKEN_32.test(vaultId ?? '')) throw new Error('vault-id-invalid');
  const pub = decodePublicKeyCompact(compactPk);
  const canonicalPk = `${pub.x}.${pub.y}`;
  return `pub-${(await sha256Hex(`pubinbox|${vaultId}|${canonicalPk}`)).slice(0, 32)}`;
}

/**
 * Compute an ECDH P-256 proof-of-possession authenticating a pharmacy's private key
 * against an ephemeral server challenge without exposing the private key.
 */
export async function computePublicInboxProof(privateJwk, vaultId, compactPk, challengeId, serverEpkCompact) {
  if (!TOKEN_32.test(vaultId ?? '')) throw new Error('vault-id-invalid');
  if (typeof challengeId !== 'string' || !/^[a-f0-9]{16,64}$/.test(challengeId)) {
    throw new Error('pubinbox-challenge-invalid');
  }
  const serverPubJwk = decodePublicKeyCompact(serverEpkCompact);
  const privKey = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pubKey = await crypto.subtle.importKey('jwk', serverPubJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pubKey }, privKey, 256);
  const mailboxId = await computePublicInboxMailboxId(vaultId, compactPk);
  return sha256Hex(`pop|${mailboxId}|${challengeId}|${hex(new Uint8Array(shared))}`);
}

/**
 * Patient-owned status capability for a local zero-knowledge submission. The patient generates the
 * key, keeps it, and includes it only inside the encrypted submission. The relay stores the one-way
 * auth hash, never the key, so it can route an opaque status blob without reading it.
 */
export function createPublicStatusKey() {
  return hex(randomBytes(32));
}

export async function publicStatusAuth(statusKey) {
  if (!TOKEN_64.test(statusKey ?? '')) throw new Error('pubstatus-key-invalid');
  return sha256Hex(`pubstatus-auth|${statusKey}`);
}

async function derivePublicStatusKey(statusKey, submissionId) {
  if (!TOKEN_64.test(statusKey ?? '')) throw new Error('pubstatus-key-invalid');
  if (typeof submissionId !== 'string' || !/^[a-f0-9]{16,64}$/.test(submissionId)) {
    throw new Error('pubstatus-submission-invalid');
  }
  const base = await crypto.subtle.importKey('raw', unhex(statusKey), { name: 'HKDF' }, false, ['deriveKey']);
  const salt = await crypto.subtle.digest('SHA-256', enc.encode(`pubstatus|${submissionId}`));
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('pharmasoins-public-status-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Encrypt the patient-safe status projection for one local submission. */
export async function sealPublicStatus(statusKey, submissionId, status) {
  if (!status || typeof status !== 'object') throw new Error('pubstatus-invalid');
  const key = await derivePublicStatusKey(statusKey, submissionId);
  const payload = {
    ...status,
    submissionId,
    updatedAt: typeof status.updatedAt === 'string' ? status.updatedAt : new Date().toISOString(),
  };
  const sealed = await encryptAesGcm(key, `pubstatus|${submissionId}|v1`, enc.encode(canonicalJson(payload)));
  return { v: 1, alg: 'HKDF-SHA256+AES-256-GCM', ...sealed };
}

/** Decrypt a status blob. Unknown keys, tampering and mismatched submissions fail closed. */
export async function openPublicStatus(statusKey, submissionId, sealed) {
  if (!sealed || sealed.v !== 1 || sealed.alg !== 'HKDF-SHA256+AES-256-GCM'
      || typeof sealed.iv !== 'string' || typeof sealed.ct !== 'string') {
    throw new Error('pubstatus-envelope-invalid');
  }
  const key = await derivePublicStatusKey(statusKey, submissionId);
  try {
    const plain = await decryptAesGcm(key, `pubstatus|${submissionId}|v1`, sealed.iv, sealed.ct);
    const parsed = JSON.parse(dec.decode(plain));
    if (!parsed || parsed.submissionId !== submissionId) throw new Error('pubstatus-tampered');
    return parsed;
  } catch {
    throw new Error('pubstatus-open-failed');
  }
}
