#!/usr/bin/env node
/**
 * Fail-closed, rights-gated & robots.txt-compliant raw source fetcher.
 * Stores raw external payloads strictly outside the Git repository.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isSourceFetchPermitted,
  validateSourceRegistry,
} from '../../clinical/shared/source-registry.mjs';
import { USER_AGENT } from '../official-http.mjs';
import { robotsPermits } from '../robots.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_REGISTRY_PATH = path.join(ROOT, 'protocols', 'sources', 'registry.json');

export const DEFAULT_RAW_ROOT = process.env.PHARMASOINS_ENRICH_RAW_DIR
  || path.join(os.tmpdir(), 'pharmasoins-enrich-raw');

const lastFetchByHost = new Map();

function normalizeForContainment(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Throws if `targetPath` resolves to the repository root or any path inside it.
 */
export function assertOutsideRepo(targetPath, repoRoot = ROOT) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error('Output directory path must be a non-empty string.');
  }
  const normTarget = normalizeForContainment(targetPath);
  const normRepo = normalizeForContainment(repoRoot);
  const rel = path.relative(normRepo, normTarget);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(
      `Refusing to write raw fetched payloads inside repository root (${path.resolve(repoRoot)}): ${path.resolve(targetPath)}`
    );
  }
}

/**
 * Reads and strictly validates the Pharmasoins source registry JSON.
 */
export function loadSourceRegistry(registryPath = DEFAULT_REGISTRY_PATH) {
  const raw = fs.readFileSync(registryPath, 'utf8');
  const parsed = JSON.parse(raw);
  const validation = validateSourceRegistry(parsed);
  if (!validation.ok) {
    throw new Error(`Invalid source registry at ${registryPath}: ${validation.errors.join('; ')}`);
  }
  return parsed;
}

function inferExtension(url, contentType = '') {
  const ct = String(contentType).toLowerCase().split(';')[0].trim();
  if (ct === 'application/json' || ct.endsWith('+json')) return '.json';
  if (ct === 'text/csv') return '.csv';
  if (ct === 'application/pdf') return '.pdf';
  if (ct === 'application/xml' || ct === 'text/xml' || ct.endsWith('+xml')) return '.xml';
  if (ct === 'text/html') return '.html';
  if (ct === 'text/plain') return '.txt';

  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext;
  } catch {
    // ignore
  }
  return '.bin';
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content);
  fs.renameSync(tmpPath, filePath);
}

