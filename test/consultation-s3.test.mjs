// Slice S3 + overhaul identity rules: conditional RAMQ, mandatory name/phone/sex, explicit intolerances, no-card fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { deriveRamq, normalizeRamq } from '../clinical/shared/ramq.mjs';
import { normalizeHandoff, standaloneDefinition } from '../clinical/consultation/handoff-definition.mjs';
import { consultationStates, needsIdentityConfirmation, renderAnswers, renderPharmacistSummary } from '../site/consultation-display.js';

const base = () => ({
  locale: 'fr', intent: null, storageConsent: true,
  answers: { reason: 'Motif synthétique' },
  identity: { fullName: 'Camille Exemple', phone: '5145550199', ramq: 'ABCD95031500', sex: 'female', dateOfBirth: '1995-03-15' },
});

test('valid RAMQ identity requires name, phone, explicit sex and a confirmed birth date', () => {
  const normalized = normalizeHandoff(base());
  assert.ok(normalized);
  assert.equal(normalized.identity.ramq, 'ABCD95031500');
  assert.equal(normalized.identity.dateOfBirth, '1995-03-15');
  assert.equal(normalized.identity.sex, 'female');
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, sex: '' } }), null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, sex: 'undisclosed' } }), null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, phone: '' } }), null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, fullName: '' } }), null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, dateOfBirth: '' } }), null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, dateOfBirth: '1995-03-16' } }), null);
});

test('invalid RAMQ markers and calendar dates are refused', () => {
  for (const ramq of ['ABCD00001500', 'ABCD95131500', 'ABCD95033200', 'ABCD01022900', '1234ABCD5678']) {
    // The raw normalizer rejects non-RAMQ shapes; the calendar cases are rejected by derivation.
    const derived = deriveRamq(ramq);
    assert.equal(derived.ok, false, ramq);
    assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, ramq } }), null, ramq);
  }
  assert.equal(normalizeRamq('ABCD95031500'), 'ABCD95031500');
  assert.equal(normalizeRamq('abcd 9503 1500'), 'ABCD95031500');
  // Marker 1 is a valid male January; marker 0 is never accepted.
  assert.equal(deriveRamq('ABCD01011500').ok, true);
  assert.equal(deriveRamq('ABCD01011500').dob, '2001-01-15');
  assert.equal(deriveRamq('ABCD00001500').ok, false);
});

test('an ambiguous century asks for a choice and is never guessed', () => {
  const derived = deriveRamq('ABCD20011500', { now: new Date('2026-11-18T12:00:00Z') });
  assert.equal(derived.ambiguous, true);
  assert.deepEqual(derived.centuryCandidates, ['1920-01-15', '2020-01-15']);
  assert.equal(derived.dob, null);
  assert.equal(normalizeHandoff({ ...base(), identity: { ...base().identity, ramq: 'ABCD20011500', dateOfBirth: '' } }), null);
  for (const dob of derived.centuryCandidates) {
    assert.ok(normalizeHandoff({ ...base(), identity: { ...base().identity, ramq: 'ABCD20011500', dateOfBirth: dob } }));
  }
});

test('without a RAMQ card the birth date, address and postal code are required', () => {
  const noCard = { ...base(), identity: { fullName: 'Camille Exemple', phone: '5145550199', sex: 'female', dateOfBirth: '1985-03-12', address: '1 rue Fictive', postalCode: 'h1a1a1' } };
  const normalized = normalizeHandoff(noCard);
  assert.ok(normalized);
  assert.equal(normalized.identity.postalCode, 'H1A 1A1');
  assert.equal(normalized.identity.ramq, undefined);
  for (const identity of [
    { ...noCard.identity, dateOfBirth: '' },
    { ...noCard.identity, address: '' },
    { ...noCard.identity, postalCode: '' },
    { ...noCard.identity, postalCode: 'H1A' },
    { ...noCard.identity, dateOfBirth: '1985-02-30' },
  ]) assert.equal(normalizeHandoff({ ...noCard, identity }), null);
  // Address and postal code stay optional when a RAMQ number is supplied.
  assert.ok(normalizeHandoff({ ...base(), identity: { ...base().identity, address: '', postalCode: '' } }));
});

