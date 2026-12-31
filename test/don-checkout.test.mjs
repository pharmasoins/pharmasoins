import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  onRequest,
  validateDonationInput,
  resolveStaticPaymentLink,
} from '../functions/api/donate/checkout.js';
import {
  DONATION_CONFIG,
  DON_COPY,
  formatCad,
  formatShortCad,
  validateClientAmount,
  isTrustedStripeRedirect,
} from '../site/don.js';

test('donation config, Stripe-only monthly-default copy, GNU GPLv3, contact email and email_off protection render cleanly', async () => {
  assert.equal(DONATION_CONFIG.contactEmail, 'contact@pharmasoins.ca');
  assert.deepEqual(DONATION_CONFIG.presetAmountsCad, [5, 10, 25, 50]);
  assert.equal(DONATION_CONFIG.defaultAmountCad, 10);
  assert.equal(DONATION_CONFIG.defaultFrequency, 'monthly');
  assert.equal(DONATION_CONFIG.minAmountCad, 1);
  assert.equal(DONATION_CONFIG.maxAmountCad, 10000);
  for (const removedKey of [
    'interacEmail', 'interacMaintainerLegalName',
    'domainCadPerYear', 'hostingCadPerMonth', 'hostingCadPerYear',
    'aiMaintenanceCadPerYear', 'totalDirectCadPerYear', 'totalDirectCadPerMonth',
  ]) {
    assert.equal(Object.hasOwn(DONATION_CONFIG, removedKey), false, `unexpected config key ${removedKey}`);
  }
  assert.doesNotMatch(JSON.stringify(DONATION_CONFIG), /Virement Interac|dons@pharmasoins|Danny Ho|interacEmail/i);

  const html = await fs.readFile(new URL('../site/don.html', import.meta.url), 'utf8');
  assert.match(html, /<html lang="fr-CA">/);
  assert.match(html, /styles\.css\?v=20261231-don1/);
  assert.match(html, /theme\.js\?v=20261225-audit1/);
  assert.match(html, /don\.js\?v=20261231-don1/);
  assert.match(html, /id="site-lang-toggle"/);
  assert.doesNotMatch(html, /don-lang-fr|don-lang-en/);
  assert.doesNotMatch(html, /<script(?![^>]*(?:\bsrc=|type="application\/ld\+json"))/i);
  assert.doesNotMatch(html, /<style\b/i);
  assert.doesNotMatch(html, /<form\b/i);

  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'IDs must be unique on don.html');

  assert.equal((html.match(/<!--email_off-->/g) ?? []).length, (html.match(/<!--\/email_off-->/g) ?? []).length);
  const unprotected = html.replace(/<!--email_off-->[\s\S]*?<!--\/email_off-->/g, '');
  assert.doesNotMatch(unprotected, /@pharmasoins\.ca/, 'every @pharmasoins.ca address must stay inside email_off');

  // Interac panel is gone from the page, the config and every copy string, while dons@pharmasoins.ca
  // remains inline inside "Pourquoi soutenir le projet?".
  for (const [pattern, label] of [
    [/Interac/i, 'Interac'],
    [/Danny Ho/, 'Danny Ho'],
    [/interacEmail|don-interac-email|don-interac-note|don-copy-email|don-copy-status/, 'Interac ids'],
  ]) {
    assert.doesNotMatch(html, pattern, `don.html still contains ${label}`);
  }
  const missionCard = html.match(/<section class="don-card don-mission-card"[\s\S]*?<\/section>/);
  assert.ok(missionCard, 'don.html missing mission card');
  assert.match(missionCard[0], /<!--email_off-->[\s\S]*?dons@pharmasoins\.ca[\s\S]*?<!--\/email_off-->/, 'mission card must include protected dons@pharmasoins.ca');

  // One full-width Stripe card only, monthly-first and active by default, plain "Donner" button.
  assert.match(html, /<section class="don-checkout-wrap"/);
  assert.doesNotMatch(html, /don-methods-grid/);
  assert.match(html, /<article class="don-card don-card-primary don-checkout-card" aria-labelledby="stripe-title">/);
  assert.match(html, /<button type="button" id="don-freq-monthly" class="don-freq-btn is-active" data-frequency="monthly" aria-pressed="true" data-i18n="freqMonthly">Don mensuel<\/button>/);
  assert.match(html, /<button type="button" id="don-freq-once" class="don-freq-btn" data-frequency="one_time" aria-pressed="false" data-i18n="freqOnce">Don unique<\/button>/);
  assert.ok(html.indexOf('id="don-freq-monthly"') < html.indexOf('id="don-freq-once"'), 'monthly must be listed first');
  assert.match(html, /<span id="don-amount-suffix" aria-hidden="true">CAD \/ mois<\/span>/);
  assert.match(html, /<button type="button" id="don-stripe-submit" class="don-submit-btn">Donner 10 \$ \/ mois<\/button>/);
  assert.match(html, /<p id="don-monthly-note" class="don-monthly-note" data-i18n="monthlyCancelNote">/);
  assert.doesNotMatch(html, /id="don-monthly-note"[^>]*\bhidden\b/);

  // Section 3: other ways to contribute (3 responsive cards with pinned CTAs).
  const contributeSection = html.match(/<section class="don-contribute-section"[\s\S]*?<\/section>/);
  assert.ok(contributeSection, 'don.html missing contribute section');
  assert.match(contributeSection[0], /data-i18n="contribTitle"/);
  assert.match(contributeSection[0], /class="don-contribute-grid"/);
  assert.equal((contributeSection[0].match(/class="don-card don-contrib-card"/g) ?? []).length, 3, 'contribute section must expose 3 cards');
  assert.match(contributeSection[0], /<!--email_off--><a class="don-contrib-link" href="mailto:contact@pharmasoins\.ca\?subject=Contribution%20clinique%20-%20Graphe%20de%20contexte" data-i18n="contrib1Cta">Proposer du contenu clinique →<\/a><!--\/email_off-->/);
  assert.match(contributeSection[0], /<a class="don-contrib-link" href="https:\/\/github\.com\/pharmasoins\/pharmasoins" target="_blank" rel="noopener noreferrer" data-i18n="contrib2Cta">Contribuer sur GitHub →<\/a>/);
  assert.match(contributeSection[0], /<a class="don-contrib-link" href="\/commentaires\?from=don" data-i18n="contrib3Cta">Partager un commentaire →<\/a>/);

  // Section 4: charter of independence & neutrality (3 pillars x 3 commitments).
  const charterSection = html.match(/<section class="don-card don-charter-card"[\s\S]*?<\/section>/);
  assert.ok(charterSection, 'don.html missing charter card');
  assert.match(charterSection[0], /data-i18n="charterTitle"/);
  assert.match(charterSection[0], /class="don-charter-grid"/);
  assert.equal((charterSection[0].match(/class="don-charter-pillar"/g) ?? []).length, 3, 'charter card must expose 3 pillars');
  assert.equal((charterSection[0].match(/<li data-i18n="charter\d+B\d">/g) ?? []).length, 9, 'charter card must expose 9 commitments');
  assert.match(charterSection[0], /data-i18n="charter1Title">Dans l’application clinique<\/h3>/);
  assert.match(charterSection[0], /data-i18n="charter2Title">Gouvernance et transparence<\/h3>/);
  assert.match(charterSection[0], /data-i18n="charter3Title">Neutralité et rayonnement libre<\/h3>/);

  // Single consolidated bottom card replaces the separate thanks card.
  assert.doesNotMatch(html, /don-thanks-card|id="don-thanks-title"/);
  const noteSection = html.match(/<section id="don-note" class="don-footnote"[\s\S]*?<\/section>/);
  assert.ok(noteSection, 'don.html missing consolidated #don-note card');
  assert.match(noteSection[0], /<h2 id="don-note-title" data-i18n="noteTitle">À propos des dons et contact<\/h2>/);
  assert.match(noteSection[0], /<!--email_off--><a href="mailto:contact@pharmasoins\.ca">contact@pharmasoins\.ca<\/a><!--\/email_off-->/);
  assert.match(noteSection[0], /<!--email_off--><a href="mailto:dons@pharmasoins\.ca">dons@pharmasoins\.ca<\/a><!--\/email_off-->/);

  // Every external GitHub link opens safely in a new tab.
  for (const match of html.matchAll(/<a\b[^>]*href="https:\/\/[^"]+"[^>]*>/g)) {
    if (/github\.com\/pharmasoins\/pharmasoins/.test(match[0])) {
      assert.match(match[0], /target="_blank"/);
      assert.match(match[0], /rel="noopener noreferrer"/);
    }
  }

  for (const text of ['GNU GPLv3', 'Don mensuel', 'Don unique', 'CAD / mois', 'Donner', 'À propos des dons et contact', 'Autres façons de contribuer', 'Charte d’indépendance et de neutralité']) {
    assert.ok(html.includes(text), `don.html missing ${text}`);
  }
  assert.match(html, /<!--email_off-->[\s\S]*?contact@pharmasoins\.ca[\s\S]*?<!--\/email_off-->/, 'contact email must stay inside email_off');
  assert.doesNotMatch(html, /sponsorisé par|sponsored by|reward|badge donateur|donor tier|avantage exclusif/i);

  const removedPhrases = [
    /\b660\b/, /\b400\b/, /\b240\b/,
    /0\s*%\s*de\s*frais/i, /0%\s*fee/i,
    /Frais Stripe/i, /Stripe fees/i,
    /Avis fiscal et juridique/i, /ARC\s*\/\s*Revenu Québec/i, /CRA\s*\/\s*Revenu Québec/i,
    /Méthode 1/i, /Méthode 2/i, /Option 1/i, /Option 2/i,
  ];
  for (const pattern of removedPhrases) {
    assert.doesNotMatch(html, pattern, `don.html still contains removed copy matching ${pattern}`);
  }

  const i18nKeys = new Set([
    ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n-aria-label="([^"]+)"/g)].map((m) => m[1]),
  ]);
  for (const locale of ['fr', 'en']) {
    const copy = DON_COPY[locale];
    for (const key of i18nKeys) {
      assert.equal(typeof copy[key], 'string', `DON_COPY.${locale} missing ${key}`);
      assert.ok(copy[key].trim().length > 0, `DON_COPY.${locale}.${key} is empty`);
    }
    const allCopyText = Object.values(copy).filter((v) => typeof v === 'string').join('\n');
    for (const pattern of removedPhrases) {
      assert.doesNotMatch(allCopyText, pattern, `DON_COPY.${locale} contains removed copy matching ${pattern}`);
    }
    assert.doesNotMatch(allCopyText, /Interac|dons@pharmasoins\.ca|Danny Ho/i, `DON_COPY.${locale} still mentions Interac`);
    assert.match(copy.heroLead, /GNU GPLv3/);
  }
  assert.match(DON_COPY.fr.freqMonthly, /^Don mensuel$/);
  assert.match(DON_COPY.fr.freqOnce, /^Don unique$/);
  assert.match(DON_COPY.en.freqMonthly, /^Monthly donation$/);
  assert.match(DON_COPY.en.freqOnce, /^One-time donation$/);
  assert.match(DON_COPY.fr.amountSuffixMonthly, /^CAD \/ mois$/);
  assert.match(DON_COPY.en.amountSuffixMonthly, /^CAD \/ mo$/);
  assert.equal(DON_COPY.fr.amountSuffixOnce, 'CAD');
  assert.equal(DON_COPY.en.amountSuffixOnce, 'CAD');
  assert.match(DON_COPY.fr.errUnavailable, /contact@pharmasoins\.ca/);
  assert.match(DON_COPY.en.errUnavailable, /contact@pharmasoins\.ca/);

  // Support & Contribute hub copy: mission, contribution cards, charter, consolidated note.
  for (const removedKey of ['thanksTitle', 'thanksBody', 'thanksContactLead', 'thanksContactTail', 'missionValues']) {
    assert.equal(Object.hasOwn(DON_COPY.fr, removedKey), false, `unexpected fr copy key ${removedKey}`);
    assert.equal(Object.hasOwn(DON_COPY.en, removedKey), false, `unexpected en copy key ${removedKey}`);
  }
  assert.equal(DON_COPY.fr.missionTitle, 'Pourquoi soutenir le projet ?');
  assert.equal(DON_COPY.en.missionTitle, 'Why support the project?');
  assert.match(DON_COPY.fr.missionVisionStrong, /« Linux Foundation »/);
  assert.match(DON_COPY.en.missionVisionStrong, /"Linux Foundation"/);
  assert.equal(DON_COPY.fr.contribTitle, 'Autres façons de contribuer');
  assert.equal(DON_COPY.en.contribTitle, 'Other ways to contribute');
  assert.match(DON_COPY.fr.contrib1Title, /Cerveau clinique/);
  assert.match(DON_COPY.en.contrib1Title, /Clinical knowledge/);
  assert.match(DON_COPY.fr.contrib2Cta, /GitHub/);
  assert.match(DON_COPY.en.contrib3Cta, /feedback/i);
  assert.equal(DON_COPY.fr.charterTitle, 'Charte d’indépendance et de neutralité');
  assert.equal(DON_COPY.en.charterTitle, 'Charter of independence & neutrality');
  assert.equal(DON_COPY.fr.charter2Title, 'Gouvernance et transparence');
  assert.match(DON_COPY.fr.charter2B2, /Transparence financière/);
  assert.match(DON_COPY.en.charter2B2, /Financial transparency/);
  assert.equal(DON_COPY.fr.noteTitle, 'À propos des dons et contact');
  assert.equal(DON_COPY.en.noteTitle, 'About donations & contact');
  assert.match(DON_COPY.fr.noteThanksLead, /Questions ou suggestions :/);
  assert.match(DON_COPY.en.noteThanksMid, /Support or donations:/);

  assert.equal(validateClientAmount('10'), 10);
  assert.equal(validateClientAmount('1.00'), 1);
  assert.equal(validateClientAmount('0.99'), null);
  assert.equal(validateClientAmount('-5'), null);
  assert.equal(formatShortCad(10, 'en'), '$10');
  assert.equal(formatShortCad(10, 'fr'), '10 $');
  assert.equal(formatCad(10, 'en'), '$10 CAD');
  assert.equal(formatCad(10, 'fr'), '10 $ CAD');
  assert.equal(DON_COPY.fr.submitLabel(10, 'monthly'), 'Donner 10 $ / mois');
  assert.equal(DON_COPY.fr.submitLabel(10, 'one_time'), 'Donner 10 $');
  assert.equal(DON_COPY.en.submitLabel(10, 'monthly'), 'Donate $10 / mo');
  assert.equal(DON_COPY.en.submitLabel(10, 'one_time'), 'Donate $10');
  assert.equal(isTrustedStripeRedirect('https://checkout.stripe.com/c/pay/cs_test_123'), true);
  assert.equal(isTrustedStripeRedirect('https://evil.example/'), false);
});

