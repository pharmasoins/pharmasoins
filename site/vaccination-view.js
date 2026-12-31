// Multi-tenant clinical vaccination dashboard module mounted inside staff.html.
// Shares CSRF, role checks, and session lifecycle with staff.js; enforces strict CSP (no inline
// styles/handlers/scripts) and supports AES-256-GCM encrypted backup export and two-step restore.

const POLL_MS = 5000;
const MANUAL_DOSE_VACCINES = {
  hepA: 'Hep A',
  hepB: 'Hep B',
  hepAB: 'Hep A+B',
  dcat: 'dcaT',
  vph: 'VPH',
};
const MANUAL_DOSE_VACCINES_EN = {
  hepA: 'Hep A',
  hepB: 'Hep B',
  hepAB: 'Hep A+B',
  dcat: 'Tdap',
  vph: 'HPV',
};
const manualVaccineName = (key) => (isVaccEn() ? MANUAL_DOSE_VACCINES_EN[key] : MANUAL_DOSE_VACCINES[key]) || MANUAL_DOSE_VACCINES[key] || key;
const MANUAL_VACCINE_KEYS = Object.keys(MANUAL_DOSE_VACCINES);
const VACCINE_KEYS = ['grippe', 'covid', 'pneumonie', 'zona', 'vrs', ...MANUAL_VACCINE_KEYS, 'other'];
const STATUS_LABELS = {
  a_appeler: 'À appeler',
  a_confirmer: 'À confirmer',
  planifie: 'Planifié',
  present: 'Présent',
  vaccine: 'Vacciné',
  absent: 'Absent',
  reporte: 'Reporté',
  annule: 'Annulé',
};
const STATUS_LABELS_EN = {
  a_appeler: 'To call',
  a_confirmer: 'To confirm',
  planifie: 'Scheduled',
  present: 'Arrived',
  vaccine: 'Vaccinated',
  absent: 'No-show',
  reporte: 'Rescheduled',
  annule: 'Cancelled',
};
const isVaccEn = () => document.documentElement?.dataset?.siteLang === 'en';
const vaccStatusLabel = (status) => (isVaccEn() ? (STATUS_LABELS_EN[status] || STATUS_LABELS[status] || status) : (STATUS_LABELS[status] || status));
const PRE_IMMUNIZATION_QUESTIONS = [
  ['health', 'Avez-vous un problème de santé nécessitant un suivi médical, prenez-vous des médicaments ou votre état de santé a-t-il changé récemment ?'],
  ['immunosuppression', 'Votre système immunitaire est-il affaibli par une maladie ou par des médicaments ?'],
  ['reactions', 'Avez-vous déjà eu une réaction allergique grave ou une réaction après un vaccin nécessitant des soins médicaux ?'],
  ['coagulation', 'Avez-vous un trouble de la coagulation ou prenez-vous un anticoagulant ?'],
  ['bloodProducts', 'Avez-vous reçu une transfusion ou des immunoglobulines dans les 11 derniers mois, ou un vaccin vivant dans les 4 dernières semaines ?'],
  ['pregnancy', 'Êtes-vous enceinte ou pourriez-vous l’être ?'],
  ['maternalBiologics', 'Pour un nourrisson de moins de 6 mois : sa mère a-t-elle reçu un médicament biologique pendant la grossesse ?'],
  ['precautions', 'Existe-t-il une autre contre-indication ou précaution à vérifier selon le Protocole d’immunisation du Québec (PIQ) ?'],
];
const LOT_VACCINE_LABELS = {
  grippe: 'Grippe',
  covid: 'COVID',
  pneumonie: 'Capvaxive',
  zona: 'Shingrix',
  vrs: 'mRESVIA',
  ...MANUAL_DOSE_VACCINES,
};
const CLINIC_SLOT_START_MINUTES = 9 * 60;
const CLINIC_SLOT_STEP = 3;
const CLINIC_SLOT_CAPACITY = 1;

const vaccineFieldName = (key) => key[0].toUpperCase() + key.slice(1);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function badge(text, classes = '') {
  return el('span', `vacc-badge ${classes}`.trim(), text);
}