test('every locale exposes the S3+overhaul identity fields and localizes them cleanly', () => {
  for (const locale of ['fr', 'en', 'vi', 'zh-Hans', 'zh-Hant', 'es', 'el', 'it']) {
    const definition = standaloneDefinition(locale);
    const ids = definition.identity.map((field) => field.id);
    for (const id of ['firstName', 'lastName', 'phone', 'ramq', 'sex', 'dateOfBirth', 'address', 'postalCode', 'allergies', 'intolerances', 'dueDate']) assert.ok(ids.includes(id), `${locale}:${id}`);
    assert.equal(ids.includes('priorFile'), false, locale);
    assert.equal(ids.includes('fullName'), false, `${locale}:fullName is derived`);
    assert.equal(ids.includes('limitations'), false, `${locale}:limitations is retired`);
    const required = definition.identity.filter((field) => field.required).map((field) => field.id).sort();
    assert.deepEqual(required, ['firstName', 'lastName', 'phone', 'ramq', 'sex'], locale);
    for (const id of ['phone', 'ramq', 'dateOfBirth', 'address', 'postalCode', 'allergies', 'intolerances']) {
      assert.equal(definition.identity.find((field) => field.id === id).hint, '', `${locale}:${id} hint`);
    }
    const postal = definition.identity.find((field) => field.id === 'postalCode');
    assert.ok(postal.label, `${locale}:postal`);
    assert.ok(definition.identityLabels.dateOfBirth && definition.identityLabels.sex, locale);
  }
  const fr = standaloneDefinition('fr');
  assert.equal(fr.identity.find((field) => field.id === 'allergies').label, 'Allergies');
  assert.equal(fr.identity.find((field) => field.id === 'intolerances').label, 'Intolérances');
  assert.equal(fr.identity.find((field) => field.id === 'firstName').label, 'Prénom');
  assert.equal(fr.identity.find((field) => field.id === 'lastName').label, 'Nom');
  assert.equal(fr.identity.find((field) => field.id === 'dueDate').label, 'Date d’accouchement prévue');
  assert.equal(fr.identity.find((field) => field.id === 'phone').hint, '');
  assert.equal(fr.identity.find((field) => field.id === 'ramq').hint, '');
});

test('explicit sex is preserved across pending answers and unused formatter import is gone', async () => {
  const source = await fs.readFile(new URL('../site/intake.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /formatRamq/);
  assert.match(source, /function adoptPendingAnswers\(pending\) \{[\s\S]*?state\.privateAnswers = \{ \.\.\.\(pending\.privateAnswers \?\? \{\}\) \}/);
});

test('patient display masks RAMQ and localizes DOB while pharmacist display keeps the grouped number', () => {
  const node = (tag) => ({ tag, children: [], textContent: '', replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } });
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => node(tag) };
  try {
    const definition = {
      intent: { label: 'Catégorie', values: [] },
      identity: [{ id: 'ramq', label: 'RAMQ' }, { id: 'dateOfBirth', label: 'Date de naissance' }],
      questions: [],
    };
    const form = { identity: { ramq: 'ABCD85031234', dateOfBirth: '1985-03-12' }, answers: {} };
    const patientHost = node('dl');
    renderAnswers(patientHost, form, definition, { maskRamq: true, locale: 'fr' });
    const patient = patientHost.children.map((entry) => entry.textContent).join('|');
    assert.match(patient, /ABCD •••• 1234/);
    assert.doesNotMatch(patient, /ABCD85031234|ABCD 8503 1234/);
    assert.match(patient, /12 mars 1985/);
    const staffHost = node('dl');
    renderAnswers(staffHost, form, definition);
    const staff = staffHost.children.map((entry) => entry.textContent).join('|');
    assert.match(staff, /ABCD 8503 1234/);
    assert.doesNotMatch(staff, /ABCD •••• 1234/);
    assert.equal(needsIdentityConfirmation({ identity: {} }), true);
    assert.equal(needsIdentityConfirmation({ identity: { address: '1 rue Fictive' } }), false);
  } finally {
    globalThis.document = previous;
  }
});

test('renderAnswers shows an attached photo as a data-URL image without leaking it into identity fields', () => {
  const node = (tag) => ({ tag, children: [], textContent: '', replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } });
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => node(tag) };
  try {
    const definition = { intent: { label: 'Catégorie', values: [] }, identity: [], questions: [] };
    const dataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
    const form = {
      identity: {},
      answers: { photoAttachment: { dataUrl, width: 800, height: 600, bytes: 12 } },
    };
    const host = node('dl');
    renderAnswers(host, form, definition, { locale: 'fr' });
    const termIndex = host.children.findIndex((entry) => entry.textContent === 'Photo jointe');
    assert.ok(termIndex >= 0, 'photo label is rendered');
    const value = host.children[termIndex + 1];
    const img = value.children.find((entry) => entry.tag === 'img');
    assert.equal(img?.src, dataUrl);
    assert.equal(img?.className, 'answer-photo');
    assert.equal(img?.loading, 'lazy');
    const link = value.children.find((entry) => entry.tag === 'a');
    assert.equal(link?.download, 'photo-jointe.jpg');
    assert.equal(value.textContent, '', 'photo is not serialized as text');
  } finally {
    globalThis.document = previous;
  }
});

