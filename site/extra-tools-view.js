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

export const PEDI_DOSE_CAPS = Object.freeze({
  acetaminophen: Object.freeze({ label: 'Acétaminophène', maxDoseMg: 1000, maxDayMg: 4000, maxMgKgDay: 75 }),
  ibuprofen: Object.freeze({ label: 'Ibuprofène', maxDoseMg: 400, maxDayMg: 1200, maxMgKgDay: 40 }),
  diphenhydramine: Object.freeze({ label: 'Diphénhydramine', maxDoseMg: 75, maxDayMg: 300, maxMgKgDay: 0 }),
});

export const ABX_PED_DOSE_CAPS = Object.freeze({
  amoxicillin: Object.freeze({ label: 'Amoxicilline (standard)', maxDoseMg: 500, maxDayMg: 1000 }),
  amoxicillinOma: Object.freeze({ label: 'Amoxicilline (OMA haute dose)', maxDoseMg: 1500, maxDayMg: 3000 }),
  cefadroxil: Object.freeze({ label: 'Céfadroxil', maxDoseMg: 1000, maxDayMg: 2000 }),
  clarithromycin: Object.freeze({ label: 'Clarithromycine', maxDoseMg: 500, maxDayMg: 1000 }),
  azithromycin: Object.freeze({ label: 'Azithromycine', maxDoseMg: 500, maxDayMg: 500 }),
});

