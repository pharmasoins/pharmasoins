// S1/S2 founder redesign checks. Fictional data only. With LOCAL_PREVIEW_ORIGIN unset this
// self-hosts the Pages build and proxies the handoff API to the consultation test worker, so CI
// needs no separately running preview.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { buildPages, CSP } from '../scripts/build-pages.mjs';
import { consultationWorker, origin as workerOrigin } from './helpers/consultation-handoff.mjs';

const pages = ['/', '/patient', '/formulaire', '/documents', '/remise', '/demandes', '/professionnel',
  '/inscription', '/connexion', '/tableau', '/conditions'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};

let server;
let runner;
let tempDir;
let origin = process.env.LOCAL_PREVIEW_ORIGIN;

if (!origin) {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'redesign-browser-'));
  const outDir = path.join(tempDir, 'dist');
  buildPages({ outDir });
  runner = await consultationWorker();
  server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/relay/v1/client-config') {
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
        return res.end(JSON.stringify({ ok: true, pharmacyIntake: false, synthetic: false }));
      }
      if (url.pathname.startsWith('/relay/v1/handoff/')) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;
        // The worker requires its canonical https origin; the self-hosted preview serves 127.0.0.1.
        const upstream = new Request(workerOrigin + url.pathname + url.search, {
          method: req.method, headers: { ...req.headers, origin: workerOrigin }, body,
        });
        const result = await runner.proxy(upstream);
        const headers = {};
        for (const [name, value] of result.headers) if (name !== 'set-cookie') headers[name] = value;
        const cookies = result.headers.getSetCookie?.() ?? [];
        if (cookies.length) headers['set-cookie'] = cookies;
        res.writeHead(result.status, headers);
        return res.end(Buffer.from(await result.arrayBuffer()));
      }
      let file = decodeURIComponent(url.pathname);
      if (file === '/') file = '/index.html';
      if (!path.posix.extname(file)) file += '.html';
      const target = path.resolve(outDir, '.' + file);
      if (!target.startsWith(outDir + path.sep)) { res.writeHead(404); return res.end(); }
      const body = await fs.readFile(target);
      res.writeHead(200, {
        'content-type': TYPES[path.extname(target)] ?? 'application/octet-stream',
        'content-security-policy': CSP,
        'x-content-type-options': 'nosniff',
        'cache-control': path.extname(target) === '.html' ? 'no-store' : 'no-cache',
      });
      res.end(body);
    } catch {
      if (!res.headersSent) res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
}

const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];