test('renderPharmacistSummary classifies negative intolerances as ok and missing answers as missing', () => {
  const makeNode = (tag) => ({
    tag,
    className: '',
    textContent: '',
    dataset: {},
    children: [],
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
  });
  const walk = (n, out = []) => {
    out.push(n);
    for (const c of n.children ?? []) walk(c, out);
    return out;
  };
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => makeNode(tag) };
  try {
    const host = makeNode('div');
    const definition = {
      intent: { label: 'Catégorie', values: [] },
      identity: [],
      questions: [
        { id: 'smoking', label: 'Tabac', choices: [{ value: 'yes', label: 'Oui' }, { value: 'no', label: 'Non' }] },
        { id: 'alcohol', label: 'Alcool', choices: [{ value: 'yes', label: 'Oui' }, { value: 'no', label: 'Non' }] },
      ],
    };
    renderPharmacistSummary(host, {
      identity: {
        firstName: 'Jean',
        lastName: 'Test',
        allergies: 'Pénicilline',
        intolerances: 'Aucune intolérance connue',
      },
      answers: { smoking: 'no' },
    }, definition, { caseCode: 'PS-0001-0002', age: 40 });

    const chips = walk(host).filter((n) => n.className === 'safety-chip');
    const byLabel = new Map(chips.map((c) => [c.children[0].textContent, c]));
    assert.equal(byLabel.get('Allergies').dataset.alert, 'high');
    assert.equal(byLabel.get('Intolérances').dataset.alert, 'ok');
    assert.equal(byLabel.get('Tabac').dataset.alert, 'ok');
    assert.equal(byLabel.get('Alcool').dataset.alert, 'missing');
    assert.equal(byLabel.get('Alcool').children[1].textContent, 'Non précisé');
  } finally {
    globalThis.document = previous;
  }
});

test('the shared consultation states include the explicit refused and terminal states', () => {
  assert.equal(consultationStates.refused, 'Refusée par la pharmacie');
  assert.equal(consultationStates.received, 'Reçue par la pharmacie');
  assert.equal(consultationStates.done, 'Terminée');
  assert.deepEqual(
    Object.keys(consultationStates).sort(),
    ['callback', 'cancelled', 'done', 'received', 'refused', 'unreachable'],
  );
});

test('masked patient display omits DOB, masks phone digits, names and RAMQ', () => {
  const node = (tag) => ({ tag, children: [], textContent: '', replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); } });
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => node(tag) };
  try {
    const definition = {
      intent: { label: 'Catégorie', values: [] },
      identity: [
        { id: 'firstName', label: 'Prénom' },
        { id: 'lastName', label: 'Nom' },
        { id: 'phone', label: 'Téléphone' },
        { id: 'dateOfBirth', label: 'Date de naissance' },
        { id: 'ramq', label: 'RAMQ' },
      ],
      questions: [],
      fullNameLabel: 'Nom complet',
    };
    const form = {
      identity: {
        firstName: 'Jean', lastName: 'Tremblay', phone: '514-555-0142',
        dateOfBirth: '1995-03-15', ramq: 'ABCD95031500',
      },
      answers: {},
    };
    const host = node('dl');
    renderAnswers(host, form, definition, { maskRamq: true, maskIdentity: true, locale: 'fr' });
    const text = host.children.map((entry) => entry.textContent).join('|');
    // The birth date label and value are completely absent from the patient view.
    assert.equal(host.children.some((entry) => entry.textContent === 'Date de naissance'), false);
    assert.equal(text.includes('1995'), false);
    assert.equal(text.includes('15 mars 1995'), false);
    // Each name word keeps only its first character.
    assert.match(text, /J••••/);
    assert.match(text, /T••••/);
    assert.doesNotMatch(text, /Jean|Tremblay/);
    // Only the final two phone digits remain, original separators preserved.
    assert.match(text, /•••-•••-••42/);
    assert.doesNotMatch(text, /514-555-0142/);
    // RAMQ stays grouped but hides the birth segment.
    assert.match(text, /ABCD •••• 1500/);
    assert.doesNotMatch(text, /ABCD95031500|ABCD 9503 1500/);

    // Legacy single-field cases mask the derived full name the same way.
    const legacy = { identity: { fullName: 'Camille Exemple' }, answers: {} };
    const legacyHost = node('dl');
    renderAnswers(legacyHost, legacy, definition, { maskRamq: true, maskIdentity: true, locale: 'fr' });
    const legacyText = legacyHost.children.map((entry) => entry.textContent).join('|');
    assert.match(legacyText, /C•••• E••••/);
    assert.doesNotMatch(legacyText, /Camille|Exemple/);
  } finally {
    globalThis.document = previous;
  }
});

