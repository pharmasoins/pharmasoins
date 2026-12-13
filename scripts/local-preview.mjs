// Local-only adapter for the reviewed HTTPS build. Never import this from Pages or Workers.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildPages, CSP, TABLEAU_CSP } from './build-pages.mjs';
import { consultationWorker, origin as apex } from '../test/helpers/consultation-handoff.mjs';
import { fixtureOtp } from '../cloudflare/worker/consultation-phone.mjs';
import { startRelay } from '../test/helpers/cloudflare-relay.mjs';
import { onRequest as pagesProxy } from '../functions/relay/v1/[[path]].js';
import { onRequest as pagesStatus } from '../functions/status.js';
import { onRequest as pagesMcp } from '../functions/mcp.js';
import { onRequest as pagesDonateCheckout } from '../functions/api/donate/checkout.js';
import { onRequest as pagesEmailReceipt } from '../functions/api/email-receipt.js';
import { onRequest as pagesFeedback } from '../functions/api/feedback.js';
import { onRequest as pagesDirectLink } from '../functions/api/direct-link.js';
import { onRequest as pagesAiQuestions } from '../functions/api/ai/questions.js';
import { onRequest as pagesAiAnalyze } from '../functions/api/ai/analyze.js';
import { onRequest as pagesAiAssist } from '../functions/api/ai/assist.js';
import { onRequest as pagesAiTranslate } from '../functions/api/ai/translate.js';
import { onRequest as pagesAiStatus } from '../functions/api/ai/status.js';
import { onRequest as pagesAiTest } from '../functions/api/ai/test.js';
import { onRequest as pagesPlacesSearch } from '../functions/api/places/search.js';
import { onRequest as pagesPlacesDetail } from '../functions/api/places/detail.js';
import { onRequest as pagesShortLink } from '../functions/p/[id].js';
import { decodeTelnyxPublicKey, onRequest as pagesTelnyxFaxWebhook } from '../functions/api/telnyx/fax-webhook.js';
import { qrMatrix } from '../clinical/qr.mjs';
import { purgeConsultations } from '../cloudflare/worker/consultation-handoff.mjs';

function parseCliArgs(argv) {
  let index = 0;
  let action = 'start';
  if (argv[0] && !argv[0].startsWith('-')) {
    action = argv[0];
    index = 1;
  }
  let port = null;
  let lanHost = null;
  let replace = false;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '--port') {
      const raw = argv[index + 1];
      const parsed = Number(raw);
      if (!raw || !/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
        throw new Error('Use --port followed by an integer between 1024 and 65535.');
      }
      port = parsed;
      index += 2;
    } else if (arg === '--lan-host') {
      const host = argv[index + 1];
      if (!host || host.startsWith('-')) {
        throw new Error('Use --lan-host followed by a private IPv4 address.');
      }
      lanHost = host;
      index += 2;
    } else if (arg === '--replace') {
      replace = true;
      index += 1;
    } else {
      throw new Error(`Unknown option or argument: ${arg}`);
    }
  }
  return { action, port, lanHost, replace };
}

const cli = parseCliArgs(process.argv.slice(2));
const HOST = '127.0.0.1';
const PORT = cli.port ?? Number(process.env.LOCAL_PREVIEW_PORT || 8788);
const LAN_PORT = Number(process.env.LOCAL_PREVIEW_LAN_PORT || 8789);
const ORIGIN = `http://${HOST}:${PORT}`;
const root = path.resolve(import.meta.dirname, '..');
const data = path.join(root, 'data');
const controlFile = path.join(data, 'loopback-preview-' + PORT + '.json');
const log = path.join(data, 'loopback-preview-' + PORT + '.log');
const controlPath = '/__local-preview';
const LEGACY_REDIRECTS = Object.freeze({
  '/intake': '/formulaire',
  '/intake.html': '/formulaire',
  '/register': '/inscription',
  '/register.html': '/inscription',
  '/staff': '/equipe',
  '/staff.html': '/equipe',
  '/invite': '/invitation',
  '/invite.html': '/invitation',
  '/soutenir': '/don',
  '/soutenir.html': '/don',
  '/comment': '/documents',
  '/comment.html': '/documents',
  '/feedback': '/commentaires',
  '/feedback.html': '/commentaires',
  '/avis': '/commentaires',
  '/avis.html': '/commentaires',
});
const secret = () => randomBytes(32).toString('hex');

