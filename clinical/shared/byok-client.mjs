// Direct zero-intermediary browser BYOK client for Pharmasoins:
// - Mode 2 AI: Browser -> https://direct.api.cql.ca/v1/chat/completions (pharmacy's own CQL key)
// - Mode 2 SMS: Browser -> Pingram CA / ClickSend / VoIP.ms / Telnyx / custom webhook
// Pure ESM with zero Node built-ins and zero relative imports so the exact same module runs
// in Node tests and as /relay/v1/byok-client.js in the static browser build.
// Hard invariant: NEVER sends AI or SMS API keys to api.pharmasoins.ca.

export const CQL_BYOK_DEFAULT_ENDPOINT = 'https://direct.api.cql.ca/v1';
export const CQL_BYOK_REQUIRED_HOST = 'direct.api.cql.ca';
export const LOCAL_BYOK_DEFAULT_ENDPOINT = 'http://localhost:11434/v1';
export const BYOK_BUNDLE_SCHEMA = 'pharmasoins.byok-config.v1';
export const CQL_BYOK_PINNED_MODELS = Object.freeze([
  'Digby-Dart-1',
  'DeepSeek-V4.1-Flash-1214',
]);
export const CQL_BYOK_EXPECTED_REGION = 'CA-BC';
export const CQL_BYOK_EXPECTED_CAPACITY_CLASS = 'cql-hardware';
export const TELNYX_API_MESSAGES_URL = 'https://api.telnyx.com/v2/messages';
export const PINGRAM_CA_SMS_URL = 'https://api.ca.pingram.io/sms';
export const CLICKSEND_SMS_URL = 'https://rest.clicksend.com/v3/sms/send';
export const VOIPMS_REST_URL = 'https://voip.ms/api/v1/rest.php';
export const SMS_BYOK_PROVIDERS = Object.freeze(['none', 'pingram', 'clicksend', 'voipms', 'telnyx', 'webhook']);
export const EMAIL_CLIENT_PREFS = Object.freeze(['mailto', 'outlook', 'gmail', 'copy']);
const EMAIL_BASIC_RE = /^[^\s@?&#]+@[^\s@?&#]+\.[^\s@?&#]{2,}$/;

export const BYOK_STORAGE_KEY = 'pharmasoins:byok-config-v1';
export const BYOK_SECRETS_SESSION_KEY = 'pharmasoins:byok-secrets-v1';
export const BYOK_SECRETS_LOCAL_ENC_KEY = 'pharmasoins:byok-secrets-enc-v1';

const BLOCKED_HOSTS = Object.freeze([
  'api.pharmasoins.ca',
  'pharmasoins.ca',
  'opencode.ai',
  'api.deepseek.com',
  'deepseek.com',
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const FORBIDDEN_TOOLS = new Set(['web_search', 'web_fetch', 'web_research']);
const SALT_HEX_RE = /^[a-f0-9]{32,64}$/i;
const E164_CA_RE = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

// Defense-in-depth Zero-PHI SMS checks (blocks identifiers and clinical terms before Telnyx).
const SMS_BLOCKED_PII_PATTERNS = Object.freeze([
  { kind: 'ramq', regex: /\b[A-Z]{4}\s?-?\s?\d{4}\s?-?\s?\d{4}\b/i },
  { kind: 'email', regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i },
  { kind: 'postal', regex: /\b[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z]\s?-?\s?\d[ABCEGHJ-NPRSTV-Z]\d\b/i },
  { kind: 'dob', regex: /\b(?:(?:19\d{2}|20[0-2]\d)[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-/](?:0?[1-9]|1[0-2])[-/](?:19\d{2}|20[0-2]\d))\b/ },
  { kind: 'labeled-name', regex: /\b(?:patient|patiente|nom|prénom|prenom|M\.|Mme|Mr\.|Mrs\.)\s*[:=]?\s*[A-ZÀ-Ö][a-zà-öø-ÿ'-]{1,}/i },
]);
const SMS_BLOCKED_CLINICAL_RE = /\b(?:diagnostic|diagnosis|ordonnance|prescription|posologie|dosage|mg|mcg|mL|comprimé|gélule|antibiotique|antibiotic|valacyclovir|amoxicillin|amoxicilline|azithromycine|azithromycin|warfarin|warfarine|insuline|insulin|metformine|metformin|prednisone|ozempic|infection|zona|shingles|urinair|cystite|herpès|chlamydia|gonorrh|vih|hiv|grossesse|pregnant|asthme|diabète|diabetes|hypertension|cancer|dépression|anxiété|douleur|fièvre|fever|symptôme|symptom|résultat de lab|lab result|crcl|dfge|inr)\b/i;

function str(v) {
  return typeof v === 'string' ? v.trim() : '';
}

function cleanSecret(v) {
  return str(v).replace(/[\r\n\u200B-\u200D\uFEFF]/g, '');
}

function safeGet(store, key) {
  try {
    return store && typeof store.getItem === 'function' ? store.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSet(store, key, value) {
  try {
    if (store && typeof store.setItem === 'function') {
      store.setItem(key, value);
      return true;
    }
  } catch {
    // Storage unavailable (private mode / quota).
  }
  return false;
}

function safeRemove(store, key) {
  try {
    if (store && typeof store.removeItem === 'function') {
      store.removeItem(key);
      return true;
    }
  } catch {
    // Ignore.
  }
  return false;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Generate a random 128-bit hex clinic cache isolation salt (never derived from pharmacy info or PHI).
 */
export function generateClinicCacheSalt() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function normalizeByokEndpoint(rawUrl) {
  return str(rawUrl)
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
}

export function isCqlOfficialEndpoint(rawUrl) {
  try {
    const u = new URL(normalizeByokEndpoint(rawUrl));
    return u.protocol === 'https:' && u.hostname.toLowerCase() === CQL_BYOK_REQUIRED_HOST;
  } catch {
    return false;
  }
}

export function classifyByokEndpoint(rawUrl, { allowCustom = false, allowLocal = true } = {}) {
  const normalized = normalizeByokEndpoint(rawUrl);
  if (!normalized) return 'blocked';
  let u;
  try {
    u = new URL(normalized);
  } catch {
    return 'blocked';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'blocked';
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.some((b) => host === b || host.endsWith(`.${b}`))) return 'blocked';
  if (host === CQL_BYOK_REQUIRED_HOST && u.protocol === 'https:') return 'cql-direct';
  if (LOOPBACK_HOSTS.has(host)) return allowLocal || allowCustom ? 'local' : 'custom-locked';
  if (!allowCustom) return 'custom-locked';
  if (host.endsWith('.local')) return 'lan';
  if (/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host)) return 'lan';
  return u.protocol === 'https:' ? 'public' : 'blocked';
}

export function normalizeCanadianE164(raw) {
  const cleaned = str(raw).replace(/[\s().-]/g, '');
  if (!cleaned) return '';
  if (E164_CA_RE.test(cleaned)) return cleaned;
  const digits = cleaned.replace(/^\+/, '');
  if (/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+1${digits}`;
  if (/^1[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return `+${digits}`;
  return '';
}

export function normalizeByokConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const cqlCustomEndpointEnabled = src.cqlCustomEndpointEnabled === true;
  const rawEndpoint = normalizeByokEndpoint(src.cqlEndpoint);
  const cqlEndpoint = cqlCustomEndpointEnabled && rawEndpoint
    ? rawEndpoint
    : CQL_BYOK_DEFAULT_ENDPOINT;
  const rawSalt = str(src.cqlClinicCacheSalt).toLowerCase();
  const cqlClinicCacheSalt = SALT_HEX_RE.test(rawSalt) ? rawSalt : '';

  const telnyxRelayUrlRaw = str(src.telnyxRelayUrl).replace(/\/+$/, '');
  const telnyxFromRaw = str(src.telnyxFromNumber);
  const localEndpointRaw = normalizeByokEndpoint(src.localEndpoint);

  const rawSmsProvider = str(src.smsProvider).toLowerCase();
  const smsProvider = SMS_BYOK_PROVIDERS.includes(rawSmsProvider)
    ? rawSmsProvider
    : (src.telnyxEnabled === true ? 'telnyx' : 'none');

  const rawSmsApiKey = cleanSecret(src.smsApiKey);
  const rawTelnyxApiKey = cleanSecret(src.telnyxApiKey);
  const smsApiKey = rawSmsApiKey || (smsProvider === 'telnyx' ? rawTelnyxApiKey : '');
  const telnyxApiKey = rawTelnyxApiKey || (smsProvider === 'telnyx' ? rawSmsApiKey : '');

  const rawSmsFrom = str(src.smsFromNumber);
  const normalizedSmsFrom = normalizeCanadianE164(rawSmsFrom) || rawSmsFrom;
  const normalizedTelnyxFrom = normalizeCanadianE164(telnyxFromRaw) || telnyxFromRaw;
  const smsFromNumber = normalizedSmsFrom || (smsProvider === 'telnyx' ? normalizedTelnyxFrom : '');
  const telnyxFromNumber = normalizedTelnyxFrom || (smsProvider === 'telnyx' ? normalizedSmsFrom : '');

  const smsWebhookUrlRaw = str(src.smsWebhookUrl).replace(/\/+$/, '');
  const smsWebhookUrl = smsWebhookUrlRaw || (smsProvider === 'telnyx' ? telnyxRelayUrlRaw : '');
  const telnyxRelayUrl = telnyxRelayUrlRaw || (smsProvider === 'telnyx' ? smsWebhookUrlRaw : '');

  const rawEmailPref = str(src.emailClientPref).toLowerCase();
  const emailClientPref = EMAIL_CLIENT_PREFS.includes(rawEmailPref) ? rawEmailPref : 'mailto';
  const rawSenderEmail = str(src.pharmacySenderEmail).replace(/[\r\n]/g, '').slice(0, 254);
  const pharmacySenderEmail = EMAIL_BASIC_RE.test(rawSenderEmail) ? rawSenderEmail : '';
  const emailSignature = str(src.emailSignature).replace(/[\r\n\t]+/g, ' ').slice(0, 140);

  return {
    cqlEnabled: src.cqlEnabled === true,
    cqlDpaSigned: src.cqlDpaSigned === true,
    cqlApiKey: cleanSecret(src.cqlApiKey),
    cqlCustomEndpointEnabled,
    cqlEndpoint,
    cqlClinicCacheSalt,
    localEnabled: src.localEnabled === true,
    localEndpoint: localEndpointRaw || LOCAL_BYOK_DEFAULT_ENDPOINT,
    localModel: str(src.localModel),
    localApiKey: cleanSecret(src.localApiKey),
    smsProvider,
    smsDpaSigned: src.smsDpaSigned === true,
    smsApiKey,
    smsUsername: str(src.smsUsername),
    smsFromNumber,
    smsWebhookUrl,
    smsWebhookToken: cleanSecret(src.smsWebhookToken),
    telnyxEnabled: smsProvider === 'telnyx',
    telnyxApiKey,
    telnyxFromNumber,
    telnyxMessagingProfileId: str(src.telnyxMessagingProfileId),
    telnyxRelayUrl,
    emailClientPref,
    pharmacySenderEmail,
    emailSignature,
    persistSecretsLocally: src.persistSecretsLocally === true,
    productionModeEnabled: src.productionModeEnabled === true,
    productionModeActivatedAt: str(src.productionModeActivatedAt).slice(0, 40),
    productionLawAck: src.productionLawAck === true,
  };
}

/**
 * Encrypt BYOK API secrets at rest using Web Crypto AES-256-GCM + PBKDF2-SHA-256 (600,000 iterations).
 */
export async function encryptByokSecrets(secrets, passphrase) {
  const pass = str(passphrase);
  if (!pass) throw new Error('BYOK_PASSPHRASE_REQUIRED');
  const encoder = new TextEncoder();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(pass),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plaintext = encoder.encode(JSON.stringify({
    cqlApiKey: str(secrets?.cqlApiKey),
    telnyxApiKey: str(secrets?.telnyxApiKey),
    localApiKey: str(secrets?.localApiKey),
    smsApiKey: str(secrets?.smsApiKey),
    smsWebhookToken: str(secrets?.smsWebhookToken),
  }));
  const cipher = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
  return {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA-256',
    iterations: 600_000,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(cipher),
  };
}

/**
 * Decrypt BYOK API secrets previously encrypted with encryptByokSecrets.
 */
export async function decryptByokSecrets(bundle, passphrase) {
  if (!bundle || typeof bundle !== 'object' || !bundle.salt || !bundle.iv || !bundle.ct) {
    throw new Error('BYOK_BUNDLE_INVALID');
  }
  const pass = str(passphrase);
  if (!pass) throw new Error('BYOK_PASSPHRASE_REQUIRED');
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const baseKey = await globalThis.crypto.subtle.importKey(
    'raw',
    encoder.encode(pass),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  const key = await globalThis.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: base64ToBytes(bundle.salt),
      iterations: Number(bundle.iterations) || 600_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  const plain = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(bundle.iv) },
    key,
    base64ToBytes(bundle.ct),
  );
  const parsed = JSON.parse(decoder.decode(plain));
  return {
    cqlApiKey: str(parsed?.cqlApiKey),
    telnyxApiKey: str(parsed?.telnyxApiKey),
    localApiKey: str(parsed?.localApiKey),
    smsApiKey: str(parsed?.smsApiKey),
    smsWebhookToken: str(parsed?.smsWebhookToken),
  };
}

/**
 * Export full BYOK configuration as a passphrase-encrypted .pharmasoins bundle
 * (PBKDF2-SHA-256 600k + AES-256-GCM with AAD). Never writes plaintext keys outside ciphertext.
 */
export async function exportEncryptedByokBundle(config, passphrase) {
  const pass = str(passphrase);
  if (pass.length < 8) throw new Error('BYOK_PASSPHRASE_TOO_SHORT');
  const normalized = normalizeByokConfig(config);
  const encoder = new TextEncoder();
  const salt = new Uint8Array(16);
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(salt);
  globalThis.crypto.getRandomValues(iv);
  const baseKey = await globalThis.crypto.subtle.importKey('raw', encoder.encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const plaintext = encoder.encode(JSON.stringify({ byok: normalized }));
  const cipher = new Uint8Array(await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(BYOK_BUNDLE_SCHEMA) },
    key,
    plaintext,
  ));
  return {
    schema: BYOK_BUNDLE_SCHEMA,
    exportedAt: new Date().toISOString(),
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA-256',
    iterations: 600_000,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ct: bytesToBase64(cipher),
  };
}

/**
 * Decrypt and validate a passphrase-encrypted .pharmasoins BYOK configuration bundle.
 */
export async function importEncryptedByokBundle(bundleOrJson, passphrase) {
  const pass = str(passphrase);
  if (!pass) throw new Error('BYOK_PASSPHRASE_REQUIRED');
  let bundle = bundleOrJson;
  if (typeof bundle === 'string') {
    try {
      bundle = JSON.parse(bundle);
    } catch {
      throw new Error('BYOK_BUNDLE_INVALID');
    }
  }
  const iterations = Number(bundle?.iterations);
  if (!bundle || typeof bundle !== 'object'
    || bundle.schema !== BYOK_BUNDLE_SCHEMA
    || bundle.alg !== 'AES-256-GCM'
    || bundle.kdf !== 'PBKDF2-SHA-256'
    || !Number.isFinite(iterations) || iterations < 100_000 || iterations > 2_000_000
    || typeof bundle.salt !== 'string' || typeof bundle.iv !== 'string' || typeof bundle.ct !== 'string') {
    throw new Error('BYOK_BUNDLE_INVALID');
  }
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const baseKey = await globalThis.crypto.subtle.importKey('raw', encoder.encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: base64ToBytes(bundle.salt), iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  );
  let plain;
  try {
    plain = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(bundle.iv), additionalData: encoder.encode(BYOK_BUNDLE_SCHEMA) },
      key,
      base64ToBytes(bundle.ct),
    );
  } catch {
    throw new Error('BYOK_DECRYPT_FAILED');
  }
  let parsed;
  try {
    parsed = JSON.parse(decoder.decode(plain));
  } catch {
    throw new Error('BYOK_DECRYPT_FAILED');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.byok || typeof parsed.byok !== 'object') {
    throw new Error('BYOK_BUNDLE_INVALID');
  }
  return normalizeByokConfig(parsed.byok);
}

export function readBrowserByokConfig(localStore, sessionStore) {
  const rawMeta = safeGet(localStore, BYOK_STORAGE_KEY);
  let meta = null;
  if (typeof rawMeta === 'string' && rawMeta) {
    try {
      meta = JSON.parse(rawMeta);
    } catch {
      meta = null;
    }
  }
  const rawSec = safeGet(sessionStore, BYOK_SECRETS_SESSION_KEY);
  let secrets = null;
  if (typeof rawSec === 'string' && rawSec) {
    try {
      secrets = JSON.parse(rawSec);
    } catch {
      secrets = null;
    }
  }
  return normalizeByokConfig({
    ...(meta && typeof meta === 'object' ? meta : {}),
    cqlApiKey: str(secrets?.cqlApiKey),
    telnyxApiKey: str(secrets?.telnyxApiKey),
    localApiKey: str(secrets?.localApiKey),
    smsApiKey: str(secrets?.smsApiKey),
    smsWebhookToken: str(secrets?.smsWebhookToken),
  });
}

export function saveBrowserByokConfig(cfg, localStore, sessionStore) {
  const normalized = normalizeByokConfig(cfg);
  if (!normalized.cqlClinicCacheSalt) {
    normalized.cqlClinicCacheSalt = generateClinicCacheSalt();
  }
  const nonSecret = {
    cqlEnabled: normalized.cqlEnabled,
    cqlDpaSigned: normalized.cqlDpaSigned,
    cqlCustomEndpointEnabled: normalized.cqlCustomEndpointEnabled,
    cqlEndpoint: normalized.cqlEndpoint,
    cqlClinicCacheSalt: normalized.cqlClinicCacheSalt,
    localEnabled: normalized.localEnabled,
    localEndpoint: normalized.localEndpoint,
    localModel: normalized.localModel,
    smsProvider: normalized.smsProvider,
    smsDpaSigned: normalized.smsDpaSigned,
    smsUsername: normalized.smsUsername,
    smsFromNumber: normalized.smsFromNumber,
    smsWebhookUrl: normalized.smsWebhookUrl,
    telnyxEnabled: normalized.telnyxEnabled,
    telnyxFromNumber: normalized.telnyxFromNumber,
    telnyxMessagingProfileId: normalized.telnyxMessagingProfileId,
    telnyxRelayUrl: normalized.telnyxRelayUrl,
    emailClientPref: normalized.emailClientPref,
    pharmacySenderEmail: normalized.pharmacySenderEmail,
    emailSignature: normalized.emailSignature,
    persistSecretsLocally: normalized.persistSecretsLocally,
    productionModeEnabled: normalized.productionModeEnabled,
    productionModeActivatedAt: normalized.productionModeActivatedAt,
    productionLawAck: normalized.productionLawAck,
  };
  safeSet(localStore, BYOK_STORAGE_KEY, JSON.stringify(nonSecret));
  if (normalized.cqlApiKey || normalized.telnyxApiKey || normalized.localApiKey || normalized.smsApiKey || normalized.smsWebhookToken) {
    safeSet(sessionStore, BYOK_SECRETS_SESSION_KEY, JSON.stringify({
      cqlApiKey: normalized.cqlApiKey,
      telnyxApiKey: normalized.telnyxApiKey,
      localApiKey: normalized.localApiKey,
      smsApiKey: normalized.smsApiKey,
      smsWebhookToken: normalized.smsWebhookToken,
    }));
  } else {
    safeRemove(sessionStore, BYOK_SECRETS_SESSION_KEY);
  }
  return normalized;
}

export function clearBrowserByokKeys(localStore, sessionStore) {
  const existing = readBrowserByokConfig(localStore, sessionStore);
  safeRemove(sessionStore, BYOK_SECRETS_SESSION_KEY);
  safeRemove(localStore, BYOK_SECRETS_LOCAL_ENC_KEY);
  const cleared = {
    cqlEnabled: false,
    cqlDpaSigned: false,
    cqlCustomEndpointEnabled: false,
    cqlEndpoint: CQL_BYOK_DEFAULT_ENDPOINT,
    cqlClinicCacheSalt: existing.cqlClinicCacheSalt || generateClinicCacheSalt(),
    localEnabled: false,
    localEndpoint: LOCAL_BYOK_DEFAULT_ENDPOINT,
    localModel: '',
    smsProvider: 'none',
    smsDpaSigned: false,
    smsUsername: '',
    smsFromNumber: '',
    smsWebhookUrl: '',
    telnyxEnabled: false,
    telnyxFromNumber: '',
    telnyxMessagingProfileId: '',
    telnyxRelayUrl: '',
    emailClientPref: existing.emailClientPref || 'mailto',
    pharmacySenderEmail: existing.pharmacySenderEmail || '',
    emailSignature: existing.emailSignature || '',
    persistSecretsLocally: false,
    productionModeEnabled: false,
    productionModeActivatedAt: '',
    productionLawAck: existing.productionLawAck === true,
  };
  safeSet(localStore, BYOK_STORAGE_KEY, JSON.stringify(cleared));
  return { ok: true, config: normalizeByokConfig(cleared) };
}

export function verifyCqlProvenanceHeaders(headers) {
  const read = (name) => {
    if (!headers || typeof headers.get !== 'function') return '';
    return str(headers.get(name));
  };
  const region = read('x-cql-serving-region');
  const capacityClass = read('x-cql-capacity-class');
  const headersExposed = Boolean(region || capacityClass);
  const verified = region === CQL_BYOK_EXPECTED_REGION && capacityClass === CQL_BYOK_EXPECTED_CAPACITY_CLASS;
  return {
    region,
    capacityClass,
    headersExposed,
    verified,
  };
}

export function stripThinkingAndFences(rawText) {
  let text = String(rawText ?? '');
  text = text.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
  if (/<think\b/i.test(text)) {
    const afterClose = text.replace(/^[\s\S]*<\/think>/i, '');
    if (afterClose !== text) {
      text = afterClose;
    } else {
      const jsonIdx = text.indexOf('{');
      text = jsonIdx >= 0 ? text.slice(jsonIdx) : text.replace(/<think\b[\s\S]*$/i, '');
    }
  }
  text = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  return (fenced ? fenced[1] : text).trim();
}

function buildMessages(systemInstruction, promptText) {
  const out = [];
  const sys = str(systemInstruction);
  if (sys) out.push({ role: 'system', content: sys });
  if (typeof promptText === 'string' && promptText) out.push({ role: 'user', content: promptText });
  return out;
}

function assertNoForbiddenTools(tools) {
  if (!Array.isArray(tools)) return;
  for (const t of tools) {
    const names = [t?.name, t?.function?.name, t?.type, typeof t === 'string' ? t : ''];
    for (const n of names) {
      const clean = str(n).toLowerCase();
      if (clean && FORBIDDEN_TOOLS.has(clean)) {
        const err = new Error(`Forbidden tool rejected: ${clean}`);
        err.code = 'CQL_FORBIDDEN_TOOL';
        throw err;
      }
    }
  }
}

/**
 * Call CQL direct.api.cql.ca/v1/chat/completions (or explicitly enabled custom endpoint) directly
 * from the browser using the pharmacy's own API key. Never routes through api.pharmasoins.ca.
 */
export async function callCqlByok({
  config,
  systemInstruction,
  promptText,
  messages,
  task = '',
  model = 'Digby-Dart-1',
  reasoningEffort = 'low',
  temperature = 0.1,
  maxTokens = 4096,
  jsonMode = true,
  tools = null,
  signal,
  fetchImpl = fetch,
  timeoutMs = null,
  _isFallbackAttempt = false,
} = {}) {
  try {
    assertNoForbiddenTools(tools);
  } catch (err) {
    return {
      ok: false,
      error: err?.code || 'CQL_FORBIDDEN_TOOL',
      message: 'Outils web externes bloqués sur la voie souveraine CQL.',
    };
  }

  const normalized = normalizeByokConfig(config);
  if (!normalized.cqlApiKey) {
    return {
      ok: false,
      error: 'CQL_KEY_REQUIRED',
      message: 'Clé API CQL manquante dans Paramètres → Connexions Pharmacie (BYOK).',
    };
  }

  const tier = classifyByokEndpoint(normalized.cqlEndpoint, { allowCustom: normalized.cqlCustomEndpointEnabled });
  if (tier === 'blocked' || tier === 'custom-locked') {
    return {
      ok: false,
      error: 'CQL_ENDPOINT_REJECTED',
      message: 'Point de terminaison refusé. Utilisez https://direct.api.cql.ca/v1 ou activez explicitement « Point de terminaison personnalisé / Auto-hébergé ».',
    };
  }

  const official = tier === 'cql-direct';
  const targetModel = str(model) || CQL_BYOK_PINNED_MODELS[0];
  if (official && !CQL_BYOK_PINNED_MODELS.includes(targetModel)) {
    return {
      ok: false,
      error: 'CQL_MODEL_NOT_PINNED',
      message: `Modèle non épinglé refusé (${targetModel}). Modèles souverains autorisés : ${CQL_BYOK_PINNED_MODELS.join(', ')}.`,
    };
  }

  const payloadMessages = Array.isArray(messages) && messages.length > 0
    ? messages
    : buildMessages(systemInstruction, promptText);
  if (!payloadMessages.length) {
    return { ok: false, error: 'EMPTY_PROMPT', message: 'Aucun contenu à envoyer au modèle.' };
  }

  const baseSalt = normalized.cqlClinicCacheSalt || generateClinicCacheSalt();
  const safeTask = str(task).toLowerCase().replace(/[^a-z0-9_-]+/g, '').slice(0, 24);
  const cacheSalt = safeTask ? `${baseSalt}-${safeTask}`.slice(0, 64) : baseSalt;
  const safeEffort = ['off', 'low', 'high', 'xhigh'].includes(str(reasoningEffort).toLowerCase())
    ? str(reasoningEffort).toLowerCase()
    : 'low';

  const isDeepModel = targetModel === 'DeepSeek-V4.1-Flash-1214';
  const resolvedTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.max(1000, Number(timeoutMs))
    : (isDeepModel ? 120_000 : 90_000);

  const body = {
    model: targetModel,
    messages: payloadMessages,
    temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.1,
    max_tokens: Math.max(1, Math.min(16_384, Number(maxTokens) || 4096)),
    reasoning_effort: safeEffort,
    prompt_cache_key: cacheSalt,
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  let timedOutByInternalTimer = false;
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const onAbort = () => ctrl?.abort();
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) ctrl?.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = ctrl ? setTimeout(() => { timedOutByInternalTimer = true; ctrl.abort(); }, resolvedTimeoutMs) : null;
  const startedAt = Date.now();

  try {
    const response = await fetchImpl(`${normalized.cqlEndpoint}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalized.cqlApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const status = Number(response?.status) || 0;

    if (status === 504 && official && isDeepModel && !_isFallbackAttempt && !signal?.aborted) {
      return callCqlByok({
        config,
        messages: payloadMessages,
        task,
        model: CQL_BYOK_PINNED_MODELS[0],
        reasoningEffort: 'high',
        temperature,
        maxTokens,
        jsonMode,
        tools,
        signal,
        fetchImpl,
        timeoutMs: 90_000,
        _isFallbackAttempt: true,
      });
    }

    if (status === 503) {
      return {
        ok: false,
        status: 503,
        latencyMs,
        sovereignUnavailable: true,
        error: 'CQL_SOVEREIGN_UNAVAILABLE',
        message: 'Capacité souveraine CQL temporairement indisponible — bascule en mode local.',
      };
    }

    if (!response?.ok) {
      return {
        ok: false,
        status,
        latencyMs,
        error: status === 401 || status === 403 ? 'CQL_AUTH_ERROR' : (status === 429 ? 'CQL_RATE_LIMITED' : `HTTP_${status}`),
        message: status === 401 || status === 403
          ? 'Clé API CQL refusée (HTTP 401/403). Vérifiez votre clé dans app.cql.ca.'
          : status === 429
            ? 'Limite de débit CQL atteinte (HTTP 429). Réessayez dans quelques instants.'
            : `Le serveur CQL a répondu HTTP ${status || 'inconnu'}.`,
      };
    }

    const provenance = verifyCqlProvenanceHeaders(response.headers);
    if (official && !provenance.verified) {
      return {
        ok: false,
        status: 502,
        latencyMs,
        error: 'CQL_PROVENANCE_UNVERIFIED',
        provenance,
        message: provenance.headersExposed
          ? `En-têtes de provenance CQL non conformes (région : ${provenance.region || 'absente'}, classe : ${provenance.capacityClass || 'absente'}). Activez l’épinglage C.-B. sur app.cql.ca/account/keys#bc-pinning (ou écrivez à privacy@cql.ca si le problème persiste).`
          : 'En-têtes de provenance X-CQL-Serving-Region / X-CQL-Capacity-Class absents ou non exposés par CORS. Activez l’épinglage C.-B. sur app.cql.ca/account/keys#bc-pinning (ou vérifiez auprès de privacy@cql.ca).',
      };
    }

    const envelope = await response.json().catch(() => null);
    if (!envelope || typeof envelope !== 'object') {
      return {
        ok: false,
        status: 502,
        latencyMs,
        error: 'CQL_BAD_ENVELOPE',
        message: 'Réponse JSON invalide reçue de CQL.',
      };
    }

    const choice = envelope?.choices?.[0];
    const text = typeof choice?.message?.content === 'string'
      ? choice.message.content
      : (typeof choice?.text === 'string' ? choice.text : '');
    let parsed = null;
    if (jsonMode && text) {
      try {
        parsed = JSON.parse(stripThinkingAndFences(text));
      } catch {
        parsed = null;
      }
    }

    const usage = envelope?.usage && typeof envelope.usage === 'object' ? envelope.usage : null;
    const promptTokens = Number(usage?.prompt_tokens) || 0;
    const cachedTokens = Number(usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_tokens ?? 0) || 0;
    const completionTokens = Number(usage?.completion_tokens) || 0;

    return {
      ok: true,
      status: 200,
      latencyMs,
      provider: 'cql-byok',
      model: str(envelope?.model) || targetModel,
      text,
      data: jsonMode ? parsed : null,
      usage,
      tokenCounts: usage ? {
        promptTokens,
        cachedTokens,
        completionTokens,
        cacheHitRate: promptTokens > 0 ? Number((cachedTokens / promptTokens).toFixed(4)) : 0,
      } : null,
      provenance,
      cacheIsolated: true,
      browserDirect: true,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const aborted = err?.name === 'AbortError' || err?.name === 'TimeoutError';
    if (aborted && timedOutByInternalTimer && official && isDeepModel && !_isFallbackAttempt && !signal?.aborted) {
      return callCqlByok({
        config,
        messages: payloadMessages,
        task,
        model: CQL_BYOK_PINNED_MODELS[0],
        reasoningEffort: 'high',
        temperature,
        maxTokens,
        jsonMode,
        tools,
        signal,
        fetchImpl,
        timeoutMs: 90_000,
        _isFallbackAttempt: true,
      });
    }
    const invalidHeader = /ISO-8859-1|invalid.*header/i.test(String(err?.message ?? ''));
    return {
      ok: false,
      status: 0,
      latencyMs,
      error: aborted ? 'ABORTED' : (invalidHeader ? 'INVALID_KEY_CHARS' : 'NETWORK_ERROR'),
      message: aborted
        ? 'Requête annulée ou délai dépassé.'
        : invalidHeader
          ? 'Clé API CQL invalide (caractère non autorisé détecté). Copiez la clé de nouveau depuis app.cql.ca.'
          : 'Échec réseau vers direct.api.cql.ca (vérifiez la connexion ou les règles CORS du réseau de la pharmacie).',
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

export const CQL_BC_PINNING_URL = 'https://app.cql.ca/account/keys#bc-pinning';

function extractSovereignModelsList(payload) {
  if (!payload || typeof payload !== 'object') return { present: false, models: [] };
  const candidates = [
    payload.sovereign_models,
    payload.data?.sovereign_models,
    payload.key?.sovereign_models,
    payload.account?.sovereign_models,
  ];
  for (const cand of candidates) {
    if (cand === undefined) continue;
    if (Array.isArray(cand)) {
      return {
        present: true,
        models: cand.map((m) => str(typeof m === 'string' ? m : (m?.id || m?.model || m?.name))).filter(Boolean),
      };
    }
    if (cand && typeof cand === 'object') {
      const enabled = Object.entries(cand)
        .filter(([, v]) => Boolean(v))
        .map(([k]) => str(k))
        .filter(Boolean);
      return { present: true, models: enabled };
    }
    return { present: true, models: [] };
  }
  return { present: false, models: [] };
}

/**
 * Zero-token key & BC sovereign_models inspection against GET https://direct.api.cql.ca/v1/auth/key.
 */
export async function checkCqlAuthKey(config, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const cfg = normalizeByokConfig(config);
  const endpoint = cfg.cqlCustomEndpointEnabled ? cfg.cqlEndpoint : CQL_BYOK_DEFAULT_ENDPOINT;
  if (classifyByokEndpoint(endpoint, { allowCustom: cfg.cqlCustomEndpointEnabled }) !== 'cql-direct') {
    return { skipped: true, ok: true, status: 0, latencyMs: 0, present: false, models: [], missingModels: [] };
  }
  if (!cfg.cqlApiKey) {
    return {
      skipped: false,
      ok: false,
      status: 0,
      latencyMs: 0,
      error: 'CQL_KEY_MISSING',
      present: false,
      models: [],
      missingModels: [...CQL_BYOK_PINNED_MODELS],
    };
  }
  const startedAt = Date.now();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const response = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/auth/key`, {
      method: 'GET',
      headers: { authorization: `Bearer ${cfg.cqlApiKey}` },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const status = Number(response?.status) || 0;
    if (status === 401 || status === 403) {
      return {
        skipped: false,
        ok: false,
        status,
        latencyMs,
        error: 'CQL_AUTH_ERROR',
        present: false,
        models: [],
        missingModels: [...CQL_BYOK_PINNED_MODELS],
      };
    }
    if (!response?.ok) {
      // Non-auth unexpected status (e.g. 404/503): let Step B enforce live headers/503 cleanly.
      return { skipped: true, ok: true, status, latencyMs, present: false, models: [], missingModels: [] };
    }
    const body = await response.json().catch(() => null);
    const { present, models } = extractSovereignModelsList(body);
    if (!present) {
      return { skipped: true, ok: true, status, latencyMs, present: false, models: [], missingModels: [] };
    }
    const lowerSet = new Set(models.map((m) => m.toLowerCase()));
    const missingModels = CQL_BYOK_PINNED_MODELS.filter((req) => !lowerSet.has(req.toLowerCase()));
    return {
      skipped: false,
      ok: missingModels.length === 0,
      status,
      latencyMs,
      present: true,
      models,
      missingModels,
      ...(missingModels.length > 0 ? { error: 'CQL_SOVEREIGN_MODELS_UNPINNED' } : {}),
    };
  } catch (err) {
    return {
      skipped: true,
      ok: true,
      status: 0,
      latencyMs: Math.max(1, Date.now() - startedAt),
      error: err?.name === 'AbortError' ? 'ABORTED' : 'NETWORK_ERROR',
      present: false,
      models: [],
      missingModels: [],
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function readOptionalFiniteNumber(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '' && Number.isFinite(Number(val))) return Number(val);
  }
  return null;
}

/**
 * Query CQL account/key status & optional credit balance against GET /v1/auth/key.
 * Gracefully degrades when the gateway omits balance fields (ZDR isolation) or is offline.
 */
export async function fetchCqlAccountStatus(config, { fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const cfg = normalizeByokConfig(config);
  const endpoint = cfg.cqlCustomEndpointEnabled ? cfg.cqlEndpoint : CQL_BYOK_DEFAULT_ENDPOINT;
  if (!cfg.cqlEnabled || !cfg.cqlApiKey) {
    return { ok: false, configured: false, code: 'CQL_KEY_MISSING' };
  }
  if (classifyByokEndpoint(endpoint, { allowCustom: cfg.cqlCustomEndpointEnabled }) !== 'cql-direct') {
    return { ok: false, configured: true, code: 'CQL_CUSTOM_ENDPOINT' };
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/auth/key`, {
      method: 'GET',
      headers: { authorization: `Bearer ${cfg.cqlApiKey}` },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      ...(controller ? { signal: controller.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const status = Number(response?.status) || 0;
    if (!response?.ok) {
      return {
        ok: false,
        configured: true,
        status,
        latencyMs,
        code: status === 401 || status === 403 ? 'CQL_AUTH_ERROR' : `HTTP_${status}`,
      };
    }
    const body = await response.json().catch(() => null);
    const data = (body && typeof body.data === 'object' && body.data) || body || {};
    const balance = readOptionalFiniteNumber(data, [
      'balance_cad', 'balance', 'limit_remaining', 'remaining_credits', 'credits_remaining', 'credits',
    ]);
    const usage = readOptionalFiniteNumber(data, [
      'usage_cad', 'usage', 'usage_monthly', 'total_usage', 'spent_cad',
    ]);
    const limit = readOptionalFiniteNumber(data, ['limit_cad', 'limit', 'credit_limit']);
    const currency = str(data.currency || body?.currency).toUpperCase() || 'CAD';
    const label = str(data.label || data.name || data.key_name);
    const { models } = extractSovereignModelsList(body);
    return {
      ok: true,
      configured: true,
      status: 200,
      latencyMs,
      balance,
      usage,
      limit,
      currency,
      label,
      sovereignModels: models,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      status: 0,
      latencyMs: Math.max(1, Date.now() - startedAt),
      code: err?.name === 'AbortError' ? 'ABORTED' : 'NETWORK_ERROR',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Minimal synthetic connection self-test directly against direct.api.cql.ca/v1.
 * Step A: zero-token GET /v1/auth/key check for sovereign_models BC pinning.
 * Step B: minimal completion probe confirming live CA-BC & cql-hardware headers.
 */
export async function testCqlByokConnection(config, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const keyCheck = await checkCqlAuthKey(config, { fetchImpl, timeoutMs: Math.min(timeoutMs, 10_000) });
  if (!keyCheck.skipped && keyCheck.error === 'CQL_AUTH_ERROR') {
    return {
      ok: false,
      pinned: false,
      tone: 'error',
      status: keyCheck.status || 401,
      latencyMs: keyCheck.latencyMs || 0,
      error: 'CQL_AUTH_ERROR',
      provenance: null,
      sovereignUnavailable: false,
      zeroTokenCheck: true,
      messageFr: `Clé refusée par CQL (HTTP ${keyCheck.status || '401/403'}). Vérifiez que vous avez copié la clé complète depuis app.cql.ca.`,
      messageEn: `Key rejected by CQL (HTTP ${keyCheck.status || '401/403'}). Verify that you copied the full key from app.cql.ca.`,
    };
  }
  if (!keyCheck.skipped && keyCheck.error === 'CQL_SOVEREIGN_MODELS_UNPINNED') {
    return {
      ok: false,
      pinned: false,
      tone: 'warn',
      unpinnedWarning: true,
      zeroTokenCheck: true,
      status: keyCheck.status || 200,
      latencyMs: keyCheck.latencyMs || 0,
      error: 'CQL_PROVENANCE_UNVERIFIED',
      provenance: null,
      sovereignModels: keyCheck.models,
      missingModels: keyCheck.missingModels,
      sovereignUnavailable: false,
      messageFr: `Épinglage matériel C.-B. (sovereign_models) inactif sur cette clé (0 jeton consommé). Activez « Pin all models to CQL-owned BC hardware (fail-closed) » sur ${CQL_BC_PINNING_URL}, désactivez les outils Web sur la clé, puis relancez le test (ou écrivez à privacy@cql.ca si le problème persiste).`,
      messageEn: `BC hardware pinning (sovereign_models) is not active on this key (0 tokens spent). Enable "Pin all models to CQL-owned BC hardware (fail-closed)" at ${CQL_BC_PINNING_URL}, disable per-key web tools, and re-test (or email privacy@cql.ca if still unpinned).`,
    };
  }

  const res = await callCqlByok({
    config,
    messages: [{ role: 'user', content: 'OK' }],
    model: CQL_BYOK_PINNED_MODELS[0],
    reasoningEffort: 'off',
    temperature: 0,
    maxTokens: 1,
    jsonMode: false,
    fetchImpl,
    timeoutMs,
  });

  if (res.ok) {
    const verified = Boolean(res.provenance?.verified);
    return {
      ok: true,
      pinned: verified,
      tone: verified ? 'ok' : 'warn',
      status: res.status,
      latencyMs: res.latencyMs,
      provenance: res.provenance,
      ...(keyCheck.present ? { sovereignModels: keyCheck.models } : {}),
      messageFr: verified
        ? `Connexion directe en Colombie-Britannique (${CQL_BYOK_EXPECTED_REGION}) vérifiée : matériel CQL épinglé, aucune donnée conservée (${res.latencyMs} ms).`
        : `Connecté (serveur personnalisé, ${res.latencyMs} ms) : en-têtes d’épinglage CQL non vérifiés.`,
      messageEn: verified
        ? `Direct connection to British Columbia (${CQL_BYOK_EXPECTED_REGION}) verified: CQL hardware pinned, zero data retained (${res.latencyMs} ms).`
        : `Connected (custom endpoint, ${res.latencyMs} ms): CQL pinning headers not verified.`,
    };
  }

  if (res.error === 'CQL_PROVENANCE_UNVERIFIED') {
    return {
      ok: false,
      pinned: false,
      tone: 'warn',
      unpinnedWarning: true,
      status: res.status || 502,
      latencyMs: res.latencyMs || 0,
      error: res.error,
      provenance: res.provenance || null,
      sovereignUnavailable: false,
      messageFr: `Réponse reçue, mais l’épinglage matériel C.-B. (sovereign_models) n’est pas confirmé. Activez-le en un clic sur ${CQL_BC_PINNING_URL} puis relancez le test (ou écrivez à privacy@cql.ca si le problème persiste).`,
      messageEn: `Response received, but BC hardware pinning (sovereign_models) is not confirmed. Enable it in one click at ${CQL_BC_PINNING_URL} and re-test (or contact privacy@cql.ca if still unpinned).`,
    };
  }

  if (res.error === 'CQL_AUTH_ERROR') {
    return {
      ok: false,
      pinned: false,
      tone: 'error',
      status: res.status || 401,
      latencyMs: res.latencyMs || 0,
      error: res.error,
      provenance: res.provenance || null,
      sovereignUnavailable: false,
      messageFr: `Clé refusée par CQL (HTTP ${res.status || '401/403'}). Vérifiez que vous avez copié la clé complète depuis app.cql.ca.`,
      messageEn: `Key rejected by CQL (HTTP ${res.status || '401/403'}). Verify that you copied the full key from app.cql.ca.`,
    };
  }

  if (res.sovereignUnavailable) {
    return {
      ok: false,
      pinned: false,
      tone: 'error',
      status: 503,
      latencyMs: res.latencyMs || 0,
      error: res.error || 'CQL_SOVEREIGN_UNAVAILABLE',
      provenance: res.provenance || null,
      sovereignUnavailable: true,
      messageFr: 'Serveur canadien CQL temporairement indisponible (HTTP 503). Aucune donnée n’a été redirigée hors du Canada ; mode local conservé.',
      messageEn: 'Canadian CQL server temporarily unavailable (HTTP 503). No data was routed outside Canada; local mode preserved.',
    };
  }

  return {
    ok: false,
    pinned: false,
    tone: 'error',
    status: res.status || 0,
    latencyMs: res.latencyMs || 0,
    error: res.error,
    provenance: res.provenance || null,
    sovereignUnavailable: false,
    messageFr: res.message,
    messageEn: res.message,
  };
}

/**
 * Build a strictly generic Zero-PHI SMS message pointing to a public/ephemeral form URL.
 */
export function buildZeroPhiSmsText({ url, pharmacyName = '', locale = 'fr' } = {}) {
  const cleanUrl = str(url);
  const cleanPharmacy = str(pharmacyName).replace(/[\r\n\t]+/g, ' ').slice(0, 60);
  const isEn = str(locale).toLowerCase().startsWith('en');
  const prefix = cleanPharmacy ? `${cleanPharmacy} — ` : '';
  return isEn
    ? `${prefix}Your pharmacist sent you a secure form to fill out: ${cleanUrl}. Please use this link and do not reply by text.`
    : `${prefix}Votre pharmacien vous a envoyé un formulaire sécurisé à remplir : ${cleanUrl}. Remplissez-le à ce lien et ne répondez pas par texto.`;
}

/**
 * Validate that an outbound SMS contains zero PII or clinical content (Telnyx is US-headquartered).
 */
export function validateZeroPhiSmsText(text, piiScanner = null) {
  const clean = str(text);
  if (!clean) return { ok: false, reasons: ['empty'] };
  if (clean.length > 640) return { ok: false, reasons: ['too-long'] };

  const reasons = [];
  // Strip URL query/hash before scanning URL path tokens for patterns like names/codes.
  const withoutUrls = clean.replace(/https?:\/\/\S+/gi, ' ');
  for (const rule of SMS_BLOCKED_PII_PATTERNS) {
    if (rule.regex.test(withoutUrls)) reasons.push(rule.kind);
  }
  if (SMS_BLOCKED_CLINICAL_RE.test(withoutUrls)) {
    reasons.push('clinical-term');
  }
  if (typeof piiScanner === 'function') {
    const scanned = piiScanner(withoutUrls);
    if (scanned?.blocked && Array.isArray(scanned.categories)) {
      for (const cat of scanned.categories) {
        if (!reasons.includes(cat)) reasons.push(cat);
      }
    }
  }
  return { ok: reasons.length === 0, reasons };
}

/**
 * Validate SMS relay or webhook URL (pharmacy-owned — must NEVER point at api.pharmasoins.ca).
 */
export function validateSmsRelayUrl(rawUrl) {
  const clean = str(rawUrl).replace(/\/+$/, '');
  if (!clean) return { ok: true, url: '' };
  let u;
  try {
    u = new URL(clean);
  } catch {
    return { ok: false, url: '', reason: 'url-invalid' };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (BLOCKED_HOSTS.some((b) => host === b || host.endsWith(`.${b}`))) {
    return { ok: false, url: '', reason: 'pharmasoins-relay-forbidden' };
  }
  if (u.protocol === 'https:' || (u.protocol === 'http:' && LOOPBACK_HOSTS.has(host))) {
    return { ok: true, url: clean };
  }
  return { ok: false, url: '', reason: 'https-required' };
}

export function validateTelnyxRelayUrl(rawUrl) {
  return validateSmsRelayUrl(rawUrl);
}

/**
 * Send a zero-PHI SMS directly from the browser using the selected BYOK provider:
 * - pingram (Canada/Montréal — simplest, 1 API key, no phone number required)
 * - clicksend (pay-as-you-go, shared Canadian sender pool)
 * - voipms (Canadian VoIP carrier, POST form-urlencoded so secrets stay out of URLs)
 * - telnyx (advanced, dedicated +1 Canadian number)
 * - webhook (pharmacy-owned localhost / HTTPS gateway)
 * Hard invariant: scans zero-PHI FIRST and never calls api.pharmasoins.ca or pharmasoins.ca.
 */
export async function sendByokSms({
  config,
  to,
  url,
  pharmacyName = '',
  locale = 'fr',
  textOverride = '',
  piiScanner = null,
  fetchImpl = fetch,
  timeoutMs = 15_000,
} = {}) {
  const normalized = normalizeByokConfig(config);
  const toE164 = normalizeCanadianE164(to);
  if (!toE164) {
    return { ok: false, error: 'PHONE_INVALID', message: 'Numéro de destination canadien invalide (+1XXXXXXXXXX).' };
  }
  const smsText = str(textOverride) || buildZeroPhiSmsText({ url, pharmacyName, locale });
  const guard = validateZeroPhiSmsText(smsText, piiScanner);
  if (!guard.ok) {
    return {
      ok: false,
      error: 'SMS_PHI_BLOCKED',
      reasons: guard.reasons,
      message: `SMS bloqué par la protection sans renseignements personnels ni cliniques (${guard.reasons.join(', ')}). Utilisez uniquement un lien générique sans nom, NAM, médicament ni diagnostic.`,
    };
  }

  const provider = normalized.smsProvider !== 'none'
    ? normalized.smsProvider
    : (normalized.telnyxEnabled ? 'telnyx' : 'none');
  if (provider === 'none') {
    return {
      ok: false,
      error: 'SMS_PROVIDER_DISABLED',
      message: 'Aucun fournisseur SMS actif. Utilisez le bouton Copier pour votre logiciel de pharmacie ou choisissez un fournisseur dans Accueil & Partage.',
    };
  }

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 15_000)) : null;

  try {
    if (provider === 'pingram') {
      if (!normalized.smsApiKey) {
        return { ok: false, error: 'SMS_KEY_REQUIRED', message: 'Clé API Pingram manquante.' };
      }
      const fromE164 = normalizeCanadianE164(normalized.smsFromNumber);
      const res = await fetchImpl(PINGRAM_CA_SMS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${normalized.smsApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          to: toE164,
          message: smsText,
          ...(fromE164 ? { from: fromE164 } : {}),
        }),
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const status = Number(res?.status) || 0;
      if (!res?.ok) {
        return {
          ok: false,
          status,
          error: status === 401 || status === 403 ? 'SMS_AUTH_ERROR' : `HTTP_${status}`,
          message: status === 401 || status === 403
            ? 'Clé API Pingram refusée (HTTP 401/403). Vérifiez votre clé dans le portail Pingram.'
            : `Pingram (Canada) a répondu HTTP ${status || 'inconnu'}.`,
        };
      }
      return { ok: true, status, provider: 'pingram', endpoint: 'pingram-ca' };
    }

    if (provider === 'clicksend') {
      if (!normalized.smsUsername || !normalized.smsApiKey) {
        return { ok: false, error: 'SMS_CREDENTIALS_REQUIRED', message: 'Nom d’utilisateur et clé API ClickSend requis.' };
      }
      const fromE164 = normalizeCanadianE164(normalized.smsFromNumber);
      const authB64 = btoa(`${normalized.smsUsername}:${normalized.smsApiKey}`);
      const res = await fetchImpl(CLICKSEND_SMS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authB64}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [{
            source: 'pharmasoins',
            to: toE164,
            body: smsText,
            ...(fromE164 ? { from: fromE164 } : {}),
          }],
        }),
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const status = Number(res?.status) || 0;
      if (!res?.ok) {
        return {
          ok: false,
          status,
          error: status === 401 || status === 403 ? 'SMS_AUTH_ERROR' : `HTTP_${status}`,
          message: status === 401 || status === 403
            ? 'Identifiants ClickSend refusés (HTTP 401/403).'
            : `ClickSend a répondu HTTP ${status || 'inconnu'}.`,
        };
      }
      const data = await res.json().catch(() => null);
      if (data?.response_code && data.response_code !== 'SUCCESS') {
        return {
          ok: false,
          status,
          error: 'CLICKSEND_API_ERROR',
          message: `ClickSend a retourné : ${str(data.response_msg || data.response_code).slice(0, 140)}.`,
        };
      }
      return { ok: true, status, provider: 'clicksend', endpoint: 'clicksend-direct' };
    }

    if (provider === 'voipms') {
      const fromE164 = normalizeCanadianE164(normalized.smsFromNumber);
      if (!normalized.smsUsername || !normalized.smsApiKey || !fromE164) {
        return {
          ok: false,
          error: 'VOIPMS_CREDENTIALS_REQUIRED',
          message: 'Courriel API, mot de passe API et numéro DID canadien (10 chiffres) VoIP.ms requis.',
        };
      }
      const formBody = new URLSearchParams({
        api_username: normalized.smsUsername,
        api_password: normalized.smsApiKey,
        method: 'sendSMS',
        did: fromE164.slice(2),
        dst: toE164.slice(2),
        message: smsText,
      }).toString();
      const res = await fetchImpl(VOIPMS_REST_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formBody,
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const status = Number(res?.status) || 0;
      if (!res?.ok) {
        return {
          ok: false,
          status,
          error: `HTTP_${status}`,
          message: `VoIP.ms a répondu HTTP ${status || 'inconnu'}.`,
        };
      }
      const data = await res.json().catch(() => null);
      const apiStatus = str(data?.status).toLowerCase();
      if (apiStatus !== 'success') {
        const hint = apiStatus === 'ip_not_enabled'
          ? 'Ajoutez l’adresse IP de votre pharmacie dans le portail VoIP.ms (Paramètres API → IP autorisées) ou utilisez un relais local.'
          : (apiStatus === 'invalid_credentials'
            ? 'Identifiants API VoIP.ms invalides.'
            : `VoIP.ms a retourné : ${apiStatus || 'erreur inconnue'}.`);
        return { ok: false, status, error: apiStatus ? `VOIPMS_${apiStatus.toUpperCase()}` : 'VOIPMS_ERROR', message: hint };
      }
      return { ok: true, status, provider: 'voipms', endpoint: 'voipms-ca' };
    }

    if (provider === 'webhook') {
      const cleanWebhook = str(normalized.smsWebhookUrl);
      if (!cleanWebhook) {
        return { ok: false, error: 'WEBHOOK_URL_REQUIRED', message: 'URL du relais / webhook local requise.' };
      }
      const check = validateSmsRelayUrl(cleanWebhook);
      if (!check.ok) {
        return {
          ok: false,
          error: 'WEBHOOK_URL_INVALID',
          message: 'URL de relais refusée (HTTPS requis hors localhost; api.pharmasoins.ca interdit).',
        };
      }
      const headers = { 'Content-Type': 'application/json' };
      if (normalized.smsWebhookToken) headers.Authorization = `Bearer ${normalized.smsWebhookToken}`;
      const res = await fetchImpl(check.url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ to: toE164, message: smsText, url: str(url) }),
        cache: 'no-store',
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      const status = Number(res?.status) || 0;
      if (!res?.ok) {
        return {
          ok: false,
          status,
          error: `HTTP_${status}`,
          message: `Le relais SMS a répondu HTTP ${status || 'inconnu'}.`,
        };
      }
      return { ok: true, status, provider: 'webhook', endpoint: 'custom-webhook' };
    }

    // provider === 'telnyx'
    const telKey = normalized.telnyxApiKey || normalized.smsApiKey;
    if (!telKey) {
      return { ok: false, error: 'TELNYX_KEY_REQUIRED', message: 'Clé API Telnyx v2 manquante.' };
    }
    const fromE164 = normalizeCanadianE164(normalized.telnyxFromNumber || normalized.smsFromNumber);
    if (!fromE164) {
      return { ok: false, error: 'FROM_INVALID', message: 'Numéro d’expédition canadien invalide (+1XXXXXXXXXX).' };
    }
    const relayCheck = validateSmsRelayUrl(normalized.telnyxRelayUrl || normalized.smsWebhookUrl);
    if (!relayCheck.ok) {
      return {
        ok: false,
        error: 'TELNYX_RELAY_INVALID',
        message: 'URL de relais refusée (HTTPS requis; api.pharmasoins.ca interdit).',
      };
    }
    const endpoint = relayCheck.url || TELNYX_API_MESSAGES_URL;
    const payload = {
      from: fromE164,
      to: toE164,
      text: smsText,
      ...(normalized.telnyxMessagingProfileId ? { messaging_profile_id: normalized.telnyxMessagingProfileId } : {}),
    };
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${telKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const status = Number(response?.status) || 0;
    if (!response?.ok) {
      return {
        ok: false,
        status,
        error: status === 401 || status === 403 ? 'TELNYX_AUTH_ERROR' : `HTTP_${status}`,
        message: status === 401 || status === 403
          ? 'Clé API SMS refusée (HTTP 401/403). Vérifiez vos identifiants chez votre fournisseur.'
          : `Le fournisseur SMS a répondu HTTP ${status || 'inconnu'}.`,
      };
    }
    return { ok: true, status, provider: 'telnyx', endpoint: relayCheck.url ? 'custom-relay' : 'telnyx-direct' };
  } catch (err) {
    const invalidHeader = /ISO-8859-1|invalid.*header/i.test(String(err?.message ?? ''));
    return {
      ok: false,
      status: 0,
      error: err?.name === 'AbortError' ? 'TIMEOUT' : (invalidHeader ? 'INVALID_KEY_CHARS' : 'CORS_OR_NETWORK_ERROR'),
      message: err?.name === 'AbortError'
        ? 'Délai dépassé lors de l’envoi SMS.'
        : invalidHeader
          ? 'Clé API SMS invalide (caractère non autorisé détecté). Copiez la clé de nouveau.'
          : 'Envoi direct bloqué par le réseau ou CORS. Utilisez le bouton Copier pour votre logiciel de pharmacie ou un relais auto-hébergé.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Send a zero-PHI SMS directly from the browser via Telnyx v2 API (or an optional pharmacy-owned relay).
 * Hard invariant: never calls api.pharmasoins.ca or pharmasoins.ca.
 */
export async function sendTelnyxByokSms(opts = {}) {
  const baseCfg = opts?.config && typeof opts.config === 'object' ? opts.config : {};
  return sendByokSms({
    ...opts,
    config: {
      ...baseCfg,
      smsProvider: 'telnyx',
      telnyxEnabled: true,
    },
  });
}

/**
 * Build an ultra-compact GSM-7-friendly copy snippet for Quebec pharmacy PMS SMS boxes
 * (Ubik, PrioRx, Assyst Rx, RxPro / Jean Coutu). Strictly zero PHI.
 */
export function buildCompactPmsShare({
  url,
  shortFallbackUrl = 'https://pharmasoins.ca/formulaire',
  pharmacyName = '',
  locale = 'fr',
} = {}) {
  const cleanUrl = str(url);
  const cleanFallback = str(shortFallbackUrl) || 'https://pharmasoins.ca/formulaire';
  const cleanPharmacy = str(pharmacyName)
    .replace(/[\r\n\t]+/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 28);
  const isEn = str(locale).toLowerCase().startsWith('en');
  const formatLine = (prefixLabel, targetUrl) => {
    const prefix = prefixLabel ? `${prefixLabel} - ` : '';
    return isEn
      ? `${prefix}Secure pharmacy form: ${targetUrl}`
      : `${prefix}Formulaire pharmacie securise : ${targetUrl}`;
  };
  let text = formatLine(cleanPharmacy, cleanUrl);
  if (!validateZeroPhiSmsText(text).ok) {
    text = formatLine('', cleanUrl);
  }
  let shortFallbackText = formatLine(cleanPharmacy, cleanFallback);
  if (!validateZeroPhiSmsText(shortFallbackText).ok) {
    shortFallbackText = formatLine('', cleanFallback);
  }
  if (shortFallbackText.length > 160) {
    shortFallbackText = formatLine('', cleanFallback);
  }
  return {
    text,
    url: cleanUrl,
    charCount: text.length,
    singleSmsSegment: text.length <= 160,
    shortFallbackUrl: cleanFallback,
    shortFallbackText,
    shortFallbackCharCount: shortFallbackText.length,
    zeroPhiVerified: validateZeroPhiSmsText(text).ok,
  };
}

/**
 * Fetch available models from a strictly local Ollama / LM Studio OpenAI-compatible server.
 * Never allows non-loopback hosts and skips CQL provenance headers.
 */
export async function fetchLocalByokModels(rawEndpoint = LOCAL_BYOK_DEFAULT_ENDPOINT, {
  apiKey = '',
  fetchImpl = fetch,
  timeoutMs = 8_000,
} = {}) {
  const endpoint = normalizeByokEndpoint(rawEndpoint) || LOCAL_BYOK_DEFAULT_ENDPOINT;
  if (classifyByokEndpoint(endpoint, { allowCustom: false, allowLocal: true }) !== 'local') {
    return {
      ok: false,
      models: [],
      error: 'LOCAL_ENDPOINT_REQUIRED',
      message: 'Le préréglage local accepte uniquement http://localhost:<port>/v1 ou http://127.0.0.1:<port>/v1.',
    };
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 8_000)) : null;
  const startedAt = Date.now();
  const headers = { Accept: 'application/json' };
  const cleanKey = str(apiKey);
  if (cleanKey) headers.Authorization = `Bearer ${cleanKey}`;
  try {
    const res = await fetchImpl(`${endpoint}/models`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    if (!res?.ok) {
      return {
        ok: false,
        status: Number(res?.status) || 0,
        latencyMs,
        models: [],
        error: `HTTP_${Number(res?.status) || 0}`,
        message: `Le serveur local a répondu HTTP ${Number(res?.status) || 'inconnu'} sur /models.`,
      };
    }
    const body = await res.json().catch(() => null);
    const list = Array.isArray(body?.data)
      ? body.data.map((m) => str(m?.id)).filter(Boolean)
      : (Array.isArray(body?.models) ? body.models.map((m) => str(m?.name || m?.model || m?.id)).filter(Boolean) : []);
    return {
      ok: true,
      status: 200,
      latencyMs,
      models: [...new Set(list)],
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    return {
      ok: false,
      status: 0,
      latencyMs,
      models: [],
      error: err?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR',
      message: err?.name === 'AbortError'
        ? 'Délai dépassé vers le serveur local.'
        : 'Impossible de joindre Ollama / LM Studio sur localhost. Vérifiez que le service tourne et que OLLAMA_ORIGINS autorise pharmasoins.ca.',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Call a strictly local Ollama / LM Studio OpenAI-compatible server directly from the browser.
 * Skips X-CQL-* provenance header checks because inference never leaves localhost.
 */
export async function callLocalByok({
  config,
  systemInstruction,
  promptText,
  messages,
  model = '',
  temperature = 0.1,
  maxTokens = 4096,
  jsonMode = true,
  signal,
  fetchImpl = fetch,
  timeoutMs = 120_000,
} = {}) {
  const normalized = normalizeByokConfig(config);
  const endpoint = normalizeByokEndpoint(normalized.localEndpoint) || LOCAL_BYOK_DEFAULT_ENDPOINT;
  if (classifyByokEndpoint(endpoint, { allowCustom: false, allowLocal: true }) !== 'local') {
    return {
      ok: false,
      error: 'LOCAL_ENDPOINT_REQUIRED',
      message: 'Le préréglage local accepte uniquement http://localhost:<port>/v1 ou http://127.0.0.1:<port>/v1.',
    };
  }
  const targetModel = str(model) || str(normalized.localModel);
  if (!targetModel) {
    return {
      ok: false,
      error: 'LOCAL_MODEL_REQUIRED',
      message: 'Indiquez ou détectez un modèle local (ex. llama3.2, qwen2.5).',
    };
  }
  const payloadMessages = Array.isArray(messages) && messages.length > 0
    ? messages
    : buildMessages(systemInstruction, promptText);
  if (!payloadMessages.length) {
    return { ok: false, error: 'EMPTY_PROMPT', message: 'Aucun contenu à envoyer au modèle.' };
  }
  const headers = { 'Content-Type': 'application/json' };
  if (normalized.localApiKey) headers.Authorization = `Bearer ${normalized.localApiKey}`;
  const body = {
    model: targetModel,
    messages: payloadMessages,
    temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.1,
    max_tokens: Math.max(1, Math.min(16_384, Number(maxTokens) || 4096)),
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const onAbort = () => ctrl?.abort();
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) ctrl?.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 120_000)) : null;
  const startedAt = Date.now();
  try {
    const response = await fetchImpl(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const status = Number(response?.status) || 0;
    if (!response?.ok) {
      return {
        ok: false,
        status,
        latencyMs,
        error: `HTTP_${status}`,
        message: `Le serveur local a répondu HTTP ${status || 'inconnu'}.`,
      };
    }
    const envelope = await response.json().catch(() => null);
    if (!envelope || typeof envelope !== 'object') {
      return { ok: false, status: 502, latencyMs, error: 'LOCAL_BAD_ENVELOPE', message: 'Réponse JSON invalide reçue du serveur local.' };
    }
    const choice = envelope?.choices?.[0];
    const text = typeof choice?.message?.content === 'string'
      ? choice.message.content
      : (typeof choice?.text === 'string' ? choice.text : '');
    const reasoning = typeof choice?.message?.reasoning_content === 'string'
      ? choice.message.reasoning_content.trim()
      : '';
    let parsed = null;
    if (jsonMode && text) {
      try { parsed = JSON.parse(stripThinkingAndFences(text)); } catch { parsed = null; }
    }
    return {
      ok: true,
      status: 200,
      latencyMs,
      provider: 'local-byok',
      model: str(envelope?.model) || targetModel,
      text,
      reasoning,
      data: jsonMode ? parsed : null,
      usage: envelope?.usage ?? null,
      localOffline: true,
      browserDirect: true,
    };
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const aborted = err?.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      latencyMs,
      error: aborted ? 'ABORTED' : 'NETWORK_ERROR',
      message: aborted
        ? 'Requête locale annulée ou délai dépassé.'
        : 'Échec réseau vers le serveur local (vérifiez localhost et OLLAMA_ORIGINS).',
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Test connectivity against a local Ollama / LM Studio server (skips X-CQL-* provenance headers).
 */
export async function testLocalByokConnection(config, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const normalized = normalizeByokConfig(config);
  const modelsRes = await fetchLocalByokModels(normalized.localEndpoint, {
    apiKey: normalized.localApiKey,
    fetchImpl,
    timeoutMs: Math.min(8_000, timeoutMs),
  });
  if (!modelsRes.ok) {
    return {
      ok: false,
      models: [],
      model: normalized.localModel,
      latencyMs: modelsRes.latencyMs || 0,
      error: modelsRes.error,
      messageFr: modelsRes.message,
      messageEn: modelsRes.message,
    };
  }
  const chosenModel = normalized.localModel || modelsRes.models[0] || '';
  if (!chosenModel) {
    return {
      ok: true,
      models: modelsRes.models,
      model: '',
      latencyMs: modelsRes.latencyMs,
      messageFr: `Serveur local joignable (${modelsRes.latencyMs} ms), mais aucun modèle détecté. Indiquez un nom de modèle.`,
      messageEn: `Local server reachable (${modelsRes.latencyMs} ms), but no model detected. Enter a model name.`,
    };
  }
  const ping = await callLocalByok({
    config: { ...normalized, localModel: chosenModel },
    messages: [{ role: 'user', content: 'ping' }],
    temperature: 0,
    maxTokens: 4,
    jsonMode: false,
    fetchImpl,
    timeoutMs,
  });
  if (!ping.ok) {
    return {
      ok: false,
      models: modelsRes.models,
      model: chosenModel,
      latencyMs: ping.latencyMs,
      error: ping.error,
      messageFr: ping.message,
      messageEn: ping.message,
    };
  }
  return {
    ok: true,
    models: modelsRes.models,
    model: ping.model || chosenModel,
    latencyMs: ping.latencyMs,
    messageFr: `Connecté en local · ${ping.model || chosenModel} · 100 % hors ligne (${ping.latencyMs} ms)`,
    messageEn: `Connected locally · ${ping.model || chosenModel} · 100% offline (${ping.latencyMs} ms)`,
  };
}

/**
 * Build a strictly generic zero-PHI email draft and safe mailto: / Outlook Web / Gmail launchers.
 * Zero patient email or clinical content ever touches api.pharmasoins.ca or noreply@pharmasoins.ca.
 */
export function buildZeroPhiEmailDraft({
  url,
  pharmacyName = '',
  senderEmail = '',
  signature = '',
  locale = 'fr',
} = {}) {
  const cleanUrl = str(url);
  const cleanPharmacy = str(pharmacyName).replace(/[\r\n\t]+/g, ' ').slice(0, 60);
  const rawSender = str(senderEmail).replace(/[\r\n]/g, '').slice(0, 254);
  const safeSender = EMAIL_BASIC_RE.test(rawSender) ? rawSender : '';
  const rawSig = str(signature).replace(/[\r\n\t]+/g, ' ').slice(0, 140);
  const sigSafe = rawSig && validateZeroPhiSmsText(rawSig).ok ? rawSig : '';
  const isEn = str(locale).toLowerCase().startsWith('en');
  const subject = cleanPharmacy
    ? (isEn ? `${cleanPharmacy} — Secure form` : `${cleanPharmacy} — Formulaire sécurisé`)
    : (isEn ? 'Pharmasoins — Secure form' : 'Pharmasoins — Formulaire sécurisé');
  const bodyLines = isEn
    ? [
        'Hello,',
        '',
        `${cleanPharmacy ? `${cleanPharmacy} sent you` : 'Your pharmacist sent you'} a secure form to fill out:`,
        cleanUrl,
        '',
        'Please fill out the form using the link above and do not reply to this email with personal or medical information.',
        ...(sigSafe ? ['', sigSafe] : []),
        'Emergency: 911 · Nurse advice: Info-Santé 811, option 1.',
      ]
    : [
        'Bonjour,',
        '',
        `${cleanPharmacy ? `${cleanPharmacy} vous a envoyé` : 'Votre pharmacien vous a envoyé'} un formulaire sécurisé à remplir :`,
        cleanUrl,
        '',
        'Remplissez le formulaire au lien ci-dessus et ne répondez pas à ce courriel avec des renseignements personnels ou médicaux.',
        ...(sigSafe ? ['', sigSafe] : []),
        'Urgence : 911 · Avis infirmier : Info-Santé 811, option 1.',
      ];
  const body = bodyLines.join('\n');
  const guard = validateZeroPhiSmsText(`${subject}\n${body}`);
  const safeSubject = guard.ok ? subject : (isEn ? 'Pharmasoins — Secure form' : 'Pharmasoins — Formulaire sécurisé');
  const safeBody = guard.ok ? body : (isEn
    ? `Hello,\n\nYour pharmacist sent you a secure form to fill out:\n${cleanUrl}\n\nPlease use the link above and do not reply by email.\nEmergency: 911 · Info-Santé 811, option 1.`
    : `Bonjour,\n\nVotre pharmacien vous a envoyé un formulaire sécurisé à remplir :\n${cleanUrl}\n\nRemplissez-le au lien ci-dessus et ne répondez pas à ce courriel.\nUrgence : 911 · Info-Santé 811, option 1.`);
  const fullText = `${safeSubject}\n\n${safeBody}`;
  const cleanRecipient = (to = '') => {
    const cleanedTo = str(to).replace(/[\r\n]/g, '');
    return EMAIL_BASIC_RE.test(cleanedTo) ? cleanedTo : '';
  };
  const mailtoHref = (to = '') => {
    const safeTo = cleanRecipient(to);
    return `mailto:${encodeURIComponent(safeTo)}?subject=${encodeURIComponent(safeSubject)}&body=${encodeURIComponent(safeBody)}`;
  };
  const outlookWebHref = (to = '') => {
    const safeTo = cleanRecipient(to);
    const params = new URLSearchParams();
    if (safeTo) params.set('to', safeTo);
    params.set('subject', safeSubject);
    params.set('body', safeBody);
    return `https://outlook.office.com/mail/deeplink/compose?${params.toString()}`;
  };
  const gmailHref = (to = '') => {
    const safeTo = cleanRecipient(to);
    const params = new URLSearchParams({ view: 'cm', fs: '1' });
    if (safeTo) params.set('to', safeTo);
    params.set('su', safeSubject);
    params.set('body', safeBody);
    return `https://mail.google.com/mail/?${params.toString()}`;
  };
  return {
    subject: safeSubject,
    body: safeBody,
    fullText,
    senderEmail: safeSender,
    zeroPhiVerified: guard.ok,
    mailtoHref,
    outlookWebHref,
    gmailHref,
  };
}

/**
 * Build a pre-filled email request for a Quebec pharmacy contacting Canada Quant Labs (CQL)
 * directly to execute a two-party Law 25 / LRSSS art. 77 DPA + EFVP pack and enable CA-BC
 * hardware pinning (sovereign_models). Contains pharmacy administrative fields only — never
 * accepts or embeds patient identifiers.
 */
export function buildCqlDpaRequestDraft({
  legalName = '',
  registeredAddress = '',
  signatoryNameTitle = '',
  rprpNameEmail = '',
  cqlAccountEmail = '',
  pharmacyName = '',
  pharmacistName = '',
  pharmacyAddress = '',
  pharmacyPhone = '',
  pharmacyEmail = '',
  locale = 'fr',
} = {}) {
  const cleanLine = (v, max = 180) => str(v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, max);
  const to = 'privacy@cql.ca';
  const cc = 'paul@cql.ca';
  const isEn = str(locale).toLowerCase().startsWith('en');
  const cleanLegalName = cleanLine(legalName || pharmacyName, 140);
  const cleanAddress = cleanLine(registeredAddress || pharmacyAddress, 220);
  const cleanSignatory = cleanLine(signatoryNameTitle || pharmacistName, 140);
  const cleanRprp = cleanLine(rprpNameEmail || pharmacistName, 160);
  const cleanPhone = cleanLine(pharmacyPhone, 40);
  const rawEmail = cleanLine(cqlAccountEmail || pharmacyEmail, 254);
  const cleanEmail = EMAIL_BASIC_RE.test(rawEmail) ? rawEmail : '';

  const fallbackPharmacy = isEn ? '[Pharmacy legal name]' : '[Nom légal de la pharmacie]';
  const subject = `Law 25 / LRSSS art. 77 DPA — ${cleanLegalName || fallbackPharmacy}`;

  const infoLines = isEn
    ? [
        `- Pharmacy legal entity name (REQ): ${cleanLegalName || '[To complete]'}`,
        `- Registered address: ${cleanAddress || '[To complete]'}`,
        `- Authorized signatory (name and title): ${cleanSignatory || '[To complete]'}`,
        `- Pharmacy RPRP (name and email): ${cleanRprp || '[To complete]'}`,
        ...(cleanPhone ? [`- Phone: ${cleanPhone}`] : []),
        `- CQL account email: ${cleanEmail || '[To complete]'}`,
      ]
    : [
        `- Nom légal exact de la pharmacie (tel qu’au REQ) : ${cleanLegalName || '[À compléter]'}`,
        `- Adresse officielle de la pharmacie : ${cleanAddress || '[À compléter]'}`,
        `- Signataire autorisé(e) (nom et titre) : ${cleanSignatory || '[À compléter]'}`,
        `- RPRP de la pharmacie (nom et courriel) : ${cleanRprp || '[À compléter]'}`,
        ...(cleanPhone ? [`- Téléphone : ${cleanPhone}`] : []),
        `- Courriel du compte CQL de la pharmacie : ${cleanEmail || '[À compléter]'}`,
      ];

  const bodyLines = isEn
    ? [
        'Hello Canada Quant Labs Privacy Team,',
        '',
        'We would like to set up a direct two-party Quebec Law 25 / LRSSS art. 77 DPA for our single pharmacy using browser-direct inference (https://direct.api.cql.ca/v1) with open-source Pharmasoins software running strictly on our own workstations (zero intermediary transit through Pharmasoins servers).',
        '',
        'Section 04 pharmacy details:',
        ...infoLines,
        '',
        'In a single reply if possible, could you please:',
        '1. Send the ready-to-sign pre-filled PDF single-pharmacy Quebec Law 25 (art. 18.3) / LRSSS (art. 77) DPA and EFVP documentation pack (no third-party e-signature portal needed; we will sign Page 5 and return by email for countersignature and private archiving in our EFVP binder);',
        '2. Confirm that fail-closed British Columbia hardware pinning (sovereign_models, X-CQL-Serving-Region: CA-BC, X-CQL-Capacity-Class: cql-hardware, HTTP 503 with zero third-party spillover) is active on our pharmacy CQL account for Digby-Dart-1 and DeepSeek-V4.1-Flash-1214 (we activated it via https://app.cql.ca/account/keys#bc-pinning and disabled per-key server-side web tools);',
        '3. Confirm zero data retention (no prompt, completion, or reasoning logging and no training) and per-account volatile cache isolation.',
        '',
        'Thank you for your help.',
        '',
        'Best regards,',
        cleanSignatory || cleanLegalName || fallbackPharmacy,
        ...(cleanLegalName && cleanSignatory ? [cleanLegalName] : []),
        ...(cleanEmail ? [cleanEmail] : []),
      ]
    : [
        'Bonjour l’équipe de confidentialité de Canada Quant Labs,',
        '',
        'Notre pharmacie au Québec souhaite conclure directement une entente à deux parties (DPA Loi 25 / LRSSS art. 77) pour utiliser l’inférence directe vers CQL (https://direct.api.cql.ca/v1) avec le logiciel libre Pharmasoins exécuté sur nos propres postes (sans aucun intermédiaire ni transit par les serveurs de Pharmasoins).',
        '',
        'Informations pour la section 04 de l’entente :',
        ...infoLines,
        '',
        'Avant toute utilisation avec de vrais dossiers patients, pourriez-vous (en un seul retour si possible) :',
        '1. Nous transmettre le PDF pré-rempli et prêt à signer de l’entente DPA Loi 25 (art. 18.3) / LRSSS (art. 77) ainsi que votre trousse EFVP (sans portail de signature tiers : nous signerons la page 5 et vous la retournerons par courriel pour contresignature et archivage privé dans notre cartable EFVP) ;',
        '2. Confirmer que l’ancrage matériel exclusif en Colombie-Britannique (sovereign_models, X-CQL-Serving-Region: CA-BC, X-CQL-Capacity-Class: cql-hardware, refus sécuritaire HTTP 503 sans débordement externe) est actif sur le compte CQL de notre pharmacie pour Digby-Dart-1 et DeepSeek-V4.1-Flash-1214 (nous l’avons activé via https://app.cql.ca/account/keys#bc-pinning et désactivé les outils Web sur notre clé) ;',
        '3. Confirmer par écrit l’absence totale de conservation des échanges (aucune journalisation des requêtes, réponses ni raisonnement, aucun entraînement) et l’isolation de la mémoire temporaire par compte.',
        '',
        'Merci pour votre collaboration.',
        '',
        'Cordialement,',
        cleanSignatory || cleanLegalName || fallbackPharmacy,
        ...(cleanLegalName && cleanSignatory ? [cleanLegalName] : []),
        ...(cleanEmail ? [cleanEmail] : []),
      ];

  const body = bodyLines.join('\n');
  const fullText = `${isEn ? 'To' : 'À'} : ${to}\nCc : ${cc}\n${isEn ? 'Subject' : 'Objet'} : ${subject}\n\n${body}`;
  const mailtoHref = () => (
    `mailto:${encodeURIComponent(to)}?cc=${encodeURIComponent(cc)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
  );
  const outlookWebHref = () => {
    const params = new URLSearchParams({ to, cc, subject, body });
    return `https://outlook.office.com/mail/deeplink/compose?${params.toString()}`;
  };
  const gmailHref = () => {
    const params = new URLSearchParams({ view: 'cm', fs: '1', to, cc, su: subject, body });
    return `https://mail.google.com/mail/?${params.toString()}`;
  };
  return { to, cc, subject, body, fullText, mailtoHref, outlookWebHref, gmailHref };
}

/**
 * Build a plain-language email a salaried pharmacist can send to their pharmacy owner to ask
 * for approval to open a direct pharmacy CQL Canada account and sign the two-party DPA.
 * Strictly local; contains pharmacy administrative details only (zero patient data).
 */
export function buildCqlOwnerApprovalDraft({
  legalName = '',
  registeredAddress = '',
  signatoryNameTitle = '',
  rprpNameEmail = '',
  cqlAccountEmail = '',
  pharmacyName = '',
  ownerSheetUrl = 'https://pharmasoins.ca/fiche-proprietaire',
  locale = 'fr',
} = {}) {
  const cleanLine = (v, max = 180) => str(v).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').slice(0, max);
  const isEn = str(locale).toLowerCase().startsWith('en');
  const cleanLegalName = cleanLine(legalName || pharmacyName, 140);
  const cleanAddress = cleanLine(registeredAddress, 220);
  const cleanSignatory = cleanLine(signatoryNameTitle, 140);
  const cleanRprp = cleanLine(rprpNameEmail, 160);
  const rawEmail = cleanLine(cqlAccountEmail, 254);
  const cleanEmail = EMAIL_BASIC_RE.test(rawEmail) ? rawEmail : '';
  const cleanSheetUrl = /^https?:\/\//i.test(str(ownerSheetUrl)) ? str(ownerSheetUrl) : 'https://pharmasoins.ca/fiche-proprietaire';

  const subject = isEn
    ? `Quick approval: free Pharmasoins tool + optional Canadian AI account${cleanLegalName ? ` (${cleanLegalName})` : ''}`
    : `Demande d’accord : outil gratuit Pharmasoins et compte IA canadien optionnel${cleanLegalName ? ` (${cleanLegalName})` : ''}`;

  const bodyLines = isEn
    ? [
        'Hello,',
        '',
        'I would like to use Pharmasoins at the pharmacy to structure patient intake (8-language QR questionnaire, 67 Quebec clinical protocols, a 176-reference clinical toolbox, lab requisitions, prescriber notices, team chat, and quick copy into our pharmacy software).',
        '',
        'Key points for your review (1-page summary):',
        cleanSheetUrl,
        '',
        '1. Pharmasoins itself is free open-source software ($0). Patient files stay inside our own pharmacy folder on our workstations, never on Pharmasoins servers.',
        '2. We can start immediately without AI (0 contracts, $0).',
        '3. If you also approve using optional Canadian AI assistance on real files, the pharmacy opens its own direct account with Canada Quant Labs (CQL, servers in British Columbia, zero data retention, pay-as-you-go with no mandatory monthly subscription, estimated at ~$0.002 per consultation; see current rates and welcome credits on https://cql.ca). Pharmasoins has zero commercial affiliation and receives no commission from CQL Canada; CQL is suggested solely as a Canadian zero data retention option with a direct Law 25 / LRSSS art. 77 agreement pathway.',
        '',
        'To request the direct two-party Law 25 / LRSSS art. 77 agreement from CQL (privacy@cql.ca), could you confirm these 4 items for our pharmacy:',
        `- Legal entity name (REQ): ${cleanLegalName || '[To confirm]'}`,
        `- Registered address: ${cleanAddress || '[To confirm]'}`,
        `- Authorized signatory (name and title): ${cleanSignatory || '[To confirm]'}`,
        `- Pharmacy privacy officer / RPRP (name and email): ${cleanRprp || '[To confirm]'}`,
        ...(cleanEmail ? [`- Preferred pharmacy email for the CQL account: ${cleanEmail}`] : []),
        '',
        'Once you confirm, I will send the request to CQL so you can review and sign their direct agreement before any real patient use.',
        '',
        'Thank you!',
      ]
    : [
        'Bonjour,',
        '',
        'J’aimerais utiliser Pharmasoins à la pharmacie pour simplifier l’accueil des patients (questionnaire par code QR en 8 langues, 67 protocoles cliniques québécois, une boîte à outils de 176 références, des requêtes de laboratoire, des avis médicaux, un clavardage d’équipe et la copie rapide dans notre logiciel de pharmacie).',
        '',
        'Voici un résumé simple en 1 page à consulter ou imprimer :',
        cleanSheetUrl,
        '',
        '1. Pharmasoins est un outil gratuit et open source (0 $). Les dossiers patients restent uniquement dans le dossier local de notre pharmacie, jamais sur les serveurs de Pharmasoins.',
        '2. Nous pouvons déjà l’utiliser sans IA externe, sans contrat et sans frais.',
        '3. Si vous acceptez aussi d’activer l’aide à la rédaction par IA canadienne sur de vrais dossiers, la pharmacie ouvre son propre compte directement chez Canada Quant Labs (CQL, serveurs en Colombie-Britannique, aucune donnée conservée, paiement à l’usage sans abonnement mensuel obligatoire, estimé à ~0,002 $ par consultation ; voir les tarifs et crédits de bienvenue en vigueur sur https://cql.ca). Pharmasoins n’a aucune affiliation commerciale ni commission avec CQL Canada ; CQL est suggéré uniquement comme option canadienne avec conservation zéro des données (ZDR) et un parcours d’entente directe Loi 25 / LRSSS art. 77.',
        '',
        'Pour demander l’entente directe à deux parties (Loi 25 / LRSSS art. 77) auprès de CQL (privacy@cql.ca), pourriez-vous confirmer ces 4 informations de la pharmacie :',
        `- Nom légal exact (tel qu’au REQ) : ${cleanLegalName || '[À confirmer]'}`,
        `- Adresse officielle : ${cleanAddress || '[À confirmer]'}`,
        `- Signataire autorisé(e) (nom et titre) : ${cleanSignatory || '[À confirmer]'}`,
        `- Responsable de la confidentialité / RPRP (nom et courriel) : ${cleanRprp || '[À confirmer]'}`,
        ...(cleanEmail ? [`- Courriel de la pharmacie pour le compte CQL : ${cleanEmail}`] : []),
        '',
        'Dès votre accord, j’enverrai la demande à CQL afin que vous puissiez réviser et signer leur entente directe avant toute utilisation sur de vrais dossiers.',
        '',
        'Merci beaucoup !',
      ];

  const body = bodyLines.join('\n');
  const fullText = `${isEn ? 'Subject' : 'Objet'} : ${subject}\n\n${body}`;
  const mailtoHref = (to = '') => {
    const cleanTo = EMAIL_BASIC_RE.test(cleanLine(to, 254)) ? cleanLine(to, 254) : '';
    return `mailto:${encodeURIComponent(cleanTo)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  };
  const outlookWebHref = (to = '') => {
    const cleanTo = EMAIL_BASIC_RE.test(cleanLine(to, 254)) ? cleanLine(to, 254) : '';
    const params = new URLSearchParams({ subject, body });
    if (cleanTo) params.set('to', cleanTo);
    return `https://outlook.office.com/mail/deeplink/compose?${params.toString()}`;
  };
  const gmailHref = (to = '') => {
    const cleanTo = EMAIL_BASIC_RE.test(cleanLine(to, 254)) ? cleanLine(to, 254) : '';
    const params = new URLSearchParams({ view: 'cm', fs: '1', su: subject, body });
    if (cleanTo) params.set('to', cleanTo);
    return `https://mail.google.com/mail/?${params.toString()}`;
  };
  return { subject, body, fullText, mailtoHref, outlookWebHref, gmailHref };
}