test('negative intolerance tokens classify as ok and translated overlays keep the original text collapsible', () => {
  const makeNode = (tag) => ({
    tag,
    className: '',
    textContent: '',
    dataset: {},
    children: [],
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
  });
  const walk = (n, out = []) => {
    out.push(n);
    for (const c of n.children ?? []) walk(c, out);
    return out;
  };
  const previous = globalThis.document;
  globalThis.document = { createElement: (tag) => makeNode(tag) };
  try {
    const definition = { intent: { label: 'Catégorie', values: [] }, identity: [], questions: [] };

    // Every locale form of "no" is treated as an explicit negative, never as a finding.
    for (const token of ['khong', 'οχι', 'Non', 'No']) {
      const host = makeNode('div');
      renderPharmacistSummary(host, { identity: { intolerances: token }, answers: {} }, definition, { caseCode: 'PS-0001-0002', age: 40 });
      const chip = walk(host).find((n) => n.className === 'safety-chip' && n.children[0]?.textContent === 'Intolérances');
      assert.ok(chip, token);
      assert.equal(chip.dataset.alert, 'ok', token);
      assert.equal(chip.children[1].textContent, token);
    }

    const host = makeNode('div');
    renderPharmacistSummary(host, {
      identity: { allergies: 'Pénicilline', intolerances: 'Aucune intolérance connue' },
      answers: { reason: 'Motif original en français' },
    }, definition, {
      caseCode: 'PS-0001-0002',
      age: 40,
      locale: 'en',
      translated: {
        sourceLocale: 'fr',
        targetLocale: 'en',
        motif: 'Original reason in English',
        clinicalTexts: { allergies: 'Penicillin', intolerances: 'No known intolerance' },
      },
    });
    const all = walk(host);
    const chips = all.filter((n) => n.className === 'safety-chip');
    const byLabel = new Map(chips.map((chip) => [chip.children[0].textContent, chip]));
    assert.equal(byLabel.get('Allergies').children[1].textContent, 'Penicillin');
    assert.equal(byLabel.get('Intolerances').children[1].textContent, 'No known intolerance');
    assert.equal(all.some((n) => n.textContent === 'Original reason in English'), true);
    assert.equal(all.some((n) => n.className === 'summary-translation-badge' && /Translated from: French/.test(n.textContent)), true);

    const ptHost = makeNode('div');
    renderPharmacistSummary(ptHost, {
      identity: { allergies: 'None' },
      answers: { reason: 'Motivo original' },
    }, definition, {
      caseCode: 'PS-0001-0003',
      age: 40,
      locale: 'en',
      translated: {
        sourceLocale: 'pt',
        targetLocale: 'en',
        motif: 'Original reason in English',
      },
    });
    assert.equal(
      walk(ptHost).some((n) => n.className === 'summary-translation-badge' && /Translated from: pt/.test(n.textContent)),
      true,
    );

    const details = all.find((n) => n.tag === 'details' && n.className === 'translation-original');
    assert.ok(details, 'collapsible original text block');
    assert.equal(details.children[0].tag, 'summary');
    assert.equal(details.children[0].textContent, 'Original text');
    const originalText = walk(details).map((n) => n.textContent).join('|');
    assert.match(originalText, /Motif original en français/);
  } finally {
    globalThis.document = previous;
  }
});
