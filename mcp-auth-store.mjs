// Hot-reloading, atomic 0600 auth store for Pharmasoins MCP invites, personal tokens,
// dynamic per-user grants, and OAuth 2.1 PKCE clients/codes/refresh tokens.
// Zero external dependencies; never writes plaintext secrets to disk.
// Active invite codes are AES-256-GCM sealed with a 0600 sibling .key file (or AIPHARM_AUTH_SEAL_KEY)
// and wiped when exhausted or revoked.
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
export const DEFAULT_AUTH_STORE_PATH = path.join(ROOT, 'data', 'mcp-auth.json');

export const VALID_ROLES = Object.freeze(['reader', 'contributor', 'admin']);
export const VALID_CLIENT_AUTH_METHODS = Object.freeze(['none', 'client_secret_post', 'client_secret_basic']);
export const DEFAULT_ACCESS_TOKEN_TTL_SEC = 86400; // 24 hours
export const DEFAULT_REFRESH_TOKEN_TTL_MS = 90 * 86400 * 1000; // 90 days
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const LOCK_TIMEOUT_MS = 3500;
const LOCK_STALE_MS = 15000;
const USAGE_TOUCH_INTERVAL_MS = 60000;
const MAX_AUDIT_LOG = 500;
const MAX_OAUTH_CLIENTS = 500;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, Math.max(1, ms));
}

export function resolveAuthStorePath(explicitPath = null) {
  const raw = explicitPath || process.env.PHARMASOINS_AUTH_STORE_PATH || process.env.AIPHARM_AUTH_STORE_PATH || DEFAULT_AUTH_STORE_PATH;
  return path.resolve(String(raw));
}

export function scopeForRole(role) {
  if (role === 'admin') return 'mcp:read mcp:contribute mcp:admin';
  if (role === 'contributor') return 'mcp:read mcp:contribute';
  return 'mcp:read';
}

export function normalizeInviteCode(code) {
  return String(code ?? '').trim().toUpperCase();
}

export function hashSecret(raw) {
  return createHash('sha256').update(String(raw ?? ''), 'utf8').digest('hex');
}

