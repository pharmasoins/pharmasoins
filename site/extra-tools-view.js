// Dashboard "Autres outils" tab: transfer form, expanded clinical calculators, 35-period
// blister-pack calendar (Dispill), and 2-week team schedule — backed by local pharmacy storage.
// Strictly DOM-safe (pure createElement/textContent, zero third-party requests, zero client cookies).

const KG_PER_LB = 0.45359237;
const CM_PER_IN = 2.54;
const DAYS_FR = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const PEDI_REF_ROWS = [
  ['Acétaminophène', '10–15 mg/kg/dose', 'q4–6h', '1000 mg/dose · 5×/jour · 75 mg/kg/jour · 4 g/jour'],
  ['Ibuprofène', '4–10 mg/kg/dose', 'TID–QID (q6–8h)', '400 mg/dose · 40 mg/kg/jour'],
  ['Benadryl', '1,25 mg/kg/dose', 'q6h', '75 mg/dose · 300 mg/jour'],
  ['Gravol', '1–1,25 mg/kg/dose', 'q6h', '75 mg/dose · 300 mg/jour'],
  ['Dextrométhorphane', '1–2 mg/kg/dose', 'TID–QID (q6h)', '30 mg/dose'],
  ['Azithromycine', '10 mg/kg (J1) · 5 mg/kg (J2–5)', 'DIE', '500 mg J1 · 250 mg J2–5'],
];

function node(tag, className = '', textContent = '') {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent !== undefined && textContent !== null && textContent !== '') {
    el.textContent = String(textContent);
  }
  return el;
}

function labeledInput(id, labelText, opts = {}) {
  const wrap = node('div', `field ${opts.fieldClass || ''}`.trim());
  const label = node('label', '', labelText);
  label.htmlFor = id;
  const tag = opts.tag === 'textarea' ? 'textarea' : opts.tag === 'select' ? 'select' : 'input';
  const input = document.createElement(tag);
  input.id = id;
  if (tag === 'input') {
    input.type = opts.type || 'text';
    if (opts.inputMode) input.inputMode = opts.inputMode;
    if (opts.maxLength) input.maxLength = opts.maxLength;
    if (opts.placeholder) input.placeholder = opts.placeholder;
    if (opts.autocomplete) input.autocomplete = opts.autocomplete;
    if (opts.step) input.step = opts.step;
  } else if (tag === 'textarea') {
    if (opts.rows) input.rows = opts.rows;
    if (opts.maxLength) input.maxLength = opts.maxLength;
    if (opts.placeholder) input.placeholder = opts.placeholder;
  } else if (tag === 'select' && Array.isArray(opts.options)) {
    for (const [val, text] of opts.options) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = text;
      input.append(opt);
    }
  }
  if (opts.value !== undefined) input.value = String(opts.value);
  if (opts.ariaLabel) input.setAttribute('aria-label', opts.ariaLabel);
  wrap.append(label, input);
  return { wrap, input, label };
}

function todayLocalYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatPhoneDash(value) {
  const digits = String(value ?? '').replace(/\D/g, '').slice(0, 10);
  const parts = [];
  if (digits.length >= 3) parts.push(digits.slice(0, 3));
  if (digits.length >= 6) parts.push(digits.slice(3, 6));
  if (digits.length > 6) parts.push(digits.slice(6, 10));
  return parts.join('-') || String(value ?? '').trim();
}

