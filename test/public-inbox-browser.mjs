// End-to-end Playwright test for automatic zero-knowledge waiting-room QR delivery:
// - Brand-new pharmacy (no cloud account) generates a waiting-room QR on /tableau.
// - Patient scans/opens it on mobile (390px) -> encrypted submission lands automatically on the
//   pharmacy dashboard (both Horaire & Consultations), ephemeral server blob is deleted, and
//   claiming the deduplicated PSV1: backup QR via Horaire's Scanner QR button creates zero duplicates.
// - Strict offline mode (&offline=1) falls back cleanly to offline PSV1: QR with no false "Formulaire envoyé" stepper.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { buildPages } from '../scripts/build-pages.mjs';
import { startVaultServer } from '../scripts/pharmacy-vault-server.mjs';
import { analyzeConsultation, assistConsultation } from '../clinical/shared/ai-clinical.mjs';

const require = createRequire(import.meta.url);
const jsQR = require(process.env.JSQR_MODULE || 'jsqr');
const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'public-inbox-browser-'));
const distDir = path.join(dir, 'dist');
const vaultDir = path.join(dir, 'vault');
const remoteVaultDir = path.join(dir, 'remote-vault');
buildPages({ outDir: distDir });
const srv = await startVaultServer({
  dir: vaultDir,
  distDir,
  remoteVaultDir,
  enableRemoteVault: true,
  port: 0,
  host: '127.0.0.1',
});

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--no-sandbox'],
});

const pageErrors = [];
const consoleErrors = [];

async function openContext(viewport = { width: 1440, height: 900 }, { pair = true } = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  ctx.on('page', (page) => {
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/Failed to load resource.*404/.test(text)) return;
      consoleErrors.push(text);
    });
  });
  await ctx.route('**/api/ai/assist', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const result = await assistConsultation(body, { env: {} });
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(result) });
  });
  await ctx.route('**/api/ai/analyze', async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const result = await analyzeConsultation(body, { env: {} });
    await route.fulfill({ status: 200, contentType: 'application/json; charset=utf-8', body: JSON.stringify(result) });
  });
  if (pair) {
    const pairPage = await ctx.newPage();
    await pairPage.goto(`${srv.origin}/tableau?ws_pair=${encodeURIComponent(srv.createPairingCode())}`);
    await pairPage.close();
  }
  return ctx;
}

function decodePngQr(pngBuffer) {
  const parsed = PNG.sync.read(pngBuffer);
  const decoded = jsQR(new Uint8ClampedArray(parsed.data), parsed.width, parsed.height, {
    inversionAttempts: 'attemptBoth',
  });
  return decoded?.data ?? null;
}

async function fillAndSubmitPatientForm(page, { firstName, lastName, phone, ramq, sex, reason }) {
  await page.locator('#view-form').waitFor({ state: 'visible' });
  await page.locator('#public-reason').fill(reason);
  await page.locator('#stage-next').click();
  await page.locator('#stage-next').click();
  await page.locator('#stage-next').click();
  await page.locator('#private-firstName').fill(firstName);
  await page.locator('#private-lastName').fill(lastName);
  await page.locator('#private-phone').fill(phone);
  await page.locator('#private-ramq').fill(ramq);
  await page.locator(`#private-sex button[data-value="${sex}"]`).click();
  await page.locator('#stage-next').click();
  await page.locator('#storage-consent').check();
  await page.locator('#patient-privacy-consent').check();
  await page.locator('#handoff-submit').click();
}

