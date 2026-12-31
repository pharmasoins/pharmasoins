// Dashboard "Autres outils" tab: transfer form, 35-period blister-pack calendar (Dispill),
// 2-week team schedule, doctor notices, and laboratory requisitions — backed by local pharmacy storage.
// Strictly DOM-safe (pure createElement/textContent, zero third-party requests, zero client cookies).

import { mountClinicalDocsInline } from '/clinical-docs-view.js?v=20261231-cdoc2';

const DAYS_FR = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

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
  const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

  let activeSubTab = 'transfer';
  let loadedFromStore = false;
  let storeTools = {
    transferRequester: {
      pharmacyName: '', address: '', phone: '', fax: '', pharmacistName: '', licenseNumber: '', pharmacists: [],
    },
    timesheet: { pharmacyName: '', employees: [], activePresetId: '', presets: [] },
    posterLabel: '',
  };
  let savedPharmacists = [];
  let lastSavedRequesterJson = '';

  const root = node('div', 'dashboard-card tools-workspace');
  const headerBar = node('div', 'dashboard-topbar tools-header-bar');
  const headText = node('div');
  const titleEl = node('h2', '', 'Autres outils');
  titleEl.id = 'tools-panel-title';
  const subEl = node('p', 'muted small tools-panel-subtitle', 'Transfert, avis médecin, analyse de sang, calendrier pilulier et horaire — conservés dans votre dossier local.');
  subEl.id = 'tools-panel-subtitle';
  headText.append(titleEl, subEl);
  headerBar.append(headText);

  const subTabs = node('div', 'tools-subtabs');
  subTabs.id = 'tools-subtabs';
  subTabs.setAttribute('role', 'tablist');
  subTabs.setAttribute('aria-label', 'Catégories d’autres outils');

  const SUBTAB_DEFS = [
    ['transfer', 'Transfert'],
    ['doctor', 'Avis médecin'],
    ['lab', 'Analyse de sang'],
    ['dispill', 'Calendrier pilulier (Dispill)'],
    ['timesheet', 'Horaire d’équipe'],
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
  function isToolsEn() {
    return globalThis.document?.documentElement?.dataset?.siteLang === 'en';
  }
  const reqToggleBtn = node('button', 'secondary compact-btn', isToolsEn() ? 'Hide details' : 'Masquer coordonnées');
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
  const trPharmacistSelect = labeledInput('tools-transfer-pharmacist-select', 'Pharmacien enregistré', {
    tag: 'select',
    fieldClass: 'tools-transfer-pharmacist-picker',
    options: [['', '— Choisir —']],
  });
  const trPharmacist = labeledInput('tools-transfer-pharmacist', 'Pharmacien en service', {
    placeholder: 'Nom du pharmacien',
    maxLength: 120,
    fieldClass: 'tools-transfer-pharmacist-name',
  });
  const trLicense = labeledInput('tools-transfer-license', '# Licence', { placeholder: '_____', maxLength: 40, fieldClass: 'tools-tiny-inline-field' });
  const trPharmSaveBtn = node('button', 'secondary compact-btn', '+ Enregistrer');
  trPharmSaveBtn.type = 'button';
  trPharmSaveBtn.id = 'tools-transfer-pharmacist-save';
  const trPharmRemoveBtn = node('button', 'ghost compact-btn', 'Retirer');
  trPharmRemoveBtn.type = 'button';
  trPharmRemoveBtn.id = 'tools-transfer-pharmacist-remove';
  trPharmRemoveBtn.hidden = true;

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
    const en = isToolsEn();
    const parts = [
      trPharmName.input.value.trim(),
      trPharmPhone.input.value.trim() && `${en ? 'Tel.' : 'Tél.'} ${trPharmPhone.input.value.trim()}`,
      trPharmFax.input.value.trim() && `Fax ${trPharmFax.input.value.trim()}`,
    ].filter(Boolean);
    requesterSummary.textContent = parts.length ? parts.join(' · ') : (en ? 'Not configured (local folder)' : 'Non configurée (dossier local)');
  }

  reqToggleBtn.addEventListener('click', () => {
    const nextHidden = !reqFieldsWrap.hidden;
    reqFieldsWrap.hidden = nextHidden;
    reqToggleBtn.setAttribute('aria-expanded', String(!nextHidden));
    const en = isToolsEn();
    reqToggleBtn.textContent = nextHidden
      ? (en ? 'Edit details' : 'Modifier coordonnées')
      : (en ? 'Hide details' : 'Masquer coordonnées');
  });

  function normalizeSavedPharmacistList(raw) {
    if (!Array.isArray(raw)) return [];
    const byName = new Map();
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const name = String(item.name ?? item.pharmacistName ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (!name) continue;
      const key = name.toLowerCase();
      const prev = byName.get(key);
      const id = String(item.id ?? prev?.id ?? '').trim().slice(0, 48) || `ph-${byName.size + 1}-${Date.now().toString(36)}`;
      byName.delete(key);
      byName.set(key, {
        id,
        name,
        licenseNumber: String(item.licenseNumber ?? '').trim().replace(/\s+/g, ' ').slice(0, 40),
      });
      if (byName.size >= 40) break;
    }
    return [...byName.values()];
  }

  function renderSavedPharmacistOptions(selectedId = '') {
    const sel = trPharmacistSelect.input;
    const opts = [];
    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent = savedPharmacists.length
      ? (isToolsEn() ? '— Select —' : '— Choisir —')
      : (isToolsEn() ? '— None saved —' : '— Aucun enregistré —');
    opts.push(placeholderOpt);
    for (const ph of savedPharmacists) {
      const opt = document.createElement('option');
      opt.value = ph.id;
      opt.textContent = ph.licenseNumber ? `${ph.name} (${ph.licenseNumber})` : ph.name;
      opts.push(opt);
    }
    sel.replaceChildren(...opts);
    const hasSelected = Boolean(selectedId && savedPharmacists.some((ph) => ph.id === selectedId));
    sel.value = hasSelected ? selectedId : '';
    trPharmRemoveBtn.hidden = !hasSelected;
  }

  function syncPharmacistSelectFromInputs() {
    const typedName = trPharmacist.input.value.trim().toLowerCase();
    const typedLic = trLicense.input.value.trim();
    const match = typedName
      ? savedPharmacists.find((ph) => ph.name.toLowerCase() === typedName && (!typedLic || !ph.licenseNumber || ph.licenseNumber === typedLic))
      : null;
    trPharmacistSelect.input.value = match ? match.id : '';
    trPharmRemoveBtn.hidden = !match;
  }

  function readRequesterFromInputs() {
    return {
      pharmacyName: trPharmName.input.value.trim(),
      address: trPharmAddr.input.value.trim(),
      phone: trPharmPhone.input.value.trim(),
      fax: trPharmFax.input.value.trim(),
      pharmacistName: trPharmacist.input.value.trim(),
      licenseNumber: trLicense.input.value.trim(),
      pharmacists: savedPharmacists.map((ph) => ({ ...ph })),
    };
  }

  let requesterDirty = false;
  function applyRequesterToInputs(reqObj, { preserveUserInput = false } = {}) {
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const setField = (inputEl, val) => {
      if (preserveUserInput && (requesterDirty || active === inputEl)) return;
      inputEl.value = val || '';
    };
    setField(trPharmName.input, reqObj.pharmacyName);
    setField(trPharmAddr.input, reqObj.address);
    setField(trPharmPhone.input, reqObj.phone);
    setField(trPharmFax.input, reqObj.fax);
    setField(trPharmacist.input, reqObj.pharmacistName);
    setField(trLicense.input, reqObj.licenseNumber);
    if (!preserveUserInput || !savedPharmacists.length) {
      savedPharmacists = normalizeSavedPharmacistList(reqObj.pharmacists);
    } else if (Array.isArray(reqObj.pharmacists) && reqObj.pharmacists.length) {
      const byId = new Map(savedPharmacists.map((ph) => [ph.id, ph]));
      for (const ph of normalizeSavedPharmacistList(reqObj.pharmacists)) {
        if (!byId.has(ph.id)) byId.set(ph.id, ph);
      }
      savedPharmacists = [...byId.values()];
    }
    const matched = trPharmacist.input.value.trim()
      ? savedPharmacists.find((ph) => ph.name.toLowerCase() === trPharmacist.input.value.trim().toLowerCase())
      : null;
    renderSavedPharmacistOptions(matched?.id || '');
    updateRequesterSummary();
  }

  async function persistRequester({ announce = false, statusMessage = '' } = {}) {
    trPharmPhone.input.value = formatPhoneDash(trPharmPhone.input.value);
    trPharmFax.input.value = formatPhoneDash(trPharmFax.input.value);
    updateRequesterSummary();
    if (typeof api !== 'function') return false;
    const next = readRequesterFromInputs();
    const serialized = JSON.stringify(next);
    if (!announce && serialized === lastSavedRequesterJson) return true;
    try {
      const reply = await api('pharmacy-tools-save', { transferRequester: next });
      if (reply?.ok) {
        requesterDirty = false;
        savedPharmacists = normalizeSavedPharmacistList(reply.tools?.transferRequester?.pharmacists ?? next.pharmacists);
        storeTools.transferRequester = { ...next, pharmacists: savedPharmacists.map((ph) => ({ ...ph })) };
        lastSavedRequesterJson = JSON.stringify(storeTools.transferRequester);
        syncPharmacistSelectFromInputs();
        transferStatus.textContent = statusMessage || (announce ? 'Coordonnées enregistrées dans le dossier de la pharmacie.' : 'Enregistré dans le dossier local.');
        if (announce) onStatus(statusMessage || 'Coordonnées de transfert enregistrées.');
        return true;
      }
    } catch {
      if (announce) transferStatus.textContent = 'Impossible d’enregistrer les coordonnées.';
    }
    return false;
  }

  for (const field of [trPharmName.input, trPharmAddr.input, trPharmPhone.input, trPharmFax.input]) {
    field.addEventListener('input', () => {
      requesterDirty = true;
      updateRequesterSummary();
    });
    field.addEventListener('blur', () => { void persistRequester({ announce: false }); });
  }
  for (const field of [trPharmacist.input, trLicense.input]) {
    field.addEventListener('input', () => {
      requesterDirty = true;
      updateRequesterSummary();
      syncPharmacistSelectFromInputs();
    });
    field.addEventListener('blur', () => { void persistRequester({ announce: false }); });
  }
  trPharmacistSelect.input.addEventListener('change', () => {
    const selectedId = trPharmacistSelect.input.value;
    const chosen = savedPharmacists.find((ph) => ph.id === selectedId) ?? null;
    if (chosen) {
      trPharmacist.input.value = chosen.name;
      trLicense.input.value = chosen.licenseNumber || '';
      trPharmRemoveBtn.hidden = false;
      updateRequesterSummary();
      void persistRequester({ announce: false, statusMessage: `Pharmacien en service : ${chosen.name}.` });
    } else {
      trPharmRemoveBtn.hidden = true;
    }
  });
  trPharmSaveBtn.addEventListener('click', () => {
    const name = trPharmacist.input.value.trim().replace(/\s+/g, ' ');
    const licenseNumber = trLicense.input.value.trim();
    if (!name) {
      transferStatus.textContent = 'Indiquez le nom du pharmacien à enregistrer.';
      trPharmacist.input.focus();
      return;
    }
    const existingIdx = savedPharmacists.findIndex((ph) => ph.name.toLowerCase() === name.toLowerCase());
    const id = existingIdx >= 0
      ? savedPharmacists[existingIdx].id
      : `ph-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const entry = { id, name, licenseNumber };
    if (existingIdx >= 0) savedPharmacists[existingIdx] = entry;
    else savedPharmacists = [...savedPharmacists.slice(-39), entry];
    renderSavedPharmacistOptions(id);
    void persistRequester({ announce: true, statusMessage: `Pharmacien enregistré : ${name}.` });
  });
  trPharmRemoveBtn.addEventListener('click', () => {
    const selectedId = trPharmacistSelect.input.value;
    const chosen = savedPharmacists.find((ph) => ph.id === selectedId);
    if (!chosen) return;
    savedPharmacists = savedPharmacists.filter((ph) => ph.id !== selectedId);
    renderSavedPharmacistOptions('');
    void persistRequester({ announce: true, statusMessage: `Pharmacien retiré de la liste : ${chosen.name}.` });
  });
  saveReqBtn.addEventListener('click', () => { void persistRequester({ announce: true }); });
  updateRequesterSummary();
  renderSavedPharmacistOptions('');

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
  const pharmActions = node('div', 'tools-transfer-pharmacist-actions');
  pharmActions.append(trPharmSaveBtn, trPharmRemoveBtn);
  signerGroup.append(trPharmacistSelect.wrap, trPharmacist.wrap, trLicense.wrap, pharmActions);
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
      trMaster.checked ? 'Joindre le dossier maître : Oui' : '',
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
  // 2. Calendrier pilulier (Dispill) — 35 périodes
  // ---------------------------------------------------------------------------
  const dispillPane = node('section', 'tools-pane');
  dispillPane.id = 'tools-pane-dispill';
  dispillPane.setAttribute('role', 'tabpanel');
  dispillPane.setAttribute('aria-labelledby', 'tools-tab-dispill');
  dispillPane.hidden = true;

  const dispillCard = node('div', 'tools-card');
  const dpSub = node('p', 'small muted', 'Complétez les champs (ou laissez la date vide pour un gabarit vierge de 35 lignes), puis générez et imprimez.');
  dispillCard.append(
    node('h3', '', 'Calendrier pilulier (Dispill)'),
    dpSub,
  );
  const dpPatient = labeledInput('tools-dispill-patient', 'Patient', { maxLength: 140, placeholder: 'Nom, prénom' });
  const dpStart = labeledInput('tools-dispill-start', 'Date de début (facultatif)', { type: 'date' });
  const dpGrid = node('div', 'two-columns');
  dpGrid.append(dpPatient.wrap, dpStart.wrap);

  const dpFreqSet = node('fieldset', 'tools-fieldset');
  const dpFreqLegend = node('legend', '', 'Fréquence');
  dpFreqSet.append(dpFreqLegend);
  const dpFreqWrap = node('div', 'tools-radio-row');
  const dpFreqLabels = [];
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
    const span = node('span', '', labelTxt);
    dpFreqLabels.push({ days, span });
    lbl.append(r, span);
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
    const dispillCols = isToolsEn()
      ? ['Start', 'End', 'Prepared by', 'Checked by', 'Change']
      : ['Début', 'Fin', 'Préparé par', 'Vérification', 'Changement'];
    for (const col of dispillCols) htr.append(node('th', '', col));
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
  // 3. Horaire / Feuille de temps (préréglages nommés, sauvegarde dossier local)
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
  const tsSub = node('p', 'small muted', 'Créez un ou plusieurs modèles d’horaire enregistrés (équipes, titres imprimés et quarts par défaut) — conservés localement pendant 2 semaines (lundi au samedi).');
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
    const en = isToolsEn();
    const sheetTitle = String(preset?.sheetTitle ?? '').trim();
    if (sheetTitle) return sheetTitle;
    const pharmacyName = String(preset?.pharmacyName ?? '').trim();
    const presetName = String(preset?.name ?? '').trim();
    const hasCustomName = Boolean(presetName && presetName !== 'Horaire principal');
    const word = en ? 'Team shifts' : 'Horaire d’équipe';
    if (pharmacyName) {
      if (hasCustomName) {
        return /horaire|shift|schedule/i.test(presetName) ? `${pharmacyName} – ${presetName}` : `${pharmacyName} – ${word} (${presetName})`;
      }
      return `${pharmacyName} – ${word}`;
    }
    if (hasCustomName) return `${word} – ${presetName}`;
    return en ? 'Team shifts / Schedule' : 'Feuille de temps / Horaire d’équipe';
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
      tsPresetChips.append(node('span', 'muted small', isToolsEn() ? 'No saved presets' : 'Aucun préréglage enregistré'));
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

  // ---------------------------------------------------------------------------
  // 4. Clinical outbound documents reused inline: Avis médecin + Requête labo
  // ---------------------------------------------------------------------------
  const clinicalInlineOptions = {
    getPharmacy,
    getPharmacist: typeof options.getPharmacist === 'function' ? options.getPharmacist : () => ({ name: '', license: '' }),
    invokeDocAi: typeof options.invokeDocAi === 'function' ? options.invokeDocAi : undefined,
    onLogCommunication: typeof options.onLogCommunication === 'function' ? options.onLogCommunication : undefined,
    onShareToTeam: typeof options.onShareToTeam === 'function' ? options.onShareToTeam : undefined,
    onAttachDoc: typeof options.onAttachDoc === 'function' ? options.onAttachDoc : undefined,
    onClinicalDocsChanged: typeof options.onClinicalDocsChanged === 'function' ? options.onClinicalDocsChanged : undefined,
    getLinkableRecords: typeof options.getLinkableRecords === 'function' ? options.getLinkableRecords : undefined,
    getRecordContext: typeof options.getRecordContext === 'function' ? options.getRecordContext : undefined,
    onStatus,
  };

  const doctorPane = node('section', 'tools-pane');
  doctorPane.id = 'tools-pane-doctor';
  doctorPane.setAttribute('role', 'tabpanel');
  doctorPane.setAttribute('aria-labelledby', 'tools-tab-doctor');
  const doctorCard = node('div', 'tools-card');
  const doctorInlineHost = node('div', 'cdoc-inline-host');
  doctorInlineHost.id = 'tools-doctor-inline';
  doctorCard.append(doctorInlineHost);
  doctorPane.append(doctorCard);

  const labPane = node('section', 'tools-pane');
  labPane.id = 'tools-pane-lab';
  labPane.setAttribute('role', 'tabpanel');
  labPane.setAttribute('aria-labelledby', 'tools-tab-lab');
  const labCard = node('div', 'tools-card');
  const labInlineHost = node('div', 'cdoc-inline-host');
  labInlineHost.id = 'tools-lab-inline';
  labCard.append(labInlineHost);
  labPane.append(labCard);

  const doctorInlineController = mountClinicalDocsInline(doctorInlineHost, { ...clinicalInlineOptions, kind: 'doctor' });
  const labInlineController = mountClinicalDocsInline(labInlineHost, { ...clinicalInlineOptions, kind: 'lab' });

  paneMap.set('transfer', transferPane);
  paneMap.set('dispill', dispillPane);
  paneMap.set('timesheet', timesheetPane);
  paneMap.set('doctor', doctorPane);
  paneMap.set('lab', labPane);

  root.append(headerBar, subTabs, transferPane, doctorPane, labPane, dispillPane, timesheetPane);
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
          pharmacists: normalizeSavedPharmacistList(tools.transferRequester?.pharmacists),
        },
        timesheet: {
          pharmacyName: activePreset?.pharmacyName || rawTs.pharmacyName || pharm.name || '',
          employees: activePreset ? [...activePreset.employees] : (Array.isArray(rawTs.employees) ? [...rawTs.employees] : []),
          activePresetId: activePreset?.id || '',
          presets,
        },
        posterLabel: String(tools.posterLabel ?? ''),
      };
      applyRequesterToInputs(storeTools.transferRequester, { preserveUserInput: true });
      lastSavedRequesterJson = JSON.stringify(readRequesterFromInputs());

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

  function applyToolsLang() {
    const en = isToolsEn();
    const set = (el, txt) => { if (el) el.textContent = txt; };
    set(subEl, en
      ? 'Transfer, doctor notice, blood work, blister calendar, and team schedule — kept in your local pharmacy folder.'
      : 'Transfert, avis médecin, analyse de sang, calendrier pilulier et horaire — conservés dans votre dossier local.');
    set(tabBtnMap.get('transfer'), en ? 'Transfer' : 'Transfert');
    set(tabBtnMap.get('doctor'), en ? 'Doctor notice' : 'Avis médecin');
    set(tabBtnMap.get('lab'), en ? 'Blood work' : 'Analyse de sang');
    set(tabBtnMap.get('dispill'), en ? 'Blister calendar (Dispill)' : 'Calendrier pilulier (Dispill)');
    set(tabBtnMap.get('timesheet'), en ? 'Team schedule' : 'Horaire d’équipe');
    doctorInlineController?.applyLang?.();
    labInlineController?.applyLang?.();
    const tHeading = transferTopbar.querySelector('h3');
    set(tHeading, en ? 'Transfer request form' : 'Formulaire de demande de transfert');
    reqToggleBtn.textContent = reqFieldsWrap.hidden
      ? (en ? 'Edit details' : 'Modifier coordonnées')
      : (en ? 'Hide details' : 'Masquer coordonnées');
    set(requesterHeadInfo.querySelector('strong'), en ? 'Requesting pharmacy' : 'Pharmacie requérante');
    set(trPharmName.label, en ? 'Name' : 'Nom');
    set(trPharmAddr.label, en ? 'Address' : 'Adresse');
    set(trPharmPhone.label, en ? 'Phone' : 'Téléphone');
    set(trPharmFax.label, en ? 'Fax' : 'Télécopieur');
    set(trLicense.label, en ? '# License' : '# Licence');
    set(trDdn.label, en ? 'DOB' : 'DDN');
    trDdn.input.placeholder = en ? 'YYYY-MM-DD' : 'AAAA-MM-JJ';
    trPatient.input.placeholder = en ? 'Last, First' : 'Nom, prénom';
    set(trAtp.label, en ? 'Tech' : 'ATP');
    const cTitle = contactGroup.querySelector('.tools-transfer-group-title');
    set(cTitle, en ? 'Pharmacy to contact' : 'Pharmacie à contacter');
    set(trContactPhone.label, en ? 'Phone' : 'Téléphone');
    set(trContactFax.label, en ? 'Fax' : 'Télécopieur');
    set(consentLabel.querySelector('span'), en ? 'Patient consent obtained' : 'Consentement obtenu du patient');
    set(urgencyGroup.querySelector('.tools-transfer-inline-label'), en ? 'Priority:' : 'Priorité :');
    set(document.querySelector('#tools-transfer-urgency-hour')?.nextElementSibling, en ? 'Next hour' : 'Prochaine heure');
    set(document.querySelector('#tools-transfer-urgency-nonurgent')?.nextElementSibling, en ? 'Non-urgent' : 'Non-urgent');
    set(typeBar.querySelector('.tools-transfer-inline-label'), en ? 'To transfer:' : 'À transférer :');
    set(definitifLine.querySelector('span'), en ? 'Definitive (complete)' : 'Définitif (complet)');
    set(completLine.querySelector('span'), en ? 'Complete (selected Rx)' : 'Complet (certains Rx)');
    set(partielLine.querySelector('span'), en ? 'Partial' : 'Partiel');
    set(trPartielMeds.label, en ? 'Medications (partial)' : 'Médicaments (partiel)');
    set(trCompletMeds.label, en ? 'Medications (complete)' : 'Médicaments (complet)');
    const noteChipTexts = en
      ? ['+ Profile & allergies', '+ Last fill date', '+ Blister pack / Dispill']
      : ['+ Profil & allergies', '+ Date dernier service', '+ Pilulier / Dispill'];
    noteChips.querySelectorAll('button.tools-quick-chip').forEach((btn, idx) => {
      if (noteChipTexts[idx]) btn.textContent = noteChipTexts[idx];
    });
    set(trInsuranceLbl.querySelector('span'), en ? 'Insurance' : 'Assurances');
    set(trMasterLbl.querySelector('span'), en ? 'Attach master profile' : 'Joindre dossier maître');
    set(trNotes.label, en ? 'Important notes' : 'Notes importantes');
    set(trContinuity.label, en ? 'Special notes (requesting pharmacy)' : 'Notes particulières (pharmacie requérante)');
    const dpTitle = dispillPane.querySelector('h3');
    set(dpTitle, en ? 'Blister-pack calendar (Dispill)' : 'Calendrier pilulier (Dispill)');
    set(dpSub, en
      ? 'Fill in the fields (or leave the date blank for a 35-row blank template), then generate and print.'
      : 'Complétez les champs (ou laissez la date vide pour un gabarit vierge de 35 lignes), puis générez et imprimez.');
    dpPatient.input.placeholder = en ? 'Last, First' : 'Nom, prénom';
    set(dpStart.label, en ? 'Start date (optional)' : 'Date de début (facultatif)');
    set(dpFreqLegend, en ? 'Frequency' : 'Fréquence');
    const dpFreqMap = en
      ? { '7': 'Weekly (7 d)', '14': 'Every 2 weeks (14 d)', '28': 'Every 4 weeks (28 d)' }
      : { '7': 'Hebdomadaire (7 j)', '14': 'Aux 2 semaines (14 j)', '28': 'Aux 4 semaines (28 j)' };
    for (const { days, span } of dpFreqLabels) set(span, dpFreqMap[days]);
    set(dpGenerateBtn, en ? 'Generate calendar' : 'Générer le calendrier');
    set(dpPrintBtn, en ? 'Print' : 'Imprimer');
    set(tsSub, en
      ? 'Create one or more named presets (teams, printed titles, and default shifts) — saved locally for 2 weeks (Monday to Saturday).'
      : 'Créez un ou plusieurs modèles d’horaire enregistrés (équipes, titres imprimés et quarts par défaut) — conservés localement pendant 2 semaines (lundi au samedi).');
    set(tsPresetBar.querySelector('.tools-ts-preset-label'), en ? 'Presets:' : 'Préréglages :');
    set(tsPresetNameInput.label, en ? 'Preset name' : 'Nom du préréglage');
    set(tsPharmInput.label, en ? 'Pharmacy name' : 'Nom de la pharmacie');
    set(tsSheetTitleInput.label, en ? 'Printed title (optional)' : 'Titre imprimé (facultatif)');
    set(tsEmpsInput.label, en ? 'Employee names (one per line)' : 'Noms des employés (un par ligne)');
    set(tsStartField.label, en ? 'First Monday of period' : 'Premier lundi de la période');
    renderPresetBar();
    updateTimesheetTitle();
    if (dpOutput.children.length) renderDispill();
    updateRequesterSummary();
    renderSavedPharmacistOptions(trPharmacistSelect.input.value);
  }
  globalThis.addEventListener?.('pharmasoins:langchange', applyToolsLang);
  applyToolsLang();

  return {
    activate() {
      setSubTab(activeSubTab);
      applyToolsLang();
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
          pharmacyName: '', address: '', phone: '', fax: '', pharmacistName: '', licenseNumber: '', pharmacists: [],
        },
        timesheet: { pharmacyName: '', employees: [], activePresetId: '', presets: [] },
        posterLabel: '',
      };
      lastSavedRequesterJson = '';
      requesterDirty = false;
      disarmDeletePreset();
      tsEditingMode = 'edit';
      tsDraftSourceShifts = { week1: [], week2: [] };
      applyRequesterToInputs(storeTools.transferRequester, { preserveUserInput: false });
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
      doctorInlineController?.reset?.();
      labInlineController?.reset?.();
    },
  };
}