function formatDdnInput(value) {
  const digits = String(value ?? '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

function openPrintHost(kind, contentNodes) {
  const printHost = document.getElementById('tools-print-sheet');
  if (!printHost) {
    globalThis.print?.();
    return;
  }
  const cleanup = () => {
    globalThis.removeEventListener?.('afterprint', cleanup);
    document.body?.classList?.remove('print-tools-sheet');
    if (document.body?.dataset) delete document.body.dataset.toolsPrint;
    printHost.hidden = true;
    printHost.replaceChildren();
  };
  cleanup();
  printHost.dataset.toolsPrint = kind;
  printHost.replaceChildren(...contentNodes);
  printHost.hidden = false;
  if (document.body?.dataset) document.body.dataset.toolsPrint = kind;
  document.body?.classList?.add('print-tools-sheet');
  globalThis.addEventListener?.('afterprint', cleanup);
  globalThis.setTimeout?.(cleanup, 60_000);
  globalThis.print?.();
}

export function mountExtraToolsView(containerArg, optionsArg = {}) {
  let container = containerArg;
  let options = optionsArg;
  if (containerArg && !containerArg.append && typeof containerArg === 'object') {
    options = containerArg;
    container = containerArg.container;
  }
  if (!container) return { activate: () => {}, refresh: () => {}, reset: () => {} };

  const api = options.api;
  const getPharmacy = typeof options.getPharmacy === 'function' ? options.getPharmacy : () => null;
  const openToolbox = typeof options.openToolbox === 'function' ? options.openToolbox : () => {};
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

  let activeSubTab = 'transfer';
  let loadedFromStore = false;
  let storeTools = {
    transferRequester: {
      pharmacyName: '', address: '', phone: '', fax: '', pharmacistName: '', licenseNumber: '',
    },
    timesheet: { pharmacyName: '', employees: [] },
    posterLabel: '',
  };
  let lastSavedRequesterJson = '';
  let lastCalcCopyText = '';

  const root = node('div', 'dashboard-card tools-workspace');
  const headerBar = node('div', 'dashboard-topbar tools-header-bar');
  const headText = node('div');
  const titleEl = node('h2', '', 'Autres outils');
  titleEl.id = 'tools-panel-title';
  const subEl = node('p', 'muted small', 'Formulaire de transfert, calculateurs cliniques, calendrier pilulier et horaire — enregistrés localement dans le dossier de votre pharmacie.');
  headText.append(titleEl, subEl);
  const headActions = node('div', 'tools-header-actions');
  const openToolboxBtn = node('button', 'secondary compact-btn', 'Boîte à outils & références');
  openToolboxBtn.type = 'button';
  openToolboxBtn.id = 'tools-open-toolbox-btn';
  openToolboxBtn.addEventListener('click', () => openToolbox());
  headActions.append(openToolboxBtn);
  headerBar.append(headText, headActions);

  const subTabs = node('div', 'tools-subtabs');
  subTabs.id = 'tools-subtabs';
  subTabs.setAttribute('role', 'tablist');
  subTabs.setAttribute('aria-label', 'Catégories d’autres outils');

  const SUBTAB_DEFS = [
    ['transfer', 'Formulaire de transfert'],
    ['calculator', 'Calculateur clinique'],
    ['dispill', 'Calendrier pilulier (Dispill)'],
    ['timesheet', 'Horaire'],
  ];

  const paneMap = new Map();
  const tabBtnMap = new Map();

  function setSubTab(key, { focus = false } = {}) {
    activeSubTab = paneMap.has(key) ? key : 'transfer';
    for (const [k, btn] of tabBtnMap.entries()) {
      const selected = k === activeSubTab;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
      btn.classList.toggle('is-active', selected);
    }
    for (const [k, pane] of paneMap.entries()) {
      pane.hidden = k !== activeSubTab;
    }
    if (focus) tabBtnMap.get(activeSubTab)?.focus?.();
  }

  for (const [key, label] of SUBTAB_DEFS) {
    const btn = node('button', `tools-subtab-btn${key === activeSubTab ? ' is-active' : ''}`, label);
    btn.type = 'button';
    btn.id = `tools-tab-${key}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(key === activeSubTab));
    btn.setAttribute('aria-controls', `tools-pane-${key}`);
    btn.tabIndex = key === activeSubTab ? 0 : -1;
    btn.dataset.toolsTab = key;
    btn.addEventListener('click', () => setSubTab(key));
    btn.addEventListener('keydown', (event) => {
      const keys = SUBTAB_DEFS.map(([k]) => k);
      const idx = keys.indexOf(key);
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setSubTab(keys[(idx + 1) % keys.length], { focus: true });
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setSubTab(keys[(idx - 1 + keys.length) % keys.length], { focus: true });
      } else if (event.key === 'Home') {
        event.preventDefault();
        setSubTab(keys[0], { focus: true });
      } else if (event.key === 'End') {
        event.preventDefault();
        setSubTab(keys[keys.length - 1], { focus: true });
      }
    });
    tabBtnMap.set(key, btn);
    subTabs.append(btn);
  }

  // ---------------------------------------------------------------------------
  // 1. Formulaire de transfert (requester coords saved in local pharmacy folder)
  // ---------------------------------------------------------------------------
  const transferPane = node('section', 'tools-pane');
  transferPane.id = 'tools-pane-transfer';
  transferPane.setAttribute('role', 'tabpanel');
  transferPane.setAttribute('aria-labelledby', 'tools-tab-transfer');

  const transferCard = node('div', 'tools-card');
  const transferHead = node('div', 'tools-section-head');
  transferHead.append(
    node('h3', '', 'Formulaire de demande de transfert'),
    node('p', 'small muted', 'Les coordonnées de la pharmacie requérante sont conservées dans votre dossier local (elles restent même si l’historique du navigateur est effacé).'),
  );
  const transferStatus = node('p', 'status small', '');
  transferStatus.id = 'tools-transfer-status';
  transferStatus.setAttribute('role', 'status');
  transferStatus.setAttribute('aria-live', 'polite');

  const trPharmName = labeledInput('tools-transfer-pharm-name', 'Pharmacie requérante – Nom', { autocomplete: 'organization', maxLength: 160 });
  const trPharmAddr = labeledInput('tools-transfer-pharm-address', 'Adresse', { autocomplete: 'street-address', maxLength: 300 });
  const trPharmPhone = labeledInput('tools-transfer-pharm-phone', 'Téléphone', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  const trPharmFax = labeledInput('tools-transfer-pharm-fax', 'Télécopieur', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  const trPharmacist = labeledInput('tools-transfer-pharmacist', 'Pharmacien en service', { placeholder: 'Nom du pharmacien', maxLength: 120 });
  const trLicense = labeledInput('tools-transfer-license', '# Licence', { placeholder: '_____', maxLength: 40 });

  const requesterBox = node('div', 'tools-requester-box');
  requesterBox.append(node('h4', '', 'Pharmacie requérante (sauvegarde dossier local)'));
  const reqPhoneRow = node('div', 'tools-transfer-row');
  trPharmPhone.wrap.classList.add('tools-transfer-small');
  trPharmFax.wrap.classList.add('tools-transfer-small');
  reqPhoneRow.append(trPharmPhone.wrap, trPharmFax.wrap);
  const saveReqRow = node('div', 'actions tools-inline-actions');
  const saveReqBtn = node('button', 'secondary compact-btn', 'Enregistrer ces coordonnées locales');
  saveReqBtn.type = 'button';
  saveReqBtn.id = 'tools-transfer-save-requester';
  saveReqRow.append(saveReqBtn, transferStatus);
  requesterBox.append(trPharmName.wrap, trPharmAddr.wrap, reqPhoneRow, saveReqRow);

  function readRequesterFromInputs() {
    return {
      pharmacyName: trPharmName.input.value.trim(),
      address: trPharmAddr.input.value.trim(),
      phone: trPharmPhone.input.value.trim(),
      fax: trPharmFax.input.value.trim(),
      pharmacistName: trPharmacist.input.value.trim(),
      licenseNumber: trLicense.input.value.trim(),
    };
  }

  function applyRequesterToInputs(reqObj) {
    trPharmName.input.value = reqObj.pharmacyName || '';
    trPharmAddr.input.value = reqObj.address || '';
    trPharmPhone.input.value = reqObj.phone || '';
    trPharmFax.input.value = reqObj.fax || '';
    trPharmacist.input.value = reqObj.pharmacistName || '';
    trLicense.input.value = reqObj.licenseNumber || '';
  }

  async function persistRequester({ announce = false } = {}) {
    if (typeof api !== 'function') return;
    trPharmPhone.input.value = formatPhoneDash(trPharmPhone.input.value);
    trPharmFax.input.value = formatPhoneDash(trPharmFax.input.value);
    const next = readRequesterFromInputs();
    const serialized = JSON.stringify(next);
    if (!announce && serialized === lastSavedRequesterJson) return;
    try {
      const reply = await api('pharmacy-tools-save', { transferRequester: next });
      if (reply?.ok) {
        storeTools.transferRequester = { ...next };
        lastSavedRequesterJson = serialized;
        transferStatus.textContent = announce ? 'Coordonnées enregistrées dans le dossier de la pharmacie.' : 'Enregistré dans le dossier local.';
        if (announce) onStatus('Coordonnées de transfert enregistrées.');
      }
    } catch {
      if (announce) transferStatus.textContent = 'Impossible d’enregistrer les coordonnées.';
    }
  }

  for (const field of [trPharmName.input, trPharmAddr.input, trPharmPhone.input, trPharmFax.input, trPharmacist.input, trLicense.input]) {
    field.addEventListener('blur', () => { void persistRequester({ announce: false }); });
  }
  saveReqBtn.addEventListener('click', () => { void persistRequester({ announce: true }); });

  const trDate = labeledInput('tools-transfer-date', 'Date', { type: 'date', value: todayLocalYmd() });
  const trPatient = labeledInput('tools-transfer-patient', 'Patient', { placeholder: 'Nom, prénom', maxLength: 140 });
  const trDdn = labeledInput('tools-transfer-ddn', 'DDN', { inputMode: 'numeric', placeholder: 'AAAAMMJJ', maxLength: 12 });
  trDdn.input.addEventListener('blur', () => { trDdn.input.value = formatDdnInput(trDdn.input.value); });

  const reqPatientGrid = node('div', 'tools-transfer-row3');
  reqPatientGrid.append(trDate.wrap, trPatient.wrap, trDdn.wrap);

  const trContactPhone = labeledInput('tools-transfer-contact-phone', 'Téléphone', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40, fieldClass: 'tools-transfer-small' });
  const trContactFax = labeledInput('tools-transfer-contact-fax', 'Télécopieur', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40, fieldClass: 'tools-transfer-small' });
  trContactPhone.input.addEventListener('blur', () => { trContactPhone.input.value = formatPhoneDash(trContactPhone.input.value); });
  trContactFax.input.addEventListener('blur', () => { trContactFax.input.value = formatPhoneDash(trContactFax.input.value); });

  const contactGrid = node('div', 'tools-transfer-row');
  contactGrid.append(trContactPhone.wrap, trContactFax.wrap);

  const consentRow = node('div', 'tools-consent-row');
  const consentLabel = node('label', 'inline-check');
  const trConsent = document.createElement('input');
  trConsent.type = 'checkbox';
  trConsent.id = 'tools-transfer-consent';
  consentLabel.append(trConsent, node('span', '', 'Consentement au transfert obtenu de la part du patient.'));
  const trAtp = labeledInput('tools-transfer-atp', 'Initiales ATP', { maxLength: 12, fieldClass: 'tools-tiny-field' });
  consentRow.append(consentLabel, trAtp.wrap);

  const urgencyGroup = node('fieldset', 'tools-fieldset');
  urgencyGroup.append(node('legend', '', 'Priorité du transfert'));
  const urgencyWrap = node('div', 'tools-transfer-checks');
  for (const [val, labelText, idSuffix] of [
    ['Urgent', 'Urgent', 'urgent'],
    ['Dans la prochaine heure', 'Dans la prochaine heure', 'hour'],
    ['Non-urgent', 'Non-urgent', 'nonurgent'],
  ]) {
    const lbl = node('label', 'inline-check');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'tools-transfer-urgency';
    radio.value = val;
    radio.id = `tools-transfer-urgency-${idSuffix}`;
    lbl.append(radio, node('span', '', labelText));
    urgencyWrap.append(lbl);
  }
  urgencyGroup.append(urgencyWrap);

  const typeGroup = node('fieldset', 'tools-fieldset');
  typeGroup.append(node('legend', '', 'À transférer'));
  const typeChecks = node('div', 'tools-transfer-checks');
  const trPartielRadio = document.createElement('input');
  trPartielRadio.type = 'radio';
  trPartielRadio.name = 'tools-transfer-type';
  trPartielRadio.value = 'partiel';
  trPartielRadio.id = 'tools-transfer-type-partiel';
  const trPartielDuration = document.createElement('input');
  trPartielDuration.type = 'text';
  trPartielDuration.id = 'tools-transfer-partial-duration';
  trPartielDuration.inputMode = 'numeric';
  trPartielDuration.placeholder = '__';
  trPartielDuration.maxLength = 6;
  trPartielDuration.className = 'tools-duration-input';
  trPartielDuration.setAttribute('aria-label', 'Durée du transfert partiel');
  const trPartielUnit = document.createElement('select');
  trPartielUnit.id = 'tools-transfer-partial-unit';
  trPartielUnit.className = 'tools-duration-unit';
  trPartielUnit.setAttribute('aria-label', 'Unité de durée');
  for (const u of ['jours', 'mois', 'fois']) {
    const opt = document.createElement('option');
    opt.value = u;
    opt.textContent = u;
    trPartielUnit.append(opt);
  }
  const partielLine = node('label', 'inline-check tools-duration-line');
  partielLine.append(trPartielRadio, node('span', '', 'Transfert partiel pour'), trPartielDuration, trPartielUnit);
  const trPartielMeds = labeledInput('tools-transfer-partial-meds', 'Médicaments (partiel)', {
    tag: 'textarea', rows: 2, placeholder: 'Médicaments concernés pour le transfert partiel…', fieldClass: 'tools-transfer-box',
  });

  const trCompletRadio = document.createElement('input');
  trCompletRadio.type = 'radio';
  trCompletRadio.name = 'tools-transfer-type';
  trCompletRadio.value = 'complet';
  trCompletRadio.id = 'tools-transfer-type-complet';
  const completLine = node('label', 'inline-check');
  completLine.append(trCompletRadio, node('span', '', 'Transfert complet pour certains médicaments'));
  const trCompletMeds = labeledInput('tools-transfer-complete-meds', 'Médicaments (complet)', {
    tag: 'textarea', rows: 2, placeholder: 'Médicaments à transférer complètement…', fieldClass: 'tools-transfer-box',
  });

  const trDefinitifRadio = document.createElement('input');
  trDefinitifRadio.type = 'radio';
  trDefinitifRadio.name = 'tools-transfer-type';
  trDefinitifRadio.value = 'definitif';
  trDefinitifRadio.id = 'tools-transfer-type-definitif';
  const definitifLine = node('label', 'inline-check');
  definitifLine.append(trDefinitifRadio, node('span', '', 'Transfert de dossier définitif (complet)'));

  typeChecks.append(partielLine, trPartielMeds.wrap, completLine, trCompletMeds.wrap, definitifLine);
  typeGroup.append(typeChecks);

  const trInsuranceLbl = node('label', 'inline-check');
  const trInsurance = document.createElement('input');
  trInsurance.type = 'checkbox';
  trInsurance.id = 'tools-transfer-insurance';
  trInsuranceLbl.append(trInsurance, node('span', '', 'Information des assurances'));

  const trMasterLbl = node('label', 'inline-check');
  const trMaster = document.createElement('input');
  trMaster.type = 'checkbox';
  trMaster.id = 'tools-transfer-master';
  trMasterLbl.append(trMaster, node('span', '', 'SVP joindre le dossier maître.'));

  const trNotes = labeledInput('tools-transfer-notes', 'Notes importantes', { tag: 'textarea', rows: 2, placeholder: 'Information complémentaire…', fieldClass: 'tools-transfer-box' });
  const trContinuity = labeledInput('tools-transfer-continuity', 'Notes particulières pour la pharmacie requérante', { tag: 'textarea', rows: 2, placeholder: 'Notes particulières utiles pour la pharmacie requérante…', fieldClass: 'tools-transfer-box' });

  const trActions = node('div', 'actions');
  const trResetBtn = node('button', 'secondary', 'Réinitialiser');
  trResetBtn.type = 'button';
  trResetBtn.id = 'tools-transfer-reset';
  const trPrintBtn = node('button', 'primary', 'Imprimer');
  trPrintBtn.type = 'button';
  trPrintBtn.id = 'tools-transfer-print';
  trActions.append(trResetBtn, trPrintBtn);

  trResetBtn.addEventListener('click', () => {
    for (const el of [trDate.input, trPatient.input, trDdn.input, trContactPhone.input, trContactFax.input, trAtp.input, trPartielDuration, trPartielMeds.input, trCompletMeds.input, trNotes.input, trContinuity.input]) {
      el.value = '';
    }
    for (const chk of [trConsent, trInsurance, trMaster, trPartielRadio, trCompletRadio, trDefinitifRadio]) {
      chk.checked = false;
    }
    for (const r of transferPane.querySelectorAll('input[name="tools-transfer-urgency"]')) {
      r.checked = false;
    }
    applyRequesterToInputs(storeTools.transferRequester);
    trDate.input.value = todayLocalYmd();
    transferStatus.textContent = 'Formulaire réinitialisé (coordonnées locales conservées).';
  });

  function printLabeledField(labelText, valueText, { box = false, tall = false, labelClass = '', valueClass = '' } = {}) {
    const wrap = node('div');
    wrap.append(node('div', `tools-print-label ${labelClass}`.trim(), labelText));
    const cls = box
      ? (tall ? 'tools-print-note is-large' : 'tools-print-note')
      : 'tools-print-field';
    wrap.append(node('div', `${cls} ${valueClass}`.trim(), valueText || '\u00A0'));
    return wrap;
  }

  trPrintBtn.addEventListener('click', () => {
    const req = readRequesterFromInputs();
    const pageEl = node('article', 'tools-print-page tools-print-transfer');
    const hdr = node('div', 'tools-print-header');
    hdr.append(node('div', 'tools-print-title', 'Formulaire de demande de transfert'));

    // Block 1: Pharmacie requérante
    const reqBlock = node('div', 'tools-print-block');
    reqBlock.append(
      node('div', 'tools-print-label', 'Pharmacie requérante'),
      node('div', 'tools-print-plain is-strong', req.pharmacyName || '\u00A0'),
      node('div', 'tools-print-plain', req.address || '\u00A0'),
      node('div', 'tools-print-plain tools-print-telfax', [req.phone && `Tél.: ${req.phone}`, req.fax && `Fax: ${req.fax}`].filter(Boolean).join(' | ') || '\u00A0'),
    );

    // Block 2: Date + Patient + DDN
    const ptBlock = node('div', 'tools-print-block');
    ptBlock.append(
      node('div', 'tools-print-label', 'Date'),
      node('div', 'tools-print-field span-4', trDate.input.value.trim() || '\u00A0'),
      node('div', 'tools-print-label tools-print-mt4', 'Patient'),
    );
    const ptGrid = node('div', 'tools-print-grid');
    ptGrid.append(
      node('div', 'tools-print-field span-8', trPatient.input.value.trim() || '\u00A0'),
      node('div', 'tools-print-field span-4', trDdn.input.value.trim() ? `DDN: ${trDdn.input.value.trim()}` : '\u00A0'),
    );
    ptBlock.append(ptGrid);

    // Block 3: Pharmacie à contacter + Consentement + Priorité
    const contactBlock = node('div', 'tools-print-block');
    const contactLine = [
      trContactPhone.input.value.trim() && `Tél.: ${trContactPhone.input.value.trim()}`,
      trContactFax.input.value.trim() && `Fax: ${trContactFax.input.value.trim()}`,
    ].filter(Boolean).join(' | ');
    contactBlock.append(
      node('div', 'tools-print-label', 'Pharmacie à contacter'),
      node('div', 'tools-print-box', contactLine || '\u00A0'),
    );
    const urgChecked = transferPane.querySelector('input[name="tools-transfer-urgency"]:checked');
    const consentText = (trConsent.checked ? 'Oui' : 'Non') + (trAtp.input.value.trim() ? ` | Initiales ATP: ${trAtp.input.value.trim()}` : '');
    const metaCols = node('div', 'tools-print-two-col tools-print-mt4');
    metaCols.append(
      printLabeledField('Consentement obtenu', consentText),
      printLabeledField('Priorité du transfert', urgChecked?.value || ''),
    );
    contactBlock.append(metaCols);

    // Block 4: À transférer + Médicaments / détails
    let trTypeLabel = '';
    let trTypeDetails = '';
    if (trDefinitifRadio.checked) {
      trTypeLabel = 'Transfert de dossier définitif (complet)';
    } else if (trCompletRadio.checked) {
      trTypeLabel = 'Transfert complet pour certains médicaments';
      trTypeDetails = trCompletMeds.input.value.trim();
    } else if (trPartielRadio.checked) {
      trTypeLabel = `Transfert partiel pour ${trPartielDuration.value.trim() || '___'} ${trPartielUnit.value || 'jours'}`;
      trTypeDetails = trPartielMeds.input.value.trim();
    }
    const transferBlock = node('div', 'tools-print-block');
    transferBlock.append(
      node('div', 'tools-print-label', 'À transférer'),
      node('div', 'tools-print-field', trTypeLabel || '\u00A0'),
      node('div', 'tools-print-label tools-print-mt4', 'Médicaments / détails'),
      node('div', 'tools-print-note is-large', trTypeDetails || '\u00A0'),
    );

    // Block 5: Information complémentaire + Notes + Notes particulières
    const extraLine = [
      trInsurance.checked ? 'Assurances: Oui' : 'Assurances: Non',
      trMaster.checked ? 'Joindre dossier maître: Oui' : '',
    ].filter(Boolean).join(' | ');
    const compBlock = node('div', 'tools-print-block');
    compBlock.append(
      node('div', 'tools-print-label', 'Information complémentaire'),
      node('div', 'tools-print-field', extraLine),
      node('div', 'tools-print-label tools-print-mt4', 'Notes'),
      node('div', 'tools-print-note', trNotes.input.value.trim() || '\u00A0'),
      node('div', 'tools-print-label tools-print-mt6', 'Notes particulières pour la pharmacie requérante'),
      node('div', 'tools-print-note', trContinuity.input.value.trim() || '\u00A0'),
    );

    // Block 6: Pharmacien en service + # Licence
    const signCols = node('div', 'tools-print-block tools-print-two-col');
    signCols.append(
      printLabeledField('Pharmacien en service', req.pharmacistName),
      printLabeledField('# Licence', req.licenseNumber ? `Licence : ${req.licenseNumber}` : ''),
    );

    pageEl.append(hdr, reqBlock, ptBlock, contactBlock, transferBlock, compBlock, signCols);
    openPrintHost('transfer', [pageEl]);
  });

  const contactHeading = node('div', 'tools-transfer-section-title', 'Pharmacie à contacter');
  const compHeading = node('div', 'tools-transfer-section-title', 'Information complémentaire');
  const compChecks = node('div', 'tools-transfer-checks');
  compChecks.append(trInsuranceLbl, trNotes.wrap, trMasterLbl);
  const signerRow = node('div', 'tools-transfer-row');
  trLicense.wrap.classList.add('tools-transfer-small');
  signerRow.append(trPharmacist.wrap, trLicense.wrap);
  transferCard.append(
    transferHead,
    requesterBox,
    reqPatientGrid,
    contactHeading,
    contactGrid,
    consentRow,
    urgencyGroup,
    typeGroup,
    compHeading,
    compChecks,
    trContinuity.wrap,
    signerRow,
    trActions,
  );
  transferPane.append(transferCard);

  // ---------------------------------------------------------------------------
  // 2. Calculateur clinique adaptatif
  // ---------------------------------------------------------------------------
  const calcPane = node('section', 'tools-pane');
  calcPane.id = 'tools-pane-calculator';
  calcPane.setAttribute('role', 'tabpanel');
  calcPane.setAttribute('aria-labelledby', 'tools-tab-calculator');
  calcPane.hidden = true;

  const round1 = (n) => Math.round(n * 10) / 10;
  const round2 = (n) => Math.round(n * 100) / 100;
  const num1 = (n) => Number(n).toFixed(1).replace('.', ',');
  const fmtSmart = (n, dec = 2) => {
    const x = Number(n);
    if (!Number.isFinite(x)) return '';
    if (Math.abs(x - Math.round(x)) < 1e-9) return String(Math.round(x));
    return x.toFixed(dec).replace(/0+$/, '').replace(/\.$/, '');
  };
  const todayIso = () => new Date().toISOString().slice(0, 10);
  const addDaysIso = (n, unit) => {
    const d = new Date();
    d.setDate(d.getDate() + (unit === 'weeks' ? n * 7 : n));
    return d.toISOString().slice(0, 10);
  };
  const getWeightKg = (v) => (v.poidsKg ? v.poidsKg : v.poidsLb ? v.poidsLb * KG_PER_LB : 0);
  const getHeightCm = (v) => (v.heightCm ? v.heightCm : v.heightIn ? v.heightIn * CM_PER_IN : 0);
  const classifyWarfarin = (inr, t23) => {
    if (t23) return inr < 2 ? 'sous-thérapeutique' : inr <= 3 ? 'thérapeutique' : 'suprathérapeutique';
    return inr < 2.5 ? 'sous-thérapeutique' : inr <= 3.5 ? 'thérapeutique' : 'suprathérapeutique';
  };
  const applyPctRange = (wk, pctStr) => {
    const m = pctStr.match(/-?\d+[.,]?\d*/g);
    if (!m || !m.length) return 'continuer idem';
    const nums = m.map((x) => parseFloat(x.replace(',', '.')) / 100);
    if (nums.length === 1) return `${(wk * (1 + nums[0])).toFixed(1)} mg/sem`;
    const a = wk * (1 + nums[0]);
    const b = wk * (1 + nums[1]);
    return `${Math.min(a, b).toFixed(1)} – ${Math.max(a, b).toFixed(1)} mg/sem`;
  };
  const extractFollowup = (s) => {
    const t = s.toLowerCase();
    const m = t.match(/(\d+)\s*(?:–|-)?\s*(\d+)?\s*(semaine|semaines|jour|jours)/);
    if (!m) return { n: 4, unit: 'weeks', label: '4 semaines' };
    const n2 = m[2] ? Number(m[2]) : Number(m[1]);
    const u = m[3].startsWith('jour') ? 'days' : 'weeks';
    const base = u === 'weeks' ? (n2 > 1 ? 'semaines' : 'semaine') : (n2 > 1 ? 'jours' : 'jour');
    return { n: n2, unit: u, label: `${m[1]}${m[2] ? `–${m[2]}` : ''} ${base}` };
  };

  const CORTICOIDS = {
    prednisone: { label: 'Prednisone (PO)', eqMg: 5, halfLife: '12–36 h (intermédiaire)', mineralo: '1 (réf.)' },
    prednisolone: { label: 'Prednisolone (PO)', eqMg: 5, halfLife: '12–36 h (intermédiaire)', mineralo: '1' },
    methylprednisolone: { label: 'Méthylprednisolone (PO)', eqMg: 4, halfLife: '12–36 h (intermédiaire)', mineralo: '0,5' },
    hydrocortisone: { label: 'Hydrocortisone (PO/IV)', eqMg: 20, halfLife: '8–12 h (courte)', mineralo: '2' },
    dexamethasone: { label: 'Dexaméthasone (PO/IV)', eqMg: 0.75, halfLife: '36–72 h (longue)', mineralo: '0 (minimal)' },
    betamethasone: { label: 'Bétaméthasone (PO/IV)', eqMg: 0.75, halfLife: '36–72 h (longue)', mineralo: '0 (minimal)' },
  };

  const OPIOID_SOURCES = {
    morphine_po: { label: 'Morphine PO (facteur ×1)', unit: 'mg/jr', minF: 1, maxF: 1 },
    hydromorphone_po: { label: 'Hydromorphone PO (facteur ×5)', unit: 'mg/jr', minF: 5, maxF: 5 },
    oxycodone_po: { label: 'Oxycodone PO (facteur ×1,5)', unit: 'mg/jr', minF: 1.5, maxF: 1.5 },
    codeine_po: { label: 'Codéine PO (facteur ×0,15)', unit: 'mg/jr', minF: 0.15, maxF: 0.15 },
    tramadol_po: { label: 'Tramadol PO (facteur ×0,1 à 0,2)', unit: 'mg/jr', minF: 0.1, maxF: 0.2 },
    tapentadol_po: { label: 'Tapentadol PO (facteur ×0,4)', unit: 'mg/jr', minF: 0.4, maxF: 0.4 },
    fentanyl_td: { label: 'Fentanyl transdermique (µg/h · timbre 72 h)', unit: 'µg/h', minF: 2.4, maxF: 4.0 },
  };
  const OPIOID_TARGETS = {
    none: { label: 'Aucune (ÉMO seulement)', factor: 1 },
    morphine_po: { label: 'Morphine PO', factor: 1 },
    hydromorphone_po: { label: 'Hydromorphone PO', factor: 5 },
    oxycodone_po: { label: 'Oxycodone PO', factor: 1.5 },
  };

  const calcResultBox = node('div', 'tools-calc-result');
  calcResultBox.id = 'tools-calc-result';
  calcResultBox.setAttribute('role', 'status');
  calcResultBox.setAttribute('aria-live', 'polite');

  const calcCopyPreview = node('pre', 'tools-copy-preview');
  calcCopyPreview.id = 'tools-calc-copy-preview';
  calcCopyPreview.hidden = true;

  function renderCalcResult(rows = [], notes = [], level = 'ok') {
    calcResultBox.replaceChildren();
    for (const [k, val] of rows) {
      const row = node('div', 'tools-calc-row');
      row.append(node('strong', '', `${k} : `), document.createTextNode(String(val)));
      calcResultBox.append(row);
    }
    for (const n of notes) {
      calcResultBox.append(node('div', `tools-calc-note is-${level}`, n));
    }
  }

  let calcCopyBtn;
  let calcTypeField;

  function updateCopyPreview(text) {
    lastCalcCopyText = text || '';
    calcCopyPreview.textContent = lastCalcCopyText;
    calcCopyPreview.hidden = !lastCalcCopyText;
    if (calcCopyBtn && calcTypeField) {
      calcCopyBtn.hidden = !lastCalcCopyText && calcTypeField.input.value !== 'warfarin';
    }
  }

  const CALC_DEFS = {
    pedi: {
      label: 'Pédiatrique',
      presets: [
        { label: 'Acétaminophène 15 mg/kg (160/5mL)', set: { dose: '15', conc: '160', concMode: 'mg5ml' } },
        { label: 'Acétaminophène gouttes (80 mg/mL)', set: { dose: '15', conc: '80', concMode: 'mgml' } },
        { label: 'Ibuprofène 10 mg/kg (100/5mL)', set: { dose: '10', conc: '100', concMode: 'mg5ml' } },
        { label: 'Diphenhydramine 1,25 mg/kg (12,5/5mL)', set: { dose: '1.25', conc: '12.5', concMode: 'mg5ml' } },
      ],
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'dose', label: 'Dose (mg/kg/dose)', type: 'number', value: '' },
        { id: 'concPair', label: 'Concentration', type: 'concPair', value: '', mode: 'mg5ml', options: [['mgml', 'mg/mL'], ['mg5ml', 'mg/5mL']] },
      ],
      run: (v) => {
        const kg = getWeightKg(v);
        const doseMg = kg * v.dose;
        const doseDay = doseMg * 4;
        const mgPerMl = v.concMode === 'mg5ml' ? v.conc / 5 : v.conc;
        const mlDose = doseMg / Math.max(0.0001, mgPerMl);
        updateCopyPreview('');
        return renderCalcResult([
          ['Dose quotidienne', `${Math.round(doseDay)} mg`],
          ['Dose par prise', `${round1(mlDose).toFixed(1)} mL (${Math.round(doseMg)} mg)`],
        ]);
      },
    },
    pyrantel: {
      label: 'Pyrantel',
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'mgBaseKg', label: 'Dose mg base/kg', type: 'number', value: '11' },
      ],
      run: (v) => {
        const kg = getWeightKg(v);
        const rawDose = kg * v.mgBaseKg;
        const maxDoseMg = 8 * 125;
        const dose = Math.min(rawDose, maxDoseMg);
        const capped = rawDose > maxDoseMg;
        const compDose = Math.round((dose / 125) * 4) / 4;
        const compTotal = Math.round(((dose * 2) / 125) * 4) / 4;
        const mlDose = dose / 50;
        const mlTotal = mlDose * 2;
        const notes = capped ? ['Dose plafonnée : maximum 8 comprimés (1000 mg) par dose.'] : [];
        updateCopyPreview('');
        return renderCalcResult([
          ['Posologie comprimé', `${fmtSmart(compDose, 2)} comprimé(s) de 125 mg`],
          ['Posologie liquide', `${fmtSmart(round1(mlDose), 1)} mL (250 mg/5mL)`],
          ['Total traitement (J0 + J14) comprimés', `${fmtSmart(compTotal, 2)} comprimé(s)`],
          ['Total traitement (J0 + J14) liquide', `${fmtSmart(round1(mlTotal), 1)} mL`],
        ], notes, capped ? 'warn' : 'ok');
      },
    },
    abx_ped: {
      label: 'Antibiotique pédiatrique',
      presets: [
        { label: 'Amoxicilline 50 mg/kg/jr BID (250/5mL)', set: { dose: '50', doseMode: 'day', prises: '2', concMg5: '250', duree: '7' } },
        { label: 'Amoxicilline OMA 90 mg/kg/jr BID (250/5mL)', set: { dose: '90', doseMode: 'day', prises: '2', concMg5: '250', duree: '10' } },
        { label: 'Céfadroxil 30 mg/kg/jr BID (250/5mL)', set: { dose: '30', doseMode: 'day', prises: '2', concMg5: '250', duree: '10' } },
        { label: 'Clarithromycine 15 mg/kg/jr BID (250/5mL)', set: { dose: '15', doseMode: 'day', prises: '2', concMg5: '250', duree: '7' } },
        { label: 'Azithromycine 10 mg/kg DIE (200/5mL)', set: { dose: '10', doseMode: 'day', prises: '1', concMg5: '200', duree: '1' } },
      ],
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'dose', label: 'Dose', type: 'number', value: '50' },
        { id: 'doseMode', label: 'Type de dose', type: 'select', value: 'day', options: [['day', 'mg/kg/jr'], ['dose', 'mg/kg/dose']] },
        { id: 'prises', label: 'Prises / jour', type: 'number', value: '2' },
        { id: 'concMg5', label: 'Suspension (mg/5mL)', type: 'number', value: '250' },
        { id: 'duree', label: 'Durée traitement (jours)', type: 'number', value: '7' },
      ],
      run: (v) => {
        const kg = getWeightKg(v);
        const prises = Math.max(1, v.prises || 1);
        const dosePer = v.doseMode === 'day' ? (kg * v.dose) / prises : kg * v.dose;
        const doseDay = dosePer * prises;
        const mlPer = (dosePer * 5) / Math.max(0.0001, v.concMg5);
        const totalMl = mlPer * prises * Math.max(1, v.duree || 1);
        updateCopyPreview('');
        return renderCalcResult([
          ['Dose quotidienne', `${Math.round(doseDay)} mg`],
          ['Dose par prise', `${round1(mlPer).toFixed(1)} mL (${Math.round(dosePer)} mg)`],
          ['Total mL traitement', `${round1(totalMl).toFixed(1)} mL`],
        ]);
      },
    },
    warfarin: {
      label: 'Warfarine (ajustement)',
      fields: [
        { id: 'target', label: 'Cible INR', type: 'select', value: '23', options: [['23', '2.0–3.0'], ['2535', '2.5–3.5']] },
        { id: 'inr', label: 'INR actuel', type: 'number', value: '' },
        { id: 'weekly', label: 'Dose hebdo actuelle (mg)', type: 'number', value: '' },
        { id: 'variation', label: 'Facteur de variation identifié ?', type: 'select', value: 'non', options: [['oui', 'Oui'], ['non', 'Non']] },
      ],
      run: (v) => {
        const i = v.inr;
        const t23 = v.target === '23';
        const varId = v.variation === 'oui';
        const wk = v.weekly;
        let suggestion = '';
        let pct = '';
        let doseTxt = 'continuer idem';
        if (varId) {
          if (t23) {
            if (i <= 1.5) suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
            else if (i <= 1.79) suggestion = 'Dose de charge × 2 jours puis INR dans 1–2 semaines; Aviser MD; Considérer HFPM — INR dans 3 jours';
            else if (i <= 1.99) suggestion = 'Dose de charge × 1 jour puis INR dans 4 semaines';
            else if (i <= 3.09) suggestion = 'INR thérapeutique — continuer même dose · INR dans 4 semaines';
            else if (i <= 3.39) suggestion = 'INR suprathérapeutique — continuer même dose · INR dans 2–4 semaines';
            else if (i <= 3.79) suggestion = 'Omettre une dose ou continuer à monitorer · INR dans 1–2 semaines';
            else if (i <= 4.59) suggestion = 'Omettre une dose · INR dans 1 semaine';
            else suggestion = 'Omettre 2 doses · INR dans 1 semaine';
          } else {
            if (i <= 1.5) suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
            else if (i <= 1.99) suggestion = 'Dose de charge × 2 jours puis INR dans 1 semaine; Aviser MD; Considérer HFPM — INR dans 3 jours';
            else if (i <= 2.29) suggestion = 'Dose de charge × 1 jour · INR dans 1–2 semaines';
            else if (i <= 2.49) suggestion = 'Dose de charge × 1 jour · INR dans 2–4 semaines';
            else if (i <= 3.59) suggestion = 'INR thérapeutique — continuer même dose · INR dans 4 semaines';
            else if (i <= 3.99) suggestion = 'INR suprathérapeutique — continuer même dose · INR dans 2–4 semaines';
            else if (i <= 4.49) suggestion = 'Omettre une dose ou continuer à monitorer · INR dans 1 semaine';
            else if (i <= 5.39) suggestion = 'Omettre une dose · INR dans 1 semaine · Aviser MD';
            else suggestion = 'Omettre 2 doses · Diriger vers MD — INR dans 2 jours';
          }
        } else if (t23) {
          if (i <= 1.5) { suggestion = 'Dose de charge × 2–3 jours puis INR dans 1 semaine · Aviser MD — Considérer HFPM (INR dans 3–4 jours) · Augmenter dose de 15–20%'; pct = '15–20%'; }
          else if (i <= 1.79) { suggestion = 'Dose de charge × 2 jours puis INR dans 1–2 semaines · Aviser MD — Considérer HFPM · Augmenter dose de 10–12,5%'; pct = '10–12,5%'; }
          else if (i <= 1.99) { suggestion = 'Dose de charge × 1 jour puis INR dans 2–4 semaines · Augmenter dose de 5–7,5%'; pct = '5–7,5%'; }
          else if (i <= 3.09) suggestion = 'INR thérapeutique — continuer même dose · INR dans 4 semaines';
          else if (i <= 3.39) suggestion = 'INR suprathérapeutique — continuer même dose · INR dans 2–4 semaines';
          else if (i <= 3.79) { suggestion = 'INR suprathérapeutique · Diminuer dose de 5%'; pct = '-5%'; }
          else if (i <= 4.59) { suggestion = 'Omettre 1 dose et INR dans 1 semaine · Diminuer dose de 5–7,5%'; pct = '-5 à -7,5%'; }
          else { suggestion = 'Omettre 2 doses et INR dans 2 jours · Diminuer dose de 10–15%'; pct = '-10 à -15%'; }
        } else {
          if (i <= 1.5) { suggestion = 'Dose de charge × 3 jours puis INR dans 1 semaine · Aviser MD — HFPM (INR dans 3–4 jours) · Augmenter dose de 15–20%'; pct = '15–20%'; }
          else if (i <= 1.89) { suggestion = 'Dose de charge × 2 jours puis INR dans 1 semaine · Aviser MD — HFPM · Augmenter dose de 10–12,5%'; pct = '10–12,5%'; }
          else if (i <= 2.29) { suggestion = 'Dose de charge × 1 jour puis INR dans 2 semaines · Augmenter dose de 7,5–10%'; pct = '7,5–10%'; }
          else if (i <= 2.49) { suggestion = 'INR sub-thérapeutique · INR dans 2–4 semaines · Augmenter dose de 3–5%'; pct = '3–5%'; }
          else if (i <= 3.59) suggestion = 'INR thérapeutique — continuer même dose · INR dans 4 semaines';
          else if (i <= 3.99) suggestion = 'INR suprathérapeutique — continuer même dose · INR dans 2–4 semaines';
          else if (i <= 4.49) { suggestion = 'Omettre 1 dose et INR dans 1 semaine · Diminuer dose de 2,5–5%'; pct = '-2,5 à -5%'; }
          else if (i <= 5.39) { suggestion = 'Omettre 1 dose et INR dans 1 semaine · Aviser MD · Diminuer dose de 5–7,5%'; pct = '-5 à -7,5%'; }
          else { suggestion = 'Omettre 2 doses et INR dans 2 jours · Diriger vers MD · Diminuer dose de 10–15%'; pct = '-10 à -15%'; }
        }
        const rows = [];
        if (pct) {
          rows.push(['Ajustement dose', pct]);
          doseTxt = wk ? applyPctRange(wk, pct) : `ajuster ${pct}`;
        }
        if (wk && pct) rows.push(['Dose hebdo cible (approx.)', doseTxt]);
        const cls = classifyWarfarin(i, t23);
        const cibleTxt = t23 ? '2-3' : '2,5-3,5';
        const freq = extractFollowup(suggestion);
        const nextDate = addDaysIso(freq.n, freq.unit);
        const copyTxt = `${todayIso()}: INR = ${num1(i)} (${cls}). Cible: ${cibleTxt}. Dose: ${doseTxt || 'continuer idem'}. Facteur de variation: ${v.variation}. Prochain INR dans ${freq.label} le ${nextDate}.`;
        updateCopyPreview(copyTxt);
        return renderCalcResult(rows, [suggestion], 'warn');
      },
    },
    renal: {
      label: 'Fonction rénale (ClCr & DFGe)',
      fields: [
        { id: 'age', label: 'Âge (ans)', type: 'number', value: '' },
        { id: 'sex', label: 'Sexe biologique', type: 'select', value: 'female', options: [['female', 'Féminin'], ['male', 'Masculin']] },
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'tailleCm', label: 'Taille (cm, facultatif pour IBW / AdjBW)', type: 'number', value: '' },
        { id: 'creatPair', label: 'Créatinine sérique', type: 'unitPair', inputId: 'creat', unitId: 'creatUnit', value: '', unit: 'umol', options: [['umol', 'µmol/L'], ['mgdl', 'mg/dL']] },
      ],
      run: (v) => {
        const age = Number(v.age);
        if (!Number.isInteger(age) || age < 18 || age > 120) {
          updateCopyPreview('');
          return renderCalcResult([], ['Âge adulte entier requis (18 à 120 ans) pour CKD-EPI 2021 et Cockcroft-Gault.'], 'warn');
        }
        const creatUmol = v.creatUnit === 'mgdl' ? v.creat * 88.4 : v.creat;
        if (!Number.isFinite(creatUmol) || creatUmol < 10 || creatUmol > 3000) {
          updateCopyPreview('');
          return renderCalcResult([], ['Créatinine sérique requise (10 à 3000 µmol/L).'], 'warn');
        }
        const female = v.sex === 'female';
        const scr = creatUmol / 88.4;
        const kappa = female ? 0.7 : 0.9;
        const alpha = female ? -0.241 : -0.302;
        const sexFactor = female ? 1.012 : 1.0;
        const egfr = Math.round(142 * (Math.min(scr / kappa, 1) ** alpha) * (Math.max(scr / kappa, 1) ** -1.2) * (0.9938 ** age) * sexFactor);
        const stage = egfr >= 90 ? 'G1' : egfr >= 60 ? 'G2' : egfr >= 45 ? 'G3a' : egfr >= 30 ? 'G3b' : egfr >= 15 ? 'G4' : 'G5';

        const rows = [
          ['Créatinine sérique', `${fmtSmart(creatUmol, 1)} µmol/L (${fmtSmart(scr, 2)} mg/dL)`],
          ['DFGe (CKD-EPI 2021)', `${egfr} mL/min/1,73 m² (stade KDIGO ${stage})`],
        ];
        const notes = [];
        let clcrActual = null;
        let clcrAdj = null;
        let ibwKg = null;
        let adjBwKg = null;

        const kg = getWeightKg(v);
        if (kg >= 20 && kg <= 350) {
          clcrActual = Math.round(((140 - age) * kg * (female ? 0.85 : 1)) / (0.814 * creatUmol));
          rows.push(['ClCr Cockcroft-Gault (poids réel)', `${clcrActual} mL/min (${fmtSmart(kg, 1)} kg)`]);
          if (v.tailleCm >= 152 && v.tailleCm <= 260) {
            ibwKg = round1((female ? 45.5 : 50) + 2.3 * (v.tailleCm / CM_PER_IN - 60));
            const bmi = round1(kg / ((v.tailleCm / 100) ** 2));
            rows.push(['Poids idéal Devine (IBW) · IMC', `${num1(ibwKg)} kg · ${num1(bmi)} kg/m²`]);
            if (kg > 1.2 * ibwKg) {
              adjBwKg = round1(ibwKg + 0.4 * (kg - ibwKg));
              clcrAdj = Math.round(((140 - age) * adjBwKg * (female ? 0.85 : 1)) / (0.814 * creatUmol));
              const clcrIbw = Math.round(((140 - age) * ibwKg * (female ? 0.85 : 1)) / (0.814 * creatUmol));
              rows.push(['Poids ajusté (+40 %)', `${num1(adjBwKg)} kg`]);
              rows.push(['ClCr (poids ajusté)', `${clcrAdj} mL/min`]);
              rows.push(['ClCr (poids idéal)', `${clcrIbw} mL/min`]);
              notes.push('Poids réel > 120 % du poids idéal : comparer la ClCr selon poids ajusté ou idéal selon la monographie du médicament.');
            }
          }
        } else {
          notes.push('Entrez un poids valide (20–350 kg) pour calculer la ClCr (Cockcroft-Gault).');
        }

        const minRenal = Math.min(egfr, clcrActual ?? egfr, clcrAdj ?? egfr);
        const level = minRenal < 60 ? 'warn' : 'ok';
        if (minRenal < 30) {
          notes.push('Clairance < 30 mL/min : vérification critique des ajustements et contre-indications rénales (AOD, metformine, nitrofurantoïne, gabapentinoïdes, etc.).');
        } else if (minRenal < 60) {
          notes.push('Clairance < 60 mL/min : vérifier les ajustements posologiques rénaux requis selon la monographie et le contexte clinique.');
        }

        const copyParts = [
          `${todayIso()}: Créat ${fmtSmart(creatUmol, 1)} µmol/L`,
          `DFGe (CKD-EPI 2021) = ${egfr} mL/min/1,73 m² (${stage})`,
        ];
        if (clcrActual !== null) copyParts.push(`ClCr (poids réel ${fmtSmart(kg, 1)} kg) = ${clcrActual} mL/min`);
        if (clcrAdj !== null) copyParts.push(`ClCr (poids ajusté ${num1(adjBwKg)} kg) = ${clcrAdj} mL/min`);
        updateCopyPreview(`${copyParts.join(' · ')}. Validation clinique requise.`);
        return renderCalcResult(rows, notes, level);
      },
    },
    corticoid: {
      label: 'Corticostéroïdes (équivalence)',
      fields: [
        { id: 'source', label: 'Corticostéroïde de départ', type: 'select', value: 'prednisone', options: Object.entries(CORTICOIDS).map(([k, info]) => [k, info.label]) },
        { id: 'doseMg', label: 'Dose de départ (mg)', type: 'number', value: '' },
        { id: 'target', label: 'Corticostéroïde cible', type: 'select', value: 'dexamethasone', options: Object.entries(CORTICOIDS).map(([k, info]) => [k, info.label]) },
      ],
      run: (v) => {
        const src = CORTICOIDS[v.source] || CORTICOIDS.prednisone;
        const tgt = CORTICOIDS[v.target] || CORTICOIDS.dexamethasone;
        if (!Number.isFinite(v.doseMg) || v.doseMg <= 0) {
          updateCopyPreview('');
          return renderCalcResult([], ['Entrez une dose positive (mg) pour calculer l’équivalence anti-inflammatoire.'], 'warn');
        }
        const eqUnits = v.doseMg / src.eqMg;
        const predEq = eqUnits * CORTICOIDS.prednisone.eqMg;
        const tgtMg = eqUnits * tgt.eqMg;
        const rows = [
          ['Dose équivalente cible', `${fmtSmart(round2(tgtMg), 2)} mg (${tgt.label})`],
          ['Équivalent prednisone', `${fmtSmart(round1(predEq), 1)} mg`],
          ['Demi-vie biologique · Minéralocorticoïde (cible)', `${tgt.halfLife} · ${tgt.mineralo}`],
        ];
        const notes = ['Équivalence basée sur l’activité anti-inflammatoire orale; prévoir un sevrage graduel si traitement prolongé (≥ 2–3 semaines) et vérifier le contexte clinique.'];
        updateCopyPreview(`${todayIso()}: Équivalence corticoïde — ${fmtSmart(v.doseMg, 2)} mg ${src.label} ≈ ${fmtSmart(round2(tgtMg), 2)} mg ${tgt.label} (éq. prednisone ${fmtSmart(round1(predEq), 1)} mg).`);
        return renderCalcResult(rows, notes, 'ok');
      },
    },
    opioid: {
      label: 'Opioïdes (ÉMO / MME & rotation)',
      fields: [
        { id: 'source', label: 'Opioïde actuel', type: 'select', value: 'hydromorphone_po', options: Object.entries(OPIOID_SOURCES).map(([k, o]) => [k, o.label]) },
        { id: 'dailyDose', label: 'Dose quotidienne totale (mg/jr ou µg/h)', type: 'number', value: '' },
        { id: 'target', label: 'Rotation vers', type: 'select', value: 'none', options: Object.entries(OPIOID_TARGETS).map(([k, o]) => [k, o.label]) },
        { id: 'reductionPct', label: 'Réduction tolérance croisée', type: 'select', value: '30', options: [['30', '30 % (recommandé)'], ['25', '25 %'], ['50', '50 % (prudence / âgé)']] },
      ],
      run: (v) => {
        const src = OPIOID_SOURCES[v.source] || OPIOID_SOURCES.morphine_po;
        if (!Number.isFinite(v.dailyDose) || v.dailyDose <= 0) {
          updateCopyPreview('');
          return renderCalcResult([], [`Entrez une dose quotidienne positive (${src.unit}).`], 'warn');
        }
        const emoMin = round1(v.dailyDose * src.minF);
        const emoMax = round1(v.dailyDose * src.maxF);
        const isRange = Math.abs(emoMin - emoMax) > 0.05;
        const emoLabel = isRange ? `${fmtSmart(emoMin, 1)} à ${fmtSmart(emoMax, 1)} mg ÉMO/jr` : `${fmtSmart(emoMin, 1)} mg ÉMO/jr`;
        const rows = [['Équivalent morphine orale (ÉMO)', emoLabel]];

        const tgt = OPIOID_TARGETS[v.target] || OPIOID_TARGETS.none;
        const redPct = Number(v.reductionPct || 30);
        if (v.target !== 'none' && tgt.factor > 0) {
          const rawMin = round1(emoMin / tgt.factor);
          const rawMax = round1(emoMax / tgt.factor);
          const mult = 1 - redPct / 100;
          const adjMin = round1(rawMin * mult);
          const adjMax = round1(rawMax * mult);
          const rawStr = isRange ? `${fmtSmart(rawMin, 1)}–${fmtSmart(rawMax, 1)} mg/jr` : `${fmtSmart(rawMin, 1)} mg/jr`;
          const adjStr = isRange ? `${fmtSmart(adjMin, 1)}–${fmtSmart(adjMax, 1)} mg/jr` : `${fmtSmart(adjMin, 1)} mg/jr`;
          rows.push([`Équivalent brut (${tgt.label})`, rawStr]);
          rows.push([`Dose cible suggérée (−${redPct} % tolérance croisée)`, adjStr]);
        }

        const notes = [];
        let level = 'ok';
        if (emoMax >= 90) {
          level = 'warn';
          notes.push('Dose ≥ 90 mg ÉMO/jr : seuil élevé — évaluer la pertinence clinique, les interactions sédatives et la remise de naloxone à emporter.');
        } else if (emoMax >= 50) {
          level = 'warn';
          notes.push('Dose ≥ 50 mg ÉMO/jr : vigilance accrue (effets indésirables, interactions SNC, offre de naloxone recommandée).');
        }
        notes.push('Tolérance croisée incomplète : valider chaque rotation selon les guides québécois (INESSS/RxVigilance); ne jamais initier le fentanyl transdermique chez un patient naïf aux opioïdes.');
        updateCopyPreview(`${todayIso()}: Calcul ÉMO — ${fmtSmart(v.dailyDose, 2)} ${src.unit} (${src.label}) ≈ ${emoLabel}.`);
        return renderCalcResult(rows, notes, level);
      },
    },
    anthro: {
      label: 'IMC, BSA & Poids idéal / ajusté',
      fields: [
        { id: 'sex', label: 'Sexe biologique (Devine IBW)', type: 'select', value: 'female', options: [['female', 'Féminin'], ['male', 'Masculin']] },
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'heightPair', label: 'Taille', type: 'heightPair' },
      ],
      run: (v) => {
        const kg = getWeightKg(v);
        const cm = getHeightCm(v);
        if (kg < 1 || kg > 400 || cm < 30 || cm > 260) {
          updateCopyPreview('');
          return renderCalcResult([], ['Poids (1–400 kg) et taille (30–260 cm) valides requis.'], 'warn');
        }
        const bmi = round1(kg / ((cm / 100) ** 2));
        const bsa = round2(Math.sqrt((cm * kg) / 3600));
        const cat = bmi < 18.5 ? 'Insuffisance pondérale (< 18,5)' : bmi < 25 ? 'Poids normal (18,5–24,9)' : bmi < 30 ? 'Embonpoint (25,0–29,9)' : 'Obésité (≥ 30,0)';
        const rows = [
          ['IMC', `${num1(bmi)} kg/m² (${cat})`],
          ['Surface corporelle (Mosteller BSA)', `${bsa.toFixed(2).replace('.', ',')} m²`],
        ];
        const notes = [];
        if (cm >= 152) {
          const female = v.sex === 'female';
          const ibw = round1((female ? 45.5 : 50) + 2.3 * (cm / CM_PER_IN - 60));
          rows.push(['Poids idéal (Devine IBW)', `${num1(ibw)} kg`]);
          if (kg > 1.2 * ibw) {
            const adj = round1(ibw + 0.4 * (kg - ibw));
            rows.push(['Poids ajusté (+40 %)', `${num1(adj)} kg (poids réel > 120 % IBW)`]);
          }
        }
        if (kg >= 75 || bmi >= 25) {
          notes.push('Contraception orale d’urgence : poids ≥ 75 kg ou IMC ≥ 25 — efficacité réduite du lévonorgestrel; considérer ulipristal (≤ 120 h) ou stérilet au cuivre.');
        }
        updateCopyPreview(`${todayIso()}: Poids ${fmtSmart(kg, 1)} kg · Taille ${fmtSmart(cm, 1)} cm — IMC = ${num1(bmi)} kg/m² · BSA Mosteller = ${bsa.toFixed(2).replace('.', ',')} m².`);
        return renderCalcResult(rows, notes, notes.length ? 'warn' : 'ok');
      },
    },
    labs: {
      label: 'Corrections labo SI (Ca, Na, HbA1c)',
      fields: [
        { id: 'caMmol', label: 'Calcium total (mmol/L)', type: 'number', value: '' },
        { id: 'albGL', label: 'Albumine (g/L)', type: 'number', value: '' },
        { id: 'naMmol', label: 'Sodium mesuré (mmol/L)', type: 'number', value: '' },
        { id: 'gluMmol', label: 'Glycémie concomitante (mmol/L)', type: 'number', value: '' },
        { id: 'hba1cPct', label: 'HbA1c (%)', type: 'number', value: '' },
      ],
      run: (v) => {
        const rows = [];
        const notes = [];
        let level = 'ok';
        const copyParts = [];

        if (v.caMmol > 0 && v.albGL > 0) {
          const caCorr = round2(v.caMmol + 0.02 * (40 - v.albGL));
          rows.push(['Calcium corrigé (albumine)', `${caCorr.toFixed(2).replace('.', ',')} mmol/L (réf. 2,15–2,55)`]);
          copyParts.push(`Ca corrigé = ${caCorr.toFixed(2).replace('.', ',')} mmol/L (Ca ${fmtSmart(v.caMmol, 2)}, Alb ${fmtSmart(v.albGL, 1)} g/L)`);
        }
        if (v.naMmol > 0 && v.gluMmol > 0) {
          if (v.gluMmol <= 10) {
            level = 'warn';
            notes.push('Correction du sodium (Katz) appliquée habituellement en hyperglycémie (> 10 mmol/L).');
          } else {
            const naCorr = round1(v.naMmol + 0.3 * (v.gluMmol - 5.5));
            rows.push(['Sodium corrigé (Katz SI)', `${num1(naCorr)} mmol/L (réf. 135–145)`]);
            copyParts.push(`Na corrigé = ${num1(naCorr)} mmol/L (Na ${fmtSmart(v.naMmol, 1)}, Glu ${fmtSmart(v.gluMmol, 1)} mmol/L)`);
          }
        }
        if (v.hba1cPct > 0) {
          const eag = round1(1.59 * v.hba1cPct - 2.59);
          rows.push(['Glycémie moyenne estimée (ADAG)', `${num1(eag)} mmol/L (pour HbA1c ${fmtSmart(v.hba1cPct, 1)} %)`]);
          copyParts.push(`Glycémie moyenne estimée = ${num1(eag)} mmol/L (HbA1c ${fmtSmart(v.hba1cPct, 1)} %)`);
        }
        if (!rows.length && !notes.length) {
          updateCopyPreview('');
          return renderCalcResult([], ['Complétez Calcium + Albumine, Sodium + Glycémie (> 10 mmol/L) et/ou HbA1c (%).'], 'warn');
        }
        updateCopyPreview(copyParts.length ? `${todayIso()}: ${copyParts.join(' · ')}.` : '');
        return renderCalcResult(rows, notes, level);
      },
    },
    custom: {
      label: 'Autre',
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'dose', label: 'Dose', type: 'number', value: '' },
        { id: 'doseMode', label: 'Type de dose', type: 'select', value: 'day', options: [['day', 'mg/kg/jr'], ['dose', 'mg/kg/dose']] },
        { id: 'prises', label: 'Prises / jour', type: 'number', value: '2' },
        { id: 'duree', label: 'Durée traitement (jours)', type: 'number', value: '7' },
        { id: 'concMg', label: 'Concentration (mg)', type: 'number', value: '' },
        { id: 'concMl', label: 'Unité (mL)', type: 'number', value: '' },
      ],
      run: (v) => {
        const kg = getWeightKg(v);
        const prises = Math.max(1, v.prises || 1);
        const dosePer = v.doseMode === 'day' ? (kg * v.dose) / prises : kg * v.dose;
        const day = dosePer * prises;
        const rows = [['Dose par jour', `${Math.round(day)} mg`], ['Dose par prise', `${Math.round(dosePer)} mg`]];
        if (v.concMg && v.concMl) {
          const mlDose = dosePer / (v.concMg / Math.max(0.0001, v.concMl));
          const totalMl = mlDose * prises * Math.max(1, v.duree || 1);
          rows.push(['Ratio concentration', `${v.concMg} mg / ${v.concMl} mL`]);
          rows.push(['Volume par prise', `${round1(mlDose).toFixed(1)} mL`]);
          rows.push(['Total mL traitement', `${round1(totalMl).toFixed(1)} mL`]);
        }
        updateCopyPreview('');
        return renderCalcResult(rows);
      },
    },
  };

  const calcCard = node('div', 'tools-card');
  calcCard.append(
    node('h3', '', 'Calculateur clinique adaptatif'),
    node('p', 'small muted', 'Pédiatrie, pyrantel, antibiotiques, warfarine, fonction rénale (ClCr/DFGe), corticostéroïdes, opioïdes (ÉMO), anthropométrie et corrections SI — validation clinique finale par le pharmacien requise.'),
  );
  calcTypeField = labeledInput('tools-calc-type', 'Type de calculateur', {
    tag: 'select',
    options: Object.entries(CALC_DEFS).map(([k, v]) => [k, v.label]),
  });
  const calcPresets = node('div', 'tools-calc-presets');
  calcPresets.id = 'tools-calc-presets';
  calcPresets.hidden = true;
  const calcForm = node('div', 'tools-calc-grid');
  calcForm.id = 'tools-calc-form';

  const pediRefCard = node('div', 'tools-ref-card');
  pediRefCard.id = 'tools-calc-ref-card';
  pediRefCard.append(node('h4', '', 'Référence rapide (pédiatrie)'));
  const pediTableWrap = node('div', 'tools-table-wrap');
  const pediTable = node('table', 'tools-ref-table');
  const pediThead = document.createElement('thead');
  const pediTr = document.createElement('tr');
  for (const h of ['Médicament', 'Dose', 'Fréquence', 'Maximum']) pediTr.append(node('th', '', h));
  pediThead.append(pediTr);
  const pediTbody = document.createElement('tbody');
  for (const row of PEDI_REF_ROWS) {
    const tr = document.createElement('tr');
    for (const cell of row) tr.append(node('td', '', cell));
    pediTbody.append(tr);
  }
  pediTable.append(pediThead, pediTbody);
  pediTableWrap.append(pediTable);
  pediRefCard.append(pediTableWrap);

  const calcActions = node('div', 'actions');
  const calcSubmitBtn = node('button', 'primary', 'Calculer');
  calcSubmitBtn.type = 'button';
  calcSubmitBtn.id = 'tools-calc-submit';
  const calcResetBtn = node('button', 'secondary', 'Réinitialiser');
  calcResetBtn.type = 'button';
  calcResetBtn.id = 'tools-calc-reset';
  calcCopyBtn = node('button', 'secondary', 'Copier la note');
  calcCopyBtn.type = 'button';
  calcCopyBtn.id = 'tools-calc-copy';
  calcCopyBtn.hidden = true;
  calcActions.append(calcSubmitBtn, calcResetBtn, calcCopyBtn);

  function renderCalcFields() {
    const modeKey = calcTypeField.input.value || 'pedi';
    const def = CALC_DEFS[modeKey] || CALC_DEFS.pedi;
    calcPresets.replaceChildren();
    if (Array.isArray(def.presets) && def.presets.length) {
      calcPresets.append(node('span', 'tools-calc-presets-label', 'Préréglages rapides :'));
      for (const preset of def.presets) {
        const pBtn = node('button', 'tools-calc-preset-btn', preset.label);
        pBtn.type = 'button';
        pBtn.addEventListener('click', () => {
          for (const [fKey, fVal] of Object.entries(preset.set)) {
            const targetEl = document.getElementById(`tools-calc-${fKey}`);
            if (targetEl) targetEl.value = String(fVal);
          }
          const kgVal = Number(document.getElementById('tools-calc-poidsKg')?.value || 0);
          if (kgVal > 0) calcSubmitBtn.click();
          else document.getElementById('tools-calc-poidsKg')?.focus?.();
        });
        calcPresets.append(pBtn);
      }
      calcPresets.hidden = false;
    } else {
      calcPresets.hidden = true;
    }

    calcForm.replaceChildren();
    calcResultBox.replaceChildren();
    updateCopyPreview('');

    for (const field of def.fields) {
      if (field.type === 'weightPair') {
        const wrap = node('div', 'field');
        const lbl = node('span', 'tools-field-label', field.label);
        const pair = node('div', 'tools-pair-grid');
        const kg = document.createElement('input');
        kg.type = 'number';
        kg.step = 'any';
        kg.id = 'tools-calc-poidsKg';
        kg.placeholder = 'kg';
        kg.setAttribute('aria-label', 'Poids en kg');
        const lb = document.createElement('input');
        lb.type = 'number';
        lb.step = 'any';
        lb.id = 'tools-calc-poidsLb';
        lb.placeholder = 'lbs';
        lb.setAttribute('aria-label', 'Poids en lbs');
        kg.addEventListener('input', () => {
          const val = parseFloat(kg.value);
          lb.value = Number.isFinite(val) ? (val / KG_PER_LB).toFixed(2) : '';
        });
        lb.addEventListener('input', () => {
          const val = parseFloat(lb.value);
          kg.value = Number.isFinite(val) ? (val * KG_PER_LB).toFixed(2) : '';
        });
        pair.append(kg, lb);
        wrap.append(lbl, pair);
        calcForm.append(wrap);
      } else if (field.type === 'heightPair') {
        const wrap = node('div', 'field');
        const lbl = node('span', 'tools-field-label', field.label);
        const pair = node('div', 'tools-pair-grid');
        const cm = document.createElement('input');
        cm.type = 'number';
        cm.step = 'any';
        cm.id = 'tools-calc-heightCm';
        cm.placeholder = 'cm';
        cm.setAttribute('aria-label', 'Taille en cm');
        const inches = document.createElement('input');
        inches.type = 'number';
        inches.step = 'any';
        inches.id = 'tools-calc-heightIn';
        inches.placeholder = 'po';
        inches.setAttribute('aria-label', 'Taille en pouces');
        cm.addEventListener('input', () => {
          const val = parseFloat(cm.value);
          inches.value = Number.isFinite(val) ? (val / CM_PER_IN).toFixed(1) : '';
        });
        inches.addEventListener('input', () => {
          const val = parseFloat(inches.value);
          cm.value = Number.isFinite(val) ? (val * CM_PER_IN).toFixed(1) : '';
        });
        pair.append(cm, inches);
        wrap.append(lbl, pair);
        calcForm.append(wrap);
      } else if (field.type === 'concPair' || field.type === 'unitPair') {
        const inpId = field.inputId || 'conc';
        const unitId = field.unitId || 'concMode';
        const wrap = node('div', 'field');
        const lbl = node('label', '', field.label);
        lbl.htmlFor = `tools-calc-${inpId}`;
        const pair = node('div', 'tools-pair-grid');
        const concInp = document.createElement('input');
        concInp.type = 'number';
        concInp.step = 'any';
        concInp.id = `tools-calc-${inpId}`;
        concInp.value = field.value || '';
        const concMode = document.createElement('select');
        concMode.id = `tools-calc-${unitId}`;
        concMode.setAttribute('aria-label', `Unité — ${field.label}`);
        for (const [val, txt] of field.options || []) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = txt;
          concMode.append(opt);
        }
        concMode.value = field.unit || field.mode || 'mg5ml';
        pair.append(concInp, concMode);
        wrap.append(lbl, pair);
        calcForm.append(wrap);
      } else {
        const f = labeledInput(`tools-calc-${field.id}`, field.label, {
          tag: field.type === 'select' ? 'select' : 'input',
          type: field.type === 'select' ? undefined : field.type,
          step: field.type === 'number' ? 'any' : undefined,
          options: field.options,
          value: field.value,
        });
        calcForm.append(f.wrap);
      }
    }
    pediRefCard.hidden = modeKey !== 'pedi';
    calcCopyBtn.hidden = modeKey !== 'warfarin';
  }

  function readCalcValues() {
    const modeKey = calcTypeField.input.value || 'pedi';
    const def = CALC_DEFS[modeKey] || CALC_DEFS.pedi;
    const vals = {};
    for (const m of def.fields) {
      if (m.type === 'weightPair') {
        vals.poidsKg = Number(document.getElementById('tools-calc-poidsKg')?.value || 0);
        vals.poidsLb = Number(document.getElementById('tools-calc-poidsLb')?.value || 0);
      } else if (m.type === 'heightPair') {
        vals.heightCm = Number(document.getElementById('tools-calc-heightCm')?.value || 0);
        vals.heightIn = Number(document.getElementById('tools-calc-heightIn')?.value || 0);
      } else if (m.type === 'concPair' || m.type === 'unitPair') {
        const inpId = m.inputId || 'conc';
        const unitId = m.unitId || 'concMode';
        vals[inpId] = Number(document.getElementById(`tools-calc-${inpId}`)?.value || 0);
        vals[unitId] = document.getElementById(`tools-calc-${unitId}`)?.value || m.unit || m.mode || 'mg5ml';
      } else {
        const raw = document.getElementById(`tools-calc-${m.id}`)?.value ?? '';
        vals[m.id] = m.type === 'number' ? Number(raw || 0) : raw;
      }
    }
    return vals;
  }

  calcSubmitBtn.addEventListener('click', () => {
    const def = CALC_DEFS[calcTypeField.input.value || 'pedi'] || CALC_DEFS.pedi;
    try {
      def.run(readCalcValues());
    } catch {
      renderCalcResult([], ['Paramètres invalides.'], 'warn');
    }
  });
  calcForm.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target?.tagName === 'INPUT') {
      event.preventDefault();
      calcSubmitBtn.click();
    }
  });
  calcResetBtn.addEventListener('click', () => renderCalcFields());
  calcTypeField.input.addEventListener('change', () => renderCalcFields());
  calcCopyBtn.addEventListener('click', async () => {
    if (!lastCalcCopyText) return renderCalcResult([], ['Calculez d’abord.'], 'warn');
    try {
      await globalThis.navigator?.clipboard?.writeText?.(lastCalcCopyText);
      calcCopyBtn.textContent = 'Copié';
      globalThis.setTimeout?.(() => { calcCopyBtn.textContent = 'Copier la note'; }, 1200);
    } catch {
      onStatus('Copiez le texte affiché manuellement.');
    }
  });
  renderCalcFields();

  calcCard.append(calcTypeField.wrap, calcPresets, calcForm, calcActions, calcResultBox, calcCopyPreview);
  calcPane.append(calcCard, pediRefCard);

  // ---------------------------------------------------------------------------
  // 3. Calendrier pilulier (Dispill) — 35 périodes
  // ---------------------------------------------------------------------------
  const dispillPane = node('section', 'tools-pane');
  dispillPane.id = 'tools-pane-dispill';
  dispillPane.setAttribute('role', 'tabpanel');
  dispillPane.setAttribute('aria-labelledby', 'tools-tab-dispill');
  dispillPane.hidden = true;

  const dispillCard = node('div', 'tools-card');
  dispillCard.append(
    node('h3', '', 'Calendrier pilulier (Dispill)'),
    node('p', 'small muted', 'Complétez les champs (ou laissez la date vide pour un gabarit vierge de 35 lignes), puis générez et imprimez.'),
  );
  const dpPatient = labeledInput('tools-dispill-patient', 'Patient', { maxLength: 140, placeholder: 'Nom, prénom' });
  const dpStart = labeledInput('tools-dispill-start', 'Date de début (facultatif)', { type: 'date' });
  const dpGrid = node('div', 'two-columns');
  dpGrid.append(dpPatient.wrap, dpStart.wrap);

  const dpFreqSet = node('fieldset', 'tools-fieldset');
  dpFreqSet.append(node('legend', '', 'Fréquence'));
  const dpFreqWrap = node('div', 'tools-radio-row');
  for (const [days, labelTxt, checked] of [
    ['7', 'Hebdomadaire (7 j)', true],
    ['14', 'Aux 2 semaines (14 j)', false],
    ['28', 'Aux 4 semaines (28 j)', false],
  ]) {
    const lbl = node('label', 'inline-check');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'tools-dispill-freq';
    r.value = days;
    r.id = `tools-dispill-q${days}`;
    r.checked = checked;
    lbl.append(r, node('span', '', labelTxt));
    dpFreqWrap.append(lbl);
  }
  dpFreqSet.append(dpFreqWrap);

  const dpActions = node('div', 'actions');
  const dpGenerateBtn = node('button', 'primary', 'Générer le calendrier');
  dpGenerateBtn.type = 'button';
  dpGenerateBtn.id = 'tools-dispill-generate';
  const dpPrintBtn = node('button', 'secondary', 'Imprimer');
  dpPrintBtn.type = 'button';
  dpPrintBtn.id = 'tools-dispill-print';
  dpActions.append(dpGenerateBtn, dpPrintBtn);

  const dpOutput = node('div', 'tools-dispill-output');
  dpOutput.id = 'tools-dispill-output';

  function buildDispillDocumentFragment() {
    const startRaw = dpStart.input.value.trim();
    const patient = dpPatient.input.value.trim();
    const checkedFreq = dispillPane.querySelector('input[name="tools-dispill-freq"]:checked');
    const stepDays = Number(checkedFreq?.value || 7);

    const wrap = node('div', 'tools-dispill-sheet');
    wrap.append(node('div', 'tools-dispill-patient-title', patient || '\u00A0'));

    const table = node('table', 'tools-dispill-table');
    const colgroup = document.createElement('colgroup');
    for (const cls of ['tools-dispill-col-date', 'tools-dispill-col-date', 'tools-dispill-col-wide', 'tools-dispill-col-wide', 'tools-dispill-col-wide']) {
      const col = document.createElement('col');
      col.className = cls;
      colgroup.append(col);
    }
    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    for (const col of ['Début', 'Fin', 'Préparé par', 'Vérification', 'Changement']) htr.append(node('th', '', col));
    thead.append(htr);
    const tbody = document.createElement('tbody');

    const rows = [];
    if (!startRaw) {
      for (let i = 0; i < 35; i += 1) rows.push(['\u00A0', '\u00A0']);
    } else {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startRaw);
      if (m) {
        const startUtc = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        const endLimit = startUtc + stepDays * 35 * 86_400_000;
        let curStart = startUtc;
        let curEnd = startUtc + (stepDays - 1) * 86_400_000;
        while (curStart <= endLimit) {
          const sd = new Date(curStart);
          const ed = new Date(curEnd);
          rows.push([
            `${sd.getUTCDate()}/${sd.getUTCMonth() + 1}`,
            `${ed.getUTCDate()}/${ed.getUTCMonth() + 1}`,
          ]);
          curStart += stepDays * 86_400_000;
          curEnd += stepDays * 86_400_000;
        }
      }
    }

    for (const [d1, d2] of rows) {
      const tr = document.createElement('tr');
      tr.append(node('td', 'is-date', d1), node('td', 'is-date', d2), node('td'), node('td'), node('td'));
      tbody.append(tr);
    }
    table.append(colgroup, thead, tbody);
    wrap.append(table);
    return wrap;
  }

  function renderDispill() {
    dpOutput.replaceChildren(buildDispillDocumentFragment());
  }

  dpGenerateBtn.addEventListener('click', renderDispill);
  dpPrintBtn.addEventListener('click', () => {
    renderDispill();
    const sheet = buildDispillDocumentFragment();
    openPrintHost('dispill', [sheet]);
  });

  dispillCard.append(dpGrid, dpFreqSet, dpActions, dpOutput);
  dispillPane.append(dispillCard);

  // ---------------------------------------------------------------------------
  // 4. Horaire / Feuille de temps (1 seule copie, sauvegarde dossier local)
  // ---------------------------------------------------------------------------
  const timesheetPane = node('section', 'tools-pane');
  timesheetPane.id = 'tools-pane-timesheet';
  timesheetPane.setAttribute('role', 'tabpanel');
  timesheetPane.setAttribute('aria-labelledby', 'tools-tab-timesheet');
  timesheetPane.hidden = true;

  const tsCard = node('div', 'tools-card');
  const tsHeaderRow = node('div', 'tools-section-head');
  const tsHeading = node('h3', '', 'Feuille de temps / Horaire');
  tsHeading.id = 'tools-timesheet-title';
  const tsSub = node('p', 'small muted', 'Configuration d’équipe enregistrée dans le dossier local de votre pharmacie — période de 2 semaines (lundi au samedi).');
  tsHeaderRow.append(tsHeading, tsSub);

  const tsConfigBox = node('div', 'tools-requester-box');
  tsConfigBox.id = 'tools-timesheet-config';
  const tsPharmInput = labeledInput('tools-timesheet-pharmacy', 'Nom de la pharmacie', { placeholder: 'ex. Pharmacie Centrale', maxLength: 160 });
  const tsEmpsInput = labeledInput('tools-timesheet-employees', 'Noms des employés (un par ligne)', {
    tag: 'textarea', rows: 4, placeholder: 'ex.\nAlex\nCamille\nMarie',
  });
  const tsStatus = node('p', 'status small', '');
  tsStatus.id = 'tools-timesheet-status';
  tsStatus.setAttribute('role', 'status');
  tsStatus.setAttribute('aria-live', 'polite');
  const tsConfigActions = node('div', 'actions tools-inline-actions');
  const tsSaveBtn = node('button', 'primary compact-btn', 'Enregistrer dans le dossier local');
  tsSaveBtn.type = 'button';
  tsSaveBtn.id = 'tools-timesheet-save';
  const tsSkipBtn = node('button', 'secondary compact-btn', 'Continuer vers la grille');
  tsSkipBtn.type = 'button';
  tsSkipBtn.id = 'tools-timesheet-skip';
  tsConfigActions.append(tsSaveBtn, tsSkipBtn, tsStatus);
  tsConfigBox.append(tsPharmInput.wrap, tsEmpsInput.wrap, tsConfigActions);

  const tsControls = node('div', 'tools-timesheet-controls');
  tsControls.id = 'tools-timesheet-controls';
  const tsStartField = labeledInput('tools-timesheet-start', 'Premier lundi de la période', { type: 'date' });
  const tsCtrlActions = node('div', 'actions');
  const tsGenerateBtn = node('button', 'secondary', 'Générer l’horaire (2 semaines)');
  tsGenerateBtn.type = 'button';
  tsGenerateBtn.id = 'tools-timesheet-generate';
  const tsEditConfigBtn = node('button', 'secondary', 'Modifier la configuration');
  tsEditConfigBtn.type = 'button';
  tsEditConfigBtn.id = 'tools-timesheet-edit-config';
  const tsPrintBtn = node('button', 'primary', 'Imprimer');
  tsPrintBtn.type = 'button';
  tsPrintBtn.id = 'tools-timesheet-print';
  tsCtrlActions.append(tsGenerateBtn, tsEditConfigBtn, tsPrintBtn);
  tsControls.append(tsStartField.wrap, tsCtrlActions);

  const tsWeeksContainer = node('div', 'tools-timesheet-weeks');
  tsWeeksContainer.id = 'tools-timesheet-weeks';

  function updateTimesheetTitle() {
    const name = tsPharmInput.input.value.trim();
    tsHeading.textContent = name ? `${name} – Horaire` : 'Feuille de temps / Horaire';
  }

  function currentEmployeesList() {
    const lines = tsEmpsInput.input.value.split('\n').map((n) => n.trim()).filter(Boolean);
    return lines.length ? lines : [''];
  }

  function createTimesheetColgroup() {
    const colgroup = document.createElement('colgroup');
    const empCol = document.createElement('col');
    empCol.className = 'tools-ts-col-emp';
    colgroup.append(empCol);
    for (let i = 0; i < 6; i += 1) {
      const dayCol = document.createElement('col');
      dayCol.className = 'tools-ts-col-day';
      colgroup.append(dayCol);
    }
    return colgroup;
  }

  function buildWeekTable(mondayUtcMs, employees) {
    const weekWrap = node('div', 'tools-ts-week-wrap');
    const table = node('table', 'tools-timesheet-table');
    const thead = document.createElement('thead');
    const row1 = document.createElement('tr');
    const cornerTh = document.createElement('th');
    cornerTh.rowSpan = 2;
    cornerTh.setAttribute('aria-label', 'Employé');
    row1.append(cornerTh);
    for (let i = 0; i < 6; i += 1) {
      const d = new Date(mondayUtcMs + i * 86_400_000);
      row1.append(node('th', '', `${d.getUTCDate()}/${d.getUTCMonth() + 1}`));
    }
    const row2 = document.createElement('tr');
    for (let i = 0; i < 6; i += 1) row2.append(node('th', '', DAYS_FR[i]));
    thead.append(row1, row2);

    const tbody = document.createElement('tbody');
    for (const emp of employees) {
      const tr = document.createElement('tr');
      const nameTd = node('td', 'ts-emp-cell');
      const nameInp = document.createElement('input');
      nameInp.type = 'text';
      nameInp.className = 'ts-emp-input';
      nameInp.value = emp;
      nameInp.setAttribute('aria-label', 'Nom de l’employé');
      nameTd.append(nameInp);
      tr.append(nameTd);
      for (let i = 0; i < 6; i += 1) {
        const cellTd = document.createElement('td');
        const shiftInp = document.createElement('input');
        shiftInp.type = 'text';
        shiftInp.className = 'ts-shift-input';
        shiftInp.setAttribute('aria-label', `${emp || 'Employé'} — ${DAYS_FR[i]}`);
        cellTd.append(shiftInp);
        tr.append(cellTd);
      }
      tbody.append(tr);
    }
    table.append(createTimesheetColgroup(), thead, tbody);
    weekWrap.append(table);
    return weekWrap;
  }

  function generateTimesheetWeeks() {
    const raw = tsStartField.input.value.trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!m) return;
    const picked = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    const day = picked.getUTCDay() || 7;
    const nextMonday = picked.getTime() + (day === 1 ? 0 : (8 - day) * 86_400_000);
    const emps = currentEmployeesList();
    tsWeeksContainer.replaceChildren(
      buildWeekTable(nextMonday, emps),
      buildWeekTable(nextMonday + 7 * 86_400_000, emps),
    );
  }

  tsStartField.input.addEventListener('change', generateTimesheetWeeks);
  tsGenerateBtn.addEventListener('click', generateTimesheetWeeks);

  tsSaveBtn.addEventListener('click', async () => {
    const pharmacyName = tsPharmInput.input.value.trim();
    const employees = tsEmpsInput.input.value.split('\n').map((n) => n.trim()).filter(Boolean).slice(0, 60);
    storeTools.timesheet = { pharmacyName, employees };
    updateTimesheetTitle();
    if (typeof api === 'function') {
      try {
        const reply = await api('pharmacy-tools-save', { timesheet: storeTools.timesheet });
        if (reply?.ok) {
          tsStatus.textContent = 'Configuration enregistrée dans le dossier de la pharmacie.';
          onStatus('Configuration d’horaire enregistrée.');
        }
      } catch {
        tsStatus.textContent = 'Impossible d’enregistrer la configuration.';
      }
    }
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
    if (tsStartField.input.value) generateTimesheetWeeks();
  });

  tsSkipBtn.addEventListener('click', () => {
    updateTimesheetTitle();
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
  });

  tsEditConfigBtn.addEventListener('click', () => {
    tsConfigBox.hidden = false;
    tsControls.hidden = true;
  });

  tsPrintBtn.addEventListener('click', () => {
    if (!tsWeeksContainer.children.length) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    const pageEl = node('article', 'tools-print-page tools-print-timesheet');
    pageEl.append(node('h1', 'tools-print-ts-title', tsHeading.textContent));
    for (const liveTable of tsWeeksContainer.querySelectorAll('table')) {
      const weekWrap = node('div', 'tools-print-ts-week');
      const printTable = document.createElement('table');
      printTable.className = 'tools-print-ts-table';
      printTable.append(createTimesheetColgroup());
      printTable.append(liveTable.querySelector('thead').cloneNode(true));
      const printBody = document.createElement('tbody');
      for (const tr of liveTable.querySelectorAll('tbody tr')) {
        const outTr = document.createElement('tr');
        for (const td of tr.querySelectorAll('td')) {
          const inp = td.querySelector('input');
          const cellVal = (inp ? inp.value : td.textContent).trim();
          outTr.append(node('td', '', cellVal || '\u00A0'));
        }
        printBody.append(outTr);
      }
      printTable.append(printBody);
      weekWrap.append(printTable);
      pageEl.append(weekWrap);
    }
    openPrintHost('timesheet', [pageEl]);
  });

  tsCard.append(tsHeaderRow, tsConfigBox, tsControls, tsWeeksContainer);
  timesheetPane.append(tsCard);

  paneMap.set('transfer', transferPane);
  paneMap.set('calculator', calcPane);
  paneMap.set('dispill', dispillPane);
  paneMap.set('timesheet', timesheetPane);

  root.append(headerBar, subTabs, transferPane, calcPane, dispillPane, timesheetPane);
  container.replaceChildren(root);
  setSubTab(activeSubTab);

  async function hydrateFromVault({ force = false } = {}) {
    if (loadedFromStore && !force) return;
    if (typeof api !== 'function') return;
    try {
      const reply = await api('pharmacy-tools-get');
      if (!reply?.ok) return;
      loadedFromStore = true;
      const pharm = reply.profile || getPharmacy() || {};
      const vaccSet = reply.vaccSettings || {};
      const tools = reply.tools || {};
      storeTools = {
        transferRequester: {
          pharmacyName: tools.transferRequester?.pharmacyName || pharm.name || '',
          address: tools.transferRequester?.address || pharm.address || '',
          phone: tools.transferRequester?.phone || pharm.phone || '',
          fax: tools.transferRequester?.fax || pharm.fax || '',
          pharmacistName: tools.transferRequester?.pharmacistName || vaccSet.pharmacistName || '',
          licenseNumber: tools.transferRequester?.licenseNumber || vaccSet.licenseNumber || '',
        },
        timesheet: {
          pharmacyName: tools.timesheet?.pharmacyName || pharm.name || '',
          employees: Array.isArray(tools.timesheet?.employees) ? [...tools.timesheet.employees] : [],
        },
        posterLabel: String(tools.posterLabel ?? ''),
      };
      applyRequesterToInputs(storeTools.transferRequester);
      lastSavedRequesterJson = JSON.stringify(storeTools.transferRequester);

      tsPharmInput.input.value = storeTools.timesheet.pharmacyName || '';
      tsEmpsInput.input.value = storeTools.timesheet.employees.join('\n');
      updateTimesheetTitle();
      const hasTsConfig = Boolean(storeTools.timesheet.pharmacyName || storeTools.timesheet.employees.length);
      tsConfigBox.hidden = hasTsConfig;
      tsControls.hidden = !hasTsConfig;
    } catch {
      // Keep interactive local form usable even if tools storage isn't backed yet.
    }
  }

  return {
    activate() {
      setSubTab(activeSubTab);
      void hydrateFromVault({ force: true });
    },
    refresh() {
      loadedFromStore = false;
      void hydrateFromVault({ force: true });
    },
    reset() {
      loadedFromStore = false;
      storeTools = {
        transferRequester: {
          pharmacyName: '', address: '', phone: '', fax: '', pharmacistName: '', licenseNumber: '',
        },
        timesheet: { pharmacyName: '', employees: [] },
        posterLabel: '',
      };
      lastSavedRequesterJson = '';
      applyRequesterToInputs(storeTools.transferRequester);
      tsPharmInput.input.value = '';
      tsEmpsInput.input.value = '';
      tsWeeksContainer.replaceChildren();
      dpOutput.replaceChildren();
      transferStatus.textContent = '';
      tsStatus.textContent = '';
    },
  };
}
