// Patient-facing locale coverage and live language switching after the form is created.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { ConsultationStore } from '../clinical/consultation/store.mjs';
import { IntakeStore } from '../connector/intake-store.mjs';
import { createIntakeService } from '../connector/intake-service.mjs';
import { LOCALES } from '../clinical/consultation/schema.mjs';
import { INTAKE_COPY } from '../clinical/consultation/intake-copy.mjs';
import { CATALOG } from '../clinical/consultation/i18n.mjs';
import { i18nSource } from '../relay/static-modules.mjs';

const PHARMACY = {
  id: 'pharmacie-langue', name: 'Pharmacie Langue', address: '1 rue Test', city: 'Montréal',
  phone: '5145550100', timezone: 'America/Toronto', weeklyHours: Array(7).fill(null), closedDays: [],
};
const KEY_ID = 'fedcba9876543210fedcba9876543210';
const PUBLIC = { reason: 'Motif de test', forSelf: 'self' };
const PRIVATE = { fullName: 'Patient Langue', phone: '5145550199', priorFile: 'no' };

function fixture() {
  const store = new ConsultationStore(':memory:');
  store.ensurePharmacy(PHARMACY.id, PHARMACY.name);
  const intakeStore = new IntakeStore(':memory:');
  const now = new Date('2026-11-18T14:00:00Z');
  const service = createIntakeService({
    intakeStore, store, pharmacy: PHARMACY, now: () => now,
    settings: { trackingTtlMs: 7 * 24 * 60 * 60 * 1000, keyId: KEY_ID },
  });
  const verified = service.verifyKey({ code: KEY_ID });
  assert.equal(verified.ok, true);
  return { store, intakeStore, service, keyVerification: verified.keyVerification };
}

test('legacy invitation definition keeps date-of-birth and optional RAMQ guidance', () => {
  const { service, keyVerification } = fixture();
  const created = service.createIntake({ locale: 'fr', keyVerification });
  assert.equal(created.ok, true, JSON.stringify(created));
  const identity = created.definition.identity;
  assert.equal(identity.find((field) => field.id === 'dateOfBirth').hint, 'Format : AAAA-MM-JJ.');
  assert.equal(identity.find((field) => field.id === 'ramq').hint, 'Facultatif. Quatre lettres, puis huit chiffres.');
  assert.match(identity.find((field) => field.id === 'ramq').label, /RAMQ/);
});