// Optional local secrets (Google Places, Resend) can live in .env or .dev.vars; both stay untracked.
// Reading is best effort, never overrides an explicit process env, never prints a value.
// AI inference is server-side Vertex AI Montréal only; no provider credential is ever printed.
function loadLocalEnv(rootDir) {
  for (const name of ['.env', '.dev.vars']) {
    let text;
    try { text = fs.readFileSync(path.join(rootDir, name), 'utf8'); } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, key, rest] = match;
      let value = rest.trim();
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) value = value.slice(1, -1);
      else value = value.replace(/\s+#.*$/, '').trim();
      if (process.env[key] === undefined) process.env[key] = value;
    }
  }
}

const contentTypes = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png',
};
const security = {
  'content-security-policy': CSP, 'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
};

// Only /tableau and /tableau.html may reach a self-hosted OpenAI-compatible endpoint directly.
const TABLEAU_PATHS = new Set(['/tableau', '/tableau.html']);

function securityFor(pathname) {
  return TABLEAU_PATHS.has(pathname) ? { ...security, 'content-security-policy': TABLEAU_CSP } : security;
}

// Built relay modules served straight from the generated dist/; the source is only used when a
// stale dist/ predates the module, so these never fall through to the relay API proxy.
const RELAY_MODULE_SOURCES = Object.freeze({
  '/relay/v1/privacy-pipeline.js': path.join(root, 'clinical/shared/privacy-pipeline.mjs'),
  '/relay/v1/self-hosted-openai-provider.js': path.join(root, 'clinical/shared/self-hosted-openai-provider.mjs'),
});

async function control(action) {
  try {
    const { token } = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
    return await fetch(ORIGIN + controlPath + '/' + action, {
      method: 'POST', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(5000),
    });
  } catch {
    return null;
  }
}

async function start({ replace = false } = {}) {
  if (replace && (await control('health'))?.ok) await control('stop');
  else if ((await control('health'))?.ok) return console.log(ORIGIN + '/');
  fs.mkdirSync(data, { recursive: true });
  const output = fs.openSync(log, 'w');
  const args = [fileURLToPath(import.meta.url), 'serve', '--port', String(PORT)];
  if (replace) args.push('--replace');
  const child = spawn(process.execPath, args, {
    cwd: root, detached: true, windowsHide: true, stdio: ['ignore', output, output],
  });
  fs.closeSync(output);
  child.unref();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await control('health'))?.ok) return console.log(ORIGIN + '/');
    if (child.exitCode !== null) break;
    await delay(100);
  }
  throw new Error('Preview did not start. See data/loopback-preview.log.');
}

function maxBodyBytesForPath(pathname) {
  if (pathname === '/api/ai/analyze' || pathname === '/api/ai/assist'
    || pathname === '/relay/v1/handoff/pharmacy-ai-analyze' || pathname === '/relay/v1/handoff/pharmacy-ai-assist') {
    return 4 * 1024 * 1024;
  }
  return 512 * 1024;
}