export function safeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function formatInviteCode() {
  const bytes = randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
  }
  return `PHS-INV-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function formatToken(kind = 'personal') {
  const prefix = kind === 'oauth_access'
    ? 'phs_oat_'
    : (kind === 'oauth_refresh' ? 'phs_ort_' : 'phs_tok_');
  return `${prefix}${randomBytes(32).toString('base64url')}`;
}

function makeId(prefix) {
  return `${prefix}_${randomBytes(4).toString('hex')}`;
}

export function parseDurationMs(spec) {
  if (spec === null || spec === undefined || spec === '' || spec === 'never' || spec === 'none') {
    return null;
  }
  if (typeof spec === 'number') {
    if (!Number.isFinite(spec) || spec <= 0) throw new Error('Duration must be positive');
    return Math.round(spec);
  }
  const s = String(spec).trim();
  if (/^(never|none|null)$/i.test(s)) return null;
  const rel = /^(\d+)\s*(s|m|h|d|w)$/i.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const mult = unit === 's' ? 1000
      : unit === 'm' ? 60_000
      : unit === 'h' ? 3_600_000
      : unit === 'd' ? 86_400_000
      : 7 * 86_400_000;
    return n * mult;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const ms = Date.parse(`${s}T23:59:59.999Z`);
    if (!Number.isFinite(ms)) throw new Error(`Invalid date: ${s}`);
    return ms;
  }
  const parsed = Date.parse(s);
  if (Number.isFinite(parsed)) return parsed;
  throw new Error(`Invalid duration/expiry "${s}". Use e.g. 30m, 24h, 7d, 90d, YYYY-MM-DD, or never.`);
}

export function computeExpiresAt(spec, nowMs = Date.now()) {
  if (spec === null || spec === undefined || spec === '' || /^(never|none|null)$/i.test(String(spec).trim())) {
    return null;
  }
  const s = String(spec).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const absMs = parseDurationMs(s);
    return new Date(absMs).toISOString();
  }
  const delta = parseDurationMs(spec);
  return delta === null ? null : new Date(nowMs + delta).toISOString();
}

export function computeDurationDays(spec) {
  if (spec === null || spec === undefined || spec === '' || /^(never|none|null)$/i.test(String(spec).trim())) {
    return null;
  }
  const num = Number(spec);
  if (Number.isFinite(num) && num > 0 && /^\d+(?:\.\d+)?$/.test(String(spec).trim())) {
    return num;
  }
  const ms = parseDurationMs(spec);
  return ms === null ? null : ms / 86_400_000;
}

export function isExpired(iso, nowMs = Date.now()) {
  if (!iso) return false;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) && ts <= nowMs;
}

function emptyStore() {
  return {
    version: 1,
    invites: [],
    grants: [],
    tokens: [],
    clients: [],
    authCodes: [],
    auditLog: [],
  };
}

function normalizeStore(raw) {
  const base = emptyStore();
  if (!raw || typeof raw !== 'object') return base;
  return {
    version: 1,
    invites: Array.isArray(raw.invites) ? raw.invites : [],
    grants: Array.isArray(raw.grants) ? raw.grants : [],
    tokens: Array.isArray(raw.tokens) ? raw.tokens : [],
    clients: Array.isArray(raw.clients) ? raw.clients : [],
    authCodes: Array.isArray(raw.authCodes) ? raw.authCodes : [],
    auditLog: Array.isArray(raw.auditLog) ? raw.auditLog : [],
  };
}

function validateRole(role) {
  const r = String(role || 'reader').trim().toLowerCase();
  if (!VALID_ROLES.includes(r)) {
    throw new Error(`Invalid role "${role}". Expected one of: ${VALID_ROLES.join(', ')}`);
  }
  return r;
}

function sanitizeLabel(label) {
  const clean = String(label ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!clean || clean.length > 120) {
    throw new Error('Label must be 1..120 characters');
  }
  return clean;
}

function sanitizeTags(tags) {
  if (!tags) return [];
  const arr = Array.isArray(tags) ? tags : String(tags).split(',');
  const out = [];
  const seen = new Set();
  for (const item of arr) {
    const clean = String(item ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^-|-$/g, '');
    if (clean && clean.length <= 40 && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out.slice(0, 20);
}

function sanitizeNotes(notes) {
  return String(notes ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 500);
}

function appendAudit(store, action, targetId, label, detail = '') {
  store.auditLog.push({
    at: new Date().toISOString(),
    action,
    targetId: targetId || null,
    label: label || null,
    detail: String(detail || '').slice(0, 240),
  });
  if (store.auditLog.length > MAX_AUDIT_LOG) {
    store.auditLog.splice(0, store.auditLog.length - MAX_AUDIT_LOG);
  }
}

function effectiveInviteStatus(invite, nowMs = Date.now()) {
  if (invite.status === 'revoked') return 'revoked';
  if (invite.status === 'used' || invite.uses >= invite.maxUses) return 'used';
  if (isExpired(invite.expiresAt, nowMs)) return 'expired';
  return 'active';
}

function effectiveGrantStatus(grant, nowMs = Date.now()) {
  if (grant.status === 'revoked') return 'revoked';
  if (grant.status === 'paused') return 'paused';
  if (isExpired(grant.expiresAt, nowMs)) return 'expired';
  return 'active';
}

function sanitizePublicInvite(inv, nowMs = Date.now()) {
  if (!inv) return null;
  const { codeSealed, ...rest } = inv;
  const eff = effectiveInviteStatus(inv, nowMs);
  const remainingUses = eff === 'active'
    ? Math.max(0, Number(inv.maxUses || 0) - Number(inv.uses || 0))
    : 0;
  return {
    ...rest,
    remainingUses,
    canReveal: Boolean(codeSealed) && eff === 'active',
  };
}

/**
 * Create a store handle bound to a JSON file path with atomic locking and mtimeMs hot-reload.
 */
export function createAuthStore({ storePath = null, sealKey = null } = {}) {
  let cachedStatKey = null;
  let cachedStore = null;

  const getPath = () => resolveAuthStorePath(storePath);
  const getSealKeyPath = () => `${getPath()}.key`;

  function deriveSealKeyBytes(raw) {
    return createHash('sha256')
      .update('pharmasoins-mcp-invite-seal-v1:', 'utf8')
      .update(String(raw), 'utf8')
      .digest();
  }

  function readSealKeyFile(keyPath) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    if (raw.length >= 16) {
      return deriveSealKeyBytes(raw);
    }
    throw new Error(`Invalid seal key file at ${keyPath}`);
  }

  function loadSealKey({ createIfMissing = false } = {}) {
    if (sealKey !== null && sealKey !== undefined && String(sealKey).trim()) {
      return deriveSealKeyBytes(String(sealKey).trim());
    }
    const envKey = String(process.env.PHARMASOINS_AUTH_SEAL_KEY || '').trim()
      || String(process.env.AIPHARM_AUTH_SEAL_KEY || '').trim();
    if (envKey) {
      return deriveSealKeyBytes(envKey);
    }
    const keyPath = getSealKeyPath();
    try {
      return readSealKeyFile(keyPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
      if (!createIfMissing) return null;
      fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
      const keyBuf = randomBytes(32);
      try {
        fs.writeFileSync(keyPath, `${keyBuf.toString('hex')}\n`, { flag: 'wx', mode: 0o600, encoding: 'utf8' });
        try { fs.chmodSync(keyPath, 0o600); } catch { /* ignore on Windows */ }
        return keyBuf;
      } catch (writeErr) {
        if (writeErr?.code === 'EEXIST') {
          return readSealKeyFile(keyPath);
        }
        throw writeErr;
      }
    }
  }

  function sealInviteCode(rawCode, inviteId) {
    const key = loadSealKey({ createIfMissing: true });
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(String(inviteId), 'utf8'));
    const ct = Buffer.concat([cipher.update(String(rawCode), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
  }

  function unsealInviteCode(sealed, inviteId) {
    if (typeof sealed !== 'string' || !sealed.startsWith('v1:')) {
      return { ok: false, reason: 'decrypt-failed' };
    }
    const parts = sealed.split(':');
    if (parts.length !== 4 || !parts[1] || !parts[2] || !parts[3]) {
      return { ok: false, reason: 'decrypt-failed' };
    }
    const key = loadSealKey({ createIfMissing: false });
    if (!key) {
      return { ok: false, reason: 'missing-key' };
    }
    try {
      const iv = Buffer.from(parts[1], 'base64url');
      const tag = Buffer.from(parts[2], 'base64url');
      const ct = Buffer.from(parts[3], 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAAD(Buffer.from(String(inviteId), 'utf8'));
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
      return { ok: true, code: plain };
    } catch {
      return { ok: false, reason: 'decrypt-failed' };
    }
  }

  function readUncached(file) {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      return normalizeStore(JSON.parse(raw));
    } catch (err) {
      if (err?.code === 'ENOENT') return emptyStore();
      throw err;
    }
  }

  function loadStore() {
    const file = getPath();
    try {
      const st = fs.statSync(file);
      const key = `${st.mtimeMs}:${st.size}`;
      if (cachedStore && cachedStatKey === key) return cachedStore;
      const parsed = readUncached(file);
      cachedStore = parsed;
      cachedStatKey = key;
      return parsed;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        cachedStore = emptyStore();
        cachedStatKey = 'missing';
        return cachedStore;
      }
      throw err;
    }
  }

  function writeAtomic(file, data) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    const body = `${JSON.stringify(data, null, 2)}\n`;
    fs.writeFileSync(tmp, body, { mode: 0o600, encoding: 'utf8' });
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        try { fs.chmodSync(file, 0o600); } catch { /* ignore on Windows */ }
        const st = fs.statSync(file);
        cachedStore = data;
        cachedStatKey = `${st.mtimeMs}:${st.size}`;
        return;
      } catch (err) {
        lastErr = err;
        if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
          sleepSync(15 * (attempt + 1));
          continue;
        }
        break;
      }
    }
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw lastErr;
  }

  function withStoreLock(fn, { wait = true } = {}) {
    const file = getPath();
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lockPath = `${file}.lock`;
    const deadline = Date.now() + (wait ? LOCK_TIMEOUT_MS : 0);
    let fd = null;
    let delay = 8;

    while (fd === null) {
      try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            try { fs.unlinkSync(lockPath); } catch { /* raced */ }
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error('Auth store lock timeout; retry');
        }
        sleepSync(delay);
        delay = Math.min(delay * 2, 80);
      }
    }

    try {
      const current = readUncached(file);
      let dirty = true;
      const result = fn(current, { skipSave: () => { dirty = false; } });
      if (dirty) {
        writeAtomic(file, current);
      }
      return result;
    } finally {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }

  function resolveTargetInStore(store, idOrLabel, { preferredTypes = ['grant', 'invite'] } = {}) {
    const needle = String(idOrLabel ?? '').trim();
    if (!needle) throw new Error('Provide a grant/invite ID or label');

    const matches = [];
    for (const invite of store.invites) {
      if (invite.id === needle) return { kind: 'invite', record: invite };
    }
    for (const grant of store.grants) {
      if (grant.id === needle) return { kind: 'grant', record: grant };
    }
    for (const tok of store.tokens) {
      if (tok.id === needle) {
        const grant = store.grants.find((g) => g.id === tok.grantId);
        if (grant) return { kind: 'grant', record: grant, matchedToken: tok };
      }
    }

    if (needle.length >= 4) {
      for (const grant of store.grants) {
        if (grant.id.startsWith(needle)) matches.push({ kind: 'grant', record: grant });
      }
      for (const invite of store.invites) {
        if (invite.id.startsWith(needle)) matches.push({ kind: 'invite', record: invite });
      }
    }

    if (matches.length === 0) {
      const lower = needle.toLowerCase();
      for (const grant of store.grants) {
        if (String(grant.label || '').toLowerCase() === lower) {
          matches.push({ kind: 'grant', record: grant });
        }
      }
      for (const invite of store.invites) {
        if (String(invite.label || '').toLowerCase() === lower) {
          matches.push({ kind: 'invite', record: invite });
        }
      }
    }

    if (matches.length === 0) {
      throw new Error(`No invite or grant found matching "${needle}"`);
    }
    if (matches.length === 1) return matches[0];

    // Disambiguate by preferred record type when grants and invites share a label.
    if (preferredTypes[0] === 'grant') {
      const nonRevokedGrants = matches.filter((m) => m.kind === 'grant' && effectiveGrantStatus(m.record) !== 'revoked');
      if (nonRevokedGrants.length === 1) return nonRevokedGrants[0];
    } else if (preferredTypes[0] === 'invite') {
      const activeInvites = matches.filter((m) => m.kind === 'invite' && effectiveInviteStatus(m.record) === 'active');
      if (activeInvites.length === 1) return activeInvites[0];
    }
    const activePreferred = matches.filter((m) => {
      if (m.kind === 'grant') return effectiveGrantStatus(m.record) === 'active';
      return effectiveInviteStatus(m.record) === 'active';
    });
    if (activePreferred.length === 1) return activePreferred[0];

    const choices = matches.map((m) => `${m.record.id} (${m.kind}: "${m.record.label}")`).join(', ');
    throw new Error(`Multiple records match "${needle}": ${choices}. Specify the exact ID.`);
  }

  function createInvite({
    label,
    role = 'reader',
    maxUses = 1,
    expiresIn = '7d',
    grantExpiresIn = null,
    rateLimitPerMin = null,
    tags = [],
    notes = '',
  }) {
    const cleanLabel = sanitizeLabel(label);
    const cleanRole = validateRole(role);
    const usesCap = Number(maxUses);
    if (!Number.isInteger(usesCap) || usesCap < 1 || usesCap > 500) {
      throw new Error('maxUses must be an integer between 1 and 500');
    }
    const rpm = rateLimitPerMin === null || rateLimitPerMin === undefined || rateLimitPerMin === ''
      ? null
      : Number(rateLimitPerMin);
    if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1 || rpm > 6000)) {
      throw new Error('rateLimitPerMin must be an integer between 1 and 6000');
    }
    const nowMs = Date.now();
    const expiresAt = computeExpiresAt(expiresIn, nowMs);
    const grantExpiresInDays = computeDurationDays(grantExpiresIn);
    const cleanTags = sanitizeTags(tags);
    const cleanNotes = sanitizeNotes(notes);
    const code = formatInviteCode();

    return withStoreLock((store) => {
      const id = makeId('inv');
      const invite = {
        id,
        codeHash: hashSecret(normalizeInviteCode(code)),
        codePrefix: `${code.slice(0, 12)}…`,
        codeSealed: sealInviteCode(code, id),
        label: cleanLabel,
        role: cleanRole,
        maxUses: usesCap,
        uses: 0,
        status: 'active',
        createdAt: new Date(nowMs).toISOString(),
        expiresAt,
        grantExpiresInDays,
        rateLimitPerMin: rpm,
        tags: cleanTags,
        notes: cleanNotes,
        usedAt: null,
        revokedAt: null,
        revokeReason: null,
      };
      store.invites.push(invite);
      appendAudit(store, 'invite.create', invite.id, invite.label, `role=${cleanRole} maxUses=${usesCap}`);
      return { invite: sanitizePublicInvite(invite, nowMs), code };
    });
  }

  function redeemInvite({ code, mode = 'personal', clientId = null } = {}) {
    const normalized = normalizeInviteCode(code);
    if (!normalized) {
      return { ok: false, error: 'Invite code is required' };
    }
    const targetHash = hashSecret(normalized);
    const nowMs = Date.now();

    return withStoreLock((store, { skipSave }) => {
      let matched = null;
      for (const inv of store.invites) {
        if (safeHexEqual(inv.codeHash, targetHash)) {
          matched = inv;
        }
      }
      if (!matched) {
        skipSave();
        return { ok: false, error: 'Invalid invite code' };
      }
      const effStatus = effectiveInviteStatus(matched, nowMs);
      if (effStatus !== 'active') {
        skipSave();
        const reason = effStatus === 'used'
          ? 'This invite code has already been redeemed'
          : (effStatus === 'revoked' ? 'This invite code has been revoked' : 'This invite code has expired');
        return { ok: false, error: reason };
      }

      matched.uses += 1;
      matched.usedAt = new Date(nowMs).toISOString();
      if (matched.uses >= matched.maxUses) {
        matched.status = 'used';
        matched.codeSealed = null;
      }

      const grantLabel = matched.maxUses > 1 ? `${matched.label} (#${matched.uses})` : matched.label;
      const grantExpiresAt = matched.grantExpiresInDays
        ? new Date(nowMs + matched.grantExpiresInDays * 86_400_000).toISOString()
        : null;

      const grant = {
        id: makeId('grt'),
        label: grantLabel,
        role: matched.role,
        status: 'active',
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt: grantExpiresAt,
        lastUsedAt: null,
        requestCount: 0,
        rateLimitPerMin: matched.rateLimitPerMin ?? null,
        tags: [...(matched.tags || [])],
        notes: matched.notes || '',
        inviteId: matched.id,
        revokedAt: null,
        revokeReason: null,
      };
      store.grants.push(grant);

      if (mode === 'oauth') {
        appendAudit(store, 'invite.redeem_oauth', grant.id, grant.label, `invite=${matched.id} client=${clientId || 'unknown'}`);
        return { ok: true, grant: { ...grant }, invite: sanitizePublicInvite(matched, nowMs) };
      }

      const rawToken = formatToken('personal');
      const tokenRecord = {
        id: makeId('tok'),
        grantId: grant.id,
        kind: 'personal',
        tokenHash: hashSecret(rawToken),
        tokenPrefix: `${rawToken.slice(0, 14)}…`,
        clientId: null,
        scope: scopeForRole(grant.role),
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: grant.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      };
      store.tokens.push(tokenRecord);
      appendAudit(store, 'invite.redeem_token', grant.id, grant.label, `invite=${matched.id}`);
      return { ok: true, grant: { ...grant }, token: rawToken, tokenRecord: { ...tokenRecord }, invite: sanitizePublicInvite(matched, nowMs) };
    });
  }

  function createPersonalToken({
    label,
    role = 'reader',
    expiresIn = null,
    rateLimitPerMin = null,
    tags = [],
    notes = '',
  }) {
    const cleanLabel = sanitizeLabel(label);
    const cleanRole = validateRole(role);
    const rpm = rateLimitPerMin === null || rateLimitPerMin === undefined || rateLimitPerMin === ''
      ? null
      : Number(rateLimitPerMin);
    if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1 || rpm > 6000)) {
      throw new Error('rateLimitPerMin must be an integer between 1 and 6000');
    }
    const nowMs = Date.now();
    const expiresAt = computeExpiresAt(expiresIn, nowMs);
    const cleanTags = sanitizeTags(tags);
    const cleanNotes = sanitizeNotes(notes);
    const rawToken = formatToken('personal');

    return withStoreLock((store) => {
      const grant = {
        id: makeId('grt'),
        label: cleanLabel,
        role: cleanRole,
        status: 'active',
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
        expiresAt,
        lastUsedAt: null,
        requestCount: 0,
        rateLimitPerMin: rpm,
        tags: cleanTags,
        notes: cleanNotes,
        inviteId: null,
        revokedAt: null,
        revokeReason: null,
      };
      const tokenRecord = {
        id: makeId('tok'),
        grantId: grant.id,
        kind: 'personal',
        tokenHash: hashSecret(rawToken),
        tokenPrefix: `${rawToken.slice(0, 14)}…`,
        clientId: null,
        scope: scopeForRole(cleanRole),
        createdAt: new Date(nowMs).toISOString(),
        expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      };
      store.grants.push(grant);
      store.tokens.push(tokenRecord);
      appendAudit(store, 'token.create', grant.id, grant.label, `role=${cleanRole}`);
      return { grant: { ...grant }, token: rawToken, tokenRecord: { ...tokenRecord } };
    });
  }

  function verifyAccessToken(rawToken, { touch = true } = {}) {
    if (typeof rawToken !== 'string' || !rawToken) return { ok: false, reason: 'missing token' };
    const candidateHash = hashSecret(rawToken);
    const store = loadStore();
    if (!store.tokens.length) return { ok: false, reason: 'unknown token' };

    let matched = null;
    for (const tok of store.tokens) {
      if ((tok.kind === 'personal' || tok.kind === 'oauth_access') && safeHexEqual(tok.tokenHash, candidateHash)) {
        matched = tok;
      }
    }
    if (!matched) return { ok: false, reason: 'unknown token' };

    const nowMs = Date.now();
    if (matched.revokedAt) return { ok: false, reason: 'token revoked' };
    if (isExpired(matched.expiresAt, nowMs)) return { ok: false, reason: 'token expired' };

    const grant = store.grants.find((g) => g.id === matched.grantId);
    if (!grant) return { ok: false, reason: 'grant missing' };
    const effStatus = effectiveGrantStatus(grant, nowMs);
    if (effStatus !== 'active') return { ok: false, reason: `grant ${effStatus}` };

    if (touch) {
      const lastTouchMs = grant.lastUsedAt ? Date.parse(grant.lastUsedAt) : 0;
      if (!lastTouchMs || nowMs - lastTouchMs >= USAGE_TOUCH_INTERVAL_MS) {
        try {
          withStoreLock((locked, { skipSave }) => {
            const g = locked.grants.find((item) => item.id === grant.id);
            const t = locked.tokens.find((item) => item.id === matched.id);
            if (!g || !t) {
              skipSave();
              return;
            }
            const iso = new Date(nowMs).toISOString();
            g.lastUsedAt = iso;
            g.requestCount = Number(g.requestCount || 0) + 1;
            t.lastUsedAt = iso;
          }, { wait: false });
        } catch {
          // Never stall or fail a read request due to usage-timestamp contention.
        }
      }
    }

    return {
      ok: true,
      grant: { ...grant },
      tokenRecord: { ...matched },
      role: grant.role,
      scope: scopeForRole(grant.role),
      rateLimitPerMin: grant.rateLimitPerMin ?? null,
    };
  }

  function setGrantRole(idOrLabel, role) {
    const nextRole = validateRole(role);
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
      const nowIso = new Date().toISOString();
      if (target.kind === 'invite') {
        const prevRole = target.record.role;
        target.record.role = nextRole;
        appendAudit(store, 'invite.set_role', target.record.id, target.record.label, `${prevRole} -> ${nextRole}`);
        return { kind: 'invite', record: sanitizePublicInvite(target.record), previousRole: prevRole };
      }
      const prevRole = target.record.role;
      target.record.role = nextRole;
      target.record.updatedAt = nowIso;
      for (const tok of store.tokens) {
        if (tok.grantId === target.record.id && !tok.revokedAt) {
          tok.scope = scopeForRole(nextRole);
        }
      }
      appendAudit(store, 'grant.set_role', target.record.id, target.record.label, `${prevRole} -> ${nextRole}`);
      return { kind: 'grant', record: { ...target.record }, previousRole: prevRole };
    });
  }

  function updateGrant(idOrLabel, {
    label = undefined,
    role = undefined,
    expiresIn = undefined,
    rateLimitPerMin = undefined,
    addTags = [],
    removeTags = [],
    notes = undefined,
  } = {}) {
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const rec = target.record;
      const changes = [];

      if (label !== undefined) {
        rec.label = sanitizeLabel(label);
        changes.push(`label="${rec.label}"`);
      }
      if (role !== undefined) {
        const nextRole = validateRole(role);
        rec.role = nextRole;
        changes.push(`role=${nextRole}`);
        if (target.kind === 'grant') {
          for (const tok of store.tokens) {
            if (tok.grantId === rec.id && !tok.revokedAt) tok.scope = scopeForRole(nextRole);
          }
        }
      }
      if (expiresIn !== undefined) {
        rec.expiresAt = computeExpiresAt(expiresIn, nowMs);
        changes.push(`expires=${rec.expiresAt || 'never'}`);
      }
      if (rateLimitPerMin !== undefined) {
        if (rateLimitPerMin === null || rateLimitPerMin === '' || /^default$/i.test(String(rateLimitPerMin))) {
          rec.rateLimitPerMin = null;
          changes.push('rpm=default');
        } else {
          const rpm = Number(rateLimitPerMin);
          if (!Number.isInteger(rpm) || rpm < 1 || rpm > 6000) {
            throw new Error('rateLimitPerMin must be an integer between 1 and 6000 or "default"');
          }
          rec.rateLimitPerMin = rpm;
          changes.push(`rpm=${rpm}`);
        }
      }
      const toAdd = sanitizeTags(addTags);
      const toRemove = new Set(sanitizeTags(removeTags));
      if (toAdd.length || toRemove.size) {
        const merged = new Set((rec.tags || []).filter((t) => !toRemove.has(t)));
        for (const t of toAdd) merged.add(t);
        rec.tags = [...merged].slice(0, 20);
        changes.push(`tags=${rec.tags.join(',')}`);
      }
      if (notes !== undefined) {
        rec.notes = sanitizeNotes(notes);
        changes.push('notes-updated');
      }
      if (target.kind === 'grant') rec.updatedAt = nowIso;
      appendAudit(store, `${target.kind}.update`, rec.id, rec.label, changes.join(' '));
      const publicRecord = target.kind === 'invite' ? sanitizePublicInvite(rec, nowMs) : { ...rec };
      return { kind: target.kind, record: publicRecord, changes };
    });
  }

  function pauseGrant(idOrLabel) {
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant'] });
      if (target.kind !== 'grant') {
        throw new Error(`Cannot pause an invite (${target.record.id}); revoke it or pause an issued grant.`);
      }
      if (target.record.status === 'revoked') {
        throw new Error(`Grant ${target.record.id} is permanently revoked and cannot be paused.`);
      }
      target.record.status = 'paused';
      target.record.updatedAt = new Date().toISOString();
      appendAudit(store, 'grant.pause', target.record.id, target.record.label);
      return { ...target.record };
    });
  }

  function resumeGrant(idOrLabel) {
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant'] });
      if (target.kind !== 'grant') {
        throw new Error(`Cannot resume an invite (${target.record.id}).`);
      }
      if (target.record.status === 'revoked') {
        throw new Error(`Grant ${target.record.id} is permanently revoked and cannot be resumed.`);
      }
      target.record.status = 'active';
      target.record.updatedAt = new Date().toISOString();
      appendAudit(store, 'grant.resume', target.record.id, target.record.label);
      return { ...target.record };
    });
  }

  function rotateGrantToken(idOrLabel, { expiresIn = undefined } = {}) {
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (target.kind === 'invite') {
        const inv = target.record;
        if (inv.status === 'revoked') {
          throw new Error(`Invite ${inv.id} is revoked and cannot be rotated.`);
        }
        if (inv.status === 'used' || inv.uses >= inv.maxUses) {
          throw new Error(`Invite ${inv.id} has already been used and cannot be rotated.`);
        }
        const rawCode = formatInviteCode();
        inv.codeHash = hashSecret(normalizeInviteCode(rawCode));
        inv.codePrefix = `${rawCode.slice(0, 12)}…`;
        inv.codeSealed = sealInviteCode(rawCode, inv.id);
        if (expiresIn !== undefined) {
          inv.expiresAt = computeExpiresAt(expiresIn, nowMs);
        }
        appendAudit(store, 'invite.rotate_code', inv.id, inv.label, `prefix=${inv.codePrefix}`);
        return { kind: 'invite', invite: sanitizePublicInvite(inv, nowMs), code: rawCode };
      }

      if (target.record.status === 'revoked') {
        throw new Error(`Grant ${target.record.id} is revoked and cannot be rotated.`);
      }
      let revokedCount = 0;
      for (const tok of store.tokens) {
        if (tok.grantId === target.record.id && tok.kind === 'personal' && !tok.revokedAt) {
          tok.revokedAt = nowIso;
          revokedCount += 1;
        }
      }
      if (expiresIn !== undefined) {
        target.record.expiresAt = computeExpiresAt(expiresIn, nowMs);
      }
      target.record.updatedAt = nowIso;
      const rawToken = formatToken('personal');
      const tokenRecord = {
        id: makeId('tok'),
        grantId: target.record.id,
        kind: 'personal',
        tokenHash: hashSecret(rawToken),
        tokenPrefix: `${rawToken.slice(0, 14)}…`,
        clientId: null,
        scope: scopeForRole(target.record.role),
        createdAt: nowIso,
        expiresAt: target.record.expiresAt,
        lastUsedAt: null,
        revokedAt: null,
      };
      store.tokens.push(tokenRecord);
      appendAudit(store, 'grant.rotate_token', target.record.id, target.record.label, `revoked=${revokedCount}`);
      return { kind: 'grant', grant: { ...target.record }, token: rawToken, tokenRecord: { ...tokenRecord }, revokedCount };
    });
  }

  function revokeTarget(idOrLabel, { reason = '' } = {}) {
    const cleanReason = sanitizeNotes(reason);
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
      const nowIso = new Date().toISOString();
      if (target.kind === 'invite') {
        target.record.status = 'revoked';
        target.record.revokedAt = nowIso;
        target.record.revokeReason = cleanReason || null;
        target.record.codeSealed = null;
        appendAudit(store, 'invite.revoke', target.record.id, target.record.label, cleanReason);
        return { kind: 'invite', record: sanitizePublicInvite(target.record), revokedTokens: 0 };
      }
      target.record.status = 'revoked';
      target.record.revokedAt = nowIso;
      target.record.updatedAt = nowIso;
      target.record.revokeReason = cleanReason || null;
      let revokedTokens = 0;
      for (const tok of store.tokens) {
        if (tok.grantId === target.record.id && !tok.revokedAt) {
          tok.revokedAt = nowIso;
          revokedTokens += 1;
        }
      }
      appendAudit(store, 'grant.revoke', target.record.id, target.record.label, `tokens=${revokedTokens} ${cleanReason}`.trim());
      return { kind: 'grant', record: { ...target.record }, revokedTokens };
    });
  }

  function removeTarget(idOrLabel, { force = false } = {}) {
    return withStoreLock((store) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
      if (target.kind === 'invite') {
        const eff = effectiveInviteStatus(target.record);
        if (eff === 'active' && !force) {
          throw new Error(`Invite ${target.record.id} is still active; pass --force or revoke it first.`);
        }
        store.invites = store.invites.filter((i) => i.id !== target.record.id);
        appendAudit(store, 'invite.remove', target.record.id, target.record.label);
        return { kind: 'invite', removedId: target.record.id, label: target.record.label };
      }
      const eff = effectiveGrantStatus(target.record);
      if (eff === 'active' && !force) {
        throw new Error(`Grant ${target.record.id} is active; pass --force or revoke it first.`);
      }
      const removedTokens = store.tokens.filter((t) => t.grantId === target.record.id).length;
      store.tokens = store.tokens.filter((t) => t.grantId !== target.record.id);
      store.authCodes = store.authCodes.filter((c) => c.grantId !== target.record.id);
      store.grants = store.grants.filter((g) => g.id !== target.record.id);
      appendAudit(store, 'grant.remove', target.record.id, target.record.label, `removedTokens=${removedTokens}`);
      return { kind: 'grant', removedId: target.record.id, label: target.record.label, removedTokens };
    });
  }

  function listRecords({ type = 'all', role = null, status = null, tag = null, search = '' } = {}) {
    const store = loadStore();
    const nowMs = Date.now();
    const normSearch = String(search || '').trim().toLowerCase();
    const normTag = tag ? sanitizeTags([tag])[0] : null;
    const normRole = role ? validateRole(role) : null;
    const normStatus = status ? String(status).trim().toLowerCase() : null;

    const filterRow = (rec, effStatus) => {
      if (normRole && rec.role !== normRole) return false;
      if (normStatus && effStatus !== normStatus) return false;
      if (normTag && !(rec.tags || []).includes(normTag)) return false;
      if (normSearch) {
        const hay = `${rec.id} ${rec.label} ${(rec.tags || []).join(' ')} ${rec.notes || ''}`.toLowerCase();
        if (!hay.includes(normSearch)) return false;
      }
      return true;
    };

    const grants = (type === 'all' || type === 'grants')
      ? store.grants
        .map((g) => {
          const eff = effectiveGrantStatus(g, nowMs);
          const activeTokens = store.tokens.filter((t) => t.grantId === g.id && !t.revokedAt && !isExpired(t.expiresAt, nowMs));
          return {
            ...g,
            effectiveStatus: eff,
            activeTokenCount: activeTokens.length,
            tokenKinds: [...new Set(activeTokens.map((t) => t.kind))],
          };
        })
        .filter((g) => filterRow(g, g.effectiveStatus))
      : [];

    const invites = (type === 'all' || type === 'invites')
      ? store.invites
        .map((inv) => ({
          ...sanitizePublicInvite(inv, nowMs),
          effectiveStatus: effectiveInviteStatus(inv, nowMs),
        }))
        .filter((inv) => filterRow(inv, inv.effectiveStatus))
      : [];

    return { grants, invites };
  }

  function inspectRecord(idOrLabel) {
    const store = loadStore();
    const nowMs = Date.now();
    const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['grant', 'invite'] });
    if (target.kind === 'invite') {
      const linkedGrants = store.grants
        .filter((g) => g.inviteId === target.record.id)
        .map((g) => ({ id: g.id, label: g.label, role: g.role, effectiveStatus: effectiveGrantStatus(g, nowMs) }));
      const audit = store.auditLog.filter((a) => a.targetId === target.record.id).slice(-20);
      return {
        kind: 'invite',
        record: { ...sanitizePublicInvite(target.record, nowMs), effectiveStatus: effectiveInviteStatus(target.record, nowMs) },
        linkedGrants,
        audit,
      };
    }
    const tokens = store.tokens
      .filter((t) => t.grantId === target.record.id)
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        tokenPrefix: t.tokenPrefix,
        clientId: t.clientId,
        scope: t.scope,
        createdAt: t.createdAt,
        expiresAt: t.expiresAt,
        lastUsedAt: t.lastUsedAt,
        revokedAt: t.revokedAt,
        active: !t.revokedAt && !isExpired(t.expiresAt, nowMs),
      }));
    const audit = store.auditLog.filter((a) => a.targetId === target.record.id).slice(-20);
    return {
      kind: 'grant',
      record: { ...target.record, effectiveStatus: effectiveGrantStatus(target.record, nowMs) },
      tokens,
      audit,
    };
  }

  function getSummary() {
    const store = loadStore();
    const nowMs = Date.now();
    const grantsByStatus = { active: 0, paused: 0, expired: 0, revoked: 0 };
    const grantsByRole = { reader: 0, contributor: 0, admin: 0 };
    for (const g of store.grants) {
      const s = effectiveGrantStatus(g, nowMs);
      grantsByStatus[s] = (grantsByStatus[s] || 0) + 1;
      if (s === 'active') grantsByRole[g.role] = (grantsByRole[g.role] || 0) + 1;
    }
    const invitesByStatus = { active: 0, used: 0, expired: 0, revoked: 0 };
    for (const inv of store.invites) {
      const s = effectiveInviteStatus(inv, nowMs);
      invitesByStatus[s] = (invitesByStatus[s] || 0) + 1;
    }
    const activeTokens = store.tokens.filter((t) => !t.revokedAt && !isExpired(t.expiresAt, nowMs)).length;
    return {
      storePath: getPath(),
      exists: fs.existsSync(getPath()),
      grantsTotal: store.grants.length,
      grantsByStatus,
      grantsByRole,
      invitesTotal: store.invites.length,
      invitesByStatus,
      activeTokens,
      oauthClients: store.clients.length,
      auditEntries: store.auditLog.length,
    };
  }

  function getAuditLog({ limit = 30 } = {}) {
    const store = loadStore();
    const n = Math.max(1, Math.min(500, Number(limit) || 30));
    return store.auditLog.slice(-n).reverse();
  }

  function batchCreateInvites({
    count,
    prefix,
    role = 'reader',
    maxUses = 1,
    expiresIn = '7d',
    grantExpiresIn = null,
    rateLimitPerMin = null,
    tags = [],
    notes = '',
  }) {
    const n = Number(count);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      throw new Error('batch count must be between 1 and 200');
    }
    const cleanPrefix = sanitizeLabel(prefix || 'invite');
    const cleanRole = validateRole(role);
    const usesCap = Number(maxUses);
    if (!Number.isInteger(usesCap) || usesCap < 1 || usesCap > 500) {
      throw new Error('maxUses must be between 1 and 500');
    }
    const rpm = rateLimitPerMin === null || rateLimitPerMin === undefined || rateLimitPerMin === ''
      ? null
      : Number(rateLimitPerMin);
    if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1 || rpm > 6000)) {
      throw new Error('rateLimitPerMin must be between 1 and 6000');
    }
    const nowMs = Date.now();
    const expiresAt = computeExpiresAt(expiresIn, nowMs);
    const grantExpiresInDays = computeDurationDays(grantExpiresIn);
    const cleanTags = sanitizeTags(tags);
    const cleanNotes = sanitizeNotes(notes);
    const pad = String(n).length;

    return withStoreLock((store) => {
      const issued = [];
      for (let i = 1; i <= n; i += 1) {
        const label = `${cleanPrefix}-${String(i).padStart(pad, '0')}`;
        const code = formatInviteCode();
        const id = makeId('inv');
        const invite = {
          id,
          codeHash: hashSecret(normalizeInviteCode(code)),
          codePrefix: `${code.slice(0, 12)}…`,
          codeSealed: sealInviteCode(code, id),
          label,
          role: cleanRole,
          maxUses: usesCap,
          uses: 0,
          status: 'active',
          createdAt: new Date(nowMs).toISOString(),
          expiresAt,
          grantExpiresInDays,
          rateLimitPerMin: rpm,
          tags: cleanTags,
          notes: cleanNotes,
          usedAt: null,
          revokedAt: null,
          revokeReason: null,
        };
        store.invites.push(invite);
        issued.push({ invite: sanitizePublicInvite(invite, nowMs), code });
      }
      appendAudit(store, 'batch.invite_create', null, cleanPrefix, `count=${n} role=${cleanRole}`);
      return issued;
    });
  }

  function batchImport({ rows = [], kind = 'invite', dryRun = false } = {}) {
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 200) {
      throw new Error('Provide 1..200 rows to import');
    }
    if (kind !== 'invite' && kind !== 'token') {
      throw new Error('kind must be "invite" or "token"');
    }
    const prepared = rows.map((row, idx) => {
      if (!row || typeof row !== 'object') throw new Error(`Row ${idx + 1}: expected object`);
      const label = sanitizeLabel(row.label);
      const role = validateRole(row.role || 'reader');
      const maxUses = row.maxUses !== undefined && row.maxUses !== '' ? Number(row.maxUses) : 1;
      if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 500) {
        throw new Error(`Row ${idx + 1}: invalid maxUses`);
      }
      const rpm = row.rpm !== undefined && row.rpm !== '' && row.rpm !== null ? Number(row.rpm) : null;
      if (rpm !== null && (!Number.isInteger(rpm) || rpm < 1 || rpm > 6000)) {
        throw new Error(`Row ${idx + 1}: invalid rpm`);
      }
      return {
        label,
        role,
        expiresIn: row.expiresIn ?? row.expires ?? (kind === 'invite' ? '7d' : null),
        grantExpiresIn: row.grantExpiresIn ?? row.grantExpires ?? null,
        maxUses,
        rateLimitPerMin: rpm,
        tags: sanitizeTags(row.tags),
        notes: sanitizeNotes(row.notes || ''),
      };
    });

    if (dryRun) {
      return { dryRun: true, kind, count: prepared.length, items: prepared };
    }

    const nowMs = Date.now();
    return withStoreLock((store) => {
      const items = [];
      for (const row of prepared) {
        if (kind === 'invite') {
          const code = formatInviteCode();
          const id = makeId('inv');
          const invite = {
            id,
            codeHash: hashSecret(normalizeInviteCode(code)),
            codePrefix: `${code.slice(0, 12)}…`,
            codeSealed: sealInviteCode(code, id),
            label: row.label,
            role: row.role,
            maxUses: row.maxUses,
            uses: 0,
            status: 'active',
            createdAt: new Date(nowMs).toISOString(),
            expiresAt: computeExpiresAt(row.expiresIn, nowMs),
            grantExpiresInDays: computeDurationDays(row.grantExpiresIn),
            rateLimitPerMin: row.rateLimitPerMin,
            tags: row.tags,
            notes: row.notes,
            usedAt: null,
            revokedAt: null,
            revokeReason: null,
          };
          store.invites.push(invite);
          items.push({ id: invite.id, label: invite.label, role: invite.role, kind: 'invite', code, expiresAt: invite.expiresAt, tags: invite.tags });
        } else {
          const rawToken = formatToken('personal');
          const expiresAt = computeExpiresAt(row.expiresIn, nowMs);
          const grant = {
            id: makeId('grt'),
            label: row.label,
            role: row.role,
            status: 'active',
            createdAt: new Date(nowMs).toISOString(),
            updatedAt: new Date(nowMs).toISOString(),
            expiresAt,
            lastUsedAt: null,
            requestCount: 0,
            rateLimitPerMin: row.rateLimitPerMin,
            tags: row.tags,
            notes: row.notes,
            inviteId: null,
            revokedAt: null,
            revokeReason: null,
          };
          const tokenRecord = {
            id: makeId('tok'),
            grantId: grant.id,
            kind: 'personal',
            tokenHash: hashSecret(rawToken),
            tokenPrefix: `${rawToken.slice(0, 14)}…`,
            clientId: null,
            scope: scopeForRole(row.role),
            createdAt: new Date(nowMs).toISOString(),
            expiresAt,
            lastUsedAt: null,
            revokedAt: null,
          };
          store.grants.push(grant);
          store.tokens.push(tokenRecord);
          items.push({ id: grant.id, label: grant.label, role: grant.role, kind: 'token', token: rawToken, expiresAt, tags: grant.tags });
        }
      }
      appendAudit(store, 'batch.import', null, kind, `count=${items.length}`);
      return { dryRun: false, kind, count: items.length, items };
    });
  }

  function selectBatchTargets(store, { ids = [], tag = null, allActive = false, expiredOnly = false, includeInvites = false } = {}) {
    const nowMs = Date.now();
    const idList = Array.isArray(ids) ? ids.map((s) => String(s).trim()).filter(Boolean) : [];
    const normTag = tag ? sanitizeTags([tag])[0] : null;
    if (!idList.length && !normTag && !allActive && !expiredOnly) {
      throw new Error('Specify --ids, --tag, --all-active, or --expired');
    }

    const targets = [];
    const seen = new Set();
    const pushUnique = (kind, rec) => {
      if (!seen.has(rec.id)) {
        seen.add(rec.id);
        targets.push({ kind, record: rec });
      }
    };

    if (idList.length) {
      for (const idOrLabel of idList) {
        const resolved = resolveTargetInStore(store, idOrLabel, { preferredTypes: includeInvites ? ['grant', 'invite'] : ['grant'] });
        if (!includeInvites && resolved.kind === 'invite') {
          throw new Error(`Target ${resolved.record.id} is an invite; this batch action operates on grants.`);
        }
        pushUnique(resolved.kind, resolved.record);
      }
    }
    if (normTag) {
      for (const g of store.grants) {
        if ((g.tags || []).includes(normTag) && g.status !== 'revoked') pushUnique('grant', g);
      }
      if (includeInvites) {
        for (const inv of store.invites) {
          if ((inv.tags || []).includes(normTag) && inv.status !== 'revoked') pushUnique('invite', inv);
        }
      }
    }
    if (allActive) {
      for (const g of store.grants) {
        if (effectiveGrantStatus(g, nowMs) === 'active') pushUnique('grant', g);
      }
    }
    if (expiredOnly) {
      for (const g of store.grants) {
        if (effectiveGrantStatus(g, nowMs) === 'expired') pushUnique('grant', g);
      }
      if (includeInvites) {
        for (const inv of store.invites) {
          if (effectiveInviteStatus(inv, nowMs) === 'expired') pushUnique('invite', inv);
        }
      }
    }
    return targets;
  }

  function batchSetRole({ ids = [], tag = null, allActive = false, role, dryRun = false } = {}) {
    const nextRole = validateRole(role);
    return withStoreLock((store, { skipSave }) => {
      const targets = selectBatchTargets(store, { ids, tag, allActive, includeInvites: true });
      const nowIso = new Date().toISOString();
      const summary = targets.map((t) => ({
        id: t.record.id,
        kind: t.kind,
        label: t.record.label,
        previousRole: t.record.role,
        nextRole,
      }));
      if (dryRun || targets.length === 0) {
        skipSave();
        return { dryRun, count: summary.length, role: nextRole, targets: summary };
      }
      for (const t of targets) {
        t.record.role = nextRole;
        if (t.kind === 'grant') {
          t.record.updatedAt = nowIso;
          for (const tok of store.tokens) {
            if (tok.grantId === t.record.id && !tok.revokedAt) tok.scope = scopeForRole(nextRole);
          }
        }
      }
      appendAudit(store, 'batch.set_role', null, tag || (allActive ? 'all-active' : 'ids'), `count=${summary.length} role=${nextRole}`);
      return { dryRun: false, count: summary.length, role: nextRole, targets: summary };
    });
  }

  function batchSetStatus({ ids = [], tag = null, expiredOnly = false, action, reason = '', dryRun = false } = {}) {
    if (!['pause', 'resume', 'revoke'].includes(action)) {
      throw new Error('action must be pause, resume, or revoke');
    }
    const cleanReason = sanitizeNotes(reason);
    return withStoreLock((store, { skipSave }) => {
      const targets = selectBatchTargets(store, {
        ids,
        tag,
        expiredOnly,
        includeInvites: action === 'revoke',
      });
      const eligible = targets.filter((t) => {
        if (t.kind === 'grant' && t.record.status === 'revoked') return false;
        if (t.kind === 'invite' && t.record.status === 'revoked') return false;
        return true;
      });
      const summary = eligible.map((t) => ({ id: t.record.id, kind: t.kind, label: t.record.label, previousStatus: t.record.status }));
      if (dryRun || eligible.length === 0) {
        skipSave();
        return { dryRun, action, count: summary.length, targets: summary };
      }
      const nowIso = new Date().toISOString();
      for (const t of eligible) {
        if (action === 'pause') {
          t.record.status = 'paused';
          t.record.updatedAt = nowIso;
        } else if (action === 'resume') {
          t.record.status = 'active';
          t.record.updatedAt = nowIso;
        } else {
          t.record.status = 'revoked';
          t.record.revokedAt = nowIso;
          t.record.revokeReason = cleanReason || null;
          if (t.kind === 'invite') {
            t.record.codeSealed = null;
          } else if (t.kind === 'grant') {
            t.record.updatedAt = nowIso;
            for (const tok of store.tokens) {
              if (tok.grantId === t.record.id && !tok.revokedAt) tok.revokedAt = nowIso;
            }
          }
        }
      }
      appendAudit(store, `batch.${action}`, null, tag || (expiredOnly ? 'expired' : 'ids'), `count=${summary.length}`);
      return { dryRun: false, action, count: summary.length, targets: summary };
    });
  }

  function batchRotateInvites({ ids = [], tag = null, expiresIn = undefined, dryRun = false } = {}) {
    const idSet = new Set((Array.isArray(ids) ? ids : []).map((s) => String(s).trim()).filter(Boolean));
    const normTag = tag ? sanitizeTags([tag])[0] : null;
    if (!idSet.size && !normTag) {
      throw new Error('Specify --ids or --tag for batch invite rotation');
    }
    const nowMs = Date.now();
    return withStoreLock((store, { skipSave }) => {
      const matches = store.invites.filter((inv) => {
        if (inv.status === 'revoked' || inv.status === 'used' || inv.uses >= inv.maxUses) return false;
        const byId = idSet.size > 0 && (idSet.has(inv.id) || idSet.has(inv.label));
        const byTag = Boolean(normTag && (inv.tags || []).includes(normTag));
        return byId || byTag;
      });
      if (dryRun || matches.length === 0) {
        skipSave();
        return {
          dryRun,
          count: matches.length,
          items: matches.map((inv) => ({ id: inv.id, label: inv.label, role: inv.role })),
        };
      }
      const nextExpiresAt = expiresIn !== undefined ? computeExpiresAt(expiresIn, nowMs) : undefined;
      const issued = [];
      for (const inv of matches) {
        const rawCode = formatInviteCode();
        inv.codeHash = hashSecret(normalizeInviteCode(rawCode));
        inv.codePrefix = `${rawCode.slice(0, 12)}…`;
        inv.codeSealed = sealInviteCode(rawCode, inv.id);
        if (nextExpiresAt !== undefined) inv.expiresAt = nextExpiresAt;
        issued.push({ invite: sanitizePublicInvite(inv, nowMs), code: rawCode });
      }
      appendAudit(store, 'batch.rotate_invites', null, normTag || 'ids', `count=${issued.length}`);
      return { dryRun: false, count: issued.length, items: issued };
    });
  }

  function batchPrune({ expired = false, revoked = false, usedInvites = false, dryRun = false } = {}) {
    if (!expired && !revoked && !usedInvites) {
      throw new Error('Specify at least one of --expired, --revoked, --used-invites');
    }
    const nowMs = Date.now();
    return withStoreLock((store, { skipSave }) => {
      const removeInviteIds = new Set();
      const removeGrantIds = new Set();

      for (const inv of store.invites) {
        const s = effectiveInviteStatus(inv, nowMs);
        if ((expired && s === 'expired') || (revoked && s === 'revoked') || (usedInvites && s === 'used')) {
          removeInviteIds.add(inv.id);
        }
      }
      for (const g of store.grants) {
        const s = effectiveGrantStatus(g, nowMs);
        if ((expired && s === 'expired') || (revoked && s === 'revoked')) {
          removeGrantIds.add(g.id);
        }
      }
      const removedTokens = store.tokens.filter((t) => removeGrantIds.has(t.grantId)).length;
      const report = {
        dryRun,
        invitesRemoved: removeInviteIds.size,
        grantsRemoved: removeGrantIds.size,
        tokensRemoved: removedTokens,
      };
      if (dryRun || (removeInviteIds.size === 0 && removeGrantIds.size === 0)) {
        skipSave();
        return report;
      }
      store.invites = store.invites.filter((i) => !removeInviteIds.has(i.id));
      store.grants = store.grants.filter((g) => !removeGrantIds.has(g.id));
      store.tokens = store.tokens.filter((t) => !removeGrantIds.has(t.grantId));
      store.authCodes = store.authCodes.filter((c) => !removeGrantIds.has(c.grantId) && !isExpired(c.expiresAt, nowMs));
      appendAudit(store, 'batch.prune', null, null, `invites=${removeInviteIds.size} grants=${removeGrantIds.size}`);
      return report;
    });
  }

  // ---- OAuth 2.1 DCR, Authorization Code + PKCE S256 & Refresh Tokens ----

  function sanitizePublicClient(client) {
    if (!client) return null;
    const { clientSecretHash, ...rest } = client;
    return {
      ...rest,
      redirectUris: [...(rest.redirectUris || [])],
      grantTypes: [...(rest.grantTypes || [])],
      responseTypes: [...(rest.responseTypes || [])],
      hasClientSecret: Boolean(clientSecretHash),
    };
  }

  function verifyClientSecret(store, expectedClientId, presentedClientId, clientSecret) {
    const client = expectedClientId ? store.clients.find((c) => c.clientId === expectedClientId) : null;
    if (!client?.clientSecretHash) return { ok: true, client };
    if (
      presentedClientId !== expectedClientId
      || typeof clientSecret !== 'string'
      || !clientSecret
      || !safeHexEqual(hashSecret(clientSecret), client.clientSecretHash)
    ) {
      return {
        ok: false,
        status: 401,
        error: 'invalid_client',
        error_description: 'Client authentication failed',
      };
    }
    return { ok: true, client };
  }

  function registerClient({
    clientName = 'MCP Client',
    redirectUris = [],
    grantTypes = ['authorization_code', 'refresh_token'],
    responseTypes = ['code'],
    tokenEndpointAuthMethod = 'none',
  }) {
    const cleanName = sanitizeLabel(clientName || 'MCP Client');
    const cleanUris = Array.isArray(redirectUris) ? redirectUris.map((u) => String(u).trim()).filter(Boolean) : [];
    if (!cleanUris.length || cleanUris.length > 10) {
      throw new Error('redirect_uris must be a non-empty array (max 10)');
    }
    const authMethod = String(tokenEndpointAuthMethod || 'none').trim();
    if (!VALID_CLIENT_AUTH_METHODS.includes(authMethod)) {
      throw new Error(`Unsupported token_endpoint_auth_method "${authMethod}". Supported: ${VALID_CLIENT_AUTH_METHODS.join(', ')}`);
    }
    const clientSecret = (authMethod === 'client_secret_post' || authMethod === 'client_secret_basic')
      ? `phs_cs_${randomBytes(32).toString('base64url')}`
      : null;
    const nowMs = Date.now();
    return withStoreLock((store) => {
      // Prune stale clients (> 30d unused) if nearing cap.
      if (store.clients.length >= MAX_OAUTH_CLIENTS) {
        const cutoff = nowMs - 30 * 86_400_000;
        store.clients = store.clients.filter((c) => Date.parse(c.lastUsedAt || c.createdAt) > cutoff);
        if (store.clients.length >= MAX_OAUTH_CLIENTS) {
          store.clients.splice(0, store.clients.length - MAX_OAUTH_CLIENTS + 1);
        }
      }
      const client = {
        clientId: makeId('cli'),
        clientName: cleanName,
        redirectUris: cleanUris,
        grantTypes: Array.isArray(grantTypes) && grantTypes.length ? grantTypes.map(String) : ['authorization_code', 'refresh_token'],
        responseTypes: Array.isArray(responseTypes) && responseTypes.length ? responseTypes.map(String) : ['code'],
        tokenEndpointAuthMethod: authMethod,
        clientSecretHash: clientSecret ? hashSecret(clientSecret) : null,
        createdAt: new Date(nowMs).toISOString(),
        lastUsedAt: new Date(nowMs).toISOString(),
      };
      store.clients.push(client);
      appendAudit(store, 'oauth.register_client', client.clientId, client.clientName, `auth=${authMethod}`);
      const pub = sanitizePublicClient(client);
      return clientSecret ? { ...pub, clientSecret } : pub;
    });
  }

  function getClient(clientId) {
    if (typeof clientId !== 'string' || !clientId) return null;
    const store = loadStore();
    const found = store.clients.find((c) => c.clientId === clientId);
    return sanitizePublicClient(found);
  }

  function createAuthCode({ clientId, redirectUri, codeChallenge, codeChallengeMethod = 'S256', resource = null, scope = 'mcp:read', grantId }) {
    if (codeChallengeMethod !== 'S256') throw new Error('PKCE S256 required');
    const nowMs = Date.now();
    const rawCode = `phs_code_${randomBytes(24).toString('base64url')}`;
    return withStoreLock((store) => {
      // Clean up expired/old auth codes (> 1h)
      store.authCodes = store.authCodes.filter((c) => Date.now() - Date.parse(c.createdAt) < 3_600_000);
      store.authCodes.push({
        codeHash: hashSecret(rawCode),
        clientId,
        redirectUri,
        codeChallenge,
        codeChallengeMethod: 'S256',
        resource: resource || null,
        scope,
        grantId,
        createdAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + AUTH_CODE_TTL_MS).toISOString(),
        usedAt: null,
      });
      appendAudit(store, 'oauth.authorize_code', grantId, clientId, `scope=${scope}`);
      return { code: rawCode };
    });
  }

  function exchangeAuthCode({ code, clientId, clientSecret = null, redirectUri, codeVerifier }) {
    if (typeof code !== 'string' || !code || typeof codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
      return { ok: false, error: 'invalid_grant', error_description: 'Invalid authorization code or PKCE code_verifier' };
    }
    const targetHash = hashSecret(code);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    return withStoreLock((store, { skipSave }) => {
      let entry = null;
      for (const c of store.authCodes) {
        if (safeHexEqual(c.codeHash, targetHash)) entry = c;
      }
      if (!entry) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Unknown authorization code' };
      }
      if (entry.usedAt) {
        // OAuth 2.1 replay protection: revoke tokens issued for this grant+client and persist.
        for (const tok of store.tokens) {
          if (tok.grantId === entry.grantId && tok.clientId === entry.clientId && !tok.revokedAt) {
            tok.revokedAt = nowIso;
          }
        }
        appendAudit(store, 'oauth.code_replay_revoked', entry.grantId, entry.clientId);
        return { ok: false, error: 'invalid_grant', error_description: 'Authorization code already redeemed' };
      }
      if (isExpired(entry.expiresAt, nowMs)) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Authorization code expired' };
      }
      if (clientId && entry.clientId !== clientId) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'client_id mismatch' };
      }
      const clientAuth = verifyClientSecret(store, entry.clientId, clientId, clientSecret);
      if (!clientAuth.ok) {
        skipSave();
        return { ok: false, status: clientAuth.status, error: clientAuth.error, error_description: clientAuth.error_description };
      }
      if (entry.redirectUri !== redirectUri) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'redirect_uri mismatch' };
      }
      const computedChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
      if (!safeHexEqual(computedChallenge, entry.codeChallenge)) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed' };
      }

      const grant = store.grants.find((g) => g.id === entry.grantId);
      if (!grant || effectiveGrantStatus(grant, nowMs) !== 'active') {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Grant is inactive or revoked' };
      }

      entry.usedAt = nowIso;
      const client = clientAuth.client;
      if (client) client.lastUsedAt = nowIso;

      const accessToken = formatToken('oauth_access');
      const refreshToken = formatToken('oauth_refresh');
      const scope = scopeForRole(grant.role);
      const accessExpMs = grant.expiresAt
        ? Math.min(nowMs + DEFAULT_ACCESS_TOKEN_TTL_SEC * 1000, Date.parse(grant.expiresAt))
        : nowMs + DEFAULT_ACCESS_TOKEN_TTL_SEC * 1000;
      const refreshExpMs = grant.expiresAt
        ? Math.min(nowMs + DEFAULT_REFRESH_TOKEN_TTL_MS, Date.parse(grant.expiresAt))
        : nowMs + DEFAULT_REFRESH_TOKEN_TTL_MS;

      store.tokens.push(
        {
          id: makeId('tok'),
          grantId: grant.id,
          kind: 'oauth_access',
          tokenHash: hashSecret(accessToken),
          tokenPrefix: `${accessToken.slice(0, 14)}…`,
          clientId: entry.clientId,
          scope,
          createdAt: nowIso,
          expiresAt: new Date(accessExpMs).toISOString(),
          lastUsedAt: null,
          revokedAt: null,
        },
        {
          id: makeId('tok'),
          grantId: grant.id,
          kind: 'oauth_refresh',
          tokenHash: hashSecret(refreshToken),
          tokenPrefix: `${refreshToken.slice(0, 14)}…`,
          clientId: entry.clientId,
          scope,
          createdAt: nowIso,
          expiresAt: new Date(refreshExpMs).toISOString(),
          lastUsedAt: null,
          revokedAt: null,
        },
      );
      appendAudit(store, 'oauth.token_issued', grant.id, grant.label, `client=${entry.clientId} scope=${scope}`);
      return {
        ok: true,
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: Math.max(1, Math.floor((accessExpMs - nowMs) / 1000)),
        refresh_token: refreshToken,
        scope,
        grant: { ...grant },
      };
    });
  }

  function exchangeRefreshToken({ refreshToken, clientId = null, clientSecret = null }) {
    if (typeof refreshToken !== 'string' || !refreshToken) {
      return { ok: false, error: 'invalid_grant', error_description: 'Missing refresh_token' };
    }
    const targetHash = hashSecret(refreshToken);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    return withStoreLock((store, { skipSave }) => {
      let rt = null;
      for (const tok of store.tokens) {
        if (tok.kind === 'oauth_refresh' && safeHexEqual(tok.tokenHash, targetHash)) rt = tok;
      }
      if (!rt) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Unknown refresh_token' };
      }
      if (rt.revokedAt) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Refresh token revoked' };
      }
      if (isExpired(rt.expiresAt, nowMs)) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Refresh token expired' };
      }
      if (clientId && rt.clientId && rt.clientId !== clientId) {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'client_id mismatch' };
      }
      const clientAuth = verifyClientSecret(store, rt.clientId, clientId, clientSecret);
      if (!clientAuth.ok) {
        skipSave();
        return { ok: false, status: clientAuth.status, error: clientAuth.error, error_description: clientAuth.error_description };
      }
      const grant = store.grants.find((g) => g.id === rt.grantId);
      if (!grant || effectiveGrantStatus(grant, nowMs) !== 'active') {
        skipSave();
        return { ok: false, error: 'invalid_grant', error_description: 'Grant is inactive or revoked' };
      }

      // Rotate refresh token.
      rt.revokedAt = nowIso;
      const newAccess = formatToken('oauth_access');
      const newRefresh = formatToken('oauth_refresh');
      const scope = scopeForRole(grant.role);
      const accessExpMs = grant.expiresAt
        ? Math.min(nowMs + DEFAULT_ACCESS_TOKEN_TTL_SEC * 1000, Date.parse(grant.expiresAt))
        : nowMs + DEFAULT_ACCESS_TOKEN_TTL_SEC * 1000;
      const refreshExpMs = grant.expiresAt
        ? Math.min(nowMs + DEFAULT_REFRESH_TOKEN_TTL_MS, Date.parse(grant.expiresAt))
        : nowMs + DEFAULT_REFRESH_TOKEN_TTL_MS;

      store.tokens.push(
        {
          id: makeId('tok'),
          grantId: grant.id,
          kind: 'oauth_access',
          tokenHash: hashSecret(newAccess),
          tokenPrefix: `${newAccess.slice(0, 14)}…`,
          clientId: rt.clientId,
          scope,
          createdAt: nowIso,
          expiresAt: new Date(accessExpMs).toISOString(),
          lastUsedAt: null,
          revokedAt: null,
        },
        {
          id: makeId('tok'),
          grantId: grant.id,
          kind: 'oauth_refresh',
          tokenHash: hashSecret(newRefresh),
          tokenPrefix: `${newRefresh.slice(0, 14)}…`,
          clientId: rt.clientId,
          scope,
          createdAt: nowIso,
          expiresAt: new Date(refreshExpMs).toISOString(),
          lastUsedAt: null,
          revokedAt: null,
        },
      );
      appendAudit(store, 'oauth.token_refreshed', grant.id, grant.label, `client=${rt.clientId || 'none'} scope=${scope}`);
      return {
        ok: true,
        access_token: newAccess,
        token_type: 'Bearer',
        expires_in: Math.max(1, Math.floor((accessExpMs - nowMs) / 1000)),
        refresh_token: newRefresh,
        scope,
        grant: { ...grant },
      };
    });
  }

  function revokeRawToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken) return { ok: true, revoked: false };
    const targetHash = hashSecret(rawToken);
    const nowIso = new Date().toISOString();
    return withStoreLock((store, { skipSave }) => {
      let matched = null;
      for (const tok of store.tokens) {
        if (safeHexEqual(tok.tokenHash, targetHash)) matched = tok;
      }
      if (!matched || matched.revokedAt) {
        skipSave();
        return { ok: true, revoked: false };
      }
      matched.revokedAt = nowIso;
      appendAudit(store, 'oauth.token_revoked', matched.grantId, matched.id, matched.kind);
      return { ok: true, revoked: true, tokenId: matched.id };
    });
  }

  function revealInviteCode(idOrLabel) {
    const nowMs = Date.now();
    return withStoreLock((store, { skipSave }) => {
      const target = resolveTargetInStore(store, idOrLabel, { preferredTypes: ['invite', 'grant'] });
      if (target.kind !== 'invite') {
        skipSave();
        throw new Error(
          `Grant ${target.record.id} ("${target.record.label}") uses a one-way hashed personal or OAuth token that cannot be shown again. Run "rotate ${target.record.id}" to issue a new personal token.`,
        );
      }

      const inv = target.record;
      const eff = effectiveInviteStatus(inv, nowMs);
      if (eff === 'revoked') {
        skipSave();
        throw new Error(`Invite ${inv.id} ("${inv.label}") is revoked and has no remaining uses.`);
      }
      if (eff === 'used' || inv.uses >= inv.maxUses) {
        skipSave();
        throw new Error(`Invite ${inv.id} ("${inv.label}") has no uses left (${inv.uses}/${inv.maxUses}).`);
      }
      if (eff === 'expired') {
        skipSave();
        throw new Error(
          `Invite ${inv.id} ("${inv.label}") expired at ${inv.expiresAt}. Run "update ${inv.id} --expires 7d" to extend or "rotate ${inv.id} --expires 7d" to mint a new code.`,
        );
      }

      const remainingUses = Math.max(0, Number(inv.maxUses || 0) - Number(inv.uses || 0));
      if (!inv.codeSealed) {
        skipSave();
        throw new Error(
          `Invite ${inv.id} ("${inv.label}") still has ${remainingUses}/${inv.maxUses} use(s) left, but it was minted before recoverable sealing was enabled (only its SHA-256 hash is on disk). Run "rotate ${inv.id}" to issue a new showable code while preserving ${inv.uses}/${inv.maxUses} uses.`,
        );
      }

      const unsealed = unsealInviteCode(inv.codeSealed, inv.id);
      if (!unsealed.ok || !safeHexEqual(hashSecret(normalizeInviteCode(unsealed.code)), inv.codeHash)) {
        skipSave();
        const keyHint = unsealed.reason === 'missing-key'
          ? `Seal key not found at ${getSealKeyPath()} (or AIPHARM_AUTH_SEAL_KEY).`
          : `Could not decrypt invite ${inv.id} with ${getSealKeyPath()} (or AIPHARM_AUTH_SEAL_KEY).`;
        throw new Error(`${keyHint} Run "rotate ${inv.id}" to issue a new showable code.`);
      }

      appendAudit(store, 'invite.reveal', inv.id, inv.label, `remaining=${remainingUses}/${inv.maxUses}`);
      return {
        invite: { ...sanitizePublicInvite(inv, nowMs), effectiveStatus: eff },
        code: unsealed.code,
        remainingUses,
      };
    });
  }

  function listRevealableInvites({ role = null, tag = null, search = '' } = {}) {
    const nowMs = Date.now();
    const normSearch = String(search || '').trim().toLowerCase();
    const normTag = tag ? sanitizeTags([tag])[0] : null;
    const normRole = role ? validateRole(role) : null;

    return withStoreLock((store, { skipSave }) => {
      const items = [];
      let revealedCount = 0;

      for (const inv of store.invites) {
        const eff = effectiveInviteStatus(inv, nowMs);
        if (eff !== 'active') continue;
        if (normRole && inv.role !== normRole) continue;
        if (normTag && !(inv.tags || []).includes(normTag)) continue;
        if (normSearch) {
          const hay = `${inv.id} ${inv.label} ${(inv.tags || []).join(' ')} ${inv.notes || ''}`.toLowerCase();
          if (!hay.includes(normSearch)) continue;
        }

        const remainingUses = Math.max(0, Number(inv.maxUses || 0) - Number(inv.uses || 0));
        let code = null;
        let recoverable = false;
        let reason = null;

        if (!inv.codeSealed) {
          reason = 'legacy-hash-only';
        } else {
          const unsealed = unsealInviteCode(inv.codeSealed, inv.id);
          if (unsealed.ok && safeHexEqual(hashSecret(normalizeInviteCode(unsealed.code)), inv.codeHash)) {
            code = unsealed.code;
            recoverable = true;
            revealedCount += 1;
          } else {
            reason = unsealed.reason || 'decrypt-failed';
          }
        }

        items.push({
          invite: { ...sanitizePublicInvite(inv, nowMs), effectiveStatus: eff },
          code,
          remainingUses,
          recoverable,
          reason,
        });
      }

      if (revealedCount > 0) {
        appendAudit(store, 'invite.reveal_list', null, normTag || normRole || 'active', `revealed=${revealedCount}/${items.length}`);
      } else {
        skipSave();
      }

      return {
        count: items.length,
        revealedCount,
        items,
      };
    });
  }

  function hasAnyActiveCredentials() {
    const store = loadStore();
    const nowMs = Date.now();
    return store.grants.some((g) => effectiveGrantStatus(g, nowMs) === 'active')
      || store.invites.some((inv) => effectiveInviteStatus(inv, nowMs) === 'active');
  }

  return {
    getPath,
    loadStore,
    hasAnyActiveCredentials,
    createInvite,
    redeemInvite,
    createPersonalToken,
    verifyAccessToken,
    setGrantRole,
    updateGrant,
    pauseGrant,
    resumeGrant,
    rotateGrantToken,
    revealInviteCode,
    listRevealableInvites,
    revokeTarget,
    removeTarget,
    listRecords,
    inspectRecord,
    getSummary,
    getAuditLog,
    batchCreateInvites,
    batchImport,
    batchSetRole,
    batchSetStatus,
    batchRotateInvites,
    batchPrune,
    registerClient,
    getClient,
    createAuthCode,
    exchangeAuthCode,
    exchangeRefreshToken,
    revokeRawToken,
  };
}

export { effectiveGrantStatus, effectiveInviteStatus };