test('every data-i18n key used by the intake page exists in all eight patient locales', async () => {
  const source = (await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8'))
    .replace(/^import .*$/gm, '')
    .replace(/\ninit\(\);\s*$/, '\n');
  const context = vm.createContext({});
  vm.runInContext(source, context, { filename: 'intake.js' });
  const STATIC = vm.runInContext('STATIC', context);
  const html = await fs.readFile(new URL('../site/formulaire.html', import.meta.url), 'utf8');
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n(?:-placeholder|-aria-label)?="([^"]+)"/g)) keys.add(match[1]);
  // The prior/pending views and the stage buttons are the specific regression surface.
  for (const key of ['priorTitle', 'priorLegend', 'priorYes', 'priorNo', 'priorUnsure', 'priorContinue',
    'pendingTitle', 'pendingRetry', 'expiredRestart', 'pendingHoldNote', 'stageBack', 'stageNext',
    'searchPlaceholder', 'searchHint', 'pharmacistLink']) {
    assert.equal(keys.has(key), true, `formulaire.html is missing data-i18n="${key}"`);
  }
  for (const locale of LOCALES) {
    assert.ok(STATIC[locale], locale);
    assert.ok(INTAKE_COPY[locale], locale);
    for (const extraKey of [
      'lookupError', 'directoryEmpty', 'noMatch',
      'addPhotoBtn', 'photoPrivacyNote', 'removePhotoBtn', 'photoPreviewAlt', 'photoSizeUnit', 'datePlaceholder',
      'extraSymptomsSummary', 'receiptEmailSend',
      'phoneHandoffBtn', 'phoneHandoffTitle', 'phoneHandoffDesc', 'phoneHandoffQrAlt', 'phoneHandoffNote',
      'phoneHandoffCopy', 'phoneHandoffCopied', 'phoneHandoffCopyFail', 'phoneHandoffClose',
    ]) {
      assert.ok(STATIC[locale][extraKey], `${locale}:${extraKey}`);
    }
    assert.equal(STATIC[locale].refreshQuestionsBtn, undefined, `${locale}: refreshQuestionsBtn removed`);
    assert.match(STATIC[locale].nonUrgentNotice, /911/);
    assert.match(STATIC[locale].nonUrgentNotice, /811/);
    // A page label resolves either from the static pre-form copy or from the encrypted definition copy.
    for (const key of keys) {
      assert.ok(STATIC[locale][key] || INTAKE_COPY[locale][key], `${locale}:${key}`);
    }
  }
  for (const stateKey of ['directoryEmpty', 'noMatch', 'lookupError']) {
    assert.match(STATIC.fr[stateKey], /appelez votre pharmacie à son numéro habituel\.$/i, stateKey);
  }
  assert.notEqual(STATIC.fr.directoryEmpty, STATIC.fr.noMatch);
  assert.notEqual(STATIC.fr.noMatch, STATIC.fr.lookupError);
  assert.notEqual(STATIC.fr.directoryEmpty, STATIC.fr.lookupError);
  assert.equal(html.includes('ai-questions-refresh'), false, 'formulaire.html must remove ai-questions-refresh');
  assert.ok(html.includes('id="phone-handoff-btn"'), 'formulaire.html must include phone-handoff-btn');
  assert.ok(html.includes('id="phone-handoff-dialog"'), 'formulaire.html must include phone-handoff-dialog');
  assert.ok(html.includes('id="phone-handoff-qr"'), 'formulaire.html must include phone-handoff-qr');
  // Voice dictation (SpeechRecognition) is removed across intake and dashboard runtime assets.
  const rawIntakeJs = await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8');
  const tableauHtml = await fs.readFile(new URL('../site/tableau.html', import.meta.url), 'utf8');
  const tableauJs = await fs.readFile(new URL('../site/tableau.js', import.meta.url), 'utf8');
  for (const [name, content] of [
    ['formulaire.html', html],
    ['intake.js', rawIntakeJs],
    ['tableau.html', tableauHtml],
    ['tableau.js', tableauJs],
  ]) {
    assert.doesNotMatch(content, /SpeechRecognition|webkitSpeechRecognition|intake-dictate-btn|pharmacist-dictate-btn|assisted-dictate-btn/, `${name} must not expose browser voice dictation`);
  }
  assert.equal(STATIC.fr.receiptEmailSend, 'M’envoyer le formulaire par courriel');
  assert.equal(STATIC.en.receiptEmailSend, 'Email me the form');
  assert.doesNotMatch(STATIC.en.receiptEmailSend, /\bQR\b/);
  assert.doesNotMatch(STATIC.fr.receiptEmailSend, /\bQR\b/);
});