async function bodyOf(request, maxBytes = 512 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('request-too-large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function logOtp(result, derivationKey) {
  try {
    const body = await result.json();
    if (!body?.challenge) return;
    if (body?.provider === 'telnyx-verify' || body?.simulated === false) {
      console.log(`Live Telnyx Verify OTP requested (${body.channel || 'voice'})`);
      return;
    }
    const code = await fixtureOtp(derivationKey, body.challenge);
    const line = `${new Date().toISOString()} ${body.phone ?? ''} challenge=${body.challenge.slice(0, 8)} code=${code}\n`;
    console.log(`Local simulated OTP for ${body.phone ?? 'pharmacy'}: ${code}`);
    fs.appendFileSync(path.join(root, '.local-preview-otp.log'), line);
  } catch { /* logging is best effort and never served */ }
}

// Simulated transactional email is appended to a local file so the flow can be inspected without a
// live Resend account. Only a timestamp and the route are recorded: no recipient, subject or body.
const EMAIL_LOG_PATHS = new Set([
  '/relay/v1/handoff/email-receipt',
  '/relay/v1/handoff/pharmacy-case-email-summary',
  '/relay/v1/handoff/pharmacy-password-reset-request',
  '/relay/v1/handoff/pharmacy-signup-email',
  '/relay/v1/handoff/pharmacy-send-direct-link',
]);

async function logSimulatedEmail(result, pathname) {
  try {
    const body = await result.json();
    if (body?.simulated !== true) return;
    fs.appendFileSync(path.join(root, '.local-preview-email.log'), `${new Date().toISOString()} ${pathname} simulated=true\n`);
  } catch { /* logging is best effort and never served */ }
}

// Preview receipts are rewritten to the origin the founder is using, including the LAN host.
const RECEIPT_PATH = /^\/relay\/v1\/handoff\/(requests|replace|edit|renew|followup|patient)$/;

async function send(response, result, method, rewriteReceipt = false, receiptOrigin = ORIGIN) {
  const headers = Object.fromEntries(result.headers);
  if (!headers['content-security-policy']) {
    headers['content-security-policy'] = "default-src 'none'; frame-ancestors 'none'";
  }
  delete headers['content-length'];
  const cookies = result.headers.getSetCookie();
  if (cookies.length) headers['set-cookie'] = cookies;
  if (method === 'HEAD' || result.body === null) return response.writeHead(result.status, headers).end();
  if (rewriteReceipt && result.ok) {
    const receipt = await result.json();
    if (receipt.url) {
      const reference = new URL(receipt.url);
      receipt.url = receiptOrigin + reference.pathname + reference.hash;
      receipt.matrix = qrMatrix(receipt.url).rows;
    }
    if (receipt.qr?.url) {
      const reference = new URL(receipt.qr.url);
      receipt.qr.url = receiptOrigin + reference.pathname + reference.hash;
      receipt.qr.matrix = qrMatrix(receipt.qr.url).rows;
    }
    return response.writeHead(result.status, headers).end(JSON.stringify(receipt));
  }
  response.writeHead(result.status, headers).end(Buffer.from(await result.arrayBuffer()));
}

function lanOptions(host) {
  if (!isIPv4(host) || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host)) {
    throw new Error('--lan-host must be a private IPv4 address assigned to this computer.');
  }
  const name = 'preview-lan-' + host;
  const instance = LAN_PORT === 8789 ? name : name + '-' + LAN_PORT;
  const runtime = path.resolve(process.env.LOCAL_PREVIEW_TLS_DIR || data);
  return {
    origin: 'https://' + host + ':' + LAN_PORT,
    cert: path.join(runtime, name + '.crt'),
    key: path.join(runtime, name + '.key'),
    control: path.join(runtime, instance + '.json'),
    log: path.join(runtime, instance + '.log'),
  };
}

function lanControl(lan, action) {
  return new Promise((resolve) => {
    try {
      const { token } = JSON.parse(fs.readFileSync(lan.control, 'utf8'));
      const request = https.request(lan.origin + controlPath + '/' + action, {
        method: 'POST', ca: fs.readFileSync(lan.cert), headers: { authorization: 'Bearer ' + token }, timeout: 1000,
      }, (response) => { response.resume(); resolve(response.statusCode === 200); });
      request.on('timeout', () => request.destroy());
      request.on('error', () => resolve(false));
      request.end();
    } catch {
      resolve(false);
    }
  });
}

async function startLan(host) {
  const lan = lanOptions(host);
  await start();
  if (await lanControl(lan, 'health')) return console.log(lan.origin + '/');
  fs.accessSync(lan.cert, fs.constants.R_OK);
  fs.accessSync(lan.key, fs.constants.R_OK);
  const output = fs.openSync(lan.log, 'w');
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'serve-lan', '--port', String(PORT), '--lan-host', host], {
    cwd: root, detached: true, windowsHide: true, stdio: ['ignore', output, output],
  });
  fs.closeSync(output);
  child.unref();
  for (let attempt = 0; attempt < 35; attempt += 1) {
    if (await lanControl(lan, 'health')) return console.log(lan.origin + '/');
    if (child.exitCode !== null) break;
    await delay(100);
  }
  throw new Error('LAN preview did not start. See ' + lan.log);
}

