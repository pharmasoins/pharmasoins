// Founder redesign S1/S2 copy parity: eight locales, exact consent elements and no retired labels.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { INTAKE_COPY } from '../clinical/consultation/intake-copy.mjs';
import { CATALOG } from '../clinical/consultation/i18n.mjs';
import { getLocalizedNewFileProtocol } from '../clinical/shared/cou-questions-i18n.mjs';

const LOCALES = ['fr', 'en', 'vi', 'es', 'el', 'it', 'zh-Hans', 'zh-Hant'];

async function handoffCopy() {
  const source = (await fs.readFile(new URL('../site/consultation-handoff-copy.js', import.meta.url), 'utf8'))
    .replace("import { HANDOFF_COPY } from '/handoff-copy.js';", 'const HANDOFF_COPY = new Proxy({}, { get: () => ({}) });')
    .replace(/^export /gm, '');
  const context = vm.createContext({});
  vm.runInContext(source + '\n;globalThis.__copy = handoffCopy;', context);
  return vm.runInContext('__copy', context);
}

test('all eight locales carry the S1/S2 consultation copy and truthful consent wording', async () => {
  const copy = await handoffCopy();
  const encrypted = {
    fr: /chiffrée/i, en: /encrypted/i, vi: /mã hóa/i, es: /cifrada/i,
    el: /κρυπτογραφημένες/i, it: /cifrata/i, 'zh-Hans': /加密/, 'zh-Hant': /加密/,
  };
  const accurate = {
    fr: /exacts/i, en: /accurate/i, vi: /chính xác/i, es: /exacta/i,
    el: /ακριβείς/i, it: /esatte/i, 'zh-Hans': /准确无误/, 'zh-Hant': /準確無誤/,
  };
  for (const locale of LOCALES) {
    const values = copy(locale);
    assert.equal(typeof values.title, 'string', locale);
    assert.equal(typeof values.intro, 'string', locale);
    assert.equal(typeof values.create, 'string', locale);
    assert.equal(typeof values.show, 'string', locale);
    // The consent is truthful: answers stay in the patient's browser until encrypted transmission.
    assert.doesNotMatch(values.storage, /48\s*h|conserve|stores|keeps/i, `${locale} storage no longer claims a 48-hour server retention`);
    assert.match(values.storage, encrypted[locale], `${locale} storage names encrypted transmission`);
    assert.match(values.storage, accurate[locale], `${locale} storage confirms the information is accurate`);
    assert.match(values.storage, /pharmac|farmac|φαρμακ|药房|藥局|nhà thuốc/i, `${locale} storage names the pharmacy`);
    assert.match(values.qrLabel, /QR|二维码|二維碼/i, `${locale} QR label exists`);
    assert.doesNotMatch(values.qrNotice, /48\s*h|conserve|stores|keeps/i, `${locale} QR notice no longer claims a 48-hour server retention`);
    assert.match(values.qrNotice, /QR|二维码|二維碼/i, `${locale} QR notice references the code to present`);
    assert.equal(typeof values.codeNoHealth, 'string', `${locale} code-no-health notice`);
    assert.equal(typeof values.visit, 'string', `${locale} visit label`);
    assert.equal(typeof values.callback, 'string', `${locale} callback label`);
    assert.equal(typeof values.callbackConfirm, 'string', `${locale} callback confirmation`);
    assert.equal(typeof values.linkLabel, 'string', `${locale} link label`);
    assert.equal(typeof values.qrCardTitle, 'string', `${locale} QR card title`);
    assert.equal(typeof values.qrCardStep1, 'string', `${locale} QR card step 1`);
    assert.equal(typeof values.qrCardStep2, 'string', `${locale} QR card step 2`);
    assert.notEqual(values.storage, values.share, `${locale} consents stay distinct`);
    assert.match(values.share, /pharmac|farmac|φαρμακ|药房|藥局|nhà thuốc/i, `${locale} sharing names the pharmacy`);
    assert.match(values.emergency, /911/, locale);
    assert.match(values.emergency, /811/, locale);
  }
  const fr = copy('fr');
  assert.equal(fr.title, 'Demande de consultation');
  assert.equal(copy('en').title, 'Consultation request');
  assert.equal(fr.intro, 'Remplissez le formulaire et remettez-le à votre pharmacien.');
  assert.equal(fr.create, 'Finaliser mon formulaire');
  assert.equal(fr.visit, 'Je suis sur place');
  assert.equal(fr.storage, 'Je confirme que ces renseignements sont exacts et j’accepte qu’ils soient transmis de façon chiffrée à la pharmacie de mon choix.');
  assert.equal(fr.share, 'J’accepte de partager ce formulaire avec la pharmacie sélectionnée.');
  assert.equal(fr.qrLabel, 'Code QR de votre formulaire');
  assert.equal(fr.qrNotice, 'Présentez ce code QR à la pharmacie pour transférer votre demande.');
  assert.equal(fr.callback, 'Demander un rappel');
  assert.equal(fr.callbackConfirm, 'Confirmer la demande de rappel');
  assert.equal(fr.linkLabel, 'Lien pour accéder à votre formulaire :');
  assert.equal(fr.qrCardTitle, 'Demande de consultation');
  assert.equal(fr.qrCardStep1, '1. Présentez ce code QR au comptoir de votre pharmacie.');
  assert.equal(fr.qrCardStep2, '2. Le pharmacien le scanne pour ouvrir votre demande.');
  assert.equal(copy('en').storage, 'I confirm that this information is accurate and agree to transmit it in encrypted form to my chosen pharmacy.');
});

