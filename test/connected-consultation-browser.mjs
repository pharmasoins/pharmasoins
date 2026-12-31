import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';

const origin = process.env.LOCAL_PREVIEW_ORIGIN ?? 'http://127.0.0.1:8788';
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const recoveryBrowser = await firefox.launch();

async function intake(page, firstName, lastName, reason, callback, language = 'fr') {
  await page.goto(`${origin}/formulaire?lang=${language}`);
  await page.locator('#public-reason').waitFor();
  assert.equal(await page.locator('#private-priorFile').count(), 0);
  assert.equal(await page.locator('#non-urgent-notice').count(), 0);
  await page.locator('#stage-next').click();
  assert.equal(await page.locator('#public-reason').getAttribute('aria-invalid'), 'true');
  assert.equal(
    await page.locator('#public-reason-error').innerText(),
    language === 'fr' ? 'Indiquez le motif de la consultation.' : 'Enter the reason for the consultation.',
  );
  await page.locator('#public-reason').fill(reason);
  await page.locator('.category-card[data-category="voyage"]').click();
  for (let stage = 0; stage < 3; stage += 1) await page.locator('#stage-next').click();
  const firstField = page.locator('#private-firstName');
  await firstField.waitFor();
  await page.locator('#stage-next').click();
  assert.equal(await firstField.getAttribute('aria-invalid'), 'true');
  assert.ok((await page.locator('#private-firstName-error').innerText()).trim().length > 0);
  await firstField.fill(firstName);
  await page.locator('#private-lastName').fill(lastName);
  await page.locator('#private-phone').fill('5145550199');
  await page.locator('#private-ramq').fill('ABCD95031500');
  await page.locator('#private-sex button[data-value="female"]').click();
  await page.locator('#private-email').fill('invented@example.invalid');
  await page.locator('#stage-next').click();
  await page.locator('#stage-review').waitFor();
  assert.match(await page.locator('#form-progress').innerText(), language === 'fr' ? /Révision/ : /Review/);
  const summary = await page.locator('#review-summary').innerText();
  if (language === 'fr') {
    for (const label of ['Catégorie clinique', 'Prénom', 'Nom', 'Motif de la consultation']) {
      assert.ok(summary.includes(label), `review summary includes ${label}`);
    }
  }
  const privacy = page.waitForEvent('popup');
  await page.locator('#privacy-link').click();
  const popup = await privacy;
  await popup.waitForLoadState();
  assert.match(await popup.locator('#confidentialite').innerText(), /Formulaire autonome et code QR/);
  assert.match(
    await popup.locator('#confidentialite').innerText(),
    /Accès à la pharmacie par téléphone[\s\S]*Ancien formulaire[\s\S]*Relais chiffré pour les invitations/,
  );
  assert.doesNotMatch(await popup.locator('#confidentialite').innerText(), /données de test/);
  await popup.close();
  assert.match(await page.locator('#review-summary').innerText(), new RegExp(reason));
  assert.match(await page.locator('#storage-label').innerText(), /encryptée|encrypted/i);
  if (callback) {
    await page.locator('#handoff-callback-btn').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#handoff-submit').innerText(), language === 'fr' ? 'Je suis sur place' : 'I am at the pharmacy');
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    assert.equal(await page.locator('#handoff-callback-btn').isDisabled(), true);
    await page.locator('#storage-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    await page.locator('#patient-privacy-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), false);
    assert.equal(await page.locator('#handoff-callback-btn').isDisabled(), false);
    await page.locator('#handoff-callback-btn').click();
    await page.locator('#callback-picker').waitFor({ state: 'visible' });
    const option = page.locator('#callback-pharmacy option').nth(1);
    await option.waitFor({ state: 'attached' });
    assert.equal(await page.locator('#callback-select-label').innerText(), 'Choisir une pharmacie');
    assert.equal(await page.locator('#callback-pharmacy option').first().innerText(), 'Sélectionnez une pharmacie');
    assert.match(await option.innerText(), /Pharmacie du (Centre|Sud) · /);
    assert.equal(await page.locator('#callback-confirm-submit').isVisible(), true);
    assert.equal(await page.locator('#callback-confirm-submit').isDisabled(), true);
    await page.locator('#callback-pharmacy').selectOption(await option.getAttribute('value'));
    assert.equal(await page.locator('#callback-confirm-submit').isDisabled(), false);
    await page.locator('#storage-consent').uncheck();
    assert.equal(await page.locator('#callback-confirm-submit').isDisabled(), true);
    await page.locator('#storage-consent').check();
    await page.locator('#handoff-callback-btn').click();
    await page.locator('#callback-pharmacy').selectOption(await option.getAttribute('value'));
    assert.equal(await page.locator('#callback-confirm-submit').isDisabled(), false);
    await page.locator('#callback-confirm-submit').click();
  } else {
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    assert.equal(await page.locator('#handoff-callback-btn').isVisible(), false);
    assert.equal(await page.locator('#handoff-submit').innerText(), language === 'fr' ? 'Finaliser mon formulaire' : 'Finalize my form');
    await page.locator('#storage-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), true);
    await page.locator('#patient-privacy-consent').check();
    assert.equal(await page.locator('#handoff-submit').isDisabled(), false);
    await page.locator('#handoff-submit').click();
  }
  await page.locator('#handoff-link').waitFor();
  const qr = await page.locator('#handoff-link').getAttribute('href');
  const png = PNG.sync.read(await page.locator('#handoff-qr').screenshot());
  assert.equal(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data, qr);
  assert.equal(new URL(qr).origin, origin);
  await page.locator('#handoff-emergency').waitFor({ state: 'visible' });
  assert.match(await page.locator('#handoff-emergency').innerText(), /911[\s\S]*811/);
  if (callback) {
    assert.match(await page.locator('#callback-receipt').innerText(), /Rappel demandé à Pharmacie du (Centre|Sud)/);
    assert.equal(await page.locator('#callback-unscheduled').innerText(), 'Le rappel reste à planifier.');
    assert.match(await page.locator('#receipt-fallback').innerText(), /code QR/);
  }
  await page.locator('#receipt-view').waitFor();
  const caseHref = await page.locator('#receipt-view').getAttribute('href');
  return { qr, caseHref };
}

async function signIn(page) {
  await page.locator('#connexion-form').waitFor();
  await page.locator('#login-phone').fill('514-111-1111');
  await page.locator('#login-submit').click();
  await page.waitForURL((url) => url.pathname === '/tableau');
  await page.locator('#dashboard').waitFor();
}

try {
  for (const width of [1440, 390]) {
    const viewport = { width, height: width === 390 ? 844 : 900 };
    const patient = await browser.newContext({ viewport });
    await patient.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const staff = await browser.newContext({ viewport });
    const recovered = await recoveryBrowser.newContext({ viewport });
    const page = await patient.newPage();
    const pharmacy = await staff.newPage();
    const newBrowser = await recovered.newPage();
    const errors = [];
    for (const tab of [page, pharmacy, newBrowser]) tab.on('pageerror', (error) => errors.push(error.message));
    assert.equal(await page.context().cookies().then((rows) => rows.length), 0);

    const originalReason = `Première demande ${width}`;
    const otherReason = `Autre demande ${width}`;
    const cbReason = `Demande de rappel ${width}`;

    const original = await intake(page, 'Camille', 'Exemple', originalReason, false);
    const other = await intake(page, 'Alex', 'Exemple', otherReason, false);
    await page.goto(origin + original.caseHref);
    await page.locator('#patient-details').waitFor();
    assert.equal(await page.locator(':focus').getAttribute('id'), 'prepared-status');
    assert.match(await page.locator('#answers').innerText(), /C••••[\s\S]*E••••/);
    assert.doesNotMatch(await page.locator('#answers').innerText(), /Camille|Exemple/);

    await page.locator('#replace').click();
    await page.waitForFunction(
      (previous) => document.querySelector('#replacement-link')?.getAttribute('href') !== previous,
      original.qr,
    );
    assert.equal(await page.locator(':focus').getAttribute('id'), 'show-code');
    assert.equal(await page.locator('#copy-replacement').innerText(), 'Copier le lien');
    const replacement = await page.locator('#replacement-link').getAttribute('href');
    assert.notEqual(replacement, original.qr);
    await page.locator('#copy-replacement').click();
    await page.locator('#copy-status').filter({ hasText: 'Lien copié.' }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), replacement);

    await page.evaluate((hash) => { location.hash = hash; }, '#' + other.caseHref.split('#')[1]);
    await page.waitForFunction((expected) => !document.querySelector('#patient-details')?.hidden
      && (document.querySelector('#answers')?.innerText ?? '').includes(expected), otherReason);
    assert.match(await page.locator('#answers').innerText(), /A••••[\s\S]*E••••/);
    assert.doesNotMatch(await page.locator('#answers').innerText(), /Alex|Exemple/);
    const oldStatus = await page.evaluate(async (oldRef) => {
      const response = await fetch('/relay/v1/handoff/patient', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: oldRef }),
      });
      return response.status;
    }, new URL(original.qr).hash.slice(3));
    assert.equal(oldStatus, 403);

    await pharmacy.goto(replacement);
    await pharmacy.locator('#apercu-panel').waitFor({ state: 'visible' });
    assert.doesNotMatch(await pharmacy.locator('#apercu-panel').innerText(), new RegExp(`Camille|Exemple`));
    assert.match(await pharmacy.locator('#apercu-panel').innerText(), new RegExp(originalReason));
    await pharmacy.locator('#apercu-signin').click();
    await pharmacy.waitForURL((url) => url.pathname === '/connexion');
    await pharmacy.locator('#connexion-pending').waitFor();
    assert.equal(await pharmacy.locator('#connexion-pending').isVisible(), true);
    assert.doesNotMatch(await pharmacy.locator('body').innerText(), new RegExp(`Camille|Exemple|${originalReason}`));
    await signIn(pharmacy);

    const ref = new URL(replacement).hash.slice(3);
    const claimPath = '/relay/v1/handoff/pharmacy-claim';
    const claimRef = pharmacy.locator('#claim-ref');
    const confirmClaim = pharmacy.locator('#claim-confirm');
    await pharmacy.locator('#claim-dialog[open]').waitFor();
    await pharmacy.locator('#claim-panel').waitFor();
    assert.equal(await pharmacy.locator('#claim-panel').isVisible(), true);
    assert.equal(await claimRef.inputValue(), ref);
    await pharmacy.locator('#claim-terms').check();
    await claimRef.fill('0'.repeat(64));
    await confirmClaim.click();
    await pharmacy.locator('#claim-status').filter({ hasText: 'Cette demande ne peut pas être ajoutée.' }).waitFor();
    await claimRef.fill(ref);
    let firstClaim;
    await pharmacy.route('**' + claimPath, async (route) => {
      firstClaim = await route.fetch();
      if (width === 390) {
        await route.fulfill({ status: 502, json: { ok: false, code: 'relay-unavailable' } });
      } else {
        await route.abort();
      }
    }, { times: 1 });
    await confirmClaim.click();
    await pharmacy.locator('#claim-status').filter({ hasText: 'Impossible de confirmer l’ajout. Réessayez.' }).waitFor();
    assert.equal(firstClaim.status(), 200);
    assert.equal(await claimRef.inputValue(), ref);
    const retried = pharmacy.waitForResponse((response) => new URL(response.url()).pathname === claimPath);
    await confirmClaim.click();
    const retry = await retried;
    assert.equal(retry.status(), 200);
    assert.deepEqual(await retry.json(), await firstClaim.json());
    await pharmacy.locator('#case-detail').waitFor();
    assert.equal(await pharmacy.locator('#identity-alert').isVisible(), true);
    assert.match(await pharmacy.locator('#identity-alert').innerText(), /Identité à confirmer \(sans adresse\)/);
    assert.equal(await pharmacy.locator('#case-list button', { hasText: originalReason }).count(), 1);
    assert.equal(await pharmacy.locator(':focus').getAttribute('id'), 'result');
    assert.match(await pharmacy.locator('#case-answers').innerText(), new RegExp(`Camille[\\s\\S]*Exemple[\\s\\S]*${originalReason}`));
    assert.match(await pharmacy.locator('#case-answers').innerText(), /Prévention/);

    await page.goto(`${origin}/demandes`);
    const list = page.locator('.request-followup');
    await list.nth(1).waitFor();
    assert.equal(await list.count(), 2);
    const labels = await list.allTextContents();
    assert.notEqual(labels[0].split(' · ')[0], labels[1].split(' · ')[0]);
    assert.ok(labels.every((label) => /^Demande (?:PS-[A-Z0-9]{4}-[A-Z0-9]{4}|[0-9A-F]{10}) · /.test(label) && !label.includes('Exemple')));
    await list.filter({ hasText: 'Reçue par la pharmacie' }).click();
    await page.locator('#patient-details').waitFor();
    const history = await page.locator('#status-history li').allTextContents();
    assert.deepEqual(history.map((item) => item.split(' · ')[0]), ['Reçue par la pharmacie']);
    assert.equal(await page.locator('#recover-request').isVisible(), false);
    assert.equal(await page.locator('#qr-actions').isVisible(), false);

    await page.goto(origin + other.caseHref);
    await page.locator('#patient-details').waitFor();
    await page.locator('#recover-request').click();
    const recovery = await page.locator('#recovery-output a').getAttribute('href');
    await newBrowser.goto(origin + recovery);
    await newBrowser.locator('#recover').click();
    await newBrowser.locator('.request-followup').filter({ hasText: 'Préparée' }).waitFor();
    assert.equal(await newBrowser.locator('.request-followup').count(), 1);
    await newBrowser.locator('.request-followup').filter({ hasText: 'Préparée' }).click();
    await newBrowser.locator('#patient-details').waitFor();
    await newBrowser.locator('#revoke').click();
    await newBrowser.locator('#patient-details').waitFor({ state: 'hidden' });
    assert.equal(await newBrowser.locator(':focus').getAttribute('id'), 'message');
    await newBrowser.locator('#message').filter({ hasText: /annulé/i }).waitFor();
    const revokedStatus = await newBrowser.evaluate(async (revokedRef) => {
      const response = await fetch('/relay/v1/handoff/patient', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: revokedRef }),
      });
      return response.status;
    }, new URL(other.qr).hash.slice(3));
    assert.equal(revokedStatus, 410);

    await pharmacy.locator('button[data-panel="settings"]').click();
    if (!(await pharmacy.locator('#settings-terms').isChecked())) await pharmacy.locator('#settings-terms').check();
    await pharmacy.locator('#callbacks').check();
    await pharmacy.locator('#save-settings').click();
    await pharmacy.getByText('Paramètres enregistrés.').waitFor();

    const callback = await intake(page, 'Sam', 'Exemple', cbReason, true);
    await page.goto(origin + callback.caseHref);
    await page.locator('#patient-details').waitFor();
    assert.match(await page.locator('#status-history').innerText(), /Rappel demandé[\s\S]*Reçue par la pharmacie/);
    assert.match(await page.locator('#receiving-pharmacy').innerText(), /Pharmacie du (Centre|Sud)/);

    await pharmacy.locator('button[data-panel="cases"]').click();
    await pharmacy.reload();
    await pharmacy.locator('#dashboard').waitFor();
    await pharmacy.locator('button[data-panel="cases"]').click();
    await pharmacy.locator('#case-list button', { hasText: cbReason }).first().click();
    await pharmacy.locator('#case-detail').waitFor();
    assert.match(await pharmacy.locator('#case-answers').innerText(), new RegExp(`Sam[\\s\\S]*Exemple[\\s\\S]*${cbReason}`));
    await pharmacy.locator('#no-followup-btn').click();
    await pharmacy.locator('#complete-confirm-dialog[open]').waitFor();
    await pharmacy.locator('#complete-confirm-ok').click();
    await pharmacy.locator('#complete-confirm-dialog[open]').waitFor({ state: 'detached' });
    await pharmacy.getByText('Consultation terminée.').waitFor();
    await pharmacy.locator('#case-filter-toggle-btn').click();
    await pharmacy.locator('#case-filter-popover [data-case-group="closed"]').click();
    await pharmacy.locator('#case-filter-done-btn').click();
    await pharmacy.locator('#case-list button', { hasText: cbReason }).waitFor();

    await page.goto(origin + callback.caseHref);
    await page.locator('#patient-details').waitFor();
    assert.match(await page.locator('#status-history').innerText(), /Rappel demandé[\s\S]*Terminée/);
    assert.equal(await page.locator('#qr-actions').isVisible(), false);
    assert.equal(await page.locator('#claimed-notice').isVisible(), true);
    assert.equal(await page.locator('#addendum-block').isVisible(), true);
    await page.locator('#addendum-text').fill('Précision post-fermeture');
    await page.locator('#addendum-add').click();
    await page.waitForFunction(() => /Précision post-fermeture/.test(document.querySelector('#addenda')?.innerText ?? ''));

    await pharmacy.reload();
    await pharmacy.locator('#dashboard').waitFor();
    await pharmacy.locator('button[data-panel="cases"]').click();
    await pharmacy.locator('#case-filter-toggle-btn').click();
    await pharmacy.locator('#case-filter-popover [data-case-group="closed"]').click();
    await pharmacy.locator('#case-filter-done-btn').click();
    await pharmacy.locator('#case-list button', { hasText: cbReason }).first().click();
    await pharmacy.locator('#case-detail').waitFor();
    assert.match(await pharmacy.locator('#case-answers').innerText(), /Sam[\s\S]*Exemple/);
    assert.match(await pharmacy.locator('#case-addenda').innerText(), /Précision post-fermeture/);

    await page.locator('header nav a[href="/demandes"]').click();
    await page.locator('.request-followup').filter({ hasText: 'Terminée' }).first().click();
    await page.locator('#patient-details').waitFor();
    assert.match(await page.locator('#status-history').innerText(), /Rappel demandé[\s\S]*Terminée/);
    assert.equal(await page.locator('#qr-actions').isVisible(), false);

    if (width === 390) {
      const settings = pharmacy.getByRole('button', { name: 'Paramètres' });
      await settings.evaluate((node) => node.scrollIntoView());
      assert.equal(await settings.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
      }), true);
    }
    await pharmacy.locator('button[data-panel="settings"]').click();
    await pharmacy.locator('#callbacks').uncheck();
    await pharmacy.locator('#save-settings').click();
    await pharmacy.getByText('Paramètres enregistrés.').waitFor();
    await pharmacy.locator('#vault-active-staff-btn').click();
    await pharmacy.locator('#staff-account-menu').waitFor({ state: 'visible' });
    await pharmacy.locator('#signout').click();
    await pharmacy.waitForURL((url) => url.pathname === '/connexion');

    if (width === 1440) {
      const english = await intake(page, 'Jamie', 'Example', 'English request', false, 'en');
      const englishCase = new URL(english.caseHref, origin);
      englishCase.searchParams.set('lang', 'en');
      await page.goto(englishCase.href);
      await page.locator('#patient-details').waitFor();
      assert.match(await page.locator('#prepared-status').innerText(), /^Prepared · /);
      await page.goto(`${origin}/demandes?lang=en`);
      await page.getByRole('heading', { name: 'My requests' }).waitFor();
      assert.equal(await page.locator('#saved-title').innerText(), 'My requests');
      const translated = await page.evaluate(async () => {
        const { followupCopy, statusLabel } = await import('/consultation-followup-copy.js');
        const languages = ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant'];
        return languages.map((lang) => statusLabel(followupCopy(lang), 'callback-requested'));
      });
      assert.equal(new Set(translated).size, 8);
    }

    assert.deepEqual(errors, []);
    console.log(`PASS Chromium ${width} — intake QA, signup, sign-in, claim, callback, dashboard, follow-up and recovery`);
    await Promise.all([patient.close(), staff.close(), recovered.close()]);
  }
} finally {
  await Promise.all([browser.close(), recoveryBrowser.close()]);
}