function readManifest(manifestPath) {
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function readBoundedResponseBytes(response, maxBytes) {
  const declaredLen = response.headers?.get?.('content-length');
  if (declaredLen !== null && declaredLen !== undefined) {
    const num = Number(declaredLen);
    if (Number.isFinite(num) && num > maxBytes) {
      throw new Error(`Response Content-Length (${num}) exceeds maxBytes (${maxBytes}).`);
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Streamed payload exceeded maxBytes (${maxBytes}).`);
        }
        chunks.push(buf);
      }
      return Buffer.concat(chunks, total);
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    }
  }

  const ab = await response.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.byteLength > maxBytes) {
    throw new Error(`Buffered payload (${buf.byteLength}) exceeds maxBytes (${maxBytes}).`);
  }
  return buf;
}

/**
 * Fetches an authorized external source payload outside Git after checking
 * rightsStatus, status, allowedHosts, outside-repo destination, and robots.txt.
 */
export async function fetchRegisteredSource({
  sourceId,
  url,
  outDir = DEFAULT_RAW_ROOT,
  registryPath = DEFAULT_REGISTRY_PATH,
  maxBytes = 32 * 1024 * 1024,
  minIntervalMs = 1000,
  timeoutMs = 30000,
  force = false,
  fetchImpl = fetch,
  robotsImpl = robotsPermits,
  nowFn = Date.now,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!sourceId || !url) {
    throw new Error('fetchRegisteredSource requires both sourceId and url.');
  }

  // 1. Validate registry and check rights/status/host allowance
  const registry = loadSourceRegistry(registryPath);
  const perm = isSourceFetchPermitted(registry, sourceId, url);
  if (!perm.ok) {
    throw new Error(`Fetch denied for "${sourceId}": ${perm.reason}`);
  }

  // 2. Fail closed if output directory resolves inside the Git repository
  assertOutsideRepo(outDir, ROOT);

  // 3. Verify robots.txt permission via robotsImpl
  const robotsAllowed = await robotsImpl(url, { fetchImpl });
  if (!robotsAllowed) {
    throw new Error(`robots.txt does not permit fetching ${url} (source="${sourceId}").`);
  }

  // 4. Enforce per-host polite rate limit
  const host = new URL(url).hostname.toLowerCase();
  const prevMs = lastFetchByHost.get(host);
  if (Number.isFinite(prevMs) && minIntervalMs > 0) {
    const elapsed = nowFn() - prevMs;
    if (elapsed < minIntervalMs) {
      await sleepImpl(minIntervalMs - elapsed);
    }
  }
  lastFetchByHost.set(host, nowFn());

  // 5. Load prior manifest entry for conditional caching
  const sourceDir = path.join(path.resolve(outDir), sourceId);
  const manifestPath = path.join(sourceDir, 'manifest.json');
  const existingManifest = readManifest(manifestPath);
  const prior = existingManifest?.entries?.[url]
    || (existingManifest?.url === url ? existingManifest : null);

  const headers = {
    'User-Agent': USER_AGENT,
    Accept: 'application/json,application/xml,text/csv,application/pdf,text/html;q=0.9,*/*;q=0.8',
  };
  if (!force && prior?.filePath && fs.existsSync(prior.filePath)) {
    if (prior.etag) headers['If-None-Match'] = prior.etag;
    if (prior.lastModified) headers['If-Modified-Since'] = prior.lastModified;
  }

  // 6. Execute fetch with redirect: 'error'
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    lastFetchByHost.set(host, nowFn());
  }

  const retrievedAt = new Date(nowFn()).toISOString();

  if (response.status === 304) {
    if (!prior?.filePath || !fs.existsSync(prior.filePath)) {
      throw new Error(`HTTP 304 Not Modified returned for ${url} but cached file is missing.`);
    }
    const updatedEntry = {
      ...prior,
      status: 304,
      etag: response.headers?.get?.('etag') || prior.etag || null,
      lastModified: response.headers?.get?.('last-modified') || prior.lastModified || null,
      lastCheckedAt: retrievedAt,
    };
    const nextManifest = {
      sourceId,
      latestUrl: url,
      updatedAt: retrievedAt,
      entries: {
        ...(existingManifest?.entries || {}),
        [url]: updatedEntry,
      },
    };
    writeFileAtomic(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`);
    return {
      ok: true,
      sourceId,
      url,
      status: 304,
      notModified: true,
      sha256: updatedEntry.sha256,
      bytes: updatedEntry.bytes,
      filePath: updatedEntry.filePath,
      retrievedAt,
      licence: perm.source.licence,
      rightsStatus: perm.source.rightsStatus,
    };
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url} for source "${sourceId}".`);
  }

  const payload = await readBoundedResponseBytes(response, maxBytes);
  const sha256 = crypto.createHash('sha256').update(payload).digest('hex');
  const contentType = response.headers?.get?.('content-type') || '';
  const urlKey = crypto.createHash('sha256').update(url).digest('hex').slice(0, 12);
  const ext = inferExtension(url, contentType);
  const filePath = path.join(sourceDir, `${urlKey}${ext}`);
  writeFileAtomic(filePath, payload);

  const entry = {
    sourceId,
    url,
    status: response.status,
    contentType: contentType || null,
    etag: response.headers?.get?.('etag') || null,
    lastModified: response.headers?.get?.('last-modified') || null,
    sha256,
    bytes: payload.byteLength,
    filePath,
    retrievedAt,
    lastCheckedAt: retrievedAt,
    licence: perm.source.licence,
    rightsStatus: perm.source.rightsStatus,
  };

  const nextManifest = {
    sourceId,
    latestUrl: url,
    updatedAt: retrievedAt,
    entries: {
      ...(existingManifest?.entries || {}),
      [url]: entry,
    },
  };
  writeFileAtomic(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`);

  return {
    ok: true,
    sourceId,
    url,
    status: response.status,
    notModified: false,
    sha256,
    bytes: payload.byteLength,
    filePath,
    retrievedAt,
    licence: perm.source.licence,
    rightsStatus: perm.source.rightsStatus,
  };
}

function parseCliArgs(argv) {
  const out = { force: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') out.sourceId = argv[++i];
    else if (arg === '--url') out.url = argv[++i];
    else if (arg === '--out-dir') out.outDir = argv[++i];
    else if (arg === '--registry') out.registryPath = argv[++i];
    else if (arg === '--max-bytes') out.maxBytes = Number(argv[++i]);
    else if (arg === '--force') out.force = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.sourceId || !args.url) {
    console.log('Usage: node scripts/enrich/fetch.mjs --source <sourceId> --url <httpsUrl> [--out-dir <dir>] [--force]');
    process.exit(args.help ? 0 : 1);
  }
  fetchRegisteredSource({
    sourceId: args.sourceId,
    url: args.url,
    outDir: args.outDir || DEFAULT_RAW_ROOT,
    registryPath: args.registryPath || DEFAULT_REGISTRY_PATH,
    maxBytes: Number.isFinite(args.maxBytes) ? args.maxBytes : undefined,
    force: args.force,
  })
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