try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`${width}: ${error.message}`));
    for (const path of pages) {
      await page.goto(origin + path);
      await page.waitForLoadState('domcontentloaded');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `${path} overflows at ${width}px by ${overflow}px`);
      if (path === '/') assert.equal(await page.locator('header nav a[href="/agent.html"]').count(), 0);
      if (path === '/formulaire') await page.locator('#public-reason').waitFor();
      const toggle = page.locator('#theme-toggle');
      assert.equal(await toggle.count(), 1, `${path} has one theme toggle at ${width}px`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light',
        `${path} applies the light default before paint at ${width}px`);
    }
    await context.close();
  }

  // Patient: consultation-first copy, one primary action, 911/811 below the buttons and in view.
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`patient: ${error.message}`));
    await page.goto(origin + '/patient');
    assert.equal(await page.locator('h1').innerText(), 'Préparez votre consultation.');
    assert.equal(await page.locator('a.button').innerText(), 'Remplir le formulaire');
    assert.doesNotMatch(await page.locator('body').innerText(), /joindre votre pharmacie|annuaire/i);
    const cta = await page.locator('.cta-row').boundingBox();
    const safety = await page.locator('.safety').boundingBox();
    const steps = await page.locator('.flow-steps').boundingBox();
    assert.ok(safety.y >= cta.y && safety.y < steps.y, 'safety sits below the buttons and before the steps');
    assert.ok(safety.y + safety.height <= viewport.height, `safety fits the first viewport at ${viewport.width}px`);
    assert.equal(await page.locator('.safety a[href="tel:911"]').count(), 1);
    assert.equal(await page.locator('.safety a[href="tel:811"]').count(), 1);
    assert.ok(parseFloat(await page.locator('.safety').evaluate((node) => getComputedStyle(node).fontSize)) >= 14,
      `safety text stays at least 14px at ${viewport.width}px`);
    // 200 % zoom: the CSS viewport halves; the 390 px phone must still show the safety line first.
    if (viewport.width === 390) {
      await page.setViewportSize({ width: Math.floor(viewport.width / 2), height: Math.floor(viewport.height / 2) });
      const zoomSafety = await page.locator('.safety').boundingBox();
      assert.ok(zoomSafety.y + zoomSafety.height <= Math.floor(viewport.height / 2),
        `safety fits the first viewport at 200% zoom (${viewport.width}px)`);
    }
    await context.close();
  }

  // 200 % zoom desktop: the 911/811 line must fit a 720x450 CSS viewport.
  {
    const context = await browser.newContext({ viewport: { width: 720, height: 450 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`patient 720x450: ${error.message}`));
    await page.goto(origin + '/patient');
    const safety = await page.locator('.safety').boundingBox();
    assert.ok(safety.y + safety.height <= 450, `safety fits 720x450 (bottom ${Math.round(safety.y + safety.height)})`);
    await context.close();
  }

  // Patient: accessible text-size toggle enlarges the root scale and restores it, and the
  // barcode/workspace vocabulary replaces the old local-encrypted-vault wording.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`patient a11y: ${error.message}`));
    await page.goto(origin + '/patient');
    const patientText = await page.locator('body').innerText();
    assert.match(patientText, /code-barres/i);
    assert.doesNotMatch(patientText, /espace chiffré local/i);
    const a11yToggle = page.locator('#a11y-text-toggle');
    await a11yToggle.click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.textScale), 'large');
    assert.equal(await a11yToggle.getAttribute('aria-pressed'), 'true');
    await a11yToggle.click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.textScale ?? ''), '');
    assert.equal(await a11yToggle.getAttribute('aria-pressed'), 'false');
    await context.close();
  }

  // Documents: exact H1, three cards, ten reachable privacy items, theme survives OS dark mode.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`documents: ${error.message}`));
    await page.goto(origin + '/documents');
    assert.equal(await page.locator('h1').innerText(), 'Préparer sa consultation. Comprendre ses références.');
    assert.equal(await page.locator('.doc-card').count(), 3);
    assert.equal(await page.locator('#confidentialite h3').count() >= 13, true);
    assert.equal(await page.locator('#inscription-telephone').count(), 1);
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light',
      'the light default overrides OS dark mode');
    const lightSurface = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ps-surface').trim());
    await page.locator('#theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    const darkSurface = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ps-surface').trim());
    assert.notEqual(darkSurface, lightSurface, 'toggling to dark changes the surface palette');
    await page.locator('#theme-toggle').click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ps-surface').trim()), lightSurface,
      'toggling back restores the light palette');
    const realData = await page.locator('#confidentialite').innerText();
    assert.match(realData, /Aucune donnée patient réelle/);
    await context.close();
  }

  // Intake: one safety line, progressbar, clickable completed step, two consents and final CTA.
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`intake ${width}: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=fr');
    await page.locator('#public-reason').waitFor();
    assert.equal(await page.locator('h1#form-title').innerText(), 'Demande de consultation');
    assert.equal(await page.locator('#non-urgent-notice').count(), 0);
    assert.equal(await page.locator('#form-safety').count(), 0);
    assert.equal(await page.locator('#validation-notice').count(), 0);
    assert.match(await page.locator('#consultation-intro').innerText(), /Remplissez le formulaire et remettez-le à votre pharmacien\./);
    // One integrated progress bar: badge plus five labelled step nodes.
    const progress = page.locator('#step-count');
    assert.equal(await progress.getAttribute('role'), 'progressbar');
    assert.equal(await progress.getAttribute('aria-valuenow'), '1');
    assert.equal(await progress.innerText(), '1/5');
    assert.match(await progress.getAttribute('aria-valuetext'), /^1\/5 — Raison$/);
    assert.equal(await page.locator('#progress-fill').evaluate((node) => node.style.width), '20%');
    assert.equal(await page.locator('#form-progress-list .step-dot').count(), 5);
    assert.deepEqual(await page.locator('#form-progress-list .step-label').allInnerTexts(),
      ['Raison', 'Questions', 'Santé', 'Identité', 'Révision']);
    if (width === 390) {
      const stack = await page.locator('#form-progress').boundingBox();
      assert.ok(stack.height <= 76, `mobile progress bar is compact (${Math.round(stack.height)}px)`);
      assert.ok(stack.width <= 390, `mobile progress bar fits the viewport (${Math.round(stack.width)}px)`);
      const overflow = await page.evaluate(() => document.querySelector('#form-progress').scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `progress bar does not overflow at 390px (${overflow}px)`);
    }
    assert.equal(await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName), 'BODY',
      'initial render does not focus a form heading');
    assert.equal(await page.locator('#theme-toggle').count(), 1);
    assert.equal(await page.locator('#lang').count(), 1);

    // Step 0: the heading is announced but visually hidden; exactly four clinical categories, no clutter.
    assert.equal(await page.locator('#stage-0-title').getAttribute('class'), 'sr-only');
    assert.equal(await page.locator('#stage-0-title').innerText(), 'Raison de la consultation');
    assert.equal(await page.locator('#intent-field').isHidden(), true);
    assert.equal(await page.locator('#public-intent').count(), 0);
    assert.equal(await page.locator('#intake-category-cards .category-card').count(), 4);
    assert.deepEqual(await page.locator('#intake-category-cards .category-card-title').allInnerTexts(),
      ['Consultation', 'Nouveau dossier', 'Santé voyage', 'Contraception orale d’urgence']);
    // The four categories render as a balanced 2x2 grid with no horizontal scroll at either width.
    const categoryBoxes = await page.locator('#intake-category-cards .category-card').evaluateAll((nodes) =>
      nodes.map((node) => {
        const rect = node.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, right: rect.right };
      }));
    assert.equal(categoryBoxes.length, 4);
    assert.ok(Math.abs(categoryBoxes[0].y - categoryBoxes[1].y) <= 1, `cards 1-2 share a row at ${width}px`);
    assert.ok(Math.abs(categoryBoxes[2].y - categoryBoxes[3].y) <= 1, `cards 3-4 share a row at ${width}px`);
    assert.ok(categoryBoxes[2].y > categoryBoxes[0].y && categoryBoxes[3].y > categoryBoxes[1].y,
      `cards 3-4 sit on the second row at ${width}px`);
    assert.ok(Math.abs(categoryBoxes[0].x - categoryBoxes[2].x) <= 1, `cards 1-3 share a column at ${width}px`);
    assert.ok(Math.abs(categoryBoxes[1].x - categoryBoxes[3].x) <= 1, `cards 2-4 share a column at ${width}px`);
    assert.ok(categoryBoxes.every((box) => box.width > 0 && box.right <= width),
      `all category cards fit ${width}px without horizontal overflow`);
    const categoryOverflow = await page.locator('#intake-category-cards')
      .evaluate((node) => node.scrollWidth - node.clientWidth);
    assert.ok(categoryOverflow <= 1, `category grid overflows by ${categoryOverflow}px at ${width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0,
      `page has no horizontal overflow at ${width}px`);
    assert.doesNotMatch(await page.locator('#view-form').innerText(), /Vaccination|renouvellement|avant le départ/i);
    assert.equal(await page.locator('.category-card[data-category="consultation"]').getAttribute('aria-checked'), 'true');

    // COU needs no typed reason: the reason field and assist toolbar disappear and Continue works.
    await page.locator('.category-card[data-category="cou"]').click();
    assert.equal(await page.locator('.category-card[data-category="cou"]').getAttribute('aria-checked'), 'true');
    assert.equal(await page.locator('#public-reason').isHidden(), true);
    assert.equal(await page.locator('.intake-assist-bar').isHidden(), true);
    await page.locator('#stage-next').click();
    await page.locator('#stage-1').waitFor();
    await page.locator('#stage-back').click();
    await page.locator('#stage-0').waitFor();
    await page.locator('.category-card[data-category="consultation"]').click();
    assert.equal(await page.locator('#public-reason').isVisible(), true);
    assert.equal(await page.locator('.intake-assist-bar').isVisible(), true);

    await page.locator('#public-reason').fill('Motif synthétique');
    // The draft notice is concise and never nags about a missing RAMQ number.
    await page.locator('#draft-notice').waitFor();
    assert.equal(await page.locator('#draft-notice').innerText(), 'Vos réponses restent dans votre navigateur.');
    assert.doesNotMatch(await page.locator('#draft-notice').innerText(), /RAMQ/);
    assert.equal(await page.locator('#clear-draft').isVisible(), true);

    // Cancel keeps every answer and the current step.
    await page.locator('#clear-draft').click();
    assert.equal(await page.locator('#clear-confirm-dialog').evaluate((node) => node.open), true);
    assert.equal(await page.locator('#clear-confirm-cancel').innerText(), 'Annuler');
    await page.locator('#clear-confirm-cancel').click();
    assert.equal(await page.locator('#clear-confirm-dialog').evaluate((node) => node.open), false);
    assert.equal(await page.locator('#public-reason').inputValue(), 'Motif synthétique');
    assert.equal(await page.locator('#stage-0').isVisible(), true);
    await page.locator('#stage-next').click();
    await page.locator('#stage-1').waitFor();
    assert.equal(await page.locator('#public-preferences').count(), 0);
    assert.equal(await page.locator('#public-clsc').count(), 0);
    assert.equal(await page.locator('#public-support').count(), 0);
    await page.locator('#intake-classic-symptoms summary').click();
    assert.equal(await page.locator('#public-productRecommendedBy').isVisible(), false);
    await page.locator('#public-product').fill('Acétaminophène');
    assert.equal(await page.locator('#public-productRecommendedBy').isVisible(), true);
    await page.locator('#stage-next').click();
    await page.locator('#stage-2').waitFor();
    // Allergies and intolerances start unselected until the patient chooses Non or Oui.
    const intoleranceNone = page.locator('#private-intolerances-choice button[data-value="none"]');
    const intoleranceYes = page.locator('#private-intolerances-choice button[data-value="yes"]');
    assert.equal(await intoleranceNone.getAttribute('aria-pressed'), 'false');
    assert.equal(await intoleranceYes.getAttribute('aria-pressed'), 'false');
    assert.equal(await intoleranceNone.innerText(), 'Non');
    await intoleranceNone.click();
    assert.equal(await intoleranceNone.getAttribute('aria-pressed'), 'true');
    const weightBox = await page.locator('#private-weightKg').boundingBox();
    const heightBox = await page.locator('#private-heightCm').boundingBox();
    assert.ok(weightBox.width <= 220, `weight input is compact (${Math.round(weightBox.width)}px)`);
    assert.ok(heightBox.width <= 220, `height input is compact (${Math.round(heightBox.width)}px)`);
    await page.locator('#private-intolerances-choice button[data-value="yes"]').click();
    assert.equal(await page.locator('#private-intolerances').isVisible(), true);
    await page.locator('#private-intolerances').fill('Intolérance synthétique');
    await intoleranceNone.click();
    assert.equal(await page.locator('#private-intolerances').isVisible(), false);
    assert.equal(await intoleranceNone.getAttribute('aria-pressed'), 'true');
    await page.locator('#stage-next').click();
    await page.locator('#stage-3').waitFor();
    await page.locator('#stage-back').click();
    await page.locator('#stage-2').waitFor();
    assert.equal(await intoleranceNone.getAttribute('aria-pressed'), 'true');
    // "Non à tout" answers every habit question in one click with explicit selected pills.
    await page.locator('#intake-habits-none-all').click();
    for (const key of ['smoking', 'alcohol', 'otherPharmacy', 'medsChanged', 'otcNatural']) {
      const pill = page.locator(`#public-${key} button[data-value="no"]`);
      assert.equal(await pill.getAttribute('aria-pressed'), 'true', `${key} selects Non`);
    }
    await page.locator('#stage-next').click();
    await page.locator('#stage-3').waitFor();
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#private-phone').fill('5145550199');
    await page.locator('#private-ramq').fill('ABCD95031500');
    // Explicit sex is never auto-selected from RAMQ; it is a pill group, not a select.
    assert.equal(await page.locator('#private-sex').evaluate((el) => el.value), '');
    assert.equal(await page.locator('#private-sex').getAttribute('class'), 'toggle-group sex-toggle-group');
    assert.deepEqual(await page.locator('#private-sex .toggle-pill').allInnerTexts(), ['F', 'M', 'Autre']);
    for (const value of ['female', 'male', 'other']) {
      assert.equal(await page.locator(`#private-sex button[data-value="${value}"]`).getAttribute('aria-pressed'), 'false',
        `sex ${value} starts unselected`);
    }
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#private-sex-error').isVisible(), true);
    await page.locator('#private-sex button[data-value="male"]').click();
    assert.equal(await page.locator('#private-sex button[data-value="male"]').getAttribute('aria-pressed'), 'true');
    await page.locator('#private-email').fill('invented@example.invalid');
    await page.locator('#stage-next').click();
    await page.locator('#stage-review').waitFor();
    assert.equal(await page.locator('#stage-review-title').innerText(), 'Révision');
    assert.equal(await page.locator('#step-count').getAttribute('aria-valuenow'), '5');
    assert.equal(await page.locator('#step-count').innerText(), '5/5');
    const summaryText = await page.locator('#review-summary').innerText();
    assert.doesNotMatch(summaryText, /ABCD95031500/);
    assert.match(summaryText, /ABCD •••• 1500/);
    assert.equal(new URL(page.url()).searchParams.has('ramq'), false);

    // Every review row carries an icon-only inline editor: no visible "Modifier" label.
    assert.ok(await page.locator('.review-edit-btn').count() > 0);
    for (const button of await page.locator('.review-edit-btn').all()) {
      assert.equal((await button.innerText()).trim(), '');
      assert.equal(await button.locator('svg').count(), 1);
    }
    const reviewUrl = page.url();
    await page.locator('.review-edit-btn[data-edit-id="motif"]').click();
    assert.equal(await page.locator('.review-inline-editor').isVisible(), true);
    assert.equal(await page.locator('#stage-review').isVisible(), true);
    assert.equal(await page.locator('#stage-0').isVisible(), false);
    assert.equal(await page.locator('#step-count').innerText(), '5/5');
    assert.equal(page.url(), reviewUrl);
    await page.locator('.review-inline-editor input, .review-inline-editor textarea').first().fill('Motif corrigé');
    assert.equal(await page.locator('.review-inline-save').innerText(), '✓');
    await page.locator('.review-inline-save').click();
    assert.equal(await page.locator('.review-inline-editor').count(), 0);
    assert.match(await page.locator('#review-summary').innerText(), /Motif corrigé/);
    assert.equal(await page.locator('#stage-review').isVisible(), true);
    await page.locator('.review-edit-btn[data-edit-id="firstName"]').click();
    await page.locator('.review-inline-editor input').fill('Intrus');
    assert.equal(await page.locator('.review-inline-cancel').innerText(), '✕');
    await page.locator('.review-inline-cancel').click();
    assert.equal(await page.locator('.review-inline-editor').count(), 0);
    assert.doesNotMatch(await page.locator('#review-summary').innerText(), /Intrus/);
    assert.match(await page.locator('#review-summary').innerText(), /Camille/);

    // A visited step is a button that jumps back without losing answers, and Terminer jumps back to review.
    const back = page.locator('#form-progress li[data-done="true"] button').first();
    assert.match(await back.getAttribute('aria-label'), /Raison/);
    await back.click();
    assert.equal(await page.locator('#public-reason').inputValue(), 'Motif corrigé');
    assert.equal(await page.locator('#stage-0').isVisible(), true);
    assert.equal(await page.locator('#step-count').getAttribute('aria-valuenow'), '1');
    assert.equal(await page.locator('#step-count').innerText(), '1/5');
    assert.equal(await page.locator('#stage-finish').isVisible(), true);
    await page.locator('#stage-finish').click();
    await page.locator('#stage-review').waitFor();

    // When no pharmacy accepts callbacks yet, #handoff-callback-btn stays cleanly hidden
    // and the primary button uses copy.create until the single consent is checked.
    assert.equal(await page.locator('#storage-consent').isChecked(), false);
    assert.equal(await page.locator('#share-consent').count(), 0);
    assert.equal(await page.locator('#visit-toggle').count(), 0);
    assert.equal(await page.locator('#storage-label').innerText(),
      'Je confirme que ces renseignements sont exacts et j’accepte de les transmettre de façon encryptée à la pharmacie de mon choix.');
    assert.equal(await page.locator('#handoff-submit').innerText(), 'Finaliser mon formulaire');
    assert.equal(await page.locator('#handoff-callback-btn').isVisible(), false);
    assert.equal(await page.locator('#callback-picker').isVisible(), false);
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    await page.locator('#storage-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    await page.locator('#patient-privacy-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), false);
    await page.locator('#storage-consent').uncheck();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    await page.locator('#storage-consent').check();

    // Submit on site and verify the decluttered QR receipt.
    const [receipt] = await Promise.all([
      page.waitForResponse((response) => response.url().endsWith('/handoff/requests')),
      page.locator('#handoff-submit').click(),
    ]);
    assert.equal(receipt.status(), 201);
    await page.locator('#view-handoff').waitFor();
    await page.locator('#handoff-link').waitFor();
    assert.equal((await page.locator('#handoff-email-send').innerText()).trim(), 'M’envoyer le formulaire par courriel');
    for (const id of ['handoff-qr-notice', 'handoff-code-notice', 'open-receipt-followup', 'receipt-home']) {
      assert.equal(await page.locator(`#${id}`).count(), 0, id);
    }
    assert.equal(await page.locator('#handoff-link-label').isVisible(), true);
    assert.equal((await page.locator('#handoff-link-label').textContent()).trim(), 'Lien pour accéder à votre formulaire :');
    const labelBox = await page.locator('#handoff-link-label').boundingBox();
    const linkBox = await page.locator('#handoff-link').boundingBox();
    assert.ok(labelBox.y < linkBox.y, 'the link label sits above the link');
    assert.match(await page.locator('#handoff-link').getAttribute('href'), /^https:\/\/pharmasoins\.ca\/remise#r=[a-f0-9]{64}$/);
    assert.equal(await page.locator('#receipt-patient-actions').isVisible(), true);
    assert.equal(await page.locator('#receipt-patient-actions').getAttribute('class'), 'receipt-secondary-links');
    assert.match(await page.locator('#receipt-edit').getAttribute('href'), /^\/formulaire\?modifier=[a-f0-9]{64}$/);
    assert.match(await page.locator('#receipt-view').getAttribute('href'), /^\/remise#case=[a-f0-9]{64}$/);
    assert.equal(await page.locator('#receipt-requests').getAttribute('href'), '/demandes?lang=fr');
    // The QR canvas keeps the centred Pharmasoins emblem.
    const emblem = await page.locator('#handoff-qr').evaluate((canvas) => {
      const ctx = canvas.getContext('2d');
      const { width, height } = canvas;
      const data = ctx.getImageData(0, 0, width, height).data;
      const pixel = (x, y) => { const i = (y * width + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
      const center = pixel(Math.floor(width / 2), Math.floor(height / 2));
      let brandPixels = 0;
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        const [r, g, b] = pixel(x, y);
        if (r > 10 && r < 245 && g > 10 && g < 245 && Math.max(r, g, b) - Math.min(r, g, b) > 12) brandPixels += 1;
      }
      return { center, brandPixels, width, height };
    });
    assert.ok(emblem.width > 0 && emblem.height > 0);
    assert.ok(emblem.center[0] > 240 && emblem.center[1] > 240 && emblem.center[2] > 240,
      'the QR centre carries the white cross');
    assert.ok(emblem.brandPixels > 50, `the QR centre badge is brand coloured (${emblem.brandPixels} px)`);
    await context.close();
  }

  // Phase 2: "Nouveau dossier" is a fourth category with a fixed, locally authored 8-question
  // collecte template. It hides the free-text reason and must fit desktop and mobile without overflow.
  for (const width of [1440, 390]) {
    for (const locale of ['fr', 'en']) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      page.on('pageerror', (error) => errors.push(`new-file ${locale} ${width}: ${error.message}`));
      await page.goto(`${origin}/formulaire?lang=${locale}`);
      await page.locator('#public-reason').waitFor();
      assert.equal(await page.locator('#intake-category-cards .category-card').count(), 4);
      const card = page.locator('.category-card[data-category="nouveau-dossier"]');
      assert.equal(await card.getAttribute('aria-checked'), 'false');
      assert.equal(await card.locator('.category-card-title').innerText(),
        locale === 'fr' ? 'Nouveau dossier' : 'New patient file');
      await card.click();
      assert.equal(await card.getAttribute('aria-checked'), 'true');
      assert.equal(await page.locator('#public-reason').isHidden(), true);
      assert.equal(await page.locator('.intake-assist-bar').isHidden(), true);
      await page.locator('#stage-next').click();
      await page.locator('#stage-1').waitFor();
      await page.waitForFunction(() =>
        document.querySelectorAll('#ai-questions-host .ai-question-card').length === 8);
      const cards = page.locator('#ai-questions-host .ai-question-card');
      assert.equal(await cards.count(), 8);
      // Only the red-flag question keeps a group tag; repeating "Contexte" on seven cards is gone.
      assert.equal(await page.locator('#ai-questions-host .ai-question-group-tag').count(), 1);
      assert.equal(await page.locator('#ai-questions-host .ai-question-group-tag.is-redflag').count(), 1);
      assert.equal(await page.locator('#ai-questions-host .ai-question-card[data-question-id="nd_recent_hospital"] .ai-question-group-tag').count(), 1);
      assert.equal(await page.locator('#ai-questions-host .ai-question-card[data-question-id="nd_conditions"] .ai-question-group-tag').count(), 0);
      const labels = await page.locator('#ai-questions-host .ai-question-label').allInnerTexts();
      assert.equal(labels.length, 8);
      assert.ok(labels.every((text) => text.trim().length > 8 && !/undefined|null/.test(text)),
        `${locale} labels are all present: ${JSON.stringify(labels)}`);
      const prevPharmacyLabel = await page.locator('#ai-questions-host .ai-question-card[data-question-id="nd_prev_pharmacy"] .ai-question-label').innerText();
      assert.match(prevPharmacyLabel, locale === 'fr' ? /Téléphone de votre ancienne pharmacie/i : /phone number/i,
        `${locale} previous pharmacy prompt asks for a phone number`);
      const hospitalLabel = await page.locator('#ai-questions-host .ai-question-card[data-question-id="nd_recent_hospital"] .ai-question-label').innerText();
      assert.doesNotMatch(hospitalLabel, /médicaments ont-ils changé|medications changed/i,
        `${locale} hospital question must not merge the medication-change prompt`);
      assert.match(hospitalLabel, locale === 'fr' ? /hospitalisé|urgence/i : /hospitalized|ER/i);
      const expected = locale === 'fr'
        ? [/maladie chronique/i, /médicaments prenez-vous chaque jour/i,
          /ancienne pharmacie/i, /médecin de famille|clinique/i, /organiser vos médicaments/i,
          /hospitalisé|urgence/i, /ramasser vos médicaments|faire livrer/i, /questions/i]
        : [/chronic condition/i, /medications do you take every day/i, /previous pharmacy/i,
          /family doctor|clinic/i, /organize your medications/i, /hospitalized|ER/i,
          /pick up your medications|delivered/i, /questions/i];
      expected.forEach((pattern, index) =>
        assert.match(labels[index], pattern, `${locale} collecte question ${index + 1}`));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `nouveau-dossier overflows at ${width}px by ${overflow}px`);
      const hostOverflow = await page.locator('#ai-questions-host')
        .evaluate((node) => node.scrollWidth - node.clientWidth);
      assert.ok(hostOverflow <= 1, `collecte template overflows its host at ${width}px by ${hostOverflow}px`);
      await context.close();
    }
  }

  // Confirming "Effacer la demande" clears every stored answer and returns to step 1.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`clear: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=fr');
    await page.locator('#public-reason').waitFor();
    await page.locator('#public-reason').fill('À effacer');
    await page.locator('#draft-notice').waitFor();
    await page.locator('#clear-draft').click();
    assert.equal(await page.locator('#clear-confirm-dialog').evaluate((node) => node.open), true);
    assert.match(await page.locator('#clear-confirm-title').innerText(), /Effacer la demande/);
    await page.locator('#clear-confirm-ok').click();
    assert.equal(await page.locator('#clear-confirm-dialog').evaluate((node) => node.open), false);
    assert.equal(await page.locator('#stage-0').isVisible(), true);
    assert.equal(await page.locator('#public-reason').inputValue(), '');
    assert.equal(await page.locator('#step-count').innerText(), '1/5');
    assert.equal(await page.evaluate(() => localStorage.getItem('ps_consultation_draft_v1')), null);
    await context.close();
  }

  // English locale must not keep French skip/theme/progress labels.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`intake en: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=en');
    await page.locator('#public-reason').waitFor();
    assert.equal((await page.locator('.skip').innerText()).trim(), 'Skip to content');
    const themeToggle = page.locator('#theme-toggle');
    assert.equal(await themeToggle.getAttribute('aria-label'), 'Theme : Dark');
    assert.equal(await themeToggle.getAttribute('aria-pressed'), 'false');
    await themeToggle.click();
    assert.equal(await themeToggle.getAttribute('aria-label'), 'Theme : Light');
    assert.equal(await themeToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#form-progress-list').getAttribute('aria-label'), 'Form steps');
    assert.deepEqual(await page.locator('#form-progress-list .step-label').allInnerTexts(),
      ['Reason', 'Questions', 'Health', 'Identity', 'Review']);
    assert.doesNotMatch(await page.locator('header').innerText(), /Thème|Passer au mode|Comme mon appareil/);
    assert.equal(await page.locator('#non-urgent-notice').count(), 0);
    await context.close();
  }

  // Identity edge cases: required name/phone, ambiguous century confirmation, mask and no-card branch.
  async function gotoIdentityStep(page) {
    await page.locator('#public-reason').waitFor();
    await page.locator('#public-reason').fill('Motif test identité');
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#private-firstName').waitFor();
  }
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`identity: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=fr');
    await gotoIdentityStep(page);
    assert.equal(await page.locator('#private-ramq').getAttribute('aria-describedby'), 'private-ramq-error');
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#private-firstName-error').innerText(), 'Indiquez votre nom.');
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#private-phone-error').innerText(), 'Indiquez votre numéro de téléphone.');
    assert.equal(await page.locator('#private-phone').getAttribute('aria-invalid'), 'true');
    assert.equal(await page.locator('#private-phone').evaluate((el) => el.closest('.field')?.classList.contains('field-invalid') ?? false), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'private-phone');
    await page.locator('#private-phone').fill('5145550199');
    assert.equal(await page.locator('#private-phone').inputValue(), '(514) 555-0199');
    await page.locator('#private-ramq').fill('ABCD00001500');
    assert.equal(await page.locator('#private-ramq-error').innerText(), 'Vérifiez votre numéro RAMQ.');
    assert.doesNotMatch(await page.locator('#private-ramq-error').innerText(), /0000/);
    await page.locator('#private-ramq').fill('ABCD20011500');
    await page.waitForSelector('#private-ramq-century .row button');
    assert.equal(await page.locator('#private-ramq-century .row button').count(), 2);
    assert.equal(await page.locator('#private-ramq-century .row').getAttribute('role'), 'group');
    assert.match(await page.locator('#private-ramq-century').innerText(), /Deux dates sont possibles avec ce numéro/);
    await page.locator('#private-ramq-century .row button').first().click();
    assert.equal(await page.locator('#private-dateOfBirth').inputValue(), '1920-01-15');
    assert.equal(await page.locator('#private-ramq').inputValue(), 'ABCD 2001 1500');
    await page.locator('#private-sex button[data-value="female"]').click();
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#stage-review').isVisible(), true);
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`no-card: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=fr');
    await gotoIdentityStep(page);
    await page.locator('#private-noRamq').check();
    assert.equal(await page.locator('#private-ramq').isHidden(), true);
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#private-phone').fill('5145550199');
    await page.locator('#stage-next').click();
    for (const id of ['private-sex', 'private-dateOfBirth', 'private-address', 'private-postalCode']) {
      assert.equal(await page.locator(`#${id}-error`).isVisible(), true, id);
    }
    await page.locator('#private-sex button[data-value="female"]').click();
    await page.locator('#private-dateOfBirth').fill('1985-03-12');
    await page.locator('#private-address').fill('1 rue Fictive');
    await page.locator('#private-postalCode').fill('H1A1A1');
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#stage-review').isVisible(), true);
    await context.close();
  }

  // Invalid markers/dates keep the RAMQ error on Continue; editing to an ambiguous number clears old DOB.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`invalid-ramq: ${error.message}`));
    await page.goto(origin + '/formulaire?lang=fr');
    await gotoIdentityStep(page);
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#private-phone').fill('5145550199');
    for (const invalid of ['ABCD00001500', 'ABCD95131500', 'ABCD95033200', 'ABCD95023000']) {
      await page.locator('#private-ramq').fill(invalid);
      await page.locator('#stage-next').click();
      assert.equal(await page.locator('#private-ramq-error').innerText(), 'Vérifiez votre numéro RAMQ.', invalid);
      assert.doesNotMatch(await page.locator('#private-ramq-error').innerText(), /Deux dates/, invalid);
    }
    await page.locator('#private-ramq').fill('ABCD95031500');
    assert.equal(await page.locator('#private-dateOfBirth').inputValue(), '1995-03-15');
    await page.locator('#private-ramq').fill('ABCD20011500');
    assert.equal(await page.locator('#private-dateOfBirth').inputValue(), '');
    await page.locator('#private-sex button[data-value="female"]').click();
    await page.locator('#stage-next').click();
    assert.equal(await page.locator('#private-ramq-error').innerText(), 'Deux dates sont possibles avec ce numéro. Laquelle est la bonne?');
    await context.close();
  }

  // Localized sex labels live on the explicit pill group and its buttons, never guessed from RAMQ.
  for (const [locale, female, male, other] of [
    ['fr', 'Féminin', 'Masculin', 'Autre'],
    ['en', 'Female', 'Male', 'Other'],
    ['zh-Hans', '女性', '男性', '其他'],
  ]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(`sex ${locale}: ${error.message}`));
    await page.goto(`${origin}/formulaire?lang=${locale}`);
    await page.locator('#public-reason').waitFor();
    await page.locator('#public-reason').fill('Symptom check');
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-next').click();
    await page.locator('#private-firstName').waitFor();
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#private-phone').fill('5145550199');
    await page.locator('#private-ramq').fill('ABCD95531500');
    assert.equal(await page.locator('#private-sex').evaluate((el) => el.value), '');
    const sexGroup = page.locator('#private-sex');
    assert.equal(await sexGroup.getAttribute('role'), 'group');
    assert.equal(await sexGroup.getAttribute('class'), 'toggle-group sex-toggle-group');
    assert.ok((await sexGroup.getAttribute('aria-label')).trim().length > 0, 'group carries a localized label');
    assert.equal(await sexGroup.locator('button[data-value="female"]').innerText(), 'F');
    assert.equal(await sexGroup.locator('button[data-value="male"]').innerText(), 'M');
    assert.equal(await sexGroup.locator('button[data-value="other"]').innerText(), other);
    assert.equal(await sexGroup.locator('button[data-value="female"]').getAttribute('aria-label'), female);
    assert.equal(await sexGroup.locator('button[data-value="male"]').getAttribute('aria-label'), male);
    assert.equal(await sexGroup.locator('button[data-value="other"]').getAttribute('aria-label'), other);
    for (const value of ['female', 'male', 'other']) {
      assert.equal(await sexGroup.locator(`button[data-value="${value}"]`).getAttribute('aria-pressed'), 'false');
    }
    await sexGroup.locator('button[data-value="female"]').click();
    assert.equal(await sexGroup.locator('button[data-value="female"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await sexGroup.locator('button[data-value="male"]').getAttribute('aria-pressed'), 'false');
    await context.close();
  }

  assert.deepEqual(errors, []);
  console.log('PASS S1/S2 redesign: pages, themes, patient first viewport, documents and intake flow');
} finally {
  await browser.close();
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  if (runner) await runner.mf.dispose();
  if (tempDir) await fs.rm(tempDir, { recursive: true, force: true });
}
