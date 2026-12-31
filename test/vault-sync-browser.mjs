import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import { buildPages } from '../scripts/build-pages.mjs';
import { startVaultServer } from '../scripts/pharmacy-vault-server.mjs';
import { analyzeConsultation, assistConsultation } from '../clinical/shared/ai-clinical.mjs';
import { auditRenderedContrast, focusRingContrast } from './theme-contrast.mjs';

const require = createRequire(import.meta.url);
const jsQR = require(process.env.JSQR_MODULE || 'jsqr');
const { PNG } = require(process.env.PNGJS_MODULE || 'pngjs');

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vault-sync-browser-'));
const distDir = path.join(dir, 'dist');
const vaultDir = path.join(dir, 'vault');
buildPages({ outDir: distDir });
const srv = await startVaultServer({ dir: vaultDir, distDir, port: 0, host: '127.0.0.1', enableRemoteVault: true });

const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  args: ['--no-sandbox'],
});

const pageErrors = [];
const consoleErrors = [];
let allowExpected401 = false;

async function openContext(viewport = { width: 1440, height: 900 }, { pair = true } = {}) {
  const ctx = await browser.newContext({ viewport, acceptDownloads: true });
  ctx.on('page', (page) => {
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() === 401 && !allowExpected401) {
        consoleErrors.push(`HTTP 401: ${res.request().method()} ${res.url()}`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text();
      if (/Failed to load resource.*404/.test(text)) return;
      if (allowExpected401 && /Failed to load resource.*401/.test(text)) return;
      consoleErrors.push(text);
    });
  });
  // Deterministic zero-PII AI: run the same local functions with no hosted-AI env.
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

async function fillStageZeroPatient(page, { firstName, lastName, phone, ramq, sex }) {
  await page.locator('#private-firstName').fill(firstName);
  await page.locator('#private-lastName').fill(lastName);
  await page.locator('#private-phone').fill(phone);
  await page.locator('#private-ramq').fill(ramq);
  await page.locator(`#private-sex button[data-value="${sex}"]`).click();
}

function decodePngQr(pngBuffer) {
  const parsed = PNG.sync.read(pngBuffer);
  const decoded = jsQR(new Uint8ClampedArray(parsed.data), parsed.width, parsed.height, {
    inversionAttempts: 'attemptBoth',
  });
  return decoded?.data ?? null;
}

