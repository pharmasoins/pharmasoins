import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildPages, CSP, TABLEAU_CSP } from '../scripts/build-pages.mjs';

function cqlEnv(overrides = {}) {
  return {
    CQL_API_KEY: 'cql-test-key-pages-build',
    CQL_BASE_URL: 'https://direct.api.cql.ca/v1',
    CQL_COMPLEX_MODEL: 'DeepSeek-V4.1-Flash-1214',
    CQL_LIGHT_MODEL: 'DeepSeek-V4.1-Flash-1214',
    ...overrides,
  };
}

// The Pages Functions call the platform `fetch`; swap it to observe/no-op upstream traffic.
function patchGlobalFetch(impl) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return () => { globalThis.fetch = original; };
}

const root = path.join(os.tmpdir(), 'opencode', `pages-build-${process.pid}`);
const outDir = path.join(root, 'dist');
const built = buildPages({ outDir });
const read = (file) => fs.readFileSync(path.join(built, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(built, file));

test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('the static build produces every public page and generated module', () => {
  for (const file of [
    'index.html', 'formulaire.html', 'intake.js', 'tokens.css', 'intake.css', 'tableau.css', 'tableau-constants.js', 'tableau-schedule-utils.js', 'tableau-donate-modal.js', 'date-input.js', 'connexion.html', 'staff-discovery.js',
    'inscription.html', 'register.js', 'invitation.html', 'invite-central.js', 'documents.html', 'llms.txt', 'manifest.webmanifest', 'pro-lightbox.js',
    'demo-origin.html', 'demo-origin.css', 'remise.html', 'remise.js', 'consultation-handoff.js', 'don.html', 'don.js', 'commentaires.html', 'commentaires.js', 'site-lang.js', 'contrat-art77.html', '_redirects',
    'robots.txt', 'sitemap.xml', '404.html', '_headers',
  ]) assert.ok(exists(file), file);
  const redirects = read('_redirects');
  assert.ok(redirects.includes('/soutenir /don 308'), redirects);
  assert.ok(redirects.includes('/soutenir.html /don 308'), redirects);
  assert.ok(redirects.includes('/feedback /commentaires 308'), redirects);
  assert.ok(redirects.includes('/avis /commentaires 308'), redirects);
  for (const rule of ['/comment /documents 308', '/comment.html /documents 308', '/agent / 302', '/agent.html / 302',
    '/equipe /professionnel 308', '/equipe.html /professionnel 308']) assert.ok(redirects.includes(rule), rule);
  assert.equal(exists('comment.html'), false);
  assert.equal(exists('agent.html'), false);
  // equipe.html is retired from the CDN: the staff-discovery page redirects to /professionnel.
  assert.equal(exists('equipe.html'), false);
  // The nginx include is deployment configuration, not a public asset.
  assert.equal(exists('nginx-mcp.conf'), false);
  for (const file of [
    'relay/v1/envelope.js', 'relay/v1/ics.js', 'relay/v1/relay-browser.js', 'relay/v1/ramq.js', 'relay/v1/clinical-metrics.js',
    'relay/v1/qr.js', 'relay/v1/vault-crypto.js',
    'relay/v1/central/i18n.js', 'relay/v1/central/definition.js', 'relay/v1/central/handoff-definition.js',
    'relay/v1/central/consultation.css', 'relay/v1/central/invite-workspace.js',
  ]) assert.ok(exists(file), file);
  // The pharmacy-local workspace is served by each pharmacy, so the CDN must not ship its modules.
  for (const file of [
    'consultation/i18n.js', 'consultation/definition.js', 'consultation/assets/consultation.css',
    'consultation/assets/staff.js', 'consultation/assets/invite.js',
  ]) assert.equal(exists(file), false, file);
});

test('the generated page modules are valid JavaScript with the relay contract', async () => {
  const { i18nSource } = await import('../relay/static-modules.mjs');
  const i18n = await import(pathToFileURL(path.join(built, 'relay/v1/central/i18n.js')).href);
  assert.equal(typeof i18n.CATALOG, 'object');
  assert.ok(Array.isArray(i18n.LOCALES) && i18n.LOCALES.includes('fr'));
  assert.equal(read('relay/v1/central/i18n.js'), i18nSource());
  const definition = await import(pathToFileURL(path.join(built, 'relay/v1/central/definition.js')).href);
  assert.deepEqual(definition.DEFINITION.locales, i18n.LOCALES);
  assert.ok(Array.isArray(definition.DEFINITION.questions));
  assert.equal(typeof definition.DEFINITION.opening?.fr, 'string');
  // The static modules keep their relative-free browser import graph: standalone modules have no
  // imports and relay-browser.js imports only the CDN path the page loads.
  assert.doesNotMatch(read('relay/v1/envelope.js'), /^import /m);
  assert.doesNotMatch(read('relay/v1/vault-crypto.js'), /^import /m);
  assert.doesNotMatch(read('relay/v1/qr.js'), /^import /m);
  assert.match(read('relay/v1/relay-browser.js'), /from '\/relay\/v1\/envelope\.js'/);
  const handoffDefs = await import(pathToFileURL(path.join(built, 'relay/v1/central/handoff-definition.js')).href);
  assert.equal(typeof handoffDefs.STANDALONE_DEFINITIONS?.fr?.copy?.title, 'string');
});

test('_headers carries the strict policy, Permissions-Policy, no-store on clinical pages, and bfcache-safe revalidation on public SEO pages', () => {
  const headers = read('_headers');
  assert.ok(headers.includes(`Content-Security-Policy: ${CSP}`), 'strict CSP');
  assert.match(CSP, /require-trusted-types-for 'script'/);
  assert.match(TABLEAU_CSP, /require-trusted-types-for 'script'/);
  for (const line of [
    'X-Frame-Options: DENY',
    'X-Content-Type-Options: nosniff',
    'Referrer-Policy: no-referrer',
    'Strict-Transport-Security: max-age=31536000',
    'Permissions-Policy: camera=(self), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy: same-origin-allow-popups',
    'Cross-Origin-Resource-Policy: same-origin',
  ]) {
    assert.ok(headers.includes(line), line);
  }
  for (const page of ['/formulaire.html', '/connexion.html', '/inscription.html', '/invitation.html', '/remise', '/remise.html', '/formulaire', '/tableau', '/tableau.html', '/demandes']) {
    const block = headers.slice(headers.indexOf(`\n${page}\n`));
    assert.match(block.split('\n\n')[0], /Cache-Control: no-store/, page);
  }
  for (const page of ['/', '/patient', '/professionnel', '/professionnel.html', '/documents', '/faq', '/soins', '/soins/*', '/en/*']) {
    const block = headers.slice(headers.indexOf(`\n${page}\n`));
    assert.match(block.split('\n\n')[0], /Cache-Control: public, max-age=0, must-revalidate/, page);
  }
  const relayModBlock = headers.slice(headers.indexOf('\n/relay/v1/*\n')).split('\n\n')[0];
  assert.match(relayModBlock, /Cache-Control: no-cache/, '/relay/v1/* must revalidate via ETag');
  assert.doesNotMatch(CSP, /unsafe-inline|unsafe-eval/);

  // Law 25: public pages only allow https://api.pharmasoins.ca (Oracle VPS Montréal DNS-Only proxy);
  // only /tableau may also reach direct CQL, verified browser-direct SMS BYOK providers, or localhost Ollama / LM Studio directly.
  const expectedTableauConnect = "connect-src 'self' https://api.pharmasoins.ca https://direct.api.cql.ca https://api.ca.pingram.io https://rest.clicksend.com https://voip.ms https://api.telnyx.com http://localhost:* http://127.0.0.1:*";
  assert.ok(TABLEAU_CSP.includes(expectedTableauConnect), 'TABLEAU_CSP must pin explicit BYOK connect-src allowlist');
  assert.equal(TABLEAU_CSP, CSP.replace("connect-src 'self' https://api.pharmasoins.ca", expectedTableauConnect));
  assert.match(CSP, /connect-src 'self' https:\/\/api\.pharmasoins\.ca;/);
  assert.doesNotMatch(CSP, /connect-src 'self' http:/);
  assert.doesNotMatch(TABLEAU_CSP, /connect-src 'self' http: https:/);
  for (const page of ['/tableau', '/tableau.html', '/professionnel', '/professionnel.html', '/en/pharmacist']) {
    const block = headers.slice(headers.indexOf(`\n${page}\n`)).split('\n\n')[0];
    const unsetIdx = block.indexOf('  ! Content-Security-Policy\n');
    const setIdx = block.indexOf(`Content-Security-Policy: ${TABLEAU_CSP}`);
    assert.ok(unsetIdx >= 0, `${page} must unset the global Content-Security-Policy before overriding`);
    assert.ok(setIdx > unsetIdx, `${page} must apply TABLEAU_CSP after unsetting`);
  }
  // Every other header block keeps the strict contract (the /* block at the top of the file).
  const topBlock = headers.split('\n\n')[0];
  assert.ok(topBlock.includes(`Content-Security-Policy: ${CSP}`), '/* keeps connect-src self');
  for (const page of ['/', '/formulaire', '/connexion.html', '/patient']) {
    const block = headers.slice(headers.indexOf(`\n${page}\n`)).split('\n\n')[0];
    assert.equal(block.includes('Content-Security-Policy'), false, `${page} must inherit the strict CSP`);
  }
});

test('the build publishes the browser privacy modules and never ships Vertex server modules or keys', () => {
  // Browser-safe shared modules the pharmacist workspace imports directly.
  for (const file of ['relay/v1/privacy-pipeline.js', 'relay/v1/self-hosted-openai-provider.js', 'relay/v1/ai-endpoint.js']) {
    assert.ok(exists(file), `${file} must be published`);
    assert.doesNotMatch(read(file), /^import /m, `${file} must stay dependency-free`);
  }
  const routes = JSON.parse(read('_routes.json'));
  for (const file of ['/relay/v1/privacy-pipeline.js', '/relay/v1/self-hosted-openai-provider.js', '/relay/v1/ai-endpoint.js']) {
    assert.ok(routes.exclude.includes(file), `${file} must be excluded from the API proxy`);
  }

  // Server-only CQL, SMS adapters, SMTP, Bedrock and Vertex modules and credentials must never reach the CDN.
  const files = fs.readdirSync(built, { recursive: true });
  assert.equal(files.some((file) => /cql-provider/i.test(file)), false, 'no cql-provider* in dist/');
  assert.equal(files.some((file) => /email-smtp/i.test(file)), false, 'no email-smtp* in dist/');
  assert.equal(files.some((file) => /(?:^|[\\/])sms[\\/]/i.test(file)), false, 'no sms/ adapters in dist/');
  assert.equal(files.some((file) => /bedrock-canada/i.test(file)), false, 'no bedrock-canada* in dist/');
  assert.equal(files.some((file) => /vertex-auth/i.test(file)), false, 'no vertex-auth* in dist/');
  assert.equal(files.some((file) => /vertex-montreal/i.test(file)), false, 'no vertex-montreal* in dist/');
  for (const file of files) {
    const full = path.join(built, file);
    if (!fs.statSync(full).isFile()) continue;
    if (!/\.(?:js|html|txt|json|xml|css|webmanifest)$/i.test(file)) continue;
    const source = fs.readFileSync(full, 'utf8');
    assert.equal(source.includes('CQL_API_KEY'), false, `dist/${file} must not reference CQL_API_KEY`);
    assert.equal(source.includes('AWS_ACCESS_KEY_ID'), false, `dist/${file} must not reference AWS_ACCESS_KEY_ID`);
    assert.equal(source.includes('AWS_SECRET_ACCESS_KEY'), false, `dist/${file} must not reference AWS_SECRET_ACCESS_KEY`);
    assert.equal(source.includes('bedrock-runtime.'), false, `dist/${file} must not embed the Bedrock host`);
    assert.equal(source.includes('GCP_PRIVATE_KEY'), false, `dist/${file} must not reference GCP_PRIVATE_KEY`);
    assert.equal(source.includes('northamerica-northeast1-aiplatform'), false, `dist/${file} must not embed the Vertex host`);
  }
});

test('the build ships crawl assets and a real 404 without inline code', () => {
  const robots = read('robots.txt');
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  for (const route of ['/tableau', '/demandes', '/remise', '/invitation', '/agent', '/relay/', '/api/', '/mcp', '/status']) {
    assert.match(robots, new RegExp(`^Disallow: ${route.replace(/[/]/g, '\\/')}$`, 'm'), route);
  }
  assert.match(robots, /^Sitemap: https:\/\/pharmasoins\.ca\/sitemap\.xml$/m);

  const sitemap = read('sitemap.xml');
  assert.match(sitemap, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9" xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml">/);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
  for (const coreLoc of [
    'https://pharmasoins.ca/', 'https://pharmasoins.ca/en/',
    'https://pharmasoins.ca/patient', 'https://pharmasoins.ca/en/patient',
    'https://pharmasoins.ca/professionnel', 'https://pharmasoins.ca/en/pharmacist',
    'https://pharmasoins.ca/documents', 'https://pharmasoins.ca/en/documents',
    'https://pharmasoins.ca/faq', 'https://pharmasoins.ca/en/faq',
    'https://pharmasoins.ca/soins', 'https://pharmasoins.ca/en/care',
    'https://pharmasoins.ca/don', 'https://pharmasoins.ca/commentaires', 'https://pharmasoins.ca/formulaire',
  ]) {
    assert.ok(locs.includes(coreLoc), `sitemap missing ${coreLoc}`);
  }
  assert.ok(locs.length >= 140, `expected >= 140 bilingual canonical URLs in sitemap, got ${locs.length}`);
  assert.doesNotMatch(sitemap, /\.html<\/loc>/);
  // Every sitemap URL must map to a real built HTML file that is NOT noindex.
  for (const loc of locs) {
    const pathname = new URL(loc).pathname;
    const relFile = pathname === '/'
      ? 'index.html'
      : pathname.endsWith('/')
        ? `${pathname.slice(1)}index.html`
        : exists(`${pathname.slice(1)}/index.html`)
          ? `${pathname.slice(1)}/index.html`
          : `${pathname.slice(1)}.html`;
    assert.ok(exists(relFile), `${loc} -> missing ${relFile}`);
    assert.doesNotMatch(read(relFile), /<meta name="robots" content="noindex/, `${loc} is in the sitemap but noindex`);
  }

  const notFound = read('404.html');
  assert.match(notFound, /<html lang="fr-CA">/);
  assert.match(notFound, /<meta name="robots" content="noindex">/);
  assert.match(notFound, /<h1[^>]*>Page introuvable\.<\/h1>/);
  assert.match(notFound, /href="\/">/);
  assert.match(notFound, /href="\/patient">/);
  assert.match(notFound, /styles\.css\?v=20261231-pro1/);
  assert.match(notFound, /theme\.js\?v=20261225-audit1/);
  assert.doesNotMatch(notFound, /<style\b|<script(?![^>]*\bsrc=)/i);
  assert.doesNotMatch(notFound, /\son[a-z]+=/i);
});

test('public pages canonicalize to clean URLs and carry complete metadata', () => {
  const canonicals = {
    'index.html': 'https://pharmasoins.ca/',
    'patient.html': 'https://pharmasoins.ca/patient',
    'professionnel.html': 'https://pharmasoins.ca/professionnel',
    'documents.html': 'https://pharmasoins.ca/documents',
    'faq.html': 'https://pharmasoins.ca/faq',
    'conditions.html': 'https://pharmasoins.ca/conditions',
    'contrat-art77.html': 'https://pharmasoins.ca/contrat-art77',
    'don.html': 'https://pharmasoins.ca/don',
    'commentaires.html': 'https://pharmasoins.ca/commentaires',
    'formulaire.html': 'https://pharmasoins.ca/formulaire',
    'inscription.html': 'https://pharmasoins.ca/inscription',
    'connexion.html': 'https://pharmasoins.ca/connexion',
  };
  for (const [file, expected] of Object.entries(canonicals)) {
    const html = read(file);
    assert.equal(html.match(/<link rel="canonical" href="([^"]+)">/)?.[1], expected, file);
    assert.doesNotMatch(html, /rel="canonical" href="https:\/\/pharmasoins\.ca\/[a-z-]+\.html"/, file);
    const ogUrl = html.match(/<meta property="og:url" content="([^"]+)">/)?.[1];
    if (ogUrl) assert.equal(ogUrl, expected, `${file} og:url`);
  }
  for (const file of ['conditions.html', 'contrat-art77.html', 'commentaires.html', 'formulaire.html', 'connexion.html', 'inscription.html']) {
    const description = read(file).match(/<meta name="description" content="([^"]+)">/)?.[1];
    assert.ok(description, `${file} description`);
    assert.ok(description.length >= 120 && description.length <= 160, `${file} description length ${description.length}`);
  }
  for (const file of ['tableau.html', 'demandes.html', 'invitation.html']) {
    assert.match(read(file), /<meta name="robots" content="noindex/, file);
  }
});

test('_routes.json keeps the CDN modules out of the API proxy function', () => {
  const routes = JSON.parse(read('_routes.json'));
  assert.deepEqual(routes.include, ['/relay/v1/*', '/mcp', '/.well-known/*', '/oauth/*', '/status', '/status.json', '/api/donate/*', '/api/email-receipt', '/api/direct-link', '/api/feedback', '/api/places/*', '/api/telnyx/*', '/api/remote-vault/*', '/api/usage/*', '/api/chat/*', '/p/*']);
  assert.match(CSP, /manifest-src 'self'/);
  for (const file of ['/relay/v1/envelope.js', '/relay/v1/ramq.js', '/relay/v1/clinical-metrics.js']) {
    assert.ok(routes.exclude.includes(file), file);
  }
  // The central modules are one whole prefix; nothing under it is an API route.
  assert.ok(routes.exclude.includes('/relay/v1/central/*'));
  assert.equal(exists('relay/v1/central/definition.js'), true);
});

test('the relay proxy scopes forwarded credentials by route, preserves Origin and fails closed without one', async () => {
  const { onRequest } = await import('../functions/relay/v1/[[path]].js');
  let captured = null;
  const binding = {
    fetch: async (request) => {
      captured = request;
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };

  // POST /demo/session forwards the bootstrap Authorization header and strips cookies/demo/poll headers.
  const sessionCreate = new Request('https://pharmasoins.ca/relay/v1/demo/session', {
    method: 'POST',
    headers: {
      authorization: 'Bearer demo-bootstrap-secret', 'x-demo-access': 'demo-scope-token',
      'x-relay-poll': 'poll', 'content-type': 'application/json',
      cookie: 'ps_demo=stale; other=strip-me', origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '203.0.113.9',
    },
    body: '{}',
  });
  assert.equal((await onRequest({ request: sessionCreate, env: { RELAY: binding }, params: {} })).status, 200);
  assert.equal(captured.headers.get('authorization'), 'Bearer demo-bootstrap-secret');
  assert.equal(captured.headers.get('cookie'), null);
  assert.equal(captured.headers.get('x-demo-access'), null);
  assert.equal(captured.headers.get('x-relay-poll'), null);

  // DELETE /demo/session forwards only ps_demo and strips authorization, x-demo-access and other cookies.
  const sessionDelete = new Request('https://pharmasoins.ca/relay/v1/demo/session', {
    method: 'DELETE',
    headers: {
      authorization: 'Bearer connector.secret', 'x-demo-access': 'demo-scope-token',
      cookie: 'other=strip-me; ps_demo=demo-session-cookie; second=drop',
      origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '203.0.113.9',
    },
  });
  assert.equal((await onRequest({ request: sessionDelete, env: { RELAY: binding }, params: {} })).status, 200);
  assert.equal(captured.headers.get('cookie'), 'ps_demo=demo-session-cookie');
  assert.equal(captured.headers.get('authorization'), null);
  assert.equal(captured.headers.get('x-demo-access'), null);

  // Browser submission forwards ps_demo only and drops authorization, x-demo-access, x-relay-poll and non-demo cookies.
  const request = new Request('https://pharmasoins.ca/relay/v1/requests?x=1', {
    method: 'POST',
    headers: {
      authorization: 'Bearer connector.secret', 'x-relay-poll': 'poll', 'x-demo-access': 'demo-scope-token',
      'content-type': 'application/json', cookie: 'ps_demo=demo-scope-token; other=strip-me',
      origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '203.0.113.9',
    },
    body: '{"a":1}',
  });
  const response = await onRequest({ request, env: { RELAY: binding }, params: { path: ['requests'] } });
  assert.equal(response.status, 200);
  assert.equal(captured.url, 'https://pharmasoins.ca/relay/v1/requests?x=1');
  assert.equal(captured.headers.get('authorization'), null);
  assert.equal(captured.headers.get('x-demo-access'), null);
  assert.equal(captured.headers.get('x-relay-poll'), null);
  assert.equal(captured.headers.get('origin'), 'https://pharmasoins.ca');
  assert.equal(captured.headers.get('cf-connecting-ip'), '203.0.113.9');
  assert.equal(captured.headers.get('cookie'), 'ps_demo=demo-scope-token');

  // A request carrying only unrelated cookies forwards no Cookie header at all.
  const noDemoCookie = new Request('https://pharmasoins.ca/relay/v1/requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'must-not-forward', origin: 'https://pharmasoins.ca' },
    body: '{"a":1}',
  });
  assert.equal((await onRequest({ request: noDemoCookie, env: { RELAY: binding }, params: {} })).status, 200);
  assert.equal(captured.headers.get('cookie'), null);

  // Polling forwards only ps_demo and x-relay-poll, stripping authorization and x-demo-access.
  const poll = new Request('https://pharmasoins.ca/relay/v1/responses/req_12345678', {
    method: 'GET',
    headers: {
      authorization: 'Bearer connector.secret', 'x-relay-poll': 'poll-cap', 'x-demo-access': 'demo-scope-token',
      cookie: 'ps_demo=demo-scope-token; other=strip-me', 'cf-connecting-ip': '203.0.113.9',
    },
  });
  assert.equal((await onRequest({ request: poll, env: { RELAY: binding }, params: {} })).status, 200);
  assert.equal(captured.headers.get('cookie'), 'ps_demo=demo-scope-token');
  assert.equal(captured.headers.get('x-relay-poll'), 'poll-cap');
  assert.equal(captured.headers.get('authorization'), null);
  assert.equal(captured.headers.get('x-demo-access'), null);

  // Connector routes forward Authorization only and strip all cookies including ps_demo.
  const connector = new Request('https://pharmasoins.ca/relay/v1/connector/inbox', {
    method: 'GET',
    headers: {
      authorization: 'Bearer connector.secret', 'x-demo-access': 'demo-scope-token',
      cookie: 'ps_demo=demo-scope-token; other=strip-me',
    },
  });
  assert.equal((await onRequest({ request: connector, env: { RELAY: binding }, params: {} })).status, 200);
  assert.equal(captured.headers.get('authorization'), 'Bearer connector.secret');
  assert.equal(captured.headers.get('cookie'), null);
  assert.equal(captured.headers.get('x-demo-access'), null);

  // A forbidden write origin is refused before the binding; the function never stamps the canonical
  // origin onto an untrusted caller.
  for (const [method, targetPath] of [['POST', '/relay/v1/requests'], ['DELETE', '/relay/v1/demo/session']]) {
    const evil = new Request(`https://pharmasoins.ca${targetPath}`, {
      method, headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: method === 'POST' ? '{}' : undefined,
    });
    const refused = await onRequest({ request: evil, env: { RELAY: binding }, params: {} });
    assert.equal(refused.status, 403);
    assert.equal((await refused.json()).code, 'origin-refused');
  }

  const missing = await onRequest({ request, env: {}, params: {} });
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).code, 'relay-binding-missing');

  const offline = await onRequest({
    request, env: { RELAY: { fetch: async () => { throw new Error('offline'); } } }, params: {},
  });
  assert.equal(offline.status, 502);
  assert.equal((await offline.json()).code, 'relay-unavailable');
});