test('validateDonationInput rejects invalid frequency, malformed and out-of-range amounts', () => {
  assert.equal(validateDonationInput(null).ok, false);
  assert.equal(validateDonationInput({ amount: 10, frequency: 'weekly' }).code, 'invalid-frequency');
  for (const badAmount of [0, 0.99, -10, 'abc', Infinity, 10001, 5.123]) {
    assert.equal(validateDonationInput({ amount: badAmount, frequency: 'one_time' }).ok, false, String(badAmount));
  }
  const ok = validateDonationInput({ amount: '12.50', frequency: 'monthly', locale: 'en' });
  assert.deepEqual(ok, { ok: true, amount: 12.5, unitAmount: 1250, frequency: 'monthly', locale: 'en' });
});

test('GET /api/donate/checkout reports mode without leaking secrets', async () => {
  const req = new Request('https://pharmasoins.ca/api/donate/checkout', { method: 'GET' });
  const resUnconfigured = await onRequest({ request: req, env: {} });
  assert.equal(resUnconfigured.status, 200);
  assert.deepEqual(await resUnconfigured.json(), { ok: true, stripeMode: 'unconfigured', supportedMonthlyAmounts: [] });

  const resSecret = await onRequest({ request: req, env: { STRIPE_SECRET_KEY: 'sk_test_mock_secret_123456' } });
  const secretJson = await resSecret.json();
  assert.equal(secretJson.stripeMode, 'checkout');
  assert.doesNotMatch(JSON.stringify(secretJson), /sk_test/);

  const resLinks = await onRequest({
    request: req,
    env: { STRIPE_DONATE_ONE_TIME_LINK: 'https://buy.stripe.com/test123', STRIPE_DONATE_MONTHLY_10: 'https://buy.stripe.com/m10' },
  });
  assert.deepEqual(await resLinks.json(), { ok: true, stripeMode: 'links', supportedMonthlyAmounts: [10] });
});

