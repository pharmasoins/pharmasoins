// Self-hosted OpenAI-compatible provider for the browser. It lets a pharmacy point the consultation
// assistant at its own inference server (Ollama, vLLM, LM Studio, llama.cpp, etc.) without routing
// clinical text through a third-party API. Pure ESM with no Node built-ins and no relative imports so
// the file also works as a static /relay/v1/self-hosted-openai-provider.js copy.
//
// Secrets stay in sessionStorage; non-secret preferences live in localStorage. Public HTTPS hosts
// require an explicit DPA acknowledgement before any prompt is sent.

export const SELF_HOSTED_STORAGE_KEY = 'pharmasoins:ai-provider-v2';
export const SELF_HOSTED_KEY_SESSION_KEY = 'pharmasoins:ai-self-hosted-key-v1';

export const PROVIDER_MODES = Object.freeze(['vertex-montreal', 'self-hosted-openai', 'disabled']);

const DEFAULT_MODE = 'vertex-montreal';
const BLOCKED_HOSTS = Object.freeze(['opencode.ai', 'api.deepseek.com', 'deepseek.com']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const OLLAMA_CORS_HINT =
  'Si le serveur est Ollama, autorisez cette origine avec OLLAMA_ORIGINS=https://pharmasoins.ca puis redémarrez Ollama.';

function safeGetItem(store, key) {
  try {
    return store && typeof store.getItem === 'function' ? store.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetItem(store, key, value) {
  try {
    if (store && typeof store.setItem === 'function') {
      store.setItem(key, value);
      return true;
    }
  } catch {
    // Storage can be unavailable (private mode, quota). Callers treat it as non-fatal.
  }
  return false;
}

function safeRemoveItem(store, key) {
  try {
    if (store && typeof store.removeItem === 'function') {
      store.removeItem(key);
      return true;
    }
  } catch {
    // Ignore storage failures.
  }
  return false;
}

function normalizeMode(mode) {
  if (mode === 'self-hosted-openai') return 'self-hosted-openai';
  if (mode === 'disabled') return 'disabled';
  return DEFAULT_MODE;
}

function normalizeString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeBaseUrl(rawUrl) {
  return String(rawUrl ?? '')
    .trim()
    .replace(/\/chat\/completions\/?$/i, '')
    .replace(/\/+$/, '');
}

function parseIpv4(hostname) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return octets;
}

function isRfc1918(octets) {
  if (!octets) return false;
  if (octets[0] === 10) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  return octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
}

/**
 * Classifies an endpoint as 'local', 'lan', 'public' or 'blocked'.
 * Public endpoints must use HTTPS; plain HTTP is only tolerated on loopback/LAN.
 */
export function classifyEndpointUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl ?? '').trim());
  } catch {
    return 'blocked';
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'blocked';

  const hostname = url.hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');

  if (
    BLOCKED_HOSTS.some((blocked) => hostname === blocked || hostname.endsWith(`.${blocked}`))
  ) {
    return 'blocked';
  }

  if (LOOPBACK_HOSTS.has(hostname)) return 'local';
  if (hostname.endsWith('.local')) return 'lan';

  const octets = parseIpv4(hostname);
  if (isRfc1918(octets)) return 'lan';

  return url.protocol === 'https:' ? 'public' : 'blocked';
}

function buildReadConfig(stored, apiKey) {
  return {
    mode: normalizeMode(stored?.mode),
    baseUrl: normalizeString(stored?.baseUrl),
    model: normalizeString(stored?.model),
    publicHostDpaConfirmed: stored?.publicHostDpaConfirmed === true,
    apiKey: typeof apiKey === 'string' ? apiKey : '',
  };
}

/**
 * Reads the persisted provider settings. Non-secret settings come from localStorage; the optional
 * API key is only ever read from sessionStorage.
 */
export function readSelfHostedConfig(localStore, sessionStore) {
  const raw = safeGetItem(localStore, SELF_HOSTED_STORAGE_KEY);
  let stored = null;
  if (typeof raw === 'string' && raw) {
    try {
      stored = JSON.parse(raw);
    } catch {
      stored = null;
    }
  }
  const apiKey = safeGetItem(sessionStore, SELF_HOSTED_KEY_SESSION_KEY);
  return buildReadConfig(stored, apiKey);
}