test('the CI workflow is least-privilege and runs the documented checks without secrets', () => {
  const ci = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(ci, /^permissions:\r?\n {2}contents: read$/m);
  for (const command of [
    'npm ci', 'npm run test:ci', 'npm run check', 'npm run build:pages',
    'git diff --check', 'npm audit --omit=dev --audit-level=high',
  ]) assert.ok(ci.includes(command), command);
  assert.doesNotMatch(ci, /secrets\.|wrangler|pages deploy|cloudflare/i);
  const actions = [...ci.matchAll(/uses: ([^@\s]+)@([0-9a-f]+)/g)];
  assert.ok(actions.length > 0);
  for (const [, name, sha] of actions) assert.match(sha, /^[0-9a-f]{40}$/, name);
});

test('the public pages are copied byte-for-byte into the static build', () => {
  for (const file of [
    'formulaire.html', 'intake.js', 'patient.html', 'inscription.html', 'register.js',
    'documents.html', 'faq.html', 'invitation.html', 'index.html', 'don.html', 'conditions.html', 'contrat-art77.html',
  ]) {
    assert.equal(read(file), fs.readFileSync(new URL(`../site/${file}`, import.meta.url), 'utf8'), file);
  }
  // Cloudflare must receive the email_off markers untouched so it leaves the addresses alone.
  for (const file of ['index.html', 'documents.html', 'don.html', 'conditions.html', 'contrat-art77.html']) {
    assert.match(read(file), /<!--email_off-->[\s\S]*@pharmasoins\.ca[\s\S]*?<!--\/email_off-->/, file);
  }
});