test('the redesigned form keeps the new progress, confirmation and handoff elements and drops retired ones', async () => {
  const html = await fs.readFile(new URL('../site/formulaire.html', import.meta.url), 'utf8');
  for (const present of [
    'id="step-count"',
    'class="progress-bar-row"',
    'id="clear-confirm-dialog"',
    'id="handoff-callback-btn"',
    'id="handoff-link-label"',
  ]) {
    assert.ok(html.includes(present), `formulaire.html must contain ${present}`);
  }
  for (const retired of [
    'ai-privacy-badge',
    'id="edit-handoff"',
    'id="retention-note"',
    'id="handoff-qr-notice"',
    'id="handoff-code-notice"',
    'id="open-receipt-followup"',
    'id="receipt-home"',
  ]) {
    assert.ok(!html.includes(retired), `formulaire.html must not contain ${retired}`);
  }
});

async function followupCopySource() {
  const source = (await fs.readFile(new URL('../site/consultation-followup-copy.js', import.meta.url), 'utf8'))
    .replace("import { HANDOFF_LOCALES } from '/handoff-copy.js';", "const HANDOFF_LOCALES = ['fr','en','vi','es','el','it','zh-Hans','zh-Hant'];")
    .replace(/^export /gm, '');
  const context = vm.createContext({});
  vm.runInContext(source + '\n;globalThis.__followup = followupCopy;', context);
  return vm.runInContext('__followup', context);
}

test('all eight locales carry the S4 draft, requests and addendum copy', async () => {
  const copy = await followupCopySource();
  const keys = ['draftsTitle', 'draftsNote', 'sentTitle', 'sentNote', 'nonSent', 'continueDraft', 'deleteDraft',
    'emptyTwo', 'fillForm', 'savedContact', 'clearContact', 'validUntil', 'codeNoHealth', 'deleteForm',
    'editAnswers', 'claimedNotice', 'addendumTitle', 'addendumAdd', 'addendumFailed', 'addendaTitle',
    'addendumPrefix', 'createNewCode', 'expiredNew', 'revokedNew', 'renewConsentsRequired',
    'choosePrompt', 'previewConsent', 'previewNotice', 'previewButton', 'previewBanner', 'claimCta', 'claimSignin', 'patientCta',
    'previewActivate', 'professionalCta', 'fieldCategory', 'fieldCourse', 'fieldIntensity'];
  for (const locale of LOCALES) {
    const values = copy(locale);
    for (const key of keys) assert.equal(typeof values[key], 'string', `${locale} ${key}`);
  }
  const fr = copy('fr');
  assert.equal(fr.nonSent, 'Non envoyé');
  assert.equal(fr.codeNoHealth, 'Votre code ne contient aucun renseignement de santé.');
  assert.equal(fr.deleteForm, 'Supprimer ce formulaire');
  assert.equal(fr.editAnswers, 'Modifier mes réponses');
});