test('POST /api/donate/checkout enforces origin, creates one-time and monthly Stripe Checkout sessions, and handles static fallbacks', async () => {
  const badOrigin = await onRequest({
    request: new Request('https://pharmasoins.ca/api/donate/checkout', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 10, frequency: 'one_time' }),
    }),
    env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca', STRIPE_SECRET_KEY: 'sk_test_mock_123456' },
  });
  assert.equal(badOrigin.status, 403);

  const badFetchSite = await onRequest({
    request: new Request('https://pharmasoins.ca/api/donate/checkout', {
      method: 'POST',
      headers: {
        origin: 'https://pharmasoins.ca',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ amount: 10, frequency: 'one_time' }),
    }),
    env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca', STRIPE_SECRET_KEY: 'sk_test_mock_123456' },
  });
  assert.equal(badFetchSite.status, 403);
  assert.deepEqual(await badFetchSite.json(), { ok: false, code: 'origin-refused' });

  let captured = null;
  const mockFetch = async (url, init) => {
    captured = { url, init };
    return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const oneTimeRes = await onRequest({
    request: new Request('https://pharmasoins.ca/api/donate/checkout', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 10, frequency: 'one_time', locale: 'fr' }),
    }),
    env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca', STRIPE_SECRET_KEY: 'sk_test_mock_123456' },
  }, mockFetch);
  assert.equal(oneTimeRes.status, 200);
  assert.deepEqual(await oneTimeRes.json(), {
    ok: true,
    url: 'https://checkout.stripe.com/c/pay/cs_test_1',
    mode: 'payment',
  });
  assert.equal(captured.url, 'https://api.stripe.com/v1/checkout/sessions');
  assert.equal(captured.init.headers['stripe-version'], '2024-11-20.acacia');
  const oneTimeParams = new URLSearchParams(captured.init.body);
  assert.equal(oneTimeParams.get('mode'), 'payment');
  assert.equal(oneTimeParams.get('submit_type'), 'donate');
  assert.equal(oneTimeParams.get('locale'), 'fr-CA');
  assert.equal(oneTimeParams.get('line_items[0][price_data][currency]'), 'cad');
  assert.equal(oneTimeParams.get('line_items[0][price_data][unit_amount]'), '1000');
  assert.equal(oneTimeParams.get('line_items[0][price_data][product_data][name]'), 'Contribution volontaire — pharmasoins.ca');
  assert.equal(oneTimeParams.get('success_url'), 'https://pharmasoins.ca/don?status=success&lang=fr');
  assert.equal(oneTimeParams.get('cancel_url'), 'https://pharmasoins.ca/don?status=canceled&lang=fr');

  const monthlyRes = await onRequest({
    request: new Request('http://127.0.0.1:8795/api/donate/checkout', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:8795', 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 5, frequency: 'monthly', locale: 'en' }),
    }),
    env: { PUBLIC_ORIGIN: 'http://127.0.0.1:8795', STRIPE_SECRET_KEY: 'sk_test_mock_123456' },
  }, mockFetch);
  assert.equal(monthlyRes.status, 200);
  const monthlyParams = new URLSearchParams(captured.init.body);
  assert.equal(monthlyParams.get('mode'), 'subscription');
  assert.equal(monthlyParams.get('submit_type'), null);
  assert.equal(monthlyParams.get('locale'), 'en');
  assert.equal(monthlyParams.get('line_items[0][price_data][unit_amount]'), '500');
  assert.equal(monthlyParams.get('line_items[0][price_data][recurring][interval]'), 'month');
  assert.equal(monthlyParams.get('line_items[0][price_data][product_data][name]'), 'Contribution mensuelle — pharmasoins.ca');
  assert.equal(monthlyParams.get('success_url'), 'http://127.0.0.1:8795/don?status=success&lang=en');
  assert.equal(monthlyParams.get('cancel_url'), 'http://127.0.0.1:8795/don?status=canceled&lang=en');

  assert.deepEqual(
    resolveStaticPaymentLink({ STRIPE_DONATE_ONE_TIME_LINK: 'https://donate.stripe.com/abc' }, { amount: 15, frequency: 'one_time' }),
    { ok: true, url: 'https://donate.stripe.com/abc', mode: 'payment_link' },
  );
  assert.deepEqual(
    resolveStaticPaymentLink({ STRIPE_DONATE_MONTHLY_5: 'https://buy.stripe.com/m5' }, { amount: 10, frequency: 'monthly' }),
    { ok: false, status: 400, code: 'monthly-tier-unavailable', availableAmounts: [5] },
  );
  const unconfiguredRes = await onRequest({
    request: new Request('https://pharmasoins.ca/api/donate/checkout', {
      method: 'POST',
      headers: { origin: 'https://pharmasoins.ca', 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 10, frequency: 'one_time' }),
    }),
    env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca' },
  });
  assert.equal(unconfiguredRes.status, 503);
  assert.equal((await unconfiguredRes.json()).code, 'stripe-not-configured');
});

