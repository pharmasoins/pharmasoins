// Regression tests for verified P0, P1, and P2 findings from the Dec 2026 external security/clinical audit.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { generateEvaluationDraft } from '../clinical/shared/ai-workflow-assist.mjs';
import { matchAqppClaimabilityRules } from '../clinical/shared/aqpp-claimability-data.mjs';
import { scanPublicModePii } from '../clinical/shared/pii-guard.mjs';
import { scrubOutboundText } from '../clinical/shared/privacy-pipeline.mjs';
import { createVaultMeta, unlockVaultMeta } from '../clinical/shared/vault-crypto.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const readText = (rel) => fs.readFile(path.join(ROOT, rel), 'utf8');

test('P0-1 & P0-2: intake blocks /api/ai/questions in strict offline mode, scrubs PII before online calls, and all 8 redFlagBanner locales carry 911 with zero priority promise', async () => {
  const intake = await readText('site/intake.js');
  assert.match(intake, /if \(state\.kiosk\?\.offlineOnly\)\s*\{\s*return null;\s*\}/);
  assert.match(intake, /redactPublicModePii\(rawScrubbedMotif\)/);
  const banners = [...intake.matchAll(/redFlagBanner:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.equal(banners.length, 8, 'all 8 patient locales must define redFlagBanner');
  for (const text of banners) {
    assert.match(text, /911/, `redFlagBanner missing 911: ${text}`);
    assert.doesNotMatch(
      text,
      /prioritize|priorité|prioridad|priorità|ưu tiên|κατά προτεραιότητα|优先|優先/i,
      `redFlagBanner must not promise pharmacist priority review: ${text}`,
    );
  }
});

test('P0-3: intake validates poster pk at load and uses concise calm form badge without unqualified direct-encryption claim', async () => {
  const intake = await readText('site/intake.js');
  assert.match(intake, /\^\[A-Za-z0-9_-\]\{40,46\}\\\.\[A-Za-z0-9_-\]\{40,46\}\$/);
  assert.doesNotMatch(intake, /\? 'Code QR hors ligne' : 'Envoi chiffré direct'/);
  assert.match(intake, /'Formulaire sécurisé'/);
});

test('P1-1 & P1-2: chest-pain red-flag case emits documentationOnly=true, warning-sign header first, and zero fabricated safe-care or benign follow-up sentences', async () => {
  const res = await generateEvaluationDraft({
    locale: 'fr',
    category: 'consultation',
    motif: 'Douleur à la poitrine qui serre et essoufflement depuis 1 heure',
    dynamicQa: [
      { id: 'rf_chest', question: 'Douleur thoracique ou essoufflement ?', answer: 'Oui', isRedFlag: true },
    ],
  }, { env: {} });
  assert.equal(res.ok, true);
  assert.equal(res.documentationOnly, true);
  assert.match(res.text, /S — Subjectif :\s*\n⚠️ SIGNAUX D’ALARME DÉCLARÉS/);
  assert.doesNotMatch(res.text, /Tableau compatible avec prise en charge pharmaceutique sécuritaire/i);
  assert.doesNotMatch(res.text, /Tolérance immédiate et compréhension des consignes vérifiées au comptoir/i);
  assert.equal(res.followUpSuggestion.recommended, false);
  assert.doesNotMatch(res.followUpSuggestion.rationale, /Situation stable ou bénigne/i);

  const assistSrc = await readText('clinical/shared/ai-workflow-assist.mjs');
  assert.doesNotMatch(assistSrc, /You are a Quebec clinical pharmacist\./);
  assert.doesNotMatch(assistSrc, /Tu es pharmacien clinicien au Québec\./);
  assert.match(assistSrc, /documentationOnly=true/);
});

test('P1-3: Quebec PII firewall catches dotted/spaced RAMQ, slashed/en-dash/7-digit phones, textual/2-digit DOBs, FR/EN addresses, accented/(at) emails, SIN, ALL-CAPS & family names', async () => {
  const cases = [
    ['NAM TREJ.5803.1412', 'TREJ.5803.1412'],
    ['RAMQ TREJ 58 03 14 12', 'TREJ 58 03 14 12'],
    ['rappeler au 514 555 01 99', '514 555 01 99'],
    ['joindre au 514/555-0199', '514/555-0199'],
    ['514\u2013555\u20130199', '514\u2013555\u20130199'],
    ['cell: 555-0199', '555-0199'],
    ['DDN 14-03-58', '14-03-58'],
    ['date de naissance : 14 mars 1958', '14 mars 1958'],
    ['née le 1er mars 2019', '1er mars 2019'],
    ['born March 14, 1958', 'March 14, 1958'],
    ['habite au 123, rue des Érables', '123, rue des Érables'],
    ['lives at 123 Maple Street', '123 Maple Street'],
    ['habite H0H.0H0', 'H0H.0H0'],
    ['rené.côté@courriel.example', 'rené.côté@courriel.example'],
    ['jean.tremblay (at) courriel.example', 'jean.tremblay (at) courriel.example'],
    ['Mme TREMBLAY se plaint de toux', 'TREMBLAY'],
    ['Ginette Bouchard se plaint de toux', 'Ginette Bouchard'],
    ['ma fille Océane a de la fièvre', 'Océane'],
    ['NAS 046 454 286', '046 454 286'],
  ];

  let leakedPipeline = 0;
  for (const [sample, forbidden] of cases) {
    const { scrubbedText } = scrubOutboundText(sample);
    if (scrubbedText.includes(forbidden)) leakedPipeline += 1;
  }
  assert.equal(leakedPipeline, 0, 'scrubOutboundText must redact all 19 realistic Quebec PII patterns');

  const guardCases = cases.filter(([s]) => !s.startsWith('Ginette Bouchard'));
  let missedGuard = 0;
  for (const [sample] of guardCases) {
    const res = scanPublicModePii(sample);
    if (!res.blocked) missedGuard += 1;
  }
  assert.equal(missedGuard, 0, 'scanPublicModePii must block all structured/salutation/family/address PII patterns');

  // Public PII override button must not exist in tableau.html.
  const tableauHtml = await readText('site/tableau.html');
  assert.doesNotMatch(tableauHtml, /id="public-pii-override-btn"/);
  assert.doesNotMatch(tableauHtml, /Rédacter automatiquement/);
});

test('P1-5 & P1-6: static 911/811 links exist on patient/404 pages and privacy consent exists in all 8 locales', async () => {
  for (const rel of ['site/formulaire.html', 'site/demandes.html', 'site/remise.html', 'site/404.html']) {
    const html = await readText(rel);
    assert.match(html, /href="tel:911"/, `${rel} missing tel:911`);
    assert.match(html, /href="tel:811"/, `${rel} missing tel:811`);
  }
  const handoff = await readText('site/consultation-handoff.js');
  for (const loc of ['fr:', 'en:', 'vi:', 'es:', 'el:', 'it:', "'zh-Hans':", "'zh-Hant':"]) {
    assert.ok(handoff.includes(loc), `PRIVACY_CONSENT_COPY missing locale ${loc}`);
  }
});

test('P1-11: unlockVaultMeta rejects tampered inboxIdentity.publicJwk (vault-inbox-key-mismatch)', async () => {
  const created = await createVaultMeta({
    pharmacy: { name: 'Pharmacie Tamper Test' },
    accessMode: 'passphrase',
    passphrase: 'Mot-de-passe-super-solide-2026!',
  });
  const roguePair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const roguePub = await crypto.subtle.exportKey('jwk', roguePair.publicKey);
  const tampered = structuredClone(created.meta);
  tampered.inboxIdentity.publicJwk = { kty: 'EC', crv: 'P-256', x: roguePub.x, y: roguePub.y };

  await assert.rejects(
    () => unlockVaultMeta(tampered, 'Mot-de-passe-super-solide-2026!'),
    /vault-inbox-key-mismatch/,
  );

  const valid = await unlockVaultMeta(created.meta, 'Mot-de-passe-super-solide-2026!');
  assert.equal(valid.inboxPublicJwk.x, created.meta.inboxIdentity.publicJwk.x);
  assert.equal(valid.inboxPublicJwk.y, created.meta.inboxIdentity.publicJwk.y);
});

test('P2-8: AQPP claimability ignores negated keywords such as "pas de fièvre"', () => {
  const matches = matchAqppClaimabilityRules({
    motif: 'Brûlure en urinant depuis hier, pas de fièvre',
    category: 'consultation',
  }, 'uti');
  for (const m of matches) {
    assert.doesNotMatch(String(m.reason ?? ''), /\bfievre\b/i, `negated keyword matched in ${m.rule}: ${m.reason}`);
  }
});