function actionButton(text, className, action) {
  const button = el('button', className, text);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

function makeCheckLabel(id, text, className = '') {
  const label = el('label', className);
  const input = document.createElement('input');
  input.id = id;
  input.type = 'checkbox';
  label.append(input, ` ${text}`);
  return label;
}

function makeSelectLabel(labelText, selectId, options, className = '') {
  const label = el('label', className, labelText);
  const select = document.createElement('select');
  select.id = selectId;
  for (const [val, text] of options) select.append(new Option(text, val));
  label.append(select);
  return label;
}

function buildManualVaccinesNodes(prefix = '') {
  const doseOptions = [
    ['', 'Non précisée'],
    ['1', '1re'],
    ['2', '2e'],
    ['3', '3e'],
    ['4', '4e'],
  ];
  return MANUAL_VACCINE_KEYS.map((key) => {
    const label = MANUAL_DOSE_VACCINES[key];
    const field = vaccineFieldName(key);
    const checkId = prefix ? `vacc-interestVaccine${field}` : `vacc-vaccine${field}`;
    const wrapId = prefix ? `vacc-interest${field}DoseWrap` : `vacc-${key}DoseWrap`;
    const selectId = prefix ? `vacc-interest${field}Dose` : `vacc-${key}Dose`;
    const wrap = el('div', 'vacc-manual-vaccine');
    const doseWrap = makeSelectLabel(`Dose ${label}`, selectId, doseOptions, 'vacc-manual-dose hidden');
    doseWrap.id = wrapId;
    wrap.append(makeCheckLabel(checkId, label), doseWrap);
    return wrap;
  });
}

function buildTriageNode(prefix = '') {
  const p = (name) => (prefix ? `vacc-interest${name}` : `vacc-${name[0].toLowerCase()}${name.slice(1)}`);
  const details = el('details', 'vacc-vaccine-triage hidden');
  details.id = p('VaccineTriage');
  details.open = true;

  const summary = el('summary', '', 'Critères d’admissibilité');
  const content = el('div', 'vacc-triage-content');
  content.append(el('p', 'vacc-triage-instruction', 'Cochez les critères auxquels le patient répond oui.'));

  const grippeTriage = el('div', 'vacc-triage-vaccine hidden');
  grippeTriage.id = p('GrippeTriage');
  grippeTriage.append(makeSelectLabel('Produit', p('GrippeProduct'), [
    ['', 'Choisir'],
    ['regulier', 'Fluviral'],
    ['fluzone', 'Fluzone'],
    ['fluad', 'Fluad'],
  ]));
  const grippeQuestions = el('div', 'vacc-clinical-questions hidden');
  grippeQuestions.id = p('GrippeQuestions');
  for (const [wrapKey, inputKey, text] of [
    ['FluadChsldWrap', 'FluadChsld', 'Réside en CHSLD ou RI-SAPA'],
    ['FluChronicConditionWrap', 'FluChronicCondition', 'Maladie ou condition à risque élevé (dont IMC ≥ 40, immunodépression ou risque d’aspiration)'],
    ['FluCollectiveSettingWrap', 'FluCollectiveSetting', 'Réside en CHSLD, RI-SAPA, RPA ou autre milieu collectif pour aînés vulnérables'],
    ['FluPregnantSecondTrimesterWrap', 'FluPregnantSecondTrimester', 'Grossesse de 13 semaines ou plus'],
    ['FluHouseholdRiskWrap', 'FluHouseholdRisk', 'Vit sous le même toit qu’une personne à risque'],
    ['FluHealthcareWorkerWrap', 'FluHealthcareWorker', 'Travaille dans le domaine de la santé'],
  ]) {
    const check = makeCheckLabel(p(inputKey), text, 'vacc-triage-check hidden');
    check.id = p(wrapKey);
    grippeQuestions.append(check);
  }
  grippeTriage.append(grippeQuestions);

  const covidTriage = el('div', 'vacc-triage-vaccine hidden');
  covidTriage.id = p('CovidTriage');
  const covidQuestions = el('div', 'vacc-clinical-questions hidden');
  covidQuestions.id = p('CovidQuestions');
  for (const [inputKey, text] of [
    ['CovidCollectiveSetting', 'Réside en CHSLD, RPA ou autre milieu collectif à forte proportion de personnes aînées ou vulnérables'],
    ['CovidImmunocompromised', 'Est immunodéprimé'],
    ['CovidDialysis', 'Est dialysé'],
    ['CovidChronicCondition', 'Maladie chronique ou condition à risque élevé (dont IMC ≥ 40 ou risque d’aspiration)'],
    ['CovidRemoteCommunity', 'Vit dans une communauté isolée et éloignée (18 ans et plus)'],
    ['CovidPregnant', 'Est enceinte'],
    ['CovidHealthcareWorker', 'Travaille dans le domaine de la santé'],
  ]) {
    covidQuestions.append(makeCheckLabel(p(inputKey), text, 'vacc-triage-check'));
  }
  covidTriage.append(covidQuestions);

  const pneumonieTriage = el('div', 'vacc-triage-vaccine hidden');
  pneumonieTriage.id = p('PneumonieTriage');
  pneumonieTriage.append(
    makeSelectLabel('Dose contre la pneumonie reçue depuis 65 ans ?', p('PneumoniaDoseAfter65'), [
      ['', 'Choisir'],
      ['oui', 'Oui'],
      ['non', 'Non'],
      ['inconnu', 'Inconnu'],
    ]),
    makeCheckLabel(p('PneumoniaWantsCapvaxive'), 'Souhaite Capvaxive malgré une dose reçue depuis 65 ans', 'vacc-triage-check'),
  );

  const zonaTriage = el('div', 'vacc-triage-vaccine hidden');
  zonaTriage.id = p('ZonaTriage');
  const zonaQuestions = el('div', 'vacc-clinical-questions hidden');
  zonaQuestions.id = p('ZonaQuestions');
  zonaQuestions.append(makeCheckLabel(p('ZonaImmunocompromised'), 'Est immunodéprimé', 'vacc-triage-check'));
  zonaTriage.append(zonaQuestions);

  const triageResults = el('div', 'vacc-triage-results');
  triageResults.id = p('TriageResults');

  content.append(grippeTriage, covidTriage, pneumonieTriage, zonaTriage, triageResults);
  details.append(summary, content);
  return details;
}

export function mountVaccinationView(root, { api, getRole, isVisible, beforeRestore, afterRestore }) {
  const tpl = document.getElementById('vacc-workspace-template');
  if (!tpl?.content) throw new Error('Missing #vacc-workspace-template');
  const fragment = tpl.content.cloneNode(true);
  for (const slot of fragment.querySelectorAll('[data-vacc-manual-slot]')) {
    const mode = slot.getAttribute('data-vacc-manual-slot');
    slot.replaceWith(...buildManualVaccinesNodes(mode === 'interest' ? 'interest' : ''));
  }
  for (const slot of fragment.querySelectorAll('[data-vacc-triage-slot]')) {
    const mode = slot.getAttribute('data-vacc-triage-slot');
    slot.replaceWith(buildTriageNode(mode === 'interest' ? 'interest' : ''));
  }
  root.replaceChildren(fragment);

  const $ = (selector) => root.querySelector(selector);

  let appointments = [];
  let interests = [];
  let manifestStamp = '';
  let pollTimer = null;
  let saving = false;
  let mountToken = 0;
  let calendarMonth = '';
  let rangeEnabled = false;
  let rangeAnchor = '';
  let interestScheduleDate = '';
  let lastOverdueId = '';
  let cancelledDayVisible = false;
  let cancelledDayDate = '';
  let pharmacistSettings = { pharmacistName: '', licenseNumber: '' };
  let settingsUpdatedAt = '';
  let settingsDraftUpdatedAt = '';
  let appointmentDetailsDraft = {};
  let interestDetailsDraft = {};
  let clinicalDraftTarget = '';
  let backupStatus = { configured: false, encryptedAtRest: false, legacyImportSupported: false };
  let pendingRestore = null;
  let focusMode = false;
  const pendingShingrix = new Set();
  const modalReturnStack = [];

  function openVaccModal(dialog) {
    if (!dialog || dialog.open) return;
    const modalSelectors = [
      '#vacc-statsDialog',
      '#vacc-settingsDialog',
      '#vacc-interestListDialog',
      '#vacc-interestDialog',
      '#vacc-scheduleInterestDialog',
      '#vacc-clinicalDialog',
      '#vacc-vaccineInfoDialog',
    ];
    const openParent = modalSelectors.map((sel) => $(sel)).find((el) => el && el !== dialog && el.open);
    if (openParent) {
      modalReturnStack.push({ child: dialog, parent: openParent });
      openParent.close();
    }
    dialog.showModal();
  }

  function syncFocusButtonLabel() {
    const btn = $('#vacc-btnFocus');
    if (!btn) return;
    const rawLang = globalThis.window?.pharmasoinsSiteLang?.get?.() || document.documentElement.lang || '';
    const en = String(rawLang).toLowerCase().startsWith('en');
    btn.setAttribute('aria-pressed', String(focusMode));
    btn.textContent = en ? (focusMode ? 'Minimize' : 'Expand') : (focusMode ? 'Réduire' : 'Agrandir');
    btn.title = en
      ? (focusMode ? 'Exit vaccination focus mode' : 'Expand vaccination workspace')
      : (focusMode ? 'Réduire l’espace vaccination' : 'Agrandir l’espace vaccination');
  }

  function setFocusMode(enabled, { persist = true } = {}) {
    focusMode = Boolean(enabled);
    document.body.classList.toggle('vacc-focus-mode', focusMode);
    syncFocusButtonLabel();
    if (persist) {
      try { sessionStorage.setItem('vaccination.focusMode', focusMode ? '1' : '0'); } catch {}
    }
    window.dispatchEvent(new Event('resize'));
  }

  function localDate(date = new Date()) {
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(date.getTime() - offset).toISOString().slice(0, 10);
  }

  function mapRouteToAction(routePath, method, bodyObj) {
    if (routePath === '/backup/status') return { action: 'pharmacy-vaccination-backup-status' };
    if (routePath === '/bootstrap') return { action: 'pharmacy-vaccination-bootstrap' };
    if (routePath === '/manifest') return { action: 'pharmacy-vaccination-manifest' };
    if (routePath === '/settings') {
      return method === 'POST'
        ? { action: 'pharmacy-vaccination-settings', payload: bodyObj }
        : { action: 'pharmacy-vaccination-settings' };
    }
    if (routePath === '/pre-immunization/bulk-review') {
      return { action: 'pharmacy-vaccination-bulk-review', payload: bodyObj };
    }
    if (routePath === '/backup/export') {
      return { action: 'pharmacy-vaccination-backup-export', payload: bodyObj ?? {} };
    }
    if (routePath === '/backup/restore') {
      return { action: 'pharmacy-vaccination-backup-restore', payload: bodyObj };
    }
    let m = /^\/appointments\/([^/]+)\/(save|delete|shingrix-second-dose|return-to-interest)$/.exec(routePath);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const actionMap = {
        save: 'pharmacy-vaccination-appointment-save',
        delete: 'pharmacy-vaccination-appointment-delete',
        'shingrix-second-dose': 'pharmacy-vaccination-shingrix-second',
        'return-to-interest': 'pharmacy-vaccination-return-interest',
      };
      return { action: actionMap[m[2]], payload: { ...(bodyObj || {}), id } };
    }
    m = /^\/interests\/([^/]+)\/(save|delete)$/.exec(routePath);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const action = m[2] === 'save'
        ? 'pharmacy-vaccination-interest-save'
        : 'pharmacy-vaccination-interest-delete';
      return { action, payload: { ...(bodyObj || {}), id } };
    }
    throw new Error(`Action de vaccination inconnue : ${routePath}`);
  }

  async function apiFetch(routePath, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    let parsedBody;
    if (method === 'POST') {
      if (typeof options.body === 'string') {
        parsedBody = options.body ? JSON.parse(options.body) : {};
      } else if (options.body && typeof options.body === 'object') {
        parsedBody = options.body;
      } else {
        parsedBody = {};
      }
    }
    const { action, payload } = mapRouteToAction(routePath, method, parsedBody);
    const data = payload === undefined ? await api(action) : await api(action, payload);
    if (!data || data.ok === false) {
      const code = data?.code;
      const status = code === 'conflict' ? 409
        : code === 'gone' ? 410
        : code === 'unauthorized' ? 401
        : (code === 'intake-unavailable' || code === 'unavailable') ? 503
        : 400;
      const error = new Error(data?.message || `Erreur de synchronisation (${code || status})`);
      error.status = status;
      error.data = data || null;
      throw error;
    }
    return data;
  }

  function setSyncStatus(mode, text) {
    const node = $('#vacc-syncStatus');
    if (!node) return;
    node.className = `vacc-sync-status ${mode}`;
    const en = isVaccEn();
    const mapped = en
      ? (text === 'Synchronisé' ? 'Synced' : (text === 'Synchronisation interrompue' ? 'Sync interrupted' : text))
      : text;
    node.dataset.rawStatus = text;
    node.textContent = mapped;
  }

  function setFormError(message = '') {
    const node = $('#vacc-formError');
    node.textContent = message;
    node.classList.toggle('hidden', !message);
  }

  function setInterestFormError(message = '') {
    const node = $('#vacc-interestFormError');
    node.textContent = message;
    node.classList.toggle('hidden', !message);
  }

  function setScheduleInterestError(message = '') {
    const node = $('#vacc-scheduleInterestError');
    node.textContent = message;
    node.classList.toggle('hidden', !message);
  }

  function setSettingsError(message = '') {
    const node = $('#vacc-settingsError');
    node.textContent = message;
    node.classList.toggle('hidden', !message);
  }

  function showToast(message) {
    const toast = $('#vacc-toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('visible');
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => toast.classList.remove('visible'), 2400);
  }

  function clearPendingRestore() {
    pendingRestore = null;
    $('#vacc-restorePreview').classList.add('hidden');
    $('#vacc-restorePreviewText').textContent = '';
    $('#vacc-btnConfirmRestore').disabled = false;
  }

  function applyRoleAndBackupGates() {
    const pharmacist = getRole?.() === 'pharmacist';
    const configured = Boolean(backupStatus.configured);
    $('#vacc-btnBulkReview').hidden = !pharmacist;
    $('#vacc-btnBulkReview').disabled = !pharmacist;
    $('#vacc-btnExportBackup').disabled = !pharmacist || !configured;
    $('#vacc-btnRestoreBackup').disabled = !pharmacist || !configured;
    $('#vacc-restoreMode').disabled = !pharmacist || !configured;

    if (!pharmacist) {
      $('#vacc-backupNotice').textContent = 'La sauvegarde chiffrée et la révision en lot sont réservées au compte pharmacien.';
      clearPendingRestore();
    } else if (!configured) {
      $('#vacc-backupNotice').textContent = 'Sauvegarde chiffrée indisponible : aucune clé de sauvegarde serveur configurée.';
      clearPendingRestore();
    } else if (backupStatus.legacyImportSupported) {
      $('#vacc-backupNotice').textContent = 'Les sauvegardes de vaccination sont chiffrées et liées à cette pharmacie. En mode dossier local partagé, « Choisir une sauvegarde » accepte aussi un export JSON Réclamacie (reclamacie-vaccination), validé et chiffré localement sans transmission en clair.';
    } else {
      $('#vacc-backupNotice').textContent = 'Les sauvegardes de vaccination sont chiffrées et liées à cette pharmacie (jamais de données patients en clair).';
    }
  }

  async function refreshBackupStatus() {
    const token = mountToken;
    try {
      const status = await apiFetch('/backup/status');
      if (token !== mountToken) return;
      backupStatus = {
        configured: Boolean(status.configured),
        encryptedAtRest: Boolean(status.encryptedAtRest),
        legacyImportSupported: Boolean(status.legacyImportSupported),
      };
    } catch {
      backupStatus = { configured: false, encryptedAtRest: false, legacyImportSupported: false };
    }
    applyRoleAndBackupGates();
  }

  function manualVaccineLabel(record, key) {
    const dose = { 1: '1re', 2: '2e', 3: '3e', 4: '4e' }[record.vaccineDetails?.doseNumbers?.[key]];
    return `${manualVaccineName(key)}${dose ? ` · ${dose} dose` : ''}`;
  }

  function vaccinesFromForm(prefix = '') {
    return Object.fromEntries(VACCINE_KEYS.map((key) => [
      key,
      $(`#vacc-${prefix ? 'interestVaccine' : 'vaccine'}${vaccineFieldName(key)}`).checked,
    ]));
  }

  function fillVaccines(vaccines = {}, prefix = '') {
    VACCINE_KEYS.forEach((key) => {
      $(`#vacc-${prefix ? 'interestVaccine' : 'vaccine'}${vaccineFieldName(key)}`).checked = Boolean(vaccines[key]);
    });
  }

  function clinicalDraft(raw) {
    return {
      answers: Object.fromEntries(PRE_IMMUNIZATION_QUESTIONS.map(([key]) => [key, {
        value: raw?.answers?.[key]?.value || 'non',
        details: raw?.answers?.[key]?.details || '',
      }])),
      consent: {
        informationGiven: true,
        decision: 'consent',
        givenBy: 'patient',
        details: '',
        witness: '',
        ...raw?.consent,
      },
      review: {
        reviewedAt: raw?.review?.reviewedAt || '',
        pharmacistName: raw?.review?.pharmacistName || '',
        licenseNumber: raw?.review?.licenseNumber || '',
        source: raw?.review?.source || '',
      },
    };
  }

  function stampClinicalReview(record) {
    if (!pharmacistSettings.pharmacistName || !pharmacistSettings.licenseNumber) return;
    record.vaccineDetails.preImmunization = {
      ...clinicalDraft(record.vaccineDetails.preImmunization),
      review: {
        reviewedAt: new Date().toISOString(),
        pharmacistName: pharmacistSettings.pharmacistName,
        licenseNumber: pharmacistSettings.licenseNumber,
        source: 'individual',
      },
    };
  }

  function renderClinicalReviewer(review) {
    const configured = pharmacistSettings.pharmacistName && pharmacistSettings.licenseNumber;
    const current = configured
      ? `${pharmacistSettings.pharmacistName} · Permis ${pharmacistSettings.licenseNumber}`
      : 'Pharmacien et permis à configurer dans Paramètres.';
    const previous = review?.reviewedAt
      ? `Dernière révision : ${new Intl.DateTimeFormat('fr-CA', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(review.reviewedAt))} · ${review.pharmacistName} · Permis ${review.licenseNumber}`
      : 'Aucune révision enregistrée.';
    $('#vacc-clinicalReviewer').textContent = `${current}\n${previous}`;
  }

  function openClinicalDialog(target) {
    clinicalDraftTarget = target;
    const details = target === 'interest' ? interestDetailsDraft : appointmentDetailsDraft;
    const draft = clinicalDraft(details.preImmunization);
    const questions = $('#vacc-clinicalAnswers');
    questions.replaceChildren();
    PRE_IMMUNIZATION_QUESTIONS.forEach(([key, text], index) => {
      const row = el('div', 'vacc-clinical-answer');
      const label = el('label', '', `${index + 1}. ${text}`);
      const select = document.createElement('select');
      select.id = `vacc-clinical-${key}`;
      [['non', 'Non'], ['oui', 'Oui'], ['sans-objet', 'Sans objet']].forEach(([value, title]) => select.add(new Option(title, value)));
      select.value = draft.answers[key].value;
      label.append(select);
      const precision = el('label', '', 'Précisions');
      const input = document.createElement('textarea');
      input.id = `vacc-clinical-${key}-details`;
      input.rows = 1;
      input.maxLength = 2000;
      input.value = draft.answers[key].details;
      precision.append(input);
      row.append(label, precision);
      questions.append(row);
    });
    $('#vacc-clinicalInformationGiven').checked = draft.consent.informationGiven;
    $('#vacc-clinicalDecision').value = draft.consent.decision;
    $('#vacc-clinicalGivenBy').value = draft.consent.givenBy;
    $('#vacc-clinicalConsentDetails').value = draft.consent.details;
    $('#vacc-clinicalWitness').value = draft.consent.witness;
    renderClinicalReviewer(draft.review);
    openVaccModal($('#vacc-clinicalDialog'));
  }

  function applyClinicalDraft(event) {
    event.preventDefault();
    const details = clinicalDraftTarget === 'interest' ? interestDetailsDraft : appointmentDetailsDraft;
    const draft = clinicalDraft(details.preImmunization);
    PRE_IMMUNIZATION_QUESTIONS.forEach(([key]) => {
      draft.answers[key] = {
        value: $(`#vacc-clinical-${key}`).value,
        details: $(`#vacc-clinical-${key}-details`).value.trim(),
      };
    });
    draft.consent = {
      informationGiven: $('#vacc-clinicalInformationGiven').checked,
      decision: $('#vacc-clinicalDecision').value,
      givenBy: $('#vacc-clinicalGivenBy').value,
      details: $('#vacc-clinicalConsentDetails').value.trim(),
      witness: $('#vacc-clinicalWitness').value.trim(),
    };
    details.preImmunization = draft;
    $('#vacc-clinicalDialog').close();
  }

  function ageOnDate(birthDate, reference = localDate()) {
    if (!birthDate) return null;
    const birth = new Date(`${birthDate}T12:00:00`);
    const current = new Date(`${reference}T12:00:00`);
    if (Number.isNaN(birth.getTime()) || birth > current) return null;
    let years = current.getFullYear() - birth.getFullYear();
    let months = current.getMonth() - birth.getMonth();
    if (current.getDate() < birth.getDate()) months -= 1;
    if (months < 0) { years -= 1; months += 12; }
    return { years, months: years * 12 + months };
  }

  function formatRamq(value) {
    const raw = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    return [raw.slice(0, 4), raw.slice(4, 8), raw.slice(8, 12)].filter(Boolean).join(' ');
  }

  function deriveBirthDateFromRamq(value, reference = localDate()) {
    const raw = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (!/^[A-Z]{4}\d{8}$/.test(raw)) return { birthDate: '', validDate: false, ambiguous: false };
    const yy = Number(raw.slice(4, 6));
    let month = Number(raw.slice(6, 8));
    const day = Number(raw.slice(8, 10));
    if (month > 50) month -= 50;
    if (month < 1 || month > 12 || day < 1 || day > 31) return { birthDate: '', validDate: false, ambiguous: false };
    const candidates = [1900 + yy, 2000 + yy].flatMap((year) => {
      const birthDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const parsed = new Date(`${birthDate}T12:00:00`);
      if (parsed.getFullYear() !== year || parsed.getMonth() + 1 !== month || parsed.getDate() !== day) return [];
      const age = ageOnDate(birthDate, reference);
      return age && age.years < 120 ? [{ birthDate, age: age.years }] : [];
    });
    if (!candidates.length) return { birthDate: '', validDate: false, ambiguous: false };
    if (candidates.length > 1) return { birthDate: '', validDate: true, ambiguous: true, candidateAges: candidates.map((c) => c.age) };
    return { ...candidates[0], validDate: true, ambiguous: false };
  }

  function formatPhone(value) {
    const raw = String(value || '').trim();
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 10) return `${digits.slice(0, 3)} ${digits.slice(3, 6)}-${digits.slice(6)}`;
    return raw;
  }

  function dateLabel(value) {
    const date = new Date(`${value}T12:00:00`);
    if (Number.isNaN(date.getTime())) return isVaccEn() ? 'Schedule' : 'Horaire';
    return new Intl.DateTimeFormat(isVaccEn() ? 'en-CA' : 'fr-CA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  }

  function shortDateLabel(value) {
    const date = new Date(`${value}T12:00:00`);
    return new Intl.DateTimeFormat(isVaccEn() ? 'en-CA' : 'fr-CA', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
  }

  function fluProductLabel(product) {
    return { regulier: 'Fluviral', fluzone: 'Fluzone', fluad: 'Fluad' }[product] || 'Grippe';
  }

  function isScheduled(appointment) {
    return appointment.status !== 'annule';
  }

  function lotProductKey(vaccine, product = '') {
    return `${vaccine}:${vaccine === 'grippe' ? product || '' : ''}`;
  }

  function activeLots(vaccine, product = '') {
    return (pharmacistSettings.vaccineLots || []).filter(
      (item) => item.active && lotProductKey(item.vaccine, item.product) === lotProductKey(vaccine, product),
    );
  }

  function currentLot(vaccine, product = '') {
    return activeLots(vaccine, product).find((item) => item.current) || null;
  }

  function fillLotVaccineOptions() {
    const select = $('#vacc-lotVaccine');
    if (select.options.length) return;
    Object.entries(LOT_VACCINE_LABELS).forEach(([value, label]) => select.add(new Option(label, value)));
  }

  function renderVaccineLots() {
    const list = $('#vacc-vaccineLots');
    list.replaceChildren();
    const lots = pharmacistSettings.vaccineLots || [];
    if (!lots.length) {
      list.append(el('p', 'vacc-field-hint', 'Aucun lot. Ajoutez ceux reçus avant la clinique.'));
      return;
    }
    const groups = el('div', 'vacc-lot-groups');
    const keys = [];
    lots.forEach((item) => {
      const key = lotProductKey(item.vaccine, item.product);
      if (!keys.includes(key)) keys.push(key);
    });
    keys.forEach((key) => {
      const group = el('section', 'vacc-lot-group');
      const sample = lots.find((item) => lotProductKey(item.vaccine, item.product) === key);
      const product = sample.vaccine === 'grippe' ? ` · ${fluProductLabel(sample.product)}` : '';
      group.append(el('h4', '', `${LOT_VACCINE_LABELS[sample.vaccine] || sample.vaccine}${product}`));
      lots.filter((item) => lotProductKey(item.vaccine, item.product) === key).forEach((item) => {
        const row = el('div', `vacc-lot-row${item.current ? ' is-current' : ''}${item.active ? '' : ' is-hidden'}`);
        const radio = document.createElement('input');
        radio.type = 'radio';
        radio.name = `vacc-current-lot-${key}`;
        radio.checked = item.current;
        radio.disabled = !item.active;
        radio.title = 'Lot actif pour les prochains patients vaccinés';
        radio.setAttribute('aria-label', `Lot actif ${item.lot}`);
        radio.addEventListener('change', () => setCurrentLot(item.id));
        const text = el('span', 'vacc-lot-text', item.lot);
        const hide = actionButton(item.active ? 'Masquer' : 'Réactiver', 'secondary', () => toggleLotActive(item.id));
        const remove = actionButton('Retirer', 'vacc-danger', () => removeLot(item.id));
        remove.hidden = item.active;
        row.append(radio, text, hide, remove);
        group.append(row);
      });
      groups.append(group);
    });
    list.append(groups);
  }

  async function openSettingsDialogRefresh() {
    const token = mountToken;
    const data = await apiFetch('/settings');
    if (token !== mountToken) return;
    pharmacistSettings = data.settings;
    settingsUpdatedAt = data.baseUpdatedAt;
    settingsDraftUpdatedAt = data.baseUpdatedAt;
    $('#vacc-pharmacistName').value = data.settings.pharmacistName;
    $('#vacc-licenseNumber').value = data.settings.licenseNumber;
    renderVaccineLots();
  }

  async function saveLotDraft() {
    if (saving) return;
    saving = true;
    setSettingsError();
    const token = mountToken;
    try {
      const result = await apiFetch('/settings', {
        method: 'POST',
        body: JSON.stringify({ settings: pharmacistSettings, baseUpdatedAt: settingsDraftUpdatedAt }),
      });
      if (token !== mountToken) return;
      pharmacistSettings = result.settings;
      settingsUpdatedAt = result.baseUpdatedAt;
      settingsDraftUpdatedAt = result.baseUpdatedAt;
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      renderVaccineLots();
      render();
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409) {
        await openSettingsDialogRefresh();
        setSettingsError('Paramètres modifiés sur un autre poste. Version récente chargée; vérifiez avant de sauvegarder.');
      } else {
        setSettingsError(`Sauvegarde impossible: ${err.message}`);
      }
    } finally {
      saving = false;
    }
  }

  function lotDraft(mutator) {
    pharmacistSettings = {
      ...pharmacistSettings,
      vaccineLots: mutator([...(pharmacistSettings.vaccineLots || [])]),
    };
    renderVaccineLots();
    return saveLotDraft();
  }

  function setCurrentLot(id) {
    const selected = (pharmacistSettings.vaccineLots || []).find((item) => item.id === id);
    if (!selected) return;
    return lotDraft((lots) => lots.map((item) => ({
      ...item,
      current: lotProductKey(item.vaccine, item.product) === lotProductKey(selected.vaccine, selected.product)
        ? item.id === id
        : item.current,
    })));
  }

  function toggleLotActive(id) {
    return lotDraft((lots) => lots.map((item) => (item.id === id ? { ...item, active: !item.active, current: false } : item)));
  }

  function removeLot(id) {
    return lotDraft((lots) => lots.filter((item) => item.id !== id || item.active));
  }

  function addVaccineLot() {
    const vaccine = $('#vacc-lotVaccine').value;
    const product = vaccine === 'grippe' ? $('#vacc-lotProduct').value : '';
    const lot = $('#vacc-lotNumber').value.trim();
    if (!lot) return setSettingsError('Numéro de lot requis');
    const lots = pharmacistSettings.vaccineLots || [];
    const key = lotProductKey(vaccine, product);
    const hasCurrent = lots.some((item) => item.active && item.current && lotProductKey(item.vaccine, item.product) === key);
    $('#vacc-lotNumber').value = '';
    setSettingsError();
    return lotDraft((items) => [...items, { id: crypto.randomUUID(), vaccine, product, lot, current: !hasCurrent, active: true }]);
  }

  async function openSettingsDialog() {
    setSettingsError();
    clearPendingRestore();
    openVaccModal($('#vacc-settingsDialog'));
    $('#vacc-btnSaveSettings').disabled = true;
    const token = mountToken;
    try {
      await Promise.all([openSettingsDialogRefresh(), refreshBackupStatus()]);
      if (token !== mountToken) return;
      fillLotVaccineOptions();
      renderVaccineLots();
      $('#vacc-btnSaveSettings').disabled = false;
    } catch (err) {
      if (token !== mountToken) return;
      setSettingsError(`Chargement impossible: ${err.message}`);
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (saving) return;
    saving = true;
    $('#vacc-btnSaveSettings').disabled = true;
    setSettingsError();
    const token = mountToken;
    try {
      const result = await apiFetch('/settings', {
        method: 'POST',
        body: JSON.stringify({
          settings: {
            pharmacistName: $('#vacc-pharmacistName').value.trim(),
            licenseNumber: $('#vacc-licenseNumber').value.trim(),
            vaccineLots: pharmacistSettings.vaccineLots || [],
          },
          baseUpdatedAt: settingsDraftUpdatedAt,
        }),
      });
      if (token !== mountToken) return;
      pharmacistSettings = result.settings;
      settingsUpdatedAt = result.baseUpdatedAt;
      settingsDraftUpdatedAt = result.baseUpdatedAt;
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      showToast('Paramètres sauvegardés');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409) {
        try {
          await openSettingsDialogRefresh();
          setSettingsError('Paramètres modifiés sur un autre poste. Version récente chargée; vérifiez avant de sauvegarder.');
        } catch (refreshError) {
          settingsDraftUpdatedAt = null;
          setSettingsError(`Paramètres modifiés sur un autre poste. Rouvrez Paramètres: ${refreshError.message}`);
          return;
        }
      } else {
        setSettingsError(`Sauvegarde impossible: ${err.message}`);
      }
    } finally {
      saving = false;
      if (token === mountToken) {
        $('#vacc-btnSaveSettings').disabled = settingsDraftUpdatedAt === null;
      }
    }
  }

  async function bulkReviewPreImmunization() {
    if (saving || getRole?.() !== 'pharmacist') return;
    const pharmacistName = $('#vacc-pharmacistName').value.trim();
    const licenseNumber = $('#vacc-licenseNumber').value.trim();
    if (!pharmacistName || !licenseNumber) {
      return setSettingsError('Renseignez le nom et le numéro de permis du pharmacien avant la révision en lot.');
    }
    saving = true;
    setSettingsError();
    $('#vacc-btnBulkReview').disabled = true;
    const token = mountToken;
    try {
      const result = await apiFetch('/pre-immunization/bulk-review', {
        method: 'POST',
        body: JSON.stringify({ pharmacistName, licenseNumber }),
      });
      if (token !== mountToken) return;
      await loadBootstrap();
      showToast(`Révision en lot appliquée (${result.appointments || 0} rendez-vous, ${result.interests || 0} liste d’attente)`);
    } catch (err) {
      if (token === mountToken) setSettingsError(`Révision en lot refusée: ${err.message}`);
    } finally {
      saving = false;
      if (token === mountToken) applyRoleAndBackupGates();
    }
  }

  function downloadEnvelopeFile(envelope, filename) {
    const blob = new Blob([`${JSON.stringify(envelope, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function exportBackup() {
    if (saving || getRole?.() !== 'pharmacist' || !backupStatus.configured) return;
    setSettingsError();
    $('#vacc-btnExportBackup').disabled = true;
    const token = mountToken;
    try {
      const result = await apiFetch('/backup/export', { method: 'POST', body: '{}' });
      if (token !== mountToken) return;
      downloadEnvelopeFile(result.envelope, result.filename || 'vaccination-backup.json');
      showToast('Sauvegarde chiffrée téléchargée');
    } catch (err) {
      if (token === mountToken) setSettingsError(`Sauvegarde impossible: ${err.message}`);
    } finally {
      if (token === mountToken) applyRoleAndBackupGates();
    }
  }

  async function previewRestoreBackup(file) {
    if (file.size > 50 * 1024 * 1024) {
      throw new Error('Fichier trop volumineux (maximum 50 Mo).');
    }
    let envelope;
    try {
      envelope = JSON.parse(await file.text());
    } catch {
      throw new Error('Fichier JSON invalide.');
    }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new Error('Enveloppe de sauvegarde invalide.');
    }
    const isLegacyReclamacie = envelope.backupType === 'reclamacie-vaccination';
    if (isLegacyReclamacie && !backupStatus.legacyImportSupported) {
      throw new Error('L’importation d’un export JSON Réclamacie en clair est disponible uniquement en mode dossier local partagé chiffré (aucune donnée patient en clair n’est transmise au serveur).');
    }
    const replace = $('#vacc-restoreMode').value === 'replace';
    setSettingsError();
    $('#vacc-btnRestoreBackup').disabled = true;
    const token = mountToken;
    try {
      const preview = await apiFetch('/backup/restore', {
        method: 'POST',
        body: { envelope, preview: true, replace },
      });
      if (token !== mountToken) return;
      pendingRestore = { envelope, replace };
      const exportedLabel = preview.exportedAt
        ? new Intl.DateTimeFormat('fr-CA', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(preview.exportedAt))
        : 'date inconnue';
      const modeLabel = replace
        ? 'Remplacer toutes les données actuelles de cette pharmacie'
        : 'Fusionner avec les données actuelles';
      $('#vacc-restorePreviewText').textContent = preview.legacyReclamacie
        ? `Aperçu de l’import Réclamacie (pharmacie source : ${preview.sourcePharmacyId || 'inconnue'} · ${exportedLabel}) : ${preview.appointments} rendez-vous, ${preview.interests} entrées liste d’attente${preview.vaccineLots ? `, ${preview.vaccineLots} lot${preview.vaccineLots === 1 ? '' : 's'}` : ''}. Mode : ${modeLabel}. Les données seront chiffrées localement (AES-256-GCM); un instantané de sécurité chiffré sera créé avant l’écriture.`
        : `Aperçu de l’enveloppe (${exportedLabel}) : ${preview.appointments} rendez-vous, ${preview.interests} entrées liste d’attente. Mode : ${modeLabel}. Un instantané de sécurité chiffré sera créé avant l’écriture.`;
      $('#vacc-restorePreview').classList.remove('hidden');
      $('#vacc-btnConfirmRestore').focus();
    } catch (err) {
      clearPendingRestore();
      throw err;
    } finally {
      if (token === mountToken) applyRoleAndBackupGates();
    }
  }

  async function confirmRestoreBackup() {
    if (saving || !pendingRestore) return;
    saving = true;
    $('#vacc-btnConfirmRestore').disabled = true;
    setSettingsError();
    const token = mountToken;
    try {
      await beforeRestore?.();
      if (token !== mountToken) return;
      const result = await apiFetch('/backup/restore', {
        method: 'POST',
        body: {
          envelope: pendingRestore.envelope,
          replace: pendingRestore.replace,
          confirm: true,
        },
      });
      if (token !== mountToken) return;
      clearPendingRestore();
      await loadBootstrap();
      $('#vacc-settingsDialog').close();
      await afterRestore?.();
      const countLabel = `${result.imported} élément${result.imported === 1 ? '' : 's'} importé${result.imported === 1 ? '' : 's'}`;
      showToast(result.legacyReclamacie
        ? `Import Réclamacie terminé : ${countLabel} (chiffrés localement)`
        : `Restauration chiffrée terminée : ${countLabel}`);
    } catch (err) {
      if (token === mountToken) setSettingsError(`Restauration refusée: ${err.message}`);
    } finally {
      saving = false;
      if (token === mountToken) {
        $('#vacc-btnConfirmRestore').disabled = false;
        applyRoleAndBackupGates();
      }
    }
  }

  function eligibilityResults(record) {
    const results = [];
    const age = ageOnDate(record.birthDate);
    const details = record.vaccineDetails || {};
    const verifyAge = (label) => ({ label, state: 'verify', text: 'Date de naissance requise pour déterminer la gratuité.' });
    if (record.vaccines?.grippe) {
      if (!details.grippeProduct) results.push({ label: 'Grippe', state: 'verify', text: 'Choisir Fluad, Fluviral ou Fluzone.' });
      else if (!age) results.push(verifyAge(`Grippe · ${fluProductLabel(details.grippeProduct)}`));
      else if (details.grippeProduct === 'fluad') {
        const preferred = age.years >= 75 || (age.years >= 65 && details.fluadChsld);
        results.push({
          label: 'Grippe · Fluad',
          state: preferred ? 'covered' : 'verify',
          text: preferred
            ? 'Gratuit; Fluad ou Fluzone Haute dose de préférence.'
            : 'Vérifier le choix et la couverture de Fluad; préférence dès 75 ans ou dès 65 ans en CHSLD/RI-SAPA.',
        });
      } else {
        const covered = age.months >= 6 && (
          age.years >= 65
          || details.fluCollectiveSetting
          || details.fluChronicCondition
          || details.fluPregnantSecondTrimester
          || details.fluHouseholdRisk
          || details.fluHealthcareWorker
        );
        results.push({
          label: `Grippe · ${fluProductLabel(details.grippeProduct)}`,
          state: covered ? 'covered' : 'not-covered',
          text: covered ? 'Gratuit selon les critères saisis.' : 'Non couvert selon les critères saisis.',
        });
      }
    }
    if (record.vaccines?.covid) {
      if (!age) results.push(verifyAge('COVID'));
      else {
        const covered = age.months >= 6 && (
          age.years >= 65
          || details.covidCollectiveSetting
          || details.covidPregnant
          || details.covidHealthcareWorker
          || (age.years >= 18 && details.covidRemoteCommunity)
          || (age.years < 75 && (details.covidImmunocompromised || details.covidDialysis || details.covidChronicCondition))
        );
        results.push({
          label: 'COVID',
          state: covered ? 'covered' : 'not-covered',
          text: covered ? 'Gratuit selon les critères saisis.' : 'Non couvert selon les critères saisis.',
        });
      }
    }
    if (record.vaccines?.pneumonie) {
      const answer = details.pneumoniaDoseAfter65;
      if (!age) results.push(verifyAge('Pneumonie · Capvaxive'));
      else if (age.years < 65) results.push({ label: 'Pneumonie · Capvaxive', state: 'verify', text: 'Admissibilité et couverture à valider par le pharmacien.' });
      else if (!answer || answer === 'inconnu') results.push({ label: 'Pneumonie · Capvaxive', state: 'verify', text: 'Vérifier si une dose a été reçue depuis 65 ans.' });
      else if (answer === 'oui' && details.pneumoniaWantsCapvaxive) results.push({ label: 'Pneumonie · Capvaxive', state: 'not-covered', text: 'Nouvelle dose non couverte; dose déjà reçue depuis 65 ans.' });
      else if (answer === 'oui') results.push({ label: 'Pneumonie', state: 'not-needed', text: 'Pas besoin de répéter selon la réponse saisie.' });
      else results.push({ label: 'Pneumonie · Capvaxive', state: 'covered', text: 'Gratuit selon les critères saisis.' });
    }
    if (record.vaccines?.vrs) {
      if (!age) results.push(verifyAge('VRS · mRESVIA'));
      else {
        results.push({
          label: 'VRS · mRESVIA',
          state: age.years >= 75 ? 'covered' : 'not-covered',
          text: age.years >= 75 ? 'Gratuit dès 75 ans.' : 'Non couvert selon le critère d’âge (75 ans ou plus).',
        });
      }
    }
    if (record.vaccines?.zona) {
      if (!age) results.push(verifyAge('Zona · Shingrix'));
      else {
        const covered = age.years >= 71 || (age.years >= 18 && details.zonaImmunocompromised);
        results.push({
          label: 'Zona · Shingrix',
          state: covered ? 'covered' : 'not-covered',
          text: covered ? 'Gratuit selon les critères saisis.' : 'Non couvert selon les critères saisis.',
        });
      }
    }
    return results;
  }

  function renderEligibilityResults(record, target) {
    target.replaceChildren();
    eligibilityResults(record).forEach((result) => {
      const node = el('article', `vacc-triage-result ${result.state}`);
      node.append(el('strong', '', result.label), el('span', '', result.text));
      target.append(node);
    });
  }

  function coverageForState(state) {
    if (state === 'covered' || state === 'recommended') return { text: 'Gratuit', state: 'covered' };
    if (state === 'not-covered') return { text: 'Non couvert', state: 'not-covered' };
    if (state === 'verify') return { text: 'À vérifier', state: 'verify' };
    return null;
  }

  function eligibilityForVaccine(record, vaccine) {
    const matchers = {
      grippe: /grippe/i,
      covid: /^covid/i,
      pneumonie: /pneumonie|capvaxive/i,
      zona: /zona|shingrix/i,
      vrs: /vrs|mresvia/i,
    };
    return eligibilityResults(record).find((result) => matchers[vaccine]?.test(result.label));
  }

  function wantedVaccines(record) {
    const items = [];
    const add = (product, state, fallback = 'verify') => {
      const coverage = coverageForState(state || fallback);
      if (coverage) items.push({ product, ...coverage });
    };
    if (record.vaccines?.grippe) add(fluProductLabel(record.vaccineDetails?.grippeProduct), eligibilityForVaccine(record, 'grippe')?.state);
    if (record.vaccines?.covid) add('COVID', eligibilityForVaccine(record, 'covid')?.state);
    if (record.vaccines?.pneumonie) add('Capvaxive', eligibilityForVaccine(record, 'pneumonie')?.state);
    if (record.vaccines?.zona) {
      add(record.vaccineDetails?.shingrixDose ? `Shingrix ${record.vaccineDetails.shingrixDose}e` : 'Shingrix', eligibilityForVaccine(record, 'zona')?.state);
    }
    if (record.vaccines?.vrs) add('mRESVIA', eligibilityForVaccine(record, 'vrs')?.state);
    MANUAL_VACCINE_KEYS.forEach((key) => {
      if (record.vaccines?.[key]) items.push({ product: manualVaccineLabel(record, key), text: '', state: 'vaccine' });
    });
    if (record.vaccines?.other) items.push({ product: record.otherVaccine || 'Autre', text: '', state: 'vaccine' });
    return items;
  }

  function injectionArmsForRecord(record) {
    const details = record.vaccineDetails || {};
    const legacyRight = details.injectionArmsVersion !== 2
      && details.injectionArm === 'BD'
      && !VACCINE_KEYS.some((key) => details.injectionArms?.[key] === 'BD');
    return Object.fromEntries(VACCINE_KEYS.map((key) => [key, legacyRight ? 'BD' : details.injectionArms?.[key] || 'BG']));
  }

  function vaccineAdministered(record, vaccine) {
    return record.vaccineDetails?.administeredVaccines?.[vaccine] ?? (record.status === 'vaccine');
  }

  function resetAdministrationOnReplan(appointment, previous) {
    if (previous?.status !== 'vaccine' || appointment.status !== 'planifie') return appointment;
    return {
      ...appointment,
      vaccineDetails: {
        ...appointment.vaccineDetails,
        administeredVaccines: Object.fromEntries(VACCINE_KEYS.filter((key) => appointment.vaccines?.[key]).map((key) => [key, false])),
      },
    };
  }

  async function saveAppointment(appointment, { quiet = false, interestLink = null } = {}) {
    const baseRevision = Number(appointment.revision || 0);
    const token = mountToken;
    const result = await apiFetch(`/appointments/${encodeURIComponent(appointment.id)}/save`, {
      method: 'POST',
      body: JSON.stringify({
        appointment,
        baseRevision,
        interestId: interestLink?.id,
        interestRevision: interestLink?.revision,
      }),
    });
    if (token !== mountToken) return null;
    const saved = result.appointment;
    const index = appointments.findIndex((item) => item.id === saved.id);
    if (index >= 0) appointments[index] = saved;
    else appointments.push(saved);
    if (result.interest) {
      const interestIndex = interests.findIndex((item) => item.id === result.interest.id);
      if (interestIndex >= 0) interests[interestIndex] = result.interest;
      else interests.push(result.interest);
    }
    manifestStamp = result.manifestUpdatedAt || manifestStamp;
    if (!quiet) showToast('Rendez-vous sauvegardé');
    return saved;
  }

  async function handleQuickError(err) {
    if (err.status === 409 || err.status === 410) {
      await loadBootstrap();
      showToast('Modification concurrente : horaire actualisé');
    } else {
      setSyncStatus('offline', 'Synchronisation interrompue');
      showToast(`Erreur: ${err.message}`);
    }
  }

  async function saveInjectionArm(record, vaccine, arm, controls) {
    controls.querySelectorAll('button').forEach((button) => { button.disabled = true; });
    const latest = appointments.find((item) => item.id === record.id) || record;
    try {
      await saveAppointment({
        ...latest,
        vaccineDetails: {
          ...latest.vaccineDetails,
          injectionArms: { ...injectionArmsForRecord(latest), [vaccine]: arm },
          injectionArmsVersion: 2,
        },
      }, { quiet: true });
      render();
      root.querySelector(`[data-appointment-id="${CSS.escape(record.id)}"] [data-arm-vaccine="${vaccine}"] [data-arm="${arm}"]`)?.focus({ preventScroll: true });
    } catch (err) {
      controls.querySelectorAll('button').forEach((button) => { button.disabled = false; });
      await handleQuickError(err);
    }
  }

  async function toggleVaccineAdministered(record, vaccine, button) {
    button.disabled = true;
    const latest = appointments.find((item) => item.id === record.id) || record;
    try {
      await saveAppointment({
        ...latest,
        vaccineDetails: {
          ...latest.vaccineDetails,
          administeredVaccines: {
            ...latest.vaccineDetails?.administeredVaccines,
            [vaccine]: !vaccineAdministered(latest, vaccine),
          },
        },
      }, { quiet: true });
      render();
      root.querySelector(`[data-appointment-id="${CSS.escape(record.id)}"] [data-vaccine="${vaccine}"]`)?.focus({ preventScroll: true });
    } catch (err) {
      button.disabled = false;
      await handleQuickError(err);
    }
  }

  function appendVaccineLot(container, record, vaccine) {
    const product = vaccine === 'grippe' ? record.vaccineDetails?.grippeProduct || '' : '';
    if (!activeLots(vaccine, product).length) return;
    const recorded = record.vaccineDetails?.vaccineLots?.[vaccine] || '';
    const lot = recorded || (record.status === 'present' ? currentLot(vaccine, product)?.lot : '');
    if (!lot) return;
    const line = el('span', 'vacc-vaccine-lot', lot);
    line.title = recorded ? 'Lot enregistré' : 'Lot en cours';
    container.append(line);
  }

  function appendInjectionArm(container, record, vaccine, product) {
    const selected = injectionArmsForRecord(record)[vaccine];
    const controls = el('div', 'vacc-injection-arm');
    controls.setAttribute('role', 'group');
    controls.dataset.armVaccine = vaccine;
    controls.setAttribute('aria-label', `Bras d’injection · ${product}`);
    ['BG', 'BD'].forEach((arm) => {
      const label = arm === 'BG' ? 'Bras gauche' : 'Bras droit';
      const button = actionButton(arm, 'vacc-arm-button', () => saveInjectionArm(record, vaccine, arm, controls));
      button.dataset.arm = arm;
      button.title = label;
      button.setAttribute('aria-label', `${product} · ${label}`);
      button.setAttribute('aria-pressed', String(arm === selected));
      controls.append(button);
    });
    container.append(controls);
  }

  function appendEligibilityBadges(container, record) {
    const products = [
      ['grippe', fluProductLabel(record.vaccineDetails?.grippeProduct)],
      ['covid', 'COVID'],
      ['pneumonie', 'Capvaxive'],
      ['zona', record.vaccineDetails?.shingrixDose ? `Shingrix ${record.vaccineDetails.shingrixDose}e` : 'Shingrix'],
      ['vrs', 'mRESVIA'],
      ...MANUAL_VACCINE_KEYS.map((key) => [key, manualVaccineLabel(record, key)]),
    ];
    products.forEach(([vaccine, product]) => {
      if (!record.vaccines?.[vaccine]) return;
      const given = vaccineAdministered(record, vaccine);
      const fluProductClass = vaccine === 'grippe' && ['fluzone', 'fluad'].includes(record.vaccineDetails?.grippeProduct)
        ? ` vacc-vaccine-${record.vaccineDetails.grippeProduct}` : '';
      const chip = actionButton('', `vacc-vaccine-label vacc-vaccine-${vaccine}${fluProductClass}${given ? ' is-vaccinated' : ''}`, () => toggleVaccineAdministered(record, vaccine, chip));
      chip.dataset.vaccine = vaccine;
      chip.setAttribute('aria-pressed', String(given));
      chip.setAttribute('aria-label', `${product} : ${given ? 'administré' : 'non administré'}`);
      const name = el('strong', 'vacc-vaccine-product', product);
      if (given) {
        name.prepend(el('span', 'vacc-vaccine-check', '✓ '));
        name.append(el('span', 'visually-hidden', ' — Vacciné'));
      }
      chip.append(name);
      const group = el('div', 'vacc-vaccine-badge-group');
      group.append(chip);
      appendInjectionArm(group, record, vaccine, product);
      appendVaccineLot(group, record, vaccine);
      container.append(group);
    });
    if (record.vaccines?.other) {
      const product = record.otherVaccine || 'Autre';
      const given = vaccineAdministered(record, 'other');
      const chip = actionButton('', `vacc-vaccine-label vacc-vaccine-other${given ? ' is-vaccinated' : ''}`, () => toggleVaccineAdministered(record, 'other', chip));
      chip.dataset.vaccine = 'other';
      chip.setAttribute('aria-pressed', String(given));
      chip.setAttribute('aria-label', `${product} : ${given ? 'administré' : 'non administré'}`);
      const name = el('strong', 'vacc-vaccine-product', product);
      if (given) {
        name.prepend(el('span', 'vacc-vaccine-check', '✓ '));
        name.append(el('span', 'visually-hidden', ' — Vacciné'));
      }
      chip.append(name);
      const group = el('div', 'vacc-vaccine-badge-group');
      group.append(chip);
      appendInjectionArm(group, record, 'other', product);
      container.append(group);
    }
  }

  function normalizeAppointmentSearch(value) {
    return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('fr-CA').replace(/[^\p{L}\p{N}]/gu, '');
  }

  function matchesAppointmentSearch(appointment, query) {
    return !query || [appointment.name, appointment.phone, appointment.ramq].some((value) => normalizeAppointmentSearch(value).includes(query));
  }

  function isOverdueAppointment(appointment, now = new Date()) {
    return appointment.status === 'planifie'
      && new Date(`${appointment.date}T${appointment.time}:00`).getTime() < now.getTime();
  }

  function overdueAppointments() {
    return appointments.filter((item) => isOverdueAppointment(item))
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
  }

  function appointmentPatientKey(record) {
    const ramq = normalizeAppointmentSearch(record.ramq);
    if (ramq) return `ramq:${ramq}`;
    const identity = [normalizeAppointmentSearch(record.name), record.birthDate || '', String(record.phone || '').replace(/\D/g, '')];
    return identity.some(Boolean) ? `identity:${JSON.stringify(identity)}` : `record:${record.id}`;
  }

  function shingrixHistory(records = appointments) {
    const history = new Map();
    records.forEach((record) => {
      if (!record.vaccines?.zona) return;
      const dose = record.vaccineDetails?.shingrixDose;
      if (dose !== '1' && dose !== '2') return;
      const key = appointmentPatientKey(record);
      if (!history.has(key)) history.set(key, { first: false, second: false, booked: false });
      const patient = history.get(key);
      if (vaccineAdministered(record, 'zona')) patient[dose === '1' ? 'first' : 'second'] = true;
      else if (dose === '2' && ['planifie', 'a_confirmer', 'present'].includes(record.status)) patient.booked = true;
    });
    return history;
  }

  function missingShingrixSecondDose(record, history) {
    const patient = history.get(appointmentPatientKey(record));
    return Boolean(
      patient?.first && !patient.second && record.vaccines?.zona
      && record.vaccineDetails?.shingrixDose === '1' && vaccineAdministered(record, 'zona'),
    );
  }

  function matchesAppointmentSelectors(appointment, history) {
    const status = $('#vacc-statusFilter').value;
    const vaccine = $('#vacc-vaccineFilter').value;
    const ageGroup = $('#vacc-ageFilter').value;
    if (status && appointment.status !== status) return false;
    if (vaccine === 'zona_missing_second') {
      if (!missingShingrixSecondDose(appointment, history)) return false;
    } else if (vaccine && !appointment.vaccines?.[vaccine]) return false;
    if (ageGroup) {
      const age = ageOnDate(appointment.birthDate)?.years;
      if (age == null) return false;
      if (ageGroup === 'under65' && age > 64) return false;
      if (ageGroup === '65to74' && (age < 65 || age > 74)) return false;
      if (ageGroup === '75plus' && age < 75) return false;
    }
    return true;
  }

  function selectedDateBounds() {
    const startRaw = $('#vacc-scheduleDate')?.value || localDate();
    if (!rangeEnabled) return { start: startRaw, end: startRaw, multi: false };
    const endRaw = $('#vacc-scheduleDateEnd')?.value || startRaw;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(endRaw)) return { start: startRaw, end: startRaw, multi: false };
    const start = startRaw <= endRaw ? startRaw : endRaw;
    const end = startRaw <= endRaw ? endRaw : startRaw;
    return { start, end, multi: start !== end };
  }

  function inSelectedDateRange(isoDate) {
    const { start, end } = selectedDateBounds();
    return Boolean(isoDate && isoDate >= start && isoDate <= end);
  }

  function syncRangeUi() {
    const btn = $('#vacc-btnRangeToggle');
    const endInput = $('#vacc-scheduleDateEnd');
    const sep = $('#vacc-rangeSep');
    const en = isVaccEn();
    if (btn) {
      btn.setAttribute('aria-pressed', String(rangeEnabled));
      btn.textContent = en ? 'Range' : 'Plage';
      btn.title = en ? 'Select a date range' : 'Sélectionner une plage de dates';
    }
    if (endInput) endInput.classList.toggle('hidden', !rangeEnabled);
    if (sep) sep.classList.toggle('hidden', !rangeEnabled);
  }

  function matchesFilters(appointment, history = shingrixHistory()) {
    const query = $('#vacc-searchAllDates').checked ? '' : normalizeAppointmentSearch($('#vacc-search').value);
    return inSelectedDateRange(appointment.date)
      && (appointment.status !== 'annule' || cancelledDayVisible || $('#vacc-statusFilter').value === 'annule')
      && matchesAppointmentSelectors(appointment, history)
      && matchesAppointmentSearch(appointment, query);
  }

  function callNumberTaken(date, callNumber, appointmentId) {
    return appointments.find((item) => item.id !== appointmentId && item.date === date && item.callNumber === callNumber
      && (item.status === 'present' || item.status === 'vaccine'));
  }

  async function saveCallNumber(appointment, input) {
    const callNumber = input.value.replace(/[^\d]/g, '').slice(0, 4);
    input.value = callNumber;
    if (callNumber === (appointment.callNumber || '')) return;
    if (appointment.status !== 'present' && appointment.status !== 'vaccine') {
      input.value = '';
      return showToast('Cliquez Présent avant le numéro');
    }
    const taken = callNumber && callNumberTaken(appointment.date, callNumber, appointment.id);
    if (taken) {
      input.value = appointment.callNumber || '';
      return showToast(`N° ${callNumber} déjà utilisé par ${taken.name}`);
    }
    input.disabled = true;
    try {
      const saved = await saveAppointment({ ...appointment, callNumber }, { quiet: true });
      if (!saved) return;
      render();
      showToast(saved.callNumber ? `N° ${saved.callNumber}` : 'Numéro retiré');
    } catch (err) {
      input.disabled = false;
      input.value = appointment.callNumber || '';
      if (err.status === 409 && /numéro/i.test(err.message)) return showToast(err.message);
      await handleQuickError(err);
    }
  }

  function renderCallNumber(appointment) {
    if (appointment.status !== 'present' && appointment.status !== 'vaccine') return null;
    const field = el('label', 'vacc-call-number');
    field.append(el('span', '', 'N°'));
    const input = document.createElement('input');
    input.type = 'text';
    input.inputMode = 'numeric';
    input.maxLength = 4;
    input.placeholder = '—';
    input.value = appointment.callNumber || '';
    input.setAttribute('aria-label', `Numéro de carte de ${appointment.name}`);
    input.addEventListener('click', (event) => event.stopPropagation());
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        input.blur();
      }
    });
    input.addEventListener('blur', () => saveCallNumber(appointment, input));
    field.append(input);
    return field;
  }

  function renderCopyableNam(value) {
    const nam = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!nam) return el('span', '', formatRamq(value));
    const button = actionButton(formatRamq(value), 'vacc-patient-nam', async (event) => {
      event.stopPropagation();
      try {
        await navigator.clipboard.writeText(nam);
        showToast('NAM copié');
      } catch {
        showToast('Copie impossible. Veuillez copier le NAM manuellement.');
      }
    });
    button.title = 'Copier le NAM';
    button.setAttribute('aria-label', `Copier le NAM ${formatRamq(value)}`);
    return button;
  }

  async function scheduleShingrixSecondDose(appointment) {
    if (pendingShingrix.has(appointment.id) || appointment.vaccineDetails?.shingrixSecondDoseAppointmentId) return;
    pendingShingrix.add(appointment.id);
    render();
    const token = mountToken;
    try {
      const result = await apiFetch(`/appointments/${encodeURIComponent(appointment.id)}/shingrix-second-dose`, {
        method: 'POST',
        body: JSON.stringify({ baseRevision: appointment.revision }),
      });
      if (token !== mountToken) return;
      for (const saved of [result.sourceAppointment, result.appointment].filter(Boolean)) {
        const index = appointments.findIndex((item) => item.id === saved.id);
        if (index >= 0) appointments[index] = saved;
        else appointments.push(saved);
      }
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      showToast(result.appointment ? `2e dose cédulée : ${shortDateLabel(result.appointment.date)} à ${result.appointment.time}` : '2e dose déjà planifiée');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409 || err.status === 410) await loadBootstrap();
      showToast(`Planification impossible : ${err.message}`);
    } finally {
      pendingShingrix.delete(appointment.id);
      if (token === mountToken) render();
    }
  }

  async function quickStatus(appointment, status) {
    try {
      const latest = appointments.find((item) => item.id === appointment.id) || appointment;
      const vaccineDetails = { ...latest.vaccineDetails };
      if (status === 'vaccine') {
        vaccineDetails.administeredVaccines = { ...vaccineDetails.administeredVaccines };
        vaccineDetails.vaccineLots = { ...vaccineDetails.vaccineLots };
        Object.entries(latest.vaccines || {}).forEach(([vaccine, selected]) => {
          if (!selected) return;
          vaccineDetails.administeredVaccines[vaccine] = true;
          if (vaccineDetails.vaccineLots[vaccine]) return;
          const product = vaccine === 'grippe' ? latest.vaccineDetails?.grippeProduct || '' : '';
          const lot = currentLot(vaccine, product);
          if (lot) vaccineDetails.vaccineLots[vaccine] = lot.lot;
        });
      }
      const updated = resetAdministrationOnReplan({
        ...latest,
        vaccineDetails,
        status,
        callNumber: ['present', 'vaccine'].includes(status) ? latest.callNumber : '',
      }, latest);
      const saved = await saveAppointment(updated, { quiet: true });
      if (!saved) return;
      render();
      showToast(`Statut: ${STATUS_LABELS[status]}`);
      if (status === 'present') {
        root.querySelector(`[data-appointment-id="${CSS.escape(appointment.id)}"] .vacc-call-number input`)?.focus();
      }
    } catch (err) {
      await handleQuickError(err);
    }
  }

  function renderAppointment(appointment) {
    const card = el('article', 'vacc-appointment-card');
    card.dataset.status = appointment.status;
    card.dataset.appointmentId = appointment.id;

    const main = el('div', 'vacc-appointment-main');
    const identity = el('div');
    const name = el('div', 'vacc-patient-name', appointment.name);
    const callNumber = renderCallNumber(appointment);
    if (callNumber) name.prepend(callNumber);
    identity.append(name);
    const meta = el('div', 'vacc-patient-meta');
    meta.append(el('span', '', formatPhone(appointment.phone)), renderCopyableNam(appointment.ramq));
    const age = ageOnDate(appointment.birthDate);
    if (age) meta.append(el('span', 'vacc-patient-age', `${age.years} ans`));
    if (appointment.notes) meta.append(el('span', 'vacc-patient-notes', appointment.notes));
    identity.append(meta);

    const badges = el('div', 'vacc-badges');
    appendEligibilityBadges(badges, appointment);
    badges.setAttribute('aria-label', 'Vaccins demandés');
    main.append(identity, badges);
    card.append(main);

    const actions = el('div', 'vacc-card-actions');
    [
      ['planifie', 'Planifié', 'secondary'],
      ['present', 'Présent', 'vacc-quick-present'],
      ['vaccine', 'Vacciné', 'vacc-quick-vaccine'],
      ['absent', 'Absent', 'vacc-quick-absent'],
    ].forEach(([status, label, className]) => {
      const active = appointment.status === status;
      const button = actionButton(label, `${className}${active ? ' is-active' : ''}`, () => quickStatus(appointment, status));
      button.setAttribute('aria-pressed', String(active));
      actions.append(button);
    });
    if (!['planifie', 'present', 'vaccine', 'absent'].includes(appointment.status)) {
      actions.append(badge(STATUS_LABELS[appointment.status] || appointment.status, `vacc-status ${appointment.status}`));
    }
    actions.append(actionButton('Modifier', 'secondary', () => editAppointment(appointment.id)));
    if (isScheduled(appointment) && appointment.vaccines?.zona === true && appointment.vaccineDetails?.shingrixDose === '1') {
      const booked = Boolean(appointment.vaccineDetails.shingrixSecondDoseAppointmentId);
      const pending = pendingShingrix.has(appointment.id);
      const button = actionButton(
        booked ? '2e dose déjà planifiée' : pending ? 'Planification…' : 'Céduler 2e dose',
        'secondary vacc-shingrix-second-dose',
        () => scheduleShingrixSecondDose(appointment),
      );
      button.disabled = booked || pending;
      actions.append(button);
    }
    const footer = el('div', 'vacc-patient-footer');
    footer.append(actions);
    card.append(footer);
    return card;
  }

  function vaccineInventoryCounts(list, { countSelectedPneumonia = false } = {}) {
    const counts = {
      fluad: 0,
      grippe: 0,
      fluzone: 0,
      covid: 0,
      capvaxive: 0,
      vrs: 0,
      zona: 0,
      other: 0,
      grippeUnspecified: 0,
      ...Object.fromEntries(MANUAL_VACCINE_KEYS.map((key) => [key, 0])),
    };
    list.forEach((item) => {
      MANUAL_VACCINE_KEYS.forEach((key) => {
        if (item.vaccines?.[key]) counts[key] += 1;
      });
      if (item.vaccines?.grippe) {
        const product = item.vaccineDetails?.grippeProduct;
        if (product === 'fluad') counts.fluad += 1;
        else if (product === 'regulier') counts.grippe += 1;
        else if (product === 'fluzone') counts.fluzone += 1;
        else counts.grippeUnspecified += 1;
      }
      if (item.vaccines?.covid) counts.covid += 1;
      if (item.vaccines?.vrs) counts.vrs += 1;
      if (item.vaccines?.zona) counts.zona += 1;
      if (item.vaccines?.other) counts.other += 1;
      if (item.vaccines?.pneumonie) {
        const details = item.vaccineDetails || {};
        const alreadyReceived = details.pneumoniaDoseAfter65 === 'oui' && !details.pneumoniaWantsCapvaxive;
        if (countSelectedPneumonia || !alreadyReceived) counts.capvaxive += 1;
      }
    });
    return counts;
  }

  function interestScheduleState(interest) {
    return interest.status === 'planifie' ? 'planifie' : 'a_appeler';
  }

  function linkedAppointment(interest) {
    if (!interest.appointmentId) return null;
    return appointments.find((item) => item.id === interest.appointmentId) || null;
  }

  function phoneSortKey(value) {
    const digits = String(value || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : digits;
  }

  function compareInterests(a, b, sort) {
    if (sort === 'phone') {
      const phone = phoneSortKey(a.phone).localeCompare(phoneSortKey(b.phone));
      if (phone) return phone;
    }
    if (sort !== 'oldest' && sort !== 'newest') {
      const name = a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
      if (sort === 'name' || sort === 'phone') return name;
    }
    const order = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    return sort === 'newest' ? -order : order;
  }

  function matchesInterestSearch(interest) {
    const query = $('#vacc-interestSearch').value.trim().toLowerCase().replace(/\s/g, '');
    if (!query) return true;
    return `${interest.name} ${interest.phone} ${interest.ramq}`.toLowerCase().replace(/\s/g, '').includes(query);
  }

  function visibleInterests() {
    const vaccine = $('#vacc-interestVaccineFilter').value;
    const ageGroup = $('#vacc-interestAgeFilter').value;
    const schedule = $('#vacc-interestScheduleFilter').value;
    const sort = $('#vacc-interestSort').value;
    return interests
      .filter(matchesInterestSearch)
      .filter((interest) => !vaccine || interest.vaccines?.[vaccine])
      .filter((interest) => !schedule || interestScheduleState(interest) === schedule)
      .filter((interest) => {
        if (!ageGroup) return true;
        const age = ageOnDate(interest.birthDate)?.years;
        if (age == null) return false;
        if (ageGroup === 'under65') return age <= 64;
        if (ageGroup === '65to74') return age >= 65 && age <= 74;
        return age >= 75;
      })
      .sort((a, b) => compareInterests(a, b, sort));
  }

  function shortCreatedDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    return new Intl.DateTimeFormat('fr-CA', { day: '2-digit', month: 'short', year: 'numeric' }).format(date);
  }

  function interestVaccineText(record) {
    return wantedVaccines(record).map((item) => item.product).filter(Boolean).join(', ') || '—';
  }

  function renderInterest(interest) {
    const scheduled = interestScheduleState(interest) === 'planifie';
    const row = el('article', 'vacc-interest-row');
    if (scheduled) row.classList.add('is-scheduled');
    const identity = el('div', 'vacc-interest-identity');
    const name = el('strong', '', interest.name);
    if (scheduled) {
      const mark = el('span', 'vacc-interest-check', '✓');
      mark.title = 'Planifié';
      mark.setAttribute('aria-label', 'Planifié');
      name.prepend(mark);
    }
    identity.append(name, el('span', '', formatPhone(interest.phone)));
    const notes = el('span', 'vacc-interest-note', interest.notes || '—');
    const ramq = el('span', 'vacc-interest-ramq', formatRamq(interest.ramq));
    const age = ageOnDate(interest.birthDate);
    const ageCell = el('span', 'vacc-interest-age', age ? String(age.years) : '—');
    const vaccines = el('div', 'vacc-interest-vaccines');
    wantedVaccines(interest).forEach((item) => {
      const chip = badge(item.product, item.state === 'vaccine' ? 'vaccine' : `eligibility ${item.state}`);
      if (item.text) {
        chip.title = item.text;
        chip.setAttribute('aria-label', `${item.product} · ${item.text}`);
      }
      vaccines.append(chip);
    });
    if (scheduled) {
      const linked = linkedAppointment(interest);
      const when = linked ? `${shortDateLabel(linked.date)} · ${linked.time}` : 'Planifié';
      vaccines.append(badge(when, 'vacc-status planifie'));
    }
    const created = el('span', 'vacc-interest-created', shortCreatedDate(interest.createdAt));
    const actions = el('div', 'vacc-interest-actions');
    if (!scheduled) actions.append(actionButton('Planifier', 'primary compact', () => scheduleInterest(interest.id)));
    actions.append(
      actionButton('Modifier', 'secondary compact', () => openInterestDialog(interest)),
      actionButton('Retirer', 'vacc-danger compact', () => deleteInterest(interest)),
    );
    row.append(identity, ramq, ageCell, vaccines, notes, created, actions);
    return row;
  }

  function renderInterests() {
    const list = $('#vacc-interestList');
    const visible = visibleInterests();
    const pending = interests.filter((interest) => interestScheduleState(interest) === 'a_appeler');
    const inventory = vaccineInventoryCounts(visible, { countSelectedPneumonia: true });
    const unspecified = $('#vacc-interestGrippeUnspecified');
    $('#vacc-interestCount').textContent = String(pending.length);
    $('#vacc-interestVisibleCount').textContent = `${visible.length} patient${visible.length === 1 ? '' : 's'}`;
    const schedule = $('#vacc-interestScheduleFilter').value;
    $('#vacc-interestQueueHint').textContent = schedule === 'planifie'
      ? 'Patients déjà planifiés'
      : schedule === 'a_appeler'
        ? 'Patients en attente d’un appel'
        : 'Patients de la liste d’attente';
    $('#vacc-interestFluadTotal').textContent = String(inventory.fluad);
    $('#vacc-interestGrippeTotal').textContent = String(inventory.grippe);
    $('#vacc-interestFluzoneTotal').textContent = String(inventory.fluzone);
    $('#vacc-interestCovidTotal').textContent = String(inventory.covid);
    $('#vacc-interestCapvaxiveTotal').textContent = String(inventory.capvaxive);
    $('#vacc-interestVrsTotal').textContent = String(inventory.vrs);
    $('#vacc-interestZonaTotal').textContent = String(inventory.zona);
    $('#vacc-interestOtherTotal').textContent = String(inventory.other);
    MANUAL_VACCINE_KEYS.forEach((key) => {
      $(`#vacc-interest${vaccineFieldName(key)}Total`).textContent = String(inventory[key]);
    });
    unspecified.textContent = inventory.grippeUnspecified ? `${inventory.grippeUnspecified} grippe sans produit choisi` : '';
    unspecified.classList.toggle('hidden', !inventory.grippeUnspecified);
    const interestInv = $('.vacc-interest-inventory');
    if (interestInv) {
      const counters = [...interestInv.querySelectorAll('strong')];
      counters.forEach((counter) => counter.parentElement.classList.toggle('hidden', Number(counter.textContent) <= 0));
      interestInv.classList.toggle(
        'hidden',
        !counters.some((counter) => Number(counter.textContent) > 0) && unspecified.classList.contains('hidden'),
      );
    }
    list.replaceChildren();
    visible.forEach((interest) => list.append(renderInterest(interest)));
    if (!visible.length) {
      list.append(el('div', 'vacc-interest-empty', interests.length ? 'Aucun patient ne correspond à la recherche.' : 'Liste vide. Ajoutez les patients qui souhaitent être rappelés.'));
    }
  }

  function printInterests() {
    const rows = visibleInterests();
    const sheet = $('#vacc-interestPrint');
    sheet.replaceChildren();
    const title = el('h1', '', 'Liste d’attente — Vaccination');
    const meta = el('p', '', `${rows.length} patient${rows.length === 1 ? '' : 's'} · ${dateLabel(localDate())}`);
    const table = document.createElement('table');
    const head = document.createElement('thead');
    const headRow = document.createElement('tr');
    ['Nom', 'Téléphone', 'NAM', 'Âge', 'Vaccin', 'Notes', 'Date d’ajout'].forEach((label) => headRow.append(el('th', '', label)));
    head.append(headRow);
    const body = document.createElement('tbody');
    rows.forEach((interest) => {
      const row = document.createElement('tr');
      [
        interest.name,
        formatPhone(interest.phone),
        formatRamq(interest.ramq),
        ageOnDate(interest.birthDate)?.years ?? '—',
        interestVaccineText(interest),
        interest.notes,
        shortCreatedDate(interest.createdAt),
      ].forEach((value) => row.append(el('td', '', String(value || '—'))));
      body.append(row);
    });
    if (!rows.length) {
      const row = document.createElement('tr');
      const cell = el('td', '', 'Aucun patient à imprimer.');
      cell.colSpan = 7;
      row.append(cell);
      body.append(row);
    }
    table.append(head, body);
    sheet.append(title, meta, table);
    document.body.classList.add('vacc-printing-interests');
    const cleanup = () => {
      document.body.classList.remove('vacc-printing-interests');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
  }

  function vaccinationStats(records) {
    const makeProducts = () => Object.fromEntries(['regulier', 'fluzone', 'fluad', 'unspecified'].map((key) => [key, { requested: 0, administered: 0 }]));
    const makeTotals = () => ({ active: 0, cancelled: 0, patients: new Set(), vaccinatedPatients: new Set(), requested: 0, administered: 0, products: makeProducts() });
    const totals = makeTotals();
    const months = new Map();
    const vaccines = Object.fromEntries(VACCINE_KEYS.map((key) => [key, { requested: 0, administered: 0 }]));
    const statuses = Object.fromEntries(Object.keys(STATUS_LABELS).map((key) => [key, 0]));
    const shingrix = { firstAdministered: 0, secondAdministered: 0, missingSecond: 0, bookedSecond: 0, unbookedSecond: 0 };
    const quality = { zonaUnknownDose: 0, zonaUnknownDoseAdministered: 0, incompleteIdentity: 0 };
    shingrixHistory(records).forEach((patient) => {
      if (!patient.first || patient.second) return;
      shingrix.missingSecond += 1;
      shingrix[patient.booked ? 'bookedSecond' : 'unbookedSecond'] += 1;
    });
    const normalize = (value) => String(value || '').normalize('NFKC').trim().toLocaleLowerCase('fr-CA').replace(/\s+/g, ' ');
    records.forEach((record, index) => {
      const month = /^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(record.date || '') ? record.date.slice(0, 7) : '';
      if (!months.has(month)) months.set(month, makeTotals());
      const monthly = months.get(month);
      const status = record.status || 'inconnu';
      statuses[status] = (statuses[status] || 0) + 1;
      if (!normalizeAppointmentSearch(record.ramq)
        && (!normalizeAppointmentSearch(record.name) || !String(record.birthDate || '').trim() || !String(record.phone || '').replace(/\D/g, ''))) {
        quality.incompleteIdentity += 1;
      }
      const dose = record.vaccineDetails?.shingrixDose;
      if (record.vaccines?.zona && dose !== '1' && dose !== '2') {
        quality.zonaUnknownDose += 1;
        quality.zonaUnknownDoseAdministered += Number(Boolean(vaccineAdministered(record, 'zona')));
      }
      if (!isScheduled(record)) {
        totals.cancelled += 1;
        monthly.cancelled += 1;
        return;
      }
      const ramq = normalize(record.ramq).replace(/[^a-z0-9]/g, '');
      const identity = [normalize(record.name), normalize(record.birthDate), String(record.phone || '').replace(/\D/g, '')];
      const patient = ramq ? `ramq:${ramq}` : identity.some(Boolean) ? `identity:${JSON.stringify(identity)}` : `record:${index}`;
      [totals, monthly].forEach((group) => {
        group.active += 1;
        group.patients.add(patient);
      });
      VACCINE_KEYS.forEach((key) => {
        if (!record.vaccines?.[key]) return;
        const administered = Boolean(vaccineAdministered(record, key));
        vaccines[key].requested += 1;
        vaccines[key].administered += Number(administered);
        if (key === 'zona' && administered && (dose === '1' || dose === '2')) {
          shingrix[dose === '1' ? 'firstAdministered' : 'secondAdministered'] += 1;
        }
        [totals, monthly].forEach((group) => {
          group.requested += 1;
          group.administered += Number(administered);
          if (key === 'grippe') {
            const product = record.vaccineDetails?.grippeProduct;
            const counts = group.products[product] || group.products.unspecified;
            counts.requested += 1;
            counts.administered += Number(administered);
          }
          if (administered) group.vaccinatedPatients.add(patient);
        });
      });
    });
    return { totals, months, vaccines, statuses, shingrix, quality };
  }

  function renderStats() {
    const { totals, months, vaccines, statuses, shingrix, quality } = vaccinationStats(appointments);
    Object.entries(shingrix).forEach(([key, count]) => {
      $(`#vacc-statsShingrix${key[0].toUpperCase() + key.slice(1)}`).textContent = String(count);
    });
    Object.entries(quality).forEach(([key, count]) => {
      $(`#vacc-statsQuality${key[0].toUpperCase() + key.slice(1)}`).textContent = String(count);
    });
    $('#vacc-activeTotal').textContent = `${totals.active} total`;
    $('#vacc-statsPatientTotal').textContent = String(totals.patients.size);
    $('#vacc-statsRequestedTotal').textContent = String(totals.requested);
    $('#vacc-statsAdministeredTotal').textContent = String(totals.administered);
    $('#vacc-statsVaccinatedPatientTotal').textContent = String(totals.vaccinatedPatients.size);
    $('#vacc-vaccinatedTotal').textContent = String(statuses.vaccine);
    Object.entries(vaccines).forEach(([key, counts]) => {
      const name = key[0].toUpperCase() + key.slice(1);
      $(`#vacc-${key}Total`).textContent = String(counts.requested);
      $(`#vacc-stats${name}Administered`).textContent = String(counts.administered);
      $(`#vacc-stats${name}Pending`).textContent = String(counts.requested - counts.administered);
    });
    const productBody = $('#vacc-statsProductBody');
    productBody.replaceChildren();
    Object.entries(totals.products).forEach(([product, counts]) => {
      const row = el('tr');
      const heading = el('th', '', product === 'unspecified' ? 'Grippe sans produit choisi' : fluProductLabel(product));
      heading.scope = 'row';
      row.append(heading);
      [counts.requested, counts.administered, counts.requested - counts.administered].forEach((val) => row.append(el('td', '', String(val))));
      productBody.append(row);
    });
    const monthlyBody = $('#vacc-statsMonthlyBody');
    const bars = $('#vacc-statsMonthlyBars');
    monthlyBody.replaceChildren();
    bars.replaceChildren();
    const orderedMonths = [...months.entries()].sort(([a], [b]) => (a ? (b ? a.localeCompare(b) : -1) : 1));
    const maximum = Math.max(1, ...orderedMonths.map(([, counts]) => counts.requested));
    orderedMonths.forEach(([month, counts]) => {
      const label = month
        ? new Intl.DateTimeFormat('fr-CA', { month: 'long', year: 'numeric' }).format(new Date(`${month}-01T12:00:00`))
        : 'Date non renseignée';
      const row = el('tr');
      const heading = el('th', '', label);
      heading.scope = 'row';
      row.append(heading);
      [
        counts.active,
        counts.patients.size,
        counts.requested,
        counts.administered,
        counts.requested - counts.administered,
        counts.vaccinatedPatients.size,
        counts.cancelled,
      ].forEach((val) => row.append(el('td', '', String(val))));
      const products = el('td');
      Object.entries(counts.products).forEach(([product, count]) => {
        products.append(el('div', '', `${product === 'unspecified' ? 'Sans produit' : fluProductLabel(product)} : ${count.requested} / ${count.administered}`));
      });
      row.append(products);
      monthlyBody.append(row);
      const bar = el('div', 'vacc-stats-bar-row');
      bar.append(el('strong', 'vacc-stats-bar-label', label));
      [['Demandés', counts.requested, 'vacc-stats-bar-requested'], ['Administrés', counts.administered, 'vacc-stats-bar-administered']].forEach(([title, value, cls]) => {
        const item = el('div', `vacc-stats-bar-item ${cls}`);
        const meter = el('meter', 'vacc-stats-bar');
        meter.min = 0;
        meter.max = maximum;
        meter.value = value;
        meter.textContent = `${value} / ${maximum}`;
        meter.setAttribute('aria-label', `${label} : ${title.toLowerCase()}`);
        item.append(el('span', 'vacc-stats-bar-value', `${title} : ${value}`), meter);
        bar.append(item);
      });
      bars.append(bar);
    });
    if (!orderedMonths.length) {
      const row = el('tr');
      const cell = el('td', 'vacc-stats-empty', 'Aucun rendez-vous enregistré.');
      cell.colSpan = 9;
      row.append(cell);
      monthlyBody.append(row);
      bars.append(el('p', 'vacc-stats-empty', 'Aucune donnée mensuelle.'));
    }
    const statusBody = $('#vacc-statsStatusBody');
    statusBody.replaceChildren();
    Object.entries(statuses).forEach(([status, count]) => {
      const row = el('tr');
      const heading = el('th', '', STATUS_LABELS[status] || 'Statut inconnu');
      heading.scope = 'row';
      row.append(heading, el('td', '', String(count)));
      statusBody.append(row);
    });
  }

  function appointmentQueuePriority(appointment) {
    if (appointment.status === 'present') return 0;
    if (['vaccine', 'absent'].includes(appointment.status)) return 2;
    return 1;
  }

  function compareAppointmentQueue(a, b) {
    return appointmentQueuePriority(a) - appointmentQueuePriority(b)
      || a.time.localeCompare(b.time)
      || a.name.localeCompare(b.name, 'fr');
  }

  function updateDayInventoryVisibility() {
    const inventory = $('.vacc-day-inventory');
    const counters = [...inventory.querySelectorAll('strong')];
    counters.forEach((counter) => counter.parentElement.classList.toggle('hidden', Number(counter.textContent) <= 0));
    inventory.classList.toggle(
      'hidden',
      !counters.some((counter) => Number(counter.textContent) > 0) && $('#vacc-dayGrippeUnspecified').classList.contains('hidden'),
    );
  }

  function clinicSlotTimes(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return [];
    const day = new Date(`${date}T12:00:00`).getDay();
    if (day === 0) return [];
    const end = day === 6 ? 16 * 60 + 30 : 17 * 60 + 30;
    const times = [];
    for (let minutes = CLINIC_SLOT_START_MINUTES; minutes <= end; minutes += CLINIC_SLOT_STEP) {
      times.push(`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`);
    }
    return times;
  }

  function activeSlotAppointments(date, time) {
    return appointments.filter((item) => item.date === date && item.time === time && item.status !== 'annule');
  }

  function renderAppointmentSlots(preferredTime = $('#vacc-appointmentTime').value) {
    const date = $('#vacc-appointmentDate').value;
    const select = $('#vacc-appointmentTime');
    const current = appointments.find((item) => item.id === $('#vacc-appointmentId').value);
    const times = clinicSlotTimes(date);
    const available = times.filter((time) => !activeSlotAppointments(date, time).some((item) => item.id !== current?.id));
    const unchanged = current?.date === date ? current.time : '';
    const options = [...new Set([...available, ...(unchanged ? [unchanged] : [])])].sort();
    select.replaceChildren();
    options.forEach((time) => select.add(new Option(time, time)));
    select.value = options.includes(preferredTime) ? preferredTime : (options[0] || '');
    $('#vacc-appointmentSlotHint').textContent = !date ? 'Choisissez une date.'
      : !times.length ? 'Fermé le dimanche. Choisissez une autre date.'
      : !available.length ? 'Journée complète. Choisissez une autre date.'
      : '';
  }

  function renderMonthCalendar() {
    const grid = $('#vacc-monthGrid');
    const [year, month] = calendarMonth.split('-').map(Number);
    if (!grid || !year || !month) return;
    const first = new Date(year, month - 1, 1, 12);
    const start = new Date(first);
    start.setDate(1 - ((first.getDay() + 6) % 7));
    const counts = new Map();
    appointments.filter(isScheduled).forEach((item) => counts.set(item.date, (counts.get(item.date) || 0) + 1));
    const { start: rangeStart, end: rangeEnd, multi: rangeMulti } = selectedDateBounds();
    const today = localDate();

    $('#vacc-monthLabel').textContent = new Intl.DateTimeFormat(isVaccEn() ? 'en-CA' : 'fr-CA', { month: 'long', year: 'numeric' }).format(first);
    grid.replaceChildren();
    const daysInMonth = new Date(year, month, 0).getDate();
    const cellCount = Math.max(35, Math.ceil((((first.getDay() + 6) % 7) + daysInMonth) / 7) * 7);
    for (let index = 0; index < cellCount; index += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      const value = localDate(date);
      const count = counts.get(value) || 0;
      const isStartOrEnd = value === rangeStart || (rangeMulti && value === rangeEnd);
      const isInRange = rangeMulti && value >= rangeStart && value <= rangeEnd;
      const button = el('button', 'vacc-month-day');
      button.type = 'button';
      button.classList.toggle('outside', date.getMonth() !== month - 1);
      button.classList.toggle('today', value === today);
      button.classList.toggle('selected', isStartOrEnd);
      button.classList.toggle('in-range', isInRange && !isStartOrEnd);
      if (value === rangeStart) button.setAttribute('aria-current', 'date');
      button.setAttribute('aria-label', `${dateLabel(value)}${count ? `, ${count} rendez-vous` : ', aucun rendez-vous'}`);
      button.append(el('span', 'vacc-month-day-number', String(date.getDate())));
      if (count) button.append(el('span', 'vacc-month-day-count', String(count)));
      button.addEventListener('click', () => {
        if (rangeEnabled) {
          if (!rangeAnchor) {
            rangeAnchor = value;
            $('#vacc-scheduleDate').value = value;
            if ($('#vacc-scheduleDateEnd')) $('#vacc-scheduleDateEnd').value = value;
          } else {
            const lo = rangeAnchor <= value ? rangeAnchor : value;
            const hi = rangeAnchor <= value ? value : rangeAnchor;
            $('#vacc-scheduleDate').value = lo;
            if ($('#vacc-scheduleDateEnd')) $('#vacc-scheduleDateEnd').value = hi;
            rangeAnchor = '';
          }
        } else {
          $('#vacc-scheduleDate').value = value;
        }
        calendarMonth = value.slice(0, 7);
        render();
      });
      grid.append(button);
    }
  }

  function shiftCalendarMonth(months) {
    const [year, month] = calendarMonth.split('-').map(Number);
    const shifted = new Date(year, month - 1 + months, 1, 12);
    calendarMonth = localDate(shifted).slice(0, 7);
    renderMonthCalendar();
  }

  function globalAppointmentMatches(query, history = shingrixHistory()) {
    return appointments
      .filter((item) => matchesAppointmentSelectors(item, history)
        && (query === 'retard' || query === 'retards' ? isOverdueAppointment(item) : matchesAppointmentSearch(item, query)))
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time) || a.name.localeCompare(b.name, 'fr'));
  }

  function openGlobalAppointment(id) {
    const appointment = appointments.find((item) => item.id === id);
    if (!appointment) return;
    $('#vacc-scheduleDate').value = appointment.date;
    calendarMonth = appointment.date.slice(0, 7);
    $('#vacc-search').value = '';
    $('#vacc-searchAllDates').checked = false;
    render();
    editAppointment(id);
  }

  function renderGlobalSearch() {
    const query = normalizeAppointmentSearch($('#vacc-search').value);
    const active = $('#vacc-searchAllDates').checked;
    $('#vacc-globalSearchPanel').classList.toggle('hidden', !active);
    const results = $('#vacc-globalSearchResults');
    results.replaceChildren();
    $('#vacc-globalSearchCount').textContent = '';
    if (!active) return;
    const history = shingrixHistory();
    const matches = globalAppointmentMatches(query, history);
    $('#vacc-globalSearchCount').textContent = `${matches.length} rendez-vous trouvé${matches.length === 1 ? '' : 's'}`;
    matches.forEach((appointment) => {
      const button = actionButton('', 'vacc-global-search-result', () => openGlobalAppointment(appointment.id));
      button.append(el('strong', '', appointment.name));
      button.append(el('span', '', `${dateLabel(appointment.date)} · ${appointment.time} · ${STATUS_LABELS[appointment.status] || appointment.status}`));
      button.append(el('span', '', `${formatPhone(appointment.phone)} · ${formatRamq(appointment.ramq)}`));
      button.append(el('span', 'vacc-global-search-vaccines', interestVaccineText(appointment)));
      if ($('#vacc-vaccineFilter').value === 'zona_missing_second' && history.get(appointmentPatientKey(appointment))?.booked) {
        button.append(el('span', '', 'Dose 2 prévue'));
      }
      if (appointment.notes) button.append(el('span', 'vacc-global-search-notes', appointment.notes));
      results.append(button);
    });
    if (!matches.length) results.append(el('div', 'vacc-interest-empty', 'Aucun rendez-vous ne correspond à la recherche.'));
  }

  function renderOverdue() {
    const en = isVaccEn();
    const count = overdueAppointments().length;
    const button = $('#vacc-btnOverdue');
    button.textContent = count
      ? (en ? `Overdue (${count})` : `Retards (${count})`)
      : (en ? 'Up to date' : 'À jour');
    button.disabled = count === 0;
    button.classList.toggle('up-to-date', count === 0);
  }

  function openNextOverdue() {
    const late = overdueAppointments();
    if (!late.length) return render();
    const lastIndex = late.findIndex((item) => item.id === lastOverdueId);
    const next = late[(lastIndex + 1) % late.length];
    lastOverdueId = next.id;
    $('#vacc-statusFilter').value = '';
    $('#vacc-vaccineFilter').value = '';
    $('#vacc-ageFilter').value = '';
    openGlobalAppointment(next.id);
    root.querySelector(`[data-appointment-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function render() {
    const schedule = $('#vacc-schedule');
    syncRangeUi();
    const { start: rangeStart, end: rangeEnd, multi: rangeMulti } = selectedDateBounds();
    const rangeKey = rangeMulti ? `${rangeStart}..${rangeEnd}` : rangeStart;
    if (cancelledDayDate !== rangeKey) {
      cancelledDayDate = rangeKey;
      cancelledDayVisible = false;
    }
    try { localStorage.setItem('vaccination.scheduleDate', rangeStart); } catch {}
    $('#vacc-dayTitle').textContent = rangeMulti
      ? `${shortDateLabel(rangeStart)} – ${shortDateLabel(rangeEnd)}`
      : dateLabel(rangeStart);
    schedule.replaceChildren();

    const dayAppointments = appointments.filter((item) => inSelectedDateRange(item.date));
    const history = shingrixHistory();
    const visible = appointments
      .filter((item) => matchesFilters(item, history))
      .sort((a, b) => (rangeMulti ? a.date.localeCompare(b.date) : 0) || compareAppointmentQueue(a, b));
    const groups = new Map();
    visible.forEach((item) => {
      const key = rangeMulti
        ? `${item.date}:${appointmentQueuePriority(item)}:${item.time}`
        : `${appointmentQueuePriority(item)}:${item.time}`;
      if (!groups.has(key)) groups.set(key, { date: item.date, time: item.time, items: [] });
      groups.get(key).items.push(item);
    });

    for (const { date, time, items } of groups.values()) {
      const slot = el('section', 'vacc-slot');
      const timeCol = el('div', 'vacc-slot-time');
      if (rangeMulti) {
        timeCol.append(el('span', 'vacc-slot-date', shortDateLabel(date)), el('span', '', time));
      } else {
        timeCol.textContent = time;
      }
      slot.append(timeCol);
      const cards = el('div', 'vacc-slot-cards');
      items.forEach((item) => cards.append(renderAppointment(item)));
      slot.append(cards);
      schedule.append(slot);
    }

    const en = isVaccEn();
    if (!visible.length) {
      const message = dayAppointments.length
        ? (en ? 'No appointments match the selected filters.' : 'Aucun rendez-vous ne correspond aux filtres.')
        : (rangeMulti
          ? (en ? 'No appointments in this date range.' : 'Aucun rendez-vous sur cette plage de dates.')
          : (en ? 'No appointments yet. Add the first patient for this day.' : 'Aucun rendez-vous. Ajoutez le premier patient de cette journée.'));
      schedule.append(el('div', 'vacc-empty', message));
    }

    const schedCount = dayAppointments.filter(isScheduled).length;
    $('#vacc-appointmentCount').textContent = en
      ? `${schedCount} appointment${schedCount > 1 ? 's' : ''}`
      : `${schedCount} rendez-vous`;
    const cancelledCount = dayAppointments.length - schedCount;
    const cancelledButton = $('#vacc-btnShowCancelled');
    cancelledButton.classList.toggle('hidden', !cancelledCount);
    cancelledButton.textContent = en
      ? `Cancelled (${cancelledCount}) ${cancelledDayVisible ? '−' : '+'}`
      : `Annulés (${cancelledCount}) ${cancelledDayVisible ? '−' : '+'}`;
    cancelledButton.setAttribute('aria-expanded', String(cancelledDayVisible));

    const dayInventory = vaccineInventoryCounts(dayAppointments.filter(isScheduled), { countSelectedPneumonia: true });
    $('#vacc-dayFluadTotal').textContent = String(dayInventory.fluad);
    $('#vacc-dayFluviralTotal').textContent = String(dayInventory.grippe);
    $('#vacc-dayFluzoneTotal').textContent = String(dayInventory.fluzone);
    $('#vacc-dayCovidTotal').textContent = String(dayInventory.covid);
    $('#vacc-dayCapvaxiveTotal').textContent = String(dayInventory.capvaxive);
    $('#vacc-dayVrsTotal').textContent = String(dayInventory.vrs);
    $('#vacc-dayZonaTotal').textContent = String(dayInventory.zona);
    $('#vacc-dayOtherTotal').textContent = String(dayInventory.other);
    MANUAL_VACCINE_KEYS.forEach((key) => {
      $(`#vacc-day${vaccineFieldName(key)}Total`).textContent = String(dayInventory[key]);
    });
    const unspecified = $('#vacc-dayGrippeUnspecified');
    unspecified.textContent = dayInventory.grippeUnspecified ? `${dayInventory.grippeUnspecified} grippe sans produit choisi` : '';
    unspecified.classList.toggle('hidden', !dayInventory.grippeUnspecified);
    updateDayInventoryVisibility();

    const present = dayAppointments.filter((item) => item.status === 'present').length;
    const vaccinated = dayAppointments.filter((item) => item.status === 'vaccine').length;
    const absent = dayAppointments.filter((item) => item.status === 'absent').length;
    $('#vacc-daySummary').textContent = isVaccEn()
      ? `Arrived ${present} · Vaccinated ${vaccinated} · No-show ${absent}`
      : `Présents ${present} · Vaccinés ${vaccinated} · Absents ${absent}`;

    const future = appointments
      .filter((item) => item.date > localDate() && isScheduled(item))
      .sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));
    $('#vacc-futureSummary').textContent = future.length
      ? (isVaccEn() ? `Upcoming ${future.length} · Next ${shortDateLabel(future[0].date)}` : `À venir ${future.length} · Prochain ${shortDateLabel(future[0].date)}`)
      : (isVaccEn() ? 'Upcoming 0' : 'À venir 0');

    renderStats();
    renderMonthCalendar();
    renderInterests();
    renderAppointmentSlots();
    if ($('#vacc-scheduleInterestDialog').open) renderScheduleSlots();
    renderGlobalSearch();
    renderOverdue();
  }

  function vaccineDetailsFromForm(prefix = '') {
    const id = (name) => `#vacc-${prefix ? `interest${name}` : `${name[0].toLowerCase()}${name.slice(1)}`}`;
    return {
      doseNumbers: Object.fromEntries(MANUAL_VACCINE_KEYS.map((key) => [
        key,
        $(id(`Vaccine${vaccineFieldName(key)}`)).checked ? $(id(`${vaccineFieldName(key)}Dose`)).value : '',
      ])),
      shingrixDose: $(id('ShingrixDose')).value,
      grippeProduct: $(id('GrippeProduct')).value,
      pneumoniaDoseAfter65: $(id('PneumoniaDoseAfter65')).value,
      pneumoniaWantsCapvaxive: $(id('PneumoniaWantsCapvaxive')).checked,
      fluadChsld: $(id('FluadChsld')).checked,
      fluChronicCondition: $(id('FluChronicCondition')).checked,
      fluCollectiveSetting: $(id('FluCollectiveSetting')).checked,
      fluPregnantSecondTrimester: $(id('FluPregnantSecondTrimester')).checked,
      fluHouseholdRisk: $(id('FluHouseholdRisk')).checked,
      fluHealthcareWorker: $(id('FluHealthcareWorker')).checked,
      covidCollectiveSetting: $(id('CovidCollectiveSetting')).checked,
      covidImmunocompromised: $(id('CovidImmunocompromised')).checked,
      covidDialysis: $(id('CovidDialysis')).checked,
      covidChronicCondition: $(id('CovidChronicCondition')).checked,
      covidRemoteCommunity: $(id('CovidRemoteCommunity')).checked,
      covidPregnant: $(id('CovidPregnant')).checked,
      covidHealthcareWorker: $(id('CovidHealthcareWorker')).checked,
      zonaImmunocompromised: $(id('ZonaImmunocompromised')).checked,
    };
  }

  function fillVaccineDetails(details = {}, prefix = '') {
    const id = (name) => `#vacc-${prefix ? `interest${name}` : `${name[0].toLowerCase()}${name.slice(1)}`}`;
    MANUAL_VACCINE_KEYS.forEach((key) => {
      $(id(`${vaccineFieldName(key)}Dose`)).value = details.doseNumbers?.[key] || '';
    });
    $(id('ShingrixDose')).value = details.shingrixDose || '';
    $(id('GrippeProduct')).value = details.grippeProduct || '';
    $(id('PneumoniaDoseAfter65')).value = details.pneumoniaDoseAfter65 || '';
    $(id('PneumoniaWantsCapvaxive')).checked = Boolean(details.pneumoniaWantsCapvaxive);
    $(id('FluadChsld')).checked = Boolean(details.fluadChsld ?? details.chsld);
    $(id('FluChronicCondition')).checked = Boolean(details.fluChronicCondition);
    $(id('FluCollectiveSetting')).checked = Boolean(details.fluCollectiveSetting);
    $(id('FluPregnantSecondTrimester')).checked = Boolean(details.fluPregnantSecondTrimester);
    $(id('FluHouseholdRisk')).checked = Boolean(details.fluHouseholdRisk ?? details.householdRisk);
    $(id('FluHealthcareWorker')).checked = Boolean(details.fluHealthcareWorker ?? details.healthcareWorker);
    $(id('CovidCollectiveSetting')).checked = Boolean(details.covidCollectiveSetting ?? (details.chsld || details.collectiveSetting));
    $(id('CovidImmunocompromised')).checked = Boolean(details.covidImmunocompromised ?? details.immunocompromised);
    $(id('CovidDialysis')).checked = Boolean(details.covidDialysis ?? details.dialysis);
    $(id('CovidChronicCondition')).checked = Boolean(details.covidChronicCondition);
    $(id('CovidRemoteCommunity')).checked = Boolean(details.covidRemoteCommunity);
    $(id('CovidPregnant')).checked = Boolean(details.covidPregnant);
    $(id('CovidHealthcareWorker')).checked = Boolean(details.covidHealthcareWorker);
    $(id('ZonaImmunocompromised')).checked = Boolean(details.zonaImmunocompromised ?? details.immunocompromised);
  }

  function appointmentFromForm() {
    const appointment = {
      id: $('#vacc-appointmentId').value || crypto.randomUUID(),
      date: $('#vacc-appointmentDate').value,
      time: $('#vacc-appointmentTime').value,
      name: $('#vacc-patientName').value.trim(),
      phone: $('#vacc-phone').value.trim(),
      ramq: $('#vacc-ramq').value,
      birthDate: $('#vacc-birthDate').value,
      vaccines: vaccinesFromForm(),
      vaccineDetails: { ...appointmentDetailsDraft, ...vaccineDetailsFromForm(), preImmunization: clinicalDraft(appointmentDetailsDraft.preImmunization) },
      otherVaccine: $('#vacc-otherVaccine').value.trim(),
      callNumber: appointments.find((item) => item.id === $('#vacc-appointmentId').value)?.callNumber || '',
      status: $('#vacc-status').value,
      notes: $('#vacc-notes').value.trim(),
      revision: Number($('#vacc-appointmentRevision').value || 0),
    };
    if (!['present', 'vaccine'].includes(appointment.status)) appointment.callNumber = '';
    appointment.vaccineDetails.eligibilityResults = eligibilityResults(appointment);
    return appointment;
  }

  function interestFromForm() {
    const interest = {
      id: $('#vacc-interestId').value || crypto.randomUUID(),
      name: $('#vacc-interestName').value.trim(),
      phone: $('#vacc-interestPhone').value.trim(),
      ramq: $('#vacc-interestRamq').value,
      birthDate: $('#vacc-interestBirthDate').value,
      vaccines: vaccinesFromForm('interest'),
      vaccineDetails: { ...interestDetailsDraft, ...vaccineDetailsFromForm('interest'), preImmunization: clinicalDraft(interestDetailsDraft.preImmunization) },
      otherVaccine: $('#vacc-interestOtherVaccine').value.trim(),
      notes: $('#vacc-interestNotes').value.trim(),
      revision: Number($('#vacc-interestRevision').value || 0),
    };
    interest.vaccineDetails.eligibilityResults = eligibilityResults(interest);
    return interest;
  }

  function updateVaccineTriage(prefix = '') {
    const id = (name) => `#vacc-${prefix ? `interest${name}` : `${name[0].toLowerCase()}${name.slice(1)}`}`;
    const record = prefix ? interestFromForm() : appointmentFromForm();
    MANUAL_VACCINE_KEYS.forEach((key) => {
      $(id(`${vaccineFieldName(key)}DoseWrap`)).classList.toggle('hidden', !record.vaccines[key]);
    });
    $(id('ShingrixDoseWrap')).classList.toggle('hidden', !record.vaccines.zona);
    const age = ageOnDate(record.birthDate);
    const hasTriage = ['grippe', 'covid', 'pneumonie', 'zona', 'vrs'].some((vaccine) => record.vaccines[vaccine]);
    $(id('VaccineTriage')).classList.toggle('hidden', !hasTriage);
    $(id('GrippeTriage')).classList.toggle('hidden', !record.vaccines.grippe);
    $(id('CovidTriage')).classList.toggle('hidden', !record.vaccines.covid);
    $(id('PneumonieTriage')).classList.toggle('hidden', !record.vaccines.pneumonie || !age || age.years < 65);
    $(id('ZonaTriage')).classList.toggle('hidden', !record.vaccines.zona);

    const fluad = record.vaccines.grippe && record.vaccineDetails.grippeProduct === 'fluad';
    const regular = record.vaccines.grippe && ['regulier', 'fluzone'].includes(record.vaccineDetails.grippeProduct);
    const showFluadChsld = fluad && age?.years >= 65;
    const showRegularQuestions = regular && age && age.years < 65;
    $(id('FluadChsldWrap')).classList.toggle('hidden', !showFluadChsld);
    $(id('FluChronicConditionWrap')).classList.toggle('hidden', !(showRegularQuestions && age.months >= 6));
    $(id('FluCollectiveSettingWrap')).classList.toggle('hidden', !showRegularQuestions);
    $(id('FluPregnantSecondTrimesterWrap')).classList.toggle('hidden', !(showRegularQuestions && age.months >= 6));
    $(id('FluHouseholdRiskWrap')).classList.toggle('hidden', !showRegularQuestions);
    $(id('FluHealthcareWorkerWrap')).classList.toggle('hidden', !showRegularQuestions);
    $(id('GrippeQuestions')).classList.toggle('hidden', !(showFluadChsld || showRegularQuestions));

    const showCovidQuestions = record.vaccines.covid && age && age.years < 75;
    $(id('CovidQuestions')).classList.toggle('hidden', !showCovidQuestions);
    $(id('CovidImmunocompromised')).closest('label').classList.toggle('hidden', !(showCovidQuestions && age.months >= 6));
    $(id('CovidDialysis')).closest('label').classList.toggle('hidden', !(showCovidQuestions && age.months >= 6));
    $(id('CovidChronicCondition')).closest('label').classList.toggle('hidden', !(showCovidQuestions && age.months >= 6));
    $(id('CovidRemoteCommunity')).closest('label').classList.toggle('hidden', !(showCovidQuestions && age.years >= 18));
    $(id('ZonaQuestions')).classList.toggle('hidden', !(record.vaccines.zona && age && age.years >= 18 && age.years < 71));
    $(id('PneumoniaWantsCapvaxive')).closest('label').classList.toggle('hidden', record.vaccineDetails.pneumoniaDoseAfter65 !== 'oui');
    renderEligibilityResults(record, $(id('TriageResults')));
  }

  function syncBirthDateFromRamq(prefix = '') {
    const ramq = $(prefix ? '#vacc-interestRamq' : '#vacc-ramq');
    const birthDate = $(prefix ? '#vacc-interestBirthDate' : '#vacc-birthDate');
    const hint = $(prefix ? '#vacc-interestBirthDateHint' : '#vacc-birthDateHint');
    ramq.value = formatRamq(ramq.value);
    const derived = deriveBirthDateFromRamq(ramq.value);
    if (derived.birthDate) birthDate.value = derived.birthDate;
    hint.textContent = derived.ambiguous ? `RAMQ ambigu (${derived.candidateAges.join(' ou ')} ans): confirmez la date.` : '';
    updateVaccineTriage(prefix);
  }

  function updateBirthDateHint(prefix = '') {
    $(prefix ? '#vacc-interestBirthDateHint' : '#vacc-birthDateHint').textContent = '';
  }

  function validatePatientRecord(record, { appointment = false } = {}) {
    const en = isVaccEn();
    if (appointment && (!record.date || !record.time)) return en ? 'Date and time are required.' : 'Date et heure sont requises.';
    if (!record.name || !record.phone) return en ? 'Name and phone number are required.' : 'Nom et téléphone sont requis.';
    if (!/^[A-Z]{4}\d{8}$/.test(record.ramq.replace(/[^A-Z0-9]/g, '').toUpperCase())) {
      return en ? 'Enter a valid RAMQ number: 4 letters and 8 digits.' : 'Entrez un RAMQ valide: 4 lettres et 8 chiffres.';
    }
    if (record.birthDate && !ageOnDate(record.birthDate)) return en ? 'Enter a valid date of birth.' : 'Entrez une date de naissance valide.';
    if (!Object.values(record.vaccines).some(Boolean)) return en ? 'Select at least one vaccine.' : 'Choisissez au moins un vaccin.';
    if (record.vaccines.other && !record.otherVaccine) return en ? 'Specify the other vaccine.' : 'Précisez le vaccin Autre.';
    if (['grippe', 'covid', 'pneumonie', 'zona', 'vrs'].some((vaccine) => record.vaccines[vaccine]) && !record.birthDate) {
      return en ? 'Date of birth is required to determine public coverage.' : 'Date de naissance requise pour déterminer la gratuité.';
    }
    if (record.vaccines.grippe && !record.vaccineDetails.grippeProduct) return en ? 'Choose Fluad, Fluviral, or Fluzone.' : 'Choisissez Fluad, Fluviral ou Fluzone.';
    if (record.vaccines.pneumonie && ageOnDate(record.birthDate)?.years >= 65 && !record.vaccineDetails.pneumoniaDoseAfter65) {
      return en ? 'Indicate whether a pneumonia vaccine dose was received since age 65.' : 'Indiquez si une dose contre la pneumonie a été reçue depuis 65 ans.';
    }
    return '';
  }

  function validateForm(appointment) {
    const en = isVaccEn();
    const patientError = validatePatientRecord(appointment, { appointment: true });
    if (patientError) return patientError;
    if (appointment.callNumber && !['present', 'vaccine'].includes(appointment.status)) {
      return en ? 'Mark patient as Present before assigning a call number.' : 'Cliquez Présent avant d’entrer le numéro.';
    }
    const taken = appointment.callNumber && callNumberTaken(appointment.date, appointment.callNumber, appointment.id);
    if (taken) {
      return en ? `Number ${appointment.callNumber} is already assigned to ${taken.name}.` : `Le numéro ${appointment.callNumber} est déjà utilisé par ${taken.name}.`;
    }
    const current = appointments.find((item) => item.id === appointment.id);
    const unchanged = current && current.date === appointment.date && current.time === appointment.time;
    if (!unchanged && !clinicSlotTimes(appointment.date).includes(appointment.time)) {
      return en ? 'Choose an available slot during vaccination hours.' : 'Choisissez un créneau disponible pendant les heures de vaccination.';
    }
    if ((!unchanged || current?.status === 'annule') && appointment.status !== 'annule'
      && activeSlotAppointments(appointment.date, appointment.time).some((item) => item.id !== appointment.id)) {
      return en ? 'This time slot is already booked. Choose another time.' : 'Ce créneau est déjà pris. Choisissez une autre heure.';
    }
    return '';
  }

  function fillForm(appointment) {
    appointmentDetailsDraft = structuredClone(appointment.vaccineDetails || {});
    $('#vacc-appointmentId').value = appointment.id || '';
    $('#vacc-appointmentRevision').value = appointment.revision || 0;
    $('#vacc-appointmentInterestId').value = appointment.interestId || '';
    $('#vacc-appointmentInterestRevision').value = appointment.interestRevision || 0;
    $('#vacc-appointmentDate').value = appointment.date;
    renderAppointmentSlots(appointment.time);
    $('#vacc-patientName').value = appointment.name || '';
    $('#vacc-phone').value = formatPhone(appointment.phone || '');
    $('#vacc-ramq').value = formatRamq(appointment.ramq || '');
    $('#vacc-birthDate').value = appointment.birthDate || '';
    fillVaccines(appointment.vaccines);
    fillVaccineDetails(appointment.vaccineDetails);
    $('#vacc-otherVaccine').value = appointment.otherVaccine || '';
    $('#vacc-status').value = appointment.status || 'planifie';
    $('#vacc-notes').value = appointment.notes || '';
    $('#vacc-editorTitle').textContent = appointment.id
      ? (isVaccEn() ? 'Edit appointment' : 'Modifier le rendez-vous')
      : (isVaccEn() ? 'New appointment' : 'Nouveau rendez-vous');
    $('#vacc-btnDelete').classList.toggle('hidden', !appointment.id);
    $('#vacc-btnCloneAppointment').classList.toggle('hidden', !appointment.id);
    $('#vacc-vaccineTriage').open = !appointment.id;
    $('#vacc-btnReturnToInterest').classList.toggle('hidden', !appointment.id || !['planifie', 'present', 'absent'].includes(appointment.status));
    $('#vacc-btnNewInterestFromAppointment').classList.toggle('hidden', !appointment.id || appointment.status === 'annule');
    toggleOtherVaccine();
    updateVaccineTriage();
    syncBirthDateFromRamq();
    setFormError();
    $('#vacc-editorPanel').classList.add('open');
  }

  function nextOpenClinicDate(startDate) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate || '')) return startDate;
    const d = new Date(`${startDate}T12:00:00`);
    for (let i = 0; i < 7; i += 1) {
      const candidate = localDate(d);
      if (clinicSlotTimes(candidate).length > 0) return candidate;
      d.setDate(d.getDate() + 1);
    }
    return startDate;
  }

  function newAppointment(date = $('#vacc-scheduleDate').value || localDate(), time = '', { focus = true } = {}) {
    const resolvedDate = !time && clinicSlotTimes(date).length === 0 ? nextOpenClinicDate(date) : date;
    fillForm({
      id: '',
      revision: 0,
      date: resolvedDate,
      time,
      name: '',
      phone: '',
      ramq: '',
      birthDate: '',
      vaccines: Object.fromEntries(VACCINE_KEYS.map((key) => [key, false])),
      vaccineDetails: {},
      otherVaccine: '',
      status: 'planifie',
      notes: '',
    });
    if (focus) $('#vacc-patientName').focus();
  }

  function editAppointment(id) {
    const appointment = appointments.find((item) => item.id === id);
    if (appointment) fillForm(appointment);
  }

  async function handleSave(event) {
    event.preventDefault();
    if (saving) return;
    const appointment = resetAdministrationOnReplan(
      appointmentFromForm(),
      appointments.find((item) => item.id === $('#vacc-appointmentId').value),
    );
    const error = validateForm(appointment);
    if (error) return setFormError(error);
    setFormError();
    stampClinicalReview(appointment);
    saving = true;
    $('#vacc-btnSave').disabled = true;
    $('#vacc-saveState').textContent = 'Sauvegarde…';
    const token = mountToken;
    try {
      const interestId = $('#vacc-appointmentInterestId').value;
      const saved = await saveAppointment(appointment, {
        interestLink: interestId ? { id: interestId, revision: Number($('#vacc-appointmentInterestRevision').value || 0) } : null,
      });
      if (!saved || token !== mountToken) return;
      $('#vacc-scheduleDate').value = saved.date;
      calendarMonth = saved.date.slice(0, 7);
      render();
      newAppointment(saved.date);
      setSyncStatus('online', 'Synchronisé');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409) {
        await loadBootstrap();
        setFormError(/créneau/i.test(err.message)
          ? 'Ce créneau vient d’être pris sur un autre poste. Choisissez une autre heure.'
          : 'Ce rendez-vous a été modifié sur un autre poste. Version récente chargée; vérifiez avant de recommencer.');
        const remote = appointments.find((item) => item.id === appointment.id);
        if (remote) fillForm(remote);
      } else {
        setFormError(`Sauvegarde impossible: ${err.message}`);
        setSyncStatus('offline', 'Synchronisation interrompue');
      }
    } finally {
      saving = false;
      if (token === mountToken) {
        $('#vacc-btnSave').disabled = false;
        $('#vacc-saveState').textContent = '';
      }
    }
  }

  async function returnToInterest() {
    if (saving) return;
    const appointment = appointmentFromForm();
    const linked = interests.find((item) => item.appointmentId === appointment.id);
    if (!window.confirm('Ce rendez-vous sera retiré du calendrier et le patient sera remis dans la liste d’attente sans date. Continuer?')) return;
    saving = true;
    $('#vacc-btnReturnToInterest').disabled = true;
    $('#vacc-btnSave').disabled = true;
    setFormError();
    const token = mountToken;
    try {
      const result = await apiFetch(`/appointments/${encodeURIComponent(appointment.id)}/return-to-interest`, {
        method: 'POST',
        body: JSON.stringify({
          appointment,
          baseRevision: appointment.revision,
          interestId: linked?.id,
          interestRevision: linked?.revision,
        }),
      });
      if (token !== mountToken) return;
      appointments = appointments.filter((item) => item.id !== result.appointment.id);
      const interestIndex = interests.findIndex((item) => item.id === result.interest.id);
      if (interestIndex >= 0) interests[interestIndex] = result.interest;
      else interests.push(result.interest);
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      newAppointment();
      render();
      showToast('Patient remis dans la liste d’attente');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409) {
        await loadBootstrap();
        const remote = appointments.find((item) => item.id === appointment.id);
        if (remote) fillForm(remote);
      }
      setFormError(`Retour à la liste impossible: ${err.message}`);
    } finally {
      saving = false;
      if (token === mountToken) {
        $('#vacc-btnReturnToInterest').disabled = false;
        $('#vacc-btnSave').disabled = false;
      }
    }
  }

  async function cloneAppointment() {
    if (saving || !$('#vacc-appointmentId').value) return;
    const source = appointmentFromForm();
    const error = validateForm(source);
    if (error) return setFormError(error);
    stampClinicalReview(source);
    saving = true;
    $('#vacc-btnCloneAppointment').disabled = true;
    $('#vacc-btnSave').disabled = true;
    setFormError();
    const token = mountToken;
    try {
      const saved = await saveAppointment(source, { quiet: true });
      if (!saved || token !== mountToken) return;
      render();
      fillForm({
        id: '',
        revision: 0,
        date: saved.date,
        time: '',
        name: saved.name,
        phone: saved.phone,
        ramq: saved.ramq,
        birthDate: saved.birthDate,
        vaccines: Object.fromEntries(VACCINE_KEYS.map((key) => [key, false])),
        vaccineDetails: {},
        otherVaccine: '',
        status: 'planifie',
        notes: '',
      });
      $('#vacc-appointmentDate').focus();
      showToast('Rendez-vous sauvegardé. Choisissez la date et les vaccins du nouveau rendez-vous.');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409 || err.status === 410) {
        await loadBootstrap();
        const remote = appointments.find((item) => item.id === source.id);
        if (remote) fillForm(remote);
      }
      setFormError(`Clonage impossible: ${err.message}`);
    } finally {
      saving = false;
      if (token === mountToken) {
        $('#vacc-btnCloneAppointment').disabled = false;
        $('#vacc-btnSave').disabled = false;
      }
    }
  }

  async function deleteCurrent() {
    const id = $('#vacc-appointmentId').value;
    if (!id) return;
    const appointment = appointments.find((item) => item.id === id);
    if (!window.confirm(`Supprimer le rendez-vous de ${appointment?.name || 'ce patient'}?`)) return;
    const token = mountToken;
    try {
      await apiFetch(`/appointments/${encodeURIComponent(id)}/delete`, {
        method: 'POST',
        body: JSON.stringify({ baseRevision: appointment?.revision || 0 }),
      });
      if (token !== mountToken) return;
      appointments = appointments.filter((item) => item.id !== id);
      newAppointment();
      render();
      showToast('Rendez-vous supprimé');
    } catch (err) {
      if (token === mountToken) await handleQuickError(err);
    }
  }

  function newInterestFromAppointment() {
    const source = appointments.find((item) => item.id === $('#vacc-appointmentId').value);
    if (!source || source.status === 'annule') return;
    openInterestDialog();
    $('#vacc-interestName').value = source.name;
    $('#vacc-interestPhone').value = formatPhone(source.phone);
    $('#vacc-interestRamq').value = formatRamq(source.ramq);
    $('#vacc-interestBirthDate').value = source.birthDate || '';
    updateVaccineTriage('interest');
    $('#vacc-interestName').focus();
  }

  function openInterestDialog(interest = null) {
    interestDetailsDraft = structuredClone(interest?.vaccineDetails || {});
    $('#vacc-interestId').value = interest?.id || '';
    $('#vacc-interestRevision').value = interest?.revision || 0;
    $('#vacc-interestName').value = interest?.name || '';
    $('#vacc-interestPhone').value = formatPhone(interest?.phone || '');
    $('#vacc-interestRamq').value = formatRamq(interest?.ramq || '');
    $('#vacc-interestBirthDate').value = interest?.birthDate || '';
    fillVaccines(interest?.vaccines, 'interest');
    fillVaccineDetails(interest?.vaccineDetails, 'interest');
    $('#vacc-interestOtherVaccine').value = interest?.otherVaccine || '';
    $('#vacc-interestNotes').value = interest?.notes || '';
    $('#vacc-interestDialogTitle').textContent = interest ? 'Modifier le patient intéressé' : 'Ajouter un patient';
    $('#vacc-btnSaveInterest').textContent = interest ? 'Sauvegarder' : 'Ajouter à la liste';
    $('#vacc-interestVaccineTriage').open = !interest?.id;
    setInterestFormError();
    toggleInterestOtherVaccine();
    updateVaccineTriage('interest');
    syncBirthDateFromRamq('interest');
    openVaccModal($('#vacc-interestDialog'));
    $('#vacc-interestName').focus();
  }

  function openInterestList() {
    interestScheduleDate = '';
    renderInterests();
    openVaccModal($('#vacc-interestListDialog'));
    $('#vacc-interestSearch').focus();
  }

  async function saveInterest(event) {
    event.preventDefault();
    if (saving) return;
    const interest = interestFromForm();
    const error = validatePatientRecord(interest);
    if (error) return setInterestFormError(error);
    stampClinicalReview(interest);
    saving = true;
    $('#vacc-btnSaveInterest').disabled = true;
    const token = mountToken;
    try {
      const result = await apiFetch(`/interests/${encodeURIComponent(interest.id)}/save`, {
        method: 'POST',
        body: JSON.stringify({ interest, baseRevision: interest.revision }),
      });
      if (token !== mountToken) return;
      const index = interests.findIndex((item) => item.id === result.interest.id);
      if (index >= 0) interests[index] = result.interest;
      else interests.push(result.interest);
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      $('#vacc-interestDialog').close();
      renderInterests();
      showToast('Patient ajouté à la liste d’attente');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409 || err.status === 410) await loadBootstrap();
      setInterestFormError(`Sauvegarde impossible: ${err.message}`);
    } finally {
      saving = false;
      if (token === mountToken) $('#vacc-btnSaveInterest').disabled = false;
    }
  }

  async function deleteInterest(interest) {
    if (!window.confirm(`Retirer ${interest.name} de la liste d’attente?`)) return;
    const token = mountToken;
    try {
      const result = await apiFetch(`/interests/${encodeURIComponent(interest.id)}/delete`, {
        method: 'POST',
        body: JSON.stringify({ baseRevision: interest.revision }),
      });
      if (token !== mountToken) return;
      interests = interests.filter((item) => item.id !== interest.id);
      manifestStamp = result.manifestUpdatedAt || manifestStamp;
      renderInterests();
      showToast('Patient retiré de la liste');
    } catch (err) {
      if (token === mountToken) await handleQuickError(err);
    }
  }

  function appointmentFromInterest(interest, date, time) {
    return {
      id: crypto.randomUUID(),
      revision: 0,
      date,
      time,
      name: interest.name,
      phone: interest.phone,
      ramq: interest.ramq,
      birthDate: interest.birthDate || '',
      vaccines: interest.vaccines,
      vaccineDetails: interest.vaccineDetails || {},
      otherVaccine: interest.otherVaccine || '',
      status: 'planifie',
      notes: interest.notes || '',
    };
  }

  function renderScheduleSlots() {
    const board = $('#vacc-scheduleInterestSlots');
    const date = $('#vacc-scheduleInterestDate').value;
    board.replaceChildren();
    const times = clinicSlotTimes(date);
    if (!times.length) board.append(el('p', 'vacc-empty', date ? 'Fermé le dimanche. Choisissez une autre date.' : 'Choisissez une date.'));
    times.forEach((time) => {
      const booked = date ? activeSlotAppointments(date, time) : [];
      const full = booked.length >= CLINIC_SLOT_CAPACITY;
      const button = el('button', `vacc-schedule-slot${booked.length ? ' has-patient' : ''}${full ? ' is-full' : ''}`);
      button.type = 'button';
      button.disabled = !date || full || saving;
      const names = booked.map((item) => item.name).join(', ');
      button.append(el('span', 'vacc-schedule-slot-time', time));
      if (full) button.append(el('span', 'vacc-schedule-slot-count', 'Pris'));
      if (names) {
        const occupants = el('span', 'vacc-schedule-slot-names', names);
        occupants.title = names;
        button.append(occupants);
      }
      button.setAttribute('aria-label', full ? `${time}, pris, ${names}` : time);
      button.addEventListener('click', () => confirmScheduleInterest(time));
      board.append(button);
    });
  }

  function scheduleInterest(id) {
    const interest = interests.find((item) => item.id === id);
    if (!interest || interestScheduleState(interest) === 'planifie') return;
    $('#vacc-scheduleInterestForm').dataset.interestId = interest.id;
    $('#vacc-scheduleInterestPatient').textContent = interest.name;
    $('#vacc-scheduleInterestDate').value = interestScheduleDate || $('#vacc-scheduleDate').value || localDate();
    interestScheduleDate = $('#vacc-scheduleInterestDate').value;
    setScheduleInterestError();
    renderScheduleSlots();
    openVaccModal($('#vacc-scheduleInterestDialog'));
    $('#vacc-scheduleInterestDate').focus();
  }

  async function confirmScheduleInterest(time) {
    if (saving) return;
    const interest = interests.find((item) => item.id === $('#vacc-scheduleInterestForm').dataset.interestId);
    if (!interest) return setScheduleInterestError('Patient introuvable dans la liste.');
    const date = $('#vacc-scheduleInterestDate').value;
    if (activeSlotAppointments(date, time).length >= CLINIC_SLOT_CAPACITY) {
      renderScheduleSlots();
      return setScheduleInterestError('Ce créneau est déjà pris.');
    }
    const appointment = appointmentFromInterest(interest, date, time);
    const error = validateForm(appointment);
    if (error) return setScheduleInterestError(error);
    saving = true;
    renderScheduleSlots();
    const token = mountToken;
    try {
      const saved = await saveAppointment(appointment, {
        quiet: true,
        interestLink: { id: interest.id, revision: interest.revision },
      });
      if (!saved || token !== mountToken) return;
      $('#vacc-scheduleInterestDialog').close();
      render();
      showToast(`${interest.name} planifié à ${time}`);
      setSyncStatus('online', 'Synchronisé');
    } catch (err) {
      if (token !== mountToken) return;
      if (err.status === 409 || err.status === 410) {
        await loadBootstrap();
        renderScheduleSlots();
        setScheduleInterestError(err.status === 409 && /déjà pris/i.test(err.message)
          ? 'Ce créneau vient d’être pris. Choisissez une autre case horaire.'
          : 'Ce patient a été modifié sur un autre poste. Liste actualisée.');
      } else {
        setScheduleInterestError(`Planification impossible: ${err.message}`);
        setSyncStatus('offline', 'Synchronisation interrompue');
      }
    } finally {
      saving = false;
      if (token === mountToken && $('#vacc-scheduleInterestDialog').open) renderScheduleSlots();
    }
  }

  function shiftScheduleDay(days) {
    if (rangeEnabled) {
      const { start, end } = selectedDateBounds();
      const sDate = new Date(`${start}T12:00:00`);
      const eDate = new Date(`${end}T12:00:00`);
      const span = Math.max(1, Math.round((eDate - sDate) / 86_400_000) + 1);
      const step = days * span;
      sDate.setDate(sDate.getDate() + step);
      eDate.setDate(eDate.getDate() + step);
      $('#vacc-scheduleDate').value = localDate(sDate);
      if ($('#vacc-scheduleDateEnd')) $('#vacc-scheduleDateEnd').value = localDate(eDate);
      calendarMonth = $('#vacc-scheduleDate').value.slice(0, 7);
      rangeAnchor = '';
      render();
      return;
    }
    const date = new Date(`${$('#vacc-scheduleDate').value}T12:00:00`);
    date.setDate(date.getDate() + days);
    $('#vacc-scheduleDate').value = localDate(date);
    calendarMonth = $('#vacc-scheduleDate').value.slice(0, 7);
    render();
  }

  function toggleOtherVaccine() {
    $('#vacc-otherVaccineWrap').classList.toggle('hidden', !$('#vacc-vaccineOther').checked);
  }

  function toggleInterestOtherVaccine() {
    $('#vacc-interestOtherVaccineWrap').classList.toggle('hidden', !$('#vacc-interestVaccineOther').checked);
  }

  async function loadBootstrap() {
    const token = mountToken;
    const data = await apiFetch('/bootstrap');
    if (token !== mountToken) return;
    appointments = Array.isArray(data.appointments) ? data.appointments : [];
    interests = Array.isArray(data.interests) ? data.interests : [];
    manifestStamp = data.manifest?.updatedAt || '';
    pharmacistSettings = data.settings || { pharmacistName: '', licenseNumber: '' };
    settingsUpdatedAt = data.settingsUpdatedAt || '';
    render();
    setSyncStatus('online', 'Synchronisé');
  }

  async function poll() {
    if (saving || document.hidden || !isVisible?.()) return;
    const token = mountToken;
    try {
      const manifest = await apiFetch('/manifest');
      if (token !== mountToken || !isVisible?.()) return;
      if (!manifestStamp || manifest.updatedAt !== manifestStamp) {
        await loadBootstrap();
      } else {
        setSyncStatus('online', 'Synchronisé');
        renderOverdue();
        if ($('#vacc-searchAllDates').checked && /^retards?$/.test(normalizeAppointmentSearch($('#vacc-search').value))) {
          renderGlobalSearch();
        }
      }
    } catch {
      if (token === mountToken) setSyncStatus('offline', 'Synchronisation interrompue');
    }
  }

  function bindScheduleShortcuts() {
    const shortcuts = $('#vacc-scheduleShortcuts');
    const filters = $('.vacc-filters');
    let framePending = false;
    const update = () => {
      framePending = false;
      if (!isVisible?.()) {
        shortcuts.classList.add('hidden');
        document.body.classList.remove('has-schedule-shortcuts');
        return;
      }
      const header = document.body.classList.contains('vacc-focus-mode')
        ? null
        : document.querySelector('header.top');
      const boundary = header ? header.getBoundingClientRect().bottom : 0;
      const showShortcuts = filters.getBoundingClientRect().bottom <= boundary;
      shortcuts.classList.toggle('hidden', !showShortcuts);
      document.body.classList.toggle('has-schedule-shortcuts', showShortcuts);
    };
    const requestUpdate = () => {
      if (framePending) return;
      framePending = true;
      window.requestAnimationFrame(update);
    };
    window.addEventListener('scroll', requestUpdate, { passive: true });
    window.addEventListener('resize', requestUpdate);
    new ResizeObserver(requestUpdate).observe($('.vacc-schedule-panel'));
    $('#vacc-btnShortcutInterests').addEventListener('click', openInterestList);
    $('#vacc-btnShortcutNew').addEventListener('click', () => {
      newAppointment();
      $('#vacc-patientName').focus({ preventScroll: true });
      $('#vacc-editorPanel').scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    $('#vacc-btnShortcutTop').addEventListener('click', () => {
      $('#vacc-scheduleDate').focus({ preventScroll: true });
      $('.vacc-schedule-heading').scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    update();
  }

  function bindEvents() {
    $('#vacc-btnFocus')?.addEventListener('click', () => setFocusMode(!focusMode));
    function applyVaccLang() {
      syncFocusButtonLabel();
      const en = isVaccEn();
      const set = (sel, txt) => { const n = $(sel); if (n) n.textContent = txt; };
      set('#vacc-editorPanel .eyebrow', en ? 'FILE' : 'DOSSIER');
      set('#vacc-datetime-legend', en ? 'Date and time' : 'Date et heure');
      const idVal = $('#vacc-appointmentId')?.value;
      set('#vacc-editorTitle', idVal
        ? (en ? 'Edit appointment' : 'Modifier le rendez-vous')
        : (en ? 'New appointment' : 'Nouveau rendez-vous'));
      const setLabel = (inputId, txt) => {
        const lbl = $(`#${inputId}`)?.closest('label');
        if (!lbl) return;
        const t = [...lbl.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
        if (t) t.nodeValue = txt;
      };
      setLabel('vacc-phone', en ? 'Phone' : 'Téléphone');
      setLabel('vacc-patientName', en ? 'Full name' : 'Nom complet');
      setLabel('vacc-birthDate', en ? 'Date of birth' : 'Date de naissance');
      setLabel('vacc-appointmentDate', en ? 'Date' : 'Date');
      setLabel('vacc-appointmentTime', en ? 'Available time' : 'Heure disponible');
      setLabel('vacc-status', en ? 'Status' : 'Statut');
      setLabel('vacc-notes', en ? 'Notes' : 'Notes');
      set('#vacc-btnSave', en ? 'Save' : 'Sauvegarder');
      set('#vacc-btnDelete', en ? 'Delete' : 'Supprimer');
      set('#vacc-btnReturnToInterest', en ? 'Return to waitlist' : 'Retour liste');
      set('#vacc-btnCloneAppointment', en ? 'Duplicate' : 'Cloner');
      set('#vacc-btnNewInterestFromAppointment', en ? 'Add to waitlist' : 'Ajouter à la liste');
      set('#vacc-btnPreImmunization', en ? 'Pre-immunization' : 'Pré-immunisation');
      set('#vacc-btnInterestPreImmunization', en ? 'Pre-immunization' : 'Pré-immunisation');
      const interestBtn = $('#vacc-btnOpenInterests');
      if (interestBtn) {
        const t = [...interestBtn.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
        if (t) t.nodeValue = en ? 'Waitlist ' : 'Liste d’attente ';
      }
      set('#vacc-btnNew', en ? '+ New appointment' : '+ Nouveau rendez-vous');
      set('#vacc-btnStats', en ? 'Statistics' : 'Statistiques');
      set('#vacc-btnSettings', en ? 'Settings & backup' : 'Paramètres et sauvegarde');
      set('#vacc-scheduleInterestTitle', en ? 'Choose a time slot' : 'Choisir un créneau');
      set('#vacc-btnCancelScheduleInterest', en ? 'Cancel' : 'Annuler');
      set('#vacc-btnCancelInterest', en ? 'Cancel' : 'Annuler');
      set('#vacc-btnCancelClinical', en ? 'Cancel' : 'Annuler');
      for (const selId of ['#vacc-statusFilter', '#vacc-status']) {
        const sel = $(selId);
        if (!sel) continue;
        for (const opt of sel.options) {
          if (!opt.value) opt.textContent = en ? 'All statuses' : 'Tous les statuts';
          else opt.textContent = vaccStatusLabel(opt.value);
        }
      }
      for (const [key, field] of [['dcat', 'Dcat'], ['vph', 'Vph']]) {
        const labelTxt = manualVaccineName(key);
        for (const checkId of [`#vacc-vaccine${field}`, `#vacc-interestVaccine${field}`]) {
          const chk = $(checkId);
          const lbl = chk?.closest('label');
          if (!lbl) continue;
          const span = lbl.querySelector('span');
          if (span) span.textContent = labelTxt;
          else {
            const t = [...lbl.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
            if (t) t.nodeValue = ` ${labelTxt}`;
          }
        }
      }
      const syncNode = $('#vacc-syncStatus');
      if (syncNode?.dataset?.rawStatus) {
        const mode = syncNode.classList.contains('offline') ? 'offline' : 'online';
        setSyncStatus(mode, syncNode.dataset.rawStatus);
      }
      renderOverdue();
      render();
    }
    window.addEventListener('pharmasoins:langchange', applyVaccLang);
    if (isVaccEn()) applyVaccLang();
    const VACC_MODAL_IDS = [
      '#vacc-statsDialog',
      '#vacc-settingsDialog',
      '#vacc-interestListDialog',
      '#vacc-interestDialog',
      '#vacc-scheduleInterestDialog',
      '#vacc-clinicalDialog',
      '#vacc-vaccineInfoDialog',
    ];
    for (const sel of VACC_MODAL_IDS) {
      const dlg = $(sel);
      if (!dlg) continue;
      dlg.addEventListener('close', () => {
        if (modalReturnStack.length > 0 && modalReturnStack[modalReturnStack.length - 1].child === dlg) {
          const { parent } = modalReturnStack.pop();
          if (parent && !parent.open) parent.showModal();
        }
      });
    }
    $('#vacc-btnStats').addEventListener('click', () => { renderStats(); openVaccModal($('#vacc-statsDialog')); });
    $('#vacc-btnCloseStats').addEventListener('click', () => $('#vacc-statsDialog').close());
    $('#vacc-appointmentForm').addEventListener('submit', handleSave);
    $('#vacc-appointmentDate').addEventListener('change', () => { renderAppointmentSlots(''); setFormError(); });
    $('#vacc-interestForm').addEventListener('submit', saveInterest);
    $('#vacc-scheduleInterestForm').addEventListener('submit', (event) => event.preventDefault());
    $('#vacc-scheduleInterestDate').addEventListener('change', () => {
      interestScheduleDate = $('#vacc-scheduleInterestDate').value;
      setScheduleInterestError();
      renderScheduleSlots();
    });
    $('#vacc-scheduleInterestDialog').addEventListener('cancel', (event) => {
      event.preventDefault();
      $('#vacc-scheduleInterestDialog').close();
    });
    $('#vacc-btnCloseScheduleInterest').addEventListener('click', () => $('#vacc-scheduleInterestDialog').close());
    $('#vacc-btnCancelScheduleInterest').addEventListener('click', () => $('#vacc-scheduleInterestDialog').close());
    $('#vacc-btnNew').addEventListener('click', () => newAppointment());
    $('#vacc-btnShowCancelled').addEventListener('click', () => { cancelledDayVisible = !cancelledDayVisible; render(); });
    $('#vacc-btnOpenInterests').addEventListener('click', openInterestList);
    $('#vacc-btnPrintInterests').addEventListener('click', printInterests);
    $('#vacc-btnNewInterest').addEventListener('click', () => openInterestDialog());
    $('#vacc-btnCloseInterestList').addEventListener('click', () => $('#vacc-interestListDialog').close());
    $('#vacc-btnCloseInterest').addEventListener('click', () => $('#vacc-interestDialog').close());
    $('#vacc-btnCancelInterest').addEventListener('click', () => $('#vacc-interestDialog').close());
    root.querySelectorAll('[data-open-vaccine-info]').forEach((button) => button.addEventListener('click', () => openVaccModal($('#vacc-vaccineInfoDialog'))));
    $('#vacc-btnCloseVaccineInfo').addEventListener('click', () => $('#vacc-vaccineInfoDialog').close());
    $('#vacc-btnSettings').addEventListener('click', openSettingsDialog);
    $('#vacc-pharmacistSettingsForm').addEventListener('submit', saveSettings);
    $('#vacc-btnBulkReview').addEventListener('click', bulkReviewPreImmunization);
    $('#vacc-vaccineLotsForm').addEventListener('submit', (event) => event.preventDefault());
    $('#vacc-lotVaccine').addEventListener('change', () => $('#vacc-lotProductWrap').classList.toggle('hidden', $('#vacc-lotVaccine').value !== 'grippe'));
    $('#vacc-btnAddLot').addEventListener('click', addVaccineLot);
    $('#vacc-btnPreImmunization').addEventListener('click', () => openClinicalDialog('appointment'));
    $('#vacc-btnInterestPreImmunization').addEventListener('click', () => openClinicalDialog('interest'));
    $('#vacc-clinicalForm').addEventListener('submit', applyClinicalDraft);
    $('#vacc-btnCloseClinical').addEventListener('click', () => $('#vacc-clinicalDialog').close());
    $('#vacc-btnCancelClinical').addEventListener('click', () => $('#vacc-clinicalDialog').close());
    $('#vacc-btnCloseSettings').addEventListener('click', () => { clearPendingRestore(); $('#vacc-settingsDialog').close(); });
    $('#vacc-settingsDialog').addEventListener('close', clearPendingRestore);
    $('#vacc-btnExportBackup').addEventListener('click', exportBackup);
    $('#vacc-btnRestoreBackup').addEventListener('click', () => $('#vacc-restoreFile').click());
    $('#vacc-restoreMode').addEventListener('change', clearPendingRestore);
    $('#vacc-restoreFile').addEventListener('change', (event) => {
      const file = event.target.files[0];
      event.target.value = '';
      if (file) previewRestoreBackup(file).catch((err) => setSettingsError(`Restauration refusée: ${err.message}`));
    });
    $('#vacc-btnConfirmRestore').addEventListener('click', confirmRestoreBackup);
    $('#vacc-btnCancelRestore').addEventListener('click', clearPendingRestore);
    $('#vacc-settingsDialog').addEventListener('click', (event) => {
      if (event.target === $('#vacc-settingsDialog')) {
        clearPendingRestore();
        $('#vacc-settingsDialog').close();
      }
    });
    $('#vacc-btnDelete').addEventListener('click', deleteCurrent);
    $('#vacc-btnOverdue').addEventListener('click', openNextOverdue);
    $('#vacc-btnReturnToInterest').addEventListener('click', returnToInterest);
    $('#vacc-btnNewInterestFromAppointment').addEventListener('click', newInterestFromAppointment);
    $('#vacc-btnCloneAppointment').addEventListener('click', cloneAppointment);

    const resizeHandle = $('#vacc-calendarResizeHandle');
    const setCalendarHeight = (value) => {
      const height = Math.max(130, Math.min(300, Math.round(value)));
      $('.vacc-shell').style.setProperty('--vacc-calendar-height', `${height}px`);
      resizeHandle.setAttribute('aria-valuenow', String(height));
    };
    let resizeDrag = null;
    resizeHandle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      resizeDrag = { y: event.clientY, height: Number(resizeHandle.getAttribute('aria-valuenow')) };
      resizeHandle.setPointerCapture(event.pointerId);
      resizeHandle.focus();
      event.preventDefault();
    });
    resizeHandle.addEventListener('pointermove', (event) => {
      if (resizeDrag) setCalendarHeight(resizeDrag.height + resizeDrag.y - event.clientY);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((type) => resizeHandle.addEventListener(type, () => { resizeDrag = null; }));
    resizeHandle.addEventListener('keydown', (event) => {
      const current = Number(resizeHandle.getAttribute('aria-valuenow'));
      const values = { ArrowUp: current + 10, ArrowDown: current - 10, Home: 130, End: 300 };
      if (values[event.key] === undefined) return;
      event.preventDefault();
      setCalendarHeight(values[event.key]);
    });

    $('#vacc-btnCloseEditor').addEventListener('click', () => $('#vacc-editorPanel').classList.remove('open'));
    $('#vacc-vaccineOther').addEventListener('change', toggleOtherVaccine);
    $('#vacc-interestVaccineOther').addEventListener('change', toggleInterestOtherVaccine);

    const appointmentTriageInputs = [
      'birthDate', 'vaccineGrippe', 'vaccineCovid', 'vaccinePneumonie', 'vaccineZona', 'vaccineVrs',
      'grippeProduct', 'pneumoniaDoseAfter65', 'pneumoniaWantsCapvaxive', 'fluadChsld',
      'fluChronicCondition', 'fluCollectiveSetting', 'fluPregnantSecondTrimester', 'fluHouseholdRisk', 'fluHealthcareWorker',
      'covidCollectiveSetting', 'covidImmunocompromised', 'covidDialysis', 'covidChronicCondition',
      'covidRemoteCommunity', 'covidPregnant', 'covidHealthcareWorker', 'zonaImmunocompromised',
    ];
    const interestTriageInputs = [
      'interestBirthDate', 'interestVaccineGrippe', 'interestVaccineCovid', 'interestVaccinePneumonie',
      'interestVaccineZona', 'interestVaccineVrs', 'interestGrippeProduct', 'interestPneumoniaDoseAfter65',
      'interestPneumoniaWantsCapvaxive', 'interestFluadChsld', 'interestFluHouseholdRisk', 'interestFluHealthcareWorker',
      'interestCovidCollectiveSetting', 'interestCovidImmunocompromised', 'interestFluChronicCondition',
      'interestFluCollectiveSetting', 'interestFluPregnantSecondTrimester', 'interestCovidDialysis',
      'interestCovidChronicCondition', 'interestCovidRemoteCommunity', 'interestCovidPregnant',
      'interestCovidHealthcareWorker', 'interestZonaImmunocompromised',
    ];
    MANUAL_VACCINE_KEYS.forEach((key) => {
      const name = vaccineFieldName(key);
      appointmentTriageInputs.push(`vaccine${name}`, `${key}Dose`);
      interestTriageInputs.push(`interestVaccine${name}`, `interest${name}Dose`);
    });
    appointmentTriageInputs.forEach((id) => $(`#vacc-${id}`).addEventListener('change', () => updateVaccineTriage()));
    interestTriageInputs.forEach((id) => $(`#vacc-${id}`).addEventListener('change', () => {
      if (id.startsWith('interestVaccine')) $('#vacc-interestVaccineTriage').open = true;
      updateVaccineTriage('interest');
    }));

    $('#vacc-birthDate').addEventListener('change', () => updateBirthDateHint());
    $('#vacc-interestBirthDate').addEventListener('change', () => updateBirthDateHint('interest'));
    $('#vacc-ramq').addEventListener('input', () => syncBirthDateFromRamq());
    $('#vacc-phone').addEventListener('blur', (event) => { event.target.value = formatPhone(event.target.value); });
    $('#vacc-interestRamq').addEventListener('input', () => syncBirthDateFromRamq('interest'));
    $('#vacc-interestPhone').addEventListener('blur', (event) => { event.target.value = formatPhone(event.target.value); });
    $('#vacc-interestSearch').addEventListener('input', renderInterests);
    $('#vacc-interestVaccineFilter').addEventListener('change', renderInterests);
    $('#vacc-interestScheduleFilter').addEventListener('change', renderInterests);
    $('#vacc-interestAgeFilter').addEventListener('change', renderInterests);
    $('#vacc-interestSort').addEventListener('change', renderInterests);
    $('#vacc-scheduleDate').addEventListener('change', () => {
      rangeAnchor = '';
      const start = $('#vacc-scheduleDate').value;
      if (rangeEnabled && $('#vacc-scheduleDateEnd') && (!$('#vacc-scheduleDateEnd').value || $('#vacc-scheduleDateEnd').value < start)) {
        $('#vacc-scheduleDateEnd').value = start;
      }
      calendarMonth = start.slice(0, 7);
      render();
    });
    $('#vacc-scheduleDateEnd')?.addEventListener('change', () => {
      rangeAnchor = '';
      render();
    });
    $('#vacc-btnRangeToggle')?.addEventListener('click', () => {
      rangeEnabled = !rangeEnabled;
      rangeAnchor = '';
      if (rangeEnabled && $('#vacc-scheduleDateEnd')) {
        const start = $('#vacc-scheduleDate').value || localDate();
        const currentEnd = $('#vacc-scheduleDateEnd').value;
        if (!currentEnd || currentEnd < start) {
          const d = new Date(`${start}T12:00:00`);
          d.setDate(d.getDate() + 6);
          $('#vacc-scheduleDateEnd').value = localDate(d);
        }
      }
      render();
    });
    $('#vacc-search').addEventListener('input', render);
    $('#vacc-searchAllDates').addEventListener('change', render);
    $('#vacc-btnCloseGlobalSearch').addEventListener('click', () => {
      $('#vacc-searchAllDates').checked = false;
      render();
      $('#vacc-search').focus();
    });
    $('#vacc-statusFilter').addEventListener('change', render);
    $('#vacc-vaccineFilter').addEventListener('change', render);
    $('#vacc-ageFilter').addEventListener('change', render);
    $('#vacc-btnPreviousDay').addEventListener('click', () => shiftScheduleDay(-1));
    $('#vacc-btnNextDay').addEventListener('click', () => shiftScheduleDay(1));
    $('#vacc-btnToday').addEventListener('click', () => {
      rangeEnabled = false;
      rangeAnchor = '';
      $('#vacc-scheduleDate').value = localDate();
      calendarMonth = $('#vacc-scheduleDate').value.slice(0, 7);
      render();
    });
    $('#vacc-btnPreviousMonth').addEventListener('click', () => shiftCalendarMonth(-1));
    $('#vacc-btnNextMonth').addEventListener('click', () => shiftCalendarMonth(1));
    document.addEventListener('visibilitychange', () => { if (!document.hidden && isVisible?.()) void poll(); });
  }

  for (const [value, label] of Object.entries(STATUS_LABELS)) {
    $('#vacc-status').add(new Option(label, value));
    $('#vacc-statusFilter').add(new Option(label, value));
  }
  let rememberedDate = '';
  try { rememberedDate = localStorage.getItem('vaccination.scheduleDate') || ''; } catch {}
  $('#vacc-scheduleDate').value = /^\d{4}-\d{2}-\d{2}$/.test(rememberedDate) ? rememberedDate : localDate();
  if (!$('#vacc-scheduleDate').value) $('#vacc-scheduleDate').value = localDate();
  calendarMonth = $('#vacc-scheduleDate').value.slice(0, 7);

  bindEvents();
  bindScheduleShortcuts();
  newAppointment($('#vacc-scheduleDate').value, '', { focus: false });

  async function activate() {
    applyRoleAndBackupGates();
    let storedFocus = false;
    try { storedFocus = sessionStorage.getItem('vaccination.focusMode') === '1'; } catch {}
    setFocusMode(storedFocus, { persist: false });
    if (!pollTimer) pollTimer = window.setInterval(() => { void poll(); }, POLL_MS);
    const token = mountToken;
    try {
      await Promise.all([loadBootstrap(), refreshBackupStatus()]);
    } catch (err) {
      if (token !== mountToken) return;
      setSyncStatus('offline', 'Serveur indisponible');
      setFormError(`Serveur de vaccination indisponible: ${err.message}`);
    }
  }

  function deactivate() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    root.querySelectorAll('dialog[open]').forEach((dialog) => dialog.close());
    $('#vacc-scheduleShortcuts')?.classList.add('hidden');
    document.body.classList.remove('has-schedule-shortcuts', 'vacc-printing-interests', 'vacc-focus-mode');
    focusMode = false;
    syncFocusButtonLabel();
  }

  function reset() {
    try { sessionStorage.removeItem('vaccination.focusMode'); } catch {}
    mountToken += 1;
    deactivate();
    appointments = [];
    interests = [];
    manifestStamp = '';
    pharmacistSettings = { pharmacistName: '', licenseNumber: '' };
    settingsUpdatedAt = '';
    settingsDraftUpdatedAt = '';
    backupStatus = { configured: false, encryptedAtRest: false, legacyImportSupported: false };
    pendingShingrix.clear();
    clearPendingRestore();
    setFormError('');
    setInterestFormError('');
    setScheduleInterestError('');
    setSettingsError('');
    newAppointment(localDate(), '', { focus: false });
    render();
  }

  function openRecord({ id = '', subKind = 'appointment' } = {}) {
    const targetId = String(id || '').trim();
    if (!targetId) return false;
    if (subKind === 'interest') {
      const interest = interests.find((item) => item.id === targetId && !item.deleted);
      if (interest) {
        openInterestDialog(interest);
        return true;
      }
      return false;
    }
    const appointment = appointments.find((item) => item.id === targetId && !item.deleted);
    if (appointment) {
      if (appointment.date && $('#vacc-scheduleDate')) {
        $('#vacc-scheduleDate').value = appointment.date;
        calendarMonth = appointment.date.slice(0, 7);
      }
      render();
      editAppointment(appointment.id);
      $('#vacc-appointmentForm')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      return true;
    }
    const fallbackInterest = interests.find((item) => item.id === targetId && !item.deleted);
    if (fallbackInterest) {
      openInterestDialog(fallbackInterest);
      return true;
    }
    return false;
  }

  return { activate, deactivate, reset, openRecord, refresh: () => loadBootstrap().catch(() => {}) };
}