test('intake no longer carries the pre-entry validation banner; the no-real-data notice stays in Documents', async () => {
  const html = await fs.readFile(new URL('../site/formulaire.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /validationNotice|validation-notice/);
  for (const locale of LOCALES) {
    assert.equal(INTAKE_COPY[locale].validationNotice, undefined, locale);
    assert.equal(typeof INTAKE_COPY[locale].formTitle, 'string', locale);
  }
  const documents = await fs.readFile(new URL('../site/documents.html', import.meta.url), 'utf8');
  const patient = await fs.readFile(new URL('../site/patient.html', import.meta.url), 'utf8');
  assert.match(documents, /Projet Pharmasoins/);
  assert.match(documents, /Aucune donnée patient réelle/);
  assert.ok(documents.indexOf('Aucune donnée patient réelle') > documents.indexOf('id="confidentialite"'),
    'the no-real-data notice lives only inside the privacy section');
  assert.match(patient, /Remplissez le formulaire en quelques minutes[\s\S]*href="\/formulaire\?lang=fr"/);
});

test('the final QR banner warns in all eight locales and never claims exclusive pharmacy access', () => {
  const warning = {
    fr: 'aucun renseignement de santé réel', en: 'do not enter any real health information',
    vi: 'không nhập bất kỳ thông tin sức khỏe thật nào', es: 'no introduzca información de salud real',
    el: 'μην εισάγετε πραγματικές πληροφορίες υγείας', it: 'non inserire informazioni sanitarie reali',
    'zh-Hans': '请勿输入任何真实健康信息', 'zh-Hant': '請勿輸入任何真實健康資訊',
  };
  const exclusive = [
    'accès réservé', 'only the chosen pharmacy has access', 'solo la farmacia elegida accede',
    'πρόσβαση μόνο στο επιλεγμένο', 'accesso solo alla farmacia scelta',
    '仅所选药房可访问', '僅所選藥局可存取',
  ];
  const central = i18nSource();
  for (const locale of LOCALES) {
    const banner = CATALOG[locale]?.banner ?? '';
    assert.ok(banner.includes(warning[locale]), `${locale}: ${banner}`);
    for (const phrase of exclusive) assert.equal(banner.includes(phrase), false, `${locale}: ${banner}`);
    assert.ok(central.includes(JSON.stringify(banner).slice(1, -1)), `central i18n is missing the ${locale} banner`);
  }
});

test('the language can be changed after intake.create and keeps answers and revision', () => {
  const fixtureInstance = fixture();
  const { service, store, keyVerification } = fixtureInstance;
  const created = service.createIntake({ locale: 'fr', keyVerification });
  assert.equal(created.ok, true, JSON.stringify(created));
  const capability = created.capability;
  const saved = service.save({
    capability, revision: 0, publicAnswers: PUBLIC, privateAnswers: PRIVATE, operationId: 'op_locale_1',
  });
  assert.equal(saved.ok, true, JSON.stringify(saved));

  const loaded = service.load({ capability, locale: 'en' });
  assert.equal(loaded.ok, true, JSON.stringify(loaded));
  assert.equal(loaded.revision, 1, 'switching language does not touch the answer revision');
  assert.equal(loaded.publicAnswers.reason, PUBLIC.reason);
  assert.equal(loaded.privateAnswers.fullName, PRIVATE.fullName);
  assert.equal(loaded.definition.locale, 'en');
  assert.equal(loaded.definition.translation, 'authored');
  const frReason = created.definition.questions.find((question) => question.id === 'reason').label;
  const enReason = loaded.definition.questions.find((question) => question.id === 'reason').label;
  assert.ok(enReason);
  assert.notEqual(enReason, frReason, 'the form labels are localized, not only the chrome');

  // An unsupported locale never blanks the stored language.
  assert.equal(service.load({ capability, locale: 'xx' }).definition.locale, 'en');

  const submitted = service.submit({
    capability, revision: 1, publicAnswers: PUBLIC, privateAnswers: PRIVATE,
    submissionId: 'sub_locale_000001', consent: true, locale: 'es',
  });
  assert.equal(submitted.ok, true, JSON.stringify(submitted));
  const row = store.db.prepare('SELECT locale FROM consultations').get();
  assert.equal(row.locale, 'es', 'the submitted case carries the language the patient last chose');
  assert.equal(fixtureInstance.intakeStore.getCase(fixtureInstance.intakeStore.db.prepare('SELECT id FROM intake_cases').get().id).locale, 'es');
});

test('an empty directory with an empty search does not claim a phone-number mismatch', async () => {
  const source = await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8');
  assert.equal((source.match(/directoryEmpty:/g) ?? []).length, 8);
  assert.match(source, /query \? t\('noMatch'\) : t\('directoryEmpty'\)/);
});

test('the no-match message covers name, city and phone in all locales', async () => {
  const source = await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8');
  assert.equal((source.match(/noMatch:/g) ?? []).length, 8);
  const fr = source.slice(source.indexOf("  fr: {"));
  const frNoMatch = fr.match(/noMatch: '([^']+)'/)[1];
  assert.match(frNoMatch, /nom/);
  assert.match(frNoMatch, /ville/);
  assert.match(frNoMatch, /num/);
});