test('the MCP and status proxies answer 503 without an origin and stream through when configured', async () => {
  const mcp = await import('../functions/mcp.js');
  const status = await import('../functions/status.js');
  const request = new Request('https://pharmasoins.ca/mcp', { method: 'POST', headers: { authorization: 'Bearer t', accept: 'application/json, text/event-stream' }, body: '{}' });
  const mcpResponse = await mcp.onRequest({ request, env: {} });
  const statusResponse = await status.onRequest({ env: {} });
  assert.equal(mcpResponse.status, 503);
  assert.deepEqual(await mcpResponse.json(), { ok: false, code: 'mcp-unavailable' });
  assert.equal(statusResponse.status, 503);
  assert.deepEqual(await statusResponse.json(), { ok: false, code: 'mcp-unavailable', rateLimitBackend: 'memory' });
  assert.equal(statusResponse.headers.get('x-ps-rate-limit-backend'), 'memory');
  for (const response of [mcpResponse, statusResponse]) {
    for (const [name, value] of [['cache-control', 'no-store'], ['x-content-type-options', 'nosniff'], ['x-frame-options', 'DENY'], ['referrer-policy', 'no-referrer']]) {
      assert.equal(response.headers.get(name), value, name);
    }
  }
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => new Response('{"ok":true,"clinical":false}', { status: 200, headers: { 'content-type': 'application/json' } });
    const live = await status.onRequest({ env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
    assert.equal(live.status, 200);
    assert.equal(live.headers.get('x-frame-options'), 'DENY');
    assert.equal(live.headers.get('referrer-policy'), 'no-referrer');
    assert.deepEqual(await live.json(), { ok: true, clinical: false, rateLimitBackend: 'memory' });
    assert.equal(live.headers.get('x-ps-rate-limit-backend'), 'memory');
    globalThis.fetch = async () => { throw new Error('offline'); };
    assert.equal((await mcp.onRequest({ request, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } })).status, 503);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the MCP proxy forwards the session and protocol-version response headers', async () => {
  const mcp = await import('../functions/mcp.js');
  const realFetch = globalThis.fetch;
  const request = new Request('https://pharmasoins.ca/mcp', {
    method: 'POST', headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: '{}',
  });
  try {
    globalThis.fetch = async () => new Response('event: message\n', {
      status: 200,
      headers: {
        'content-type': 'text/event-stream', 'mcp-session-id': 'session-1',
        'mcp-protocol-version': '2025-06-18',
      },
    });
    const streamed = await mcp.onRequest({ request, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca/' } });
    assert.equal(streamed.headers.get('mcp-session-id'), 'session-1');
    assert.equal(streamed.headers.get('mcp-protocol-version'), '2025-06-18');
    assert.equal(streamed.headers.get('content-type'), 'text/event-stream');
    assert.equal(streamed.headers.get('cache-control'), 'no-store');
    assert.equal(streamed.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(streamed.headers.get('x-frame-options'), 'DENY');
    assert.equal(streamed.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await streamed.text(), 'event: message\n');
    // An upstream response without the MCP headers stays a plain proxied answer.
    globalThis.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    const plain = await mcp.onRequest({ request, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
    assert.equal(plain.headers.get('mcp-session-id'), null);
    assert.equal(plain.headers.get('mcp-protocol-version'), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the faq route gets revalidated public caching headers and built output', () => {
  const headers = read('_headers');
  assert.match(headers, /^\/faq\n {2}Cache-Control: public, max-age=0, must-revalidate$/m);
  assert.match(headers, /^\/faq\.html\n {2}Cache-Control: public, max-age=0, must-revalidate$/m);
  const faq = read('faq.html');
  assert.match(faq, /<link rel="canonical" href="https:\/\/pharmasoins\.ca\/faq">/);
  assert.doesNotMatch(faq, /data-cookie-preferences/);
  assert.match(faq, /aucun témoin publicitaire/i);
});

test('the MCP proxy rejects invalid or oversized JSON locally and sanitizes upstream HTML errors', async () => {
  const mcp = await import('../functions/mcp.js');
  const realFetch = globalThis.fetch;
  let fetchCalled = 0;
  try {
    globalThis.fetch = async () => {
      fetchCalled += 1;
      return new Response('<pre>SyntaxError: leak /srv/mcp</pre>', {
        status: 400,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    };

    const badJson = new Request('https://pharmasoins.ca/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken":',
    });
    const badRes = await mcp.onRequest({ request: badJson, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
    assert.equal(badRes.status, 400);
    assert.equal(fetchCalled, 0);
    assert.equal(badRes.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.deepEqual(await badRes.json(), { jsonrpc: '2.0', error: { code: -32700, message: 'Invalid JSON' }, id: null });

    const bigJson = new Request('https://pharmasoins.ca/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'x'.repeat(65 * 1024) }),
    });
    const bigRes = await mcp.onRequest({ request: bigJson, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
    assert.equal(bigRes.status, 413);
    assert.equal(fetchCalled, 0);
    assert.deepEqual(await bigRes.json(), { jsonrpc: '2.0', error: { code: -32700, message: 'Payload too large' }, id: null });

    const upstreamHtml = new Request('https://pharmasoins.ca/mcp', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'not json',
    });
    const sanitized = await mcp.onRequest({ request: upstreamHtml, env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
    assert.equal(sanitized.status, 400);
    assert.equal(fetchCalled, 1);
    assert.match(sanitized.headers.get('content-type') || '', /^application\/json/);
    const bodyText = await sanitized.text();
    assert.doesNotMatch(bodyText, /SyntaxError|\/srv\/mcp|<pre>/);
    assert.deepEqual(JSON.parse(bodyText), { jsonrpc: '2.0', error: { code: -32700, message: 'Invalid JSON' }, id: null });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('the relay proxy upgrades stale draft terms to operational v1 and enforces HSTS', async () => {
  const { onRequest } = await import('../functions/relay/v1/[[path]].js');
  const { TERMS_VERSION } = await import('../cloudflare/worker/terms.mjs');
  const staleTerms = {
    version: '2026-11-20-draft-1',
    status: 'draft-pending-quebec-legal-review',
    hash: '0'.repeat(64),
  };
  const binding = {
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === '/relay/v1/terms') {
        return Response.json({ ok: true, terms: staleTerms });
      }
      return Response.json({ ok: true, pharmacyIntake: false, termsVersion: staleTerms.version });
    },
  };

  for (const path of ['/relay/v1/terms', '/relay/v1/client-config']) {
    const res = await onRequest({
      request: new Request(`https://pharmasoins.ca${path}`, { method: 'GET' }),
      env: { RELAY: binding },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000', path);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', path);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer', path);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
    const body = await res.json();
    if (path === '/relay/v1/terms') {
      assert.equal(body.terms.version, TERMS_VERSION, path);
      assert.equal(body.terms.status, 'active', path);
      assert.match(body.terms.hash, /^[a-f0-9]{64}$/, path);
    } else {
      assert.equal(body.termsVersion, TERMS_VERSION, path);
    }
  }
});

test('relay proxy defaults to local-first 404 for handoff routes unless CONSULTATION_CLOUD_ENABLED=true', async () => {
  const { onRequest } = await import('../functions/relay/v1/[[path]].js');
  const upstream = { fetch: async (req) => Response.json({ ok: true, pharmacyIntake: true, seen: new URL(req.url).pathname }) };

  const disabledRes = await onRequest({
    request: new Request('https://pharmasoins.ca/relay/v1/handoff/pharmacy-config', { method: 'GET' }),
    env: { CONSULTATION: upstream, RELAY: upstream },
  });
  assert.equal(disabledRes.status, 404);
  assert.deepEqual(await disabledRes.json(), { ok: false, code: 'handoff-disabled', localFirst: true });

  const cfgRes = await onRequest({
    request: new Request('https://pharmasoins.ca/relay/v1/client-config', { method: 'GET' }),
    env: { RELAY: upstream },
  });
  assert.equal(cfgRes.status, 200);
  const cfgBody = await cfgRes.json();
  assert.equal(cfgBody.pharmacyIntake, false);
  assert.equal(cfgBody.localFirst, true);

  const enabledRes = await onRequest({
    request: new Request('https://pharmasoins.ca/relay/v1/handoff/pharmacy-config', { method: 'GET' }),
    env: { CONSULTATION: upstream, RELAY: upstream, CONSULTATION_CLOUD_ENABLED: 'true' },
  });
  assert.equal(enabledRes.status, 200);
  assert.equal((await enabledRes.json()).seen, '/relay/v1/handoff/pharmacy-config');
});

test('relay proxy strips provider credentials and forwards only non-secret AI hints', async () => {
  const { onRequest } = await import('../functions/relay/v1/[[path]].js');
  const seenHeaders = {};
  const upstream = {
    fetch: async (req) => {
      const p = new URL(req.url).pathname;
      seenHeaders[p] = {
        provider: req.headers.get('x-ps-ai-provider'),
        key: req.headers.get('x-ps-ai-key'),
        model: req.headers.get('x-ps-ai-model'),
        zdr: req.headers.get('x-ps-ai-zdr'),
        auth: req.headers.get('x-ps-ai-auth'),
        reasoning: req.headers.get('x-ps-ai-reasoning'),
        cropped: req.headers.get('x-ps-images-cropped'),
      };
      return Response.json({ ok: true });
    },
  };
  const legacyAiHeaders = {
    'content-type': 'application/json',
    'x-ps-ai-provider': 'openrouter',
    'x-ps-ai-key': 'sk-or-byok-test',
    'x-ps-ai-model': 'deepseek/deepseek-r1',
    'x-ps-ai-zdr': 'true',
    'x-ps-ai-auth': 'Bearer sk-or-byok-test',
    'x-ps-ai-reasoning': 'high',
    'x-ps-images-cropped': '1',
  };
  await onRequest({
    request: new Request('https://pharmasoins.ca/relay/v1/handoff/pharmacy-ai-analyze', {
      method: 'POST', headers: legacyAiHeaders, body: '{}',
    }),
    env: { CONSULTATION: upstream, RELAY: upstream, CONSULTATION_CLOUD_ENABLED: 'true' },
  });
  await onRequest({
    request: new Request('https://pharmasoins.ca/relay/v1/handoff/pharmacy-config', {
      method: 'GET', headers: legacyAiHeaders,
    }),
    env: { CONSULTATION: upstream, RELAY: upstream, CONSULTATION_CLOUD_ENABLED: 'true' },
  });

  const ai = seenHeaders['/relay/v1/handoff/pharmacy-ai-analyze'];
  for (const name of ['provider', 'key', 'model', 'zdr', 'auth']) {
    assert.equal(ai?.[name], null, `x-ps-ai-* credential header ${name} must be stripped by the relay proxy`);
  }
  assert.equal(ai?.reasoning, 'high', 'x-ps-ai-reasoning is a non-secret hint and must be forwarded');
  assert.equal(ai?.cropped, '1', 'x-ps-images-cropped is a non-secret attestation and must be forwarded');

  // Non-AI handoff routes forward none of the AI headers.
  const config = seenHeaders['/relay/v1/handoff/pharmacy-config'];
  for (const name of ['provider', 'key', 'model', 'zdr', 'auth', 'reasoning', 'cropped']) {
    assert.equal(config?.[name], null, `pharmacy-config must not forward AI header ${name}`);
  }
});

test('all Pages Functions emit Strict-Transport-Security and anti-sniff/framing headers', async () => {
  const cases = [
    ['../functions/status.js', () => new Request('https://pharmasoins.ca/status', { method: 'GET' }), {}],
    ['../functions/mcp.js', () => new Request('https://pharmasoins.ca/mcp', { method: 'POST', body: '{}' }), {}],
    ['../functions/p/[id].js', () => new Request('https://pharmasoins.ca/p/demo-pharm', { method: 'GET' }), { id: 'demo-pharm' }],
    ['../functions/relay/v1/[[path]].js', () => new Request('https://pharmasoins.ca/relay/v1/terms', { method: 'GET' }), {}],
    ['../functions/api/donate/checkout.js', () => new Request('https://pharmasoins.ca/api/donate/checkout', { method: 'GET' }), {}],
    ['../functions/api/email-receipt.js', () => new Request('https://pharmasoins.ca/api/email-receipt', { method: 'GET' }), {}],
    ['../functions/api/direct-link.js', () => new Request('https://pharmasoins.ca/api/direct-link', { method: 'GET' }), {}],
    ['../functions/api/ai/questions.js', () => new Request('https://pharmasoins.ca/api/ai/questions', { method: 'GET' }), {}],
    ['../functions/api/ai/analyze.js', () => new Request('https://pharmasoins.ca/api/ai/analyze', { method: 'GET' }), {}],
    ['../functions/api/ai/assist.js', () => new Request('https://pharmasoins.ca/api/ai/assist', { method: 'GET' }), {}],
    ['../functions/api/ai/translate.js', () => new Request('https://pharmasoins.ca/api/ai/translate', { method: 'GET' }), {}],
    ['../functions/api/ai/status.js', () => new Request('https://pharmasoins.ca/api/ai/status', { method: 'GET' }), {}],
    ['../functions/api/ai/test.js', () => new Request('https://pharmasoins.ca/api/ai/test', { method: 'GET' }), {}],
    ['../functions/api/places/search.js', () => new Request('https://pharmasoins.ca/api/places/search', { method: 'GET' }), {}],
    ['../functions/api/places/detail.js', () => new Request('https://pharmasoins.ca/api/places/detail', { method: 'GET' }), {}],
    ['../functions/api/telnyx/fax-webhook.js', () => new Request('https://pharmasoins.ca/api/telnyx/fax-webhook', { method: 'GET' }), {}],
  ];
  for (const [modPath, makeReq, params] of cases) {
    const mod = await import(modPath);
    const res = await mod.onRequest({ request: makeReq(), env: {}, params });
    for (const [name, value] of [
      ['content-security-policy', "default-src 'none'; frame-ancestors 'none'"],
      ['strict-transport-security', 'max-age=31536000'],
      ['x-content-type-options', 'nosniff'],
      ['x-frame-options', 'DENY'],
      ['referrer-policy', 'no-referrer'],
      ['cache-control', 'no-store'],
    ]) {
      assert.equal(res.headers.get(name), value, `${modPath} missing ${name}`);
    }
  }
});

test('/api/ai/* and /api/places/* enforce strict same-origin POSTs, rate limits, and refuse legacy BYOK without silent server fallback', async () => {
  const { resetPagesRateLimits } = await import('../cloudflare/worker/pages-guard.mjs');
  const { onRequest: onAiTest } = await import('../functions/api/ai/test.js');
  const { onRequest: onAiQuestions } = await import('../functions/api/ai/questions.js');
  const { onRequest: onAiAnalyze } = await import('../functions/api/ai/analyze.js');
  const { onRequest: onAiAssist } = await import('../functions/api/ai/assist.js');
  const { onRequest: onAiTranslate } = await import('../functions/api/ai/translate.js');
  const { onRequest: onPlacesSearch } = await import('../functions/api/places/search.js');
  const { placesSearch } = await import('../cloudflare/worker/consultation-places.mjs');

  resetPagesRateLimits();
  try {
    // Missing Origin on POST is refused (no anonymous non-browser API bypass).
    const noOriginRes = await onAiQuestions({
      request: new Request('https://pharmasoins.ca/api/ai/questions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'fr', motif: 'Mal de gorge' }),
      }),
      env: {},
    });
    assert.equal(noOriginRes.status, 403);
    assert.equal((await noOriginRes.json()).code, 'origin-refused');

    // Cross-site sec-fetch-site is refused even with matching Origin.
    const crossSiteRes = await onPlacesSearch({
      request: new Request('https://pharmasoins.ca/api/places/search', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'sec-fetch-site': 'cross-site',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ query: 'Pharmaprix' }),
      }),
      env: { PLACES_STUB: '1' },
    });
    assert.equal(crossSiteRes.status, 403);

    // Legacy BYOK headers are refused with 400 byok-removed and never reach an upstream model.
    for (const [endpoint, handler] of [
      ['/api/ai/test', onAiTest],
      ['/api/ai/analyze', onAiAnalyze],
      ['/api/ai/assist', onAiAssist],
      ['/api/ai/translate', onAiTranslate],
    ]) {
      const byokHeadersRes = await handler({
        request: new Request(`https://pharmasoins.ca${endpoint}`, {
          method: 'POST',
          headers: {
            origin: 'https://pharmasoins.ca',
            'sec-fetch-site': 'same-origin',
            'cf-connecting-ip': '198.51.100.10',
            'content-type': 'application/json',
            'x-ps-ai-provider': 'openrouter',
            'x-ps-ai-key': 'sk-or-browser-owned-key',
          },
          body: '{}',
        }),
        env: cqlEnv(),
      });
      assert.equal(byokHeadersRes.status, 400, endpoint);
      assert.equal((await byokHeadersRes.json()).code, 'byok-removed', endpoint);
    }

    // The readiness probe also refuses BYOK credentials smuggled in the JSON body.
    const byokBodyRes = await onAiTest({
      request: new Request('https://pharmasoins.ca/api/ai/test', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'sec-fetch-site': 'same-origin',
          'cf-connecting-ip': '198.51.100.10',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ apiKey: 'sk-browser-owned-key', provider: 'openai' }),
      }),
      env: cqlEnv(),
    });
    assert.equal(byokBodyRes.status, 400);
    assert.equal((await byokBodyRes.json()).code, 'byok-removed');

    // Image captures are served by the operator's own endpoint: managed CQL vision stays off.
    const visionRes = await onAiAnalyze({
      request: new Request('https://pharmasoins.ca/api/ai/analyze', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'sec-fetch-site': 'same-origin',
          'cf-connecting-ip': '198.51.100.20',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          locale: 'fr',
          images: [{ dataUrl: 'data:image/png;base64,AAAA' }],
          form: { answers: { motif: 'Capture DSQ' } },
        }),
      }),
      env: cqlEnv(),
    });
    assert.equal(visionRes.status, 403);
    assert.equal((await visionRes.json()).code, 'vision-disabled');

    // Non-loopback /api/ai/test without BYOK reports managed readiness without calling CQL.
    let cqlProbeCalls = 0;
    const restoreFetch = patchGlobalFetch(async () => {
      cqlProbeCalls += 1;
      return Response.json({ model: 'DeepSeek-V4.1-Flash-1214', choices: [{ message: { role: 'assistant', content: '{"ok":true}' } }] });
    });
    try {
      const statusOnlyTest = await onAiTest({
        request: new Request('https://pharmasoins.ca/api/ai/test', {
          method: 'POST',
          headers: {
            origin: 'https://pharmasoins.ca',
            'sec-fetch-site': 'same-origin',
            'cf-connecting-ip': '198.51.100.11',
            'content-type': 'application/json',
          },
          body: '{}',
        }),
        env: cqlEnv(),
      });
      assert.equal(statusOnlyTest.status, 200);
      const statusJson = await statusOnlyTest.json();
      assert.equal(statusJson.ok, true);
      assert.equal(statusJson.statusOnly, true);
      assert.equal(statusJson.code, 'managed-ready');
      assert.equal(cqlProbeCalls, 0, '/api/ai/test must not probe CQL for a status-only readiness check');
    } finally {
      restoreFetch();
    }

    // /api/ai/test enforces 6 requests/min per IP.
    for (let i = 0; i < 6; i += 1) {
      const ok = await onAiTest({
        request: new Request('https://pharmasoins.ca/api/ai/test', {
          method: 'POST',
          headers: {
            origin: 'https://pharmasoins.ca',
            'cf-connecting-ip': '198.51.100.12',
            'content-type': 'application/json',
          },
          body: '{}',
        }),
        env: {},
      });
      assert.equal(ok.status, 200);
    }
    const throttled = await onAiTest({
      request: new Request('https://pharmasoins.ca/api/ai/test', {
        method: 'POST',
        headers: {
          origin: 'https://pharmasoins.ca',
          'cf-connecting-ip': '198.51.100.12',
          'content-type': 'application/json',
        },
        body: '{}',
      }),
      env: {},
    });
    assert.equal(throttled.status, 429);
    assert.equal((await throttled.json()).code, 'rate-limited');

    // placesSearch avoids automatic 3-call Google API fan-out for non-address tokens returning 0 pharmacy autocomplete hits.
    let googleCalls = 0;
    const oneCallRes = await placesSearch(
      { GOOGLE_PLACES_API_KEY: 'AIzaTestGooglePlacesKey_1234567890' },
      { query: 'zzzznotanaddress' },
      async () => {
        googleCalls += 1;
        return Response.json({ suggestions: [] });
      },
      { mode: 'pharmacy' },
    );
    assert.equal(oneCallRes.status, 200);
    assert.equal(googleCalls, 1);
  } finally {
    resetPagesRateLimits();
  }
});

test('/api/ai/analyze|assist|translate surface Canadian AI 429/503 outages as AI_CANADA_UNAVAILABLE', async () => {
  const { resetPagesRateLimits } = await import('../cloudflare/worker/pages-guard.mjs');
  const { onRequest: onAiAnalyze } = await import('../functions/api/ai/analyze.js');
  const { onRequest: onAiAssist } = await import('../functions/api/ai/assist.js');
  const { onRequest: onAiTranslate } = await import('../functions/api/ai/translate.js');

  const cases = [
    ['/api/ai/analyze', onAiAnalyze, { locale: 'fr', form: { answers: { motif: 'Mal de gorge', category: 'consultation' } } }],
    ['/api/ai/assist', onAiAssist, { locale: 'fr', mode: 'tech-guidance', form: { answers: { motif: 'Mal de gorge', category: 'consultation' } } }],
    ['/api/ai/translate', onAiTranslate, { sourceLocale: 'fr', targetLocale: 'en', motif: 'Mal de gorge depuis deux jours' }],
  ];

  for (const [endpoint, handler, body] of cases) {
    for (const [upstreamStatus, expectedStatus] of [[429, 429], [500, 503], [503, 503]]) {
      resetPagesRateLimits();
      let modelCalls = 0;
      const restoreFetch = patchGlobalFetch(async (url) => {
        assert.equal(String(url), 'https://direct.api.cql.ca/v1/chat/completions');
        modelCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'unavailable' } }), { status: upstreamStatus });
      });
      try {
        const res = await handler({
          request: new Request(`https://pharmasoins.ca${endpoint}`, {
            method: 'POST',
            headers: {
              origin: 'https://pharmasoins.ca',
              'sec-fetch-site': 'same-origin',
              'cf-connecting-ip': '198.51.100.50',
              'content-type': 'application/json',
            },
            body: JSON.stringify(body),
          }),
          env: cqlEnv(),
        });
        assert.equal(res.status, expectedStatus, `${endpoint} upstream ${upstreamStatus}`);
        const payload = await res.json();
        assert.equal(payload.error, 'AI_CANADA_UNAVAILABLE', `${endpoint} upstream ${upstreamStatus}`);
        assert.equal(payload.region, 'ca-bc-direct');
        assert.equal(modelCalls, 1, `${endpoint}: single CQL attempt with zero fallback`);
      } finally {
        restoreFetch();
        resetPagesRateLimits();
      }
    }
  }
});

test('Wave 3A: Pages API endpoints cover POST validation, 400/403/405/413, and stub responses', async () => {
  const { resetPagesRateLimits } = await import('../cloudflare/worker/pages-guard.mjs');
  const { onRequest: onAiTest } = await import('../functions/api/ai/test.js');
  const { onRequest: onAiStatus } = await import('../functions/api/ai/status.js');
  const { onRequest: onPlacesSearch } = await import('../functions/api/places/search.js');
  const { onRequest: onPlacesDetail } = await import('../functions/api/places/detail.js');

  const mkPost = (url, body, headers = {}) => new Request(url, {
    method: 'POST',
    headers: {
      origin: 'https://pharmasoins.ca',
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': '198.51.100.77',
      'content-type': 'application/json',
      ...headers,
    },
    body,
  });

  resetPagesRateLimits();
  try {
    // /api/ai/status: GET 200, POST 405.
    assert.equal((await onAiStatus({ request: new Request('https://pharmasoins.ca/api/ai/status', { method: 'POST' }), env: {} })).status, 405);
    const statusOk = await onAiStatus({ request: new Request('https://pharmasoins.ca/api/ai/status'), env: cqlEnv({ CQL_API_KEY: 'cql-secret-must-not-leak' }) });
    assert.equal(statusOk.status, 200);
    const statusBody = await statusOk.json();
    assert.equal(statusBody.defaultConfigured, true);
    assert.equal(statusBody.defaultProvider, 'cql');
    assert.equal(statusBody.fallbackProvider, 'none');
    assert.equal(statusBody.fallbackEnabled, false);
    assert.equal(statusBody.fallbackConfigured, false);
    assert.equal(statusBody.activeProvider, 'cql');
    assert.equal(statusBody.region, 'ca-bc-direct');
    assert.equal(statusBody.proxyRegion, 'ca-montreal-1');
    assert.equal(statusBody.host, 'direct.api.cql.ca');
    assert.equal(statusBody.fallbackRegion, null);
    assert.deepEqual(statusBody.allowedModels, [
      'Digby-Dart-1',
      'DeepSeek-V4.1-Flash-1214',
    ]);
    assert.equal(JSON.stringify(statusBody).includes('cql-secret-must-not-leak'), false);

    // /api/ai/test: 405 GET, 400 legacy BYOK body (byok-removed), 413 >4KB.
    assert.equal((await onAiTest({ request: new Request('https://pharmasoins.ca/api/ai/test'), env: {} })).status, 405);
    const byokBody = await onAiTest({ request: mkPost('https://pharmasoins.ca/api/ai/test', JSON.stringify({ provider: 'bogus', apiKey: 'sk-1234567890' })), env: {} });
    assert.equal(byokBody.status, 400);
    assert.equal((await byokBody.json()).code, 'byok-removed');
    assert.equal((await onAiTest({ request: mkPost('https://pharmasoins.ca/api/ai/test', JSON.stringify({ pad: 'a'.repeat(17000) })), env: {} })).status, 413);

    // /api/places/search: 200 GET, 405 DELETE, 403 bad Origin, 400 invalid JSON, 413 >16KB, 404 disabled, 200 stub.
    const placesStatus = await onPlacesSearch({ request: new Request('https://pharmasoins.ca/api/places/search'), env: { PLACES_STUB: '1' } });
    assert.equal(placesStatus.status, 200);
    assert.equal((await placesStatus.json()).stub, true);
    assert.equal((await onPlacesSearch({ request: new Request('https://pharmasoins.ca/api/places/search', { method: 'DELETE' }), env: {} })).status, 405);
    assert.equal((await onPlacesSearch({ request: new Request('https://pharmasoins.ca/api/places/search', { method: 'POST', body: '{}' }), env: {} })).status, 403);
    assert.equal((await onPlacesSearch({ request: mkPost('https://pharmasoins.ca/api/places/search', '{bad'), env: { PLACES_STUB: '1' } })).status, 400);
    assert.equal((await onPlacesSearch({ request: mkPost('https://pharmasoins.ca/api/places/search', JSON.stringify({ query: 'a'.repeat(17000) })), env: { PLACES_STUB: '1' } })).status, 413);
    assert.equal((await onPlacesSearch({ request: mkPost('https://pharmasoins.ca/api/places/search', JSON.stringify({ query: 'Pharmacie' })), env: {} })).status, 404);
    const searchStub = await onPlacesSearch({ request: mkPost('https://pharmasoins.ca/api/places/search', JSON.stringify({ query: 'Pharmacie', mode: 'address' })), env: { PLACES_STUB: '1' } });
    assert.equal(searchStub.status, 200);
    assert.ok((await searchStub.json()).suggestions.length >= 1);

    // /api/places/detail: 405 GET, 403 missing Origin, 400 invalid placeId, 413 >16KB, 200 stub.
    assert.equal((await onPlacesDetail({ request: new Request('https://pharmasoins.ca/api/places/detail'), env: {} })).status, 405);
    assert.equal((await onPlacesDetail({ request: new Request('https://pharmasoins.ca/api/places/detail', { method: 'POST', body: '{}' }), env: {} })).status, 403);
    assert.equal((await onPlacesDetail({ request: mkPost('https://pharmasoins.ca/api/places/detail', JSON.stringify({ placeId: '../bad' })), env: { PLACES_STUB: '1' } })).status, 400);
    assert.equal((await onPlacesDetail({ request: mkPost('https://pharmasoins.ca/api/places/detail', JSON.stringify({ placeId: 'a'.repeat(17000) })), env: { PLACES_STUB: '1' } })).status, 413);
    const detailStub = await onPlacesDetail({ request: mkPost('https://pharmasoins.ca/api/places/detail', JSON.stringify({ placeId: 'stub-pharmacie-nord' })), env: { PLACES_STUB: '1' } });
    assert.equal(detailStub.status, 200);
    assert.equal((await detailStub.json()).address.province, 'QC');
  } finally {
    resetPagesRateLimits();
  }
});

test('Security Wave 1: durable D1 rate limits, IPv6 /64 normalization, Turnstile/global caps, translate PII, and MCP method/body limits', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const {
    normalizeRateKey,
    releaseDurableRateLimit,
    resetPagesRateLimits,
    takeDurableRateLimit,
  } = await import('../cloudflare/worker/pages-guard.mjs');
  const mcp = await import('../functions/mcp.js');
  const statusFn = await import('../functions/status.js');
  const { onRequest: onAiQuestions } = await import('../functions/api/ai/questions.js');
  const { onRequest: onAiTranslate } = await import('../functions/api/ai/translate.js');
  const { onRequest: onPlacesSearch } = await import('../functions/api/places/search.js');

  assert.equal(normalizeRateKey('2001:0db8:0000:0001::1'), '2001:0db8:0000:0001::/64');
  assert.equal(normalizeRateKey('2001:db8:0:1:abcd:ef12:3456:7890'), '2001:0db8:0000:0001::/64');
  assert.equal(normalizeRateKey('::ffff:198.51.100.4'), '198.51.100.4');

  const d1Sql = fs.readFileSync(new URL('../cloudflare/remote-vault-migrations/0002_rate_limits.sql', import.meta.url), 'utf8');
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(d1Sql);
  const d1 = {
    prepare(sql) {
      return {
        bind(...args) {
          const stmt = sqlite.prepare(sql);
          return {
            first: async () => stmt.get(...args) ?? null,
            run: async () => {
              const info = stmt.run(...args);
              return { success: true, meta: { changes: Number(info.changes ?? 0) } };
            },
          };
        },
      };
    },
  };

  resetPagesRateLimits();
  try {
    const tNow = Date.now();
    const d1First = await takeDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1::1', { limit: 2, windowMs: 60_000, now: tNow });
    const d1Second = await takeDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1:abcd::9', { limit: 2, windowMs: 60_000, now: tNow });
    const d1Third = await takeDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1:ffff::2', { limit: 2, windowMs: 60_000, now: tNow });
    assert.equal(d1First.allowed, true);
    assert.equal(d1First.backend, 'd1');
    assert.equal(d1Second.allowed, true);
    assert.equal(d1Third.allowed, false);

    // Release decrements D1 count cleanly and window rollover resets count.
    await releaseDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1::1', { windowMs: 60_000, now: tNow });
    const afterRelease = await takeDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1::1', { limit: 3, windowMs: 60_000, now: tNow });
    assert.equal(afterRelease.allowed, true);
    const rolledOver = await takeDurableRateLimit({ REMOTE_VAULT_DB: d1 }, 'wave1-test', '2001:db8:0:1::1', { limit: 2, windowMs: 60_000, now: tNow + 65_000 });
    assert.equal(rolledOver.allowed, true);

    // functions/mcp.js rejects unsupported HTTP methods (405) and oversized text/plain bodies (413),
    // forwards x-pharmasoins-proxy-secret, and supports PHARMASOINS_MCP_ORIGIN fallback.
    const mcpPut = await mcp.onRequest({
      request: new Request('https://pharmasoins.ca/mcp', { method: 'PUT', body: '{}' }),
      env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' },
    });
    assert.equal(mcpPut.status, 405);
    assert.equal(mcpPut.headers.get('allow'), 'GET, POST, DELETE');

    const mcpBigText = await mcp.onRequest({
      request: new Request('https://pharmasoins.ca/mcp', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: 'x'.repeat(65 * 1024),
      }),
      env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.ca' },
    });
    assert.equal(mcpBigText.status, 413);

    const realFetch = globalThis.fetch;
    let forwardedHeaders = null;
    try {
      globalThis.fetch = async (url, init) => {
        forwardedHeaders = init?.headers;
        return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
      };
      const statusFallback = await statusFn.onRequest({ env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } });
      assert.equal(statusFallback.status, 200);
      const mcpOk = await mcp.onRequest({
        request: new Request('https://pharmasoins.ca/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
          body: '{}',
        }),
        env: { PHARMASOINS_MCP_ORIGIN: 'https://mcp.pharmasoins.ca', MCP_PROXY_SECRET: 'edge-proxy-secret' },
      });
      assert.equal(mcpOk.status, 200);
      assert.equal(forwardedHeaders.get('x-pharmasoins-client-ip'), '198.51.100.1');
      assert.equal(forwardedHeaders.get('x-pharmasoins-proxy-secret'), 'edge-proxy-secret');
      assert.equal(forwardedHeaders.get('x-pharmasoins-forwarded-origin'), 'https://pharmasoins.ca');

      // OAuth / well-known Pages proxies fail closed (503) without origin and forward metadata + 302 Location/Cookie cleanly
      const prmMod = await import('../functions/.well-known/oauth-protected-resource.js');
      const oidcMod = await import('../functions/.well-known/openid-configuration.js');
      const oauthMod = await import('../functions/oauth/[[path]].js');
      assert.equal((await prmMod.onRequest({ request: new Request('https://pharmasoins.ca/.well-known/oauth-protected-resource'), env: {} })).status, 503);
      assert.equal((await oidcMod.onRequest({ request: new Request('https://pharmasoins.ca/.well-known/openid-configuration'), env: {} })).status, 503);
      assert.equal((await oauthMod.onRequest({ request: new Request('https://pharmasoins.ca/oauth/unknown'), env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca' } })).status, 404);

      let oidcPath = null;
      globalThis.fetch = async (url, init) => {
        oidcPath = String(url);
        forwardedHeaders = init?.headers;
        return new Response(JSON.stringify({ issuer: 'https://pharmasoins.ca' }), {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        });
      };
      const oidcRes = await oidcMod.onRequest({
        request: new Request('https://pharmasoins.ca/.well-known/openid-configuration'),
        env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca', MCP_PROXY_SECRET: 'edge-proxy-secret' },
      });
      assert.equal(oidcRes.status, 200);
      assert.equal(oidcPath, 'https://mcp.pharmasoins.ca/.well-known/openid-configuration');
      assert.deepEqual(await oidcRes.json(), { issuer: 'https://pharmasoins.ca' });
      assert.equal(forwardedHeaders.get('x-pharmasoins-forwarded-origin'), 'https://pharmasoins.ca');
      assert.equal(forwardedHeaders.get('x-pharmasoins-proxy-secret'), 'edge-proxy-secret');

      globalThis.fetch = async (url, init) => {
        forwardedHeaders = init?.headers;
        return new Response(null, {
          status: 302,
          headers: {
            location: 'https://chatgpt.com/connector_platform_oauth_redirect?code=abc',
            'set-cookie': 'ps_oauth_csrf=; Path=/oauth; Max-Age=0; HttpOnly',
          },
        });
      };
      const oauthRedirect = await oauthMod.onRequest({
        request: new Request('https://pharmasoins.ca/oauth/authorize', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: 'invite_code=test',
        }),
        params: { path: ['authorize'] },
        env: { MCP_ORIGIN: 'https://mcp.pharmasoins.ca', MCP_PROXY_SECRET: 'edge-proxy-secret' },
      });
      assert.equal(oauthRedirect.status, 302);
      assert.equal(oauthRedirect.headers.get('location'), 'https://chatgpt.com/connector_platform_oauth_redirect?code=abc');
      assert.equal(forwardedHeaders.get('x-pharmasoins-forwarded-origin'), 'https://pharmasoins.ca');
    } finally {
      globalThis.fetch = realFetch;
    }

    // Opt-in Turnstile + global spend caps on /api/ai/questions and /api/places/search
    const turnstileAiDenied = await onAiQuestions({
      request: new Request('https://pharmasoins.ca/api/ai/questions', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.5', 'content-type': 'application/json' },
        body: JSON.stringify({ locale: 'fr', motif: 'Mal de gorge' }),
      }),
      env: { TURNSTILE_SECRET_KEY: '1x0000000000000000000000000000000AA' },
    });
    assert.equal(turnstileAiDenied.status, 403);
    assert.equal((await turnstileAiDenied.json()).code, 'auth-required');

    const placesCap1 = await onPlacesSearch({
      request: new Request('https://pharmasoins.ca/api/places/search', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.6', 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Pharmacie' }),
      }),
      env: { PLACES_STUB: '1', GLOBAL_PLACES_HOURLY_LIMIT: '1' },
    });
    assert.equal(placesCap1.status, 200);
    const placesCap2 = await onPlacesSearch({
      request: new Request('https://pharmasoins.ca/api/places/search', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.7', 'content-type': 'application/json' },
        body: JSON.stringify({ query: 'Pharmacie' }),
      }),
      env: { PLACES_STUB: '1', GLOBAL_PLACES_HOURLY_LIMIT: '1' },
    });
    assert.equal(placesCap2.status, 429);

    // /api/ai/translate strips French PII keys & RAMQ/phone/email inside dynamicQa[].id and text
    const translatedRes = await onAiTranslate({
      request: new Request('https://pharmasoins.ca/api/ai/translate', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.8', 'content-type': 'application/json' },
        body: JSON.stringify({
          sourceLocale: 'en',
          targetLocale: 'fr',
          motif: 'Sore throat call 514-555-0199',
          clinicalTexts: { nom: 'Jean Tremblay', courriel: 'jean@example.com', allergies: 'Penicillin' },
          dynamicQa: [{ id: 'ABCD12345678', question: 'Fever? RAMQ ABCD 1234 5678', answer: 'Yes' }],
        }),
      }),
      env: {},
    });
    assert.equal(translatedRes.status, 200);
    const translatedStr = await translatedRes.text();
    assert.doesNotMatch(translatedStr, /514-555-0199|Jean Tremblay|jean@example\.com|ABCD12345678|ABCD 1234 5678/);
  } finally {
    resetPagesRateLimits();
  }
});
