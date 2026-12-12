import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium, firefox } from 'playwright';
import { PNG } from 'pngjs';
import jsQR from 'jsqr';
import { CSP } from '../scripts/build-pages.mjs';

const loopback = 'http://127.0.0.1:8788';
const origin = process.env.LOCAL_PREVIEW_ORIGIN ?? loopback;
const certificate = process.env.NODE_EXTRA_CA_CERTS;
const pin = origin === loopback ? [] : [
  '--ignore-certificate-errors-spki-list=' + createHash('sha256')
    .update(new X509Certificate(readFileSync(certificate)).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64'),
];
const engines = [
  ['Chrome desktop', chromium, { channel: 'chrome', args: pin }, 1440],
  ['Edge mobile viewport', chromium, { channel: 'msedge', args: pin }, 390],
  ...(origin === loopback ? [['Firefox mobile viewport', firefox, {}, 390]] : []),
];

for (const page of ['/', '/patient', '/formulaire', '/remise', '/professionnel', '/connexion', '/documents', '/invitation']) {
  const response = await fetch(origin + page);
  assert.equal(response.status, 200, page);
  assert.equal(response.headers.get('content-security-policy'), CSP, page);
  assert.equal(response.headers.get('cache-control'), 'no-store', page);
}
const unsafe = await fetch(origin + '/relay/v1/handoff/session', {
  method: 'POST', headers: { origin: 'https://different.invalid', 'content-type': 'application/json' }, body: '{}',
});
assert.equal(unsafe.status, 403);
const registration = await fetch(origin + '/relay/v1/registration-requests', {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}',
});
assert.equal(registration.status, 409);
assert.equal((await registration.json()).code, 'registration-synthetic-only');

for (const [name, engine, options, width] of engines) {
  const browser = await engine.launch(options);
  try {
    const owner = await browser.newContext({ viewport: { width, height: 900 } });
    const errors = [];
    const page = await owner.newPage();
    await owner.route('**/*', (route) => {
      assert.equal(new URL(route.request().url()).origin, origin);
      return route.continue();
    });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(origin + '/patient');
    await page.getByRole('link', { name: 'Remplir le formulaire' }).click();
    await page.locator('#public-reason').waitFor();
    assert.equal(await page.evaluate(() => isSecureContext && Boolean(navigator.locks)), true);
    const locale = page.locator('#lang');
    assert.equal(await locale.locator('option').count(), 8);
    await page.locator('#public-reason').fill('Question fictive pour vérifier le formulaire');
    await page.locator('.category-card[data-category="voyage"]').click();
    for (let stage = 0; stage < 3; stage += 1) await page.locator('#stage-next').click();
    await page.locator('#private-firstName').waitFor();
    await page.locator('#private-firstName').fill('Camille');
    await page.locator('#private-lastName').fill('Exemple');
    await page.locator('#private-phone').fill('5145550199');
    await page.locator('#private-ramq').fill('ABCD95031500');
    await page.locator('#private-sex button[data-value="female"]').click();
    await page.locator('#stage-next').click();
    await page.locator('#stage-review').waitFor();
    assert.equal(await page.locator('#validation-notice').isVisible(), false);
    assert.equal(await page.locator('#view-lookup').isVisible(), false);
    await page.locator('#storage-consent').check();
    await page.locator('#patient-privacy-consent').check();
    assert.equal(await page.locator('#handoff-callback-btn').isVisible(), false);
    assert.equal(await page.locator('#handoff-submit').isVisible(), true);
    assert.equal(await page.locator('#handoff-submit').isDisabled(), false);
    const [created] = await Promise.all([
      page.waitForResponse((res) => res.url().endsWith('/handoff/requests')),
      page.locator('#handoff-submit').click(),
    ]);
    assert.equal(created.status(), 201);
    const sent = await created.request().allHeaders();
    assert.match(sent.cookie, /__Host-ps_consultation_owner=/);
    assert.equal(sent.origin, origin);
    const cookie = (await owner.cookies(origin)).find(({ name: key }) => key === '__Host-ps_consultation_owner');
    assert.ok(cookie?.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
    assert.ok(!await page.evaluate(() => document.cookie.includes('__Host-ps_consultation_owner')));

    const link = await page.locator('#handoff-link').getAttribute('href');
    const linkUrl = new URL(link);
    assert.equal(linkUrl.origin, origin);
    assert.equal(linkUrl.pathname, '/remise');
    assert.match(linkUrl.hash, /^#r=[a-f0-9]{64}$/);
    if (origin !== loopback) {
      const sameStore = await fetch(loopback + '/relay/v1/handoff/patient', {
        method: 'POST', headers: { origin: loopback, 'content-type': 'application/json', cookie: sent.cookie },
        body: JSON.stringify({ ref: linkUrl.hash.slice(3) }),
      });
      assert.equal(sameStore.status, 200);
    }
    const png = PNG.sync.read(await page.locator('#handoff-qr').screenshot());
    assert.equal(jsQR(new Uint8ClampedArray(png.data), png.width, png.height)?.data, link);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
    const visitor = await browser.newContext();
    const scanned = await visitor.newPage();
    await scanned.goto(link);
    await scanned.locator('#apercu-panel').waitFor({ state: 'visible' });
    assert.doesNotMatch(await scanned.locator('#apercu-panel').innerText(), /Camille|Exemple/);
    assert.match(await scanned.locator('#apercu-panel').innerText(), /Question fictive/);
    await scanned.locator('#apercu-signin').click();
    await scanned.waitForURL((url) => url.pathname === '/connexion');
    assert.equal(await scanned.locator('#connexion-pending').isVisible(), true);
    assert.doesNotMatch(await scanned.locator('body').innerText(), /Camille|Exemple|Question fictive/);
    await visitor.close();

    const caseHref = await page.locator('#receipt-view').getAttribute('href');
    await page.goto(origin + caseHref);
    await page.locator('#patient-details').waitFor();
    assert.match(await page.locator('#answers').innerText(), /C••••/);
    assert.doesNotMatch(await page.locator('#answers').innerText(), /Camille|Exemple/);
    assert.match(await page.locator('#answers').innerText(), /Prévention/);
    const beforeReplace = await page.locator('#replacement-link').getAttribute('href');
    await page.locator('#replace').click();
    await page.waitForFunction(
      (previous) => document.querySelector('#replacement-link')?.getAttribute('href') !== previous,
      beforeReplace,
    );
    const replacement = await page.locator('#replacement-link').getAttribute('href');
    assert.notEqual(replacement, link);
    assert.ok(replacement.startsWith(origin + '/remise#'));
    const oldStatus = await page.evaluate(async (ref) => {
      const response = await fetch('/relay/v1/handoff/patient', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref }),
      });
      return response.status;
    }, linkUrl.hash.slice(3));
    assert.equal(oldStatus, 403);
    await page.goto(origin + caseHref);
    await page.locator('#patient-details').waitFor();
    await page.locator('#revoke').click();
    await page.locator('#patient-details').waitFor({ state: 'hidden' });
    const revokedStatus = await page.evaluate(async (ref) => {
      const response = await fetch('/relay/v1/handoff/patient', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref }),
      });
      return response.status;
    }, new URL(replacement).hash.slice(3));
    assert.equal(revokedStatus, 410);
    assert.deepEqual(errors, []);
    console.log('PASS ' + name + ' — secure owner cookie, callback fallback, scanned QR redirect, replacement and revocation');
  } finally {
    await browser.close();
  }
}
