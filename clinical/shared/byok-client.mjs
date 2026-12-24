// Direct zero-intermediary browser BYOK client for Pharmasoins:
// - Mode 2 AI: Browser -> https://direct.api.cql.ca/v1/chat/completions (pharmacy's own CQL key)
// - Mode 2 SMS: Browser -> https://api.telnyx.com/v2/messages (or pharmacy-owned telnyxRelayUrl)
// Pure ESM with zero Node built-ins and zero relative imports so the exact same module runs
// in Node tests and as /relay/v1/byok-client.js in the static browser build.
// Hard invariant: NEVER sends CQL or Telnyx API keys to api.pharmasoins.ca.

export const CQL_BYOK_DEFAULT_ENDPOINT = 'https://direct.api.cql.ca/v1';
export const CQL_BYOK_REQUIRED_HOST = 'direct.api.cql.ca';
export const CQL_BYOK_PINNED_MODELS = Object.freeze([
  'Digby-Dart-1',
  'DeepSeek-V4.1-Flash-1214',
]);
export const CQL_BYOK_EXPECTED_REGION = 'CA-BC';
export const CQL_BYOK_EXPECTED_CAPACITY_CLASS = 'cql-hardware';
export const TELNYX_API_MESSAGES_URL = 'https://api.telnyx.com/v2/messages';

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

export function classifyByokEndpoint(rawUrl, { allowCustom = false } = {}) {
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
  if (!allowCustom) return 'custom-locked';
  if (LOOPBACK_HOSTS.has(host)) return 'local';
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

  return {
    cqlEnabled: src.cqlEnabled === true,
    cqlApiKey: str(src.cqlApiKey),
    cqlCustomEndpointEnabled,
    cqlEndpoint,
    cqlClinicCacheSalt,
    telnyxEnabled: src.telnyxEnabled === true,
    telnyxApiKey: str(src.telnyxApiKey),
    telnyxFromNumber: normalizeCanadianE164(telnyxFromRaw) || telnyxFromRaw,
    telnyxMessagingProfileId: str(src.telnyxMessagingProfileId),
    telnyxRelayUrl: telnyxRelayUrlRaw,
    persistSecretsLocally: src.persistSecretsLocally === true,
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
  };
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
  });
}