try {
  const PASS = 'SecretVaultPass2026!';

  async function submitPatientOfflineForm(page, {
    url, firstName, lastName, phone, ramq, sex, reason, expectPin = true,
  }) {
    await page.goto(url);
    await page.locator('#view-form').waitFor({ state: 'visible' });
    await page.locator('#public-reason').fill(reason);
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await fillStageZeroPatient(page, { firstName, lastName, phone, ramq, sex });
    await page.locator('#stage-next').click();
    await page.locator('#patient-privacy-consent').check();
    await page.locator('#handoff-submit').click();
    await page.waitForFunction(() => !document.getElementById('qr-result')?.hidden || !document.getElementById('direct-sent-box')?.hidden);
    if (await page.locator('#direct-backup-qr-toggle').isVisible()) {
      await page.locator('#direct-backup-qr-toggle').click();
    }
    await page.locator('#qr-result').waitFor({ state: 'visible' });
    if (expectPin) await page.locator('#handoff-pin-box').waitFor({ state: 'visible' });
  }

  // 1. Away-from-pharmacy /formulaire (before any pharmacy vault exists): opens directly into #view-form,
  // emits a URL QR (`#q=PSQ1:...`), aligns NIP box to QR canvas, supports edit + /demandes -> /remise#local=.
  const walkinCtx = await openContext({ width: 390, height: 844 }, { pair: false });
  const walkin = await walkinCtx.newPage();
  await walkin.goto(`${srv.origin}/formulaire`);
  await walkin.locator('#view-form').waitFor({ state: 'visible' });
  assert.equal(await walkin.locator('#view-closed').isVisible(), false, '/formulaire opens directly into the form');
  const walkinOverflow = await walkin.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(walkinOverflow <= 0, `/formulaire overflows at 390px by ${walkinOverflow}px`);

  // Verify smart date auto-formatting (19850315 -> 1985-03-15) on /formulaire DOB before submitting.
  await walkin.locator('#public-reason').fill('Test date');
  await walkin.locator('#stage-next').click();
  await walkin.locator('#stage-next').click();
  await walkin.locator('#stage-next').click();
  await walkin.locator('#private-noRamq').check();
  await walkin.locator('#private-dateOfBirth').click();
  await walkin.locator('#private-dateOfBirth').pressSequentially('19850315');
  assert.equal(await walkin.locator('#private-dateOfBirth').inputValue(), '1985-03-15');
  await walkin.locator('#private-dateOfBirth').fill('');
  await walkin.locator('#private-noRamq').uncheck();

  await submitPatientOfflineForm(walkin, {
    url: `${srv.origin}/formulaire`,
    firstName: 'Nadia', lastName: 'HorsLigne', phone: '5145550188', ramq: 'HORN94061500', sex: 'female',
    reason: 'Toux sèche',
    expectPin: true,
  });

  const receiptText = await walkin.locator('#view-handoff').innerText();
  assert.doesNotMatch(receiptText, /fonctionne sans connexion Internet/);
  // Offline #q= receipt must never offer the email-receipt action.
  assert.equal(await walkin.locator('#handoff-email-box').isVisible(), false,
    'offline #q= receipt must not expose #handoff-email-box');
  await walkin.locator('#handoff-download-qr').waitFor({ state: 'visible' });
  await walkin.locator('#handoff-copy').waitFor({ state: 'visible' });
  await walkin.locator('#receipt-edit').waitFor({ state: 'visible' });
  await walkin.locator('#receipt-requests').waitFor({ state: 'visible' });

  const qrBox = await walkin.locator('#handoff-qr').boundingBox();
  const pinBox = await walkin.locator('#handoff-pin-box').boundingBox();
  assert.ok(qrBox && pinBox, 'QR canvas and NIP box have bounding boxes');
  assert.ok(
    Math.abs((pinBox.x + pinBox.width / 2) - (qrBox.x + qrBox.width / 2)) <= 2 && pinBox.width <= qrBox.width + 2,
    `NIP box centered with QR canvas (qr=${JSON.stringify(qrBox)}, pin=${JSON.stringify(pinBox)})`,
  );

  const firstDecoded = decodePngQr(await walkin.locator('#handoff-qr').screenshot());
  assert.ok(firstDecoded && firstDecoded.startsWith(`${srv.origin}/remise#q=PSQ1:`),
    `expected URL QR starting with ${srv.origin}/remise#q=PSQ1:, got ${firstDecoded}`);

  // Edit answers in-memory and re-submit.
  await walkin.locator('#receipt-edit').click();
  await walkin.locator('#view-form').waitFor({ state: 'visible' });
  assert.equal(await walkin.locator('#public-reason').inputValue(), 'Toux sèche');
  await walkin.locator('#public-reason').fill('Toux persistante');
  for (let i = 0; i < 4; i += 1) await walkin.locator('#stage-next').click();
  await walkin.locator('#patient-privacy-consent').check();
  await walkin.locator('#handoff-submit').click();
  await walkin.locator('#qr-result').waitFor({ state: 'visible' });
  await walkin.locator('#handoff-pin-box').waitFor({ state: 'visible' });

  const pinDisplay1 = (await walkin.locator('#handoff-pin-code').innerText()).trim();
  assert.match(pinDisplay1, /^[a-z]{3,12}-[a-z]{3,12}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/,
    `offline access code must use the 2-word + 5 Base32 format, got ${pinDisplay1}`);
  const pinCode1 = pinDisplay1.replace(/[\s-]+/g, '');
  assert.equal(pinDisplay1.split('-').length, 3);
  const decodedUrl1 = decodePngQr(await walkin.locator('#handoff-qr').screenshot());
  assert.ok(decodedUrl1 && decodedUrl1.startsWith(`${srv.origin}/remise#q=PSQ1:`));

  // Verify /demandes -> /remise#local=<id> preserves receipt + NIP without leaking clinical symptoms in localStorage (P1-7).
  await walkin.locator('#receipt-requests').click();
  await walkin.locator('.request-followup').waitFor({ state: 'visible' });
  const requestsText = await walkin.locator('#requests').innerText();
  assert.match(requestsText, new RegExp(pinDisplay1.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(requestsText, /Toux persistante/);
  await walkin.locator('.request-followup').click();
  await walkin.locator('#local-receipt').waitFor({ state: 'visible' });
  assert.equal((await walkin.locator('#local-pin-code').innerText()).replace(/[\s-]+/g, ''), pinCode1);
  const localDecoded = decodePngQr(await walkin.locator('#local-qr').screenshot());
  assert.equal(localDecoded, decodedUrl1);
  // Offline #q= payloads are never emailable: only case/reference receipts offer the email box.
  assert.equal(await walkin.locator('#local-email-box').isVisible(), false,
    '#local-email-box must stay hidden for offline PSQ1: URL QR receipts');

  // Second patient offline PIN-QR for existing-pharmacy login routing check below.
  await submitPatientOfflineForm(walkin, {
    url: `${srv.origin}/formulaire`,
    firstName: 'Marc', lastName: 'Deuxieme', phone: '5145550189', ramq: 'DEUM89021200', sex: 'male',
    reason: 'Douleur dorsale',
    expectPin: true,
  });
  const pinDisplay2 = (await walkin.locator('#handoff-pin-code').innerText()).trim();
  assert.match(pinDisplay2, /^[a-z]{3,12}-[a-z]{3,12}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);
  const pinCode2 = pinDisplay2.replace(/[\s-]+/g, '');
  const decodedUrl2 = decodePngQr(await walkin.locator('#handoff-qr').screenshot());
  assert.ok(decodedUrl2 && decodedUrl2.startsWith(`${srv.origin}/remise#q=PSQ1:`));

  // Offline PIN-QRs for Quebec fr-CA USB barcode scanner tests below.
  await submitPatientOfflineForm(walkin, {
    url: `${srv.origin}/formulaire`,
    firstName: 'Luc', lastName: 'Troisieme', phone: '5145550171', ramq: 'TROL88041000', sex: 'male',
    reason: 'Brûlures d’estomac',
    expectPin: true,
  });
  const pinCode3 = (await walkin.locator('#handoff-pin-code').innerText()).replace(/\s+/g, '');
  const decodedUrl3 = decodePngQr(await walkin.locator('#handoff-qr').screenshot());
  assert.ok(decodedUrl3 && decodedUrl3.startsWith(`${srv.origin}/remise#q=PSQ1:`));

  await submitPatientOfflineForm(walkin, {
    url: `${srv.origin}/formulaire`,
    firstName: 'Anne', lastName: 'Quatrieme', phone: '5145550172', ramq: 'QUAA91072200', sex: 'female',
    reason: 'Mal de gorge',
    expectPin: true,
  });
  const pinCode4 = (await walkin.locator('#handoff-pin-code').innerText()).replace(/\s+/g, '');
  const decodedUrl4 = decodePngQr(await walkin.locator('#handoff-qr').screenshot());
  assert.ok(decodedUrl4 && decodedUrl4.startsWith(`${srv.origin}/remise#q=PSQ1:`));
  await walkinCtx.close();

  // 2. Brand-new pharmacy scans patient URL QR -> routed directly to /tableau (#vault-gate) -> create LAN space -> recovery key -> Claim.
  const ws1Ctx = await openContext({ width: 1440, height: 900 });
  const ws1 = await ws1Ctx.newPage();
  await ws1.goto(decodedUrl1);
  await ws1.locator('#vault-create-form').waitFor({ state: 'visible' });
  assert.match(ws1.url(), /\/tableau/);
  assert.equal(await ws1.locator('#vault-use-browser').count(), 0, 'browser-only gate option is removed');
  assert.equal(await ws1.locator('#vault-create-mode-password').isChecked(), true, 'team password is the default');
  assert.equal(await ws1.locator('#vault-create-mode-direct').isChecked(), false);
  assert.equal(await ws1.locator('#vault-create-password-fields').isVisible(), true);
  assert.equal(await ws1.locator('#vault-create-law25-notice').isVisible(), true);
  assert.match(await ws1.locator('#vault-create-law25-notice').innerText(), /Loi 25/);

  const gateOverflow = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(gateOverflow <= 0, `/tableau vault gate overflows at 1440px by ${gateOverflow}px`);

  await ws1.locator('#vault-create-name').fill('Pharmacie Test Sync');
  await ws1.locator('#vault-create-passphrase').fill(PASS);
  await ws1.locator('#vault-create-confirm').fill(PASS);
  await ws1.locator('#vault-create-submit').click();

  await ws1.locator('#vault-recovery-panel').waitFor({ state: 'visible' });
  const recoveryKey = (await ws1.locator('#vault-recovery-key').innerText()).trim();
  assert.match(recoveryKey, /^PS-[A-Z0-9-]+$/);
  assert.equal(await ws1.locator('#vault-recovery-continue').isDisabled(), true);
  await ws1.locator('#vault-recovery-ack').check();
  assert.equal(await ws1.locator('#vault-recovery-continue').isDisabled(), false);
  await ws1.locator('#vault-recovery-continue').click();

  await ws1.locator('#dashboard').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');
  assert.equal(await ws1.locator('.dashboard-title-row #vault-sync-pill').count(), 1);
  assert.equal(await ws1.locator('#address').count(), 0);
  assert.equal(await ws1.locator('.dashboard-workspace-topbar #toolbox-open').count(), 1);
  assert.equal(await ws1.locator('.dashboard-title-row #vault-lock').count(), 1);
  const topbarPositions = await ws1.evaluate(() => ({
    workspaceTopbar: getComputedStyle(document.querySelector('.dashboard-workspace-topbar')).position,
    headerTop: getComputedStyle(document.querySelector('header.top')).position,
  }));
  assert.equal(topbarPositions.workspaceTopbar, 'sticky');
  assert.equal(topbarPositions.headerTop, 'static');
  await ws1.locator('#claim-dialog[open]').waitFor();
  await ws1.locator('#claim-panel').waitFor({ state: 'visible' });
  // A QR claim lands on Consultations, not Paramètres, with the claim panel inside the modal.
  assert.equal(await ws1.locator('#cases-panel').isVisible(), true);
  assert.equal(await ws1.locator('#settings-panel').isVisible(), false);
  assert.equal(await ws1.locator('#claim-dialog #claim-panel').isVisible(), true);
  assert.ok((await ws1.locator('#claim-ref').inputValue()).startsWith('PSQ1:'), 'claim-ref prefilled after vault creation');
  await ws1.locator('#claim-pin-field').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#claim-terms').isChecked(), true, 'terms pre-accepted on newly created vault');

  await ws1.locator('#claim-pin').fill(pinDisplay1);
  await ws1.locator('#claim-confirm').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  const case1Text = await ws1.locator('#case-answers').innerText();
  assert.match(case1Text, /Nadia HorsLigne/);
  assert.match(case1Text, /Toux persistante/);

  const ws1Overflow = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(ws1Overflow <= 0, `/tableau overflows at 1440px by ${ws1Overflow}px`);

  // 3. Existing pharmacy: /professionnel.html & /inscription direct-access banners + QR scan -> /tableau unlock -> Claim.
  const proCtx = await openContext({ width: 390, height: 844 });
  const pro = await proCtx.newPage();
  await pro.goto(`${srv.origin}/professionnel.html`);
  await pro.waitForFunction(() =>
    /Serveur local de la pharmacie détecté|sans compte/i.test(document.getElementById('pharmacy-access-summary')?.textContent ?? ''));
  const proOverflow = await pro.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(proOverflow <= 0, `/professionnel.html overflows at 390px by ${proOverflow}px`);

  await pro.goto(`${srv.origin}/inscription`);
  await pro.locator('#register-no-account-banner').waitFor({ state: 'visible' });
  assert.equal(await pro.locator('#register-form').isVisible(), false, '/inscription keeps signup form hidden in local-first mode');
  const regOverflow = await pro.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(regOverflow <= 0, `/inscription overflows at 390px by ${regOverflow}px`);
  await proCtx.close();

  // 3b. /tableau without File System Access in Brave: the gate explains the brave://flags workaround,
  // offers the copy button and disables the folder picker. A fresh context keeps the deleted picker local.
  {
    const noPickerCtx = await openContext({ width: 1440, height: 900 });
    try {
      await noPickerCtx.addInitScript(() => {
        try { delete window.showDirectoryPicker; } catch { /* ignore */ }
        if (typeof window.showDirectoryPicker === 'function') {
          try {
            Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true });
          } catch { /* ignore */ }
        }
        Object.defineProperty(navigator, 'brave', {
          configurable: true,
          get: () => ({ isBrave: () => Promise.resolve(true) }),
        });
      });
      const guidePage = await noPickerCtx.newPage();
      await guidePage.goto(`${srv.origin}/tableau`);
      await guidePage.locator('#vault-browser-guide').waitFor({ state: 'visible' });
      const guide = await guidePage.evaluate(() => ({
        visible: !document.getElementById('vault-browser-guide')?.hidden,
        text: document.getElementById('vault-browser-guide-text')?.textContent ?? '',
        copyText: document.getElementById('vault-copy-brave-flag')?.textContent ?? '',
        copyHidden: document.getElementById('vault-copy-brave-flag')?.hidden ?? true,
        pickDisabled: document.getElementById('vault-pick-dir')?.disabled ?? false,
      }));
      assert.equal(guide.visible, true, 'Brave File System Access guide is shown without showDirectoryPicker');
      assert.match(guide.text, /brave:\/\/flags\/#file-system-access-api/,
        'guide points to the Brave File System Access flag');
      assert.match(guide.copyText, /brave:\/\/flags\/#file-system-access-api/,
        'copy button names the Brave flag');
      assert.equal(guide.copyHidden, false, 'Brave copy button is offered');
      assert.equal(guide.pickDisabled, true, 'folder picker stays disabled without File System Access');
    } finally {
      await noPickerCtx.close();
    }
  }

  // 3c. Test-only browser sandbox: the details disclosure opens into the local sandbox and the
  // dashboard banner spells out that nothing is stored on the pharmacy server.
  {
    const testModeCtx = await openContext({ width: 390, height: 844 });
    try {
      const testPage = await testModeCtx.newPage();
      await testPage.goto(`${srv.origin}/tableau`);
      await testPage.locator('#vault-test-mode-details summary').click();
      assert.equal(await testPage.locator('#vault-test-mode-details').evaluate((el) => el.open), true);
      await testPage.locator('#vault-try-test-mode').click();
      await testPage.waitForFunction(() => {
        const badge = document.getElementById('vault-backend-badge');
        return Boolean(badge && !badge.hidden && /navigateur|IndexedDB/i.test(badge.textContent ?? ''));
      });
      // The test adapter may open the dashboard directly or ask for the one-time sandbox name.
      await testPage.waitForFunction(() => document.getElementById('dashboard')?.hidden === false
        || document.getElementById('vault-create-form')?.hidden === false);
      if (await testPage.locator('#dashboard').isHidden()) {
        await testPage.locator('#vault-create-name').fill('Pharmacie Mode Test');
        await testPage.locator('#vault-create-mode-direct').check();
        await testPage.locator('#vault-direct-open-ack').check();
        await testPage.locator('#vault-create-submit').click();
      }
      await testPage.locator('#dashboard').waitFor({ state: 'visible' });
      await testPage.locator('#vault-test-mode-banner').waitFor({ state: 'visible' });
      const banner = await testPage.locator('#vault-test-mode-banner').innerText();
      assert.match(banner, /Mode test seulement/);
      assert.match(banner, /ne sont PAS enregistrées/,
        `test-mode banner must say data is not stored on the pharmacy server: ${banner}`);
      const bannerOverflow = await testPage.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(bannerOverflow <= 0, `/tableau test mode overflows at 390px by ${bannerOverflow}px`);
    } finally {
      await testModeCtx.close();
    }
  }

  // 3d. /professionnel.html served by this test server: screenshot trigger opens the lightbox with a
  // real loaded image, and Escape closes it.
  {
    const lightboxCtx = await openContext({ width: 1440, height: 900 });
    try {
      const proPage = await lightboxCtx.newPage();
      await proPage.goto(`${srv.origin}/professionnel.html`);
      await proPage.locator('#apercu-tableau').scrollIntoViewIfNeeded();
      await proPage.locator('.pro-shot-trigger').first().click();
      await proPage.waitForFunction(() => document.getElementById('pro-shot-lightbox')?.open === true);
      assert.equal((await proPage.locator('#pro-lightbox-counter').innerText()).trim(), '1 / 3');
      await proPage.waitForFunction(() => {
        const img = document.getElementById('pro-lightbox-img');
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
      await proPage.keyboard.press('Escape');
      await proPage.waitForFunction(() => document.getElementById('pro-shot-lightbox')?.open === false);
    } finally {
      await lightboxCtx.close();
    }
  }

  const scanCtx = await openContext({ width: 1440, height: 900 });
  const scanPage = await scanCtx.newPage();
  await scanPage.goto(decodedUrl2);
  await scanPage.locator('#vault-unlock-form').waitFor({ state: 'visible' });
  assert.match(scanPage.url(), /\/tableau/);
  await scanPage.locator('#vault-unlock-secret').fill(PASS);
  await scanPage.locator('#vault-unlock-submit').click();

  await scanPage.locator('#dashboard').waitFor({ state: 'visible' });
  await scanPage.locator('#claim-dialog[open]').waitFor();
  await scanPage.locator('#claim-panel').waitFor({ state: 'visible' });
  assert.equal(await scanPage.locator('#cases-panel').isVisible(), true);
  assert.equal(await scanPage.locator('#settings-panel').isVisible(), false);
  assert.equal(await scanPage.locator('#claim-dialog #claim-panel').isVisible(), true);
  assert.ok((await scanPage.locator('#claim-ref').inputValue()).startsWith('PSQ1:'));
  await scanPage.locator('#claim-pin').fill(pinDisplay2);
  await scanPage.locator('#claim-confirm').click();
  await scanPage.locator('#case-detail').waitFor({ state: 'visible' });
  assert.match(await scanPage.locator('#case-answers').innerText(), /Marc Deuxieme/);
  await scanCtx.close();

  // 4. Workstation 2 (separate browser context at 390px) unlocks directly on /tableau.
  const ws2Ctx = await openContext({ width: 390, height: 844 });
  const ws2 = await ws2Ctx.newPage();
  await ws2.goto(`${srv.origin}/tableau`);
  await ws2.locator('#vault-unlock-form').waitFor({ state: 'visible' });
  await ws2.locator('#vault-unlock-secret').fill(PASS);
  await ws2.locator('#vault-unlock-submit').click();
  await ws2.locator('#dashboard').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');

  const ws2Overflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(ws2Overflow <= 0, `/tableau overflows at 390px by ${ws2Overflow}px`);
  const ws2TabRects = await ws2.evaluate(() => ['schedule', 'cases'].map((name) => {
    const r = document.querySelector(`button[data-panel="${name}"]`)?.getBoundingClientRect();
    return { name, left: r?.left ?? -1 };
  }));
  for (const tab of ws2TabRects) {
    assert.ok(tab.left >= 0, `390px tab ${tab.name} clipped on left (${tab.left})`);
  }

  // 5. Workstation 1 creates an assisted case -> Workstation 2 shows it automatically without reload.
  await ws1.locator('button[data-panel="schedule"]').click();
  assert.equal(await ws1.locator('#qr-print-open').evaluate((el) => el.classList.contains('btn-qr-standout')), true);
  assert.equal(await ws1.locator('#assisted-open').evaluate((el) => el.classList.contains('btn-assisted-standout')), true);
  await ws1.locator('#assisted-open').click();
  await ws1.locator('#assisted-dialog[open]').waitFor();
  await ws1.locator('#assisted-no-ramq').check();
  await ws1.locator('#assisted-first-name').fill('Camille');
  await ws1.locator('#assisted-last-name').fill('Synchronisée');
  await ws1.locator('#assisted-phone').fill('5145550199');
  await ws1.locator('#assisted-sex').selectOption('female');
  await ws1.locator('#assisted-dob').fill('1992-06-14');
  await ws1.locator('#assisted-reason').fill('Douleur oreille');
  await ws1.locator('#assisted-consent').check();
  await ws1.locator('#assisted-submit').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });

  await ws2.locator('button[data-panel="cases"]').click();
  await ws2.waitForFunction(() => /Camille Synchronisée/.test(document.getElementById('case-list')?.textContent ?? ''));

  // 5b. Printable patient QR dialog on Schedule offers all 3 print formats with Vault waiting-room URL.
  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#qr-print-open').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor();
  await ws1.waitForFunction(() => {
    const c = document.getElementById('patient-qr-canvas');
    return Boolean(c && c.width > 0 && c.height > 0);
  });
  assert.match(await ws1.locator('#patient-qr-link').getAttribute('href'), /\/formulaire#mode=qr&patient=1/);
  await ws1.locator('#qr-format-group button[data-qr-format="label"]').click();
  assert.equal(await ws1.locator('#patient-qr-sheet').getAttribute('data-print-format'), 'label');
  await ws1.locator('#qr-format-group button[data-qr-format="receipt"]').click();
  assert.equal(await ws1.locator('#patient-qr-sheet').getAttribute('data-print-format'), 'receipt');
  await ws1.locator('#patient-qr-close').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  // 6. Waiting-room Poster QR (`PSV1:`, zero PIN): verify tabbed Settings, keyboard tab nav, stats & poster -> phone submit -> URL claim.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('#pharmacy-profile-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#opening-hours-section').isVisible(), true);
  assert.equal(await ws1.locator('#settings-save-footer').isVisible(), false, 'legacy intake prefs hidden in local vault mode');
  assert.equal(await ws1.locator('#settings-tab-storage').isVisible(), true);
  // Keyboard ArrowRight switches from Pharmacie directly to Accueil & Partage (Horaire merged into Pharmacie).
  await ws1.locator('#settings-tab-pharmacy').focus();
  await ws1.keyboard.press('ArrowRight');
  await ws1.locator('#settings-posters-card').waitFor({ state: 'visible' });
  await ws1.locator('button[data-settings-tab="stats"]').click();
  await ws1.locator('#settings-stats-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#pharmacy-profile-section').isVisible(), false);
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  await ws1.locator('#vault-kiosk-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#poster-card').count(), 0, 'duplicate waiting-room poster card must be removed');
  // The QR studio is a modal opened from Accueil & QR; stats live in the Statistiques tab.
  assert.equal(await ws1.locator('#settings-qr-dialog #settings-qr-studio').isVisible(), false);
  await ws1.locator('#settings-qr-open').click();
  await ws1.locator('#settings-qr-dialog[open]').waitFor();
  assert.equal(await ws1.locator('#settings-qr-dialog #settings-qr-studio').isVisible(), true);
  await ws1.waitForFunction(() => {
    const c = document.getElementById('settings-qr-canvas');
    const link = document.getElementById('settings-qr-direct-link');
    return c && c.width > 0 && c.height > 0 && /\/formulaire#mode=qr&patient=1/.test(link?.getAttribute('href') ?? '');
  });
  const posterUrl = await ws1.locator('#settings-qr-direct-link').getAttribute('href');
  assert.match(posterUrl, /\/formulaire#mode=qr&patient=1/);

  // Real print verification: inline vector <svg> QR is immediately present at window.print() call time
  // (no async data-URI <img> decode race), survives dark mode, produces a non-empty PDF, and scans cleanly
  // across all 5 poster templates.
  await ws1.evaluate(() => {
    window.__origPrintQrTest = window.print;
    window.__printSnaps = [];
    window.print = () => {
      const settingsSheet = document.getElementById('settings-qr-print-sheet');
      const patientSheet = document.getElementById('patient-qr-print-sheet');
      const activeSheet = document.body.classList.contains('print-patient-qr') ? patientSheet : settingsSheet;
      window.__printSnaps.push({
        bodyClass: document.body.className,
        hidden: activeSheet?.hidden,
        imgCount: activeSheet?.querySelectorAll('img').length ?? -1,
        svgCount: activeSheet?.querySelectorAll('svg.settings-qr-print-img, svg.patient-qr-print-img').length ?? 0,
        pathLen: activeSheet?.querySelector('svg path')?.getAttribute('d')?.length ?? 0,
      });
    };
  });
  try {
    for (const [tpl, selectorCheck] of [
      ['poster-full', '.settings-qr-print-card'],
      ['counter-stand', '.settings-qr-print-fold-guide'],
      ['bilingual-poster', '.settings-qr-print-bilingual'],
      ['label', '.settings-qr-print-label-grid'],
      ['receipt', '.settings-qr-print-receipt'],
    ]) {
      await ws1.locator(`#settings-qr-templates button[data-settings-qr-template="${tpl}"]`).click();
      await ws1.locator(`#settings-qr-templates button[data-settings-qr-template="${tpl}"][aria-checked="true"]`).waitFor();
      await ws1.locator('#settings-qr-print').click();
      const snap = await ws1.evaluate(() => window.__printSnaps[window.__printSnaps.length - 1]);
      assert.equal(snap.hidden, false, `${tpl}: print sheet visible at print() call`);
      assert.equal(snap.imgCount, 0, `${tpl}: no deferred <img> race in print sheet`);
      assert.equal(snap.svgCount, 1, `${tpl}: inline SVG QR present at print() call`);
      assert.ok(snap.pathLen > 100, `${tpl}: SVG QR path non-empty`);

      await ws1.emulateMedia({ media: 'print' });
      await ws1.locator('#settings-qr-print-sheet').waitFor({ state: 'visible' });
      assert.equal(await ws1.locator(`#settings-qr-print-sheet ${selectorCheck}`).isVisible(), true, `${tpl}: ${selectorCheck} visible in print`);
      const svgBox = await ws1.locator('#settings-qr-print-sheet .settings-qr-print-img').boundingBox();
      assert.ok(svgBox && svgBox.width >= 90 && svgBox.height >= 90, `${tpl}: printed QR box non-empty (${JSON.stringify(svgBox)})`);
      const decodedPrintUrl = decodePngQr(await ws1.locator('#settings-qr-print-sheet .settings-qr-print-img').screenshot());
      assert.equal(decodedPrintUrl, posterUrl, `${tpl}: printed SVG QR must decode to waiting-room URL`);

      if (tpl === 'poster-full') {
        const darkPrintCheck = await ws1.evaluate(() => {
          const prev = document.documentElement.getAttribute('data-theme');
          document.documentElement.setAttribute('data-theme', 'dark');
          const bg = getComputedStyle(document.getElementById('settings-qr-print-sheet')).backgroundColor;
          const dlgDisplay = getComputedStyle(document.getElementById('settings-qr-dialog')).display;
          if (prev) document.documentElement.setAttribute('data-theme', prev);
          else document.documentElement.removeAttribute('data-theme');
          return { bg, dlgDisplay };
        });
        assert.equal(darkPrintCheck.bg, 'rgb(255, 255, 255)', 'print sheet forces white background even in dark theme');
        assert.equal(darkPrintCheck.dlgDisplay, 'none', 'open modal dialog hidden in print media');
        const pdfBytes = await ws1.pdf({ format: 'Letter', printBackground: true });
        assert.ok(pdfBytes.length > 2000, 'poster-full print PDF generated');
        const pdfLatin1 = Buffer.from(pdfBytes).toString('latin1');
        assert.match(pdfLatin1, /\/Count\s+1\b/, 'poster-full fits on 1 Letter page');
      }

      await ws1.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await ws1.emulateMedia({ media: 'screen' });
    }
  } finally {
    await ws1.emulateMedia({ media: 'screen' });
    await ws1.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
      if (window.__origPrintQrTest) window.print = window.__origPrintQrTest;
      delete window.__origPrintQrTest;
      delete window.__printSnaps;
    });
  }

  await ws1.locator('#settings-qr-close').click();
  await ws1.locator('#settings-qr-dialog[open]').waitFor({ state: 'detached' });

  // Verify #schedule-panel #patient-qr-dialog printing also uses synchronous inline vector SVG QR.
  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#qr-print-open').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor();
  await ws1.waitForFunction(() => {
    const c = document.getElementById('patient-qr-canvas');
    return c && c.width > 0 && c.height > 0;
  });
  await ws1.evaluate(() => {
    window.__origPatientPrint = window.print;
    window.__patientPrintSnap = null;
    window.print = () => {
      const sheet = document.getElementById('patient-qr-print-sheet');
      window.__patientPrintSnap = {
        hidden: sheet?.hidden,
        imgCount: sheet?.querySelectorAll('img').length ?? -1,
        svgCount: sheet?.querySelectorAll('svg.patient-qr-print-img').length ?? 0,
      };
    };
  });
  try {
    await ws1.locator('#patient-qr-print').click();
    const pSnap = await ws1.evaluate(() => window.__patientPrintSnap);
    assert.deepEqual(pSnap, { hidden: false, imgCount: 0, svgCount: 1 });
    await ws1.emulateMedia({ media: 'print' });
    await ws1.locator('#patient-qr-print-sheet').waitFor({ state: 'visible' });
    const decodedPatientPrintUrl = decodePngQr(await ws1.locator('#patient-qr-print-sheet .patient-qr-print-img').screenshot());
    assert.equal(decodedPatientPrintUrl, posterUrl, 'patient QR print SVG decodes cleanly');
  } finally {
    await ws1.emulateMedia({ media: 'screen' });
    await ws1.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
      if (window.__origPatientPrint) window.print = window.__origPatientPrint;
      delete window.__origPatientPrint;
      delete window.__patientPrintSnap;
    });
  }
  await ws1.locator('#patient-qr-close').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  const posterPatientCtx = await openContext({ width: 390, height: 844 }, { pair: false });
  const posterPatient = await posterPatientCtx.newPage();
  await submitPatientOfflineForm(posterPatient, {
    url: posterUrl,
    firstName: 'Sophie', lastName: 'SalleAttente', phone: '5145550166', ramq: 'SALS95011500', sex: 'female',
    reason: 'Renouvellement',
    expectPin: false,
  });
  assert.equal(await posterPatient.evaluate(() => document.body.classList.contains('kiosk-mode')), false);
  assert.match(await posterPatient.locator('#kiosk-pharmacy-name').innerText(), /Pharmacie Test Sync/);
  assert.equal(await posterPatient.locator('#handoff-pin-box').isVisible(), false, 'waiting-room QR hides NIP box');
  assert.equal(await posterPatient.locator('#handoff-email-box').isVisible(), false,
    'offline #v= receipt must not expose #handoff-email-box');
  const decodedVaultUrl = decodePngQr(await posterPatient.locator('#handoff-qr').screenshot());
  assert.ok(decodedVaultUrl && decodedVaultUrl.startsWith(`${srv.origin}/remise#v=PSV1:`),
    `expected waiting-room QR URL starting with ${srv.origin}/remise#v=PSV1:, got ${decodedVaultUrl}`);
  await posterPatientCtx.close();

  await ws1.locator('button[data-panel="cases"]').click();
  await ws1.locator('#cases-claim-open').click();
  await ws1.locator('#claim-dialog[open]').waitFor();
  assert.equal(await ws1.locator('#claim-dialog #claim-panel').isVisible(), true);
  await ws1.locator('#claim-ref').fill(decodedVaultUrl);
  assert.equal(await ws1.locator('#claim-pin-field').isVisible(), false, 'PSV1 URL hides NIP field');
  await ws1.locator('#claim-confirm').click();
  await ws1.locator('#claim-dialog[open]').waitFor({ state: 'detached' });
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => /Sophie SalleAttente/.test(document.getElementById('case-answers')?.innerText ?? ''));
  assert.match(await ws1.locator('#case-answers').innerText(), /Sophie SalleAttente/);

  // 7. Enable iPad Kiosk LAN mode + verify workstation incoming alert settings & persistent unread title/toast.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  await ws1.locator('#vault-kiosk-section').waitFor({ state: 'visible' });
  await ws1.locator('#incoming-alerts-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#alert-sound-enabled').isChecked(), true);
  await ws1.locator('#alert-sound-enabled').uncheck();
  await ws1.locator('#alert-test-btn').click();
  await ws1.waitForFunction(() => /son|sound/i.test(document.getElementById('alert-desktop-status')?.textContent ?? ''));
  assert.equal(JSON.parse(await ws1.evaluate(() => localStorage.getItem('ps_incoming_alert_prefs'))).sound, false);
  await ws1.locator('#alert-sound-enabled').check();
  assert.equal(JSON.parse(await ws1.evaluate(() => localStorage.getItem('ps_incoming_alert_prefs'))).sound, true);
  await ws1.locator('#vault-kiosk-details > summary').click();
  await ws1.locator('#kiosk-enabled').check();
  await ws1.locator('#kiosk-transport').selectOption('lan');
  await ws1.locator('#kiosk-save').click();
  await ws1.locator('#kiosk-pairing-box').waitFor({ state: 'visible' });
  const qrCanvasSize = await ws1.locator('#kiosk-pairing-qr').evaluate((c) => ({ w: c.width, h: c.height }));
  assert.ok(qrCanvasSize.w > 0 && qrCanvasSize.h > 0, 'pairing QR rendered');
  const pairingUrl = await ws1.locator('#kiosk-pairing-link').getAttribute('href');
  assert.match(pairingUrl, /\?kiosk=1#mode=lan/);

  const ipadCtx = await openContext({ width: 768, height: 1024 }, { pair: false });
  const ipad = await ipadCtx.newPage();
  await ipad.goto(pairingUrl);
  await ipad.locator('#view-form').waitFor({ state: 'visible' });
  await ipad.locator('#kiosk-header-bar').waitFor({ state: 'visible' });
  assert.match(await ipad.locator('#kiosk-pharmacy-name').innerText(), /Pharmacie Test Sync/);
  assert.equal(new URL(ipad.url()).hash, '', 'kiosk pairing token scrubbed from URL hash');

  const ipadOverflow = await ipad.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(ipadOverflow <= 0, `kiosk /formulaire overflows at 768px by ${ipadOverflow}px`);

  await ipad.locator('#public-reason').fill('Fièvre tablette');
  await ipad.locator('#stage-next').click();
  await ipad.locator('#ai-questions-host .ai-question-card').first().waitFor({ state: 'visible' });
  await ipad.locator('#ai-questions-host .ai-question-card button.toggle-pill').first().click();
  await ipad.locator('#stage-next').click();
  assert.equal(await ipad.locator('#private-intolerances-choice button[data-value="none"]').getAttribute('aria-pressed'), 'false');
  await ipad.locator('#private-intolerances-choice button[data-value="none"]').click();
  assert.equal(await ipad.locator('#private-intolerances-choice button[data-value="none"]').getAttribute('aria-pressed'), 'true');
  await ipad.locator('#stage-next').click();
  await fillStageZeroPatient(ipad, {
    firstName: 'Léo', lastName: 'Tablette', phone: '5145550177', ramq: 'TABL92051200', sex: 'male',
  });
  await ipad.locator('#stage-next').click();
  await ipad.locator('#patient-privacy-consent').check();
  await ipad.locator('#handoff-submit').click();

  await ipad.locator('#kiosk-sent-box').waitFor({ state: 'visible' });
  assert.equal(await ipad.locator('#qr-result').isVisible(), false, 'zero QR shown on direct LAN kiosk send');
  assert.match(await ipad.locator('#kiosk-reset-countdown').innerText(), /Nouveau formulaire prêt/);

  const leakedStorage = await ipad.evaluate(() => Object.entries(localStorage).map(([k, v]) => `${k}=${v}`).join('\n'));
  assert.doesNotMatch(leakedStorage, /Tablette|Léo|TABL92051200/, 'kiosk never writes patient data to localStorage');

  await ipad.locator('#kiosk-next-patient').click();
  await ipad.locator('#view-form').waitFor({ state: 'visible' });
  assert.equal(await ipad.locator('#public-reason').inputValue(), '');
  await ipadCtx.close();

  // Both workstations receive the iPad patient automatically via inbox + sync.
  // While ws1 is still away from Consultations, incoming alert banner stays visible and prefixes document.title.
  await ws1.locator('#incoming-toast').waitFor({ state: 'visible', timeout: 10_000 });
  assert.match(await ws1.evaluate(() => document.title), /^\(1\)\s+/);
  assert.equal(await ws1.locator('#incoming-toast').isVisible(), true);
  await ws1.locator('button[data-panel="cases"]').click();
  await ws1.locator('#incoming-toast').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await ws1.evaluate(() => document.title), /^\(\d+\)\s+/);
  await ws1.waitForFunction(() => /Léo Tablette/.test(document.getElementById('case-list')?.textContent ?? ''));
  await ws2.waitForFunction(() => /Léo Tablette/.test(document.getElementById('case-list')?.textContent ?? ''));

  // Reload ws1 once after toggling sound preference off/back to verify alert preference persists across reload.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  await ws1.locator('#alert-sound-enabled').uncheck();
  await ws1.reload();
  await ws1.locator('#dashboard').waitFor({ state: 'visible' });
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  assert.equal(await ws1.locator('#alert-sound-enabled').isChecked(), false, 'alert sound preference persists across reload');
  await ws1.locator('#alert-sound-enabled').check();
  await ws1.locator('button[data-panel="cases"]').click();

  // 7b. Verify clinical workflow overhaul (items 1-20) across desktop (ws1) and mobile 390px (ws2).
  assert.equal(await ws1.locator('select#case-urgency-filter').count(), 1);
  assert.equal(await ws1.locator('select#case-urgency-filter').inputValue(), 'all');
  await ws1.locator('#case-search').fill('Toux persistante');
  await ws1.waitForFunction(() => /Nadia HorsLigne/.test(document.getElementById('case-list')?.textContent ?? '')
    && !/Léo Tablette/.test(document.getElementById('case-list')?.textContent ?? ''));
  await ws1.locator('#case-search').fill('');
  await ws1.waitForFunction(() => /Léo Tablette/.test(document.getElementById('case-list')?.textContent ?? ''));

  const ws1AiRequests = [];
  ws1.on('request', (req) => {
    const pathname = new URL(req.url()).pathname;
    if (pathname.startsWith('/api/ai/') || /\/pharmacy-ai-/.test(pathname)) {
      ws1AiRequests.push({ path: pathname, body: req.postData() || '' });
    }
  });
  await ws1.locator('#case-list .case-card-btn', { hasText: 'Léo Tablette' }).click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => document.querySelector('.case-card-btn.is-active')?.textContent?.includes('Léo Tablette'));
  assert.equal(await ws1.evaluate(() => document.getElementById('cases-panel')?.classList.contains('has-open-case')), true);
  assert.match(await ws1.locator('#case-detail-title').innerText(), /Léo Tablette/);

  // Section 1: concise SOAP-S narrative + collapsed raw Q&A details.
  await ws1.locator('#case-answers .summary-subjective-card').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#case-answers .summary-subjective-text').innerText(), /Fièvre/i);
  await ws1.locator('#case-answers .summary-qa-details').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#case-answers .summary-qa-details').evaluate((el) => el.open), false);

  const detailHeadings = await ws1.locator('#case-detail').innerText();
  assert.doesNotMatch(detailHeadings, /Dossier de consultation|Collecte technicien|Évaluation du pharmacien|Conditions \/ problèmes actifs|Progression du dossier/);
  assert.match(detailHeadings, /Collecte de données/);
  assert.match(detailHeadings, /Intervention pharmacien/);
  assert.match(detailHeadings, /Précisions cliniques/);
  assert.equal((await ws1.locator('#progress-title').innerText()).trim(), 'Progression');
  assert.equal(
    await ws1.evaluate(() => getComputedStyle(document.querySelector('#case-detail .case-detail-context-bar')).position),
    'static',
  );

  // 5-step rail, grouped Tech AI guidance, consolidated Intervention pharmacien panel,
  // and removed documentation/closure/jump/section-intervention/plan-rapide sections.
  assert.equal(await ws1.locator('#workflow-progress-list li').count(), 5);
  const railLabels = await ws1.evaluate(() => Array.from(document.querySelectorAll('#workflow-progress-list li'))
    .map((li) => li.querySelector('.workflow-step-label')?.childNodes?.[0]?.textContent?.trim() ?? ''));
  assert.deepEqual(railLabels, [
    'Formulaire patient', 'Tech / ATP', 'Intervention pharmacien',
    'Suivi', 'Terminé',
  ]);
  for (const absentId of ['section-documentation', 'section-closure', 'section-intervention', 'workflow-jump-ai',
    'tech-complements-none-missing', 'patient-link-select', 'ai-plan-details', 'calc-optional-details',
    'tech-ai-guidance', 'ai-dkg-sources-box', 'ai-preview-details', 'case-fu-nl-input', 'case-fu-ai-plan-btn', 'followup-ai-suggest-btn']) {
    assert.equal(await ws1.locator(`#${absentId}`).count(), 0, `#${absentId} must be absent`);
  }
  // Unconfirmed tablet case waits for Tech / ATP confirmation before Pharmacist AI runs.
  assert.equal(await ws1.locator('#ai-decision-card').isVisible(), false);
  assert.match(await ws1.locator('#ai-panel-status').innerText(), /En attente de validation Tech \/ ATP/);
  assert.equal(ws1AiRequests.filter((r) => /analyze$/.test(r.path)).length, 0);
  assert.equal((await ws1.locator('#save-case-note').innerText()).trim(), 'Ajouter');
  await ws1.locator('#pharm-capture-dropzone').waitFor({ state: 'visible' });
  await ws1.locator('#pharmacist-reanalyze-btn').waitFor({ state: 'visible' });
  assert.equal((await ws1.locator('#ai-panel-title').innerText()).trim(), 'Synthèse IA');
  assert.doesNotMatch(await ws1.locator('body').innerText(), /Sans PII|IA OpenCode Go|Pharmasoins MCP|DKG clinique|Analyse déterministe sans transmission externe/i);
  await ws1.locator('#section-pharmacist-eval #intervention-block').waitFor({ state: 'visible' });
  assert.equal((await ws1.locator('#intervention-ai-draft-btn').innerText()).trim(), 'Affiner (IA)');
  for (const presentId of ['eval-assessment', 'intervention-patient-summary', 'copy-local-btn', 'copy-ai-btn', 'print-case-btn', 'export-case-pdf-btn', 'ai-preview-btn']) {
    assert.equal(await ws1.locator(`#${presentId}`).count(), 1, `#${presentId} must exist`);
  }

  // Compact DSQ capture bar lives only on Pharmacist view with collapsible (i) privacy details,
  // working "Importer image" file chooser, and managed vision gating.
  assert.equal(await ws1.locator('#tech-capture-dropzone').count(), 0);
  const slimCaptureBox = await ws1.locator('#pharm-capture-dropzone').boundingBox();
  assert.ok(slimCaptureBox && slimCaptureBox.height <= 56, `expected slim capture bar <= 56px, got ${slimCaptureBox?.height}`);
  assert.equal(await ws1.locator('#pharm-capture-info').evaluate((el) => el.hidden), true);
  await ws1.locator('#pharm-capture-info-btn').click();
  await ws1.locator('#pharm-capture-info').waitFor({ state: 'visible' });
  await ws1.locator('#pharm-capture-privacy-note').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#pharm-capture-privacy-note').innerText(), /PAS nettoyées automatiquement/);
  await ws1.locator('#pharm-capture-info-btn').click();
  await ws1.locator('#pharm-capture-info').waitFor({ state: 'hidden' });

  const capturePath = path.join(dir, 'capture.png');
  const capturePng = new PNG({ width: 8, height: 8 });
  capturePng.data.fill(255);
  await fs.writeFile(capturePath, PNG.sync.write(capturePng));
  const [fc] = await Promise.all([
    ws1.waitForEvent('filechooser'),
    ws1.locator('#pharm-capture-browse').click(),
  ]);
  await fc.setFiles(capturePath);
  await ws1.locator('#pharm-capture-confirm-wrap').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#pharm-capture-previews').isVisible(), true);
  await ws1.locator('#pharmacist-reanalyze-btn').click();
  await ws1.waitForFunction(() => /côté serveur est désactivée par défaut/.test(document.getElementById('ai-panel-status')?.textContent ?? ''));
  // Remove the capture cleanly before continuing.
  await ws1.locator('#pharm-capture-previews .capture-remove').first().click();
  await ws1.locator('#pharm-capture-confirm-wrap').waitFor({ state: 'hidden' });

  // Identity alert stays inside #section-tech-intake; the binary Urgent toggle + elapsed timer
  // now sit in the case detail context actions (top right), not in the tech section.
  assert.equal(await ws1.locator('#section-tech-intake #identity-alert').isVisible(), true);
  assert.equal(await ws1.locator('#section-tech-intake #case-urgent-toggle').count(), 0);
  assert.equal(await ws1.locator('.case-detail-context-actions #case-urgent-toggle').isVisible(), true);
  assert.equal(await ws1.locator('.case-detail-context-actions #case-elapsed-timer').isVisible(), true);
  assert.equal(await ws1.locator('#case-elapsed-timer').getAttribute('data-stopped'), 'false');
  const timerBefore = await ws1.locator('#case-elapsed-timer').innerText();
  await ws1.waitForTimeout(1100);
  assert.notEqual(await ws1.locator('#case-elapsed-timer').innerText(), timerBefore, 'active case timer keeps running');
  const intolChipAlert = await ws1.locator('#case-answers .safety-chip', { hasText: 'Intolérances' }).getAttribute('data-alert');
  assert.equal(intolChipAlert, 'ok');

  // Urgency change in the context bar updates the badge.
  await ws1.locator('#case-urgent-toggle').click();
  assert.equal(await ws1.locator('#case-detail-urgency-badge').innerText(), 'Urgent');

  // Tech clinical complements are inline per theme (no global "nothing missing" shortcut) & collapsible biometrics.
  // The details start open only while checks are missing; open it for editing if it is already complete.
  if (!(await ws1.locator('#tech-complements-details').evaluate((el) => el.open))) {
    await ws1.locator('#tech-complements-summary').click();
  }
  assert.equal(await ws1.locator('#tech-complements-details').evaluate((el) => el.open), true);
  await ws1.locator('#tech-complements-grid [data-tech-comp-key="allergies"] button[data-val="no"]').click();
  await ws1.waitForFunction(() => /Vérifications enregistrées/.test(document.getElementById('tech-complements-status')?.textContent ?? ''));
  await ws1.locator('#tech-complements-grid [data-tech-comp-key="smoking"] button[data-val="yes"]').click();
  await ws1.waitForFunction(() => /Vérifications enregistrées/.test(document.getElementById('tech-complements-status')?.textContent ?? ''));
  for (const key of await ws1.locator('#tech-complements-grid [data-tech-comp-key]').evaluateAll((els) => els
    .filter((el) => !el.querySelector('button[aria-pressed="true"]'))
    .map((el) => el.dataset.techCompKey))) {
    await ws1.locator(`#tech-complements-grid [data-tech-comp-key="${key}"] button[data-val="no"]`).click();
    await ws1.waitForFunction(() => /Vérifications enregistrées/.test(document.getElementById('tech-complements-status')?.textContent ?? ''));
  }

  // Biométrie lives inline inside Collecte de données -> Données générales.
  // Typing weight and height to complete Collecte de données must keep <details> open and retain focus.
  assert.equal(await ws1.locator('#tech-biometrics-inline').isVisible(), true);
  await ws1.locator('#tech-weight').fill('');
  await ws1.locator('#tech-height').fill('');
  await ws1.locator('#tech-weight').focus();
  await ws1.locator('#tech-weight').pressSequentially('110');
  await ws1.locator('#tech-weight').dispatchEvent('change');
  await ws1.locator('#tech-height').focus();
  await ws1.locator('#tech-height').pressSequentially('175');
  assert.equal(await ws1.locator('#tech-complements-details').evaluate((el) => el.open), true);
  assert.equal(await ws1.evaluate(() => document.activeElement?.id ?? null), 'tech-height');
  assert.match((await ws1.locator('#tech-complements-summary').textContent()) ?? '', /Collecte de données \(complet\)/);
  await ws1.locator('#tech-height').dispatchEvent('change');

  // Signes vitaux & Laboratoires live as colored tabs inside Collecte de données.
  assert.equal(await ws1.locator('#collecte-tab-vitals').getAttribute('aria-selected'), 'false');
  await ws1.locator('#collecte-tab-vitals').click();
  assert.equal(await ws1.locator('#collecte-tab-vitals').getAttribute('aria-selected'), 'true');
  assert.equal(await ws1.locator('#tech-collecte-pane-vitals').isVisible(), true);
  assert.equal(await ws1.locator('#vital-bp-fields').isVisible(), true);
  assert.equal(await ws1.locator('#vital-glycemia-field').isVisible(), false);
  assert.match(await ws1.locator('label[for="vital-sbp"]').innerText(), /TAs \(mmHg\)/);
  assert.match(await ws1.locator('label[for="vital-dbp"]').innerText(), /TAd \(mmHg\)/);
  await ws1.locator('#vital-kind-group button[data-vital-kind="glycemia"]').click();
  assert.equal(await ws1.locator('#vital-glycemia-field').isVisible(), true);
  assert.equal(await ws1.locator('#vital-bp-fields').isVisible(), false);
  await ws1.locator('#vital-kind-group button[data-vital-kind="blood-pressure"]').click();
  await ws1.locator('#vital-date').fill('');
  await ws1.locator('#vital-date').pressSequentially('20261201');
  assert.equal(await ws1.locator('#vital-date').inputValue(), '2026-12-01');
  await ws1.locator('#vital-sbp').fill('145');
  await ws1.locator('#vital-dbp').fill('90');
  await ws1.locator('#vital-add').click();
  await ws1.waitForFunction(() => /TA 145\/90 mmHg/.test(document.getElementById('vitals-list')?.textContent ?? ''));

  assert.equal(await ws1.locator('#collecte-tab-labs').getAttribute('aria-selected'), 'false');
  await ws1.locator('#collecte-tab-labs').click();
  assert.equal(await ws1.locator('#collecte-tab-labs').getAttribute('aria-selected'), 'true');
  assert.equal(await ws1.locator('#tech-collecte-pane-labs').isVisible(), true);
  // Laboratoires starts minimized (no panel expanded until user clicks a panel chip).
  assert.equal(await ws1.locator('#lab-panel-body').isVisible(), false);
  for (const btn of await ws1.locator('#lab-panels button').all()) {
    assert.equal(await btn.getAttribute('aria-pressed'), 'false');
  }
  await ws1.locator('#lab-panels button[data-panel="fsc"]').click();
  await ws1.locator('#lab-panel-body').waitFor({ state: 'visible' });
  const labHeaders = await ws1.locator('#lab-panel-body thead th').allTextContents();
  assert.deepEqual(labHeaders, ['Analyte', 'Valeur', 'Unité', 'Valeurs de référence', 'Date']);
  assert.equal(await ws1.locator('#lab-panel-body .lab-add').count(), 0);
  await ws1.locator('#lab-panel-body input[aria-label="Valeur Plaq"]').fill('220');
  await ws1.waitForFunction(() => document.getElementById('lab-save-status')?.dataset?.state === 'saved');

  await ws1.locator('#lab-panels button[data-panel="lipidique"]').click();
  await ws1.locator('#lab-panel-body input[aria-label="Valeur Chol"]').fill('6.2');
  await ws1.locator('#lab-panel-body input[aria-label="Valeur HDL"]').fill('1.1');
  await ws1.waitForFunction(() => document.getElementById('lab-save-status')?.dataset?.state === 'saved');

  await ws1.locator('#lab-panels button[data-panel="fsc"]').click();
  assert.equal(await ws1.locator('#lab-panel-body input[aria-label="Valeur Plaq"]').inputValue(), '220');
  assert.match(await ws1.locator('#lab-panels button[data-panel="fsc"]').innerText(), /\(1\)/);

  await ws1.locator('#lab-date').fill('');
  await ws1.locator('#lab-date').pressSequentially('20261125');
  assert.equal(await ws1.locator('#lab-date').inputValue(), '2026-11-25');
  assert.equal(await ws1.locator('#lab-panel-body input[aria-label="Date Plaq"]').inputValue(), '2026-11-25');
  await ws1.waitForFunction(() => /2026-11-25/.test(document.getElementById('labs-list')?.textContent ?? '')
    && document.getElementById('lab-save-status')?.dataset?.state === 'saved');
  // Clicking the active panel chip again collapses the lab grid back down.
  await ws1.locator('#lab-panels button[data-panel="fsc"]').click();
  assert.equal(await ws1.locator('#lab-panel-body').isVisible(), false);

  // Explicit FRS CHD acknowledgement + inline HTA checkbox (calcOnly: never completes pharmacist_eval) + (i) popovers + removed legacy panels.
  assert.equal(await ws1.locator('#eval-smoker').count(), 0);
  assert.equal(await ws1.locator('#eval-frs-ack').count(), 0);
  assert.equal(await ws1.locator('#eval-conditions').count(), 0);
  assert.equal(await ws1.locator('#eval-meds').count(), 0);
  assert.equal(await ws1.locator('#pl67-details').count(), 0);
  assert.equal(await ws1.locator('#dkg-preview-details').count(), 0);
  assert.ok((await ws1.locator('#calc-scores-grid .calc-info-btn').count()) >= 1);
  assert.ok((await ws1.locator('#calc-scores-grid .calc-info-popover').count()) >= 1);
  assert.equal(await ws1.locator('input[type="checkbox"]#eval-frs-confirm').count(), 1);
  assert.equal(await ws1.locator('input[type="checkbox"]#eval-treated-hta').count(), 1);
  assert.equal(await ws1.locator('#eval-frs-confirm').isChecked(), false);
  const frsBeforeAck = await ws1.locator('.calc-kpi-card', { hasText: 'FRS 10 ans' }).locator('.calc-kpi-value').innerText();
  assert.match(frsBeforeAck, /Non disponible/i);
  const frsNoteBeforeAck = await ws1.locator('.calc-kpi-card', { hasText: 'FRS 10 ans' }).locator('.calc-kpi-note').innerText();
  assert.match(frsNoteBeforeAck, /Confirmation requise/i);
  await ws1.locator('#eval-frs-confirm').check();
  await ws1.waitForFunction(() => /\d/.test(
    Array.from(document.querySelectorAll('#calc-scores-grid .calc-kpi-card'))
      .find((c) => c.textContent?.includes('FRS 10 ans'))?.querySelector('.calc-kpi-value')?.textContent ?? '',
  ));
  const frsNoteAfterAck = await ws1.locator('.calc-kpi-card', { hasText: 'FRS 10 ans' }).locator('.calc-kpi-note').innerText();
  assert.match(frsNoteAfterAck, /CHD non validé/i);
  const evalBeforeHta = await ws1.locator('#workflow-progress-list li:nth-child(3)').getAttribute('data-state');
  assert.notEqual(evalBeforeHta, 'done');
  const frsUnchecked = await ws1.locator('.calc-kpi-card', { hasText: 'FRS 10 ans' }).locator('.calc-kpi-value').innerText();
  await ws1.locator('#eval-treated-hta').check();
  await ws1.waitForTimeout(150);
  const frsChecked = await ws1.locator('.calc-kpi-card', { hasText: 'FRS 10 ans' }).locator('.calc-kpi-value').innerText();
  assert.notEqual(frsChecked, frsUnchecked);
  assert.notEqual(await ws1.locator('#workflow-progress-list li:nth-child(3)').getAttribute('data-state'), 'done');
  assert.match(await ws1.locator('#calc-scores-grid').innerText(), /Poids idéal \(Devine\)/i);
  assert.match(await ws1.locator('#calc-scores-grid').innerText(), /Cholestérol non-HDL/i);
  assert.match(await ws1.locator('#calc-scores-grid').innerText(), /\bPAM\b[\s\S]*mmHg/i);
  await ws1.locator('.calc-kpi-card', { hasText: 'PAM' }).locator('.calc-info-btn').hover();
  assert.equal(await ws1.locator('.calc-kpi-card', { hasText: 'PAM' }).locator('.calc-info-popover').isVisible(), true);

  // Tech "Ajouter des données": plain text note saves locally WITHOUT calling AI ingest.
  await ws1.waitForTimeout(900); // let the debounced lab save settle so note save stays clean
  const ws1AiBeforeNote = ws1AiRequests.length;
  await ws1.locator('#case-note-input').fill('Température 38,5 °C au comptoir.');
  await ws1.locator('#save-case-note').click();
  await ws1.waitForFunction(() => /Note enregistrée/.test(document.getElementById('tech-ingest-status')?.textContent ?? ''));
  await ws1.waitForFunction(() => /38,5 °C/.test(document.getElementById('case-notes-list')?.textContent ?? ''));
  assert.equal(ws1AiRequests.length, ws1AiBeforeNote, 'plain-text note must not call AI endpoints');
  assert.equal(ws1AiRequests.some((r) => /ingest-data/.test(r.path)), false);

  // Tech confirm auto-collapses Stage 2 (with ✓ Confirmé pill), glides smoothly to Stage 3,
  // and triggers unified Pharmacist AI analysis including Tech notes + patient subjectiveSummary.
  const ws1AnalyzeBeforeConfirm = ws1AiRequests.filter((r) => /analyze$/.test(r.path)).length;
  await ws1.locator('#tech-initials').fill('AB');
  await ws1.locator('#tech-confirm-btn').click();
  await ws1.waitForFunction(() => /transmise au pharmacien/.test(document.getElementById('tech-message')?.textContent ?? ''));
  await ws1.locator('#ai-decision-card').waitFor({ state: 'visible', timeout: 10_000 });
  assert.equal(await ws1.locator('#section-tech-intake').evaluate((el) => el.classList.contains('is-collapsed')), true);
  assert.equal(await ws1.locator('.stage-collapse-btn[data-collapse-section="section-tech-intake"]').getAttribute('aria-expanded'), 'false');
  assert.match(await ws1.locator('#stage-done-tech').innerText(), /✓ Confirmé/);
  assert.equal(await ws1.locator('#section-pharmacist-eval').evaluate((el) => el.classList.contains('is-collapsed')), false);
  const ws1AnalyzePayloads = ws1AiRequests.filter((r) => /analyze$/.test(r.path)).slice(ws1AnalyzeBeforeConfirm);
  assert.equal(ws1AnalyzePayloads.length, 1);
  const ws1AnalyzeJson = JSON.parse(ws1AnalyzePayloads[0].body);
  assert.ok(Array.isArray(ws1AnalyzeJson.notes) && ws1AnalyzeJson.notes.some((n) => /38,5 °C/.test(String(n))));

  // Section 3 (Pharmacist View): side-by-side .pharm-plan-grid, compact .ai-footer-bar,
  // zero MCP/DKG/deterministic noise, #ai-preview-dialog, and #export-case-pdf-btn print sheet.
  assert.equal(await ws1.locator('#ai-explainer-details').count(), 0);
  assert.ok((await ws1.locator('#pharm-ai-judgment-disclaimer').innerText()).length < 240, 'AI disclaimer must stay short');
  assert.doesNotMatch(await ws1.locator('body').innerText(), /Sans PII|IA OpenCode Go|Pharmasoins MCP|DKG clinique|Analyse déterministe sans transmission externe/i);
  assert.equal(
    await ws1.evaluate(() => {
      const bar = document.getElementById('ai-engine-meta');
      const disc = document.getElementById('pharm-ai-judgment-disclaimer');
      const btn = document.getElementById('ai-open-settings-btn');
      return Boolean(bar?.classList.contains('ai-footer-bar') && disc && btn && bar.contains(disc) && bar.contains(btn)
        && btn.getBoundingClientRect().left >= disc.getBoundingClientRect().left);
    }),
    true,
    'compact .ai-footer-bar aligns #pharm-ai-judgment-disclaimer and #ai-open-settings-btn',
  );
  await ws1.locator('#ai-claimability-box').waitFor({ state: 'visible' });
  assert.equal(
    await ws1.evaluate(() => {
      const clarRect = document.querySelector('.pharm-clar-col')?.getBoundingClientRect();
      const evalRect = document.getElementById('eval-assessment')?.getBoundingClientRect();
      const planRect = document.querySelector('.patient-summary-field')?.getBoundingClientRect();
      const claimRect = document.getElementById('ai-claimability-box')?.getBoundingClientRect();
      return Boolean(
        document.querySelector('.pharm-plan-grid')
        && clarRect && evalRect && evalRect.left >= clarRect.right - 2
        && planRect && claimRect && claimRect.left >= planRect.right - 2
      );
    }),
    true,
    'Précisions sits left of Note clinique and Plan patient sits left of Références / Claimability on desktop',
  );

  await ws1.locator('#eval-ai-generate-btn').click();
  await ws1.waitForFunction(() => /S — Subjectif/.test(document.getElementById('eval-assessment')?.value ?? ''));
  const generatedSoap = await ws1.locator('#eval-assessment').inputValue();
  for (const section of ['S — Subjectif :', 'O — Objectif :', 'A — Analyse :', 'P — Plan d’intervention :']) {
    assert.ok(generatedSoap.includes(section), `structured SOAP note must include ${section}`);
  }
  await ws1.locator('#case-more-actions-summary').click();
  await ws1.locator('#ai-preview-btn').click();
  await ws1.locator('#ai-preview-dialog[open]').waitFor();
  assert.ok((await ws1.locator('#ai-brief-preview').innerText()).length > 20);
  await ws1.locator('#ai-preview-close-btn').click();
  await ws1.locator('#ai-preview-dialog[open]').waitFor({ state: 'detached' });

  await ws1.evaluate(() => {
    window.__origWs1Print = window.print;
    window.__ws1PrintText = '';
    window.print = () => {
      window.__ws1PrintText = document.getElementById('case-print-sheet')?.innerText ?? '';
    };
  });
  try {
    await ws1.locator('#case-more-actions-summary').click();
    await ws1.locator('#export-case-pdf-btn').click();
    const ws1Print = await ws1.evaluate(() => window.__ws1PrintText);
    assert.match(ws1Print, /Pharmacie Test Sync/);
    assert.match(ws1Print, /Fièvre/);
    assert.match(ws1Print, /145\/90/);
    assert.match(ws1Print, /S — Subjectif/);
    assert.match(ws1Print, /Résumé simplifié pour le patient/);
  } finally {
    await ws1.evaluate(() => {
      window.dispatchEvent(new Event('afterprint'));
      if (window.__origWs1Print) window.print = window.__origWs1Print;
      delete window.__origWs1Print;
      delete window.__ws1PrintText;
    });
  }
  await ws1.locator('#eval-assessment').fill('');

  await ws1.locator('#eval-template-select').selectOption('dap');
  assert.match(await ws1.locator('#eval-assessment').inputValue(), /D — DONNÉES/);
  await ws1.locator('#eval-assessment').fill('Note clinique existante');
  await ws1.locator('#eval-template-select').selectOption('soap');
  await ws1.locator('#eval-template-confirm').waitFor({ state: 'visible' });
  await ws1.locator('#eval-tpl-append').click();
  assert.match(await ws1.locator('#eval-assessment').inputValue(), /^Note clinique existante[\s\S]*S — SUBJECTIF/);
  await ws1.locator('#intervention-save-btn').click();
  await ws1.waitForFunction(() => /Intervention et évaluation enregistrées/.test(document.getElementById('intervention-message')?.textContent ?? ''));
  // Saving intervention auto-collapses Stage 3 (with ✓ Enregistré pill) and glides smoothly to Stage 4 (Suivi).
  assert.equal(await ws1.locator('#section-pharmacist-eval').evaluate((el) => el.classList.contains('is-collapsed')), true);
  assert.equal(await ws1.locator('.stage-collapse-btn[data-collapse-section="section-pharmacist-eval"]').getAttribute('aria-expanded'), 'false');
  assert.match(await ws1.locator('#stage-done-pharm').innerText(), /✓ Enregistré/);
  assert.equal(await ws1.locator('#section-followups').evaluate((el) => el.classList.contains('is-collapsed')), false);

  // Section 4 (Suivi): consolidated #followup-ai-box with collapsed ✎ edit box, 1-click Planifier suivi (IA),
  // Aucun suivi, and collapsed manual details.
  await ws1.locator('#followup-ai-box').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#case-complete-btn').isVisible(), false, 'complete button stays hidden before follow-up');
  assert.equal(await ws1.locator('#followup-ai-edit-wrap').isVisible(), false);
  assert.equal(await ws1.locator('#followup-ai-apply-btn').isVisible(), true);
  assert.equal(await ws1.locator('#case-fu-manual-details').evaluate((el) => el.open), false);

  await ws1.locator('#followup-ai-edit-btn').click();
  await ws1.locator('#followup-ai-edit-wrap').waitFor({ state: 'visible' });
  await ws1.locator('#followup-ai-edit-input').fill('Contrôle fièvre dans 7 jours');
  await ws1.locator('#followup-ai-apply-btn').scrollIntoViewIfNeeded();
  const scrollBeforeAiFu = await ws1.evaluate(() => window.scrollY);
  await ws1.locator('#followup-ai-apply-btn').click();
  await ws1.waitForFunction(() => /Suivi\(s\) enregistré\(s\)/.test(document.getElementById('case-fu-message')?.textContent ?? ''));
  assert.equal(await ws1.locator('#followup-ai-edit-wrap').isVisible(), false);
  const scrollAfterAiFu = await ws1.evaluate(() => window.scrollY);
  assert.ok(scrollAfterAiFu > 100 && Math.abs(scrollAfterAiFu - scrollBeforeAiFu) <= 260,
    `follow-up scheduling must preserve scroll position (before=${scrollBeforeAiFu}, after=${scrollAfterAiFu})`);
  await ws1.locator('#case-complete-btn').waitFor({ state: 'visible' });

  // Manual follow-up inputs live in a collapsed details block; open it before using the date.
  if (!(await ws1.locator('#case-fu-manual-details').evaluate((el) => el.open))) {
    await ws1.locator('#case-fu-manual-details summary').click();
  }
  assert.equal(await ws1.locator('#case-fu-manual-details').evaluate((el) => el.open), true);
  await ws1.locator('#case-fu-date').fill('2026-12-20');
  await ws1.locator('#case-fu-add').scrollIntoViewIfNeeded();
  const scrollBeforeManualFu = await ws1.evaluate(() => window.scrollY);
  await ws1.locator('#case-fu-add').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor();
  await ws1.locator('#complete-confirm-keep').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });
  const scrollAfterManualFu = await ws1.evaluate(() => window.scrollY);
  assert.ok(scrollAfterManualFu > 100 && Math.abs(scrollAfterManualFu - scrollBeforeManualFu) <= 260,
    `manual follow-up scheduling must preserve scroll position (before=${scrollBeforeManualFu}, after=${scrollAfterManualFu})`);
  await ws1.locator('#case-complete-btn').waitFor({ state: 'visible' });
  await ws1.locator('#no-followup-btn').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor();
  await ws1.locator('#complete-confirm-keep').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });

  // The right rail opens the patient history dialog; the dossier-link autocomplete replaces the legacy <select>.
  await ws1.locator('#rail-patient-link-btn').click();
  await ws1.locator('#patient-link-dialog[open]').waitFor();
  assert.equal(await ws1.locator('#patient-link-dialog').isVisible(), true);
  assert.equal(await ws1.locator('#patient-link-details').evaluate((el) => el.open), true);
  await ws1.locator('#patient-link-search').fill('Nadia');
  await ws1.waitForFunction(() => Boolean(document.getElementById('patient-link-results')?.querySelector?.('button[data-case-id]')));
  assert.ok((await ws1.locator('#patient-link-results button[data-case-id]').count()) >= 1);
  assert.equal(await ws1.locator('#patient-link-select').count(), 0);
  await ws1.locator('#patient-link-search').fill('');
  await ws1.locator('#patient-link-close').click();
  await ws1.locator('#patient-link-dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await ws1.locator('#workflow-progress-panel #rail-toolbox-btn').count(), 1);
  assert.equal(await ws1.locator('#workflow-progress-panel #rail-scroll-top-btn').count(), 1);
  assert.equal(await ws1.locator('#workflow-progress-panel #rail-delete-case-btn').count(), 1);
  for (const absentId of ['rail-jump-tech-btn', 'rail-jump-eval-btn', 'rail-jump-followup-btn']) {
    assert.equal(await ws1.locator(`#${absentId}`).count(), 0, `#${absentId} must be removed from Progression rail`);
  }

  const detailOverflowDesktop = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(detailOverflowDesktop <= 0, `/tableau open dossier overflows at 1440px by ${detailOverflowDesktop}px`);

  // #case-detail-close is retired: the identity header minimizes and restores the dossier.
  await ws1.locator('#case-detail-identity').click();
  assert.equal(await ws1.evaluate(() => document.getElementById('case-detail')?.classList.contains('is-minimized')), true);
  assert.equal(await ws1.locator('#case-detail .dossier-grid').isVisible(), false);
  await ws1.locator('#case-detail-identity').click();
  assert.equal(await ws1.evaluate(() => document.getElementById('case-detail')?.classList.contains('is-minimized')), false);

  // Patients top tab renders the indexed directory panel + Law 25 rights / legal-hold controls.
  await ws1.locator('button[data-panel="patients"]').click();
  await ws1.locator('#patients-panel').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#patients-count').innerText(), /patient/);
  assert.ok((await ws1.locator('#patients-list li').count()) >= 1);
  await ws1.locator('#patients-list .patient-card-btn').first().click();
  await ws1.locator('#patient-dossier-detail').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#patient-dossier-detail').evaluate((node) => Boolean(node.closest('li.patients-directory-item.is-expanded'))), true, 'patient dossier expands inline below the clicked patient');
  await ws1.locator('#patient-dossier-copy-btn').waitFor({ state: 'visible' });
  await ws1.locator('#patient-dossier-save-btn').waitFor({ state: 'visible' });
  await ws1.locator('#patient-dossier-print').waitFor({ state: 'visible' });
  await ws1.locator('.patient-compliance-menu > summary').click();
  await ws1.locator('#patient-dossier-export-json').waitFor({ state: 'visible' });
  await ws1.locator('#patient-dossier-access-request').waitFor({ state: 'visible' });
  await ws1.locator('#patient-dossier-cases .patient-dossier-toggle-btn').first().click();
  const holdBtn = ws1.locator('#patient-dossier-cases .legal-hold-btn').first();
  await holdBtn.waitFor({ state: 'visible' });
  await holdBtn.click();
  await ws1.waitForFunction(() => document.querySelector('#patient-dossier-cases .legal-hold-btn')?.getAttribute('aria-pressed') === 'true');
  await holdBtn.click();
  await ws1.waitForFunction(() => document.querySelector('#patient-dossier-cases .legal-hold-btn')?.getAttribute('aria-pressed') === 'false');
  await ws1.locator('#patient-dossier-close').click();
  await ws1.locator('button[data-panel="cases"]').click();

  // Mobile (390px) open dossier layout check + zero overflow.
  await ws2.locator('#case-list .case-card-btn', { hasText: 'Léo Tablette' }).click();
  await ws2.locator('#case-detail').waitFor({ state: 'visible' });
  const detailOverflowMobile = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(detailOverflowMobile <= 0, `/tableau open dossier overflows at 390px by ${detailOverflowMobile}px`);
  await ws2.locator('#case-detail-identity').click();
  assert.equal(await ws2.evaluate(() => document.getElementById('case-detail')?.classList.contains('is-minimized')), true);

  // 8. Encrypted backup `.psbackup.enc` export, extra mutation, then verify + restore across workstations.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-storage-section').waitFor({ state: 'visible' });
  if (!(await ws1.locator('#vault-export-passphrase-details').evaluate((el) => el.open))) {
    await ws1.locator('#vault-export-passphrase-details > summary').click();
  }
  await ws1.locator('#vault-export-passphrase').fill('BackupSecretPass2026!');
  const [download] = await Promise.all([
    ws1.waitForEvent('download'),
    ws1.locator('#vault-export-backup').click(),
  ]);
  const backupPath = path.join(dir, 'exported.psbackup.enc');
  await download.saveAs(backupPath);
  const backupJson = JSON.parse(await fs.readFile(backupPath, 'utf8'));
  assert.equal(backupJson.format, 'pharmasoins-vault-backup');
  assert.equal(backupJson.counts.cases, 5);

  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#assisted-open').click();
  await ws1.locator('#assisted-dialog[open]').waitFor();
  await ws1.locator('#assisted-no-ramq').check();
  await ws1.locator('#assisted-first-name').fill('Temporaire');
  await ws1.locator('#assisted-last-name').fill('Effacée');
  await ws1.locator('#assisted-phone').fill('5145550122');
  await ws1.locator('#assisted-sex').selectOption('female');
  await ws1.locator('#assisted-dob').fill('1990-02-02');
  await ws1.locator('#assisted-reason').fill('Test restauration');
  await ws1.locator('#assisted-consent').check();
  await ws1.locator('#assisted-submit').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => /Temporaire Effacée/.test(document.getElementById('case-list')?.textContent ?? ''));

  // Planning a follow-up reveals "Terminer la consultation", clicking it completes directly & stops the elapsed timer.
  await ws1.locator('#followup-ai-edit-btn').click();
  await ws1.locator('#followup-ai-edit-input').fill('Suivi symptômes dans 7 jours');
  await ws1.locator('#followup-ai-apply-btn').click();
  await ws1.waitForFunction(() => /Suivi\(s\) enregistré\(s\)/.test(document.getElementById('case-fu-message')?.textContent ?? ''));
  await ws1.locator('#case-complete-btn').waitFor({ state: 'visible' });
  await ws1.locator('#case-complete-btn').click();
  await ws1.waitForFunction(() => document.getElementById('case-elapsed-timer')?.dataset?.stopped === 'true');
  assert.equal(await ws1.locator('#case-complete-btn').isVisible(), false, 'complete button hides once consultation is done');
  const stoppedTimer = await ws1.locator('#case-elapsed-timer').innerText();
  await ws1.waitForTimeout(1100);
  assert.equal(await ws1.locator('#case-elapsed-timer').innerText(), stoppedTimer, 'completed case timer stays frozen');

  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  if (!(await ws1.locator('#vault-restore-details').evaluate((el) => el.open))) {
    await ws1.locator('#vault-restore-details > summary').click();
  }
  await ws1.locator('#vault-restore-file').setInputFiles(backupPath);
  await ws1.locator('#vault-restore-passphrase').fill('BackupSecretPass2026!');
  await ws1.locator('#vault-restore-preview').click();
  await ws1.locator('#vault-restore-confirm').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#vault-restore-summary').innerText(), /5 consultation/);
  await ws1.locator('#vault-restore-confirm').click();
  await ws1.waitForFunction(() => /Restauration terminée/.test(document.getElementById('vault-settings-message')?.textContent ?? ''));

  await ws1.locator('button[data-panel="cases"]').click();
  await ws1.waitForFunction(() => !/Temporaire Effacée/.test(document.getElementById('case-list')?.textContent ?? ''));
  const ws1List = await ws1.locator('#case-list').innerText();
  assert.match(ws1List, /Camille Synchronisée/);
  assert.match(ws1List, /Léo Tablette/);
  assert.match(ws1List, /Nadia HorsLigne/);
  assert.match(ws1List, /Marc Deuxieme/);
  assert.match(ws1List, /Sophie SalleAttente/);

  await ws2.waitForFunction(() => !/Temporaire Effacée/.test(document.getElementById('case-list')?.textContent ?? ''));

  // 9. Quick v2 `.psbackup.enc` export (no separate passphrase), merge restore + pre-restore checkpoint, and gate recovery.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-quick-export').waitFor({ state: 'visible' });
  const [quickDownload] = await Promise.all([
    ws1.waitForEvent('download'),
    ws1.locator('#vault-quick-export').click(),
  ]);
  const quickBackupPath = path.join(dir, 'quick-v2.psbackup.enc');
  await quickDownload.saveAs(quickBackupPath);
  const quickJson = JSON.parse(await fs.readFile(quickBackupPath, 'utf8'));
  assert.equal(quickJson.format, 'pharmasoins-vault-backup');
  assert.equal(quickJson.version, 2);
  assert.equal(quickJson.authMode, 'vault-key');
  assert.equal(quickJson.counts.cases, 5);

  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#assisted-open').click();
  await ws1.locator('#assisted-dialog[open]').waitFor();
  await ws1.locator('#assisted-no-ramq').check();
  await ws1.locator('#assisted-first-name').fill('Fusion');
  await ws1.locator('#assisted-last-name').fill('Garde');
  await ws1.locator('#assisted-phone').fill('5145550133');
  await ws1.locator('#assisted-sex').selectOption('female');
  await ws1.locator('#assisted-dob').fill('1991-03-03');
  await ws1.locator('#assisted-reason').fill('Test fusion sauvegarde');
  await ws1.locator('#assisted-consent').check();
  await ws1.locator('#assisted-submit').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });

  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  if (!(await ws1.locator('#vault-restore-details').evaluate((el) => el.open))) {
    await ws1.locator('#vault-restore-details > summary').click();
  }
  await ws1.locator('#vault-restore-mode').selectOption('merge');
  await ws1.locator('#vault-restore-file').setInputFiles(quickBackupPath);
  await ws1.locator('#vault-restore-passphrase').fill('');
  await ws1.locator('#vault-restore-preview').click();
  await ws1.locator('#vault-restore-confirm').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#vault-restore-summary').innerText(), /Format pharmacie v2.*5 consultation/);
  await ws1.locator('#vault-restore-confirm').click();
  await ws1.waitForFunction(() => /Restauration terminée/.test(document.getElementById('vault-settings-message')?.textContent ?? ''));
  await ws1.locator('#vault-checkpoints-wrap').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#vault-checkpoints-list').innerText(), /Avant restauration/);

  // 9b. Checkpoint "Prévisualiser" decrypts and reveals restore confirmation, plus Parameters AI model selector & mobile fit.
  await ws1.locator('#vault-checkpoints-list button', { hasText: 'Prévisualiser' }).first().click();
  await ws1.waitForFunction(() => document.getElementById('vault-restore-summary')?.dataset?.state === 'ready');
  assert.equal(await ws1.locator('#vault-restore-summary').isVisible(), true);
  assert.equal(await ws1.locator('#vault-restore-confirm').isVisible(), true);

  await ws1.locator('button[data-settings-tab="ai"]').click();
  await ws1.locator('#settings-ai-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#vault-storage-section').isVisible(), false);

  // 9b. Law 25 two-mode AI settings: CQL Canada direct (via Montréal Oracle VPS proxy) by default,
  // or an operator-owned OpenAI-compatible server called directly from the browser (never through /api/ai/*).
  const engineSummary = await ws1.locator('#ai-active-engine-summary').innerText();
  assert.match(engineSummary, /CQL|Mode démo gratuit \(Canada\)/i);
  assert.match(engineSummary, /Canada|Montr[eé]al|Colombie-Britannique/i);
  assert.doesNotMatch(engineSummary, /Vertex|Bedrock/i);
  assert.doesNotMatch(engineSummary, /OpenCode/i);
  assert.equal(await ws1.locator('#ai-mode-cql').getAttribute('aria-checked'), 'true');
  assert.equal(await ws1.locator('#ai-routing-grid').isVisible(), true);
  assert.match(await ws1.locator('#ai-primary-card').innerText(), /CQL|DeepSeek/i);
  assert.equal(await ws1.locator('#ai-fallback-card').count(), 0, 'Google Vertex fallback card removed');
  assert.equal(await ws1.locator('#ai-self-hosted-fields').isVisible(), false);

  const selfHostedUrl = ws1.locator('#ai-self-hosted-url, #ai-self-hosted-base-url, #ai-self-hosted-fields input[type="url"]').first();
  const selfHostedModel = ws1.locator('#ai-self-hosted-model, #ai-self-hosted-model-select, #ai-self-hosted-fields select, #ai-self-hosted-fields input[name="model"]').first();
  const selfHostedSave = ws1.locator('#ai-self-hosted-save, #ai-self-hosted-save-btn').first();
  const selfHostedTier = async (expected) => {
    await ws1.waitForFunction(
      (tier) => document.getElementById('ai-self-hosted-badge')?.dataset?.tier === tier,
      expected,
    );
    return ws1.locator('#ai-self-hosted-badge').getAttribute('data-tier');
  };
  const setSelfHostedModel = async (model) => {
    const tag = await selfHostedModel.evaluate((el) => el.tagName);
    if (tag === 'SELECT') await selfHostedModel.selectOption(model);
    else await selfHostedModel.fill(model);
  };
  const storedAiConfig = () => ws1.evaluate(() => {
    try { return JSON.parse(localStorage.getItem('pharmasoins:ai-provider-v2') || 'null'); } catch { return null; }
  });

  await ws1.locator('#ai-mode-self-hosted').click();
  await ws1.locator('#ai-self-hosted-fields').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#ai-routing-grid').isVisible(), false);
  assert.equal(await ws1.locator('#ai-mode-self-hosted').getAttribute('aria-checked'), 'true');
  assert.equal(await ws1.locator('#ai-mode-cql').getAttribute('aria-checked'), 'false');

  // A plain-HTTP public host is refused (only loopback/LAN may use http) and must never activate.
  await selfHostedUrl.fill('http://ai.example.com/v1');
  assert.equal(await selfHostedTier('blocked'), 'blocked');
  assert.equal(await selfHostedSave.isDisabled(), true, 'a blocked endpoint cannot be saved');
  assert.notEqual((await storedAiConfig())?.baseUrl, 'http://ai.example.com/v1', 'blocked endpoint must not be saved');
  assert.notEqual((await storedAiConfig())?.mode, 'self-hosted-openai', 'blocked endpoint must not activate self-hosted mode');

  // A public HTTPS host is allowed only after an explicit DPA acknowledgement.
  await setSelfHostedModel('llama3.2');
  await selfHostedUrl.fill('https://ai.mypharmacy.ca/v1');
  assert.equal(await selfHostedTier('public'), 'public');
  await ws1.locator('#ai-self-hosted-dpa-wrap').waitFor({ state: 'visible' });
  assert.equal(await selfHostedSave.isDisabled(), true, 'public host needs the DPA acknowledgement');
  await ws1.locator('#ai-self-hosted-dpa-check').check();
  assert.equal(await selfHostedSave.isDisabled(), false, 'DPA-confirmed public host becomes saveable');
  assert.notEqual((await storedAiConfig())?.baseUrl, 'https://ai.mypharmacy.ca/v1', 'nothing saved without an explicit click');

  // A loopback server is trusted and is probed/tested directly by the browser.
  const selfHostedServer = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'llama3.2' }] }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'llama3.2', choices: [{ message: { content: '{"ok":true}' } }] }));
      return;
    }
    res.writeHead(404, cors);
    res.end();
  });
  await new Promise((resolve) => selfHostedServer.listen(0, '127.0.0.1', resolve));
  const selfHostedPort = selfHostedServer.address().port;
  try {
    const aiRequestsBefore = ws1AiRequests.length;
    await selfHostedUrl.fill(`http://127.0.0.1:${selfHostedPort}/v1`);
    assert.equal(await selfHostedTier('local'), 'local');
    await setSelfHostedModel('llama3.2');
    assert.equal(await selfHostedSave.isDisabled(), false, 'loopback server is saveable');
    await ws1.locator('#ai-self-hosted-test-btn').click();
    await ws1.waitForFunction(() => /llama3\.2|r[eé]ussie|succ[eè]s/i.test(document.getElementById('ai-self-hosted-status')?.textContent ?? ''));
    await selfHostedSave.click();
    await ws1.waitForFunction(() => {
      try { return JSON.parse(localStorage.getItem('pharmasoins:ai-provider-v2') || 'null')?.mode === 'self-hosted-openai'; } catch { return false; }
    });
    const stored = await storedAiConfig();
    assert.equal(stored.baseUrl, `http://127.0.0.1:${selfHostedPort}/v1`);
    assert.equal(stored.model, 'llama3.2');
    assert.equal(JSON.stringify(stored).includes('apiKey'), false, 'non-secret config never stores the API key');
    assert.equal(ws1AiRequests.length, aiRequestsBefore, 'self-hosted test/save must not touch /api/ai/*');
  } finally {
    await new Promise((resolve) => selfHostedServer.close(resolve));
  }

  // Switching back to managed Canadian AI and resetting restores the managed default cleanly.
  await ws1.locator('#ai-mode-cql').click();
  await ws1.locator('#ai-reset-btn').click();
  await ws1.waitForFunction(() => /CQL|Mode démo gratuit \(Canada\)/i.test(document.getElementById('ai-active-engine-summary')?.textContent ?? '') && /Canada|Montr[eé]al|Colombie-Britannique/i.test(document.getElementById('ai-active-engine-summary')?.textContent ?? ''));
  assert.equal(await ws1.locator('#ai-routing-grid').isVisible(), true);
  assert.doesNotMatch(await ws1.locator('#ai-active-engine-summary').innerText(), /Vertex|Bedrock|OpenCode/i);
  const settingsOverflowDesktop = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(settingsOverflowDesktop <= 0, `/tableau settings overflows at 1440px by ${settingsOverflowDesktop}px`);

  // Audit Law 25 explicit disabled mode + 15-minute shared-PC idle option in settings.
  await ws1.locator('button[data-settings-tab="storage"]').click();
  assert.equal(await ws1.locator('#vault-idle-timeout option[value="900000"]').count(), 1);
  await ws1.locator('button[data-settings-tab="ai"]').click();
  const requestsBeforeDisabled = ws1AiRequests.length;
  await ws1.locator('#ai-mode-disabled').click();
  assert.equal(await ws1.locator('#ai-mode-disabled').getAttribute('aria-checked'), 'true');
  assert.equal(await ws1.locator('#ai-routing-grid').isVisible(), false);
  assert.equal(await ws1.locator('#ai-cql-active-panel').isVisible(), false);
  assert.equal(await ws1.locator('#ai-self-hosted-fields').isVisible(), false);
  assert.equal(await ws1.locator('#ai-disabled-panel').isVisible(), true);
  assert.equal(await ws1.locator('#ai-reasoning-field').isVisible(), false);
  assert.equal(await ws1.locator('#ai-test-btn').isVisible(), false);
  await ws1.locator('#ai-save-btn').click();
  await ws1.waitForFunction(() => {
    try { return JSON.parse(localStorage.getItem('pharmasoins:ai-provider-v2') || 'null')?.mode === 'disabled'; } catch { return false; }
  });
  assert.equal(ws1AiRequests.length, requestsBeforeDisabled, 'disabled AI mode must not call /api/ai/*');
  await ws1.locator('#ai-mode-cql').click();
  await ws1.locator('#ai-reset-btn').click();
  await ws1.waitForFunction(() => /CQL|Mode démo gratuit \(Canada\)/i.test(document.getElementById('ai-active-engine-summary')?.textContent ?? ''));

  // Bilateral Law 25 / art. 77 compliance gate:
  // - Demo mode (before going live) keeps Posters/QR open to try with demo patients.
  // - Going live (Remote Access + Go-Live Wizard Step 4) is locked until bilateral signature is completed.
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  assert.equal(await ws1.locator('#posters-compliance-gate').isVisible(), false, 'demo mode keeps waiting-room QR open without blocking trial');
  await ws1.locator('#production-wizard-open-btn').click();
  await ws1.locator('#production-wizard-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#production-wizard-dialog [data-wizard-go="4"]').click();
  await ws1.locator('#wiz-bilateral-sign-box').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#production-activate-btn').isDisabled(), true, 'go-live activation must stay locked until bilateral signature');
  await ws1.locator('#production-wizard-close').click();
  await ws1.locator('#production-wizard-dialog[open]').waitFor({ state: 'detached' });

  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-remote-jump-btn').click();
  await ws1.locator('#vault-remote-compliance-gate').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#vault-remote-start').isDisabled(), true, 'remote enroll must be locked before bilateral compliance signature');
  await ws1.locator('#vault-remote-sign-compliance-btn').click();
  await ws1.locator('#compliance-sign-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#compliance-sign-cancel').click();
  await ws1.locator('#compliance-sign-dialog[open]').waitFor({ state: 'detached' });

  // Clickwrap art. 77 bilateral mandate: navigate from AI status card -> Storage panel, sign, verify server countersignature & unlock.
  await ws1.locator('button[data-settings-tab="ai"]').click();
  await ws1.locator('#ai-art77-status-box').waitFor({ state: 'visible' });
  await ws1.locator('#ai-art77-manage-btn').click();
  await ws1.locator('#vault-art77-mandate-details[open]').waitFor({ state: 'visible' });
  await ws1.locator('#vault-art77-rprp-name').fill('Dre Jeanne Bélanger');
  await ws1.locator('#vault-art77-rprp-email').fill('rprp@pharmacie.example');
  await ws1.locator('#vault-art77-neq').fill('1234567890');
  await ws1.locator('#vault-art77-accept-btn').click();
  await ws1.waitForFunction(() => /Cochez/i.test(document.getElementById('vault-art77-message')?.textContent ?? ''));
  await ws1.locator('#vault-art77-ack').check();
  await ws1.locator('#vault-art77-accept-btn').click();
  await ws1.waitForFunction(() => /consigné|accepté|signée/i.test(document.getElementById('vault-art77-message')?.textContent ?? ''));
  await ws1.waitForFunction(() => /ps-art77-[a-f0-9]{16}/.test(document.getElementById('vault-art77-countersign-text')?.textContent ?? ''));
  await ws1.locator('#vault-art77-print-btn').waitFor({ state: 'visible' });
  await ws1.locator('#vault-art77-export-json').waitFor({ state: 'visible' });
  await ws1.locator('#vault-art77-revoke-btn').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#vault-remote-compliance-gate').isVisible(), false, 'remote compliance gate hides after signing');
  assert.equal(await ws1.locator('#vault-remote-start').isDisabled(), false, 'remote enroll unlocks after bilateral signature');
  await ws1.locator('button[data-settings-tab="ai"]').click();
  await ws1.waitForFunction(() => /Dre Jeanne Bélanger/.test(document.getElementById('ai-art77-status-text')?.textContent ?? ''));
  await ws1.locator('#ai-art77-print-shortcut').waitFor({ state: 'visible' });

  // Checklist d'adoption, registre des demandes 30 j et prévisualisation de rétention dans Dossier & sauvegardes.
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-check-efvp').check();
  await ws1.waitForFunction(() => /1 \/ 4/.test(document.getElementById('vault-adoption-checklist-progress')?.textContent ?? ''));
  await ws1.locator('#vault-rights-requests-details > summary').click();
  await ws1.locator('#vault-rights-requests-details[open]').waitFor({ state: 'visible' });
  await ws1.locator('#vault-rights-patient').fill('Camille Exemple');
  await ws1.locator('#vault-rights-add-btn').click();
  await ws1.waitForFunction(() => /échéance 30 jours/i.test(document.getElementById('vault-rights-status')?.textContent ?? ''));
  await ws1.locator('#vault-rights-list .rights-request-actions button').first().click();
  await ws1.waitForFunction(() => /marquée traitée/i.test(document.getElementById('vault-rights-status')?.textContent ?? ''));
  await ws1.locator('#vault-retention-details > summary').click();
  await ws1.locator('#vault-retention-details[open]').waitFor({ state: 'visible' });
  await ws1.locator('#vault-retention-preview-btn').click();
  await ws1.locator('#vault-retention-preview-summary').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#vault-retention-preview-summary').innerText(), /Simulation/);

  // Rendered contrast & focus ring check on tabbed Settings in light and dark mode (both Storage accordions and AI tab).
  const lightStorageContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(lightStorageContrast.failures, [], `light storage contrast: ${JSON.stringify(lightStorageContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const darkStorageContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(darkStorageContrast.failures, [], `dark storage contrast: ${JSON.stringify(darkStorageContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  await ws1.locator('button[data-settings-tab="ai"]').click();
  const lightSettingsContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(lightSettingsContrast.failures, [], `light settings contrast: ${JSON.stringify(lightSettingsContrast.failures)}`);
  const tabFocusRing = await focusRingContrast(ws1, '#settings-tab-ai');
  assert.equal(tabFocusRing.ok, true, `tab focus ring contrast failed: ${JSON.stringify(tabFocusRing)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const darkSettingsContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(darkSettingsContrast.failures, [], `dark settings contrast: ${JSON.stringify(darkSettingsContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  await ws2.locator('button[data-panel="settings"]').click();
  for (const tabKey of ['accueil', 'storage', 'ai']) {
    await ws2.locator(`button[data-settings-tab="${tabKey}"]`).click();
    const mobileTabOverflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(mobileTabOverflow <= 0, `/tableau settings tab ${tabKey} overflows at 390px by ${mobileTabOverflow}px`);
  }
  await ws2.locator('#settings-ai-section').waitFor({ state: 'visible' });
  const settingsOverflowMobile = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(settingsOverflowMobile <= 0, `/tableau settings overflows at 390px by ${settingsOverflowMobile}px`);

  // 9c. Local-first #patient-qr-dialog dispatches SMS & Email via /api/direct-link without vendor/Zebra jargon.
  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#qr-print-open').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor();
  assert.equal(await ws1.locator('#patient-qr-email').count(), 0);
  assert.equal(await ws1.locator('#patient-qr-sms').count(), 0);
  assert.doesNotMatch(await ws1.locator('#patient-qr-dialog').innerText(), /Telnyx|Resend|Zebra/i);
  await ws1.waitForFunction(() => {
    const btn = document.getElementById('direct-link-send-btn');
    return Boolean(btn && !btn.disabled);
  });
  await ws1.locator('#direct-link-dest').fill('5145550177');
  await ws1.locator('#direct-link-send-btn').click();
  await ws1.waitForFunction(() => /Lien envoyé par SMS/i.test(document.getElementById('direct-link-status')?.textContent ?? ''));
  await ws1.locator('#direct-link-tab-email').click();
  await ws1.locator('#direct-link-dest').fill('patient.vault@example.invalid');
  await ws1.locator('#direct-link-send-btn').click();
  await ws1.waitForFunction(() => /Lien envoyé par courriel/i.test(document.getElementById('direct-link-status')?.textContent ?? ''));
  await ws1.locator('#patient-qr-close').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  await ws1.locator('button[data-panel="cases"]').click();
  const mergedList = await ws1.locator('#case-list').innerText();
  assert.match(mergedList, /Camille Synchronisée/);
  assert.match(mergedList, /Fusion Garde/);

  const ws3Ctx = await openContext({ width: 1280, height: 860 });
  const ws3 = await ws3Ctx.newPage();
  await ws3.addInitScript(() => {
    const createMemDir = (dirName = 'RestoredFolder') => {
      const dirs = new Map();
      const files = new Map();
      const api = {
        kind: 'directory',
        name: dirName,
        async queryPermission() { return 'granted'; },
        async requestPermission() { return 'granted'; },
        async getDirectoryHandle(name, { create = false } = {}) {
          if (dirs.has(name)) return dirs.get(name);
          if (!create) throw new DOMException('Not found', 'NotFoundError');
          const sub = createMemDir(name);
          dirs.set(name, sub);
          return sub;
        },
        async getFileHandle(name, { create = false } = {}) {
          if (!files.has(name)) {
            if (!create) throw new DOMException('Not found', 'NotFoundError');
            files.set(name, '');
          }
          return {
            kind: 'file',
            name,
            async getFile() {
              const content = files.get(name) ?? '';
              return { size: content.length, lastModified: Date.now(), async text() { return content; } };
            },
            async createWritable() {
              let buf = '';
              return {
                async write(chunk) { buf += String(chunk ?? ''); },
                async close() { files.set(name, buf); },
                async abort() {},
              };
            },
          };
        },
        async *entries() {
          for (const [k, d] of dirs.entries()) yield [k, d];
          for (const [k] of files.entries()) {
            yield [k, await api.getFileHandle(k, { create: false })];
          }
        },
        async removeEntry(name) {
          files.delete(name);
          dirs.delete(name);
        },
      };
      return api;
    };
    const rootDir = createMemDir('RestoredPharmasoins');
    window.showDirectoryPicker = async () => rootDir;
  });
  await ws3.goto(`${srv.origin}/tableau`);
  await ws3.locator('#vault-gate-restore-open').waitFor({ state: 'visible' });
  await ws3.locator('#vault-gate-restore-open').click();
  await ws3.locator('#vault-gate-restore-panel').waitFor({ state: 'visible' });
  assert.equal(await ws3.locator('#vault-gate-restore-target option[value="browser"]').count(), 0, 'browser-only restore option removed');
  await ws3.locator('#vault-gate-restore-file').setInputFiles(quickBackupPath);
  await ws3.locator('#vault-gate-restore-secret').fill(PASS);
  await ws3.locator('#vault-gate-restore-target').selectOption('folder');
  await ws3.locator('#vault-gate-restore-preview').click();
  await ws3.locator('#vault-gate-restore-confirm').waitFor({ state: 'visible' });
  assert.match(await ws3.locator('#vault-gate-restore-summary').innerText(), /5 consultation/);
  await ws3.locator('#vault-gate-restore-confirm').click();
  await ws3.locator('#dashboard').waitFor({ state: 'visible' });
  await ws3.locator('button[data-panel="cases"]').click();
  const recoveredList = await ws3.locator('#case-list').innerText();
  assert.match(recoveredList, /Camille Synchronisée/);
  assert.match(recoveredList, /Sophie SalleAttente/);
  await ws3Ctx.close();

  // 10. Vaccination tab: import legacy Reclamacie JSON backup locally and verify sync to ws2.
  const legacyVaccPath = path.join(dir, 'reclamacie-backup.json');
  await fs.writeFile(legacyVaccPath, JSON.stringify({
    backupType: 'reclamacie-vaccination',
    backupVersion: 1,
    pharmacyId: 'default',
    schemaVersion: 6,
    exportedAt: '2026-12-06T15:00:00.000Z',
    settings: {
      pharmacistName: 'Dre Synthetique',
      licenseNumber: '778899',
      vaccineLots: [{ id: 'lot-rec-1', vaccine: 'covid', product: '', lot: 'LOT-REC-26', current: true, active: true }],
    },
    settingsUpdatedAt: '2026-12-06T12:00:00.000Z',
    appointments: [
      {
        id: 'rec-browser-1',
        date: '2026-12-22',
        time: '09:00',
        name: 'Fictive Réclamacie',
        phone: '514-555-0144',
        ramq: 'RECF75010101',
        birthDate: '1975-01-01',
        vaccines: { covid: true },
        status: 'vaccine',
        vaccineDetails: { administeredVaccines: { covid: true }, vaccineLots: { covid: 'LOT-REC-26' } },
        notes: 'Importé en navigateur',
        revision: 1,
      },
      {
        id: 'rec-browser-2',
        date: '2026-12-23',
        time: '09:03',
        name: 'Second Patient Fictif',
        phone: '514-555-0145',
        ramq: 'SECF80020202',
        birthDate: '1980-02-02',
        vaccines: { grippe: true },
        vaccineDetails: { grippeProduct: 'regulier' },
        status: 'planifie',
        notes: '',
        revision: 1,
      },
    ],
    interests: [
      {
        id: 'rec-browser-int-1',
        name: 'Attente Réclamacie',
        phone: '514-555-0146',
        ramq: 'ATTR85030303',
        birthDate: '1985-03-03',
        vaccines: { zona: true },
        status: 'a_appeler',
        notes: '',
        revision: 1,
      },
    ],
  }));

  await ws1.locator('button[data-panel="vaccination"]').click();
  await ws1.locator('#vaccination-panel').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => document.querySelector('#vacc-syncStatus')?.classList.contains('online'));

  await ws1.locator('#vacc-btnSettings').click();
  await ws1.locator('#vacc-settingsDialog[open]').waitFor();
  await ws1.locator('#vacc-btnRestoreBackup:not([disabled])').waitFor();
  await ws1.locator('#vacc-restoreMode').selectOption('replace');
  await ws1.locator('#vacc-restoreFile').setInputFiles(legacyVaccPath);
  await ws1.locator('#vacc-restorePreview').waitFor({ state: 'visible' });
  const vaccPreviewText = await ws1.locator('#vacc-restorePreviewText').innerText();
  assert.match(vaccPreviewText, /Réclamacie/);
  assert.match(vaccPreviewText, /default/);
  assert.match(vaccPreviewText, /2 rendez-vous, 1 entrées liste d’attente/);

  await ws1.locator('#vacc-btnConfirmRestore').click();
  await ws1.locator('#vacc-settingsDialog[open]').waitFor({ state: 'detached' });
  await ws1.waitForFunction(() => /Import Réclamacie terminé/.test(document.getElementById('vacc-toast')?.textContent ?? ''));

  await ws1.locator('#vacc-scheduleDate').fill('2026-12-22');
  await ws1.locator('#vacc-scheduleDate').dispatchEvent('change');
  await ws1.waitForFunction(() => /Fictive Réclamacie/.test(document.getElementById('vacc-schedule')?.textContent ?? ''));
  assert.match(await ws1.locator('#vacc-schedule').innerText(), /LOT-REC-26/);

  // Verify compact N° call-number input when Présent is clicked and Vaccination focus expand/minimize mode.
  await ws1.locator('[data-appointment-id="rec-browser-1"] .vacc-quick-present').click();
  const callNumInput = ws1.locator('[data-appointment-id="rec-browser-1"][data-status="present"] .vacc-call-number input');
  await callNumInput.waitFor({ state: 'visible' });
  const callNumBox = await callNumInput.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  assert.ok(callNumBox.width > 20 && callNumBox.width <= 70, `N° input width should stay compact (got ${callNumBox.width}px)`);
  assert.ok(callNumBox.height >= 20 && callNumBox.height <= 40, `N° input height should stay compact (got ${callNumBox.height}px)`);

  await ws1.locator('#vacc-btnFocus').click();
  await ws1.waitForFunction(() => document.body.classList.contains('vacc-focus-mode'));
  const expandedState = await ws1.evaluate(() => {
    const btn = document.getElementById('vacc-btnFocus');
    const hdr = document.querySelector('header.top');
    const titleRow = document.querySelector('.dashboard-title-row');
    const topbar = document.querySelector('.dashboard-workspace-topbar');
    const panel = document.getElementById('vaccination-panel');
    return {
      pressed: btn?.getAttribute('aria-pressed'),
      text: btn?.textContent?.trim(),
      hdrDisplay: hdr ? getComputedStyle(hdr).display : '',
      titleDisplay: titleRow ? getComputedStyle(titleRow).display : '',
      topbarDisplay: topbar ? getComputedStyle(topbar).display : '',
      panelTop: panel ? panel.getBoundingClientRect().top : 999,
    };
  });
  assert.equal(expandedState.pressed, 'true');
  assert.equal(expandedState.text, 'Réduire');
  assert.equal(expandedState.hdrDisplay, 'none');
  assert.equal(expandedState.titleDisplay, 'none');
  assert.equal(expandedState.topbarDisplay, 'none');
  assert.ok(expandedState.panelTop <= 35, `expanded vaccination panel should reach near top of viewport (got ${expandedState.panelTop}px)`);

  await ws1.locator('#vacc-btnFocus').click();
  await ws1.waitForFunction(() => !document.body.classList.contains('vacc-focus-mode'));
  const minimizedState = await ws1.evaluate(() => {
    const btn = document.getElementById('vacc-btnFocus');
    const hdr = document.querySelector('header.top');
    const titleRow = document.querySelector('.dashboard-title-row');
    const topbar = document.querySelector('.dashboard-workspace-topbar');
    return {
      pressed: btn?.getAttribute('aria-pressed'),
      text: btn?.textContent?.trim(),
      hdrDisplay: hdr ? getComputedStyle(hdr).display : '',
      titleDisplay: titleRow ? getComputedStyle(titleRow).display : '',
      topbarDisplay: topbar ? getComputedStyle(topbar).display : '',
    };
  });
  assert.equal(minimizedState.pressed, 'false');
  assert.equal(minimizedState.text, 'Agrandir');
  assert.notEqual(minimizedState.hdrDisplay, 'none');
  assert.notEqual(minimizedState.titleDisplay, 'none');
  assert.notEqual(minimizedState.topbarDisplay, 'none');

  await ws2.locator('button[data-panel="vaccination"]').click();
  await ws2.locator('#vaccination-panel').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.querySelector('#vacc-syncStatus')?.classList.contains('online'));
  await ws2.locator('#vacc-scheduleDate').fill('2026-12-22');
  await ws2.locator('#vacc-scheduleDate').dispatchEvent('change');
  await ws2.waitForFunction(() => /Fictive Réclamacie/.test(document.getElementById('vacc-schedule')?.textContent ?? ''));

  // 11. DS9208 USB barcode-wedge recovery for Quebec fr-CA mangled URLs (`https:ÉÉ...Éremise/q=PSQ1:...`).
  const mangleFrCa = (url) => url.replace('://', ':ÉÉ').replace('/remise#', 'Éremise/');
  await ws1.locator('button[data-panel="cases"]').click();
  await ws1.locator('#cases-claim-open').click();
  await ws1.locator('#claim-dialog[open]').waitFor();
  await ws1.locator('#claim-ref').fill(mangleFrCa(decodedUrl3));
  await ws1.locator('#claim-ref').press('Enter');
  assert.ok((await ws1.locator('#claim-ref').inputValue()).startsWith('PSQ1:'), 'Enter normalizes fr-CA mangled QR into PSQ1:');
  await ws1.locator('#claim-pin-field').waitFor({ state: 'visible' });
  assert.equal(await ws1.evaluate(() => document.activeElement?.id), 'claim-pin');
  await ws1.locator('#claim-pin').fill(pinCode3);
  await ws1.locator('#claim-pin').press('Enter');
  await ws1.locator('#claim-dialog[open]').waitFor({ state: 'detached' });
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => /Luc Troisieme/.test(document.getElementById('case-answers')?.innerText ?? ''));

  // Global USB barcode-wedge capture on /tableau while #claim-dialog is closed and no input is focused.
  await ws1.evaluate(() => document.activeElement?.blur?.());
  await ws1.keyboard.type(mangleFrCa(decodedUrl4), { delay: 0 });
  await ws1.keyboard.press('Enter');
  await ws1.locator('#claim-dialog[open]').waitFor();
  assert.ok((await ws1.locator('#claim-ref').inputValue()).startsWith('PSQ1:'), 'Global wedge opens claim modal with extracted PSQ1:');
  await ws1.locator('#claim-pin-field').waitFor({ state: 'visible' });
  assert.equal(await ws1.evaluate(() => document.activeElement?.id), 'claim-pin');
  await ws1.locator('#claim-pin').fill(pinCode4);
  await ws1.locator('#claim-pin').press('Enter');
  await ws1.locator('#claim-dialog[open]').waitFor({ state: 'detached' });
  await ws1.waitForFunction(() => /Anne Quatrieme/.test(document.getElementById('case-answers')?.innerText ?? ''));

  // 12. Option A: Opt-in zero-knowledge remote access enrollment, 2FA off-site /connexion login,
  //     bidirectional sync, remote idle auto-lock default, session revocation & disable.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-storage-section').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#vault-idle-timeout').inputValue(), '0', 'local idle lock defaults to 0 (disabled)');
  await ws1.locator('#vault-privacy-telemetry-details > summary').click();
  assert.equal(await ws1.locator('#vault-usage-telemetry-opt-in').isChecked(), true);
  await ws1.locator('#vault-usage-telemetry-opt-in').uncheck();
  assert.equal(await ws1.locator('#vault-usage-telemetry-opt-in').isChecked(), false);
  await ws1.locator('#vault-usage-telemetry-opt-in').check();
  assert.equal(await ws1.locator('#vault-usage-telemetry-opt-in').isChecked(), true);

  await ws1.locator('#vault-remote-jump-btn').click();
  await ws1.locator('#vault-remote-enroll-panel').waitFor({ state: 'visible' });
  await ws1.locator('#vault-remote-email').fill('remote@pharmacie-test.ca');
  await ws1.locator('#vault-remote-password').fill(PASS);
  await ws1.locator('#vault-remote-start').click();
  await ws1.locator('#vault-remote-verify-box').waitFor({ state: 'visible' });
  await ws1.locator('#vault-remote-dev-code').waitFor({ state: 'visible' });
  const devCodeText = await ws1.locator('#vault-remote-dev-code').innerText();
  const codeMatch = /(\d{6})/.exec(devCodeText);
  assert.ok(codeMatch, `expected 6-digit dev code, got: ${devCodeText}`);
  await ws1.locator('#vault-remote-code').fill(codeMatch[1]);
  await ws1.locator('#vault-remote-confirm').click();
  await ws1.locator('#vault-remote-active-panel').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#vault-remote-linked-email').innerText(), /remote@pharmacie-test\.ca/);
  await ws1.locator('#vault-remote-qr-host svg').waitFor({ state: 'visible' });
  await ws1.locator('#vault-remote-copy-link').waitFor({ state: 'visible' });

  // Off-site browser context with no LAN vault and no shared folder handle logs in on /connexion with 2FA.
  const remoteCtx = await openContext({ width: 1280, height: 860 });
  const remotePage = await remoteCtx.newPage();
  await remotePage.route('**/api/vault/health', (route) => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ ok: false }),
  }));
  await remotePage.goto(`${srv.origin}/connexion`);
  await remotePage.locator('#connexion-form').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('label[for="login-phone"]').innerText(), 'Courriel de connexion à distance');
  await remotePage.locator('#connexion-remote-setup-guide').waitFor({ state: 'visible' });
  await remotePage.locator('#login-phone').fill('remote@pharmacie-test.ca');
  await remotePage.locator('#login-password').fill(PASS);
  await remotePage.locator('#login-submit').click();

  await remotePage.locator('#remote-mfa-form').waitFor({ state: 'visible' });
  await remotePage.locator('#remote-mfa-dev-code').waitFor({ state: 'visible' });
  const mfaCodeMatch = /(\d{6})/.exec(await remotePage.locator('#remote-mfa-dev-code').innerText());
  assert.ok(mfaCodeMatch, 'expected 6-digit login dev code');
  await remotePage.locator('#remote-mfa-trust-device').check();
  await remotePage.locator('#remote-mfa-code').fill(mfaCodeMatch[1]);
  await remotePage.locator('#remote-mfa-submit').click();
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('#vault-gate').isVisible(), false, 'remote MFA login skips #vault-gate straight into #dashboard');

  // Reload keeps remote session open straight into #dashboard without #vault-gate.
  await remotePage.reload({ waitUntil: 'domcontentloaded' });
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('#vault-gate').isVisible(), false, 'remote reload skips #vault-gate straight into #dashboard');

  // /professionnel.html adapts copy and click action when remotely signed in (FR + EN).
  await remotePage.goto(`${srv.origin}/professionnel.html`);
  await remotePage.waitForFunction(() => document.getElementById('open-workspace-link')?.textContent?.trim() === 'Ouvrir ma pharmacie');
  assert.equal(await remotePage.locator('#pro-remote-signin-link').isVisible(), false, 'remote sign-in button hidden when already signed in remotely');
  await remotePage.locator('#site-lang-toggle').click();
  await remotePage.waitForFunction(() => document.getElementById('open-workspace-link')?.textContent?.trim() === 'Open my pharmacy');
  await remotePage.locator('#site-lang-toggle').click();
  await remotePage.waitForFunction(() => document.getElementById('open-workspace-link')?.textContent?.trim() === 'Ouvrir ma pharmacie');
  await remotePage.locator('#open-workspace-link').click();
  await remotePage.waitForURL((url) => url.pathname === '/tableau');
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('#vault-gate').isVisible(), false, 'clicking Ouvrir ma pharmacie enters #dashboard directly');

  // Clearing sessionStorage while keeping the HttpOnly remote cookie shows the clean remote-only unlock gate (never folder cards/buttons).
  await remotePage.evaluate(() => sessionStorage.clear());
  await remotePage.goto(`${srv.origin}/tableau`, { waitUntil: 'domcontentloaded' });
  await remotePage.locator('#vault-gate').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('#vault-gate').getAttribute('data-gate-mode'), 'remote');
  const remoteGateTitleFr = (await remotePage.locator('#vault-gate-title').innerText()).trim();
  assert.match(remoteGateTitleFr, /Ouvrir votre pharmacie/);
  assert.doesNotMatch(remoteGateTitleFr, /dossier/i);
  assert.equal(await remotePage.locator('#vault-mode-grid').isVisible(), false, 'local folder mode grid must stay hidden on remote unlock gate');
  assert.equal(await remotePage.locator('#vault-pick-dir').isVisible(), false, 'local folder picker must stay hidden on remote unlock gate');
  assert.equal(await remotePage.locator('#vault-test-mode-details').isVisible(), false, 'test mode disclosure must stay hidden on remote unlock gate');
  assert.equal((await remotePage.locator('#vault-unlock-submit').innerText()).trim(), 'Ouvrir la pharmacie');
  assert.equal(await remotePage.locator('#vault-remote-gate-signout').isVisible(), true);
  await remotePage.locator('#site-lang-toggle').click();
  await remotePage.waitForFunction(() => document.getElementById('vault-gate-title')?.textContent?.trim() === 'Open your pharmacy');
  assert.equal((await remotePage.locator('#vault-unlock-submit').innerText()).trim(), 'Open pharmacy');
  assert.equal(await remotePage.locator('#vault-pick-dir').isVisible(), false);
  await remotePage.locator('#site-lang-toggle').click();
  await remotePage.waitForFunction(() => document.getElementById('vault-gate-title')?.textContent?.trim() === 'Ouvrir votre pharmacie');
  await remotePage.locator('#vault-unlock-secret').fill(PASS);
  await remotePage.locator('#vault-unlock-submit').click();
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });

  // Visiting /connexion while already remotely authenticated redirects straight to /tableau.
  await remotePage.goto(`${srv.origin}/connexion`, { waitUntil: 'domcontentloaded' });
  await remotePage.waitForURL((url) => url.pathname === '/tableau');
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });

  // Remote browser enforces 15-minute idle lock default (never 0) and sees live session counter.
  await remotePage.locator('button[data-panel="settings"]').click();
  await remotePage.locator('button[data-settings-tab="storage"]').click();
  await remotePage.locator('#vault-storage-section').waitFor({ state: 'visible' });
  assert.equal(await remotePage.locator('#vault-idle-timeout').inputValue(), '900000', 'remote idle lock defaults to 15 min');

  await remotePage.locator('button[data-panel="cases"]').click();
  await remotePage.waitForFunction(() => /Camille Synchronisée/.test(document.getElementById('case-list')?.innerText ?? ''));

  // Create a consultation remotely and confirm the lab workstation receives it via HybridMirrorAdapter.
  await remotePage.locator('button[data-panel="schedule"]').click();
  await remotePage.locator('#assisted-open').click();
  await remotePage.locator('#assisted-dialog[open]').waitFor();
  await remotePage.locator('#assisted-no-ramq').check();
  await remotePage.locator('#assisted-first-name').fill('Rémi');
  await remotePage.locator('#assisted-last-name').fill('Distant');
  await remotePage.locator('#assisted-phone').fill('5145550188');
  await remotePage.locator('#assisted-sex').selectOption('male');
  await remotePage.locator('#assisted-dob').fill('1988-09-10');
  await remotePage.locator('#assisted-reason').fill('Renouvellement distant');
  await remotePage.locator('#assisted-consent').check();
  await remotePage.locator('#assisted-submit').click();
  await remotePage.locator('#case-detail').waitFor({ state: 'visible' });

  await ws1.locator('#vault-remote-sync-now').click();
  await ws1.waitForFunction(() => /Synchronisation distante terminée\./.test(document.getElementById('vault-settings-message')?.innerText ?? ''));
  await ws1.waitForFunction(() => /Sessions distantes actives : [12]/.test(document.getElementById('vault-remote-sessions-status')?.innerText ?? ''));

  // Revoking remote sessions from the lab invalidates trusted devices & forces a fresh 2FA challenge on next login.
  allowExpected401 = true;
  try {
    await ws1.locator('#vault-remote-revoke-sessions').click();
    await ws1.waitForFunction(() => /Sessions distantes actives : 0 · Navigateurs approuvés : 0/.test(document.getElementById('vault-remote-sessions-status')?.innerText ?? ''));
    await remotePage.locator('#vault-active-staff-btn').click();
    await remotePage.locator('#staff-account-menu').waitFor({ state: 'visible' });
    await remotePage.locator('#signout').click();
    await remotePage.locator('#connexion-form').waitFor({ state: 'visible' });
  } finally {
    allowExpected401 = false;
  }

  await remotePage.locator('#login-phone').fill('remote@pharmacie-test.ca');
  await remotePage.locator('#login-password').fill(PASS);
  await remotePage.locator('#login-submit').click();
  await remotePage.locator('#remote-mfa-form').waitFor({ state: 'visible' });
  const mfaCode2 = /(\d{6})/.exec(await remotePage.locator('#remote-mfa-dev-code').innerText());
  assert.ok(mfaCode2, 'revoked device requires 2FA again');
  await remotePage.locator('#remote-mfa-code').fill(mfaCode2[1]);
  await remotePage.locator('#remote-mfa-submit').click();
  await remotePage.locator('#dashboard').waitFor({ state: 'visible' });
  // Sign out directly from the remote unlock gate after clearing sessionStorage.
  await remotePage.evaluate(() => sessionStorage.clear());
  await remotePage.goto(`${srv.origin}/tableau`, { waitUntil: 'domcontentloaded' });
  await remotePage.locator('#vault-remote-gate-signout').waitFor({ state: 'visible' });
  await remotePage.locator('#vault-remote-gate-signout').click();
  await remotePage.locator('#connexion-form').waitFor({ state: 'visible' });

  await ws1.locator('button[data-panel="cases"]').click();
  await ws1.waitForFunction(() => /Rémi Distant/.test(document.getElementById('case-list')?.innerText ?? ''));

  // Disabling remote access revokes login.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-remote-disable').click();
  await ws1.locator('#vault-remote-enroll-panel').waitFor({ state: 'visible' });
  await remotePage.locator('#login-phone').fill('remote@pharmacie-test.ca');
  await remotePage.locator('#login-password').fill(PASS);
  allowExpected401 = true;
  try {
    await remotePage.locator('#login-submit').click();
    await remotePage.locator('#login-error').waitFor({ state: 'visible' });
  } finally {
    allowExpected401 = false;
  }

  // 13. Autres outils suite (transfer form persisted in local vault across browser storage wipes,
  //     calculators, dispill, single-copy schedule) + editable QR poster pharmacy header.
  await ws1.locator('button[data-panel="tools"]').click();
  await ws1.locator('#tools-panel').waitFor({ state: 'visible' });
  await ws1.locator('#tools-transfer-pharm-name').fill('Pharmacie Transfert Local');
  await ws1.locator('#tools-transfer-pharmacist').fill('Dre Sophie Gagnon');
  await ws1.locator('#tools-transfer-license').fill('99887');
  await ws1.locator('#tools-transfer-pharmacist-save').click();
  await ws1.waitForFunction(() => /Dre Sophie Gagnon/.test(document.getElementById('tools-transfer-pharmacist-select')?.selectedOptions?.[0]?.textContent ?? ''));
  await ws1.locator('#tools-transfer-pharmacist-remove').waitFor({ state: 'visible' });

  await ws1.locator('#tools-transfer-pharmacist').fill('Dr Marc Lavoie');
  await ws1.locator('#tools-transfer-license').fill('209999');
  await ws1.locator('#tools-transfer-pharmacist-save').click();
  await ws1.waitForFunction(() => /Dr Marc Lavoie/.test(document.getElementById('tools-transfer-pharmacist-select')?.selectedOptions?.[0]?.textContent ?? ''));

  await ws1.locator('#tools-transfer-pharmacist').fill('Pharmacien Temporaire');
  await ws1.locator('#tools-transfer-license').fill('111111');
  await ws1.locator('#tools-transfer-pharmacist-save').click();
  await ws1.waitForFunction(() => /Pharmacien Temporaire/.test(document.getElementById('tools-transfer-pharmacist-select')?.selectedOptions?.[0]?.textContent ?? ''));
  await ws1.locator('#tools-transfer-pharmacist-remove').click();
  await ws1.waitForFunction(() => !/Pharmacien Temporaire/.test(document.getElementById('tools-transfer-pharmacist-select')?.textContent ?? ''));

  // Select Dre Sophie Gagnon quickly from the saved dropdown and verify inputs + persistence.
  const sophieVal = await ws1.evaluate(() => {
    const sel = document.getElementById('tools-transfer-pharmacist-select');
    const opt = [...(sel?.options ?? [])].find((o) => /Dre Sophie Gagnon/.test(o.textContent ?? ''));
    return opt?.value ?? '';
  });
  assert.ok(sophieVal, 'Dre Sophie Gagnon must exist in saved pharmacist select');
  await ws1.locator('#tools-transfer-pharmacist-select').selectOption(sophieVal);
  assert.equal(await ws1.locator('#tools-transfer-pharmacist').inputValue(), 'Dre Sophie Gagnon');
  assert.equal(await ws1.locator('#tools-transfer-license').inputValue(), '99887');
  await ws1.locator('#tools-transfer-save-requester').click();
  await ws1.waitForFunction(() => /enregistr/i.test(document.getElementById('tools-transfer-status')?.textContent ?? ''));

  const parsePdfMetrics = (buf) => {
    const raw = Buffer.from(buf).toString('latin1');
    const pages = (raw.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
    const boxMatch = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(raw);
    const widthPt = boxMatch ? Number(boxMatch[3]) - Number(boxMatch[1]) : 0;
    const heightPt = boxMatch ? Number(boxMatch[4]) - Number(boxMatch[2]) : 0;
    return { pages, widthPt, heightPt };
  };

  assert.equal(await ws1.locator('#tools-tab-calculator').count(), 0);
  assert.equal(await ws1.locator('#tools-pane-calculator').count(), 0);

  await ws1.locator('#tools-tab-dispill').click();
  await ws1.locator('#tools-dispill-generate').click();
  assert.equal(await ws1.locator('#tools-dispill-output tbody tr').count(), 35);

  await ws1.locator('#tools-tab-timesheet').click();
  if (await ws1.locator('#tools-timesheet-config').isHidden()) {
    await ws1.locator('#tools-timesheet-edit-config').click();
  }
  await ws1.locator('#tools-timesheet-pharmacy').fill('Pharmacie Horaire Test');
  await ws1.locator('#tools-timesheet-employees').fill('Alice\nBob');
  await ws1.locator('#tools-timesheet-save').click();
  await ws1.locator('#tools-timesheet-start').fill('2026-12-07');
  await ws1.locator('#tools-timesheet-generate').click();
  assert.equal(await ws1.locator('#tools-timesheet-weeks table').count(), 2);

  // Real Chromium print + PDF layout parity verification (transfer, dispill empty & dated, 2-week landscape horaire).
  await ws1.evaluate(() => {
    window.__origToolsPrint = window.print;
    window.print = () => {};
  });
  const finishPrintCapture = async () => {
    await ws1.emulateMedia({ media: 'screen' });
    await ws1.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  };
  try {
    if (await ws1.locator('#incoming-toast').isVisible()) {
      await ws1.locator('#incoming-toast-dismiss').click();
    }
    // Transfer form print (1 page Portrait)
    await ws1.locator('#tools-tab-transfer').click();
    await ws1.locator('#tools-transfer-patient').fill('Patient Transfert Fictif');
    await ws1.locator('#tools-transfer-ddn').fill('1985-05-05');
    await ws1.locator('#tools-transfer-contact-phone').fill('514-555-0199');
    await ws1.locator('#tools-transfer-consent').check();
    await ws1.locator('#tools-transfer-urgency-hour').check();
    await ws1.locator('#tools-transfer-type-definitif').check();
    const transferCardHeight = await ws1.evaluate(() => document.querySelector('#tools-pane-transfer .tools-transfer-compact').getBoundingClientRect().height);
    assert.ok(transferCardHeight <= 760, `compact transfer form too tall: ${transferCardHeight}px`);
    await ws1.locator('#tools-transfer-print').click();
    await ws1.emulateMedia({ media: 'print' });
    const trMetrics = await ws1.evaluate(() => {
      const box = document.querySelector('#tools-print-sheet .tools-print-box').getBoundingClientRect();
      const tall = document.querySelector('#tools-print-sheet .tools-print-note.is-large').getBoundingClientRect();
      const s8 = document.querySelector('#tools-print-sheet .tools-print-grid .span-8').getBoundingClientRect();
      const s4 = document.querySelector('#tools-print-sheet .tools-print-grid .span-4').getBoundingClientRect();
      return {
        boxVisible: box.height >= 20,
        tallHeight: tall.height,
        sameRowDiff: Math.abs(s8.top - s4.top),
      };
    });
    assert.equal(trMetrics.boxVisible, true);
    assert.ok(trMetrics.tallHeight >= 60, `transfer large note box height ${trMetrics.tallHeight}`);
    assert.ok(trMetrics.sameRowDiff <= 2, `transfer patient/DDN same row diff ${trMetrics.sameRowDiff}`);
    const trPdf = parsePdfMetrics(await ws1.pdf({ preferCSSPageSize: true, printBackground: true }));
    assert.equal(trPdf.pages, 1, `transfer PDF expected 1 page, got ${JSON.stringify(trPdf)}`);
    assert.ok(trPdf.widthPt < trPdf.heightPt, `transfer PDF expected Portrait: ${JSON.stringify(trPdf)}`);
    await finishPrintCapture();

    // Compact transfer conditional panels, duration/note quick chips, and collapsible requester fields
    assert.equal(await ws1.locator('#tools-transfer-partial-panel').isVisible(), false);
    assert.equal(await ws1.locator('#tools-transfer-complete-panel').isVisible(), false);
    await ws1.locator('#tools-transfer-type-partiel').check();
    assert.equal(await ws1.locator('#tools-transfer-partial-panel').isVisible(), true);
    assert.equal(await ws1.locator('#tools-transfer-complete-panel').isVisible(), false);
    await ws1.locator('#tools-transfer-duration-chips button', { hasText: '14 j' }).click();
    assert.equal(await ws1.locator('#tools-transfer-partial-duration').inputValue(), '14');
    assert.equal(await ws1.locator('#tools-transfer-partial-unit').inputValue(), 'jours');
    await ws1.locator('#tools-transfer-type-complet').check();
    assert.equal(await ws1.locator('#tools-transfer-partial-panel').isVisible(), false);
    assert.equal(await ws1.locator('#tools-transfer-complete-panel').isVisible(), true);
    await ws1.locator('#tools-transfer-note-chips button', { hasText: '+ Profil & allergies' }).click();
    await ws1.locator('#tools-transfer-note-chips button', { hasText: '+ Profil & allergies' }).click();
    assert.equal(await ws1.locator('#tools-transfer-notes').inputValue(), 'Joindre profil pharmacologique et allergies.');
    await ws1.locator('#tools-transfer-requester-toggle').click();
    assert.equal(await ws1.locator('#tools-transfer-requester-fields').isVisible(), false);
    await ws1.locator('#tools-transfer-requester-toggle').click();
    assert.equal(await ws1.locator('#tools-transfer-requester-fields').isVisible(), true);

    // Dispill blank 35 rows + dated 36 rows print (1 page Portrait each, exact 70/70/150/150/150 widths)
    await ws1.locator('#tools-tab-dispill').click();
    await ws1.locator('#tools-dispill-patient').fill('');
    await ws1.locator('#tools-dispill-start').fill('');
    await ws1.locator('#tools-dispill-print').click();
    await ws1.emulateMedia({ media: 'print' });
    const dpBlankMetrics = await ws1.evaluate(() => {
      const cells = [...document.querySelectorAll('#tools-print-sheet .tools-dispill-table thead tr:first-child th')];
      const firstRow = document.querySelector('#tools-print-sheet .tools-dispill-table tbody tr:first-child');
      return {
        rows: document.querySelectorAll('#tools-print-sheet .tools-dispill-table tbody tr').length,
        widths: cells.map((c) => Math.round(c.getBoundingClientRect().width)),
        firstRowHeight: firstRow ? firstRow.getBoundingClientRect().height : 0,
      };
    });
    assert.equal(dpBlankMetrics.rows, 35);
    assert.ok(dpBlankMetrics.firstRowHeight >= 18, `blank Dispill rows must not collapse (${dpBlankMetrics.firstRowHeight}px)`);
    const expectedDpWidths = [70, 70, 150, 150, 150];
    dpBlankMetrics.widths.forEach((w, idx) => {
      assert.ok(Math.abs(w - expectedDpWidths[idx]) <= 6, `Dispill blank col ${idx} width=${w} expected ~${expectedDpWidths[idx]}`);
    });
    const dpBlankPdf = parsePdfMetrics(await ws1.pdf({ preferCSSPageSize: true, printBackground: true }));
    assert.equal(dpBlankPdf.pages, 1, `Dispill blank PDF expected 1 page, got ${JSON.stringify(dpBlankPdf)}`);
    assert.ok(dpBlankPdf.widthPt < dpBlankPdf.heightPt, `Dispill blank PDF expected Portrait: ${JSON.stringify(dpBlankPdf)}`);
    await finishPrintCapture();

    await ws1.locator('#tools-dispill-patient').fill('Patient Dispill Fictif');
    await ws1.locator('#tools-dispill-start').fill('2026-12-07');
    await ws1.locator('#tools-dispill-q7').check();
    await ws1.locator('#tools-dispill-print').click();
    await ws1.emulateMedia({ media: 'print' });
    const dpDatedMetrics = await ws1.evaluate(() => {
      const cells = [...document.querySelectorAll('#tools-print-sheet .tools-dispill-table thead tr:first-child th')];
      return {
        rows: document.querySelectorAll('#tools-print-sheet .tools-dispill-table tbody tr').length,
        widths: cells.map((c) => Math.round(c.getBoundingClientRect().width)),
      };
    });
    assert.equal(dpDatedMetrics.rows, 36);
    dpDatedMetrics.widths.forEach((w, idx) => {
      assert.ok(Math.abs(w - expectedDpWidths[idx]) <= 6, `Dispill dated col ${idx} width=${w} expected ~${expectedDpWidths[idx]}`);
    });
    const dpDatedPdf = parsePdfMetrics(await ws1.pdf({ preferCSSPageSize: true, printBackground: true }));
    assert.equal(dpDatedPdf.pages, 1, `Dispill dated PDF expected 1 page, got ${JSON.stringify(dpDatedPdf)}`);
    assert.ok(dpDatedPdf.widthPt < dpDatedPdf.heightPt, `Dispill dated PDF expected Portrait: ${JSON.stringify(dpDatedPdf)}`);
    await finishPrintCapture();

    // Horaire 2-week Landscape A4 print (7 synthetic employees, aligned Week 1 & Week 2 columns)
    await ws1.locator('#tools-tab-timesheet').click();
    await ws1.locator('#tools-timesheet-edit-config').click();
    await ws1.locator('#tools-timesheet-employees').fill('Employe 1\nEmploye 2\nEmploye 3\nEmploye 4\nEmploye 5\nEmploye 6\nEmploye 7');
    await ws1.locator('#tools-timesheet-save').click();
    await ws1.locator('#tools-timesheet-start').fill('2026-12-07');
    await ws1.locator('#tools-timesheet-generate').click();
    await ws1.locator('#tools-timesheet-print').click();
    await ws1.emulateMedia({ media: 'print' });
    const tsMetrics = await ws1.evaluate(() => {
      const tables = [...document.querySelectorAll('#tools-print-sheet .tools-print-ts-table')];
      if (tables.length !== 2) return { count: tables.length };
      const getCols = (t) => [...t.querySelectorAll('thead tr:first-child th')].map((th) => {
        const r = th.getBoundingClientRect();
        return { left: r.left, width: r.width };
      });
      const t1Rect = tables[0].getBoundingClientRect();
      const c1 = getCols(tables[0]);
      const c2 = getCols(tables[1]);
      return {
        count: tables.length,
        layout1: getComputedStyle(tables[0]).tableLayout,
        layout2: getComputedStyle(tables[1]).tableLayout,
        empPct: (c1[0].width / t1Rect.width) * 100,
        maxLeftDiff: Math.max(...c1.map((x, i) => Math.abs(x.left - c2[i].left))),
        maxWidthDiff: Math.max(...c1.map((x, i) => Math.abs(x.width - c2[i].width))),
      };
    });
    assert.equal(tsMetrics.count, 2);
    assert.equal(tsMetrics.layout1, 'fixed');
    assert.equal(tsMetrics.layout2, 'fixed');
    assert.ok(tsMetrics.empPct >= 17 && tsMetrics.empPct <= 19, `timesheet col 1 expected ~18%, got ${tsMetrics.empPct}%`);
    assert.ok(tsMetrics.maxLeftDiff <= 1.5 && tsMetrics.maxWidthDiff <= 1.5, `timesheet week alignment drift: ${JSON.stringify(tsMetrics)}`);
    const tsPdf = parsePdfMetrics(await ws1.pdf({ preferCSSPageSize: true, printBackground: true }));
    assert.equal(tsPdf.pages, 1, `timesheet PDF expected 1 page, got ${JSON.stringify(tsPdf)}`);
    assert.ok(tsPdf.widthPt > tsPdf.heightPt && tsPdf.widthPt > 800, `timesheet PDF expected A4 landscape: ${JSON.stringify(tsPdf)}`);
    await finishPrintCapture();

    // Named Horaire presets: create 2nd preset with custom printed title, save default shifts, switch, duplicate, delete, and print
    await ws1.locator('#tools-timesheet-preset-new').click();
    await ws1.locator('#tools-timesheet-config').waitFor({ state: 'visible' });
    await ws1.locator('#tools-timesheet-preset-name').fill('Pharmaciens');
    await ws1.locator('#tools-timesheet-pharmacy').fill('Pharmacie Horaire Test');
    await ws1.locator('#tools-timesheet-sheet-title').fill('Pharmacie Horaire Test – Équipe Pharmaciens');
    await ws1.locator('#tools-timesheet-employees').fill('Dr. Marc\nDr. Sophie');
    await ws1.locator('#tools-timesheet-save').click();
    assert.equal(await ws1.locator('#tools-timesheet-preset-chips button').count(), 2);
    assert.equal((await ws1.locator('#tools-timesheet-title').textContent()).trim(), 'Pharmacie Horaire Test – Équipe Pharmaciens');

    await ws1.locator('#tools-timesheet-weeks table').first().locator('tbody tr').first().locator('.ts-shift-input').first().fill('9h-17h');
    await ws1.locator('#tools-timesheet-copy-w1').click();
    assert.equal(
      await ws1.locator('#tools-timesheet-weeks table').nth(1).locator('tbody tr').first().locator('.ts-shift-input').first().inputValue(),
      '9h-17h',
    );
    await ws1.locator('#tools-timesheet-save-shifts').click();
    await ws1.waitForFunction(() => /enregistr/i.test(document.getElementById('tools-timesheet-status')?.textContent ?? ''));

    await ws1.locator('#tools-timesheet-preset-chips button').first().click();
    assert.equal(await ws1.locator('#tools-timesheet-weeks table').first().locator('tbody tr').count(), 7);
    await ws1.locator('#tools-timesheet-preset-chips button', { hasText: 'Pharmaciens' }).click();
    assert.equal((await ws1.locator('#tools-timesheet-title').textContent()).trim(), 'Pharmacie Horaire Test – Équipe Pharmaciens');
    assert.equal(
      await ws1.locator('#tools-timesheet-weeks table').first().locator('tbody tr').first().locator('.ts-shift-input').first().inputValue(),
      '9h-17h',
    );

    await ws1.locator('#tools-timesheet-preset-duplicate').click();
    await ws1.locator('#tools-timesheet-save').click();
    assert.equal(await ws1.locator('#tools-timesheet-preset-chips button').count(), 3);
    await ws1.locator('#tools-timesheet-preset-delete').click();
    await ws1.locator('#tools-timesheet-preset-delete').click();
    assert.equal(await ws1.locator('#tools-timesheet-preset-chips button').count(), 2);

    await ws1.locator('#tools-timesheet-preset-chips button', { hasText: 'Pharmaciens' }).click();
    await ws1.locator('#tools-timesheet-print').click();
    await ws1.emulateMedia({ media: 'print' });
    const customTitlePrinted = await ws1.evaluate(() => document.querySelector('#tools-print-sheet .tools-print-ts-title')?.textContent?.trim() ?? '');
    assert.equal(customTitlePrinted, 'Pharmacie Horaire Test – Équipe Pharmaciens');
    const tsPresetPdf = parsePdfMetrics(await ws1.pdf({ preferCSSPageSize: true, printBackground: true }));
    assert.equal(tsPresetPdf.pages, 1, `timesheet preset PDF expected 1 page, got ${JSON.stringify(tsPresetPdf)}`);
    assert.ok(tsPresetPdf.widthPt > tsPresetPdf.heightPt && tsPresetPdf.widthPt > 800, `timesheet preset PDF expected A4 landscape: ${JSON.stringify(tsPresetPdf)}`);
  } finally {
    await finishPrintCapture();
    await ws1.evaluate(() => {
      if (window.__origToolsPrint) {
        window.print = window.__origToolsPrint;
        delete window.__origToolsPrint;
      }
    });
  }

  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#qr-print-open').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor();
  await ws1.locator('#patient-qr-custom-name').fill('Clinique Pharmacie Éditée');
  await ws1.locator('#patient-qr-custom-name').blur();
  assert.equal((await ws1.locator('#patient-qr-pharmacy-name').textContent()).trim(), 'Clinique Pharmacie Éditée');
  assert.match(await ws1.locator('#patient-qr-url-caption').textContent(), /pharmasoins\.ca/);
  assert.equal(await ws1.locator('#patient-qr-dialog .qr-sheet-brand').count(), 0);
  await ws1.locator('#patient-qr-close').click();
  await ws1.locator('#patient-qr-dialog[open]').waitFor({ state: 'detached' });

  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="accueil"]').click();
  await ws1.locator('#settings-qr-open').click();
  await ws1.locator('#settings-qr-dialog[open]').waitFor();
  assert.equal((await ws1.locator('#settings-qr-pharmacy').textContent()).trim(), 'Clinique Pharmacie Éditée');
  assert.match(await ws1.locator('#settings-qr-url').textContent(), /pharmasoins\.ca/);
  await ws1.locator('#settings-qr-close').click();
  await ws1.locator('#settings-qr-dialog[open]').waitFor({ state: 'detached' });

  // Simulate wiping browser storage on Workstation 2: requester credentials still reload from the vault.
  await ws2.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await ws2.goto(`${srv.origin}/tableau`, { waitUntil: 'domcontentloaded' });
  await ws2.locator('#vault-unlock-secret').fill(PASS);
  await ws2.locator('#vault-unlock-submit').click();
  await ws2.locator('#dashboard').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');
  await ws2.locator('button[data-panel="tools"]').click();
  await ws2.locator('#tools-panel').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.getElementById('tools-transfer-pharm-name')?.value === 'Pharmacie Transfert Local');
  assert.equal(await ws2.locator('#tools-transfer-license').inputValue(), '99887');
  assert.equal(await ws2.locator('#tools-transfer-pharmacist').inputValue(), 'Dre Sophie Gagnon');
  const ws2SavedOptions = await ws2.locator('#tools-transfer-pharmacist-select').innerText();
  assert.match(ws2SavedOptions, /Dre Sophie Gagnon \(99887\)/);
  assert.match(ws2SavedOptions, /Dr Marc Lavoie \(209999\)/);
  const toolsOverflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(toolsOverflow <= 0, `Autres outils overflows at 390px by ${toolsOverflow}px`);
  await ws2.locator('#tools-tab-timesheet').click();
  await ws2.waitForFunction(() => document.querySelectorAll('#tools-timesheet-preset-chips button').length >= 2);
  const tsOverflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(tsOverflow <= 0, `Horaire presets overflow at 390px by ${tsOverflow}px`);

  // 14. Compact scrollable Nouveau suivi, Vaccination-style Horaire splitter, Paramètres -> Importation tab,
  //     Rx-only & Full-name follow-up creation, legacy Reclamacie suivis import, filters, manual RAMQ edit & ws2 sync.
  await ws1.locator('button[data-panel="schedule"]').click();
  assert.equal(await ws1.locator('#schedule-import-suivis-btn').count(), 0, 'front page Nouveau suivi removes Import button');
  assert.equal(await ws1.locator('#open-slot-row').count(), 0, 'Horaire view omits Créneaux disponibles chips row');
  assert.equal(await ws1.locator('#quick-manual-details').count(), 0, 'Nouveau suivi omits Récurrence manuelle details');
  assert.equal(await ws1.locator('#quick-initials').count(), 0, 'Nouveau suivi omits Initiales');
  assert.doesNotMatch(await ws1.locator('#quick-panel').innerText(), /Indiquez au moins un numéro Rx #/);

  // Verify sticky viewport-bounded right sidebar + compact Nouveau suivi + #quick-ai-note fit + calendar resizer.
  const horaireSidebar = await ws1.evaluate(() => {
    const sidebar = document.querySelector('.dashboard-wrap .right-sidebar').getBoundingClientRect();
    const quick = document.querySelector('#quick-panel').getBoundingClientRect();
    const saveBtn = document.querySelector('#quick-save').getBoundingClientRect();
    const cal = document.querySelector('#month-calendar').getBoundingClientRect();
    const aiNote = document.querySelector('#quick-ai-note');
    const quickCs = getComputedStyle(document.querySelector('#quick-panel'));
    return {
      sidebarPos: getComputedStyle(document.querySelector('.dashboard-wrap .right-sidebar')).position,
      quickOverflowY: quickCs.overflowY,
      sidebarBottom: sidebar.bottom,
      quickHeight: quick.height,
      quickBottom: quick.bottom,
      saveBtnBottom: saveBtn.bottom,
      calHeight: cal.height,
      calBottom: cal.bottom,
      viewportH: window.innerHeight,
      aiNoteClientH: aiNote.clientHeight,
      aiNoteScrollH: aiNote.scrollHeight,
    };
  });
  assert.equal(horaireSidebar.sidebarPos, 'sticky');
  assert.equal(horaireSidebar.quickOverflowY, 'auto');
  assert.ok(horaireSidebar.calBottom <= horaireSidebar.sidebarBottom + 2,
    `calendar fits inside right-sidebar: ${JSON.stringify(horaireSidebar)}`);
  assert.ok(horaireSidebar.quickBottom - horaireSidebar.saveBtnBottom <= 40,
    `#quick-panel hugs #quick-save cleanly without excess bottom gap: ${JSON.stringify(horaireSidebar)}`);
  assert.ok(horaireSidebar.calBottom <= horaireSidebar.viewportH + 2,
    `month calendar fits above the fold at desktop viewport: ${JSON.stringify(horaireSidebar)}`);
  assert.ok(horaireSidebar.aiNoteClientH >= 50 && horaireSidebar.aiNoteScrollH <= horaireSidebar.aiNoteClientH + 2,
    `#quick-ai-note is tall enough without overflow: ${JSON.stringify(horaireSidebar)}`);

  const aiPlaceholder = await ws1.locator('#quick-ai-note').getAttribute('placeholder');
  await ws1.locator('#quick-ai-note').fill(aiPlaceholder ?? '');
  const aiFilled = await ws1.evaluate(() => {
    const el = document.querySelector('#quick-ai-note');
    return { clientHeight: el.clientHeight, scrollHeight: el.scrollHeight };
  });
  assert.ok(aiFilled.scrollHeight <= aiFilled.clientHeight + 2,
    `#quick-ai-note fits full 2-line placeholder example without scrollbar: ${JSON.stringify(aiFilled)}`);
  await ws1.locator('#quick-ai-note').fill('');

  await ws1.locator('#splitter').focus();
  await ws1.keyboard.press('ArrowUp');
  const afterSplitterUp = await ws1.evaluate(() => {
    const sidebar = document.querySelector('.dashboard-wrap .right-sidebar').getBoundingClientRect();
    const quick = document.querySelector('#quick-panel').getBoundingClientRect();
    const cal = document.querySelector('#month-calendar').getBoundingClientRect();
    return { quickHeight: quick.height, calHeight: cal.height, calBottom: cal.bottom, sidebarBottom: sidebar.bottom };
  });
  assert.ok(afterSplitterUp.calHeight > horaireSidebar.calHeight, 'ArrowUp grows month calendar cleanly');
  assert.ok(afterSplitterUp.quickHeight < horaireSidebar.quickHeight, 'ArrowUp shrinks quick panel smoothly');
  assert.ok(afterSplitterUp.calBottom <= afterSplitterUp.sidebarBottom + 2, 'month calendar stays within sidebar after resize');
  await ws1.keyboard.press('ArrowDown');
  const afterSplitterDown = await ws1.evaluate(() => ({
    quickHeight: document.querySelector('#quick-panel').getBoundingClientRect().height,
    calHeight: document.querySelector('#month-calendar').getBoundingClientRect().height,
  }));
  assert.ok(Math.abs(afterSplitterDown.quickHeight - horaireSidebar.quickHeight) <= 2,
    `ArrowDown restores #quick-panel natural height: ${JSON.stringify({ initial: horaireSidebar.quickHeight, after: afterSplitterDown.quickHeight })}`);
  assert.ok(Math.abs(afterSplitterDown.calHeight - horaireSidebar.calHeight) <= 2,
    `ArrowDown restores #month-calendar default height: ${JSON.stringify({ initial: horaireSidebar.calHeight, after: afterSplitterDown.calHeight })}`);

  await ws1.locator('#quick-ramq').fill('');
  await ws1.locator('#quick-rx').fill('RX-ONLY-901');
  await ws1.locator('#quick-save').click();
  await ws1.waitForFunction(() => /Suivi\(s\) planifié\(s\)\./.test(document.getElementById('quick-message')?.textContent ?? ''));
  await ws1.waitForFunction(() => /RX-ONLY-901/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  assert.match(await ws1.locator('#schedule-list li', { hasText: 'RX-ONLY-901' }).first().innerText(), /Sans RAMQ/);

  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="import"]').click();
  await ws1.locator('#vault-import-suivis-details[open]').waitFor({ state: 'visible' });

  const legacyPayloadJson = JSON.stringify([
    {
      id: 'e2e-v1-100',
      date: '2026-01-03',
      rxNumber: 'RX-LEG-100',
      rxRef: 'REF-100',
      acte: 'Anticoagulation',
      intervalDays: 7,
      plannedCount: 3,
      initials: 'JT',
      notes: 'Vérifier INR',
      followups: [
        { idx: 1, dueDate: '2026-01-05', done: true, doneAt: '2026-01-05' },
        { idx: 2, dueDate: '2026-01-10', done: false, doneAt: null },
        { idx: 3, dueDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10), done: false, doneAt: null },
      ],
    },
    {
      id: 'e2e-v2-200',
      date: '2026-12-09',
      rxNumber: 'RX-LEG-200',
      priority: '1',
      acte: 'Ajustement',
      intervalDays: 14,
      plannedCount: 1,
      notes: 'Dosage à ajuster',
      followups: [
        { idx: 1, dueDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10), done: false, doneAt: null },
      ],
    },
  ]);

  await ws1.locator('#suivis-import-file').setInputFiles({
    name: 'suivis-legacy-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(legacyPayloadJson, 'utf8'),
  });
  await ws1.locator('#suivis-import-preview').click();
  await ws1.locator('#suivis-import-confirm').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#suivis-import-summary').getAttribute('data-state'), 'ready');
  assert.match(await ws1.locator('#suivis-import-summary').innerText(), /4 suivi\(s\) à importer \(3 en attente, 1 complété\(s\)\)/);
  await ws1.locator('#suivis-import-confirm').click();
  await ws1.waitForFunction(() => /Import terminé/.test(document.getElementById('suivis-import-summary')?.textContent ?? ''));
  assert.equal(await ws1.locator('#suivis-import-summary').getAttribute('data-state'), 'ready');

  // Re-uploading the exact same export is idempotent.
  await ws1.locator('#suivis-import-file').setInputFiles({
    name: 'suivis-legacy-test.json',
    mimeType: 'application/json',
    buffer: Buffer.from(legacyPayloadJson, 'utf8'),
  });
  await ws1.locator('#suivis-import-preview').click();
  await ws1.waitForFunction(() => /Aucun nouveau suivi à importer/.test(document.getElementById('suivis-import-summary')?.textContent ?? ''));
  assert.equal(await ws1.locator('#suivis-import-confirm').isVisible(), false);

  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#day-summary [data-schedule-stat="overdue"]').waitFor({ state: 'visible' });
  await ws1.locator('#day-summary [data-schedule-stat="pending"]').click();
  assert.equal(await ws1.locator('#filter-status').inputValue(), 'pending');
  await ws1.locator('#day-summary [data-schedule-stat="pending"]').click();
  assert.equal(await ws1.locator('#filter-status').inputValue(), 'all');
  await ws1.locator('#day-summary [data-schedule-stat="completed"]').click();
  assert.equal(await ws1.locator('#filter-status').inputValue(), 'done');
  await ws1.locator('#day-summary [data-schedule-stat="completed"]').click();
  assert.equal(await ws1.locator('#filter-status').inputValue(), 'all');
  const overdueChipCount = await ws1.locator('#day-summary [data-schedule-stat="overdue"] .schedule-stat-count').innerText();
  assert.match(overdueChipCount.trim(), /^[1-9]\d*$/, 'overdue stat chip shows overdue count while on today view');
  await ws1.locator('#day-summary [data-schedule-stat="overdue"]').click();
  assert.equal(await ws1.locator('#filter-urgency').inputValue(), 'overdue');
  assert.equal(await ws1.locator('#day-summary [data-schedule-stat="overdue"]').getAttribute('aria-pressed'), 'true');
  await ws1.waitForFunction(() => /RX-LEG-100/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  assert.match(await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-100' }).first().innerText(), /En retard/);
  assert.match(await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-100' }).first().innerText(), /Sans RAMQ/);
  assert.equal(await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-200' }).count(), 0);
  await ws1.locator('#day-summary [data-schedule-stat="overdue"]').click();
  assert.equal(await ws1.locator('#filter-urgency').inputValue(), 'all');
  if (!(await ws1.locator('#filter-urgency').isVisible())) {
    await ws1.locator('#schedule-filters-toggle').click();
  }
  await ws1.locator('#filter-urgency').selectOption('overdue');
  assert.equal(await ws1.locator('#schedule-filters-badge').innerText(), '1');

  await ws1.locator('#filter-urgency').selectOption('missing-ramq');
  await ws1.waitForFunction(() => /RX-ONLY-901/.test(document.getElementById('schedule-list')?.textContent ?? '')
    && /RX-LEG-200/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  assert.equal(await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-100' }).count(), 2);

  await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-100' }).first().getByRole('button', { name: 'Modifier' }).click();
  await ws1.locator('#followup-edit-dialog[open]').waitFor();
  assert.equal(await ws1.locator('#followup-edit-rx-ref').inputValue(), 'REF-100');
  assert.equal(await ws1.locator('#followup-edit-act').inputValue(), 'Anticoagulation');
  assert.equal(await ws1.locator('#followup-edit-apply-series').isChecked(), true);
  await ws1.locator('#followup-edit-ramq').fill('TREM80010101');
  assert.equal(await ws1.locator('#followup-edit-ramq').inputValue(), 'TREM 8001 0101');
  await ws1.locator('#followup-edit-save').click();
  await ws1.locator('#followup-edit-dialog[open]').waitFor({ state: 'detached' });

  await ws1.waitForFunction(() => !/RX-LEG-100/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  assert.equal(await ws1.locator('#schedule-list li', { hasText: 'RX-LEG-100' }).count(), 0);

  await ws1.locator('#filter-urgency').selectOption('all');
  await ws1.locator('#filter-all-dates').check();
  await ws1.locator('#queue-search').fill('TREM80010101');
  await ws1.waitForFunction(() => document.querySelectorAll('#schedule-list li').length === 2);
  assert.match(await ws1.locator('#schedule-list').innerText(), /TREM80010101[\s\S]*Rx RX-LEG-100[\s\S]*Réf\. REF-100/);
  await ws1.locator('#queue-search').fill('');
  await ws1.locator('#filter-all-dates').uncheck();

  // Sync to ws2 and verify Rx-only, imported v2, and series-updated RAMQ follow-ups appear there.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('button[data-settings-tab="storage"]').click();
  await ws1.locator('#vault-sync-now').click();
  await ws1.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');

  await ws2.locator('button[data-panel="settings"]').click();
  await ws2.locator('button[data-settings-tab="storage"]').click();
  await ws2.locator('#vault-sync-now').click();
  await ws2.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');
  await ws2.locator('button[data-panel="schedule"]').click();
  if (!(await ws2.locator('#filter-urgency').isVisible())) {
    await ws2.locator('#schedule-filters-toggle').click();
  }
  await ws2.locator('#filter-urgency').selectOption('missing-ramq');
  await ws2.waitForFunction(() => /RX-ONLY-901/.test(document.getElementById('schedule-list')?.textContent ?? '')
    && /RX-LEG-200/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  await ws2.locator('#filter-urgency').selectOption('all');
  await ws2.locator('#filter-all-dates').check();
  await ws2.locator('#queue-search').fill('TREM80010101');
  await ws2.waitForFunction(() => document.querySelectorAll('#schedule-list li').length === 2);

  // 14a-bis. Discreet inline follow-up actions, Traiter modal (outcome + SOAP + +14j extra suivi), and promotion to consultation.
  const btnMeasure = await ws2.evaluate(() => {
    const li = document.querySelector('#schedule-list li');
    const btn = li?.querySelector('.schedule-act-btn');
    if (!li || !btn) return null;
    const lr = li.getBoundingClientRect();
    const br = btn.getBoundingClientRect();
    return { liWidth: lr.width, btnWidth: br.width, btnHeight: br.height };
  });
  assert.ok(btnMeasure, 'schedule row renders compact .schedule-act-btn buttons');
  assert.ok(btnMeasure.btnWidth < btnMeasure.liWidth * 0.5,
    `expected discreet compact action button (<50% row width), got ${JSON.stringify(btnMeasure)}`);
  assert.ok(btnMeasure.btnHeight <= 44,
    `expected compact button height <=44px, got ${JSON.stringify(btnMeasure)}`);

  await ws2.locator('#schedule-list li').first().locator('button.schedule-act-btn', { hasText: 'Traiter' }).click();
  await ws2.locator('#followup-action-dialog').waitFor({ state: 'visible' });
  assert.equal((await ws2.locator('#followup-act-copy-erp').innerText()).trim(), 'Copier note');
  const modalOverflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(modalOverflow <= 0, `followup-action-dialog overflows at 390px by ${modalOverflow}px`);

  await ws2.locator('#followup-act-outcomes button[data-outcome="intervention"]').click();
  assert.equal(await ws2.locator('#followup-act-outcomes button[data-outcome="intervention"]').getAttribute('aria-pressed'), 'true');
  await ws2.locator('#followup-act-soap-tpl').click();
  const tplVal = await ws2.locator('#followup-act-note').inputValue();
  assert.match(tplVal, /S —[\s\S]*A —[\s\S]*P —/);
  await ws2.locator('#followup-act-note').fill(`${tplVal}\nINR 2.6 cible atteinte`);

  await ws2.locator('#followup-act-add-next').check();
  await ws2.locator('#followup-act-next-box').waitFor({ state: 'visible' });
  await ws2.locator('#followup-act-next-box button[data-delay-days="14"]').click();
  await ws2.locator('#followup-act-next-note').fill('Suivi INR +14j vérifié');
  await ws2.locator('#followup-act-complete').click();
  await ws2.locator('#followup-action-dialog').waitFor({ state: 'hidden' });
  await ws2.waitForFunction(() => /Suivi INR \+14j vérifié/.test(document.getElementById('schedule-list')?.textContent ?? ''));

  // Promote standalone RX-ONLY-901 follow-up directly into a linked consultation case.
  await ws2.locator('#queue-search').fill('');
  await ws2.waitForFunction(() => /RX-ONLY-901/.test(document.getElementById('schedule-list')?.textContent ?? ''));
  await ws2.locator('#schedule-list li', { hasText: 'RX-ONLY-901' }).first().locator('button.schedule-act-btn', { hasText: 'Traiter' }).click();
  await ws2.locator('#followup-action-dialog').waitFor({ state: 'visible' });
  await ws2.locator('#followup-act-open-case').click();
  await ws2.locator('#followup-action-dialog').waitFor({ state: 'hidden' });
  await ws2.locator('#cases-panel').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => {
    const fuText = document.getElementById('case-followups-list')?.textContent ?? '';
    const detailText = document.getElementById('cases-panel')?.textContent ?? '';
    return fuText.length > 0 && !/Aucun suivi/.test(fuText) && /RX-ONLY-901/.test(detailText);
  });
  const caseOverflow = await ws2.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(caseOverflow <= 0, `promoted consultation case overflows at 390px by ${caseOverflow}px`);

  // 14b. Right rail permanent delete button removes disposable case across ws1 -> ws2 sync.
  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#assisted-open').click();
  await ws1.locator('#assisted-dialog[open]').waitFor();
  await ws1.locator('#assisted-no-ramq').check();
  await ws1.locator('#assisted-first-name').fill('Zoe');
  await ws1.locator('#assisted-last-name').fill('Supprimer');
  await ws1.locator('#assisted-phone').fill('5145550179');
  await ws1.locator('#assisted-sex').selectOption('female');
  await ws1.locator('#assisted-dob').fill('1992-04-04');
  await ws1.locator('#assisted-reason').fill('Consultation jetable pour suppression');
  await ws1.locator('#assisted-consent').check();
  await ws1.locator('#assisted-submit').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws1.locator('button[data-panel="cases"]').click();
  await ws2.locator('button[data-panel="settings"]').click();
  await ws2.locator('button[data-settings-tab="storage"]').click();
  await ws2.locator('#vault-sync-now').click();
  await ws2.locator('button[data-panel="cases"]').click();
  await ws2.waitForFunction(() => /Zoe Supprimer/.test(document.getElementById('case-list')?.textContent ?? ''));

  await ws1.locator('#rail-delete-case-btn').click();
  await ws1.locator('#delete-case-confirm-dialog[open]').waitFor();
  await ws1.locator('#delete-case-confirm-cancel').click();
  await ws1.locator('#delete-case-confirm-dialog[open]').waitFor({ state: 'detached' });
  assert.equal(await ws1.locator('#case-detail').isVisible(), true);

  await ws1.locator('#rail-delete-case-btn').click();
  await ws1.locator('#delete-case-confirm-dialog[open]').waitFor();
  await ws1.locator('#delete-case-confirm-ok').click();
  await ws1.locator('#delete-case-confirm-dialog[open]').waitFor({ state: 'detached' });
  await ws1.locator('#case-detail').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await ws1.locator('#case-list').innerText(), /Zoe Supprimer/);

  await ws2.locator('button[data-panel="settings"]').click();
  await ws2.locator('button[data-settings-tab="storage"]').click();
  await ws2.locator('#vault-sync-now').click();
  await ws2.waitForFunction(() => document.getElementById('vault-sync-text')?.textContent === 'Synchronisé');
  await ws2.locator('button[data-panel="cases"]').click();
  await ws2.waitForFunction(() => !/Zoe Supprimer/.test(document.getElementById('case-list')?.textContent ?? ''));

  // 15. One-click reopen from /professionnel into /tableau (no duplicate Rouvrir click even when full navigation loses grant).
  const reopenCtx = await openContext({ width: 1280, height: 800 }, { pair: false });
  await reopenCtx.route('**/api/vault/health', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"ok":false}' }));
  await reopenCtx.route('**/api/remote-vault/status', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"configured":false,"authenticated":false,"socket":false}' }));
  const reopenPage = await reopenCtx.newPage();
  await reopenPage.addInitScript(() => {
    let docGranted = false;
    if (typeof FileSystemHandle !== 'undefined') {
      FileSystemHandle.prototype.queryPermission = async () => (docGranted ? 'granted' : 'prompt');
      FileSystemHandle.prototype.requestPermission = async () => {
        docGranted = true;
        return 'granted';
      };
    }
  });
  await reopenPage.goto(`${srv.origin}/tableau`);
  await reopenPage.evaluate(async () => {
    const [vc, adapters, { PharmacyVault }] = await Promise.all([
      import('/relay/v1/vault-crypto.js'),
      import('/vault-adapters.js'),
      import('/pharmacy-vault.js'),
    ]);
    const opfsRoot = await navigator.storage.getDirectory();
    const dirHandle = await opfsRoot.getDirectoryHandle('ps-reopen-one-click', { create: true });
    await PharmacyVault.create({
      adapter: new adapters.SharedDirectoryAdapter(dirHandle),
      pharmacy: { name: 'Pharmacie Reopen Direct' },
      passphrase: '',
      accessMode: 'direct',
      acknowledgeDirectOpenRisk: true,
      modules: { crypto: vc },
      idleTimeoutMs: 0,
    });
    await adapters.saveDirectoryHandle(dirHandle, 'vault');
    await adapters.saveDirectoryMeta({ pharmacyName: 'Pharmacie Reopen Direct', accessMode: 'direct', folderName: dirHandle.name }, 'vault');
  });
  await reopenPage.goto(`${srv.origin}/professionnel`);
  await reopenPage.waitForFunction(() => /Rouvrir : Pharmacie Reopen Direct/.test(document.getElementById('open-workspace-link')?.textContent ?? ''));
  await reopenPage.locator('#open-workspace-link').click();
  await reopenPage.locator('#dashboard').waitFor({ state: 'visible' });
  await reopenPage.locator('#schedule-panel').waitFor({ state: 'visible' });
  assert.equal(new URL(reopenPage.url()).pathname, '/tableau');
  assert.equal(await reopenPage.locator('#vault-reconnect-dir').isVisible(), false, 'zero duplicate Rouvrir click required on /tableau');
  await reopenPage.locator('#vault-passwordless-reminder').waitFor({ state: 'visible' });
  await reopenPage.locator('#vault-passwordless-reminder-never').waitFor({ state: 'visible' });
  assert.equal((await reopenPage.locator('#vault-passwordless-reminder-never').innerText()).trim(), 'Ne plus afficher');
  await reopenPage.locator('#site-lang-toggle').click();
  await reopenPage.waitForFunction(() => document.getElementById('vault-passwordless-reminder-never')?.textContent?.trim() === 'Don’t show again');
  await reopenPage.locator('#site-lang-toggle').click();
  await reopenPage.waitForFunction(() => document.getElementById('vault-passwordless-reminder-never')?.textContent?.trim() === 'Ne plus afficher');
  await reopenPage.locator('#vault-passwordless-reminder-never').click();
  await reopenPage.locator('#vault-passwordless-reminder').waitFor({ state: 'hidden' });
  const dismissedStored = await reopenPage.evaluate(() => Object.keys(localStorage).some(
    (k) => k.startsWith('pharmasoins:passwordless-reminder-dismissed:v1:') && localStorage.getItem(k) === '1',
  ));
  assert.equal(dismissedStored, true, 'persistent passwordless reminder preference saved in localStorage');
  await reopenPage.goto(`${srv.origin}/professionnel`);
  await reopenPage.waitForFunction(() => /Rouvrir : Pharmacie Reopen Direct/.test(document.getElementById('open-workspace-link')?.textContent ?? ''));
  await reopenPage.locator('#open-workspace-link').click();
  await reopenPage.locator('#dashboard').waitFor({ state: 'visible' });
  await reopenPage.locator('#schedule-panel').waitFor({ state: 'visible' });
  assert.equal(await reopenPage.locator('#vault-passwordless-reminder').isVisible(), false, 'passwordless reminder stays hidden across reload');
  await reopenPage.locator('#theme-toggle').click();
  assert.equal(await reopenPage.evaluate(() => document.documentElement.dataset.theme), 'dark', 'theme toggle keeps working after seamless transition');

  // 16. Mandatory staff selection modal is non-dismissible when a PIN staff roster exists.
  await reopenPage.locator('button[data-panel="settings"]').click();
  await reopenPage.locator('button[data-settings-tab="users"]').click();
  await reopenPage.locator('#vault-staff-name').waitFor({ state: 'visible' });
  await reopenPage.locator('#vault-staff-name').fill('Dre Claire Gagnon');
  await reopenPage.locator('#vault-staff-role').selectOption('pharmacist');
  await reopenPage.locator('#vault-staff-license').fill('219876');
  await reopenPage.locator('#vault-staff-pin').fill('4829');
  await reopenPage.locator('#vault-staff-add-btn').click();
  await reopenPage.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  assert.equal(await reopenPage.locator('#vault-staff-dialog-close').isVisible(), false, 'Fermer is hidden while mandatory staff auth is active');
  assert.equal(await reopenPage.locator('#vault-staff-dialog-lock').isVisible(), true, 'Verrouiller is visible while mandatory staff auth is active');
  await reopenPage.keyboard.press('Escape');
  await reopenPage.waitForFunction(() => (
    document.getElementById('vault-staff-dialog')?.open === true
    && /Identification obligatoire/.test(document.getElementById('vault-staff-dialog-status')?.textContent ?? '')
  ));
  // Wrong PIN stays blocked.
  await reopenPage.locator('#vault-staff-pin-input').fill('9999');
  await reopenPage.locator('#vault-staff-select-confirm').click();
  await reopenPage.waitForFunction(() => /NIP invalide/.test(document.getElementById('vault-staff-dialog-status')?.textContent ?? ''));
  assert.equal(await reopenPage.evaluate(() => document.getElementById('vault-staff-dialog')?.open), true);
  // Verrouiller locks cleanly to #vault-gate, then unlocking re-prompts non-dismissibly.
  await reopenPage.locator('#vault-staff-dialog-lock').click();
  await reopenPage.locator('#vault-gate').waitFor({ state: 'visible' });
  assert.equal(await reopenPage.evaluate(() => document.getElementById('vault-staff-dialog')?.open), false);
  await reopenPage.locator('#vault-unlock-submit').waitFor({ state: 'visible' });
  await reopenPage.locator('#vault-unlock-submit').click();
  await reopenPage.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  await reopenPage.locator('#vault-staff-pin-input').fill('4829');
  await reopenPage.locator('#vault-staff-select-confirm').click();
  await reopenPage.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  await reopenPage.waitForFunction(() => /Dre Claire Gagnon/.test(document.getElementById('vault-active-staff-btn')?.textContent ?? ''));
  await reopenCtx.close();

  // 17. Lab Chat (Clavardage): Row 2 utility icon button, unread badge sync, per-poste cursors,
  // first-use name prompt, 1-click sender quick-swap, record linking + pin, archive/restore, contrast & 390px overflow.
  assert.equal(await ws1.locator('.dashboard-workspace-topbar .topbar-utilities button[data-panel="chat"]').count(), 1, 'Clavardage icon button sits in .topbar-utilities');
  assert.equal(await ws1.locator('.dashboard-title-row .title-row-actions button[data-panel="settings"]').count(), 1, 'Paramètres gear button sits in .title-row-actions');

  // Create one synthetic Consultation, one Suivi, and one Vaccination record inside the shared vault.
  const seedChatIds = await ws1.evaluate(async () => {
    const mod = await import('/pharmacy-vault.js?v=20261221-chat1');
    return Boolean(mod.computeChatUnreadSummary);
  });
  assert.equal(seedChatIds, true);
  await ws1.locator('button[data-panel="vaccination"]').click();
  await ws1.locator('#vaccination-panel').waitFor({ state: 'visible' });
  await ws1.locator('#vacc-appointmentDate').fill('2026-12-28');
  await ws1.locator('#vacc-appointmentDate').dispatchEvent('change');
  await ws1.locator('#vacc-patientName').fill('Noemie VaccChat');
  await ws1.locator('#vacc-phone').fill('514-555-0194');
  await ws1.locator('#vacc-ramq').fill('VACC90510101');
  await ws1.locator('#vacc-vaccineGrippe').check();
  await ws1.locator('#vacc-grippeProduct').selectOption('regulier');
  await ws1.locator('#vacc-btnSave').click();
  await ws1.waitForFunction(() => /Noemie VaccChat/.test(document.getElementById('vacc-schedule')?.textContent ?? ''));

  await ws1.locator('button[data-panel="schedule"]').click();
  await ws1.locator('#assisted-open').click();
  await ws1.locator('#assisted-dialog[open]').waitFor();
  await ws1.locator('#assisted-no-ramq').check();
  await ws1.locator('#assisted-first-name').fill('Camille');
  await ws1.locator('#assisted-last-name').fill('ChatLink');
  await ws1.locator('#assisted-phone').fill('5145550193');
  await ws1.locator('#assisted-sex').selectOption('female');
  await ws1.locator('#assisted-dob').fill('1992-06-14');
  await ws1.locator('#assisted-reason').fill('Douleur gorge synthétique');
  await ws1.locator('#assisted-consent').check();
  await ws1.locator('#assisted-submit').click();
  await ws1.locator('#case-detail').waitFor({ state: 'visible' });
  await ws1.waitForFunction(() => /Camille ChatLink/.test(document.getElementById('case-detail-title')?.textContent ?? ''));
  if (await ws1.locator('#section-followups').evaluate((el) => el.classList.contains('is-collapsed'))) {
    await ws1.locator('.stage-collapse-btn[data-collapse-section="section-followups"]').click();
  }
  if (!(await ws1.locator('#case-fu-manual-details').evaluate((el) => el.open))) {
    await ws1.locator('#case-fu-manual-details summary').click();
  }
  await ws1.locator('#case-fu-date').fill('2026-12-28');
  await ws1.locator('#case-fu-add').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#complete-confirm-keep').click();
  await ws1.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });
  await ws1.waitForFunction(() => (document.getElementById('case-followups-list')?.children.length ?? 0) > 0);

  // Open Clavardage on Poste A (ws1), verify FR/EN aria-label/title toggle, strict session login gate, and authenticated session switch.
  await ws1.locator('button[data-panel="chat"]').click();
  await ws1.locator('#chat-panel').waitFor({ state: 'visible' });
  await ws1.locator('#chat-session-required').waitFor({ state: 'visible' });
  await ws1.locator('#site-lang-toggle').click();
  await ws1.waitForFunction(() => (document.querySelector('button[data-panel="chat"]')?.getAttribute('aria-label') ?? '').startsWith('Chat'));
  await ws1.locator('#site-lang-toggle').click();
  await ws1.waitForFunction(() => (document.querySelector('button[data-panel="chat"]')?.getAttribute('aria-label') ?? '').startsWith('Clavardage'));

  // Trying to send while logged out blocks sending and opens the official Pharmasoins user session login dialog.
  await ws1.locator('#chat-composer-input').fill('Ne doit pas partir sans session');
  await ws1.locator('#chat-send-btn').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  assert.equal(await ws1.locator('#chat-messages-list .chat-message').count(), 0);

  // Create and sign in as Alex Pharm in the official Pharmasoins session dialog.
  await ws1.locator('#vault-staff-dialog-name').fill('Alex Pharm');
  await ws1.locator('#vault-staff-dialog-role').selectOption('pharmacist');
  await ws1.locator('#vault-staff-create-confirm').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  await ws1.locator('#chat-session-author').waitFor({ state: 'visible' });
  assert.match(await ws1.locator('#chat-session-author').innerText(), /Alex Pharm/);

  // Create second coworker via "Changer de session" (authenticated session switch preserves draft).
  await ws1.locator('#chat-composer-input').fill('Brouillon à garder');
  await ws1.locator('#chat-session-switch-btn').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#vault-staff-create-toggle').click();
  await ws1.locator('#vault-staff-dialog-name').fill('Marie Tech');
  await ws1.locator('#vault-staff-dialog-role').selectOption('atp');
  await ws1.locator('#vault-staff-create-confirm').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  assert.match(await ws1.locator('#chat-session-author').innerText(), /Marie Tech/);
  assert.equal((await ws1.locator('#chat-composer-input').innerText()).trim(), 'Brouillon à garder');

  // Switch back to Alex Pharm through the session dialog.
  await ws1.locator('#chat-session-switch-btn').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#vault-staff-select-list .staff-select-option', { hasText: 'Alex Pharm' }).click();
  await ws1.locator('#vault-staff-select-confirm').click();
  await ws1.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  assert.match(await ws1.locator('#chat-session-author').innerText(), /Alex Pharm/);
  assert.equal((await ws1.locator('#chat-composer-input').innerText()).trim(), 'Brouillon à garder');

  // Attach Consultation, Suivi, and Vaccination records + pin Consultation to thread header.
  await ws1.locator('#chat-attach-toggle').click();
  await ws1.locator('#chat-link-picker').waitFor({ state: 'visible' });
  await ws1.locator('.chat-link-result-row', { hasText: 'Camille ChatLink' }).first().locator('button', { hasText: 'Joindre' }).click();
  await ws1.locator('.chat-link-result-row', { hasText: 'Camille ChatLink' }).first().locator('button', { hasText: 'Épingler' }).click();
  await ws1.locator('#chat-pinned-bar').waitFor({ state: 'visible' });
  await ws1.locator('.chat-link-cat-btn[data-link-cat="followup"]').click();
  await ws1.locator('.chat-link-result-row').first().locator('button', { hasText: 'Joindre' }).click();
  await ws1.locator('.chat-link-cat-btn[data-link-cat="vaccination"]').click();
  await ws1.locator('.chat-link-result-row', { hasText: 'Noemie VaccChat' }).first().locator('button', { hasText: 'Joindre' }).click();
  assert.equal(await ws1.locator('#chat-pending-links .chat-pending-chip').count(), 3);

  await ws1.locator('#chat-composer-input').fill('À vérifier pour Camille ChatLink SVP');
  await ws1.locator('#chat-send-btn').click();
  await ws1.waitForFunction(() => /À vérifier pour Camille ChatLink SVP/.test(document.getElementById('chat-messages-list')?.textContent ?? ''));

  // Create, add post-it via modal, rename/archive via right-click context menu, filter, and restore a second tab.
  await ws1.locator('#chat-new-tab-btn').click();
  await ws1.locator('#chat-new-tab-input').fill('Comptoir 2');
  await ws1.locator('#chat-new-tab-submit').click();
  await ws1.waitForFunction(() => /Comptoir 2/.test(document.querySelector('#chat-tabs-list .chat-thread-tab[aria-current="true"]')?.textContent ?? ''));
  await ws1.locator('#chat-sticky-toggle').click();
  await ws1.locator('#chat-sticky-dialog[open]').waitFor({ state: 'visible' });
  await ws1.locator('#chat-sticky-input').fill('Note test post-it modal');
  await ws1.locator('#chat-sticky-save').click();
  await ws1.waitForFunction(() => /Note test post-it modal/.test(document.getElementById('chat-stickies-bar')?.textContent ?? ''));
  await ws1.locator('#chat-tabs-list .chat-thread-tab[aria-current="true"]').click({ button: 'right' });
  await ws1.locator('.chat-thread-context-menu [data-ctx-action="rename"]').click();
  await ws1.locator('#chat-rename-tab-input').fill('Piluliers');
  await ws1.locator('#chat-rename-tab-save').click();
  await ws1.waitForFunction(() => /Piluliers/.test(document.querySelector('#chat-tabs-list .chat-thread-tab[aria-current="true"]')?.textContent ?? ''));
  await ws1.locator('#chat-tabs-list .chat-thread-tab[aria-current="true"]').click({ button: 'right' });
  await ws1.locator('.chat-thread-context-menu [data-ctx-action="archive"]').click();
  await ws1.locator('#chat-filter-archived').click();
  await ws1.waitForFunction(() => /Piluliers/.test(document.getElementById('chat-tabs-list')?.textContent ?? ''));
  await ws1.locator('#chat-restore-inline-btn').click();
  await ws1.waitForFunction(() => /Piluliers/.test(document.querySelector('#chat-tabs-list .chat-thread-tab[aria-current="true"]')?.textContent ?? ''));

  // Contrast audit (light + dark) and 390px overflow check on #chat-panel (Discussions).
  const chatLightContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(chatLightContrast.failures, [], `chat light contrast violations: ${JSON.stringify(chatLightContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const chatDarkContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(chatDarkContrast.failures, [], `chat dark contrast violations: ${JSON.stringify(chatDarkContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  await ws1.setViewportSize({ width: 390, height: 844 });
  const chatMobileOverflow = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(chatMobileOverflow <= 1, `#chat-panel overflows at 390px by ${chatMobileOverflow}px`);
  await ws1.setViewportSize({ width: 1440, height: 900 });

  // Switch to dedicated topbar Team Agenda tab ("Agenda d'équipe"): add a dated shift note, edit it inline, verify calendar signifiers,
  // Jour / Semaine / Mois / Liste views, instant search, header overflow arrows on compact screens, Light/Dark contrast & 390px overflow.
  await ws1.locator('button[data-panel="agenda"]').click();
  await ws1.locator('#chat-agenda-pane').waitFor({ state: 'visible' });
  await ws1.locator('#chat-agenda-shift').selectOption('am');
  await ws1.locator('#chat-agenda-input').fill('Vérifier fax INR Mme Tremblay');
  await ws1.locator('#chat-agenda-submit').click();
  await ws1.waitForFunction(() => /Vérifier fax INR Mme Tremblay/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  // Edit the note inline after creation.
  await ws1.locator('#chat-agenda-list .chat-agenda-edit-btn').first().click();
  await ws1.locator('#chat-agenda-list .chat-agenda-edit-input').fill('Vérifier fax INR Mme Tremblay avant midi');
  await ws1.locator('#chat-agenda-list .chat-agenda-edit-save').click();
  await ws1.waitForFunction(() => /Vérifier fax INR Mme Tremblay avant midi/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  // Clicking × asks for confirmation before deleting (cancel preserves the note; confirm deletes throwaway note).
  await ws1.locator('#chat-agenda-input').fill('Note temporaire à supprimer');
  await ws1.locator('#chat-agenda-submit').click();
  await ws1.waitForFunction(() => /Note temporaire à supprimer/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  const tempCard = ws1.locator('#chat-agenda-list .chat-agenda-card', { hasText: 'Note temporaire à supprimer' });
  await tempCard.locator('.chat-agenda-del-btn').click();
  await tempCard.locator('.chat-agenda-del-confirm').waitFor({ state: 'visible' });
  await tempCard.locator('.chat-agenda-del-confirm button', { hasText: 'Annuler' }).click();
  assert.equal(await tempCard.count(), 1, 'canceling delete confirmation preserves the agenda note');
  await tempCard.locator('.chat-agenda-del-btn').click();
  await tempCard.locator('.chat-agenda-del-yes').click();
  await ws1.waitForFunction(() => !/Note temporaire à supprimer/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  await ws1.waitForFunction(() => Number(document.getElementById('agenda-badge')?.textContent) >= 1);
  // Suivi-style calendar must display a visual color signifier on the selected day with notes.
  assert.ok(await ws1.locator('#chat-agenda-cal-grid .chat-agenda-cal-cell.is-has-open .chat-agenda-cal-dots').count() >= 1);

  const agendaLightContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(agendaLightContrast.failures, [], `agenda light contrast violations: ${JSON.stringify(agendaLightContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  const agendaDarkContrast = await auditRenderedContrast(ws1);
  assert.deepEqual(agendaDarkContrast.failures, [], `agenda dark contrast violations: ${JSON.stringify(agendaDarkContrast.failures)}`);
  await ws1.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  // Compact mobile width: header tab bar stays single-line and reveals scroll arrow when overflowing.
  await ws1.setViewportSize({ width: 520, height: 844 });
  await ws1.waitForFunction(() => {
    const nav = document.getElementById('view-tabs-nav');
    const prev = document.getElementById('view-tabs-prev');
    const next = document.getElementById('view-tabs-next');
    return nav && nav.scrollWidth > nav.clientWidth && ((!prev.hidden) || (!next.hidden));
  });

  await ws1.setViewportSize({ width: 390, height: 844 });
  const agendaMobileOverflow = await ws1.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(agendaMobileOverflow <= 1, `#chat-agenda-pane overflows at 390px by ${agendaMobileOverflow}px`);
  await ws1.setViewportSize({ width: 1440, height: 900 });

  // Switch between Semaine, Mois, Liste, and instant search across dates.
  await ws1.locator('#chat-agenda-view-week').click();
  await ws1.waitForFunction(() => document.querySelectorAll('.chat-agenda-week-day').length === 7);
  await ws1.locator('#chat-agenda-view-month').click();
  await ws1.waitForFunction(() => document.querySelectorAll('.chat-agenda-month-cell').length >= 35);
  await ws1.locator('#chat-agenda-view-list').click();
  await ws1.waitForFunction(() => document.querySelectorAll('.chat-agenda-list-group').length >= 1);
  await ws1.locator('#chat-agenda-search').fill('Tremblay');
  await ws1.waitForFunction(() => /Vérifier fax INR Mme Tremblay avant midi/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  await ws1.locator('#chat-agenda-search').fill('');
  await ws1.locator('#chat-agenda-view-day').click();
  await ws1.locator('button[data-panel="chat"]').click();

  // Verify Settings overview jump order: SMS card renders above Courriel card.
  await ws1.locator('button[data-panel="settings"]').click();
  await ws1.locator('#settings-overview-sms').click();
  await ws1.locator('#byok-sms-card').waitFor({ state: 'visible' });
  const smsAboveEmail = await ws1.evaluate(() => {
    const smsTop = document.getElementById('byok-sms-card')?.getBoundingClientRect?.().top ?? 0;
    const emailTop = document.getElementById('byok-email-card')?.getBoundingClientRect?.().top ?? 0;
    return smsTop > 0 && emailTop > smsTop;
  });
  assert.equal(smsAboveEmail, true, '#byok-sms-card must render above #byok-email-card in Settings');

  // Sync onto Poste B (ws2): once staff accounts sync, Poste B enforces mandatory user login.
  const dismissWs2MandatoryStaffDialog = async () => {
    const dlgOpen = await ws2.locator('#vault-staff-dialog[open]').isVisible().catch(() => false);
    if (!dlgOpen) return;
    await ws2.locator('#vault-staff-select-list .staff-select-option').first().click();
    await ws2.locator('#vault-staff-select-confirm').click();
    await ws2.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  };
  await dismissWs2MandatoryStaffDialog();
  await ws2.locator('button[data-panel="settings"]').click();
  await ws2.locator('button[data-settings-tab="storage"]').click();
  await ws2.locator('#vault-sync-now').click();
  await ws2.waitForFunction(() => {
    const b = document.getElementById('chat-badge');
    return b && !b.hidden && Number(b.textContent) >= 1;
  });
  await dismissWs2MandatoryStaffDialog();
  await ws2.locator('button[data-panel="chat"]').click();
  await ws2.locator('#chat-panel').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.getElementById('chat-badge')?.hidden === true);
  assert.match(await ws2.locator('#chat-messages-list').innerText(), /À vérifier pour Camille ChatLink SVP/);

  // Verify synced agenda task on Poste B via dedicated Agenda tab: switch session to Marie Tech, mark done,
  // and verify note stays visible inside Complétées subsection stamped with Marie Tech.
  await ws2.locator('button[data-panel="agenda"]').click();
  await ws2.waitForFunction(() => /Vérifier fax INR Mme Tremblay avant midi/.test(document.getElementById('chat-agenda-list')?.textContent ?? ''));
  await ws2.locator('#chat-session-switch-btn').click();
  await ws2.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  await ws2.locator('#vault-staff-select-list .staff-select-option', { hasText: 'Marie Tech' }).click();
  await ws2.locator('#vault-staff-select-confirm').click();
  await ws2.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  assert.match(await ws2.locator('#chat-session-author').innerText(), /Marie Tech/);
  await ws2.locator('#chat-agenda-list [data-agenda-section="todo"] .chat-task-done-btn').first().click();
  await ws2.waitForFunction(() => document.getElementById('agenda-badge')?.hidden === true);
  await ws2.locator('#chat-agenda-list [data-agenda-section="done"]').waitFor({ state: 'visible' });
  const doneSecText = await ws2.locator('#chat-agenda-list [data-agenda-section="done"]').innerText();
  assert.match(doneSecText, /Vérifier fax INR Mme Tremblay avant midi/);
  assert.match(doneSecText, /Marie Tech/);

  // Admin-only Paramètres & Users CRUD: Marie Tech (non-admin) sees the lock screen;
  // signing in as Alex Pharm (first user = auto-Admin) unlocks Paramètres and allows editing users.
  await ws2.locator('button[data-panel="settings"]').click();
  await ws2.locator('#settings-admin-gate').waitFor({ state: 'visible' });
  assert.equal(await ws2.locator('#settings-admin-content').isVisible(), false, 'non-admin user cannot view Settings');
  await ws2.locator('#settings-admin-login-btn').click();
  await ws2.locator('#vault-staff-dialog[open]').waitFor({ state: 'visible' });
  await ws2.locator('#vault-staff-select-list .staff-select-option', { hasText: 'Alex Pharm' }).click();
  await ws2.locator('#vault-staff-select-confirm').click();
  await ws2.locator('#vault-staff-dialog[open]').waitFor({ state: 'detached' });
  await ws2.locator('#settings-admin-content').waitFor({ state: 'visible' });
  assert.equal(await ws2.locator('#settings-admin-gate').isVisible(), false, 'admin unlocks Settings');
  await ws2.locator('#settings-tab-users').click();
  await ws2.locator('#vault-staff-list').waitFor({ state: 'visible' });
  const alexRow = ws2.locator('#vault-staff-list .staff-roster-row', { hasText: 'Alex Pharm' });
  assert.equal(await alexRow.locator('.staff-admin-badge').isVisible(), true, 'first user has Admin badge');
  assert.equal(await alexRow.locator('.staff-remove-btn').isDisabled(), true, 'last active admin cannot be removed');
  const marieRow = ws2.locator('#vault-staff-list .staff-roster-row', { hasText: 'Marie Tech' });
  await marieRow.locator('.staff-edit-btn').click();
  await marieRow.locator('.staff-edit-initials').fill('MT');
  await marieRow.locator('.staff-edit-save').click();
  await ws2.waitForFunction(() => /Marie Tech \(MT\)/.test(document.getElementById('vault-staff-list')?.textContent ?? ''));

  // Horaire panel: long follow-up SOAP note is clamped by default and expands cleanly
  // via a compact inline chevron (no full-width "Voir plus" bar underneath).
  await ws2.locator('button[data-panel="schedule"]').click();
  const activeScheduleDay = await ws2.locator('#staff-date').inputValue();
  await ws2.locator('#quick-patient-name').fill('Claire LongNote');
  await ws2.locator('#quick-phone').fill('514-555-0197');
  await ws2.locator('#quick-date').fill(activeScheduleDay);
  await ws2.locator('#quick-notes').fill(
    'S : Patiente de 90 ans suivie pour DT2 et IRC stade 3b, amélioration des brûlures mictionnelles. '
    + 'O : Glycémies AM 3,5 mmol/L, SCr 111 umol/L, DFGe 41 mL/min, SMU négatif. '
    + 'A : Hypoglycémie sous Basaglar 18 UI DIE; dose metformine à ajuster selon DFGe. '
    + 'P : Réduire Basaglar à 17 UI DIE, maintenir metformine 500 mg BID, ajouter linagliptine 5 mg DIE et rappel dans 5 jours.',
  );
  await ws2.locator('#quick-save').click();
  const longRow = ws2.locator('#schedule-list li', { hasText: 'Claire LongNote' });
  await longRow.waitFor({ state: 'visible' });
  const clampedNote = longRow.locator('.slot-note.is-clamped');
  await clampedNote.waitFor({ state: 'visible' });
  const expandBtn = longRow.locator('.slot-note-expand-btn');
  await expandBtn.waitFor({ state: 'visible' });
  const expandGlyph = (await expandBtn.innerText()).trim();
  assert.doesNotMatch(expandGlyph, /Voir plus|Show more/i, 'note expand control must be a glyph, not a Voir plus bar');
  assert.match(expandGlyph, /^[▾▴]$/, `note expand control should render a compact chevron glyph (got "${expandGlyph}")`);
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(await expandBtn.getAttribute('aria-label'), 'Afficher la note complète');
  const collapsedBox = await clampedNote.boundingBox();
  const btnBox = await expandBtn.boundingBox();
  const collapsedHeight = collapsedBox.height;
  assert.ok(btnBox.width <= 36, `note expand control must stay compact inline (width ${btnBox.width}px)`);
  assert.ok(
    btnBox.x >= collapsedBox.x + collapsedBox.width - 2,
    `note expand control (x=${btnBox.x}) must sit inline beside the clamped note (right edge=${collapsedBox.x + collapsedBox.width})`,
  );
  assert.ok(
    btnBox.y < collapsedBox.y + collapsedBox.height - 2,
    `note expand control (y=${btnBox.y}) must sit inline beside the clamped note, not stacked underneath (note bottom=${collapsedBox.y + collapsedBox.height})`,
  );
  await expandBtn.click();
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(await expandBtn.getAttribute('aria-label'), 'Réduire la note');
  const expandedHeight = (await longRow.locator('.slot-note.is-expanded').boundingBox()).height;
  assert.ok(expandedHeight > collapsedHeight + 12, `expanded SOAP note height (${expandedHeight}) should exceed clamped height (${collapsedHeight})`);
  await expandBtn.click();
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false');
  await longRow.locator('.slot-note.is-clamped').click();
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'true', 'clicking the clamped note expands it');
  await longRow.locator('.slot-note.is-expanded').click();
  assert.equal(await expandBtn.getAttribute('aria-expanded'), 'false', 'clicking the expanded note collapses it');

  // Complete Claire LongNote follow-up with outcome "Intervention effectuée":
  // verify Horaire shows ONE green completed outcome pill (no duplicate "Complété"), blue-dot "Suivi clinique" pill
  // (no "Consultation" or redundant "Suivi · Suivi clinique"), AND "+ Nouveau suivi" button that opens the extra follow-up box.
  await longRow.locator('button', { hasText: 'Traiter' }).click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'visible' });
  await ws2.locator('#followup-act-complete').click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'detached' });
  const doneLongRow = ws2.locator('#schedule-list li[data-status="completed"]', { hasText: 'Claire LongNote' });
  await doneLongRow.waitFor({ state: 'visible' });
  const doneMetaText = await doneLongRow.locator('.slot-meta').innerText();
  assert.match(doneMetaText, /Intervention effectuée/);
  assert.doesNotMatch(doneMetaText, /\bComplété\b/, 'completed follow-up with outcome must not duplicate Complété + outcome');
  assert.match(doneMetaText, /Suivi clinique/);
  assert.doesNotMatch(doneMetaText, /\bConsultation\b/, 'follow-up blue-dot pill must display act type instead of Consultation');
  assert.doesNotMatch(doneMetaText, /Suivi · Suivi clinique/, 'redundant Suivi · Suivi clinique suffix must be removed');
  await doneLongRow.locator('button', { hasText: '+ Nouveau suivi' }).click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'visible' });
  assert.equal(await ws2.locator('#followup-act-add-next').isChecked(), true, '+ Nouveau suivi pre-checks add-next');
  assert.equal(await ws2.locator('#followup-act-next-box').isVisible(), true, '+ Nouveau suivi expands next follow-up box');
  await ws2.locator('#followup-act-save').click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'detached' });

  await ws2.locator('button[data-panel="chat"]').click();
  if (await ws2.locator('#incoming-toast').isVisible().catch(() => false)) {
    await ws2.locator('#incoming-toast-dismiss').click().catch(() => {});
  }

  // Clavardage own-message inline Edit + 2-step Delete confirmation + Rich Labo/Avis MD document cross-link jump.
  await ws2.locator('#chat-attach-toggle').click();
  await ws2.locator('#chat-link-picker').waitFor({ state: 'visible' });
  await ws2.locator('#chat-link-results .chat-link-doc-btn[data-doc-link-kind="lab-req"]').first().click();
  await ws2.locator('#chat-pending-links').waitFor({ state: 'visible' });
  await ws2.locator('#chat-composer-input').fill('Imprimer bilan rénal pour suivi');
  await ws2.locator('#chat-send-btn').click();
  const ownMsg = ws2.locator('#chat-messages-list .chat-message', { hasText: 'Imprimer bilan rénal pour suivi' });
  await ownMsg.waitFor({ state: 'visible' });
  await ownMsg.hover();
  await ownMsg.locator('.chat-msg-edit-btn').click();
  await ws2.locator('#chat-messages-list .chat-msg-edit-input').fill('Imprimer bilan rénal (SCr + DFGe) urgent');
  await ws2.locator('#chat-messages-list .chat-msg-edit-save').click();
  const editedMsg = ws2.locator('#chat-messages-list .chat-message', { hasText: 'Imprimer bilan rénal (SCr + DFGe) urgent' });
  await editedMsg.waitFor({ state: 'visible' });
  assert.match(await editedMsg.locator('.chat-edited-tag').innerText(), /modifié/i);

  // Click the attached Labo à imprimer chip -> jumps straight to the linked record and opens #clinical-docs-dialog on Lab tab.
  await editedMsg.locator('.chat-link-open[data-record-kind="lab-req"]').click();
  await ws2.locator('#clinical-docs-dialog[open]').waitFor({ state: 'visible' });
  assert.equal(await ws2.locator('#cdoc-pane-lab').isVisible(), true, 'lab-req chip must auto-open Lab requisition tab');
  await ws2.locator('#cdoc-close').click();
  await ws2.locator('#clinical-docs-dialog[open]').waitFor({ state: 'detached' });

  // Delete own message via 2-step confirmation.
  await ws2.locator('button[data-panel="chat"]').click();
  const editedMsgBack = ws2.locator('#chat-messages-list .chat-message', { hasText: 'Imprimer bilan rénal (SCr + DFGe) urgent' });
  await editedMsgBack.hover();
  await editedMsgBack.locator('.chat-msg-delete-btn').click();
  await editedMsgBack.locator('.chat-msg-delete-confirm').waitFor({ state: 'visible' });
  await editedMsgBack.locator('.chat-msg-delete-confirm-yes').click();
  await editedMsgBack.waitFor({ state: 'detached' });

  // Click Consultation link -> opens #case-detail.
  await ws2.locator('#chat-messages-list .chat-link-open[data-record-kind="consultation"]').first().click();
  await ws2.locator('#case-detail').waitFor({ state: 'visible' });
  assert.match(await ws2.locator('#case-detail').innerText(), /Camille ChatLink/);

  // Click Suivi link -> opens follow-up dialog on #schedule-panel.
  await ws2.locator('button[data-panel="chat"]').click();
  await ws2.locator('#chat-messages-list .chat-link-open[data-record-kind="followup"]').first().click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'visible' });
  await ws2.locator('#followup-act-close-btn').click();
  await ws2.locator('#followup-action-dialog[open]').waitFor({ state: 'detached' });

  // Click Vaccination link -> opens populated vaccination form on #vaccination-panel.
  await ws2.locator('button[data-panel="chat"]').click();
  await ws2.locator('#chat-messages-list .chat-link-open[data-record-kind="vaccination"]').first().click();
  await ws2.locator('#vaccination-panel').waitFor({ state: 'visible' });
  await ws2.waitForFunction(() => document.getElementById('vacc-patientName')?.value === 'Noemie VaccChat');

  // Modernized Clavardage E2E: viewport-fill height, rich formatting, emoji picker & reactions, GIF fallback.
  await ws2.locator('button[data-panel="chat"]').click();
  await ws2.locator('#chat-panel[data-workspace-mode="chat"]').waitFor({ state: 'visible' });
  const chatBox = await ws2.locator('#chat-panel').boundingBox();
  const vpSize = ws2.viewportSize();
  assert.ok(chatBox && vpSize && chatBox.height >= Math.min(520, vpSize.height - 200),
    `expected viewport-filled Clavardage panel height >= 520px, got ${chatBox?.height}`);

  // Rich formatting toolbar + font size/family/highlight + Emoji picker insertion.
  await ws2.locator('#chat-fmt-size').selectOption('lg');
  await ws2.locator('#chat-fmt-family').selectOption('serif');
  await ws2.locator('#chat-fmt-tone').selectOption('highlight-amber');
  await ws2.locator('#chat-composer-input').fill('**Note** *clinique* __importante__ ~~barré~~\n- Étape 1\n- Étape 2');
  await ws2.locator('#chat-emoji-toggle').click();
  await ws2.locator('#chat-emoji-popover').waitFor({ state: 'visible' });
  await ws2.locator('#chat-emoji-search').fill('pilule');
  await ws2.locator('#chat-emoji-grid .chat-emoji-btn[data-emoji="💊"]').click();
  await ws2.locator('#chat-emoji-popover').waitFor({ state: 'hidden' });
  await ws2.locator('#chat-send-btn').click();

  const richMsg = ws2.locator('#chat-messages-list .chat-message', { hasText: 'Note' }).last();
  await richMsg.waitFor({ state: 'visible' });
  assert.equal(await richMsg.locator('.chat-message-text.chat-fmt-size-lg.chat-fmt-font-serif.chat-fmt-tone-highlight-amber').count(), 1);
  assert.equal(await richMsg.locator('.chat-message-text strong').count(), 1);
  assert.equal(await richMsg.locator('.chat-message-text em').count(), 1);
  assert.equal(await richMsg.locator('.chat-message-text u').count(), 1);
  assert.equal(await richMsg.locator('.chat-message-text s').count(), 1);
  assert.equal(await richMsg.locator('.chat-message-text ul li').count(), 2);
  assert.match(await richMsg.locator('.chat-message-text').innerText(), /💊/);

  // Quick hover reaction -> adds 👍 pill -> click pill toggles it off.
  await richMsg.hover();
  await richMsg.locator('.chat-quick-react-btn[data-quick-emoji="👍"]').click();
  const reactPill = richMsg.locator('.chat-reaction-pill[data-reaction-emoji="👍"]');
  await reactPill.waitFor({ state: 'visible' });
  assert.equal(await reactPill.locator('.chat-reaction-count').innerText(), '1');
  await reactPill.click();
  await reactPill.waitFor({ state: 'detached' });

  // GIF picker loads built-in animated GIFs out of the box (without setup/hint clutter),
  // supports Esc close, search, selection, and renders the animated GIF inside a chat bubble.
  await ws2.locator('#chat-gif-toggle').click();
  await ws2.locator('#chat-gif-popover').waitFor({ state: 'visible' });
  await ws2.locator('#chat-gif-body .chat-gif-tile').first().waitFor({ state: 'visible' });
  assert.equal(await ws2.locator('#chat-gif-body .chat-gif-fallback').count(), 0, 'optional GIPHY/KLIPY setup hint must stay removed');
  assert.doesNotMatch(await ws2.locator('#chat-gif-popover').innerText(), /GIFs animés intégrés|GIPHY_API_KEY/i);
  await ws2.locator('#chat-gif-search').press('Escape');
  await ws2.locator('#chat-gif-popover').waitFor({ state: 'hidden' });

  await ws2.locator('#chat-gif-toggle').click();
  await ws2.locator('#chat-gif-popover').waitFor({ state: 'visible' });
  await ws2.locator('#chat-gif-search').fill('bravo');
  const bravoTile = ws2.locator('#chat-gif-body .chat-gif-tile').first();
  await bravoTile.waitFor({ state: 'visible' });
  await bravoTile.click();
  await ws2.locator('#chat-pending-gif').waitFor({ state: 'visible' });
  await ws2.locator('#chat-pending-gif-send').click();
  const gifBubbleImg = ws2.locator('#chat-messages-list .chat-message-gif-img').last();
  await gifBubbleImg.waitFor({ state: 'visible' });
  const gifLoaded = await gifBubbleImg.evaluate((img) => img.complete && img.naturalWidth > 0);
  assert.equal(gifLoaded, true, 'sent chat GIF must load cleanly under strict CSP');
  const gifBubble = ws2.locator('#chat-messages-list .chat-message.is-gif-only').last();
  assert.equal(await gifBubble.locator('.chat-msg-agenda-btn').count(), 0, 'pure GIF bubble must not show + Agenda');

  // Streamlined AI Assistant tab E2E across BOTH desktop (ws1 1440x900) and mobile (ws2 390x844):
  // exact viewport fit (no vertical or horizontal overflow), decluttered header/footer, drop-up
  // model & thinking selector, local RAG chip, dossier linking, message actions, and Usage overlay.
  // Zero-intermediary assistant requires a direct provider: route ws2 to a deterministic local
  // OpenAI-compatible stub (never /api/ai/chat) so the real send/title/branch path is exercised.
  const assistantStubBase = 'http://127.0.0.1:59999/v1';
  const assistantStubCors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  };
  await ws2Ctx.route('http://127.0.0.1:59999/v1/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: assistantStubCors });
      return;
    }
    if (req.method() === 'POST' && req.url().endsWith('/chat/completions')) {
      await route.fulfill({
        status: 200,
        headers: { ...assistantStubCors, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'llama3.2',
          choices: [{ message: { content: 'Voici un résumé des suivis en retard et à venir.' } }],
          usage: { prompt_tokens: 12, completion_tokens: 10 },
        }),
      });
      return;
    }
    await route.fulfill({ status: 404, headers: assistantStubCors, body: '' });
  });
  await ws2.evaluate((baseUrl) => {
    localStorage.setItem('pharmasoins:ai-provider-v2', JSON.stringify({
      mode: 'self-hosted-openai',
      baseUrl,
      model: 'llama3.2',
      publicHostDpaConfirmed: false,
    }));
  }, assistantStubBase);
  await ws1.locator('button[data-panel="assistant"]').click();
  await ws1.locator('#assistant-panel').waitFor({ state: 'visible' });
  const ws1AsstFit = await ws1.evaluate(() => {
    const panel = document.getElementById('assistant-panel');
    const composer = document.getElementById('assistant-composer-input');
    const pRect = panel?.getBoundingClientRect();
    const cRect = composer?.getBoundingClientRect();
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      panelBottom: pRect ? Math.round(pRect.bottom) : 0,
      panelRight: pRect ? Math.round(pRect.right) : 0,
      composerBottom: cRect ? Math.round(cRect.bottom) : 0,
      docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
  assert.ok(ws1AsstFit.panelBottom <= ws1AsstFit.vh + 2, `desktop assistant panel must fit vertically: ${JSON.stringify(ws1AsstFit)}`);
  assert.ok(ws1AsstFit.composerBottom <= ws1AsstFit.vh + 2, `desktop assistant composer must fit in viewport: ${JSON.stringify(ws1AsstFit)}`);
  assert.ok(ws1AsstFit.panelRight <= ws1AsstFit.vw + 2, `desktop assistant panel must fit horizontally: ${JSON.stringify(ws1AsstFit)}`);
  assert.ok(ws1AsstFit.docOverflowY <= 2, `desktop assistant tab must not force vertical page scroll: ${JSON.stringify(ws1AsstFit)}`);
  await ws1.locator('#assistant-usage-widget').waitFor({ state: 'visible' });

  // Browser Back button inside /tableau returns to previous dashboard tab instead of leaving /tableau
  await ws1.locator('button[data-panel="patients"]').click();
  await ws1.locator('#patients-panel').waitFor({ state: 'visible' });
  await ws1.locator('button[data-panel="tools"]').click();
  await ws1.locator('#tools-panel').waitFor({ state: 'visible' });
  await ws1.goBack();
  await ws1.locator('#patients-panel').waitFor({ state: 'visible' });
  assert.match(ws1.url(), /\/tableau/, 'Back button inside dashboard must stay on /tableau');
  await ws1.goBack();
  await ws1.locator('#assistant-panel').waitFor({ state: 'visible' });

  await ws2.locator('button[data-panel="assistant"]').click();
  await ws2.locator('#assistant-panel').waitFor({ state: 'visible' });
  const asstFit = await ws2.evaluate(() => {
    const panel = document.getElementById('assistant-panel');
    const composer = document.getElementById('assistant-composer-input');
    const pRect = panel?.getBoundingClientRect();
    const cRect = composer?.getBoundingClientRect();
    return {
      vh: window.innerHeight,
      vw: window.innerWidth,
      panelBottom: pRect ? Math.round(pRect.bottom) : 0,
      panelRight: pRect ? Math.round(pRect.right) : 0,
      composerBottom: cRect ? Math.round(cRect.bottom) : 0,
      docOverflowY: document.documentElement.scrollHeight - window.innerHeight,
    };
  });
  assert.ok(asstFit.panelBottom <= asstFit.vh + 2, `mobile assistant panel must fit vertically within viewport without overflow: ${JSON.stringify(asstFit)}`);
  assert.ok(asstFit.composerBottom <= asstFit.vh + 2, `mobile assistant composer must stay visible inside viewport: ${JSON.stringify(asstFit)}`);
  assert.ok(asstFit.panelRight <= asstFit.vw + 2, `mobile assistant panel must fit horizontally: ${JSON.stringify(asstFit)}`);
  assert.ok(asstFit.docOverflowY <= 2, `mobile assistant tab must not force vertical page scroll: ${JSON.stringify(asstFit)}`);
  assert.equal(await ws2.locator('#assistant-provider-select').count(), 0, 'top provider dropdown must be removed');
  assert.equal(await ws2.locator('#assistant-privacy-pill').count(), 0, 'top Zero-PHI badge must be removed');
  assert.equal(await ws2.locator('#assistant-disclaimer').count(), 0, 'bottom disclaimer banner must be removed');
  // On mobile (390px), sidebar starts collapsed as a slide-over drawer; open it to inspect Usage & Settings.
  await ws2.locator('#assistant-sidebar-toggle').click();
  await ws2.locator('#assistant-usage-widget').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-settings-gear').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-sidebar-close').click();

  // Drop-up model & nested thinking level selector next to Send button (localized FR/EN)
  await ws2.locator('#assistant-model-pill').click();
  await ws2.locator('#assistant-model-popover').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-model-popover [data-model-id="DeepSeek-V4.1-Flash-1214"]').click();
  await ws2.locator('#assistant-model-popover').waitFor({ state: 'hidden' });
  await ws2.locator('#assistant-model-pill').click();
  await ws2.locator('#assistant-thinking-trigger').click();
  await ws2.locator('#assistant-thinking-submenu [data-thinking-id="high"]').click();
  assert.match(await ws2.locator('#assistant-model-pill').innerText(), /DeepSeek-V4\.1/i);
  assert.match(await ws2.locator('#assistant-model-pill').innerText(), /Approfondi|Deep/i);

  // Compact + upload button displays '+' cleanly and fits within compact circular bounds
  const uploadBtn = ws2.locator('#assistant-upload-btn');
  assert.equal((await uploadBtn.innerText()).trim(), '+');
  const uploadBox = await uploadBtn.boundingBox();
  assert.ok(uploadBox && uploadBox.width <= 36 && uploadBox.height <= 36, `+ button must stay compact, got ${JSON.stringify(uploadBox)}`);

  // Upload a local RAG file via the circular + input and verify its removable chip appears
  await ws2.locator('#assistant-file-input').setInputFiles({
    name: 'guide-local.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Protocole local pharmacie : suivi tension artérielle à J+14.'),
  });
  await ws2.locator('#assistant-rag-chips .assistant-rag-chip').first().waitFor({ state: 'visible' });

  // Link session to an existing patient/consultation record — verify zero overlap & zero [P-xx] leak
  await ws2.locator('#assistant-link-trigger').click();
  await ws2.locator('#assistant-link-popover').waitFor({ state: 'visible' });
  const linkItems = ws2.locator('#assistant-link-popover .assistant-link-pop-item');
  const linkCount = await linkItems.count();
  assert.ok(linkCount >= 1);
  if (linkCount >= 2) {
    const b1 = await linkItems.nth(0).boundingBox();
    const b2 = await linkItems.nth(1).boundingBox();
    assert.ok(b1 && b2 && b2.y >= b1.y + b1.height - 1, `link popover items must not overlap: ${JSON.stringify([b1, b2])}`);
  }
  assert.equal((await ws2.locator('#assistant-link-popover').innerText()).includes('[P-'), false, 'local link popover must never show [P-xx] tokens');
  await linkItems.first().click();
  await ws2.locator('#assistant-linked-pill').waitFor({ state: 'visible' });

  // Usage widget opens in-tab T3-inspired analytics overlay (does NOT redirect to Settings),
  // supports Cost / Tokens / Limits tabs + pure-SVG chart, and closes cleanly.
  await ws2.locator('#assistant-sidebar-toggle').click();
  await ws2.locator('#assistant-usage-open-btn').click();
  await ws2.locator('#assistant-usage-analytics').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-usage-analytics .assistant-usage-chart-svg').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-usage-analytics [data-usage-tab="tokens"]').click();
  await ws2.locator('#assistant-usage-analytics .assistant-usage-chart-svg').waitFor({ state: 'visible' });
  await ws2.locator('#assistant-usage-analytics [data-usage-tab="limits"]').click();
  await ws2.locator('#assistant-usage-analytics .assistant-limit-card').first().waitFor({ state: 'visible' });
  await ws2.locator('#assistant-usage-close-btn').click();
  await ws2.locator('#assistant-usage-overlay').waitFor({ state: 'hidden' });

  // Send prompt -> verify sender-free user bubble & borderless assistant response -> test info & branch actions
  await ws2.locator('#assistant-composer-input').fill('Résume mes suivis en retard et aujourd’hui');
  await ws2.locator('#assistant-send-btn').click();
  const assistantMsg = ws2.locator('#assistant-messages .assistant-msg.is-assistant').last();
  await assistantMsg.locator('.assistant-md').waitFor({ state: 'visible' });
  await assistantMsg.locator('[data-msg-action="info"]').click();
  await assistantMsg.locator('.assistant-msg-info-pop').waitFor({ state: 'visible' });
  await assistantMsg.locator('[data-msg-action="branch"]').click();
  assert.ok((await ws2.locator('#assistant-sessions-list .assistant-session-item').count()) >= 2, 'branching must create a new session');

  await remoteCtx.close();
  await ws1Ctx.close();
  await ws2Ctx.close();
  assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join(' | ')}`);
  assert.deepEqual(consoleErrors, [], `unexpected console errors: ${consoleErrors.join(' | ')}`);
  console.log('PASS vault-sync-browser: direct /formulaire, URL QR scan -> /inscription & /connexion -> /tableau, poster PSV1:, LAN kiosk, multi-tab sync & backup');
} finally {
  await browser.close();
  await srv.close();
  await fs.rm(dir, { recursive: true, force: true });
}