test('retired test-mode and validation copy is gone from the eight patient catalogs', () => {
  for (const locale of LOCALES) {
    assert.equal(INTAKE_COPY[locale].validationNotice, undefined, locale);
    assert.equal(CATALOG[locale].fields.allergies.includes('('), false, `${locale} allergies label is plain`);
    assert.equal(CATALOG[locale].questions.reason.hint, '', `${locale} reason hint is removed`);
    assert.doesNotMatch(INTAKE_COPY[locale].title, /test|démo|fictif/i, locale);
    assert.doesNotMatch(INTAKE_COPY[locale].safety, /48/, `${locale} safety has no 48-hour response deadline`);
  }
  assert.equal(INTAKE_COPY.fr.formTitle, 'Demande de consultation');
  assert.equal(INTAKE_COPY.fr.review, 'Relire mes réponses');
});

// ---------------------------------------------------------------------------
// Nouveau dossier: category normalization, four fixed intake cards and
// eight-locale template copy in both the browser and shared protocol layers.
// ---------------------------------------------------------------------------

async function intakeSource() {
  return fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8');
}

async function intakeCategoryCopy() {
  const source = await intakeSource();
  const marker = 'const CATEGORY_COPY = {';
  const start = source.indexOf(marker);
  assert.ok(start >= 0, 'CATEGORY_COPY must be declared in intake.js');
  const end = source.indexOf('\n};\n', start);
  assert.ok(end > start, 'CATEGORY_COPY object literal must be closed');
  const literal = source.slice(start + 'const CATEGORY_COPY = '.length, end + 2);
  const context = vm.createContext({});
  vm.runInContext(`globalThis.__categoryCopy = ${literal};`, context);
  return vm.runInContext('__categoryCopy', context);
}