async function serveLan(host) {
  const lan = lanOptions(host);
  const token = secret();
  const server = https.createServer({ cert: fs.readFileSync(lan.cert), key: fs.readFileSync(lan.key) }, async (request, response) => {
    try {
      const url = new URL(request.url, lan.origin);
      if (url.origin !== lan.origin || request.headers.host !== url.host || !request.url.startsWith('/')) {
        return response.writeHead(403, security).end();
      }
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith(controlPath + '/')) {
        if (request.method !== 'POST' || request.headers.authorization !== 'Bearer ' + token) {
          return response.writeHead(404, security).end();
        }
        if (pathname === controlPath + '/stop') {
          response.writeHead(200, { ...security, connection: 'close' }).end();
          server.close();
          fs.rmSync(lan.control, { force: true });
          return;
        }
        return response.writeHead(pathname === controlPath + '/health' ? 200 : 404, security).end();
      }
      const write = !['GET', 'HEAD'].includes(request.method);
      if (write && request.headers.origin !== lan.origin) return response.writeHead(403, security).end();
      const headers = new Headers();
      for (const name of ['content-type', 'cookie', 'sec-fetch-site']) {
        if (request.headers[name]) headers.set(name, request.headers[name]);
      }
      if (pathname.startsWith('/api/ai/') || /^\/relay\/v1\/handoff\/pharmacy-ai-/.test(pathname)) {
        // Non-secret AI hints only: provider keys and credentials never leave the browser host.
        for (const aiHdr of ['x-ps-ai-reasoning', 'x-ps-images-cropped']) {
          if (request.headers[aiHdr]) headers.set(aiHdr, request.headers[aiHdr]);
        }
      }
      if (write) headers.set('origin', ORIGIN);
      const result = await fetch(ORIGIN + url.pathname + url.search, {
        method: request.method, headers, body: write ? await bodyOf(request, maxBodyBytesForPath(pathname)) : undefined, redirect: 'manual',
      });
      const receipt = RECEIPT_PATH.test(pathname);
      await send(response, result, request.method, receipt, lan.origin);
    } catch {
      if (!response.headersSent) response.writeHead(502, security);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(LAN_PORT, host, resolve);
  });
  fs.writeFileSync(lan.control, JSON.stringify({ token }));
  console.log('Serving the local Pages build at ' + lan.origin + '/');
}

function relayBinding(mf) {
  return { fetch: async (request) => mf.dispatchFetch(request.url, {
    method: request.method, headers: Object.fromEntries(request.headers),
    body: request.body ? await request.arrayBuffer() : undefined,
  }) };
}