function posNum(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function computePediatricDose({
  kg,
  doseMgKg,
  prises = 4,
  conc,
  concMode = 'mg5ml',
  maxDoseMg = 0,
  maxDayMg = 0,
  maxMgKgDay = 0,
} = {}) {
  const safeKg = Number(kg);
  const safeDoseKg = Number(doseMgKg);
  const safeConc = Number(conc);
  if (!Number.isFinite(safeKg) || safeKg <= 0 || !Number.isFinite(safeDoseKg) || safeDoseKg <= 0 || !Number.isFinite(safeConc) || safeConc <= 0) {
    return { ok: false, error: 'Poids, dose et concentration valides requis.' };
  }
  if (safeKg > 400) {
    return { ok: false, error: 'Poids invalide (0,1–400 kg).' };
  }
  const safePrises = Math.max(1, Math.min(12, Math.round(Number(prises) || 4)));
  const rawDoseMg = safeKg * safeDoseKg;
  const rawDayMg = rawDoseMg * safePrises;

  const capSingle = posNum(maxDoseMg) || Infinity;
  const capAbsDay = posNum(maxDayMg) || Infinity;
  const maxKgDay = posNum(maxMgKgDay);
  const capKgDay = maxKgDay ? safeKg * maxKgDay : Infinity;
  const capDay = Math.min(capAbsDay, capKgDay);

  let doseMg = Math.min(rawDoseMg, capSingle);
  let doseDay = doseMg * safePrises;
  if (doseDay > capDay) {
    doseDay = capDay;
    doseMg = capDay / safePrises;
  }

  const cappedSingle = rawDoseMg > capSingle + 1e-6;
  const cappedAbsDay = rawDayMg > capAbsDay + 1e-6;
  const cappedKgDay = rawDayMg > capKgDay + 1e-6;
  const cappedDay = cappedAbsDay || cappedKgDay;
  const capped = cappedSingle || cappedDay;

  const mgPerMl = concMode === 'mg5ml' ? safeConc / 5 : safeConc;
  const mlDose = doseMg / Math.max(0.0001, mgPerMl);

  const activeCaps = [];
  if (Number.isFinite(capSingle)) activeCaps.push(`${Math.round(capSingle)} mg/prise`);
  if (Number.isFinite(capAbsDay)) activeCaps.push(`${Math.round(capAbsDay)} mg/jour`);
  if (maxKgDay) activeCaps.push(`${maxKgDay} mg/kg/jour (${Math.round(capKgDay)} mg)`);

  const notes = [];
  let level = 'ok';
  if (capped) {
    level = 'warn';
    const triggered = [];
    if (cappedSingle) triggered.push(`max ${Math.round(capSingle)} mg/prise`);
    if (cappedAbsDay) triggered.push(`max ${Math.round(capAbsDay)} mg/jour`);
    if (cappedKgDay) triggered.push(`max ${maxKgDay} mg/kg/jour (${Math.round(capKgDay)} mg/jour)`);
    notes.push(`Dose plafonnée (${triggered.join(' · ')}) — calcul brut : ${Math.round(rawDoseMg)} mg/prise, ${Math.round(rawDayMg)} mg/jour. Vérifier la posologie maximale selon l’indication et l’âge.`);
  } else if (activeCaps.length) {
    notes.push(`Plafonds actifs vérifiés : max ${activeCaps.join(' · ')}.`);
  } else {
    level = 'warn';
    notes.push('Aucun plafond de dose saisi — sélectionner un préréglage ou saisir le plafond maximal (mg/prise et mg/jour) selon la monographie.');
  }
  if (safeKg >= 60) {
    level = 'warn';
    notes.push('Poids ≥ 60 kg : vérifier si la posologie adulte standard s’applique.');
  }

  return {
    ok: true,
    doseMg,
    doseDay,
    rawDoseMg,
    rawDayMg,
    mlDose,
    prises: safePrises,
    capped,
    cappedSingle,
    cappedDay,
    cappedAbsDay,
    cappedKgDay,
    level,
    notes,
  };
}

export function computePediatricAbxDose({
  kg,
  dose,
  doseMode = 'day',
  prises = 2,
  concMg5 = 250,
  duree = 7,
  maxDoseMg = 0,
  maxDayMg = 0,
} = {}) {
  const safeKg = Number(kg);
  const safeDose = Number(dose);
  const safeConc = Number(concMg5);
  if (!Number.isFinite(safeKg) || safeKg <= 0 || !Number.isFinite(safeDose) || safeDose <= 0 || !Number.isFinite(safeConc) || safeConc <= 0) {
    return { ok: false, error: 'Poids, dose et concentration valides requis.' };
  }
  if (safeKg > 400) {
    return { ok: false, error: 'Poids invalide (0,1–400 kg).' };
  }
  const safePrises = Math.max(1, Math.min(12, Math.round(Number(prises) || 1)));
  const safeDuree = Math.max(1, Math.min(90, Number(duree) || 1));

  const rawDosePer = doseMode === 'day' ? (safeKg * safeDose) / safePrises : safeKg * safeDose;
  const rawDoseDay = rawDosePer * safePrises;

  const capSingle = posNum(maxDoseMg) || Infinity;
  const capDay = posNum(maxDayMg) || Infinity;

  let dosePer = Math.min(rawDosePer, capSingle);
  let doseDay = dosePer * safePrises;
  if (doseDay > capDay) {
    doseDay = capDay;
    dosePer = capDay / safePrises;
  }

  const cappedSingle = rawDosePer > capSingle + 1e-6;
  const cappedDay = rawDoseDay > capDay + 1e-6;
  const capped = cappedSingle || cappedDay;

  const mlPer = (dosePer * 5) / Math.max(0.0001, safeConc);
  const totalMl = mlPer * safePrises * safeDuree;

  const activeCaps = [];
  if (Number.isFinite(capSingle)) activeCaps.push(`${Math.round(capSingle)} mg/prise`);
  if (Number.isFinite(capDay)) activeCaps.push(`${Math.round(capDay)} mg/jour`);

  const notes = [];
  let level = 'ok';
  if (capped) {
    level = 'warn';
    const triggered = [];
    if (cappedSingle) triggered.push(`max ${Math.round(capSingle)} mg/prise`);
    if (cappedDay) triggered.push(`max ${Math.round(capDay)} mg/jour`);
    notes.push(`Dose plafonnée (${triggered.join(' · ')}) — calcul brut : ${Math.round(rawDosePer)} mg/prise, ${Math.round(rawDoseDay)} mg/jour. Vérifier la posologie maximale adulte/indication.`);
  } else if (activeCaps.length) {
    notes.push(`Plafonds actifs vérifiés : max ${activeCaps.join(' · ')}.`);
  } else {
    level = 'warn';
    notes.push('Aucun plafond de dose saisi — sélectionner un préréglage ou saisir les maximums (mg/prise et mg/jour) selon la monographie.');
  }
  if (safeKg >= 60) {
    level = 'warn';
    notes.push('Poids ≥ 60 kg : vérifier si la dose maximale adulte (souvent atteinte dès 40–60 kg) s’applique.');
  }

  return {
    ok: true,
    dosePer,
    doseDay,
    rawDosePer,
    rawDoseDay,
    mlPer,
    totalMl,
    prises: safePrises,
    duree: safeDuree,
    capped,
    cappedSingle,
    cappedDay,
    level,
    notes,
  };
}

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
    timesheet: { pharmacyName: '', employees: [], activePresetId: '', presets: [] },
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
  // 1. Formulaire de transfert (compact screen layout, exact 1-page print sheet)
  // ---------------------------------------------------------------------------
  const transferPane = node('section', 'tools-pane');
  transferPane.id = 'tools-pane-transfer';
  transferPane.setAttribute('role', 'tabpanel');
  transferPane.setAttribute('aria-labelledby', 'tools-tab-transfer');

  const transferCard = node('div', 'tools-card tools-transfer-compact');
  const transferTopbar = node('div', 'tools-transfer-topbar');
  transferTopbar.append(node('h3', '', 'Formulaire de demande de transfert'));
  const transferTopActions = node('div', 'tools-transfer-topbar-actions');
  const transferStatus = node('p', 'status small', '');
  transferStatus.id = 'tools-transfer-status';
  transferStatus.setAttribute('role', 'status');
  transferStatus.setAttribute('aria-live', 'polite');
  const reqToggleBtn = node('button', 'secondary compact-btn', 'Masquer coordonnées');
  reqToggleBtn.type = 'button';
  reqToggleBtn.id = 'tools-transfer-requester-toggle';
  reqToggleBtn.setAttribute('aria-expanded', 'true');
  reqToggleBtn.setAttribute('aria-controls', 'tools-transfer-requester-fields');
  transferTopActions.append(transferStatus, reqToggleBtn);
  transferTopbar.append(transferTopActions);

  const trPharmName = labeledInput('tools-transfer-pharm-name', 'Nom', { autocomplete: 'organization', maxLength: 160 });
  const trPharmAddr = labeledInput('tools-transfer-pharm-address', 'Adresse', { autocomplete: 'street-address', maxLength: 300 });
  const trPharmPhone = labeledInput('tools-transfer-pharm-phone', 'Téléphone', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  const trPharmFax = labeledInput('tools-transfer-pharm-fax', 'Télécopieur', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  const trPharmacist = labeledInput('tools-transfer-pharmacist', 'Pharmacien en service', { placeholder: 'Nom du pharmacien', maxLength: 120 });
  const trLicense = labeledInput('tools-transfer-license', '# Licence', { placeholder: '_____', maxLength: 40, fieldClass: 'tools-tiny-inline-field' });

  const requesterBox = node('div', 'tools-requester-box tools-transfer-requester-compact');
  const requesterHead = node('div', 'tools-requester-head');
  const requesterHeadInfo = node('div', 'tools-requester-head-info');
  const requesterSummary = node('span', 'tools-transfer-requester-summary', '');
  requesterSummary.id = 'tools-transfer-requester-summary';
  requesterHeadInfo.append(node('strong', '', 'Pharmacie requérante'), requesterSummary);
  const saveReqBtn = node('button', 'secondary compact-btn', 'Enregistrer ces coordonnées locales');
  saveReqBtn.type = 'button';
  saveReqBtn.id = 'tools-transfer-save-requester';
  requesterHead.append(requesterHeadInfo, saveReqBtn);

  const reqFieldsWrap = node('div', 'tools-transfer-req-grid');
  reqFieldsWrap.id = 'tools-transfer-requester-fields';
  reqFieldsWrap.append(trPharmName.wrap, trPharmAddr.wrap, trPharmPhone.wrap, trPharmFax.wrap);
  requesterBox.append(requesterHead, reqFieldsWrap);

  function updateRequesterSummary() {
    const parts = [
      trPharmName.input.value.trim(),
      trPharmPhone.input.value.trim() && `Tél. ${trPharmPhone.input.value.trim()}`,
      trPharmFax.input.value.trim() && `Fax ${trPharmFax.input.value.trim()}`,
    ].filter(Boolean);
    requesterSummary.textContent = parts.length ? parts.join(' · ') : 'Non configurée (dossier local)';
  }

  reqToggleBtn.addEventListener('click', () => {
    const nextHidden = !reqFieldsWrap.hidden;
    reqFieldsWrap.hidden = nextHidden;
    reqToggleBtn.setAttribute('aria-expanded', String(!nextHidden));
    reqToggleBtn.textContent = nextHidden ? 'Modifier coordonnées' : 'Masquer coordonnées';
  });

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
    updateRequesterSummary();
  }

  async function persistRequester({ announce = false } = {}) {
    trPharmPhone.input.value = formatPhoneDash(trPharmPhone.input.value);
    trPharmFax.input.value = formatPhoneDash(trPharmFax.input.value);
    updateRequesterSummary();
    if (typeof api !== 'function') return;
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
    field.addEventListener('input', updateRequesterSummary);
    field.addEventListener('blur', () => { void persistRequester({ announce: false }); });
  }
  saveReqBtn.addEventListener('click', () => { void persistRequester({ announce: true }); });
  updateRequesterSummary();

  const trDate = labeledInput('tools-transfer-date', 'Date', { type: 'date', value: todayLocalYmd() });
  const trPatient = labeledInput('tools-transfer-patient', 'Patient', { placeholder: 'Nom, prénom', maxLength: 140 });
  const trDdn = labeledInput('tools-transfer-ddn', 'DDN', { inputMode: 'numeric', placeholder: 'AAAA-MM-JJ', maxLength: 12 });
  trDdn.input.addEventListener('input', () => {
    if (/^\d{8}$/.test(trDdn.input.value.trim())) {
      trDdn.input.value = formatDdnInput(trDdn.input.value);
    }
  });
  trDdn.input.addEventListener('blur', () => { trDdn.input.value = formatDdnInput(trDdn.input.value); });

  const ptGroup = node('div', 'tools-transfer-group');
  ptGroup.append(node('div', 'tools-transfer-group-title', 'Patient'));
  const ptGrid = node('div', 'tools-transfer-pt-grid');
  ptGrid.append(trPatient.wrap, trDdn.wrap, trDate.wrap);
  ptGroup.append(ptGrid);

  const trContactPhone = labeledInput('tools-transfer-contact-phone', 'Téléphone', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  const trContactFax = labeledInput('tools-transfer-contact-fax', 'Télécopieur', { type: 'tel', inputMode: 'tel', placeholder: '___-___-____', maxLength: 40 });
  for (const telField of [trContactPhone.input, trContactFax.input]) {
    telField.addEventListener('input', () => {
      if (/^\d{10}$/.test(telField.value.trim())) telField.value = formatPhoneDash(telField.value);
    });
    telField.addEventListener('blur', () => { telField.value = formatPhoneDash(telField.value); });
  }

  const contactGroup = node('div', 'tools-transfer-group');
  contactGroup.append(node('div', 'tools-transfer-group-title', 'Pharmacie à contacter'));
  const contactGrid = node('div', 'tools-transfer-contact-grid');
  contactGrid.append(trContactPhone.wrap, trContactFax.wrap);
  contactGroup.append(contactGrid);

  const splitRow = node('div', 'tools-transfer-split');
  splitRow.append(ptGroup, contactGroup);

  const metaBar = node('div', 'tools-transfer-meta-bar');
  const consentGroup = node('div', 'tools-transfer-consent-group');
  const consentLabel = node('label', 'inline-check tools-transfer-consent-lbl');
  const trConsent = document.createElement('input');
  trConsent.type = 'checkbox';
  trConsent.id = 'tools-transfer-consent';
  consentLabel.append(trConsent, node('span', '', 'Consentement obtenu du patient'));
  const trAtp = labeledInput('tools-transfer-atp', 'ATP', { maxLength: 12, placeholder: 'Init.', fieldClass: 'tools-tiny-inline-field' });
  consentGroup.append(consentLabel, trAtp.wrap);

  const urgencyGroup = node('div', 'tools-transfer-urgency-group');
  urgencyGroup.setAttribute('role', 'radiogroup');
  urgencyGroup.setAttribute('aria-label', 'Priorité du transfert');
  urgencyGroup.append(node('span', 'tools-transfer-inline-label', 'Priorité :'));
  const urgencySeg = node('div', 'tools-seg-group');
  const segPills = [];
  for (const [val, labelText, idSuffix, extraClass] of [
    ['Urgent', 'Urgent', 'urgent', 'is-urgent'],
    ['Dans la prochaine heure', 'Prochaine heure', 'hour', ''],
    ['Non-urgent', 'Non-urgent', 'nonurgent', ''],
  ]) {
    const lbl = node('label', `tools-seg-pill ${extraClass}`.trim());
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'tools-transfer-urgency';
    radio.value = val;
    radio.id = `tools-transfer-urgency-${idSuffix}`;
    lbl.append(radio, node('span', '', labelText));
    segPills.push({ lbl, radio });
    urgencySeg.append(lbl);
  }
  urgencyGroup.append(urgencySeg);
  metaBar.append(consentGroup, urgencyGroup);

  const typeGroup = node('div', 'tools-transfer-group');
  typeGroup.id = 'tools-transfer-type-group';
  const typeBar = node('div', 'tools-transfer-type-bar');
  typeBar.setAttribute('role', 'radiogroup');
  typeBar.setAttribute('aria-label', 'À transférer');
  typeBar.append(node('span', 'tools-transfer-inline-label', 'À transférer :'));
  const typeSeg = node('div', 'tools-seg-group');

  const trDefinitifRadio = document.createElement('input');
  trDefinitifRadio.type = 'radio';
  trDefinitifRadio.name = 'tools-transfer-type';
  trDefinitifRadio.value = 'definitif';
  trDefinitifRadio.id = 'tools-transfer-type-definitif';
  const definitifLine = node('label', 'tools-seg-pill');
  definitifLine.append(trDefinitifRadio, node('span', '', 'Définitif (complet)'));
  segPills.push({ lbl: definitifLine, radio: trDefinitifRadio });

  const trCompletRadio = document.createElement('input');
  trCompletRadio.type = 'radio';
  trCompletRadio.name = 'tools-transfer-type';
  trCompletRadio.value = 'complet';
  trCompletRadio.id = 'tools-transfer-type-complet';
  const completLine = node('label', 'tools-seg-pill');
  completLine.append(trCompletRadio, node('span', '', 'Complet (certains Rx)'));
  segPills.push({ lbl: completLine, radio: trCompletRadio });

  const trPartielRadio = document.createElement('input');
  trPartielRadio.type = 'radio';
  trPartielRadio.name = 'tools-transfer-type';
  trPartielRadio.value = 'partiel';
  trPartielRadio.id = 'tools-transfer-type-partiel';
  const partielLine = node('label', 'tools-seg-pill');
  partielLine.append(trPartielRadio, node('span', '', 'Partiel'));
  segPills.push({ lbl: partielLine, radio: trPartielRadio });

  typeSeg.append(definitifLine, completLine, partielLine);
  typeBar.append(typeSeg);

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
  const durationChips = node('div', 'tools-quick-chips');
  durationChips.id = 'tools-transfer-duration-chips';
  const trPartielMeds = labeledInput('tools-transfer-partial-meds', 'Médicaments (partiel)', {
    tag: 'textarea', rows: 2, placeholder: 'Médicaments concernés pour le transfert partiel…', fieldClass: 'tools-transfer-box',
  });
  const partialPanel = node('div', 'tools-transfer-conditional');
  partialPanel.id = 'tools-transfer-partial-panel';
  partialPanel.hidden = true;
  const partialBar = node('div', 'tools-transfer-partial-bar');
  partialBar.append(node('span', 'tools-transfer-inline-label', 'Pour'), trPartielDuration, trPartielUnit, durationChips);
  partialPanel.append(partialBar, trPartielMeds.wrap);

  const trCompletMeds = labeledInput('tools-transfer-complete-meds', 'Médicaments (complet)', {
    tag: 'textarea', rows: 2, placeholder: 'Médicaments à transférer complètement…', fieldClass: 'tools-transfer-box',
  });
  const completePanel = node('div', 'tools-transfer-conditional');
  completePanel.id = 'tools-transfer-complete-panel';
  completePanel.hidden = true;
  completePanel.append(trCompletMeds.wrap);

  function syncTransferTypeVisibility({ focusInput = false } = {}) {
    partialPanel.hidden = !trPartielRadio.checked;
    completePanel.hidden = !trCompletRadio.checked;
    for (const item of segPills) {
      item.lbl.classList.toggle('is-selected', Boolean(item.radio.checked));
    }
    if (focusInput) {
      if (trPartielRadio.checked) trPartielDuration.focus();
      else if (trCompletRadio.checked) trCompletMeds.input.focus();
    }
  }

  for (const [val, unit, chipLabel] of [
    ['7', 'jours', '7 j'],
    ['14', 'jours', '14 j'],
    ['30', 'jours', '30 j'],
    ['1', 'mois', '1 mois'],
    ['3', 'mois', '3 mois'],
    ['1', 'fois', '1 fois'],
  ]) {
    const chip = node('button', 'tools-quick-chip', chipLabel);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      trPartielRadio.checked = true;
      trPartielDuration.value = val;
      trPartielUnit.value = unit;
      syncTransferTypeVisibility();
      trPartielMeds.input.focus();
    });
    durationChips.append(chip);
  }

  for (const item of segPills) {
    const isType = item.radio.name === 'tools-transfer-type';
    item.radio.addEventListener('change', () => syncTransferTypeVisibility({ focusInput: isType }));
  }
  for (const el of [trPartielDuration, trPartielMeds.input]) {
    el.addEventListener('input', () => {
      if (!trPartielRadio.checked) {
        trPartielRadio.checked = true;
        syncTransferTypeVisibility();
      }
    });
  }
  trCompletMeds.input.addEventListener('input', () => {
    if (!trCompletRadio.checked) {
      trCompletRadio.checked = true;
      syncTransferTypeVisibility();
    }
  });

  typeGroup.append(typeBar, partialPanel, completePanel);
  syncTransferTypeVisibility();

  const trInsuranceLbl = node('label', 'inline-check');
  const trInsurance = document.createElement('input');
  trInsurance.type = 'checkbox';
  trInsurance.id = 'tools-transfer-insurance';
  trInsuranceLbl.append(trInsurance, node('span', '', 'Assurances'));

  const trMasterLbl = node('label', 'inline-check');
  const trMaster = document.createElement('input');
  trMaster.type = 'checkbox';
  trMaster.id = 'tools-transfer-master';
  trMasterLbl.append(trMaster, node('span', '', 'Joindre dossier maître'));

  const trNotes = labeledInput('tools-transfer-notes', 'Notes importantes', { tag: 'textarea', rows: 2, placeholder: 'Information complémentaire…', fieldClass: 'tools-transfer-box' });
  const trContinuity = labeledInput('tools-transfer-continuity', 'Notes particulières (pharmacie requérante)', { tag: 'textarea', rows: 2, placeholder: 'Notes particulières utiles pour la pharmacie requérante…', fieldClass: 'tools-transfer-box' });

  const compBar = node('div', 'tools-transfer-comp-bar');
  const compChecks = node('div', 'tools-transfer-comp-checks');
  compChecks.append(trInsuranceLbl, trMasterLbl);
  const noteChips = node('div', 'tools-quick-chips');
  noteChips.id = 'tools-transfer-note-chips';
  for (const [chipLabel, snippet] of [
    ['+ Profil & allergies', 'Joindre profil pharmacologique et allergies.'],
    ['+ Date dernier service', 'Indiquer la date du dernier service et les renouvellements restants.'],
    ['+ Pilulier / Dispill', 'Patient en pilulier (Dispill) — confirmer le prochain changement.'],
  ]) {
    const chip = node('button', 'tools-quick-chip', chipLabel);
    chip.type = 'button';
    chip.addEventListener('click', () => {
      const existing = trNotes.input.value.trim();
      if (!existing.toLowerCase().includes(snippet.toLowerCase())) {
        trNotes.input.value = existing ? `${existing}\n${snippet}` : snippet;
      }
      trNotes.input.focus();
    });
    noteChips.append(chip);
  }
  compBar.append(compChecks, noteChips);

  const notesGrid = node('div', 'tools-transfer-notes-grid');
  notesGrid.append(trNotes.wrap, trContinuity.wrap);

  const trFooter = node('div', 'tools-transfer-footer');
  const signerGroup = node('div', 'tools-transfer-signer-group');
  signerGroup.append(trPharmacist.wrap, trLicense.wrap);
  const trActions = node('div', 'actions tools-transfer-footer-actions');
  const trResetBtn = node('button', 'secondary', 'Réinitialiser');
  trResetBtn.type = 'button';
  trResetBtn.id = 'tools-transfer-reset';
  const trPrintBtn = node('button', 'primary', 'Imprimer');
  trPrintBtn.type = 'button';
  trPrintBtn.id = 'tools-transfer-print';
  trActions.append(trResetBtn, trPrintBtn);
  trFooter.append(signerGroup, trActions);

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
    syncTransferTypeVisibility();
    applyRequesterToInputs(storeTools.transferRequester);
    trDate.input.value = todayLocalYmd();
    transferStatus.textContent = 'Formulaire réinitialisé (coordonnées locales conservées).';
    trPatient.input.focus();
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

  transferCard.append(
    transferTopbar,
    requesterBox,
    splitRow,
    metaBar,
    typeGroup,
    compBar,
    notesGrid,
    trFooter,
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
        { label: 'Acétaminophène 15 mg/kg (160/5mL)', set: { dose: '15', prises: '4', conc: '160', concMode: 'mg5ml', maxDoseMg: '1000', maxDayMg: '4000', maxMgKgDay: '75' } },
        { label: 'Acétaminophène gouttes (80 mg/mL)', set: { dose: '15', prises: '4', conc: '80', concMode: 'mgml', maxDoseMg: '1000', maxDayMg: '4000', maxMgKgDay: '75' } },
        { label: 'Ibuprofène 10 mg/kg (100/5mL)', set: { dose: '10', prises: '4', conc: '100', concMode: 'mg5ml', maxDoseMg: '400', maxDayMg: '1200', maxMgKgDay: '40' } },
        { label: 'Diphenhydramine 1,25 mg/kg (12,5/5mL)', set: { dose: '1.25', prises: '4', conc: '12.5', concMode: 'mg5ml', maxDoseMg: '75', maxDayMg: '300', maxMgKgDay: '' } },
      ],
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'dose', label: 'Dose (mg/kg/dose)', type: 'number', value: '' },
        { id: 'prises', label: 'Prises / jour', type: 'number', value: '4' },
        { id: 'concPair', label: 'Concentration', type: 'concPair', value: '', mode: 'mg5ml', options: [['mgml', 'mg/mL'], ['mg5ml', 'mg/5mL']] },
        { id: 'maxDoseMg', label: 'Plafond / prise (mg)', type: 'number', value: '' },
        { id: 'maxDayMg', label: 'Plafond / jour (mg)', type: 'number', value: '' },
        { id: 'maxMgKgDay', label: 'Plafond (mg/kg/jour)', type: 'number', value: '' },
      ],
      run: (v) => {
        const res = computePediatricDose({
          kg: getWeightKg(v),
          doseMgKg: v.dose,
          prises: v.prises,
          conc: v.conc,
          concMode: v.concMode,
          maxDoseMg: v.maxDoseMg,
          maxDayMg: v.maxDayMg,
          maxMgKgDay: v.maxMgKgDay,
        });
        updateCopyPreview('');
        if (!res.ok) return renderCalcResult([], [res.error], 'warn');
        const rows = [
          ['Dose quotidienne', `${Math.round(res.doseDay)} mg`],
          ['Dose par prise', `${round1(res.mlDose).toFixed(1)} mL (${Math.round(res.doseMg)} mg)`],
        ];
        if (res.capped) {
          rows.push(['Calcul brut non plafonné', `${Math.round(res.rawDoseMg)} mg/prise · ${Math.round(res.rawDayMg)} mg/jour`]);
        }
        return renderCalcResult(rows, res.notes, res.level);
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
        { label: 'Amoxicilline 50 mg/kg/jr BID (250/5mL)', set: { dose: '50', doseMode: 'day', prises: '2', concMg5: '250', duree: '7', maxDoseMg: '500', maxDayMg: '1000' } },
        { label: 'Amoxicilline OMA 90 mg/kg/jr BID (250/5mL)', set: { dose: '90', doseMode: 'day', prises: '2', concMg5: '250', duree: '10', maxDoseMg: '1500', maxDayMg: '3000' } },
        { label: 'Céfadroxil 30 mg/kg/jr BID (250/5mL)', set: { dose: '30', doseMode: 'day', prises: '2', concMg5: '250', duree: '10', maxDoseMg: '1000', maxDayMg: '2000' } },
        { label: 'Clarithromycine 15 mg/kg/jr BID (250/5mL)', set: { dose: '15', doseMode: 'day', prises: '2', concMg5: '250', duree: '7', maxDoseMg: '500', maxDayMg: '1000' } },
        { label: 'Azithromycine 10 mg/kg DIE (200/5mL)', set: { dose: '10', doseMode: 'day', prises: '1', concMg5: '200', duree: '1', maxDoseMg: '500', maxDayMg: '500' } },
      ],
      fields: [
        { id: 'poidsPair', label: 'Poids', type: 'weightPair' },
        { id: 'dose', label: 'Dose', type: 'number', value: '50' },
        { id: 'doseMode', label: 'Type de dose', type: 'select', value: 'day', options: [['day', 'mg/kg/jr'], ['dose', 'mg/kg/dose']] },
        { id: 'prises', label: 'Prises / jour', type: 'number', value: '2' },
        { id: 'concMg5', label: 'Suspension (mg/5mL)', type: 'number', value: '250' },
        { id: 'duree', label: 'Durée traitement (jours)', type: 'number', value: '7' },
        { id: 'maxDoseMg', label: 'Plafond / prise (mg)', type: 'number', value: '' },
        { id: 'maxDayMg', label: 'Plafond / jour (mg)', type: 'number', value: '' },
      ],
      run: (v) => {
        const res = computePediatricAbxDose({
          kg: getWeightKg(v),
          dose: v.dose,
          doseMode: v.doseMode,
          prises: v.prises,
          concMg5: v.concMg5,
          duree: v.duree,
          maxDoseMg: v.maxDoseMg,
          maxDayMg: v.maxDayMg,
        });
        updateCopyPreview('');
        if (!res.ok) return renderCalcResult([], [res.error], 'warn');
        const rows = [
          ['Dose quotidienne', `${Math.round(res.doseDay)} mg`],
          ['Dose par prise', `${round1(res.mlPer).toFixed(1)} mL (${Math.round(res.dosePer)} mg)`],
          ['Total mL traitement', `${round1(res.totalMl).toFixed(1)} mL`],
        ];
        if (res.capped) {
          rows.push(['Calcul brut non plafonné', `${Math.round(res.rawDosePer)} mg/prise · ${Math.round(res.rawDoseDay)} mg/jour`]);
        }
        return renderCalcResult(rows, res.notes, res.level);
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
  // 4. Horaire / Feuille de temps (préréglages nommés, sauvegarde dossier local)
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
  const tsSub = node('p', 'small muted', 'Créez un ou plusieurs préréglages nommés (équipes, titres imprimés et quarts par défaut) — enregistrés localement sur 2 semaines (lundi au samedi).');
  tsHeaderRow.append(tsHeading, tsSub);

  const tsPresetBar = node('div', 'tools-ts-preset-bar');
  tsPresetBar.id = 'tools-timesheet-preset-bar';
  const tsPresetChips = node('div', 'tools-ts-preset-chips');
  tsPresetChips.id = 'tools-timesheet-preset-chips';
  const tsPresetActions = node('div', 'tools-ts-preset-actions');
  const tsPresetNewBtn = node('button', 'secondary compact-btn', '+ Nouveau');
  tsPresetNewBtn.type = 'button';
  tsPresetNewBtn.id = 'tools-timesheet-preset-new';
  const tsPresetDupBtn = node('button', 'secondary compact-btn', 'Dupliquer');
  tsPresetDupBtn.type = 'button';
  tsPresetDupBtn.id = 'tools-timesheet-preset-duplicate';
  const tsPresetDeleteBtn = node('button', 'secondary compact-btn tools-ts-preset-delete', 'Supprimer');
  tsPresetDeleteBtn.type = 'button';
  tsPresetDeleteBtn.id = 'tools-timesheet-preset-delete';
  tsPresetDeleteBtn.hidden = true;
  tsPresetActions.append(tsPresetNewBtn, tsPresetDupBtn, tsPresetDeleteBtn);
  tsPresetBar.append(node('span', 'tools-ts-preset-label', 'Préréglages :'), tsPresetChips, tsPresetActions);

  const tsConfigBox = node('div', 'tools-requester-box');
  tsConfigBox.id = 'tools-timesheet-config';
  const tsPresetNameInput = labeledInput('tools-timesheet-preset-name', 'Nom du préréglage', { placeholder: 'ex. Équipe ATP, Pharmaciens, Été', maxLength: 80 });
  const tsPharmInput = labeledInput('tools-timesheet-pharmacy', 'Nom de la pharmacie', { placeholder: 'ex. Pharmacie Centrale', maxLength: 160 });
  const tsConfigTopGrid = node('div', 'tools-ts-config-grid');
  tsConfigTopGrid.append(tsPresetNameInput.wrap, tsPharmInput.wrap);
  const tsSheetTitleInput = labeledInput('tools-timesheet-sheet-title', 'Titre imprimé (facultatif)', { placeholder: 'Auto : Pharmacie – Horaire (Préréglage)', maxLength: 180 });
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
  tsConfigBox.append(tsConfigTopGrid, tsSheetTitleInput.wrap, tsEmpsInput.wrap, tsConfigActions);

  const tsControls = node('div', 'tools-timesheet-controls');
  tsControls.id = 'tools-timesheet-controls';
  const tsStartField = labeledInput('tools-timesheet-start', 'Premier lundi de la période', { type: 'date' });
  const tsCtrlActions = node('div', 'actions tools-ts-ctrl-actions');
  const tsGenerateBtn = node('button', 'secondary', 'Générer l’horaire (2 semaines)');
  tsGenerateBtn.type = 'button';
  tsGenerateBtn.id = 'tools-timesheet-generate';
  const tsCopyW1Btn = node('button', 'secondary', 'Copier sem. 1 → sem. 2');
  tsCopyW1Btn.type = 'button';
  tsCopyW1Btn.id = 'tools-timesheet-copy-w1';
  const tsSaveShiftsBtn = node('button', 'secondary', 'Enregistrer les quarts');
  tsSaveShiftsBtn.type = 'button';
  tsSaveShiftsBtn.id = 'tools-timesheet-save-shifts';
  const tsClearShiftsBtn = node('button', 'secondary', 'Vider les quarts');
  tsClearShiftsBtn.type = 'button';
  tsClearShiftsBtn.id = 'tools-timesheet-clear-shifts';
  const tsEditConfigBtn = node('button', 'secondary', 'Modifier la configuration');
  tsEditConfigBtn.type = 'button';
  tsEditConfigBtn.id = 'tools-timesheet-edit-config';
  const tsPrintBtn = node('button', 'primary', 'Imprimer');
  tsPrintBtn.type = 'button';
  tsPrintBtn.id = 'tools-timesheet-print';
  tsCtrlActions.append(tsGenerateBtn, tsCopyW1Btn, tsSaveShiftsBtn, tsClearShiftsBtn, tsEditConfigBtn, tsPrintBtn);
  tsControls.append(tsStartField.wrap, tsCtrlActions);

  const tsWeeksContainer = node('div', 'tools-timesheet-weeks');
  tsWeeksContainer.id = 'tools-timesheet-weeks';

  let tsEditingMode = 'edit';
  let tsDraftSourceShifts = { week1: [], week2: [] };
  let tsDeleteArmedId = '';
  let tsDeleteTimer = null;

  function getTimesheetPresets() {
    return Array.isArray(storeTools.timesheet.presets) ? storeTools.timesheet.presets : [];
  }

  function getActiveTimesheetPreset() {
    const presets = getTimesheetPresets();
    if (presets.length) {
      return presets.find((p) => p.id === storeTools.timesheet.activePresetId) || presets[0];
    }
    return {
      id: 'default',
      name: 'Horaire principal',
      pharmacyName: storeTools.timesheet.pharmacyName || '',
      sheetTitle: '',
      employees: Array.isArray(storeTools.timesheet.employees) ? [...storeTools.timesheet.employees] : [],
      defaultShifts: { week1: [], week2: [] },
    };
  }

  function createPresetId(name) {
    const base = String(name ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'horaire';
    const taken = new Set(getTimesheetPresets().map((p) => p.id));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base}-${n}`)) n += 1;
    return `${base}-${n}`;
  }

  function computeTimesheetHeading(preset) {
    const sheetTitle = String(preset?.sheetTitle ?? '').trim();
    if (sheetTitle) return sheetTitle;
    const pharmacyName = String(preset?.pharmacyName ?? '').trim();
    const presetName = String(preset?.name ?? '').trim();
    const hasCustomName = Boolean(presetName && presetName !== 'Horaire principal');
    if (pharmacyName) {
      if (hasCustomName) {
        return /horaire/i.test(presetName) ? `${pharmacyName} – ${presetName}` : `${pharmacyName} – Horaire (${presetName})`;
      }
      return `${pharmacyName} – Horaire`;
    }
    if (hasCustomName) return `Horaire – ${presetName}`;
    return 'Feuille de temps / Horaire';
  }

  function updateTimesheetTitle() {
    const active = getActiveTimesheetPreset();
    const preview = tsConfigBox.hidden
      ? active
      : {
        name: tsPresetNameInput.input.value.trim() || active.name,
        pharmacyName: tsPharmInput.input.value.trim(),
        sheetTitle: tsSheetTitleInput.input.value.trim(),
      };
    tsHeading.textContent = computeTimesheetHeading(preview);
  }

  function disarmDeletePreset() {
    if (tsDeleteTimer) {
      globalThis.clearTimeout?.(tsDeleteTimer);
      tsDeleteTimer = null;
    }
    tsDeleteArmedId = '';
    tsPresetDeleteBtn.textContent = 'Supprimer';
    tsPresetDeleteBtn.classList.remove('is-danger');
  }

  function applyTimesheetInputsFromPreset(preset) {
    tsPresetNameInput.input.value = preset.name || 'Horaire principal';
    tsPharmInput.input.value = preset.pharmacyName || '';
    tsSheetTitleInput.input.value = preset.sheetTitle || '';
    tsEmpsInput.input.value = Array.isArray(preset.employees) ? preset.employees.join('\n') : '';
    updateTimesheetTitle();
  }

  function remapDefaultShiftsForEmployees(prevEmployees, prevShifts, nextEmployees) {
    const buckets = new Map();
    const oldEmps = Array.isArray(prevEmployees) ? prevEmployees : [];
    const oldW1 = Array.isArray(prevShifts?.week1) ? prevShifts.week1 : [];
    const oldW2 = Array.isArray(prevShifts?.week2) ? prevShifts.week2 : [];
    for (let i = 0; i < oldEmps.length; i += 1) {
      const key = String(oldEmps[i] ?? '').trim().toLowerCase();
      if (!key) continue;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({
        w1: Array.isArray(oldW1[i]) ? [...oldW1[i]] : ['', '', '', '', '', ''],
        w2: Array.isArray(oldW2[i]) ? [...oldW2[i]] : ['', '', '', '', '', ''],
      });
    }
    const week1 = [];
    const week2 = [];
    for (let i = 0; i < nextEmployees.length; i += 1) {
      const key = String(nextEmployees[i] ?? '').trim().toLowerCase();
      const q = key ? buckets.get(key) : null;
      if (q && q.length) {
        const entry = q.shift();
        week1.push(entry.w1);
        week2.push(entry.w2);
      } else {
        week1.push(Array.isArray(oldW1[i]) && !oldEmps[i] ? [...oldW1[i]] : ['', '', '', '', '', '']);
        week2.push(Array.isArray(oldW2[i]) && !oldEmps[i] ? [...oldW2[i]] : ['', '', '', '', '', '']);
      }
    }
    return { week1, week2 };
  }

  function readLiveShiftsFromWeeks() {
    const tables = [...tsWeeksContainer.querySelectorAll('table')];
    const readTable = (table) => {
      const emps = [];
      const rows = [];
      if (!table) return { emps, rows };
      for (const tr of table.querySelectorAll('tbody tr')) {
        const empVal = tr.querySelector('.ts-emp-input')?.value?.trim() || '';
        const rowShifts = [...tr.querySelectorAll('.ts-shift-input')].slice(0, 6).map((inp) => inp.value.trim());
        while (rowShifts.length < 6) rowShifts.push('');
        emps.push(empVal);
        rows.push(rowShifts);
      }
      return { emps, rows };
    };
    const w1 = readTable(tables[0]);
    const w2 = readTable(tables[1]);
    return {
      employees: w1.emps.filter(Boolean).slice(0, 60),
      defaultShifts: { week1: w1.rows, week2: w2.rows },
    };
  }

  async function saveTimesheetStore(statusMsg, toastMsg) {
    if (typeof api !== 'function') return false;
    try {
      const reply = await api('pharmacy-tools-save', { timesheet: storeTools.timesheet });
      if (reply?.ok) {
        if (reply.tools?.timesheet) storeTools.timesheet = reply.tools.timesheet;
        tsStatus.textContent = statusMsg;
        if (toastMsg) onStatus(toastMsg);
        return true;
      }
    } catch {
      tsStatus.textContent = 'Impossible d’enregistrer la configuration.';
    }
    return false;
  }

  function renderPresetBar() {
    const presets = getTimesheetPresets();
    const active = getActiveTimesheetPreset();
    tsPresetChips.replaceChildren();
    if (!presets.length) {
      tsPresetChips.append(node('span', 'muted small', 'Aucun préréglage enregistré'));
    } else {
      for (const preset of presets) {
        const isActive = preset.id === active.id;
        const chip = node('button', `tools-ts-preset-chip${isActive ? ' is-active' : ''}`, preset.name);
        chip.type = 'button';
        chip.dataset.presetId = preset.id;
        chip.setAttribute('aria-pressed', String(isActive));
        chip.addEventListener('click', () => {
          void selectTimesheetPreset(preset.id);
        });
        tsPresetChips.append(chip);
      }
    }
    tsPresetDupBtn.hidden = presets.length === 0;
    tsPresetDeleteBtn.hidden = presets.length <= 1;
    if (tsDeleteArmedId && tsDeleteArmedId !== active.id) disarmDeletePreset();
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

  function buildWeekTable(mondayUtcMs, employees, weekShifts = [], weekIndex = 0) {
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
    for (let rowIdx = 0; rowIdx < employees.length; rowIdx += 1) {
      const emp = employees[rowIdx];
      const tr = document.createElement('tr');
      const nameTd = node('td', 'ts-emp-cell');
      const nameInp = document.createElement('input');
      nameInp.type = 'text';
      nameInp.className = 'ts-emp-input';
      nameInp.value = emp;
      nameInp.setAttribute('aria-label', 'Nom de l’employé');
      nameInp.addEventListener('input', () => {
        const otherTable = tsWeeksContainer.querySelectorAll('table')[weekIndex === 0 ? 1 : 0];
        const peer = otherTable?.querySelectorAll('tbody tr')?.[rowIdx]?.querySelector('.ts-emp-input');
        if (peer && peer.value !== nameInp.value) peer.value = nameInp.value;
      });
      nameTd.append(nameInp);
      tr.append(nameTd);
      const savedRow = Array.isArray(weekShifts[rowIdx]) ? weekShifts[rowIdx] : [];
      for (let i = 0; i < 6; i += 1) {
        const cellTd = document.createElement('td');
        const shiftInp = document.createElement('input');
        shiftInp.type = 'text';
        shiftInp.className = 'ts-shift-input';
        shiftInp.value = savedRow[i] || '';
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
    const active = getActiveTimesheetPreset();
    tsWeeksContainer.replaceChildren(
      buildWeekTable(nextMonday, emps, active.defaultShifts?.week1 || [], 0),
      buildWeekTable(nextMonday + 7 * 86_400_000, emps, active.defaultShifts?.week2 || [], 1),
    );
  }

  async function selectTimesheetPreset(presetId, { saveActive = true } = {}) {
    disarmDeletePreset();
    const presets = getTimesheetPresets();
    const target = presets.find((p) => p.id === presetId);
    if (!target) return;
    tsEditingMode = 'edit';
    storeTools.timesheet = {
      ...storeTools.timesheet,
      activePresetId: target.id,
      pharmacyName: target.pharmacyName,
      employees: [...target.employees],
    };
    applyTimesheetInputsFromPreset(target);
    renderPresetBar();
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
    const hasSavedShifts = Boolean(target.defaultShifts?.week1?.length || target.defaultShifts?.week2?.length);
    if (tsWeeksContainer.children.length || hasSavedShifts) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    tsStatus.textContent = `Préréglage « ${target.name} » sélectionné.`;
    if (saveActive) {
      await saveTimesheetStore(`Préréglage « ${target.name} » actif.`);
    }
  }

  tsStartField.input.addEventListener('change', generateTimesheetWeeks);
  tsGenerateBtn.addEventListener('click', generateTimesheetWeeks);
  for (const field of [tsPresetNameInput.input, tsPharmInput.input, tsSheetTitleInput.input]) {
    field.addEventListener('input', updateTimesheetTitle);
  }

  tsPresetNewBtn.addEventListener('click', () => {
    disarmDeletePreset();
    const active = getActiveTimesheetPreset();
    const pharm = getPharmacy() || {};
    tsEditingMode = 'new';
    tsDraftSourceShifts = { week1: [], week2: [] };
    tsPresetNameInput.input.value = '';
    tsPharmInput.input.value = active.pharmacyName || pharm.name || '';
    tsSheetTitleInput.input.value = '';
    tsEmpsInput.input.value = '';
    tsConfigBox.hidden = false;
    tsControls.hidden = true;
    updateTimesheetTitle();
    tsPresetNameInput.input.focus();
  });

  tsPresetDupBtn.addEventListener('click', () => {
    disarmDeletePreset();
    const active = getActiveTimesheetPreset();
    tsEditingMode = 'duplicate';
    tsDraftSourceShifts = tsWeeksContainer.children.length
      ? readLiveShiftsFromWeeks().defaultShifts
      : {
        week1: (active.defaultShifts?.week1 || []).map((r) => [...r]),
        week2: (active.defaultShifts?.week2 || []).map((r) => [...r]),
      };
    tsPresetNameInput.input.value = `${active.name} (copie)`.slice(0, 80);
    tsPharmInput.input.value = active.pharmacyName || '';
    tsSheetTitleInput.input.value = active.sheetTitle || '';
    tsEmpsInput.input.value = (active.employees || []).join('\n');
    tsConfigBox.hidden = false;
    tsControls.hidden = true;
    updateTimesheetTitle();
    tsPresetNameInput.input.focus();
  });

  tsPresetDeleteBtn.addEventListener('click', async () => {
    const presets = getTimesheetPresets();
    if (presets.length <= 1) return;
    const active = getActiveTimesheetPreset();
    if (tsDeleteArmedId !== active.id) {
      tsDeleteArmedId = active.id;
      tsPresetDeleteBtn.textContent = 'Confirmer suppression';
      tsPresetDeleteBtn.classList.add('is-danger');
      tsDeleteTimer = globalThis.setTimeout?.(disarmDeletePreset, 5000);
      return;
    }
    disarmDeletePreset();
    const remaining = presets.filter((p) => p.id !== active.id);
    const nextActive = remaining[0];
    storeTools.timesheet = {
      pharmacyName: nextActive.pharmacyName,
      employees: [...nextActive.employees],
      activePresetId: nextActive.id,
      presets: remaining,
    };
    applyTimesheetInputsFromPreset(nextActive);
    renderPresetBar();
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
    if (tsWeeksContainer.children.length || nextActive.defaultShifts?.week1?.length) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    await saveTimesheetStore(`Préréglage « ${active.name} » supprimé.`, 'Préréglage supprimé.');
  });

  tsCopyW1Btn.addEventListener('click', () => {
    if (!tsWeeksContainer.children.length) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    const tables = tsWeeksContainer.querySelectorAll('table');
    if (tables.length < 2) return;
    const w1Rows = [...tables[0].querySelectorAll('tbody tr')];
    const w2Rows = [...tables[1].querySelectorAll('tbody tr')];
    for (let i = 0; i < Math.min(w1Rows.length, w2Rows.length); i += 1) {
      const src = [...w1Rows[i].querySelectorAll('.ts-shift-input')];
      const dst = [...w2Rows[i].querySelectorAll('.ts-shift-input')];
      for (let d = 0; d < Math.min(src.length, dst.length); d += 1) {
        dst[d].value = src[d].value;
      }
    }
    tsStatus.textContent = 'Semaine 1 copiée vers la semaine 2.';
  });

  tsClearShiftsBtn.addEventListener('click', () => {
    for (const inp of tsWeeksContainer.querySelectorAll('.ts-shift-input')) {
      inp.value = '';
    }
    tsStatus.textContent = 'Quarts vidés dans la grille.';
  });

  tsSaveShiftsBtn.addEventListener('click', async () => {
    if (!tsWeeksContainer.children.length) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    const live = readLiveShiftsFromWeeks();
    const presets = [...getTimesheetPresets()];
    let active = getActiveTimesheetPreset();
    if (!presets.length) {
      active = {
        id: 'default',
        name: tsPresetNameInput.input.value.trim() || 'Horaire principal',
        pharmacyName: tsPharmInput.input.value.trim(),
        sheetTitle: tsSheetTitleInput.input.value.trim(),
        employees: live.employees,
        defaultShifts: live.defaultShifts,
      };
      presets.push(active);
    } else {
      const idx = presets.findIndex((p) => p.id === active.id);
      const nextEmps = live.employees.length ? live.employees : active.employees;
      const updated = { ...active, employees: nextEmps, defaultShifts: live.defaultShifts };
      if (idx >= 0) presets[idx] = updated;
      else presets.push(updated);
      active = updated;
    }
    storeTools.timesheet = {
      pharmacyName: active.pharmacyName,
      employees: [...active.employees],
      activePresetId: active.id,
      presets,
    };
    tsEmpsInput.input.value = active.employees.join('\n');
    renderPresetBar();
    await saveTimesheetStore(`Quarts par défaut enregistrés pour « ${active.name} ».`, 'Quarts par défaut enregistrés.');
  });

  tsSaveBtn.addEventListener('click', async () => {
    disarmDeletePreset();
    const presets = [...getTimesheetPresets()];
    const active = getActiveTimesheetPreset();
    const pharmacyName = tsPharmInput.input.value.trim();
    const sheetTitle = tsSheetTitleInput.input.value.trim();
    const employees = tsEmpsInput.input.value.split('\n').map((n) => n.trim()).filter(Boolean).slice(0, 60);
    const fallbackName = tsEditingMode === 'new' ? `Horaire ${presets.length + 1}` : (active.name || 'Horaire principal');
    const name = tsPresetNameInput.input.value.trim() || fallbackName;

    let savedPreset;
    if (tsEditingMode === 'new' || tsEditingMode === 'duplicate' || !presets.length) {
      const id = tsEditingMode === 'edit' && !presets.length ? 'default' : createPresetId(name);
      const defaultShifts = tsEditingMode === 'duplicate'
        ? remapDefaultShiftsForEmployees(active.employees, tsDraftSourceShifts, employees)
        : { week1: [], week2: [] };
      savedPreset = { id, name, pharmacyName, sheetTitle, employees, defaultShifts };
      presets.push(savedPreset);
    } else {
      const sourceShifts = tsWeeksContainer.children.length
        ? readLiveShiftsFromWeeks().defaultShifts
        : (active.defaultShifts || { week1: [], week2: [] });
      const remapped = remapDefaultShiftsForEmployees(active.employees, sourceShifts, employees);
      savedPreset = { ...active, name, pharmacyName, sheetTitle, employees, defaultShifts: remapped };
      const idx = presets.findIndex((p) => p.id === active.id);
      if (idx >= 0) presets[idx] = savedPreset;
      else presets.push(savedPreset);
    }

    tsEditingMode = 'edit';
    tsDraftSourceShifts = { week1: [], week2: [] };
    storeTools.timesheet = {
      pharmacyName: savedPreset.pharmacyName,
      employees: [...savedPreset.employees],
      activePresetId: savedPreset.id,
      presets,
    };
    applyTimesheetInputsFromPreset(savedPreset);
    renderPresetBar();
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
    if (tsStartField.input.value || tsWeeksContainer.children.length) {
      if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
      generateTimesheetWeeks();
    }
    await saveTimesheetStore(`Préréglage « ${savedPreset.name} » enregistré dans le dossier de la pharmacie.`, 'Configuration d’horaire enregistrée.');
  });

  tsSkipBtn.addEventListener('click', () => {
    disarmDeletePreset();
    tsEditingMode = 'edit';
    tsDraftSourceShifts = { week1: [], week2: [] };
    applyTimesheetInputsFromPreset(getActiveTimesheetPreset());
    tsConfigBox.hidden = true;
    tsControls.hidden = false;
  });

  tsEditConfigBtn.addEventListener('click', () => {
    disarmDeletePreset();
    tsEditingMode = 'edit';
    applyTimesheetInputsFromPreset(getActiveTimesheetPreset());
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

  renderPresetBar();
  tsCard.append(tsHeaderRow, tsPresetBar, tsConfigBox, tsControls, tsWeeksContainer);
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
      const rawTs = tools.timesheet || {};
      const presets = Array.isArray(rawTs.presets) ? rawTs.presets.map((p) => ({
        id: String(p.id || ''),
        name: String(p.name || ''),
        pharmacyName: String(p.pharmacyName || ''),
        sheetTitle: String(p.sheetTitle || ''),
        employees: Array.isArray(p.employees) ? [...p.employees] : [],
        defaultShifts: {
          week1: Array.isArray(p.defaultShifts?.week1) ? p.defaultShifts.week1.map((r) => [...r]) : [],
          week2: Array.isArray(p.defaultShifts?.week2) ? p.defaultShifts.week2.map((r) => [...r]) : [],
        },
      })) : [];
      if (!presets.length && (rawTs.pharmacyName || (Array.isArray(rawTs.employees) && rawTs.employees.length))) {
        presets.push({
          id: 'default',
          name: 'Horaire principal',
          pharmacyName: String(rawTs.pharmacyName || pharm.name || ''),
          sheetTitle: '',
          employees: Array.isArray(rawTs.employees) ? [...rawTs.employees] : [],
          defaultShifts: { week1: [], week2: [] },
        });
      }
      const activePreset = presets.find((p) => p.id === rawTs.activePresetId) || presets[0] || null;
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
          pharmacyName: activePreset?.pharmacyName || rawTs.pharmacyName || pharm.name || '',
          employees: activePreset ? [...activePreset.employees] : (Array.isArray(rawTs.employees) ? [...rawTs.employees] : []),
          activePresetId: activePreset?.id || '',
          presets,
        },
        posterLabel: String(tools.posterLabel ?? ''),
      };
      applyRequesterToInputs(storeTools.transferRequester);
      lastSavedRequesterJson = JSON.stringify(storeTools.transferRequester);

      disarmDeletePreset();
      tsEditingMode = 'edit';
      tsDraftSourceShifts = { week1: [], week2: [] };
      const initialPreset = getActiveTimesheetPreset();
      applyTimesheetInputsFromPreset(initialPreset);
      renderPresetBar();
      const hasTsConfig = Boolean(presets.length || storeTools.timesheet.pharmacyName || storeTools.timesheet.employees.length);
      tsConfigBox.hidden = hasTsConfig;
      tsControls.hidden = !hasTsConfig;
      if (hasTsConfig && (initialPreset.defaultShifts?.week1?.length || initialPreset.defaultShifts?.week2?.length)) {
        if (!tsStartField.input.value) tsStartField.input.value = todayLocalYmd();
        generateTimesheetWeeks();
      }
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
        timesheet: { pharmacyName: '', employees: [], activePresetId: '', presets: [] },
        posterLabel: '',
      };
      lastSavedRequesterJson = '';
      disarmDeletePreset();
      tsEditingMode = 'edit';
      tsDraftSourceShifts = { week1: [], week2: [] };
      applyRequesterToInputs(storeTools.transferRequester);
      tsPresetNameInput.input.value = 'Horaire principal';
      tsPharmInput.input.value = '';
      tsSheetTitleInput.input.value = '';
      tsEmpsInput.input.value = '';
      renderPresetBar();
      updateTimesheetTitle();
      tsWeeksContainer.replaceChildren();
      dpOutput.replaceChildren();
      transferStatus.textContent = '';
      tsStatus.textContent = '';
    },
  };
}