export function saveBrowserByokConfig(cfg, localStore, sessionStore) {
  const normalized = normalizeByokConfig(cfg);
  if (!normalized.cqlClinicCacheSalt) {
    normalized.cqlClinicCacheSalt = generateClinicCacheSalt();
  }
  const nonSecret = {
    cqlEnabled: normalized.cqlEnabled,
    cqlCustomEndpointEnabled: normalized.cqlCustomEndpointEnabled,
    cqlEndpoint: normalized.cqlEndpoint,
    cqlClinicCacheSalt: normalized.cqlClinicCacheSalt,
    telnyxEnabled: normalized.telnyxEnabled,
    telnyxFromNumber: normalized.telnyxFromNumber,
    telnyxMessagingProfileId: normalized.telnyxMessagingProfileId,
    telnyxRelayUrl: normalized.telnyxRelayUrl,
    persistSecretsLocally: normalized.persistSecretsLocally,
  };
  safeSet(localStore, BYOK_STORAGE_KEY, JSON.stringify(nonSecret));
  if (normalized.cqlApiKey || normalized.telnyxApiKey) {
    safeSet(sessionStore, BYOK_SECRETS_SESSION_KEY, JSON.stringify({
      cqlApiKey: normalized.cqlApiKey,
      telnyxApiKey: normalized.telnyxApiKey,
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
    cqlCustomEndpointEnabled: false,
    cqlEndpoint: CQL_BYOK_DEFAULT_ENDPOINT,
    cqlClinicCacheSalt: existing.cqlClinicCacheSalt || generateClinicCacheSalt(),
    telnyxEnabled: false,
    telnyxFromNumber: '',
    telnyxMessagingProfileId: '',
    telnyxRelayUrl: '',
    persistSecretsLocally: false,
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
  model = 'Digby-Dart-1',
  reasoningEffort = 'low',
  temperature = 0.1,
  maxTokens = 4096,
  jsonMode = true,
  tools = null,
  signal,
  fetchImpl = fetch,
  timeoutMs = 90_000,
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

  const cacheSalt = normalized.cqlClinicCacheSalt || generateClinicCacheSalt();
  const safeEffort = ['off', 'low', 'high', 'xhigh'].includes(str(reasoningEffort).toLowerCase())
    ? str(reasoningEffort).toLowerCase()
    : 'low';

  const body = {
    model: targetModel,
    messages: payloadMessages,
    temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.1,
    max_tokens: Math.max(4, Math.min(16_384, Number(maxTokens) || 4096)),
    reasoning_effort: safeEffort,
    prompt_cache_key: cacheSalt,
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const onAbort = () => ctrl?.abort();
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) ctrl?.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 90_000)) : null;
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
          ? `En-têtes de provenance CQL non conformes (région : ${provenance.region || 'absente'}, classe : ${provenance.capacityClass || 'absente'}). Demandez l’épinglage sovereign_models C.-B. à privacy@cql.ca.`
          : 'En-têtes de provenance X-CQL-Serving-Region / X-CQL-Capacity-Class absents ou non exposés par CORS. Vérifiez l’épinglage sovereign_models C.-B. auprès de privacy@cql.ca.',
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

    return {
      ok: true,
      status: 200,
      latencyMs,
      provider: 'cql-byok',
      model: str(envelope?.model) || targetModel,
      text,
      data: jsonMode ? parsed : null,
      usage: envelope?.usage ?? null,
      provenance,
      cacheIsolated: true,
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
        ? 'Requête annulée ou délai dépassé.'
        : 'Échec réseau vers direct.api.cql.ca (vérifiez la connexion ou les règles CORS du réseau de la pharmacie).',
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Minimal synthetic connection self-test directly against direct.api.cql.ca/v1.
 */
export async function testCqlByokConnection(config, { fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  const res = await callCqlByok({
    config,
    messages: [{ role: 'user', content: 'ping' }],
    model: CQL_BYOK_PINNED_MODELS[0],
    reasoningEffort: 'off',
    temperature: 0,
    maxTokens: 4,
    jsonMode: false,
    fetchImpl,
    timeoutMs,
  });

  if (res.ok) {
    const verified = Boolean(res.provenance?.verified);
    return {
      ok: true,
      pinned: verified,
      status: res.status,
      latencyMs: res.latencyMs,
      provenance: res.provenance,
      messageFr: verified
        ? `Connecté · Région ${CQL_BYOK_EXPECTED_REGION} · Matériel CQL vérifié (${res.latencyMs} ms)`
        : `Connecté (point de terminaison personnalisé · ${res.latencyMs} ms)`,
      messageEn: verified
        ? `Connected · Region ${CQL_BYOK_EXPECTED_REGION} · CQL hardware verified (${res.latencyMs} ms)`
        : `Connected (custom endpoint · ${res.latencyMs} ms)`,
    };
  }

  return {
    ok: false,
    pinned: false,
    status: res.status || 0,
    latencyMs: res.latencyMs || 0,
    error: res.error,
    provenance: res.provenance || null,
    sovereignUnavailable: res.sovereignUnavailable === true,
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
    ? `${prefix}Your pharmacist has shared a secure follow-up link: ${cleanUrl}. Do not reply with medical information.`
    : `${prefix}Votre pharmacien vous a transmis un lien de suivi sécurisé : ${cleanUrl}. Ne répondez pas avec des informations médicales.`;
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
 * Validate Telnyx relay URL (optional pharmacy-owned relay — must NEVER point at api.pharmasoins.ca).
 */
export function validateTelnyxRelayUrl(rawUrl) {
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

/**
 * Send a zero-PHI SMS directly from the browser via Telnyx v2 API (or an optional pharmacy-owned relay).
 * Hard invariant: never calls api.pharmasoins.ca or pharmasoins.ca.
 */
export async function sendTelnyxByokSms({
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
  if (!normalized.telnyxApiKey) {
    return { ok: false, error: 'TELNYX_KEY_REQUIRED', message: 'Clé API Telnyx v2 manquante.' };
  }
  const toE164 = normalizeCanadianE164(to);
  if (!toE164) {
    return { ok: false, error: 'PHONE_INVALID', message: 'Numéro de destination canadien invalide (+1XXXXXXXXXX).' };
  }
  const fromE164 = normalizeCanadianE164(normalized.telnyxFromNumber);
  if (!fromE164) {
    return { ok: false, error: 'FROM_INVALID', message: 'Numéro d’expédition Telnyx canadien invalide (+1XXXXXXXXXX).' };
  }
  const smsText = str(textOverride) || buildZeroPhiSmsText({ url, pharmacyName, locale });
  const guard = validateZeroPhiSmsText(smsText, piiScanner);
  if (!guard.ok) {
    return {
      ok: false,
      error: 'SMS_PHI_BLOCKED',
      reasons: guard.reasons,
      message: `SMS bloqué par le garde-fou zéro-PHI (${guard.reasons.join(', ')}). Utilisez uniquement un lien générique sans nom, NAM, médicament ni diagnostic.`,
    };
  }

  const relayCheck = validateTelnyxRelayUrl(normalized.telnyxRelayUrl);
  if (!relayCheck.ok) {
    return {
      ok: false,
      error: 'TELNYX_RELAY_INVALID',
      message: 'URL de relais Telnyx refusée (HTTPS requis; api.pharmasoins.ca interdit).',
    };
  }

  const endpoint = relayCheck.url || TELNYX_API_MESSAGES_URL;
  const payload = {
    from: fromE164,
    to: toE164,
    text: smsText,
    ...(normalized.telnyxMessagingProfileId ? { messaging_profile_id: normalized.telnyxMessagingProfileId } : {}),
  };

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), Math.max(1000, Number(timeoutMs) || 15_000)) : null;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${normalized.telnyxApiKey}`,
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
          ? 'Clé API Telnyx refusée (HTTP 401/403). Vérifiez votre clé dans portal.telnyx.com.'
          : `Telnyx a répondu HTTP ${status || 'inconnu'}.`,
      };
    }
    return { ok: true, status, endpoint: relayCheck.url ? 'custom-relay' : 'telnyx-direct' };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err?.name === 'AbortError' ? 'TIMEOUT' : 'CORS_OR_NETWORK_ERROR',
      message: err?.name === 'AbortError'
        ? 'Délai dépassé lors de l’envoi SMS Telnyx.'
        : 'Envoi direct bloqué par le réseau ou CORS. Utilisez un relais auto-hébergé ou « Copier le texte SMS ».',
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