test('Security Wave 1 (L12): POST /api/donate/checkout enforces bounded 4KB body and durable rate limit', async () => {
  const { resetPagesRateLimits } = await import('../cloudflare/worker/pages-guard.mjs');
  resetPagesRateLimits();
  try {
    const oversized = await onRequest({
      request: new Request('https://pharmasoins.ca/api/donate/checkout', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.55', 'content-type': 'application/json' },
        body: JSON.stringify({ amount: 10, frequency: 'one_time', pad: 'x'.repeat(5000) }),
      }),
      env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca' },
    });
    assert.equal(oversized.status, 413);
    assert.equal((await oversized.json()).code, 'body-too-large');

    for (let i = 0; i < 14; i += 1) {
      const r = await onRequest({
        request: new Request('https://pharmasoins.ca/api/donate/checkout', {
          method: 'POST',
          headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.55', 'content-type': 'application/json' },
          body: JSON.stringify({ amount: 10, frequency: 'one_time' }),
        }),
        env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca' },
      });
      assert.equal(r.status, 503);
    }
    const capped = await onRequest({
      request: new Request('https://pharmasoins.ca/api/donate/checkout', {
        method: 'POST',
        headers: { origin: 'https://pharmasoins.ca', 'cf-connecting-ip': '198.51.100.55', 'content-type': 'application/json' },
        body: JSON.stringify({ amount: 10, frequency: 'one_time' }),
      }),
      env: { PUBLIC_ORIGIN: 'https://pharmasoins.ca' },
    });
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).code, 'rate-limited');
    assert.ok(Number(capped.headers.get('retry-after')) >= 1);
  } finally {
    resetPagesRateLimits();
  }
});