async function serve({ replace = false } = {}) {
  if (replace && (await control('health'))?.ok) await control('stop');
  loadLocalEnv(root);
  const out = buildPages();
  const consultation = await consultationWorker();
  const relay = await startRelay({ PUBLIC_ORIGIN: apex, OPERATOR_TOKEN: null, REGISTRATION_REQUESTS_MODE: null, FIXTURE_WRITE_KEY: null });
  const derivationKey = secret();
  const placesKey = process.env.GOOGLE_PLACES_API_KEY || '';
  const placesStub = process.env.LOCAL_PREVIEW_PLACES_STUB === '1' || !placesKey;
  const resendKey = process.env.RESEND_API_KEY || '';
  const resendFrom = process.env.RESEND_FROM || '';
  const telnyxKey = process.env.TELNYX_API_KEY || '';
  const telnyxFrom = process.env.TELNYX_FROM || '';
  const telnyxProfileId = process.env.TELNYX_MESSAGING_PROFILE_ID || '';
  const telnyxVerifyProfileId = process.env.TELNYX_VERIFY_PROFILE_ID || '';
  const telnyxFaxAppId = process.env.TELNYX_FAX_APP_ID || '';
  const telnyxPublicKey = process.env.TELNYX_PUBLIC_KEY || '';
  const telnyxWebhookEnv = {
    TELNYX_PUBLIC_KEY: telnyxPublicKey,
    TELNYX_FAX_APP_ID: telnyxFaxAppId,
  };
  const placesEnv = {
    GOOGLE_PLACES_API_KEY: placesKey,
    PLACES_STUB: placesStub ? '1' : '',
  };
  const aiEnv = {
    AI_DEFAULT_PROVIDER: process.env.AI_DEFAULT_PROVIDER || '',
    AI_FALLBACK_PROVIDER: process.env.AI_FALLBACK_PROVIDER || '',
    BEDROCK_REGION: process.env.BEDROCK_REGION || '',
    BEDROCK_MODEL_ID: process.env.BEDROCK_MODEL_ID || '',
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || '',
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || '',
    VERTEX_REGION: process.env.VERTEX_REGION || '',
    VERTEX_PROJECT_ID: process.env.VERTEX_PROJECT_ID || '',
    VERTEX_MODEL_ID: process.env.VERTEX_MODEL_ID || '',
    AI_ROUTING_MODE: process.env.AI_ROUTING_MODE || '',
    GCP_CLIENT_EMAIL: process.env.GCP_CLIENT_EMAIL || '',
    GCP_PRIVATE_KEY: process.env.GCP_PRIVATE_KEY || '',
    ALLOW_MANAGED_VISION: process.env.ALLOW_MANAGED_VISION || '',
    MCP_ORIGIN: process.env.MCP_ORIGIN || '',
    PHARMASOINS_MCP_ORIGIN: process.env.PHARMASOINS_MCP_ORIGIN || '',
    AIPHARM_READER_TOKEN: process.env.AIPHARM_READER_TOKEN || '',
    DKG_API_URL: process.env.DKG_API_URL || '',
    DKG_API_TOKEN: process.env.DKG_API_TOKEN || '',
    PHARMASOINS_DKG_GRAPH_ID: process.env.PHARMASOINS_DKG_GRAPH_ID || '',
  };
  const donateEnv = {
    PUBLIC_ORIGIN: ORIGIN,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY || '',
    STRIPE_DONATE_ONE_TIME_LINK: process.env.STRIPE_DONATE_ONE_TIME_LINK || '',
    STRIPE_DONATE_MONTHLY_5: process.env.STRIPE_DONATE_MONTHLY_5 || '',
    STRIPE_DONATE_MONTHLY_10: process.env.STRIPE_DONATE_MONTHLY_10 || '',
    STRIPE_DONATE_MONTHLY_25: process.env.STRIPE_DONATE_MONTHLY_25 || '',
    STRIPE_DONATE_MONTHLY_50: process.env.STRIPE_DONATE_MONTHLY_50 || '',
  };
  await consultation.set({
    CONSULTATION_DERIVATION_KEY: derivationKey, CONSULTATION_ENCRYPTION_KEY: secret(),
    CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
    PLACES_STUB: placesStub ? '1' : '',
    GOOGLE_PLACES_API_KEY: placesKey,
    RESEND_API_KEY: resendKey,
    RESEND_FROM: resendFrom,
    RESEND_CONTACT_FROM: process.env.RESEND_CONTACT_FROM || '',
    TELNYX_API_KEY: telnyxKey,
    TELNYX_FROM: telnyxFrom,
    TELNYX_MESSAGING_PROFILE_ID: telnyxProfileId,
    TELNYX_VERIFY_PROFILE_ID: telnyxVerifyProfileId,
    CONSULTATION_FIXTURE_DRAFT_MINUTES: process.env.LOCAL_PREVIEW_DRAFT_MINUTES || '2880',
    CONSULTATION_FIXTURE_CASE_MINUTES: process.env.LOCAL_PREVIEW_CASE_MINUTES || '10080',
    CONSULTATION_FIXTURE_RECOVERY_MINUTES: process.env.LOCAL_PREVIEW_RECOVERY_MINUTES || '15',
    LOCAL_PREVIEW_DEMO_PHONES: process.env.LOCAL_PREVIEW_DEMO_PHONES || '',
    CONSULTATION_EXPIRES_AT: new Date(Date.now() + 2 * 24 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    AI_DEFAULT_PROVIDER: aiEnv.AI_DEFAULT_PROVIDER,
    AI_FALLBACK_PROVIDER: aiEnv.AI_FALLBACK_PROVIDER,
    BEDROCK_REGION: aiEnv.BEDROCK_REGION,
    BEDROCK_MODEL_ID: aiEnv.BEDROCK_MODEL_ID,
    AWS_ACCESS_KEY_ID: aiEnv.AWS_ACCESS_KEY_ID,
    AWS_SECRET_ACCESS_KEY: aiEnv.AWS_SECRET_ACCESS_KEY,
    VERTEX_REGION: aiEnv.VERTEX_REGION,
    VERTEX_PROJECT_ID: aiEnv.VERTEX_PROJECT_ID,
    VERTEX_MODEL_ID: aiEnv.VERTEX_MODEL_ID,
    GCP_CLIENT_EMAIL: aiEnv.GCP_CLIENT_EMAIL,
    GCP_PRIVATE_KEY: aiEnv.GCP_PRIVATE_KEY,
    ALLOW_MANAGED_VISION: aiEnv.ALLOW_MANAGED_VISION,
    AI_ROUTING_MODE: aiEnv.AI_ROUTING_MODE,
  });
  console.log(placesStub ? 'Places: local stub (set GOOGLE_PLACES_API_KEY to test live lookup)' : 'Places: live (Google Places key loaded)');
  console.log(resendKey.trim().length >= 10 ? 'Email: live (Resend key loaded)' : 'Email: simulated (set RESEND_API_KEY and optional RESEND_FROM for live mail)');
  console.log(telnyxKey.trim().length >= 10 && (telnyxFrom.trim() || telnyxProfileId.trim())
    ? 'SMS: live (Telnyx key loaded)'
    : 'SMS: simulated (set TELNYX_API_KEY and TELNYX_FROM or TELNYX_MESSAGING_PROFILE_ID for live SMS)');
  console.log(telnyxKey.trim().length >= 10 && telnyxVerifyProfileId.trim().length > 0
    ? 'Verify: live (Telnyx Verify profile loaded)'
    : 'Verify: simulated (set TELNYX_API_KEY and TELNYX_VERIFY_PROFILE_ID for live phone OTPs)');
  console.log(decodeTelnyxPublicKey(telnyxPublicKey)
    ? 'Fax webhook: ready (Telnyx public key loaded)'
    : 'Fax webhook: disabled (set TELNYX_PUBLIC_KEY to verify Telnyx fax webhooks)');
  const bedrockConfigured = Boolean(
    aiEnv.AWS_ACCESS_KEY_ID.trim() && aiEnv.AWS_SECRET_ACCESS_KEY.trim(),
  );
  const vertexConfigured = Boolean(
    aiEnv.VERTEX_PROJECT_ID.trim() && aiEnv.GCP_CLIENT_EMAIL.trim() && aiEnv.GCP_PRIVATE_KEY.trim(),
  );
  if (bedrockConfigured && vertexConfigured) {
    console.log(`AI: live AWS Bedrock Canada (${aiEnv.BEDROCK_MODEL_ID || 'ca.amazon.nova-lite-v1:0'}, ca-central-1) + Vertex AI Montréal fallback (${aiEnv.VERTEX_MODEL_ID || 'gemini-3.8-flash'})`);
  } else if (bedrockConfigured) {
    console.log(`AI: live AWS Bedrock Canada (${aiEnv.BEDROCK_MODEL_ID || 'ca.amazon.nova-lite-v1:0'}, ca-central-1)`);
  } else if (vertexConfigured) {
    console.log(`AI: live Vertex AI Montréal fallback (${aiEnv.VERTEX_MODEL_ID || 'gemini-3.8-flash'}, northamerica-northeast1)`);
  } else {
    console.log('AI: local deterministic protocols (set AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY for Bedrock Canada, or Vertex AI Montréal vars)');
  }
  console.log(
    donateEnv.STRIPE_SECRET_KEY.trim().length >= 10
      ? 'Stripe: checkout API (secret key loaded)'
      : (donateEnv.STRIPE_DONATE_ONE_TIME_LINK || donateEnv.STRIPE_DONATE_MONTHLY_5 || donateEnv.STRIPE_DONATE_MONTHLY_10 || donateEnv.STRIPE_DONATE_MONTHLY_25 || donateEnv.STRIPE_DONATE_MONTHLY_50)
        ? 'Stripe: static payment links'
        : 'Stripe: not configured (set STRIPE_SECRET_KEY or STRIPE_DONATE_* links)',
  );
  const cleanup = setInterval(() => {
    void purgeConsultations({
      CONSULTATION_DB: consultation.db, CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
    }).catch(() => console.error('Local consultation cleanup could not run.'));
  }, 5 * 60_000);
  cleanup.unref();
  const env = { CONSULTATION: relayBinding(consultation.mf), RELAY: relayBinding(relay.mf) };
  const token = secret();
  const server = http.createServer(async (request, response) => {
    try {
      if (request.socket.remoteAddress !== HOST || request.headers.host !== HOST + ':' + PORT || !request.url.startsWith('/')) {
        return response.writeHead(403, security).end();
      }
      const url = new URL(request.url, ORIGIN);
      if (url.origin !== ORIGIN) return response.writeHead(403, security).end();
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.startsWith(controlPath + '/')) {
        if (request.method !== 'POST' || request.headers.authorization !== 'Bearer ' + token) {
          return response.writeHead(404, security).end();
        }
        const action = pathname.slice(controlPath.length + 1);
        if (action === 'reload') buildPages();
        if (action === 'stop') {
          response.writeHead(200, { ...security, connection: 'close' }).end('stopped', () => {
            void shutdown(0);
          });
          return;
        }
        return response.writeHead(['reload', 'health'].includes(action) ? 200 : 404, security).end();
      }
      const write = !['GET', 'HEAD'].includes(request.method);
      if (pathname === '/api/telnyx/fax-webhook') {
        const webhookHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') {
            webhookHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
          }
        }
        const webhookRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: webhookHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        return await send(response, await pagesTelnyxFaxWebhook({ request: webhookRequest, env: telnyxWebhookEnv }), request.method);
      }
      if (write && request.headers.origin !== ORIGIN) return response.writeHead(403, security).end();
      if (!write && Object.hasOwn(LEGACY_REDIRECTS, pathname)) {
        return response.writeHead(308, { ...security, 'cache-control': 'no-store', location: LEGACY_REDIRECTS[pathname] + url.search }).end();
      }
      let asset = pathname === '/' ? '/index.html' : pathname.replace(/\/+$/, '');
      if (!path.posix.extname(asset)) asset += '.html';
      if (asset.includes('\\') || asset.includes('\0') || /^\/_/.test(asset)) return response.writeHead(404, security).end();
      const file = path.resolve(out, '.' + asset);
      if (!file.startsWith(out + path.sep)) return response.writeHead(404, security).end();
      if (!write && fs.existsSync(file) && fs.statSync(file).isFile()) {
        if (url.pathname.endsWith('.html')) {
          const clean = url.pathname === '/index.html' ? '/' : url.pathname.slice(0, -5);
          return response.writeHead(308, { ...securityFor(pathname), 'cache-control': 'no-store', location: clean + url.search }).end();
        }
        const headers = { ...securityFor(pathname), 'content-type': (contentTypes[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' };
        if (path.extname(file) === '.html') headers['cache-control'] = 'no-store';
        if (url.pathname === '/remise' || url.pathname === '/remise.html') headers['x-robots-tag'] = 'noindex';
        return response.writeHead(200, headers).end(request.method === 'HEAD' ? undefined : fs.readFileSync(file));
      }
      const moduleSource = !write ? RELAY_MODULE_SOURCES[pathname] : null;
      if (moduleSource && fs.existsSync(moduleSource)) {
        return response.writeHead(200, {
          ...securityFor(pathname), 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache',
        }).end(request.method === 'HEAD' ? undefined : fs.readFileSync(moduleSource));
      }

      if (!write && /^\/p\/([^/]+)$/.test(pathname)) {
        const shortMatch = /^\/p\/([^/]+)$/.exec(pathname);
        const shortReq = new Request(ORIGIN + url.pathname + url.search, { method: request.method });
        return await send(response, await pagesShortLink({ request: shortReq, params: { id: decodeURIComponent(shortMatch[1]) } }), request.method);
      }
      if (pathname === '/api/donate/checkout') {
        const donateHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') donateHeaders.set(name, value);
        }
        const donateRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: donateHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        return await send(response, await pagesDonateCheckout({ request: donateRequest, env: donateEnv }), request.method);
      }
      if (pathname === '/api/email-receipt') {
        const emailHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') emailHeaders.set(name, value);
        }
        const emailRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: emailHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        const emailEnv = {
          RESEND_API_KEY: resendKey,
          RESEND_FROM: resendFrom,
          RESEND_RECEIPT_FROM: process.env.RESEND_RECEIPT_FROM || '',
          CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
        };
        return await send(response, await pagesEmailReceipt({ request: emailRequest, env: emailEnv }), request.method);
      }
      if (pathname === '/api/feedback') {
        const feedbackHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') {
            feedbackHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
          }
        }
        const feedbackRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: feedbackHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        const feedbackEnv = {
          RESEND_API_KEY: resendKey,
          FEEDBACK_TO_EMAIL: process.env.FEEDBACK_TO_EMAIL || '',
          RESEND_FEEDBACK_FROM: process.env.RESEND_FEEDBACK_FROM || '',
          RESEND_FROM: resendFrom,
          RESEND_CONTACT_FROM: process.env.RESEND_CONTACT_FROM || '',
          CONSULTATION_PHARMACY_MODE: resendKey.trim().length >= 10 ? '' : 'isolated-fixtures',
        };
        const result = await pagesFeedback({ request: feedbackRequest, env: feedbackEnv });
        if (request.method === 'POST' && result.ok) {
          await logSimulatedEmail(result.clone(), pathname);
        }
        return await send(response, result, request.method);
      }
      if (pathname === '/api/direct-link') {
        const directHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') {
            directHeaders.set(name, Array.isArray(value) ? value.join(', ') : value);
          }
        }
        const directRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: directHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        const directEnv = {
          RESEND_API_KEY: resendKey,
          RESEND_FROM: resendFrom,
          RESEND_RECEIPT_FROM: process.env.RESEND_RECEIPT_FROM || '',
          TELNYX_API_KEY: telnyxKey,
          TELNYX_FROM: telnyxFrom,
          TELNYX_MESSAGING_PROFILE_ID: telnyxProfileId,
          CONSULTATION_PHARMACY_MODE: 'isolated-fixtures',
        };
        const result = await pagesDirectLink({ request: directRequest, env: directEnv });
        if (request.method === 'POST' && result.ok) {
          await logSimulatedEmail(result.clone(), pathname);
        }
        return await send(response, result, request.method);
      }
      if (pathname === '/api/ai/questions' || pathname === '/api/ai/analyze' || pathname === '/api/ai/assist'
        || pathname === '/api/ai/translate' || pathname === '/api/ai/status' || pathname === '/api/ai/test') {
        const aiHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') aiHeaders.set(name, value);
        }
        const aiRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: aiHeaders,
          body: write ? await bodyOf(request, maxBodyBytesForPath(pathname)) : undefined,
        });
        const aiHandler = pathname === '/api/ai/questions'
          ? pagesAiQuestions
          : pathname === '/api/ai/assist'
            ? pagesAiAssist
            : pathname === '/api/ai/translate'
              ? pagesAiTranslate
              : pathname === '/api/ai/status'
                ? pagesAiStatus
                : pathname === '/api/ai/test'
                  ? pagesAiTest
                  : pagesAiAnalyze;
        return await send(response, await aiHandler({ request: aiRequest, env: aiEnv }), request.method);
      }
      if (pathname === '/api/places/search' || pathname === '/api/places/detail') {
        const placesHeaders = new Headers();
        for (const [name, value] of Object.entries(request.headers)) {
          if (value !== undefined && name !== 'host') placesHeaders.set(name, value);
        }
        const placesRequest = new Request(ORIGIN + url.pathname + url.search, {
          method: request.method,
          headers: placesHeaders,
          body: write ? await bodyOf(request) : undefined,
        });
        const placesHandler = pathname === '/api/places/detail' ? pagesPlacesDetail : pagesPlacesSearch;
        return await send(response, await placesHandler({ request: placesRequest, env: placesEnv }), request.method);
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(request.headers)) {
        if (value !== undefined && name !== 'host') headers.set(name, value);
      }
      if (headers.get('origin') === ORIGIN) headers.set('origin', apex);
      const upstreamRequest = new Request(apex + url.pathname + url.search, {
        method: request.method, headers, body: write ? await bodyOf(request, maxBodyBytesForPath(pathname)) : undefined,
      });
      if (pathname.startsWith('/relay/v1/')) {
        const result = await pagesProxy({ request: upstreamRequest, env });
        if (pathname.endsWith('/pharmacy-start')) await logOtp(result.clone(), derivationKey);
        if (EMAIL_LOG_PATHS.has(pathname) && result.ok) await logSimulatedEmail(result.clone(), pathname);
        const receipt = RECEIPT_PATH.test(pathname);
        return await send(response, result, request.method, receipt);
      }
      if (pathname === '/status' || pathname === '/mcp') {
        const handler = pathname === '/status' ? pagesStatus : pagesMcp;
        return await send(response, await handler({ request: upstreamRequest, env: {} }), request.method);
      }
      return response.writeHead(404, security).end();
    } catch {
      if (!response.headersSent) response.writeHead(500, security);
      response.end();
    }
  });
  let closing = false;
  async function shutdown(exitCode = 0) {
    if (closing) return;
    closing = true;
    clearInterval(cleanup);
    if (server.listening) {
      server.close();
      server.closeAllConnections?.();
    }
    fs.rmSync(controlFile, { force: true });
    await Promise.allSettled([consultation.mf.dispose(), relay.mf.dispose()]);
    if (exitCode !== null) process.exit(exitCode);
  }
  process.once('SIGINT', () => void shutdown(0));
  process.once('SIGTERM', () => void shutdown(0));
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await new Promise((resolve, reject) => {
          const onError = (error) => {
            server.off('listening', onListening);
            reject(error);
          };
          const onListening = () => {
            server.off('error', onError);
            resolve();
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen(PORT, HOST);
        });
        break;
      } catch (error) {
        if (!replace || error?.code !== 'EADDRINUSE' || attempt >= 20) throw error;
        await delay(150);
      }
    }
  } catch (error) {
    await shutdown(null);
    throw error;
  }
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(controlFile, JSON.stringify({ token, pid: process.pid }));
  console.log('Serving the local Pages build at ' + ORIGIN + '/');
}

const { action, lanHost, replace } = cli;
if (action === 'start' && lanHost) await startLan(lanHost);
else if (action === 'serve-lan' && lanHost) await serveLan(lanHost);
else if (action === 'stop' && lanHost) {
  if (!await lanControl(lanOptions(lanHost), 'stop')) throw new Error('LAN preview is not running.');
  console.log('LAN preview stopped. Loopback remains running.');
}
else if (lanHost) throw new Error('Use --lan-host only with start or stop.');
else if (action === 'start') await start({ replace });
else if (action === 'serve') await serve({ replace });
else if (action === 'reload' || action === 'stop') {
  if (!(await control(action))?.ok) throw new Error('Local preview is not running.');
  console.log(action === 'reload' ? 'Rebuilt. Refresh ' + ORIGIN + '/' : 'Preview stopped.');
} else throw new Error('Use start, reload, or stop.');
