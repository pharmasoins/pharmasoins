// Automated security, privacy, and local-first invariant self-audit suite.
// Supplements — and does NOT replace — an independent third-party security/privacy review.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CSP, TABLEAU_CSP, buildPages } from '../scripts/build-pages.mjs';
import { readiness } from '../cloudflare/worker/readiness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function walkFiles(dirRel, filterFn = () => true) {
  const results = [];
  const start = path.join(ROOT, dirRel);
  if (!fs.existsSync(start)) return results;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(ROOT, full).replace(/\\/g, '/');
        if (filterFn(rel)) results.push(rel);
      }
    }
  };
  walk(start);
  return results.sort();
}

test('Security Audit 1: Strict CSP, Trusted Types, and response security headers in Pages build', () => {
  assert.match(CSP, /default-src 'none'/);
  assert.match(CSP, /script-src 'self'/);
  assert.match(CSP, /base-uri 'none'/);
  assert.match(CSP, /form-action 'none'/);
  assert.match(CSP, /frame-ancestors 'none'/);
  assert.match(CSP, /require-trusted-types-for 'script'/);
  assert.doesNotMatch(CSP, /unsafe-inline|unsafe-eval|wasm-unsafe-eval/i);

  // Only connect-src widens on /tableau (strictly to CQL direct, verified SMS BYOK providers, and localhost Ollama / LM Studio).
  assert.equal(
    TABLEAU_CSP.replace(
      "connect-src 'self' https://api.pharmasoins.ca https://direct.api.cql.ca https://api.ca.pingram.io https://rest.clicksend.com https://voip.ms https://api.telnyx.com http://localhost:* http://127.0.0.1:*",
      "connect-src 'self' https://api.pharmasoins.ca",
    ),
    CSP,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-audit-dist-'));
  try {
    buildPages({ root: ROOT, outDir: tmpDir });
    const headers = fs.readFileSync(path.join(tmpDir, '_headers'), 'utf8');
    assert.match(headers, /X-Frame-Options:\s*DENY/);
    assert.match(headers, /X-Content-Type-Options:\s*nosniff/);
    assert.match(headers, /Referrer-Policy:\s*no-referrer/);
    assert.match(headers, /Strict-Transport-Security:\s*max-age=31536000/);
    assert.match(headers, /\n\/tableau\n\s+Cache-Control: no-store\n\s+! Content-Security-Policy\n\s+Content-Security-Policy:/);
    // Server-only CQL, SMS adapters, SMTP & legacy Bedrock modules must never be published in static dist/.
    assert.equal(fs.existsSync(path.join(tmpDir, 'relay/v1/cql-provider.js')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'cql-provider.mjs')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'relay/v1/email-smtp.js')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'relay/v1/sms/index.js')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'relay/v1/bedrock-canada-provider.js')), false);
    assert.equal(fs.existsSync(path.join(tmpDir, 'bedrock-canada-provider.mjs')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Security Audit 2: Zero DOM XSS sinks, eval, new Function, or document.write in site and clinical JS', () => {
  const codeFiles = [
    ...walkFiles('site', (f) => f.endsWith('.js') || f.endsWith('.mjs')),
    ...walkFiles('clinical/shared', (f) => f.endsWith('.js') || f.endsWith('.mjs')),
  ];
  assert.ok(codeFiles.length >= 10, 'expected client and shared JS modules');
  const forbidden = /\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML\b|document\.write(?:ln)?\s*\(|\beval\s*\(|new\s+Function\s*\(/;
  for (const rel of codeFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, forbidden, `${rel} must remain free of XSS/dynamic-eval primitives`);
  }
});

test('Security Audit 3: API route origin validation, rate limiting, and zero debug console logs', () => {
  const apiFiles = walkFiles('functions/api', (f) => f.endsWith('.js'));
  assert.ok(apiFiles.length >= 10);

  // Endpoints intentionally accepting GET only, Stripe checkout, or Ed25519-signed Telnyx webhooks:
  const nonBrowserPostRoutes = new Set([
    'functions/api/ai/status.js', // GET only
    'functions/api/usage/public.js', // GET only
    'functions/api/telnyx/fax-webhook.js', // Ed25519 webhook signature + rate limit
  ]);

  for (const rel of apiFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /\bconsole\.(log|info|debug)\s*\(/, `${rel} must not use console.log/info/debug`);

    // Functions delegating directly to handleRemoteVaultRequest enforce origin and rate limits inside remote-vault-core.mjs.
    if (/handleRemoteVaultRequest\s*\(/.test(src)) {
      const coreSrc = fs.readFileSync(path.join(ROOT, 'cloudflare/worker/remote-vault-core.mjs'), 'utf8');
      assert.match(coreSrc, /allowedOrigin|isAllowedOrigin|request\.headers\.get\('origin'\)/);
      assert.match(coreSrc, /takeDurableRateLimit|checkRateLimit/);
      continue;
    }

    const isPostHandler = !nonBrowserPostRoutes.has(rel);
    if (isPostHandler) {
      assert.match(
        src,
        /checkSameOriginPost|originAllowed|isAllowedOrigin|request\.headers\.get\('origin'\)/,
        `${rel} must enforce origin checks on browser mutations`,
      );
    }
    if (rel !== 'functions/api/ai/status.js') {
      assert.match(
        src,
        /takeDurableRateLimit|checkRateLimit|limited\(/,
        `${rel} must enforce rate limiting`,
      );
    }
  }

  const allFunctions = walkFiles('functions', (f) => f.endsWith('.js') || f.endsWith('.mjs'));
  for (const rel of allFunctions) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, /\bconsole\.(log|info|debug)\s*\(/, `${rel} must not log request metadata/payloads`);
  }
});

test('Security Audit 4: Strict cookie flags (__Host-, HttpOnly, SameSite=Strict, Secure)', () => {
  const remoteCore = fs.readFileSync(path.join(ROOT, 'cloudflare/worker/remote-vault-core.mjs'), 'utf8');
  assert.match(remoteCore, /'__Host-ps_remote_vault'/);
  assert.match(remoteCore, /'__Host-ps_remote_device'/);
  assert.match(remoteCore, /HttpOnly;\s*SameSite=Strict;\s*Path=\//);
  assert.match(remoteCore, /url\.protocol === 'https:' \? `\$\{base\}; Secure` : base/);

  const workerIndex = fs.readFileSync(path.join(ROOT, 'cloudflare/worker/index.mjs'), 'utf8');
  assert.match(workerIndex, /ps_demo=\$\{token\}; Path=\/relay\/v1; HttpOnly; SameSite=Strict\$\{secure\}/);
});

test('Security Audit 5: Fail-closed local-first readiness, relay gating, and zero-import vault engine', () => {
  const statusDefault = readiness({});
  assert.equal(statusDefault.realPatientReady, false);
  assert.equal(statusDefault.clinicalReady, false);
  assert.equal(statusDefault.realPatientData, false);

  // Even if flags are supplied in env, readiness must stay fail-closed.
  const statusForced = readiness({ REAL_PATIENT_READY: 'true', REAL_PATIENT_DATA: 'true', CLINICAL_READY: 'true' });
  assert.equal(statusForced.realPatientReady, false);
  assert.deepEqual(statusForced.ignoredReadinessConfiguration, ['REAL_PATIENT_READY', 'REAL_PATIENT_DATA', 'CLINICAL_READY']);

  const relayProxy = fs.readFileSync(path.join(ROOT, 'functions/relay/v1/[[path]].js'), 'utf8');
  assert.match(relayProxy, /CONSULTATION_CLOUD_ENABLED/);
  assert.match(relayProxy, /handoff-disabled/);

  const vaultSrc = fs.readFileSync(path.join(ROOT, 'site/pharmacy-vault.js'), 'utf8');
  assert.doesNotMatch(vaultSrc, /^\s*import\s+[\s\S]*?\s+from\s+/m, 'pharmacy-vault.js must keep zero static ES imports for Node/browser parity');
});

test('Security Audit 6: Repository hygiene — no hardcoded secrets, private keys, or personal paths', () => {
  const checkedFiles = [
    ...walkFiles('site', (f) => !f.endsWith('.png') && !f.endsWith('.jpg') && !f.endsWith('.webp') && !f.endsWith('.svg')),
    ...walkFiles('functions'),
    ...walkFiles('cloudflare'),
    ...walkFiles('clinical/shared'),
    ...walkFiles('docs', (f) => f.endsWith('.md')),
  ];
  const secretOrHostLeak = new RegExp(
    [
      'AKIA[0-9A-Z]{16}',
      'cfat_[A-Za-z0-9_-]{12,}',
      'KEY01[0-9A-Za-z_-]{12,}',
      '-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----',
      '[A-Za-z]:\\\\Users\\\\',
    ].join('|'),
  );
  for (const rel of checkedFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.doesNotMatch(src, secretOrHostLeak, `${rel} must not contain secrets, private keys, or personal workstation paths`);
  }
});
