import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  CQL_BYOK_DEFAULT_ENDPOINT,
  buildCqlDpaRequestDraft,
  buildCqlOwnerApprovalDraft,
  testCqlByokConnection,
} from '../clinical/shared/byok-client.mjs';

const ROOT = new URL('..', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, ROOT), 'utf8');

function fakeResponse({ status = 200, headers = {}, body = { choices: [{ message: { content: 'OK' } }] } }) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => map.get(String(name).toLowerCase()) ?? null },
    async json() {
      return body;
    },
  };
}

test('buildCqlDpaRequestDraft formats exact Paul Cozzolino subject, 4 Section 04 fields, and 3 email launchers', () => {
  const draft = buildCqlDpaRequestDraft({
    legalName: 'Pharmacie Exemple inc.\r\nBcc: evil@example.invalid',
    registeredAddress: '123 rue Exemple, Montréal (Québec) H2R 1W8',
    signatoryNameTitle: 'Dre Camille Gagnon, pharmacienne propriétaire',
    rprpNameEmail: 'Dre Camille Gagnon (rprp@pharmacie-exemple.example)',
    cqlAccountEmail: 'cql@pharmacie-exemple.example',
    locale: 'fr',
  });

  assert.equal(draft.to, 'privacy@cql.ca');
  assert.equal(draft.cc, 'paul@cql.ca');
  assert.equal(draft.subject, 'Law 25 / LRSSS art. 77 DPA — Pharmacie Exemple inc. Bcc: evil@example.invalid');
  assert.doesNotMatch(draft.subject, /[\r\n]/);
  assert.match(draft.body, /123 rue Exemple, Montréal \(Québec\) H2R 1W8/);
  assert.match(draft.body, /Dre Camille Gagnon, pharmacienne propriétaire/);
  assert.match(draft.body, /rprp@pharmacie-exemple\.example/);
  assert.match(draft.body, /cql@pharmacie-exemple\.example/);
  assert.match(draft.body, /sovereign_models/);
  assert.match(draft.body, /X-CQL-Serving-Region: CA-BC/);
  assert.match(draft.body, /X-CQL-Capacity-Class: cql-hardware/);
  assert.match(draft.body, /https:\/\/app\.cql\.ca\/account\/keys#bc-pinning/);
  assert.match(draft.body, /page 5/i);
  assert.match(draft.fullText, /Law 25 \/ LRSSS art\. 77 DPA —/);
  assert.match(draft.gmailHref(), /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&to=privacy%40cql\.ca/);
  assert.match(draft.mailtoHref(), /^mailto:privacy%40cql\.ca\?cc=paul%40cql\.ca&subject=Law%2025/);
});

test('buildCqlOwnerApprovalDraft uses plain Quebec French with zero em dashes, zero hardcoded CQL promo guarantees, and 3 launchers', () => {
  const fr = buildCqlOwnerApprovalDraft({
    legalName: 'Pharmacie Exemple inc.',
    registeredAddress: '123 rue Exemple, Montréal (Québec) H2R 1W8',
    signatoryNameTitle: 'Dre Camille Gagnon, pharmacienne propriétaire',
    rprpNameEmail: 'Dre Camille Gagnon (rprp@pharmacie-exemple.example)',
    cqlAccountEmail: 'cql@pharmacie-exemple.example',
    locale: 'fr',
  });

  assert.doesNotMatch(fr.subject, /—/);
  assert.doesNotMatch(fr.body, /—/);
  assert.match(fr.body, /https:\/\/pharmasoins\.ca\/fiche-proprietaire/);
  assert.match(fr.body, /https:\/\/cql\.ca/);
  assert.doesNotMatch(fr.body, /50\s*\$|\$50|crédit garanti|200\s*\$/i);
  assert.match(fr.body, /Pharmacie Exemple inc\./);
  assert.match(fr.body, /privacy@cql\.ca/);
  assert.match(fr.gmailHref(), /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&su=/);
  assert.match(fr.mailtoHref(), /^mailto:\?subject=/);
});

test('testCqlByokConnection checks GET /v1/auth/key first (0 tokens) and reports all 4 color-coded states', async () => {
  const baseCfg = {
    cqlEnabled: true,
    cqlApiKey: 'cql-test-key',
    cqlEndpoint: CQL_BYOK_DEFAULT_ENDPOINT,
  };

  // Zero-token unpinned sovereign_models warning must NOT call /chat/completions.
  const unpinnedCalls = [];
  const zeroTokenWarn = await testCqlByokConnection(baseCfg, {
    fetchImpl: async (url, init) => {
      unpinnedCalls.push({ url, method: init?.method || 'GET' });
      return fakeResponse({
        status: 200,
        body: { sovereign_models: [] },
      });
    },
  });
  assert.equal(unpinnedCalls.length, 1);
  assert.match(unpinnedCalls[0].url, /\/auth\/key$/);
  assert.equal(unpinnedCalls[0].method, 'GET');
  assert.equal(zeroTokenWarn.ok, false);
  assert.equal(zeroTokenWarn.tone, 'warn');
  assert.equal(zeroTokenWarn.unpinnedWarning, true);
  assert.equal(zeroTokenWarn.zeroTokenCheck, true);
  assert.match(zeroTokenWarn.messageFr, /app\.cql\.ca\/account\/keys#bc-pinning/);
  assert.match(zeroTokenWarn.messageEn, /app\.cql\.ca\/account\/keys#bc-pinning/);

  // Pinned sovereign_models proceeds to live CA-BC / cql-hardware completion probe.
  let capturedBody = null;
  const okUrls = [];
  const okRes = await testCqlByokConnection(baseCfg, {
    fetchImpl: async (url, init) => {
      okUrls.push(url);
      if (url.endsWith('/auth/key')) {
        return fakeResponse({
          status: 200,
          body: { sovereign_models: ['Digby-Dart-1', 'DeepSeek-V4.1-Flash-1214'] },
        });
      }
      capturedBody = JSON.parse(init.body);
      return fakeResponse({
        status: 200,
        headers: {
          'X-CQL-Serving-Region': 'CA-BC',
          'X-CQL-Capacity-Class': 'cql-hardware',
        },
      });
    },
  });
  assert.equal(okUrls.length, 2);
  assert.match(okUrls[0], /\/auth\/key$/);
  assert.match(okUrls[1], /\/chat\/completions$/);
  assert.equal(capturedBody.max_tokens, 1);
  assert.equal(capturedBody.messages[0].content, 'OK');
  assert.equal(okRes.ok, true);
  assert.equal(okRes.pinned, true);
  assert.equal(okRes.tone, 'ok');
  assert.match(okRes.messageFr, /CA-BC/);
  assert.match(okRes.messageFr, /Colombie-Britannique|C\.-B\./);

  const warnRes = await testCqlByokConnection(baseCfg, {
    fetchImpl: async () => fakeResponse({ status: 200, headers: {} }),
  });
  assert.equal(warnRes.ok, false);
  assert.equal(warnRes.pinned, false);
  assert.equal(warnRes.tone, 'warn');
  assert.equal(warnRes.unpinnedWarning, true);
  assert.match(warnRes.messageFr, /sovereign_models/);
  assert.match(warnRes.messageFr, /app\.cql\.ca\/account\/keys#bc-pinning/);
  assert.match(warnRes.messageFr, /privacy@cql\.ca/);

  const authRes = await testCqlByokConnection(baseCfg, {
    fetchImpl: async () => fakeResponse({ status: 401 }),
  });
  assert.equal(authRes.ok, false);
  assert.equal(authRes.tone, 'error');
  assert.equal(authRes.status, 401);
  assert.match(authRes.messageFr, /401/);

  const failClosedRes = await testCqlByokConnection(baseCfg, {
    fetchImpl: async () => fakeResponse({ status: 503 }),
  });
  assert.equal(failClosedRes.ok, false);
  assert.equal(failClosedRes.tone, 'error');
  assert.equal(failClosedRes.sovereignUnavailable, true);
  assert.equal(failClosedRes.status, 503);
  assert.match(failClosedRes.messageFr, /503/);
  assert.match(failClosedRes.messageFr, /hors du Canada/i);
});

test('tableau.html exposes the strictly local 4-field CQL & Owner helper with 3 webmail-safe buttons each', () => {
  const html = read('site/tableau.html');
  for (const id of [
    'cql-helper-privacy-badge',
    'cql-helper-legal-name',
    'cql-helper-address',
    'cql-helper-signatory',
    'cql-helper-rprp',
    'cql-helper-account-email',
    'cql-owner-copy-btn',
    'cql-owner-gmail-btn',
    'cql-owner-mailto-btn',
    'byok-cql-copy-btn',
    'cql-dpa-gmail-btn',
    'byok-cql-prefill-btn',
    'byok-cql-owner-sheet-link',
    'byok-cql-bc-pinning-link',
    'wiz-cql-bc-pinning-link',
    'byok-cql-test-btn',
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing #${id} in site/tableau.html`);
  }
  assert.match(html, /https:\/\/app\.cql\.ca\/account\/keys#bc-pinning/);
  assert.match(html, /web_search[\s\S]*web_fetch[\s\S]*web_research/);
  assert.match(html, /Ces infos restent dans votre navigateur et ne sont jamais envoyées à Pharmasoins\./);
  assert.match(html, /Vérifier la connexion Canada \(C\.-B\.\)/);
  assert.match(html, /href="\/fiche-proprietaire"/);
});

test('professionnel.html uses 2-level onboarding ladder, hides crypto jargon inside collapsible details, and gates Brave flag conditionally', () => {
  const html = read('site/professionnel.html');
  assert.match(html, /id="pro-onboarding-ladder"/);
  assert.match(html, /id="pro-level-1"/);
  assert.match(html, /id="pro-level-2"/);
  assert.match(html, /id="pro-owner-sheet-link"[^>]*href="\/fiche-proprietaire"/);
  assert.match(html, /<details id="pro-tech-details" class="pro-tech-details">/);

  // Duplicate first-visit hint is gone, Demo mode is a compact tertiary action, and RAMQ spans keep a literal space.
  assert.doesNotMatch(html, /pro-first-timer-hint/);
  assert.match(html, /<a class="button secondary pro-demo-btn" id="pro-demo-mode-link" href="\/tableau\?demo=1">Mode démo<\/a>/);
  assert.match(html, /<\/span> <span>Pharmasoins ne calcule aucun montant/);
  assert.doesNotMatch(read('site/site-lang.js'), /firstTimerHint|pro-first-timer-hint/);

  const beforeDetails = html.split('<details id="pro-tech-details"')[0];
  assert.doesNotMatch(beforeDetails, /AES-256-GCM|PBKDF2|SHA-256|GNU GPLv3|AS-IS/);
  assert.match(html, /<details id="pro-tech-details"[\s\S]*AES-256-GCM[\s\S]*PBKDF2-SHA-256[\s\S]*GNU GPLv3[\s\S]*\/contrat-art77/);

  // Brave flag remains hidden by default and only revealed when showDirectoryPicker is unavailable.
  assert.match(html, /id="pro-copy-brave-flag"[^>]*hidden/);
  const accessJs = read('site/pharmacy-access.js');
  assert.match(accessJs, /!browserInfo\.supported[\s\S]*const brave = browserInfo\.isBrave === true;[\s\S]*if \(brave && copyBraveFlag\)/);
});

test('fiche-proprietaire.html answers all 5 owner questions cleanly with strict CSP, no promo guarantees, and 911/811 notice', () => {
  const html = read('site/fiche-proprietaire.html');
  const buildScript = read('scripts/build-pages.mjs');

  assert.match(buildScript, /'\/fiche-proprietaire\.html'/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, 'fiche-proprietaire.html must have zero inline scripts');
  assert.doesNotMatch(html, /\sstyle="/i, 'fiche-proprietaire.html must have zero inline styles');
  assert.doesNotMatch(html, /PharmaSoins/, 'Brand capitalization must be Pharmasoins');
  assert.doesNotMatch(html, /50\s*\$|\$50|crédit garanti|200\s*\$/i, 'No hardcoded CQL credit guarantees');
  assert.doesNotMatch(html, /certifi[ée]\s+(Loi 25|LRSSS|Santé Québec)/i, 'No certification claims');

  // New prose in the main owner sheet must avoid em dashes.
  const articleMatch = html.match(/<article class="owner-sheet-doc"[\s\S]*?<\/article>/);
  assert.ok(articleMatch, 'Missing .owner-sheet-doc article');
  assert.doesNotMatch(articleMatch[0], /—/, 'Owner sheet prose must not contain em dashes');

  for (const id of ['owner-q1-title', 'owner-q2-title', 'owner-q3-title', 'owner-q4-title', 'owner-q5-title']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /911/);
  assert.match(html, /Info-Santé 811/);
  assert.match(html, /<!--email_off-->[\s\S]*privacy@cql\.ca[\s\S]*<!--\/email_off-->/);
  assert.match(html, /https:\/\/cql\.ca/);
  assert.match(html, /\/fiche-proprietaire\.js/);
});

test('Wave 1 professionnel layout, CQL is not mislabelled as 55 protocols, and non-affiliation notices are present', () => {
  const professionnel = read('site/professionnel.html');
  const flowPos = professionnel.indexOf('class="flow-steps"');
  const ladderPos = professionnel.indexOf('id="pro-onboarding-ladder"');
  assert.ok(flowPos > 0 && ladderPos > flowPos, 'flow-steps must appear before #pro-onboarding-ladder');

  assert.match(professionnel, /id="pro-demo-mode-link" href="\/tableau\?demo=1"/);
  const level2 = professionnel.match(/<article id="pro-level-2"[\s\S]*?<\/article>/);
  assert.ok(level2, 'missing #pro-level-2');
  assert.match(level2[0], /href="https:\/\/cql\.ca"/);

  for (const [rel, text] of [
    ['site/professionnel.html', professionnel],
    ['site/fiche-proprietaire.html', read('site/fiche-proprietaire.html')],
    ['clinical/shared/byok-client.mjs', read('clinical/shared/byok-client.mjs')],
  ]) {
    assert.doesNotMatch(text, /55\s+(?:protocoles|protocols)/i, `${rel} must not reference 55 protocols`);
  }

  for (const rel of ['site/contrat-art77.html', 'site/fiche-proprietaire.html', 'site/faq.html']) {
    assert.match(read(rel), /aucune affiliation/i, `${rel} must include the CQL non-affiliation notice`);
  }
  const tableau = read('site/tableau.html');
  const complianceDialog = tableau.match(/<dialog id="compliance-sign-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(complianceDialog, 'missing #compliance-sign-dialog');
  assert.match(complianceDialog[0], /aucune affiliation/i, '#compliance-sign-dialog must include the CQL non-affiliation notice');
});

test('adoption-loi25-pharmacie.md and contrat-art77.html sync Paul Cozzolino exact 4-step CQL workflow', () => {
  const md = read('docs/adoption-loi25-pharmacie.md');
  const art77 = read('site/contrat-art77.html');

  for (const content of [md, art77]) {
    assert.match(content, /Law 25 \/ LRSSS art\. 77 DPA — \[Nom légal de la pharmacie\]/);
    assert.match(content, /https:\/\/app\.cql\.ca\/account\/keys#bc-pinning/);
    assert.match(content, /web_search/);
    assert.match(content, /page 5/i);
    assert.match(content, /privacy@cql\.ca/);
    assert.match(content, /sovereign_models/);
    assert.match(content, /\/fiche-proprietaire/);
  }
});