export function saveSelfHostedConfig(cfg = {}, localStore, sessionStore) {
  const mode = normalizeMode(cfg?.mode);
  const baseUrl = normalizeString(cfg?.baseUrl);
  const model = normalizeString(cfg?.model);
  const publicHostDpaConfirmed = cfg?.publicHostDpaConfirmed === true;
  const persisted = { mode, baseUrl, model, publicHostDpaConfirmed };

  safeSetItem(localStore, SELF_HOSTED_STORAGE_KEY, JSON.stringify(persisted));

  const apiKey = normalizeString(cfg?.apiKey);
  if (apiKey) safeSetItem(sessionStore, SELF_HOSTED_KEY_SESSION_KEY, apiKey);
  else safeRemoveItem(sessionStore, SELF_HOSTED_KEY_SESSION_KEY);

  return { ...persisted, apiKey };
}

export function clearSelfHostedConfig(localStore, sessionStore) {
  safeRemoveItem(localStore, SELF_HOSTED_STORAGE_KEY);
  safeRemoveItem(sessionStore, SELF_HOSTED_KEY_SESSION_KEY);
  return { ok: true };
}

export function clearSelfHostedApiKey(sessionStore) {
  safeRemoveItem(sessionStore, SELF_HOSTED_KEY_SESSION_KEY);
  return { ok: true };
}

function extractModels(body) {
  const candidates = Array.isArray(body?.data)
    ? body.data
    : Array.isArray(body?.models)
      ? body.models
      : Array.isArray(body)
        ? body
        : [];
  const seen = new Set();
  const models = [];
  for (const entry of candidates) {
    const id =
      typeof entry === 'string'
        ? entry
        : normalizeString(entry?.id) ||
          normalizeString(entry?.name) ||
          normalizeString(entry?.model);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(id);
  }
  return models;
}

/**
 * Probes `${baseUrl}/models` with a bounded timeout and reports a CORS hint on network failures.
 */