async function countPubInboxFiles(rootDir) {
  const blobsRoot = path.join(rootDir, 'blobs');
  let total = 0;
  let dirs;
  try {
    dirs = await fs.readdir(blobsRoot, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of dirs) {
    if (!entry.isDirectory() || !entry.name.startsWith('pub-')) continue;
    const pubIn = path.join(blobsRoot, entry.name, 'pubinbox');
    try {
      const files = await fs.readdir(pubIn);
      total += files.length;
    } catch { /* ignore */ }
  }
  return total;
}

try {
  // 1. Pharmacy initializes local workspace on /tableau with zero cloud account.
  const pharmCtx = await openContext({ width: 1440, height: 900 });
  const pharm = await pharmCtx.newPage();
  await pharm.goto(`${srv.origin}/tableau`);
  await pharm.locator('#vault-create-form').waitFor({ state: 'visible' });
  await pharm.locator('#vault-create-name').fill('Uniprix Nada Test');
  await pharm.locator('#vault-create-passphrase').fill('PublicInboxTest2026!');
  await pharm.locator('#vault-create-confirm').fill('PublicInboxTest2026!');
  await pharm.locator('#vault-create-submit').click();
  await pharm.locator('#vault-recovery-panel').waitFor({ state: 'visible' });
  await pharm.locator('#vault-recovery-ack').check();
  await pharm.locator('#vault-recovery-continue').click();
  await pharm.locator('#dashboard').waitFor({ state: 'visible' });
  await pharm.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');
  await pharm.locator('#schedule-claim-open').waitFor({ state: 'visible' });

  // Open Code QR patient dialog on Horaire and capture waiting-room URL.
  await pharm.locator('#qr-print-open').click();
  await pharm.locator('#patient-qr-dialog[open]').waitFor();
  const waitingRoomUrl = await pharm.locator('#patient-qr-link').getAttribute('href');
  assert.match(waitingRoomUrl, /\/formulaire#mode=qr&patient=1/);
  assert.doesNotMatch(waitingRoomUrl, /offline=1/);
  await pharm.locator('#patient-qr-close').click();
  await pharm.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  // 2. Patient opens waiting-room QR on mobile (390px) -> automatic encrypted delivery -> optional backup QR.
  const patientCtx = await openContext({ width: 390, height: 844 }, { pair: false });
  const patient = await patientCtx.newPage();
  await patient.goto(waitingRoomUrl);
  await patient.locator('#kiosk-status-badge').waitFor({ state: 'visible' });
  assert.match(await patient.locator('#kiosk-status-badge').innerText(), /Envoi encrypté direct/i);

  await fillAndSubmitPatientForm(patient, {
    firstName: 'Nadia',
    lastName: 'EnLigne',
    phone: '5145550199',
    ramq: 'ENLN92041500',
    sex: 'female',
    reason: 'Renouvellement inhalateur',
  });

  await patient.locator('#direct-sent-box').waitFor({ state: 'visible' });
  assert.match(await patient.locator('#direct-sent-note').innerText(), /Uniprix Nada Test/);
  assert.equal(await patient.locator('#handoff-tracking-card').isVisible(), true, 'local zero-knowledge progress card is live');
  assert.equal(await patient.locator('#handoff-progress-list li').count(), 6);
  const readStates = (page, sel) => page.evaluate((selector) => Array.from(document.querySelectorAll(`${selector} li`))
    .map((li) => li.dataset.state), sel);
  assert.deepEqual(await readStates(patient, '#handoff-progress-list'), ['done', 'current', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(await patient.locator('#direct-track-box').isVisible(), true, 'resume tracking link offered');
  const resumeUrl = await patient.locator('#direct-track-open').getAttribute('data-resume-url');
  assert.ok(resumeUrl && resumeUrl.includes('/suivi#mb=pub-'), `expected a resume URL, got ${resumeUrl}`);
  const resumePage = await patientCtx.newPage();
  await resumePage.goto(resumeUrl);
  await resumePage.waitForFunction(() => document.querySelectorAll('#suivi-progress li').length === 6);
  assert.match(await resumePage.locator('#suivi-status').innerText(), /Reçue/);
  assert.deepEqual(await readStates(resumePage, '#suivi-progress'), ['done', 'current', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(await resumePage.locator('#handoff-notify-box').isVisible(), false, 'no web-push box on direct drop');
  assert.equal(await patient.locator('#qr-result').isVisible(), false, 'backup QR starts collapsed');
  await patient.locator('#direct-backup-qr-toggle').waitFor({ state: 'visible' });

  const patientOverflow = await patient.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(patientOverflow <= 0, `mobile receipt overflows at 390px by ${patientOverflow}px`);

  await patient.locator('#direct-backup-qr-toggle').click();
  await patient.locator('#qr-result').waitFor({ state: 'visible' });
  const backupDecodedUrl = decodePngQr(await patient.locator('#handoff-qr').screenshot());
  assert.ok(backupDecodedUrl && backupDecodedUrl.startsWith(`${srv.origin}/remise#v=PSV1:`),
    `expected backup PSV1: QR URL, got ${backupDecodedUrl}`);

  // 3. Pharmacy dashboard automatically receives & decrypts within polling window -> Horaire & Consultations, server deleted.
  await pharm.locator('#incoming-toast').waitFor({ state: 'visible', timeout: 15_000 });
  assert.match(await pharm.locator('#incoming-toast-title').innerText(), /Nadia EnLigne/);
  await pharm.waitForFunction(() => /Nadia EnLigne/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  assert.equal(await countPubInboxFiles(remoteVaultDir), 0, 'encrypted blob must be deleted from server immediately after pull');

  // Switch to Consultations tab and confirm arrival.
  await pharm.locator('button[data-panel="cases"]').click();
  await pharm.waitForFunction(() => /Nadia EnLigne/.test(document.getElementById('case-list')?.textContent ?? ''));
  assert.equal(await pharm.locator('#case-list > li').count(), 1);

  // Switch back to Horaire, click Scanner QR patient, and claim the deduplicated backup PSV1: QR -> zero duplicates.
  await pharm.locator('button[data-panel="schedule"]').click();
  await pharm.locator('#schedule-claim-open').click();
  await pharm.locator('#claim-dialog[open]').waitFor();
  await pharm.locator('#claim-ref').fill(backupDecodedUrl);
  await pharm.locator('#claim-confirm').click();
  await pharm.locator('#case-detail').waitFor({ state: 'visible' });
  assert.equal(await pharm.locator('#case-list > li').count(), 1, 'claiming backup PSV1: QR must deduplicate');

  // Live QR progression across received -> tech_confirmed -> pharmacist_eval -> intervention -> completed,
  // and verifying patientSummary persists & publishes reliably on Terminer without clicking Enregistrer again.
  assert.equal(await pharm.locator('#ai-decision-card').isVisible(), false, 'Pharmacist AI waits for Tech confirm');
  await pharm.locator('#tech-initials').fill('AB');
  await pharm.locator('#tech-confirm-btn').click();
  await pharm.waitForFunction(() => /transmise au pharmacien/.test(document.getElementById('tech-message')?.textContent ?? ''));
  await pharm.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });

  await resumePage.locator('#suivi-refresh').click();
  await resumePage.waitForFunction(() => document.querySelectorAll('#suivi-progress li')[1]?.dataset?.state === 'done');
  assert.deepEqual(await readStates(resumePage, '#suivi-progress'), ['done', 'done', 'current', 'pending', 'pending', 'pending']);
  await patient.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await patient.waitForFunction(() => document.querySelectorAll('#handoff-progress-list li')[1]?.dataset?.state === 'done');
  assert.deepEqual(await readStates(patient, '#handoff-progress-list'), ['done', 'done', 'current', 'pending', 'pending', 'pending']);

  // Generate evaluation + save intervention -> pharmacist_eval & intervention both done on /suivi and #handoff-tracking-card.
  await pharm.locator('#eval-ai-generate-btn').click();
  await pharm.waitForFunction(() => /S — Subjectif/.test(document.getElementById('eval-assessment')?.value ?? ''));
  await pharm.locator('#intervention-patient-summary').fill('Prenez 2 bouffées au besoin et évitez les déclencheurs.');
  await pharm.locator('#intervention-save-btn').click();
  await pharm.waitForFunction(() => /Attaché et synchronisé/.test(document.getElementById('patient-summary-sync-badge')?.textContent ?? ''));

  await resumePage.locator('#suivi-refresh').click();
  await resumePage.waitForFunction(() => /Prenez 2 bouffées/.test(document.getElementById('suivi-summary-text')?.textContent ?? ''));
  assert.deepEqual(await readStates(resumePage, '#suivi-progress'), ['done', 'done', 'done', 'done', 'current', 'pending']);
  assert.match(new URL(resumePage.url()).hash, /^#mb=pub-/, 'Actualiser button preserves capability hash');
  await patient.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await patient.waitForFunction(() => /Prenez 2 bouffées/.test(document.getElementById('handoff-summary-text')?.textContent ?? ''));
  assert.deepEqual(await readStates(patient, '#handoff-progress-list'), ['done', 'done', 'done', 'done', 'current', 'pending']);

  // Edit patientSummary WITHOUT clicking Enregistrer again, then complete via Aucun suivi -> Terminer:
  // Terminer must persist & publish the edited summary and move both /suivi and #handoff-tracking-card to completed.
  if (await pharm.locator('#section-pharmacist-eval').evaluate((el) => el.classList.contains('is-collapsed'))) {
    await pharm.locator('.stage-collapse-btn[data-collapse-section="section-pharmacist-eval"]').click();
  }
  await pharm.locator('#intervention-patient-summary').waitFor({ state: 'visible' });
  await pharm.locator('#intervention-patient-summary').fill('Prenez 2 bouffées au besoin, rincez la bouche après chaque dose et consultez si essoufflement.');
  await pharm.waitForFunction(() => /Modifications non enregistrées/.test(document.getElementById('patient-summary-sync-badge')?.textContent ?? ''));
  await pharm.locator('#no-followup-btn').click();
  await pharm.locator('#complete-confirm-dialog[open]').waitFor();
  await pharm.locator('#complete-confirm-ok').click();
  await pharm.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });
  await pharm.waitForFunction(() => document.getElementById('case-elapsed-timer')?.dataset?.stopped === 'true');

  await resumePage.locator('#suivi-refresh').click();
  await resumePage.waitForFunction(() => /rincez la bouche/.test(document.getElementById('suivi-summary-text')?.textContent ?? ''));
  await resumePage.waitForFunction(() => document.getElementById('suivi-status')?.dataset?.status === 'done');
  assert.match(await resumePage.locator('#suivi-status').innerText(), /Terminée/);
  assert.deepEqual(await readStates(resumePage, '#suivi-progress'), ['done', 'done', 'done', 'done', 'done', 'done']);
  await patient.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await patient.waitForFunction(() => /rincez la bouche/.test(document.getElementById('handoff-summary-text')?.textContent ?? ''));
  assert.deepEqual(await readStates(patient, '#handoff-progress-list'), ['done', 'done', 'done', 'done', 'done', 'done']);
  await resumePage.close();
  await patient.reload().catch(() => {});
  await patientCtx.close();

  // 4. Strict offline mode (&offline=1) falls back cleanly to offline PSV1: QR without false "Formulaire envoyé".
  await pharm.locator('button[data-panel="settings"]').click();
  await pharm.locator('button[data-settings-tab="accueil"]').click();
  await pharm.locator('#kiosk-offline-only').check();
  await pharm.locator('#kiosk-save').click();
  await pharm.waitForFunction(() => /offline=1/.test(document.getElementById('settings-qr-direct-link')?.getAttribute('href') ?? ''));
  const offlineWaitingUrl = await pharm.locator('#settings-qr-direct-link').getAttribute('href');

  const offlinePatientCtx = await openContext({ width: 390, height: 844 }, { pair: false });
  const offlinePatient = await offlinePatientCtx.newPage();
  await offlinePatient.goto(offlineWaitingUrl);
  await offlinePatient.locator('#kiosk-status-badge').waitFor({ state: 'visible' });
  assert.match(await offlinePatient.locator('#kiosk-status-badge').innerText(), /Code QR hors ligne/i);

  await fillAndSubmitPatientForm(offlinePatient, {
    firstName: 'Luc',
    lastName: 'ModeHorsLigne',
    phone: '5145550177',
    ramq: 'HORS88051200',
    sex: 'male',
    reason: 'Douleur gorge',
  });

  await offlinePatient.locator('#qr-result').waitFor({ state: 'visible' });
  assert.equal(await offlinePatient.locator('#direct-sent-box').isVisible(), false);
  assert.equal(await offlinePatient.locator('#handoff-tracking-card').isVisible(), false, 'offline QR must never claim Formulaire envoye');
  const receiptText = await offlinePatient.locator('#receipt-qr-expiry').innerText();
  assert.match(receiptText, /hors ligne|n’a pas encore été envoyée/i);
  const offlineDecodedUrl = decodePngQr(await offlinePatient.locator('#handoff-qr').screenshot());
  assert.ok(offlineDecodedUrl && offlineDecodedUrl.startsWith(`${srv.origin}/remise#v=PSV1:`));
  await offlinePatientCtx.close();

  await pharm.locator('button[data-panel="schedule"]').click();
  await pharm.locator('#schedule-claim-open').click();
  await pharm.locator('#claim-dialog[open]').waitFor();
  await pharm.locator('#claim-ref').fill(offlineDecodedUrl);
  await pharm.locator('#claim-confirm').click();
  await pharm.locator('#claim-dialog[open]').waitFor({ state: 'detached' });
  await pharm.locator('#case-detail').waitFor({ state: 'visible' });
  await pharm.waitForFunction(() => /Luc ModeHorsLigne/.test(document.getElementById('case-answers')?.innerText ?? ''));
  assert.match(await pharm.locator('#case-answers').innerText(), /Luc ModeHorsLigne/);
  assert.equal(await pharm.locator('#case-list > li').count(), 1, 'open filter shows 1 active case (Nadia is completed)');
  await pharm.locator('#case-group').selectOption('all');
  assert.equal(await pharm.locator('#case-list > li').count(), 2, 'all filter shows both Nadia (completed) and Luc (open)');

  await pharmCtx.close();
  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join(' | ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join(' | ')}`);
  console.log('PASS public-inbox-browser: automatic E2E waiting-room delivery, server delete, deduplicated backup QR & strict offline mode');
} finally {
  await browser.close();
  await srv.close();
  await fs.rm(dir, { recursive: true, force: true });
}