test('intake.js exposes exactly four fixed categories and eight-locale copy including nouveau-dossier', async () => {
  const source = await intakeSource();
  const blockStart = source.indexOf('const INTAKE_CATEGORIES = [');
  const blockEnd = source.indexOf('];', blockStart);
  assert.ok(blockStart >= 0 && blockEnd > blockStart);
  const block = source.slice(blockStart, blockEnd + 2);
  for (const id of ['consultation', 'voyage', 'cou', 'nouveau-dossier']) {
    assert.match(block, new RegExp(`id: '${id.replace('-', '\\-')}'`), `${id} category card must exist`);
  }
  assert.equal((block.match(/id: '/g) || []).length, 4, 'the fixed intake must expose exactly four categories');

  const copy = await intakeCategoryCopy();
  assert.deepEqual(
    Object.keys(copy).sort(),
    ['consultation', 'cou', 'nouveau-dossier', 'voyage'].sort(),
    'category copy must cover the four fixed categories only',
  );
  for (const id of Object.keys(copy)) {
    for (const locale of LOCALES) {
      assert.equal(typeof copy[id][locale]?.title, 'string', `${id}/${locale} title`);
      assert.equal(typeof copy[id][locale]?.desc, 'string', `${id}/${locale} description`);
      assert.ok(copy[id][locale].title.trim().length > 0, `${id}/${locale} title must not be empty`);
    }
  }
  assert.equal(copy['nouveau-dossier'].fr.title, 'Nouveau dossier');
  assert.equal(copy['nouveau-dossier'].en.title, 'New patient file');
  assert.equal(copy['nouveau-dossier']['zh-Hant'].title, '新檔案');

  // The browser offline-topic normalizer must map the category to its own topic.
  assert.match(source, /if \(category === 'nouveau-dossier'\) return 'nouveau-dossier';/);
});

test('the fixed nouveau-dossier template is fully translated in all eight locales', async () => {
  const fr = getLocalizedNewFileProtocol('fr');
  assert.equal(fr.topicLabel, 'Nouveau dossier — Collecte de données');
  const ids = fr.questions.map((question) => question.id);
  assert.equal(ids.length, 8);

  for (const locale of LOCALES) {
    const protocol = getLocalizedNewFileProtocol(locale);
    assert.ok(protocol.topicLabel.trim().length > 3, `${locale} topic label`);
    assert.deepEqual(protocol.questions.map((question) => question.id), ids, `${locale} question ids`);
    for (const question of protocol.questions) {
      assert.ok(question.label && question.label.trim().length >= 5, `${locale} ${question.id} label`);
    }
  }

  // intake.js mirrors the same template inline for the offline/browser path.
  const source = await intakeSource();
  const inlineStart = source.indexOf("  'nouveau-dossier': {", source.indexOf('const OFFLINE_QUESTIONS = {'));
  const inlineEnd = source.indexOf('\n  general: {', inlineStart);
  assert.ok(inlineStart >= 0 && inlineEnd > inlineStart, 'inline nouveau-dossier template must exist');
  const inline = source.slice(inlineStart, inlineEnd);
  assert.match(inline, /nd_conditions/);
  assert.match(inline, /nd_priority_question/);
  for (const locale of LOCALES) {
    const token = locale.includes('-') ? `'${locale}':` : `${locale}:`;
    assert.ok(inline.includes(token), `${locale} inline labels must exist in the nouveau-dossier template`);
  }
});

test('patient consent UI and copy use plain OQLF chiffré wording and expandable details with 911 / 811 summary', async () => {
  const [formHtml, handoffJs, handoffCopyJs, patientHtml, patientJs] = await Promise.all([
    fs.readFile(new URL('../site/formulaire.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/consultation-handoff.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../site/consultation-handoff-copy.js', import.meta.url), 'utf8'),
    fs.readFile(new URL('../clinical/public/consultation/patient.html', import.meta.url), 'utf8'),
    fs.readFile(new URL('../clinical/public/consultation/patient.js', import.meta.url), 'utf8'),
  ]);

  for (const [label, src] of [
    ['formulaire.html', formHtml],
    ['consultation-handoff.js', handoffJs],
    ['consultation-handoff-copy.js', handoffCopyJs],
    ['patient.html', patientHtml],
  ]) {
    assert.doesNotMatch(src, /\(PL 67\)|\(RGAM\)|\bRPRP\b/i, `${label} removes legal jargon`);
  }
  assert.doesNotMatch(formHtml, /encrypté/i, 'formulaire.html uses OQLF chiffré instead of encrypté');
  assert.doesNotMatch(handoffJs, /encrypté/i, 'consultation-handoff.js uses OQLF chiffré instead of encrypté');
  assert.doesNotMatch(handoffCopyJs, /encrypté/i, 'consultation-handoff-copy.js uses OQLF chiffré instead of encrypté');

  for (const [label, html] of [['formulaire.html', formHtml], ['patient.html', patientHtml]]) {
    assert.match(html, /<details[^>]+id="patient-privacy-consent-details"/, `${label} has collapsible consent details`);
    assert.match(html, /id="patient-privacy-consent-summary"/, `${label} has consent summary`);
  }
  assert.match(formHtml, /href="tel:911"[\s\S]*href="tel:811"/, 'formulaire.html keeps top 911 and 811 links visible');
  assert.doesNotMatch(formHtml, /id="patient-privacy-consent-summary"[^>]*>[^<]*(?:911|811)/, 'formulaire.html consent summary avoids repeating 911/811');
  assert.match(formHtml, /<!--email_off-->[\s\S]*?confidentialite@pharmasoins\.ca[\s\S]*?<!--\/email_off-->/);

  for (const [label, js] of [['consultation-handoff.js', handoffJs], ['patient.js', patientJs]]) {
    const start = js.indexOf('const PRIVACY_CONSENT_COPY = {');
    const end = js.indexOf('\n};', start);
    assert.ok(start >= 0 && end > start, `${label} declares PRIVACY_CONSENT_COPY`);
    const block = js.slice(start, end + 3);
    assert.doesNotMatch(block, /\(PL 67\)|\(RGAM\)|\bRPRP\b|encrypté/i, `${label} consent copy removes jargon and anglicism encrypté`);
    assert.match(block, /summaryLine:/);
    assert.match(block, /toggleOpen:/);
    assert.match(block, /toggleClose:/);
    if (label === 'consultation-handoff.js') {
      assert.doesNotMatch(block, /\b911\b|\b811\b/, 'consultation-handoff.js consent block avoids repeating 911/811');
    } else {
      assert.match(block, /Info-Santé 811/);
      assert.match(block, /911/);
    }
  }
});