export async function testSelfHostedConnection(cfg = {}, { fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const classification = classifyEndpointUrl(cfg?.baseUrl);
  if (classification === 'blocked') {
    return {
      ok: false,
      classification: 'blocked',
      models: [],
      latencyMs: 0,
      message:
        'Endpoint refusé. Utilisez un serveur local, un hôte LAN (http) ou un hôte public en HTTPS autre que opencode.ai/deepseek.com.',
      corsHint: '',
    };
  }

  const controller = new AbortController();
  const boundedTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 5000;
  const timer = setTimeout(() => controller.abort(), boundedTimeout);
  const startedAt = Date.now();
  const headers = {};
  const apiKey = normalizeString(cfg?.apiKey);
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  try {
    const response = await fetchImpl(`${normalizeBaseUrl(cfg.baseUrl)}/models`, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;

    if (!response?.ok) {
      return {
        ok: false,
        classification,
        models: [],
        latencyMs,
        message: `Le serveur a répondu HTTP ${response?.status ?? 'inconnu'}.`,
        corsHint: '',
      };
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const models = extractModels(body);
    return {
      ok: true,
      classification,
      models,
      latencyMs,
      message:
        models.length > 0
          ? `Connexion réussie — ${models.length} modèle(s) disponible(s).`
          : 'Connexion réussie.',
      corsHint: '',
    };
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const timedOut = error?.name === 'AbortError';
    return {
      ok: false,
      classification,
      models: [],
      latencyMs,
      message: timedOut
        ? `Délai dépassé (${boundedTimeout} ms). Vérifiez que le serveur répond sur ${normalizeBaseUrl(cfg.baseUrl)}.`
        : 'Échec réseau. Le serveur est peut-être éteint, sur un autre réseau, ou le navigateur bloque la requête (CORS).',
      corsHint: OLLAMA_CORS_HINT,
    };
  } finally {
    clearTimeout(timer);
  }
}

function buildMessages(systemInstruction, promptText) {
  const messages = [];
  const system = normalizeString(systemInstruction);
  const prompt = typeof promptText === 'string' ? promptText : '';
  if (system) messages.push({ role: 'system', content: system });
  if (prompt) messages.push({ role: 'user', content: prompt });
  return messages;
}

function stripCodeFence(text) {
  const trimmed = String(text ?? '').trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Calls an OpenAI-compatible `/chat/completions` endpoint directly from the browser.
 * Fails closed for blocked hosts and for public hosts without an explicit DPA confirmation.
 */
export async function callSelfHostedOpenAi({
  config,
  systemInstruction,
  promptText,
  messages,
  temperature = 0.2,
  maxTokens = 2048,
  jsonMode = true,
  signal,
  fetchImpl = fetch,
} = {}) {
  const classification = classifyEndpointUrl(config?.baseUrl);
  if (classification === 'blocked') {
    return {
      ok: false,
      error: 'BLOCKED_HOST',
      classification,
      message: 'Endpoint refusé par la politique de confidentialité (hôte public HTTP ou fournisseur bloqué).',
    };
  }
  if (classification === 'public' && config?.publicHostDpaConfirmed !== true) {
    return {
      ok: false,
      error: 'PUBLIC_HOST_DPA_REQUIRED',
      classification,
      message:
        'Un hôte public HTTPS exige une confirmation explicite de l’entente de traitement des données (DPA).',
    };
  }

  const model = normalizeString(config?.model);
  if (!model) {
    return {
      ok: false,
      error: 'MODEL_REQUIRED',
      classification,
      message: 'Aucun modèle configuré pour le fournisseur auto-hébergé.',
    };
  }

  const payloadMessages =
    Array.isArray(messages) && messages.length > 0
      ? messages
      : buildMessages(systemInstruction, promptText);
  if (payloadMessages.length === 0) {
    return {
      ok: false,
      error: 'EMPTY_PROMPT',
      classification,
      message: 'Aucun contenu à envoyer au modèle.',
    };
  }

  const body = {
    model,
    messages: payloadMessages,
    temperature,
    max_tokens: maxTokens,
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  const headers = { 'content-type': 'application/json' };
  const apiKey = normalizeString(config?.apiKey);
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let response;
  try {
    response = await fetchImpl(`${normalizeBaseUrl(config.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      cache: 'no-store',
      signal,
    });
  } catch (error) {
    return {
      ok: false,
      error: 'NETWORK_ERROR',
      classification,
      message:
        error?.name === 'AbortError'
          ? 'Requête annulée.'
          : 'Échec réseau vers le serveur d’inférence auto-hébergé. Vérifiez l’URL, le réseau et CORS.',
    };
  }

  let rawText = '';
  try {
    rawText = await response.text();
  } catch {
    rawText = '';
  }

  let envelope = null;
  try {
    envelope = rawText ? JSON.parse(rawText) : null;
  } catch {
    envelope = null;
  }

  if (!response?.ok) {
    const detail =
      normalizeString(envelope?.error?.message) ||
      normalizeString(envelope?.message) ||
      normalizeString(rawText).slice(0, 500);
    return {
      ok: false,
      error: `HTTP_${response?.status ?? 'UNKNOWN'}`,
      status: response?.status ?? 0,
      classification,
      message: detail || `Le serveur a répondu HTTP ${response?.status ?? 'inconnu'}.`,
    };
  }

  const choice = envelope?.choices?.[0];
  const text =
    typeof choice?.message?.content === 'string'
      ? choice.message.content
      : typeof choice?.text === 'string'
        ? choice.text
        : '';

  let parsed = null;
  if (jsonMode && text) {
    try {
      parsed = JSON.parse(stripCodeFence(text));
    } catch {
      parsed = null;
    }
  }

  return {
    ok: true,
    text,
    data: jsonMode ? parsed : null,
    usage: envelope?.usage ?? null,
    model: normalizeString(envelope?.model) || model,
    classification,
  };
}