test('tableau header donate trigger, compact modal, and new-tab Stripe checkout wiring stay compliant', async () => {
  const [tableauHtml, tableauJs, tableauDonateJs, tableauCss] = await Promise.all([
    fs.readFile(new URL('../site/tableau.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/tableau.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/tableau-donate-modal.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/tableau.css', import.meta.url), 'utf8'),
  ]);

  assert.match(tableauHtml, /<header class="top">[\s\S]*?id="tableau-donate-open"[\s\S]*?<\/header>/);
  assert.match(tableauHtml, /class="tableau-donate-trigger"/);

  const dialogMatch = tableauHtml.match(/<dialog id="tableau-donate-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(dialogMatch, 'tableau.html must include #tableau-donate-dialog');
  const dialogHtml = dialogMatch[0];
  assert.match(dialogHtml, /class="staff-modal tableau-donate-modal"/);
  assert.match(dialogHtml, /data-frequency="monthly"[^>]*aria-pressed="true"/);
  assert.match(dialogHtml, /data-frequency="one_time"/);
  for (const amount of [5, 10, 25, 50]) {
    assert.match(dialogHtml, new RegExp(`data-amount="${amount}"`));
  }
  assert.match(dialogHtml, /id="tableau-don-amount"[^>]*min="1"[^>]*max="10000"/);
  assert.match(dialogHtml, /id="tableau-don-error"/);
  assert.match(dialogHtml, /id="tableau-don-submit"/);
  assert.match(dialogHtml, /IA clinique/i);
  assert.match(dialogHtml, /hébergement/i);
  assert.doesNotMatch(dialogHtml, /\bSMS\b/);
  assert.match(dialogHtml, /Aucun reçu d’impôt officiel|no official tax receipt/i);
  assert.match(dialogHtml, /href="\/don"/);
  assert.doesNotMatch(dialogHtml, /<form\b/i);
  assert.doesNotMatch(dialogHtml, /<script\b/i);
  assert.doesNotMatch(dialogHtml, /<style\b/i);

  const ids = [...tableauHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'IDs must be unique on tableau.html');

  assert.match(tableauJs, /createTableauDonateBinder\(/);
  assert.match(tableauJs, /bindTableauDonateModal\(\);/);
  assert.match(tableauDonateJs, /function bindTableauDonateModal\(/);
  assert.match(tableauDonateJs, /\/api\/donate\/checkout/);
  assert.match(tableauDonateJs, /opener\s*=\s*null/);
  assert.match(tableauDonateJs, /checkout\|buy\|donate/);
  assert.match(tableauDonateJs, /pharmasoins:langchange/);

  assert.match(tableauCss, /\.tableau-donate-trigger\b/);
  assert.match(tableauCss, /dialog\.staff-modal\.tableau-donate-modal\b/);
  assert.match(tableauCss, /:root\[data-theme="dark"\][\s\S]*tableau-donate-trigger/);
});
