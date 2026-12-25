// Public legal/notice checks for the Cloudflare slice. These are content checks, not legal approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentTerms, TERMS_VERSION, TERMS_STATUS } from '../cloudflare/worker/terms.mjs';
import { readiness } from '../cloudflare/worker/readiness.mjs';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test("the public participation conditions are operational v1 and do not overclaim legal compliance", async () => {
  const page = read('site/conditions.html');
  const doc = read('docs/legal/conditions-participation-pharmacie.md');
  for (const text of [page, doc]) {
    assert.doesNotMatch(text, /brouillon/i);
    assert.match(text, /2026-12-04-v1/);
    assert.match(text, /préjudice corporel/);
    assert.match(text, /faute lourde/);
    assert.match(text, /aucun délai/i);
    assert.doesNotMatch(text, /Loi 25 conforme|Loi 25 compliant|entièrement conforme|certifié/i);
    assert.doesNotMatch(text, /renonciation totale|waive all liability|libère de toute responsabilité/i);
  }
  // The terms page exposes the unified patient/pharmacist navigation and zero-intermediary guide.
  // Accept either valid HTML attribute quote style so a formatting-only rewrite cannot break it.
  assert.match(page, /href=["']\/patient["']/);
  assert.match(page, /href=["']\/professionnel["']/);
  assert.match(page, /href=["']\/contrat-art77["']/);
});

test("the patient notice appears once on /patient and never repeats inside the intake", () => {
  const patient = read('site/patient.html');
  const html = read('site/formulaire.html');
  const script = read('site/intake.js');
  const notice = patient.indexOf('class="safety"');
  assert.ok(notice > 0, 'the notice is present on /patient');
  assert.equal((patient.match(/class="safety"/g) ?? []).length, 1, 'the notice appears once');
  assert.doesNotMatch(html, /non-urgent-notice|tracking-safety|class="safety"/, 'intake carries no repeated 911/811 notice');
  assert.match(script, /nonUrgentNotice:/);
  for (const key of ['fr', 'en', 'vi', 'es', 'el', 'it', "'zh-Hans'", "'zh-Hant'"]) {
    assert.ok(script.includes(`${key}: {`), key);
  }
  assert.match(script, /911/);
  assert.match(script, /811/);
});

test("registration requires explicit, unpreselected terms and authority acknowledgements", () => {
  const html = read('site/inscription.html');
  assert.match(html, /<input type="checkbox" id="r-terms"/);
  assert.doesNotMatch(html, /id="r-terms"[^>]*checked/);
  assert.match(html, /je confirme être autorisé à inscrire cette pharmacie\./i);
  assert.doesNotMatch(html, /accès téléphonique indépendant/);
  assert.match(html, /href="\/conditions"/);
  assert.match(html, /id="terms-version"/);
  const script = read('site/register.js');
  assert.match(script, /if \(!\$\('r-terms'\)\.checked\)/);
  assert.match(script, /authority: true/);
  assert.match(script, /const termsVersion = \$\('terms-version'\)\?\.textContent/);
  assert.doesNotMatch(script, /hash:/, 'the client never supplies the terms hash');
});

test("the served terms payload is the operational v1 and records its legal review state", async () => {
  assert.equal(TERMS_VERSION, '2026-12-04-v1');
  assert.equal(TERMS_STATUS, 'active');
  const terms = await currentTerms();
  assert.equal(terms.version, TERMS_VERSION);
  assert.equal(terms.status, TERMS_STATUS);
  assert.equal(terms.legalReview.state, 'operational-v1');
  assert.match(terms.hash, /^[a-f0-9]{64}$/);
  assert.match(read('site/conditions.html'), new RegExp(TERMS_VERSION));
  // The encryption paragraph describes envelope encryption and the central key/JS trust limit; it
  // must not claim an unconditional end-to-end encryption of the whole service.
  const encryption = terms.encryption.join(' ');
  assert.match(encryption, /chiffrées entre le navigateur et le connecteur/);
  assert.match(encryption, /ne garantit pas un chiffrement de bout en bout du service complet/);
  assert.match(encryption, /poste central compromis/);
  assert.doesNotMatch(encryption, /sont chiffrées de bout en bout entre le navigateur/);
  assert.match(read('site/conditions.html'), /ne garantit\s+pas un chiffrement de bout en bout du service complet/);
});

test("readiness is hard-blocked and a config flag is reported, not honoured", () => {
  const base = readiness({});
  assert.equal(base.realPatientReady, false);
  assert.ok(base.gates.length >= 10);
  assert.ok(base.gates.every((gate) => gate.status === 'unresolved'));
  const attempted = readiness({ REAL_PATIENT_READY: 'true', REAL_PATIENT_DATA: 'true' });
  assert.equal(attempted.realPatientReady, false);
  assert.deepEqual(attempted.ignoredReadinessConfiguration.sort(), ['REAL_PATIENT_DATA', 'REAL_PATIENT_READY']);
});
