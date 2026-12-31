// Unified Clinical Outbound Documents workspace for Pharmasoins (/tableau):
// - Tab 1: Avis / Communication au prescripteur (fax-ready 1-page PDF + plain text)
// - Tab 2: Requête d'analyses de laboratoire (hospital-style OPTiLAB 1-page PDF + deterministic & optional AI auto-populate)
// - Tab 3: Plan d'action patient (Consultations & Suivis — printable 1-page PDF + plain-language text)
// Mounted either inside #clinical-docs-dialog or inline in Autres outils (Avis médecin / Analyse de sang).
// Strictly DOM-safe (createElement/textContent only, zero innerHTML, zero inline styles).

import {
  LAB_DEPARTMENTS,
  LAB_TESTS,
  LAB_TEST_MAP,
  LAB_QUICK_PANELS,
  DOCTOR_NOTICE_TYPES,
  suggestLabRequisitionFromContext,
  parseAiLabSuggestion,
  buildDoctorCommunicationDraft,
  formatDoctorPlainText,
  buildPatientActionPlanDraft,
  formatPatientActionPlainText,
  buildClinicalDocAiInstruction,
} from '/relay/v1/clinical-docs.js?v=20261226-p13';

function isEn() {
  return document.documentElement?.lang === 'en';
}

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null && text !== '') node.textContent = String(text);
  return node;
}

function setBilingual(node, fr, enStr) {
  if (!node) return node;
  node.dataset.fr = fr;
  node.dataset.en = enStr;
  node.textContent = isEn() ? enStr : fr;
  return node;
}

function truncateText(value, max = 500) {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

function openClinicalPrintHost(kind, contentNodes) {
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

async function copyText(str) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.className = 'sr-only';
    document.body.append(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  } catch {
    return false;
  }
}

const UNVERIFIED_TRACE_MARKER_RE = /\[(?:NON VÉRIFIÉ — HORS TRACE|UNVERIFIED — NOT IN MCP TRACE)\]/gi;

function countUnverifiedTraceMarkers(texts) {
  let count = 0;
  for (const t of texts) {
    const matches = String(t ?? '').match(UNVERIFIED_TRACE_MARKER_RE);
    if (matches) count += matches.length;
  }
  return count;
}

function stripUnverifiedTraceMarkers(text) {
  return String(text ?? '')
    .replace(/\s*\[(?:NON VÉRIFIÉ — HORS TRACE|UNVERIFIED — NOT IN MCP TRACE)\]/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function normalizeLinkRecords(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const pick = (list, kind) => (Array.isArray(list) ? list : [])
    .filter((item) => item && typeof item === 'object' && item.id)
    .map((item) => ({
      ...item,
      kind: item.kind || kind,
      id: String(item.id),
      label: String(item.label || ''),
      meta: String(item.meta || ''),
      searchText: String(item.searchText || ''),
    }));
  return {
    consultations: pick(src.consultations, 'consultation'),
    followups: pick(src.followups, 'followup'),
    patients: pick(src.patients, 'patient'),
  };
}

function createClinicalDocsWorkspace(rootEl, options = {}, config = {}) {
  const prefix = config.prefix || 'cdoc';
  const inline = Boolean(config.inline);
  const inlineKind = inline ? (config.kind === 'lab' ? 'lab' : 'doctor') : null;
  const tabs = Array.isArray(config.tabs) && config.tabs.length ? config.tabs : ['doctor', 'lab', 'patient'];

  let activeTab = tabs[0];
  let singleMode = true;
  let currentCtx = {};
  let linkedTarget = null;
  let existingDoc = null;
  let pendingAttach = false;
  let linkPickerOpen = false;
  let linkSearch = '';
  let linkRecords = { consultations: [], followups: [], patients: [] };
  let selectedPatientKey = '';
  let docState = null;
  let labState = null;
  let planState = null;
  let patientMeta = { name: '', dob: '', ramq: '', sex: '', phone: '' };
  let pharmMeta = { name: '', license: '' };
  let aiBusy = false;
  let docBodyEdited = false;

  let attachBar = null;
  let attachBtn = null;
  let attachStatus = null;
  let linkedTargetPill = null;
  let linkTrigger = null;
  let linkPicker = null;
  let linkSearchInput = null;
  let linkListEl = null;

  const q = (key) => rootEl.querySelector(`[data-cdoc-field="${key}"]`);
  const fieldId = (key) => `${prefix}-${String(key).replace(/^cdoc-/, '')}`;

  function todayIso() {
    return new Date().toISOString().slice(0, 10);
  }

  function getPharmacyInfo() {
    const p = options.getPharmacy?.() ?? {};
    return {
      name: String(p.name || '').trim(),
      address: String(p.address || '').trim(),
      phone: String(p.phone || '').trim(),
      fax: String(p.fax || '').trim(),
    };
  }

  function setStatus(msg) {
    const node = q('cdoc-status');
    if (node) node.textContent = msg || '';
  }

  function setAttachStatus(msg, isError = false) {
    if (!attachStatus) return;
    attachStatus.textContent = msg || '';
    attachStatus.classList.toggle('is-error', Boolean(isError));
    attachStatus.classList.toggle('is-ok', !isError && /^✓/.test(String(msg || '')));
  }

  function mkInput(key, labelFr, placeholder = '', maxLength = 120, labelEn = '') {
    const wrap = el('label', 'field cdoc-compact-field');
    const lbl = el('span', '', labelFr);
    if (labelEn) { lbl.dataset.fr = labelFr; lbl.dataset.en = labelEn; }
    wrap.append(lbl);
    const inp = el('input', '');
    inp.type = 'text';
    inp.id = fieldId(key);
    inp.dataset.cdocField = key;
    inp.maxLength = maxLength;
    inp.autocomplete = 'off';
    if (placeholder) inp.placeholder = placeholder;
    wrap.append(inp);
    return wrap;
  }

  function mkCheck(key, labelFr, labelEn = '', checked = false) {
    const lbl = el('label', 'inline-check small');
    const cb = el('input', '');
    cb.type = 'checkbox';
    cb.id = fieldId(key);
    cb.dataset.cdocField = key;
    cb.checked = Boolean(checked);
    const txt = el('span', '', labelFr);
    if (labelEn) { txt.dataset.fr = labelFr; txt.dataset.en = labelEn; }
    lbl.append(cb, txt);
    return lbl;
  }

  function mkTa(key, labelFr, rows = 3, labelEn = '') {
    const wrap = el('label', 'field cdoc-compact-field');
    const lbl = el('span', '', labelFr);
    if (labelEn) { lbl.dataset.fr = labelFr; lbl.dataset.en = labelEn; }
    wrap.append(lbl);
    const ta = el('textarea', '');
    ta.id = fieldId(key);
    ta.dataset.cdocField = key;
    ta.rows = rows;
    wrap.append(ta);
    return wrap;
  }

  function mkButton(key, className, fr, enStr = '') {
    const btn = el('button', className, fr);
    btn.type = 'button';
    btn.id = fieldId(key);
    btn.dataset.cdocField = key;
    if (enStr) { btn.dataset.fr = fr; btn.dataset.en = enStr; }
    return btn;
  }

  function buildAttachBar() {
    const bar = el('div', 'cdoc-attach-bar');
    bar.dataset.cdocField = 'cdoc-attach-bar';
    const targetArea = el('div', 'cdoc-attach-target-area');
    if (inline) {
      linkTrigger = el('button', 'secondary compact-btn cdoc-link-trigger');
      linkTrigger.type = 'button';
      linkTrigger.id = fieldId('cdoc-link-trigger');
      linkTrigger.dataset.cdocField = 'cdoc-link-trigger';
      setBilingual(linkTrigger, 'Lier à un patient / dossier', 'Link to patient / record');
      linkTrigger.setAttribute('aria-expanded', 'false');
      linkTrigger.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (linkPickerOpen) closeLinkPicker();
        else void openLinkPicker();
      });
      targetArea.append(linkTrigger);

      linkPicker = el('div', 'cdoc-link-picker');
      linkPicker.id = fieldId('cdoc-link-picker');
      linkPicker.dataset.cdocField = 'cdoc-link-picker';
      linkPicker.hidden = true;
      const head = el('div', 'cdoc-link-picker-head');
      linkSearchInput = el('input', 'cdoc-link-search');
      linkSearchInput.type = 'search';
      linkSearchInput.id = fieldId('cdoc-link-search');
      linkSearchInput.dataset.cdocField = 'cdoc-link-search';
      linkSearchInput.placeholder = isEn() ? 'Filter patients, consultations, follow-ups…' : 'Filtrer patients, consultations, suivis…';
      linkSearchInput.setAttribute('aria-label', linkSearchInput.placeholder);
      linkSearchInput.addEventListener('input', () => {
        linkSearch = linkSearchInput.value;
        renderLinkPickerList();
      });
      linkSearchInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          closeLinkPicker();
        }
      });
      const pickerClose = el('button', 'ghost compact-btn cdoc-link-picker-close', '×');
      pickerClose.type = 'button';
      pickerClose.setAttribute('aria-label', isEn() ? 'Close' : 'Fermer');
      pickerClose.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeLinkPicker();
      });
      head.append(linkSearchInput, pickerClose);
      linkListEl = el('div', 'cdoc-link-list');
      linkListEl.id = fieldId('cdoc-link-list');
      linkListEl.dataset.cdocField = 'cdoc-link-list';
      linkListEl.setAttribute('role', 'listbox');
      linkPicker.append(head, linkListEl);
      targetArea.append(linkPicker);
    }
    linkedTargetPill = el('span', 'cdoc-linked-pill');
    linkedTargetPill.id = fieldId('cdoc-linked-target');
    linkedTargetPill.dataset.cdocField = 'cdoc-linked-target';
    linkedTargetPill.hidden = true;
    targetArea.append(linkedTargetPill);

    attachBtn = el('button', 'primary compact-btn cdoc-attach-btn', 'Joindre au dossier');
    attachBtn.type = 'button';
    attachBtn.id = fieldId('cdoc-attach-btn');
    attachBtn.dataset.cdocField = 'cdoc-attach-btn';
    attachBtn.addEventListener('click', () => { void handleAttachClick(); });

    attachStatus = el('span', 'small cdoc-attach-status');
    attachStatus.id = fieldId('cdoc-attach-status');
    attachStatus.dataset.cdocField = 'cdoc-attach-status';
    attachStatus.setAttribute('role', 'status');
    attachStatus.setAttribute('aria-live', 'polite');

    bar.append(targetArea, attachBtn, attachStatus);
    return bar;
  }

  function buildDoctorPane() {
    const paneDoc = el('div', 'cdoc-pane');
    paneDoc.dataset.cdocField = 'cdoc-pane-doctor';
    paneDoc.id = fieldId('cdoc-pane-doctor');

    const typeChips = el('div', 'cdoc-type-chips');
    typeChips.id = fieldId('cdoc-doc-types');
    typeChips.dataset.cdocField = 'cdoc-doc-types';
    typeChips.setAttribute('role', 'radiogroup');
    for (const t of DOCTOR_NOTICE_TYPES) {
      const c = el('button', 'chip', t.labelFr);
      c.type = 'button';
      c.dataset.noticeType = t.id;
      c.setAttribute('aria-pressed', 'false');
      typeChips.append(c);
    }
    const docPrescriberGrid = el('div', 'cdoc-three-col');
    docPrescriberGrid.append(
      mkInput('cdoc-md-name', 'Prescripteur', 'Dr / Dre…', 120, 'Prescriber'),
      mkInput('cdoc-md-fax', 'Télécopieur', '514-555-0198', 32, 'Fax'),
      mkInput('cdoc-md-clinic', 'Clinique / GMF', 'Nom de la clinique', 120, 'Clinic'),
    );
    const docSubj = mkInput('cdoc-md-subject', 'Objet / Médicament', 'ex. Prolongation — Ramipril 5 mg', 160, 'Subject / Medication');
    const docBodyWrap = el('label', 'field cdoc-compact-field');
    const docBodyLbl = el('span', '', 'Conduite clinique / Recommandation');
    docBodyLbl.dataset.fr = 'Conduite clinique / Recommandation';
    docBodyLbl.dataset.en = 'Clinical assessment / Recommendation';
    docBodyWrap.append(docBodyLbl);
    const docBody = el('textarea', '');
    docBody.id = fieldId('cdoc-md-body');
    docBody.dataset.cdocField = 'cdoc-md-body';
    docBody.rows = 5;
    docBodyWrap.append(docBody);
    const docFu = mkInput('cdoc-md-followup', 'Suivi prévu', 'ex. Contrôle TA dans 14 j', 240, 'Planned follow-up');

    const docChecksRow = el('div', 'cdoc-checks-row');
    docChecksRow.append(
      mkCheck('cdoc-md-reply-box', 'Bloc réponse médecin', 'Prescriber reply box'),
      mkCheck('cdoc-md-log-art265', 'Consigner au registre', 'Log to communications register', true),
    );

    const docActions = el('div', 'actions cdoc-actions');
    const docPrintBtn = mkButton('cdoc-md-print', 'primary', 'Imprimer / PDF', 'Print / PDF');
    const docCopyBtn = mkButton('cdoc-md-copy', 'secondary', 'Copier texte', 'Copy text');
    const docAiBtn = mkButton('cdoc-md-ai', 'ghost', 'Affiner (IA)', 'Refine (AI)');
    const docAgendaBtn = mkButton('cdoc-md-agenda', 'secondary compact-btn', '+ Agenda', '+ Agenda');
    const docChatBtn = mkButton('cdoc-md-chat', 'ghost compact-btn', 'Clavardage', 'Team chat');
    docActions.append(docPrintBtn, docCopyBtn, docAiBtn, docAgendaBtn, docChatBtn);

    paneDoc.append(typeChips, docPrescriberGrid, docSubj, docBodyWrap, docFu, docChecksRow, docActions);
    return paneDoc;
  }

  function buildLabPane() {
    const paneLab = el('div', 'cdoc-pane');
    paneLab.dataset.cdocField = 'cdoc-pane-lab';
    paneLab.id = fieldId('cdoc-pane-lab');
    paneLab.hidden = true;

    const labTopBar = el('div', 'cdoc-lab-topbar');
    const labPanelsWrap = el('div', 'cdoc-lab-panels');
    labPanelsWrap.id = fieldId('cdoc-lab-panels');
    labPanelsWrap.dataset.cdocField = 'cdoc-lab-panels';
    for (const panel of LAB_QUICK_PANELS) {
      const pBtn = el('button', 'chip cdoc-panel-chip', panel.labelFr);
      pBtn.type = 'button';
      pBtn.dataset.labPanel = panel.id;
      pBtn.dataset.labelFr = panel.labelFr;
      pBtn.dataset.labelEn = panel.labelEn;
      labPanelsWrap.append(pBtn);
    }
    const labToolsRow = el('div', 'cdoc-lab-tools');
    const labCountPill = el('span', 'cdoc-lab-count-pill', '0 analyse');
    labCountPill.id = fieldId('cdoc-lab-count');
    labCountPill.dataset.cdocField = 'cdoc-lab-count';
    const labAiBtn = mkButton('cdoc-lab-ai', 'secondary compact-btn', 'Suggérer (IA)', 'Suggest (AI)');
    const labClearBtn = mkButton('cdoc-lab-clear', 'ghost compact-btn', 'Effacer', 'Clear');
    labToolsRow.append(labCountPill, labAiBtn, labClearBtn);
    labTopBar.append(labPanelsWrap, labToolsRow);

    const labMetaRow = el('div', 'cdoc-lab-meta-row');
    const labFlags = el('div', 'cdoc-lab-flags');
    labFlags.append(
      mkCheck('cdoc-lab-fasting', 'À jeun (8–12 h)', 'Fasting (8–12 h)'),
      mkCheck('cdoc-lab-trough', 'Creux / avant dose', 'Trough / pre-dose'),
      mkCheck('cdoc-lab-urgent', 'Urgent', 'Urgent'),
    );
    const labDateIn = mkInput('cdoc-lab-date', 'Date / délai', 'ex. Dans 14 j ou AAAA-MM-JJ', 40, 'Date / timing');
    const labIndIn = mkInput('cdoc-lab-indication', 'Renseignements cliniques / Médicaments', 'Indication concise…', 260, 'Clinical info / Medications');
    labMetaRow.append(labFlags, labDateIn, labIndIn);

    const labGrid = el('div', 'cdoc-lab-grid');
    labGrid.id = fieldId('cdoc-lab-grid');
    labGrid.dataset.cdocField = 'cdoc-lab-grid';
    for (const dept of LAB_DEPARTMENTS) {
      const box = el('fieldset', 'cdoc-lab-dept');
      const legend = el('legend', '', dept.labelFr);
      legend.dataset.fr = dept.labelFr;
      legend.dataset.en = dept.labelEn;
      box.append(legend);
      const deptTests = LAB_TESTS.filter((t) => t.dept === dept.id);
      for (const test of deptTests) {
        const lbl = el('label', 'cdoc-lab-check');
        const cb = el('input', '');
        cb.type = 'checkbox';
        cb.value = test.id;
        cb.dataset.labTestId = test.id;
        const nameSpan = el('span', 'cdoc-lab-test-name', test.labelFr);
        nameSpan.dataset.fr = test.labelFr;
        nameSpan.dataset.en = test.labelEn;
        const codeSpan = el('code', 'cdoc-lab-code', test.code);
        lbl.append(cb, nameSpan, codeSpan);
        box.append(lbl);
      }
      labGrid.append(box);
    }

    const labOtherIn = mkInput('cdoc-lab-other', 'Autres analyses / Précisions de prélèvement', 'ex. Vitamine D, PSA, site anatomique…', 220, 'Other tests / Specimen notes');

    const labActions = el('div', 'actions cdoc-actions');
    const labPrintBtn = mkButton('cdoc-lab-print', 'primary', 'Imprimer / PDF', 'Print / PDF');
    const labCopyBtn = mkButton('cdoc-lab-copy', 'secondary', 'Copier la liste', 'Copy list');
    const labAgendaBtn = mkButton('cdoc-lab-agenda', 'secondary compact-btn', '+ Agenda', '+ Agenda');
    const labChatBtn = mkButton('cdoc-lab-chat', 'ghost compact-btn', 'Clavardage', 'Team chat');
    labActions.append(labPrintBtn, labCopyBtn, labAgendaBtn, labChatBtn);

    paneLab.append(labTopBar, labMetaRow, labGrid, labOtherIn, labActions);
    return paneLab;
  }

  function buildPatientPane() {
    const panePat = el('div', 'cdoc-pane');
    panePat.dataset.cdocField = 'cdoc-pane-patient';
    panePat.id = fieldId('cdoc-pane-patient');
    panePat.hidden = true;

    const patTitleIn = mkInput('cdoc-plan-title', 'Sujet', 'ex. Traitement infection urinaire / Suivi pression', 140, 'Topic');
    const patSummaryTa = mkTa('cdoc-plan-summary', '1. Votre plan aujourd’hui', 3, '1. Your plan today');
    const patHowTa = mkTa('cdoc-plan-how', '2. Comment suivre votre traitement', 2, '2. How to follow your treatment');
    const patExpectTa = mkTa('cdoc-plan-expect', '3. À quoi vous attendre', 2, '3. What to expect');
    const patRedTa = mkTa('cdoc-plan-redflags', '4. Signaux d’alarme (911 / Info-Santé 811)', 2, '4. Warning signs (911 / Info-Santé 811)');
    const patNextIn = mkInput('cdoc-plan-next', 'Prochain suivi', 'Date / consigne…', 240, 'Next follow-up');

    const patActions = el('div', 'actions cdoc-actions');
    const patPrintBtn = mkButton('cdoc-plan-print', 'primary', 'Imprimer / PDF', 'Print / PDF');
    const patCopyBtn = mkButton('cdoc-plan-copy', 'secondary', 'Copier texte simple', 'Copy plain text');
    const patAiBtn = mkButton('cdoc-plan-ai', 'ghost', 'Simplifier (IA)', 'Simplify (AI)');
    const patAgendaBtn = mkButton('cdoc-plan-agenda', 'secondary compact-btn', '+ Agenda', '+ Agenda');
    const patChatBtn = mkButton('cdoc-plan-chat', 'ghost compact-btn', 'Clavardage', 'Team chat');
    patActions.append(patPrintBtn, patCopyBtn, patAiBtn, patAgendaBtn, patChatBtn);

    panePat.append(patTitleIn, patSummaryTa, patHowTa, patExpectTa, patRedTa, patNextIn, patActions);
    return panePat;
  }

  function buildIdentityDetails() {
    const idDetails = el('details', 'cdoc-id-details');
    idDetails.id = fieldId('cdoc-id-details');
    idDetails.dataset.cdocField = 'cdoc-id-details';
    const idSummary = el('summary', 'small cdoc-id-summary', 'Patient et pharmacien');
    idSummary.id = fieldId('cdoc-id-summary');
    idSummary.dataset.cdocField = 'cdoc-id-summary';
    idSummary.dataset.fr = 'Patient et pharmacien';
    idSummary.dataset.en = 'Patient & pharmacist';
    const idGrid = el('div', 'cdoc-id-grid');
    idGrid.append(
      mkInput('cdoc-pat-name', 'Patient', 'Nom complet', 120, 'Patient'),
      mkInput('cdoc-pat-dob', 'DDN', 'AAAA-MM-JJ', 20, 'DOB'),
      mkInput('cdoc-pat-ramq', 'NAM / RAMQ', 'ABCD 1234 5678', 24, 'RAMQ #'),
      mkInput('cdoc-pat-phone', 'Téléphone', '514-555-0199', 32, 'Phone'),
      mkInput('cdoc-pharm-name', 'Pharmacien(ne)', 'Nom du pharmacien', 120, 'Pharmacist'),
      mkInput('cdoc-pharm-license', 'Permis OPQ #', 'ex. 212345', 24, 'License #'),
    );
    idDetails.append(idSummary, idGrid);
    return idDetails;
  }

  function buildUnverifiedGate() {
    const gate = el('div', 'cdoc-unverified-gate');
    gate.id = fieldId('cdoc-unverified-gate');
    gate.dataset.cdocField = 'cdoc-unverified-gate';
    gate.setAttribute('role', 'alert');
    gate.hidden = true;
    const msg = el('p', 'small cdoc-unverified-msg', '');
    msg.id = fieldId('cdoc-unverified-msg');
    msg.dataset.cdocField = 'cdoc-unverified-msg';
    const row = el('div', 'cdoc-unverified-controls');
    const ackLbl = el('label', 'inline-check small');
    const ack = el('input', '');
    ack.type = 'checkbox';
    ack.id = fieldId('cdoc-unverified-ack');
    ack.dataset.cdocField = 'cdoc-unverified-ack';
    const ackSpan = el('span', '', 'J’ai vérifié manuellement chaque référence non confirmée et j’approuve l’exportation.');
    ackSpan.dataset.fr = 'J’ai vérifié manuellement chaque référence non confirmée et j’approuve l’exportation.';
    ackSpan.dataset.en = 'I manually verified every unconfirmed reference and approve exporting this document.';
    ackLbl.append(ack, ackSpan);
    const cleanBtn = mkButton('cdoc-unverified-clean', 'secondary compact-btn', 'Retirer les marqueurs', 'Remove markers');
    row.append(ackLbl, cleanBtn);
    gate.append(msg, row);
    return gate;
  }

  function buildDom() {
    if (inline) {
      rootEl.replaceChildren();
      const shell = el('div', 'cdoc-inline cdoc-inline-' + inlineKind);
      const head = el('div', 'cdoc-inline-head');
      const title = el('h3', 'cdoc-inline-title');
      title.dataset.cdocField = 'cdoc-inline-title';
      const sub = el('p', 'small muted cdoc-inline-sub');
      sub.dataset.cdocField = 'cdoc-inline-sub';
      head.append(title, sub);
      shell.append(head, buildAttachBar(), buildIdentityDetails());
      shell.append(inlineKind === 'lab' ? buildLabPane() : buildDoctorPane());
      shell.append(buildUnverifiedGate());
      const statusBar = el('p', 'small status cdoc-status', '');
      statusBar.id = fieldId('cdoc-status');
      statusBar.dataset.cdocField = 'cdoc-status';
      statusBar.setAttribute('role', 'status');
      statusBar.setAttribute('aria-live', 'polite');
      shell.append(statusBar);
      rootEl.append(shell);
      attachBar = q('cdoc-attach-bar');
      bindEvents();
      return;
    }

    rootEl.replaceChildren();

    const head = el('div', 'dashboard-topbar cdoc-head');
    const titleWrap = el('div', 'cdoc-title-wrap');
    const title = el('h2', '', 'Documents cliniques');
    title.id = fieldId('cdoc-title');
    title.dataset.cdocField = 'cdoc-title';
    const ctxPill = el('span', 'small muted cdoc-ctx-pill', '');
    ctxPill.id = fieldId('cdoc-ctx-pill');
    ctxPill.dataset.cdocField = 'cdoc-ctx-pill';
    titleWrap.append(title, ctxPill);
    const closeBtn = el('button', 'secondary', '×');
    closeBtn.type = 'button';
    closeBtn.id = fieldId('cdoc-close');
    closeBtn.dataset.cdocField = 'cdoc-close';
    closeBtn.setAttribute('aria-label', 'Fermer');
    closeBtn.addEventListener('click', () => rootEl.close?.());
    head.append(titleWrap, closeBtn);

    const tabsRow = el('div', 'cdoc-tabs');
    tabsRow.id = fieldId('cdoc-tabs');
    tabsRow.dataset.cdocField = 'cdoc-tabs';
    tabsRow.setAttribute('role', 'tablist');
    for (const [id, fr, enStr] of [
      ['doctor', 'Avis médecin', 'Doctor notice'],
      ['lab', 'Analyses labo', 'Lab requisition'],
      ['patient', 'Plan patient', 'Patient plan'],
    ]) {
      if (!tabs.includes(id)) continue;
      const btn = el('button', 'cdoc-tab-btn', fr);
      btn.type = 'button';
      btn.id = fieldId(`cdoc-tab-${id}`);
      btn.dataset.cdocTab = id;
      btn.dataset.labelFr = fr;
      btn.dataset.labelEn = enStr;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === activeTab));
      tabsRow.append(btn);
    }

    attachBar = buildAttachBar();
    const idDetails = buildIdentityDetails();
    const paneDoc = tabs.includes('doctor') ? buildDoctorPane() : null;
    const paneLab = tabs.includes('lab') ? buildLabPane() : null;
    const panePat = tabs.includes('patient') ? buildPatientPane() : null;
    const gate = buildUnverifiedGate();
    const statusBar = el('p', 'small status cdoc-status', '');
    statusBar.id = fieldId('cdoc-status');
    statusBar.dataset.cdocField = 'cdoc-status';
    statusBar.setAttribute('role', 'status');
    statusBar.setAttribute('aria-live', 'polite');

    const children = [head, tabsRow, attachBar, idDetails];
    if (paneDoc) children.push(paneDoc);
    if (paneLab) children.push(paneLab);
    if (panePat) children.push(panePat);
    children.push(gate, statusBar);
    rootEl.append(...children);
    bindEvents();
  }

  function syncModalTitle() {
    if (inline) {
      const en = isEn();
      const title = q('cdoc-inline-title');
      const sub = q('cdoc-inline-sub');
      if (title) title.textContent = inlineKind === 'lab'
        ? (en ? 'Blood work / Lab req' : 'Analyse de sang / Labo')
        : (en ? 'Doctor notice' : 'Avis médecin');
      if (sub) sub.textContent = inlineKind === 'lab'
        ? (en
          ? 'Community pharmacy laboratory requisition (OPTiLAB) — attach it to a consultation or follow-up.'
          : 'Requête d’analyses de laboratoire (OPTiLAB) — liez-la à une consultation ou à un suivi.')
        : (en
          ? 'Peer-to-peer physician notice — attach it to a consultation or follow-up.'
          : 'Avis au prescripteur — liez-le à une consultation ou à un suivi.');
      return;
    }
    const en = isEn();
    const title = q('cdoc-title');
    if (!title) return;
    if (!singleMode) {
      title.textContent = en ? 'Clinical Documents' : 'Documents cliniques';
      return;
    }
    const labels = {
      doctor: en ? 'Doctor notice' : 'Avis médecin',
      lab: en ? 'Lab requisition' : 'Requête d’analyses de laboratoire',
      patient: en ? 'Patient action plan' : 'Plan d’action patient',
    };
    title.textContent = labels[activeTab] || (en ? 'Clinical Documents' : 'Documents cliniques');
  }

  function syncCtxPill() {
    const ctxPill = q('cdoc-ctx-pill');
    if (!ctxPill) return;
    const en = isEn();
    const bits = [
      patientMeta.name || (en ? 'Unnamed patient' : 'Patient non précisé'),
      currentCtx.source === 'followup' ? (en ? 'Follow-up' : 'Suivi') : (en ? 'Consultation' : 'Consultation'),
    ].filter(Boolean);
    ctxPill.textContent = bits.join(' · ');
  }

  function applyLang() {
    const en = isEn();
    syncModalTitle();
    if (!inline) {
      for (const btn of rootEl.querySelectorAll('.cdoc-tab-btn')) {
        btn.textContent = en ? btn.dataset.labelEn : btn.dataset.labelFr;
      }
    }
    for (const span of rootEl.querySelectorAll('[data-fr][data-en]')) {
      span.textContent = en ? span.dataset.en : span.dataset.fr;
    }
    const docTypes = q('cdoc-doc-types');
    if (docTypes) {
      for (const c of docTypes.querySelectorAll('.chip')) {
        const def = DOCTOR_NOTICE_TYPES.find((t) => t.id === c.dataset.noticeType);
        if (def) c.textContent = en ? def.labelEn : def.labelFr;
      }
    }
    const labPanels = q('cdoc-lab-panels');
    if (labPanels) {
      for (const p of labPanels.querySelectorAll('.cdoc-panel-chip')) {
        const def = LAB_QUICK_PANELS.find((x) => x.id === p.dataset.labPanel);
        if (def) p.textContent = en ? def.labelEn : def.labelFr;
      }
    }
    const mapText = (key, fr, enStr) => {
      const n = q(key);
      if (n) n.textContent = en ? enStr : fr;
    };
    mapText('cdoc-lab-count', '0 analyse', '0 tests');
    mapText('cdoc-unverified-clean', 'Retirer les marqueurs', 'Remove markers');
    if (linkSearchInput) {
      linkSearchInput.placeholder = en ? 'Filter patients, consultations, follow-ups…' : 'Filtrer patients, consultations, suivis…';
      linkSearchInput.setAttribute('aria-label', linkSearchInput.placeholder);
    }
    if (linkPicker) {
      const closeBtn = linkPicker.querySelector('.cdoc-link-picker-close');
      if (closeBtn) closeBtn.setAttribute('aria-label', en ? 'Close' : 'Fermer');
    }
    syncLabCount();
    syncAttachUi();
    if (linkPickerOpen) renderLinkPickerList();
  }

  function activeTabTextFieldIds() {
    if (activeTab === 'lab') return ['cdoc-lab-indication', 'cdoc-lab-other'];
    if (activeTab === 'patient') return ['cdoc-plan-title', 'cdoc-plan-summary', 'cdoc-plan-how', 'cdoc-plan-expect', 'cdoc-plan-redflags', 'cdoc-plan-next'];
    return ['cdoc-md-subject', 'cdoc-md-body', 'cdoc-md-followup'];
  }

  function syncUnverifiedGateUi() {
    const gate = q('cdoc-unverified-gate');
    if (!gate) return 0;
    const ids = activeTabTextFieldIds();
    const count = countUnverifiedTraceMarkers(ids.map((id) => q(id)?.value ?? ''));
    const en = isEn();
    if (count === 0) {
      gate.hidden = true;
      if (q('cdoc-unverified-ack')) q('cdoc-unverified-ack').checked = false;
      return 0;
    }
    gate.hidden = false;
    const msg = q('cdoc-unverified-msg');
    if (msg) {
      msg.textContent = en
        ? `⚠️ ${count} unverified code/reference marker(s) ([UNVERIFIED — NOT IN MCP TRACE]) found. Verify manually and check the box below (or remove markers after verification) before printing/copying.`
        : `⚠️ ${count} mention(s) non confirmée(s) ([NON VÉRIFIÉ — HORS TRACE]) détectée(s). Vérifiez manuellement et cochez la case ci-dessous (ou retirez les marqueurs après vérification) avant d’imprimer / télécopier / copier.`;
    }
    return count;
  }

  function requireUnverifiedExportApproval() {
    const count = syncUnverifiedGateUi();
    if (count === 0) return true;
    const ack = Boolean(q('cdoc-unverified-ack')?.checked);
    if (ack) return true;
    const en = isEn();
    setStatus(en
      ? 'Export blocked: manually verify and acknowledge the unverified markers above first.'
      : 'Exportation bloquée : vérifiez manuellement et confirmez les mentions non vérifiées ci-dessus.');
    q('cdoc-unverified-ack')?.focus?.();
    return false;
  }

  function setActiveTab(tab) {
    const next = tabs.includes(tab) ? tab : tabs[0];
    activeTab = next;
    const tabsRow = q('cdoc-tabs');
    if (tabsRow) tabsRow.hidden = Boolean(singleMode);
    for (const btn of rootEl.querySelectorAll('.cdoc-tab-btn')) {
      btn.setAttribute('aria-selected', String(btn.dataset.cdocTab === activeTab));
    }
    for (const k of ['doctor', 'lab', 'patient']) {
      const pane = q(`cdoc-pane-${k}`);
      if (pane) pane.hidden = k !== activeTab;
    }
    if (attachBar) attachBar.hidden = activeTab === 'patient';
    syncModalTitle();
    syncUnverifiedGateUi();
    setStatus('');
  }

  function syncLabCount() {
    const grid = q('cdoc-lab-grid');
    const selected = grid
      ? [...grid.querySelectorAll('input[type="checkbox"]:checked')].map((cb) => cb.value)
      : [];
    const pill = q('cdoc-lab-count');
    const en = isEn();
    if (pill) {
      pill.textContent = en
        ? `${selected.length} test${selected.length === 1 ? '' : 's'}`
        : `${selected.length} analyse${selected.length > 1 ? 's' : ''}`;
    }
    return selected;
  }

  function applyLabChecks(testIds = []) {
    const grid = q('cdoc-lab-grid');
    if (!grid) return;
    const set = new Set(Array.isArray(testIds) ? testIds : []);
    for (const cb of grid.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = set.has(cb.value);
    }
    syncLabCount();
  }

  function syncNoticeTypeUi() {
    const current = docState?.noticeType || 'opinion';
    const types = q('cdoc-doc-types');
    if (!types) return;
    for (const btn of types.querySelectorAll('.chip')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.noticeType === current));
    }
  }

  function readMetaFromInputs() {
    patientMeta = {
      name: q('cdoc-pat-name')?.value?.trim() || '',
      dob: q('cdoc-pat-dob')?.value?.trim() || '',
      ramq: q('cdoc-pat-ramq')?.value?.trim() || '',
      sex: patientMeta.sex || '',
      phone: q('cdoc-pat-phone')?.value?.trim() || '',
    };
    pharmMeta = {
      name: q('cdoc-pharm-name')?.value?.trim() || '',
      license: q('cdoc-pharm-license')?.value?.trim() || '',
    };
    const pharm = getPharmacyInfo();
    return {
      date: todayIso(),
      pharmacyName: pharm.name,
      pharmacyAddress: pharm.address,
      pharmacyPhone: pharm.phone,
      pharmacyFax: pharm.fax,
      patientName: patientMeta.name,
      patientDob: patientMeta.dob,
      patientRamq: patientMeta.ramq,
      patientSex: patientMeta.sex,
      patientPhone: patientMeta.phone,
      pharmacistName: pharmMeta.name,
      pharmacistLicense: pharmMeta.license,
    };
  }

  function readDoctorFromInputs() {
    return {
      noticeType: docState?.noticeType || 'opinion',
      prescriberName: q('cdoc-md-name')?.value?.trim() || '',
      prescriberFax: q('cdoc-md-fax')?.value?.trim() || '',
      prescriberClinic: q('cdoc-md-clinic')?.value?.trim() || '',
      subject: q('cdoc-md-subject')?.value?.trim() || '',
      body: q('cdoc-md-body')?.value?.trim() || '',
      followUp: q('cdoc-md-followup')?.value?.trim() || '',
      includeReplyBox: Boolean(q('cdoc-md-reply-box')?.checked),
      logToArt265: q('cdoc-md-log-art265') ? Boolean(q('cdoc-md-log-art265').checked) : true,
    };
  }

  function readLabFromInputs() {
    const selectedIds = syncLabCount();
    return {
      selectedIds,
      other: q('cdoc-lab-other')?.value?.trim() || '',
      fasting: Boolean(q('cdoc-lab-fasting')?.checked),
      trough: Boolean(q('cdoc-lab-trough')?.checked),
      urgent: Boolean(q('cdoc-lab-urgent')?.checked),
      date: q('cdoc-lab-date')?.value?.trim() || '',
      indication: q('cdoc-lab-indication')?.value?.trim() || '',
    };
  }

  function readPlanFromInputs() {
    return {
      title: q('cdoc-plan-title')?.value?.trim() || '',
      summary: q('cdoc-plan-summary')?.value?.trim() || '',
      howToTake: q('cdoc-plan-how')?.value?.trim() || '',
      whatToExpect: q('cdoc-plan-expect')?.value?.trim() || '',
      redFlags: q('cdoc-plan-redflags')?.value?.trim() || '',
      nextFollowUp: q('cdoc-plan-next')?.value?.trim() || '',
    };
  }

  function populateDoctorFields() {
    if (!q('cdoc-pane-doctor')) return;
    syncNoticeTypeUi();
    if (q('cdoc-md-name')) q('cdoc-md-name').value = docState?.prescriberName || '';
    if (q('cdoc-md-fax')) q('cdoc-md-fax').value = docState?.prescriberFax || '';
    if (q('cdoc-md-clinic')) q('cdoc-md-clinic').value = docState?.prescriberClinic || '';
    if (q('cdoc-md-subject')) q('cdoc-md-subject').value = docState?.subject || '';
    if (q('cdoc-md-body')) q('cdoc-md-body').value = docState?.body || '';
    if (q('cdoc-md-followup')) q('cdoc-md-followup').value = docState?.followUp || '';
    if (q('cdoc-md-reply-box')) q('cdoc-md-reply-box').checked = Boolean(docState?.includeReplyBox);
    if (q('cdoc-md-log-art265')) q('cdoc-md-log-art265').checked = docState?.logToArt265 !== false;
  }

  function populateLabFields(ctx = {}, snapshot = null) {
    if (!q('cdoc-pane-lab')) return;
    const payload = snapshot?.payload && typeof snapshot.payload === 'object' ? snapshot.payload : null;
    const testIds = payload && Array.isArray(payload.selectedIds) ? payload.selectedIds : (labState?.testIds || []);
    applyLabChecks(testIds);
    if (q('cdoc-lab-fasting')) q('cdoc-lab-fasting').checked = payload ? Boolean(payload.fasting) : Boolean(labState?.fasting);
    if (q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = payload ? Boolean(payload.trough) : Boolean(labState?.trough);
    if (q('cdoc-lab-urgent')) {
      q('cdoc-lab-urgent').checked = payload
        ? (payload.urgency === 'urgent' || payload.urgent === true)
        : Boolean(labState?.urgent);
    }
    if (q('cdoc-lab-date')) {
      q('cdoc-lab-date').value = payload
        ? String(payload.date || payload.targetDate || ctx.nextDueOn || ctx.dueOn || '')
        : String(ctx.nextDueOn || ctx.dueOn || '');
    }
    if (q('cdoc-lab-indication')) {
      q('cdoc-lab-indication').value = payload
        ? String(payload.clinicalIndication ?? payload.indication ?? '')
        : String(labState?.indication || '');
    }
    if (q('cdoc-lab-other')) {
      q('cdoc-lab-other').value = payload
        ? String(payload.otherText ?? payload.otherTests ?? '')
        : String(labState?.otherTests || '');
    }
  }

  function populatePlanFields() {
    if (!q('cdoc-pane-patient')) return;
    if (q('cdoc-plan-title')) q('cdoc-plan-title').value = planState?.title || '';
    if (q('cdoc-plan-summary')) q('cdoc-plan-summary').value = planState?.summary || '';
    if (q('cdoc-plan-how')) q('cdoc-plan-how').value = planState?.howToTake || '';
    if (q('cdoc-plan-expect')) q('cdoc-plan-expect').value = planState?.whatToExpect || '';
    if (q('cdoc-plan-redflags')) q('cdoc-plan-redflags').value = planState?.redFlags || '';
    if (q('cdoc-plan-next')) q('cdoc-plan-next').value = planState?.nextFollowUp || '';
  }

  function populateIdentityInputs() {
    if (q('cdoc-pat-name')) q('cdoc-pat-name').value = patientMeta.name || '';
    if (q('cdoc-pat-dob')) q('cdoc-pat-dob').value = patientMeta.dob || '';
    if (q('cdoc-pat-ramq')) q('cdoc-pat-ramq').value = patientMeta.ramq || '';
    if (q('cdoc-pat-phone')) q('cdoc-pat-phone').value = patientMeta.phone || '';
    if (q('cdoc-pharm-name')) q('cdoc-pharm-name').value = pharmMeta.name || '';
    if (q('cdoc-pharm-license')) q('cdoc-pharm-license').value = pharmMeta.license || '';
    if (q('cdoc-id-details')) q('cdoc-id-details').open = !patientMeta.name;
  }

  function syncAttachUi() {
    const en = isEn();
    if (linkedTargetPill) {
      linkedTargetPill.replaceChildren();
      if (linkedTarget) {
        const kindLabel = linkedTarget.kind === 'followup' ? (en ? 'Follow-up' : 'Suivi') : (en ? 'Consultation' : 'Consultation');
        const text = el('span', 'cdoc-linked-pill-text', `${kindLabel} · ${linkedTarget.label || ''}`.trim());
        linkedTargetPill.append(text);
        if (inline) {
          const rm = el('button', 'ghost compact-btn cdoc-linked-pill-rm', '×');
          rm.type = 'button';
          rm.title = en ? 'Unlink record' : 'Délier le dossier';
          rm.setAttribute('aria-label', rm.title);
          rm.addEventListener('click', (ev) => {
            ev.stopPropagation();
            linkedTarget = null;
            existingDoc = null;
            pendingAttach = false;
            setAttachStatus('');
            syncAttachUi();
          });
          linkedTargetPill.append(rm);
        }
        linkedTargetPill.hidden = false;
      } else {
        linkedTargetPill.hidden = true;
      }
    }
    if (attachBtn) {
      const isAttached = Boolean(existingDoc);
      attachBtn.textContent = isAttached
        ? (en ? 'Update attachment' : 'Mettre à jour la pièce jointe')
        : (en ? 'Attach to record' : 'Joindre au dossier');
      attachBtn.classList.toggle('is-attached', isAttached);
      attachBtn.disabled = !inline && !linkedTarget;
      attachBtn.title = inline && !linkedTarget
        ? (en ? 'Choose a consultation or follow-up first' : 'Choisir une consultation ou un suivi d’abord')
        : '';
    }
    if (linkTrigger) linkTrigger.setAttribute('aria-expanded', String(linkPickerOpen));
  }

  function renderLinkPickerList() {
    if (!linkListEl) return;
    const en = isEn();
    const needle = linkSearch.trim().toLowerCase();
    const matches = (item) => !needle || `${item.label} ${item.meta} ${item.searchText}`.toLowerCase().includes(needle);
    let { consultations, followups, patients } = linkRecords;
    if (selectedPatientKey) {
      consultations = consultations.filter((item) => (
        (item.patientKey && item.patientKey === selectedPatientKey)
        || (item.patientLinkId && item.patientLinkId === selectedPatientKey)
      ));
      followups = followups.filter((item) => item.patientKey && item.patientKey === selectedPatientKey);
      patients = [];
    }
    const rows = [];
    if (selectedPatientKey) {
      const resetBtn = el('button', 'ghost compact-btn cdoc-link-reset', en ? '← All records' : '← Tous les dossiers');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectedPatientKey = '';
        renderLinkPickerList();
      });
      rows.push(resetBtn);
    }
    const addGroup = (label, items) => {
      const filtered = items.filter(matches).slice(0, 15);
      if (!filtered.length) return;
      rows.push(el('div', 'cdoc-link-group small muted', label));
      for (const item of filtered) {
        const btn = el('button', 'cdoc-link-item');
        btn.type = 'button';
        btn.dataset.kind = item.kind;
        btn.dataset.id = item.id;
        btn.append(
          el('span', 'cdoc-link-item-title', item.label || (item.kind === 'patient' ? (en ? 'Patient' : 'Patient') : (en ? 'Record' : 'Dossier'))),
          el('span', 'cdoc-link-item-meta', item.meta || ''),
        );
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          void selectLinkableRecord(item);
        });
        rows.push(btn);
      }
    };
    addGroup('Consultations', consultations);
    addGroup(en ? 'Follow-ups' : 'Suivis', followups);
    addGroup(en ? 'Patients' : 'Patients', patients);
    if (!rows.length) {
      rows.push(el('p', 'small muted cdoc-link-empty', en ? 'No matching patient or record.' : 'Aucun patient ou dossier correspondant.'));
    }
    linkListEl.replaceChildren(...rows);
  }

  async function openLinkPicker() {
    if (!inline || !linkPicker) return;
    linkPickerOpen = true;
    linkPicker.hidden = false;
    syncAttachUi();
    renderLinkPickerList();
    linkSearchInput?.focus?.();
    try {
      if (typeof options.getLinkableRecords === 'function') {
        const records = await options.getLinkableRecords();
        linkRecords = normalizeLinkRecords(records);
      }
    } catch {
      linkRecords = { consultations: [], followups: [], patients: [] };
    }
    if (linkPickerOpen) renderLinkPickerList();
  }

  function closeLinkPicker() {
    linkPickerOpen = false;
    pendingAttach = false;
    linkSearch = '';
    if (linkSearchInput) linkSearchInput.value = '';
    if (linkPicker) linkPicker.hidden = true;
    syncAttachUi();
  }

  async function selectLinkableRecord(item) {
    if (!item) return;
    if (item.kind === 'patient') {
      const key = String(item.patientKey || item.id || '');
      selectedPatientKey = key;
      linkSearch = '';
      if (linkSearchInput) linkSearchInput.value = '';
      let ctx = null;
      try { ctx = await options.getRecordContext?.('patient', item.id); } catch { ctx = null; }
      if (!ctx) {
        ctx = {
          source: 'tools',
          patientName: item.label || '',
          patientRamq: item.patientRamq || '',
          patientPhone: item.patientPhone || '',
          patientDob: item.patientDob || '',
          reason: '',
          medications: '',
        };
      }
      linkedTarget = null;
      existingDoc = null;
      await applyContextToForm({ ...ctx, source: 'tools' }, { regenerate: true });
      setAttachStatus('');
      syncAttachUi();
      if (linkPicker) linkPicker.hidden = false;
      renderLinkPickerList();
      linkSearchInput?.focus?.();
      return;
    }
    const kind = item.kind === 'followup' ? 'followup' : 'consultation';
    let ctx = null;
    try { ctx = await options.getRecordContext?.(kind, item.id); } catch { ctx = null; }
    if (!ctx) {
      ctx = kind === 'followup'
        ? {
          source: 'followup',
          followupId: item.id,
          caseId: item.caseId || '',
          patientName: item.label || '',
          patientRamq: item.patientRamq || '',
          patientPhone: item.patientPhone || '',
        }
        : {
          source: 'consultation',
          caseId: item.caseId || item.id,
          patientName: item.label || '',
          patientRamq: item.patientRamq || '',
          patientPhone: item.patientPhone || '',
        };
    }
    ctx = { ...ctx, source: kind };
    if (kind === 'consultation') ctx.caseId = ctx.caseId || item.id;
    else ctx.followupId = ctx.followupId || item.id;
    const shouldAttach = pendingAttach;
    pendingAttach = false;
    selectedPatientKey = '';
    linkSearch = '';
    if (linkSearchInput) linkSearchInput.value = '';
    if (linkedTarget?.id !== item.id) existingDoc = null;
    linkedTarget = {
      kind,
      id: item.id,
      caseId: ctx.caseId || '',
      label: item.label || ctx.patientName || (kind === 'followup' ? (isEn() ? 'Follow-up' : 'Suivi') : 'Consultation'),
    };
    await applyContextToForm(ctx, { regenerate: true });
    linkPickerOpen = false;
    if (linkPicker) linkPicker.hidden = true;
    syncAttachUi();
    setAttachStatus('');
    options.onLinkChange?.({ target: linkedTarget, ctx: currentCtx });
    if (shouldAttach) await doAttach();
  }

  async function applyContextToForm(ctx = {}, { regenerate = true } = {}) {
    const en = isEn();
    const locale = en ? 'en' : 'fr';
    currentCtx = ctx || {};
    patientMeta = {
      name: String(currentCtx.patientName || '').trim(),
      dob: String(currentCtx.patientDob || '').trim(),
      ramq: String(currentCtx.patientRamq || '').trim(),
      sex: String(currentCtx.patientSex || '').trim(),
      phone: String(currentCtx.patientPhone || '').trim(),
    };
    const defaultPharm = options.getPharmacist?.() ?? {};
    pharmMeta = {
      name: String(pharmMeta.name || currentCtx.pharmacistName || defaultPharm.name || '').trim(),
      license: String(pharmMeta.license || currentCtx.pharmacistLicense || defaultPharm.license || '').trim(),
    };
    if (regenerate) {
      docState = buildDoctorCommunicationDraft(currentCtx, locale);
      docBodyEdited = false;
      labState = suggestLabRequisitionFromContext(currentCtx, locale);
      planState = buildPatientActionPlanDraft(currentCtx, locale);
    }
    syncCtxPill();
    populateIdentityInputs();
    populateDoctorFields();
    populateLabFields(currentCtx, null);
    populatePlanFields();
    syncNoticeTypeUi();
    setActiveTab(activeTab);
  }

  async function maybeLogArt265(doc, meta) {
    if (!doc.logToArt265 || typeof options.onLogCommunication !== 'function') return;
    const typeDef = DOCTOR_NOTICE_TYPES.find((t) => t.id === doc.noticeType) || DOCTOR_NOTICE_TYPES[4];
    await options.onLogCommunication({
      caseId: currentCtx.caseId || currentCtx.followupId || '',
      channel: doc.prescriberFax ? 'fax' : 'prescriber',
      recipient: [doc.prescriberName, doc.prescriberClinic].filter(Boolean).join(' — ') || 'Prescripteur',
      purpose: `${typeDef.labelFr}${doc.subject ? ` : ${doc.subject}` : ''}`,
      actorName: meta.pharmacistName || '',
    });
  }

  // --- PRINT BUILDERS (PURE DOM, HOSPITAL / OPQ GRADE) ---

  function buildDoctorPrintNodes(doc, meta) {
    const en = isEn();
    const typeDef = DOCTOR_NOTICE_TYPES.find((t) => t.id === doc.noticeType) || DOCTOR_NOTICE_TYPES[4];
    const sheet = el('article', 'cdoc-print-sheet cdoc-print-doctor');

    const hdr = el('header', 'cdoc-print-header');
    const left = el('div', '');
    left.append(el('h1', 'cdoc-print-title', en ? typeDef.headingEn : typeDef.headingFr));
    if (meta.pharmacyName) left.append(el('p', 'cdoc-print-pharm', meta.pharmacyName));
    const contactLine = [meta.pharmacyAddress, meta.pharmacyPhone ? `Tél. ${meta.pharmacyPhone}` : '', meta.pharmacyFax ? `Téléc. ${meta.pharmacyFax}` : ''].filter(Boolean).join(' · ');
    if (contactLine) left.append(el('p', 'cdoc-print-sub', contactLine));
    const right = el('div', 'cdoc-print-date-box');
    right.append(el('span', 'cdoc-print-lbl', 'Date'), el('strong', '', meta.date));
    hdr.append(left, right);
    sheet.append(hdr);

    const grid = el('div', 'cdoc-print-idgrid');
    const toBox = el('div', 'cdoc-print-box');
    toBox.append(el('div', 'cdoc-print-box-title', en ? 'TO PRESCRIBER' : 'DESTINATAIRE (PRESCRIPTEUR)'));
    toBox.append(el('p', '', doc.prescriberName || '—'));
    if (doc.prescriberClinic) toBox.append(el('p', 'cdoc-print-sub', doc.prescriberClinic));
    if (doc.prescriberFax) toBox.append(el('p', 'cdoc-print-sub', `${en ? 'Fax' : 'Téléc.'} : ${doc.prescriberFax}`));

    const patBox = el('div', 'cdoc-print-box');
    patBox.append(el('div', 'cdoc-print-box-title', en ? 'PATIENT' : 'PATIENT(E)'));
    patBox.append(el('p', '', meta.patientName || '—'));
    const patSub = [
      meta.patientDob ? `${en ? 'DOB' : 'DDN'} : ${meta.patientDob}` : '',
      meta.patientRamq ? `NAM : ${meta.patientRamq}` : '',
      meta.patientPhone ? `Tél. : ${meta.patientPhone}` : '',
    ].filter(Boolean).join(' · ');
    if (patSub) patBox.append(el('p', 'cdoc-print-sub', patSub));
    grid.append(toBox, patBox);
    sheet.append(grid);

    if (doc.subject) {
      const subj = el('div', 'cdoc-print-subject');
      subj.append(el('strong', '', `${en ? 'Re:' : 'Objet :'} `), document.createTextNode(doc.subject));
      sheet.append(subj);
    }

    const bodySec = el('section', 'cdoc-print-body');
    bodySec.append(el('h2', 'cdoc-print-sec-title', en ? 'Clinical summary & action / recommendation' : 'Évaluation et conduite / recommandation'));
    for (const line of String(doc.body || '').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      bodySec.append(el('p', 'cdoc-print-line', trimmed));
    }
    sheet.append(bodySec);

    if (doc.followUp) {
      const fuSec = el('section', 'cdoc-print-followup');
      fuSec.append(el('strong', '', `${en ? 'Follow-up:' : 'Suivi prévu :'} `), document.createTextNode(doc.followUp));
      sheet.append(fuSec);
    }

    if (doc.includeReplyBox) {
      const replyBox = el('section', 'cdoc-print-reply-box');
      replyBox.append(el('div', 'cdoc-print-box-title', en ? 'PRESCRIBER REPLY (FAX BACK)' : 'RÉPONSE DU PRESCRIPTEUR (RETOUR PAR TÉLÉCOPIEUR)'));
      replyBox.append(el('p', 'cdoc-print-reply-checks', en
        ? '☐ Approved as proposed    ☐ Modified (see below)    ☐ Declined'
        : '☐ Approuvé tel quel    ☐ Modifié (préciser ci-dessous)    ☐ Refusé'));
      replyBox.append(el('div', 'cdoc-print-write-line', ''));
      replyBox.append(el('p', 'cdoc-print-sub', en
        ? 'Prescriber signature & licence #: ______________________________   Date: ______________'
        : 'Signature du prescripteur et n° de permis : ______________________   Date : ____________'));
      sheet.append(replyBox);
    }

    const sig = el('footer', 'cdoc-print-sig');
    const sigLeft = el('div', '');
    sigLeft.append(
      el('p', 'cdoc-print-sig-line', `${en ? 'Pharmacist' : 'Pharmacien(ne)'} : ${meta.pharmacistName || '____________________________'}`),
      el('p', 'cdoc-print-sub', `${en ? 'OPQ Licence #' : 'N° permis OPQ'} : ${meta.pharmacistLicense || '____________'}   ·   Signature : ________________________`),
    );
    sig.append(sigLeft);
    sig.append(el('p', 'cdoc-print-legal', en
      ? 'Confidential clinical communication — verify applicability and contact the pharmacy for any question.'
      : 'Document clinique confidentiel — merci de communiquer avec la pharmacie pour toute question.'));
    sheet.append(sig);
    return [sheet];
  }

  function buildLabPrintNodes(selectedIds, meta) {
    const en = isEn();
    const selectedSet = new Set(selectedIds);
    const lab = readLabFromInputs();
    const fasting = lab.fasting;
    const trough = lab.trough;
    const urgent = lab.urgent;
    const targetDate = lab.date;
    const indication = lab.indication;
    const otherTests = lab.other;

    const sheet = el('article', 'cdoc-print-sheet cdoc-print-lab');

    const banner = el('header', 'cdoc-lab-hosp-header');
    const bLeft = el('div', 'cdoc-lab-hosp-brand');
    bLeft.append(
      el('div', 'cdoc-lab-hosp-kicker', en ? 'OUTPATIENT LABORATORY TEST REQUISITION' : 'DEMANDE D’ANALYSES DE LABORATOIRE — CLIENTÈLE EXTERNE'),
      el('h1', 'cdoc-lab-hosp-title', en ? 'Community Pharmacy Requisition (Biochemistry · Hematology · Microbiology)' : 'Requête d’analyses de laboratoire (Biochimie · Hématologie · Microbiologie)'),
    );
    const bRight = el('div', 'cdoc-lab-hosp-date');
    bRight.append(
      el('div', '', `${en ? 'Date' : 'Date'} : ${meta.date}`),
      el('div', urgent ? 'cdoc-lab-hosp-urgent' : '', urgent ? '☑ URGENT / STAT' : '☐ Routine  ☐ Urgent'),
    );
    banner.append(bLeft, bRight);
    sheet.append(banner);

    const idGrid = el('div', 'cdoc-lab-hosp-idgrid');
    const patBox = el('div', 'cdoc-lab-hosp-box');
    patBox.append(el('div', 'cdoc-lab-hosp-box-hd', en ? 'PATIENT IDENTIFICATION' : 'IDENTIFICATION DU PATIENT'));
    patBox.append(el('div', 'cdoc-lab-hosp-row', `${en ? 'Name' : 'Nom, prénom'} : ${meta.patientName || '____________________________'}`));
    patBox.append(el('div', 'cdoc-lab-hosp-row', `${en ? 'RAMQ' : 'NAM (RAMQ)'} : ${meta.patientRamq || '________________'}   ${en ? 'DOB' : 'DDN'} : ${meta.patientDob || '__________'}`));
    patBox.append(el('div', 'cdoc-lab-hosp-row', `${en ? 'Phone' : 'Téléphone'} : ${meta.patientPhone || '________________'}   ${en ? 'Sex' : 'Sexe'} : ☐ F  ☐ M`));

    const rxBox = el('div', 'cdoc-lab-hosp-box');
    rxBox.append(el('div', 'cdoc-lab-hosp-box-hd', en ? 'ORDERING PHARMACIST / RETURN COPY' : 'PHARMACIEN PRESCRIPTEUR / RETOUR DES RÉSULTATS'));
    rxBox.append(el('div', 'cdoc-lab-hosp-row', `${meta.pharmacistName || '________________________'}  ·  OPQ # ${meta.pharmacistLicense || '________'}`));
    rxBox.append(el('div', 'cdoc-lab-hosp-row', meta.pharmacyName || '________________________________'));
    rxBox.append(el('div', 'cdoc-lab-hosp-row', [meta.pharmacyAddress, meta.pharmacyPhone ? `Tél. ${meta.pharmacyPhone}` : '', meta.pharmacyFax ? `Téléc. ${meta.pharmacyFax}` : ''].filter(Boolean).join(' · ') || 'Tél. : ____________  Téléc. : ____________'));
    idGrid.append(patBox, rxBox);
    sheet.append(idGrid);

    const clinStrip = el('div', 'cdoc-lab-hosp-clin');
    clinStrip.append(
      el('div', 'cdoc-lab-hosp-flags', `${fasting ? '☑' : '☐'} ${en ? 'Fasting (8–12 h)' : 'À jeun (8–12 h)'}     ${trough ? '☑' : '☐'} ${en ? 'Trough / pre-dose' : 'Prélèvement creux / avant dose'}     ${targetDate ? `${en ? 'Target date' : 'Délai souhaité'} : ${targetDate}` : ''}`),
      el('div', 'cdoc-lab-hosp-ind', `${en ? 'Clinical indication / medications:' : 'Renseignements cliniques / médicaments :'} ${indication || '—'}`),
    );
    sheet.append(clinStrip);

    const matrix = el('div', 'cdoc-lab-hosp-matrix');
    for (const dept of LAB_DEPARTMENTS) {
      const col = el('section', 'cdoc-lab-hosp-dept');
      col.append(el('div', 'cdoc-lab-hosp-dept-hd', en ? dept.labelEn : dept.labelFr));
      const deptTests = LAB_TESTS.filter((t) => t.dept === dept.id);
      for (const test of deptTests) {
        const checked = selectedSet.has(test.id);
        const row = el('div', `cdoc-lab-hosp-item${checked ? ' is-checked' : ''}`);
        row.append(
          el('span', 'cdoc-lab-hosp-box-mark', checked ? '☑' : '☐'),
          el('span', 'cdoc-lab-hosp-test-lbl', en ? test.labelEn : test.labelFr),
          el('span', 'cdoc-lab-hosp-test-code', test.code),
        );
        col.append(row);
      }
      matrix.append(col);
    }
    sheet.append(matrix);

    const otherBox = el('div', 'cdoc-lab-hosp-other');
    otherBox.append(el('strong', '', `${en ? 'Other tests / specimen notes:' : 'Autres analyses / site / précisions :'} `), document.createTextNode(otherTests || ''));
    sheet.append(otherBox);

    const foot = el('footer', 'cdoc-lab-hosp-foot');
    const specimenBox = el('div', 'cdoc-lab-hosp-foot-cell');
    specimenBox.append(
      el('div', 'cdoc-lab-hosp-box-hd', en ? 'SPECIMEN COLLECTION (LAB USE)' : 'PRÉLÈVEMENT (USAGE DU CENTRE)'),
      el('div', 'cdoc-lab-hosp-row', en ? 'Date: __________  Time: ______  By: ____________' : 'Date : __________  Heure : ______  Prélevé par : ________'),
    );
    const sigBox = el('div', 'cdoc-lab-hosp-foot-cell');
    sigBox.append(
      el('div', 'cdoc-lab-hosp-box-hd', en ? 'PHARMACIST SIGNATURE' : 'SIGNATURE DU PHARMACIEN'),
      el('div', 'cdoc-lab-hosp-row', `Signature : ________________________   Date : ${meta.date}`),
    );
    foot.append(specimenBox, sigBox);
    sheet.append(foot);

    sheet.append(el('p', 'cdoc-print-legal', en
      ? 'Bring your RAMQ card to your lab appointment (Clic Santé / CLSC). Verify local OPTiLAB cluster form requirements as needed. Emergency: 911 · Info-Santé: 811.'
      : 'Apportez votre carte d’assurance maladie (RAMQ) au rendez-vous (Clic Santé / CLSC). Vérifiez les exigences locales de votre grappe OPTiLAB au besoin. Urgence : 911 · Info-Santé : 811.'));
    return [sheet];
  }

  function buildPatientPlanPrintNodes(plan, meta) {
    const en = isEn();
    const sheet = el('article', 'cdoc-print-sheet cdoc-print-patient');

    const hdr = el('header', 'cdoc-print-header');
    const left = el('div', '');
    left.append(el('h1', 'cdoc-print-title', en ? 'Your Pharmacy Action Plan' : 'Votre plan d’action — Pharmacie'));
    if (meta.pharmacyName) {
      left.append(el('p', 'cdoc-print-pharm', `${meta.pharmacyName}${meta.pharmacyPhone ? ` · ${meta.pharmacyPhone}` : ''}`));
    }
    const right = el('div', 'cdoc-print-date-box');
    right.append(el('span', 'cdoc-print-lbl', 'Date'), el('strong', '', meta.date));
    hdr.append(left, right);
    sheet.append(hdr);

    if (meta.patientName || plan.title) {
      const sub = el('div', 'cdoc-print-subject');
      sub.textContent = [meta.patientName, plan.title].filter(Boolean).join(' — ');
      sheet.append(sub);
    }

    const mkSec = (num, titleFr, titleEn, textVal, extraCls = '') => {
      if (!textVal) return null;
      const sec = el('section', `cdoc-pat-sec${extraCls ? ` ${extraCls}` : ''}`);
      sec.append(el('h2', 'cdoc-pat-sec-title', `${num}. ${en ? titleEn : titleFr}`));
      for (const line of String(textVal).split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        sec.append(el('p', 'cdoc-print-line', trimmed));
      }
      return sec;
    };

    const blocks = [
      mkSec(1, 'Votre plan aujourd’hui', 'What we decided today', plan.summary),
      mkSec(2, 'Comment suivre votre traitement', 'How to take your treatment', plan.howToTake),
      mkSec(3, 'À quoi vous attendre', 'What to expect', plan.whatToExpect),
      mkSec(4, 'Quand consulter rapidement (signaux d’alarme)', 'When to seek urgent help', plan.redFlags, 'is-safety'),
    ].filter(Boolean);
    sheet.append(...blocks);

    if (plan.nextFollowUp) {
      const fu = el('div', 'cdoc-pat-next');
      fu.append(el('strong', '', `${en ? 'Next follow-up:' : 'Prochain suivi :'} `), document.createTextNode(plan.nextFollowUp));
      sheet.append(fu);
    }

    sheet.append(el('footer', 'cdoc-pat-footer', en
      ? `Emergency: call 911 · Non-urgent health advice: Info-Santé 811${meta.pharmacistName ? ` · Pharmacist: ${meta.pharmacistName}` : ''}`
      : `Urgence : composez le 911 · Questions de santé non urgentes : Info-Santé 811${meta.pharmacistName ? ` · Pharmacien(ne) : ${meta.pharmacistName}` : ''}`));
    return [sheet];
  }

  async function runAiAssist(tab) {
    if (aiBusy) return;
    if (typeof options.invokeDocAi !== 'function') {
      setStatus(isEn() ? 'AI assistant unavailable — edit directly.' : 'Assistant IA non disponible — modifiez directement.');
      return;
    }
    const en = isEn();
    aiBusy = true;
    const btnId = tab === 'lab' ? 'cdoc-lab-ai' : (tab === 'doctor' ? 'cdoc-md-ai' : 'cdoc-plan-ai');
    const btn = q(btnId);
    if (btn) btn.disabled = true;
    setStatus(en ? 'Drafting concise clinical content…' : 'Rédaction concise en cours…');
    try {
      const systemInstruction = buildClinicalDocAiInstruction(tab, en ? 'en' : 'fr');
      // Strictly de-identified context only — ZERO patient name, RAMQ, DOB, phone, or prescriber details!
      const safeContext = {
        source: currentCtx.source || 'consultation',
        act: currentCtx.act || '',
        category: currentCtx.category || '',
        outcome: currentCtx.outcome || '',
        urgency: currentCtx.urgency || '',
        reason: currentCtx.reason || '',
        note: currentCtx.note || '',
        origNote: currentCtx.origNote || '',
        assessment: currentCtx.assessment || '',
        medications: currentCtx.medications || '',
        nextDueOn: currentCtx.nextDueOn || '',
        nextNote: currentCtx.nextNote || '',
        noticeType: tab === 'doctor' ? (docState?.noticeType || 'opinion') : undefined,
      };
      const rawText = await options.invokeDocAi({ tab, systemInstruction, context: safeContext });
      if (!rawText) {
        setStatus(en ? 'AI unavailable — deterministic draft kept.' : 'IA indisponible — ébauche locale conservée.');
        return;
      }
      if (tab === 'lab') {
        const parsed = parseAiLabSuggestion(rawText);
        if (!parsed || parsed.testIds.length === 0) {
          setStatus(en ? 'No additional tests suggested.' : 'Aucune analyse supplémentaire suggérée.');
          return;
        }
        applyLabChecks(parsed.testIds);
        if (q('cdoc-lab-fasting')) q('cdoc-lab-fasting').checked = parsed.fasting;
        if (q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = parsed.trough;
        if (q('cdoc-lab-urgent')) q('cdoc-lab-urgent').checked = parsed.urgent;
        if (parsed.indication && q('cdoc-lab-indication')) q('cdoc-lab-indication').value = parsed.indication;
        if (parsed.otherTests && q('cdoc-lab-other')) q('cdoc-lab-other').value = parsed.otherTests;
        setStatus(en ? `AI selected ${parsed.testIds.length} test(s) — verify before printing.` : `IA : ${parsed.testIds.length} analyse(s) cochée(s) — vérifiez avant d’imprimer.`);
        return;
      }
      const cleaned = String(rawText).trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      const parsed = (s !== -1 && e > s) ? JSON.parse(cleaned.slice(s, e + 1)) : null;
      if (!parsed || typeof parsed !== 'object') {
        setStatus(en ? 'AI response unreadable — draft unchanged.' : 'Réponse IA illisible — ébauche conservée.');
        return;
      }
      if (tab === 'doctor') {
        if (parsed.subject && q('cdoc-md-subject')) q('cdoc-md-subject').value = String(parsed.subject).trim();
        if (parsed.body && q('cdoc-md-body')) q('cdoc-md-body').value = String(parsed.body).trim();
        if (parsed.followUp && q('cdoc-md-followup')) q('cdoc-md-followup').value = String(parsed.followUp).trim();
        setStatus(en ? 'Concise doctor notice updated — review before printing.' : 'Avis médecin affiné — révisez avant d’imprimer.');
      } else if (tab === 'patient') {
        if (parsed.summary && q('cdoc-plan-summary')) q('cdoc-plan-summary').value = String(parsed.summary).trim();
        if (parsed.howToTake && q('cdoc-plan-how')) q('cdoc-plan-how').value = String(parsed.howToTake).trim();
        if (parsed.whatToExpect && q('cdoc-plan-expect')) q('cdoc-plan-expect').value = String(parsed.whatToExpect).trim();
        if (parsed.redFlags && q('cdoc-plan-redflags')) q('cdoc-plan-redflags').value = String(parsed.redFlags).trim();
        setStatus(en ? 'Plain-language plan updated — review before printing.' : 'Plan patient simplifié — révisez avant d’imprimer.');
      }
    } catch {
      setStatus(en ? 'AI temporarily unavailable — edit directly.' : 'IA temporairement indisponible — modifiez directement.');
    } finally {
      aiBusy = false;
      if (btn) btn.disabled = false;
    }
  }

  async function doAttach() {
    const en = isEn();
    if (activeTab === 'patient') return false;
    if (!linkedTarget?.id) {
      if (inline) {
        pendingAttach = true;
        await openLinkPicker();
      } else {
        setAttachStatus(en ? 'No record linked for this document.' : 'Aucun dossier lié pour ce document.', true);
      }
      return false;
    }
    if (typeof options.onAttachDoc !== 'function') {
      setAttachStatus(en ? 'Local vault unavailable — attachment not saved.' : 'Dossier local indisponible — pièce jointe non enregistrée.', true);
      return false;
    }
    const meta = readMetaFromInputs();
    const kind = activeTab === 'lab' ? 'lab' : 'doctor';
    let title = '';
    let summary = '';
    let payload;
    if (kind === 'doctor') {
      const d = readDoctorFromInputs();
      const typeDef = DOCTOR_NOTICE_TYPES.find((t) => t.id === d.noticeType) || DOCTOR_NOTICE_TYPES[4];
      title = d.subject || (en ? typeDef.labelEn : typeDef.labelFr);
      summary = truncateText(d.body || d.followUp, 500);
      payload = {
        noticeType: d.noticeType,
        prescriberName: d.prescriberName,
        prescriberFax: d.prescriberFax,
        prescriberClinic: d.prescriberClinic,
        subject: d.subject,
        body: d.body,
        followUp: d.followUp,
        includeFollowUp: Boolean(d.followUp) || Boolean(existingDoc?.payload?.includeFollowUp),
        nextDueOn: String(currentCtx.nextDueOn || existingDoc?.payload?.nextDueOn || ''),
        includeReplyBox: Boolean(d.includeReplyBox),
        logToArt265: Boolean(d.logToArt265),
      };
    } else {
      const lab = readLabFromInputs();
      const labels = lab.selectedIds
        .map((id) => {
          const def = LAB_TEST_MAP.get(id);
          return def ? (en ? def.labelEn : def.labelFr) : id;
        })
        .filter(Boolean);
      title = labels.slice(0, 3).join(', ') || lab.other || (en ? 'Lab requisition' : 'Requête labo');
      const flagBits = [
        lab.fasting ? (en ? 'Fasting' : 'À jeun') : '',
        lab.trough ? (en ? 'Trough' : 'Creux') : '',
        lab.urgent ? 'URGENT' : '',
      ].filter(Boolean).join(' · ');
      summary = truncateText([lab.indication, flagBits, lab.other].filter(Boolean).join(' · '), 500);
      payload = {
        selectedIds: lab.selectedIds,
        otherText: lab.other,
        urgency: lab.urgent ? 'urgent' : 'routine',
        fasting: Boolean(lab.fasting),
        trough: Boolean(lab.trough),
        clinicalIndication: lab.indication,
        copyPrescriber: Boolean(existingDoc?.payload?.copyPrescriber),
        copyPrescriberFax: String(existingDoc?.payload?.copyPrescriberFax || ''),
        date: lab.date,
        urgent: Boolean(lab.urgent),
      };
    }
    const source = existingDoc?.source || (inline ? 'tools' : (currentCtx.source === 'followup' ? 'followup' : 'consultation'));
    const doc = {
      ...(existingDoc?.id ? { id: existingDoc.id } : {}),
      ...(existingDoc?.createdAt ? { createdAt: existingDoc.createdAt } : {}),
      kind,
      source,
      title,
      summary,
      patientName: meta.patientName,
      patientRamq: meta.patientRamq,
      patientDob: meta.patientDob,
      payload,
    };
    const target = linkedTarget;
    setAttachStatus(en ? 'Saving attachment…' : 'Enregistrement de la pièce jointe…');
    let reply = null;
    try {
      reply = await options.onAttachDoc({
        targetKind: target.kind,
        targetId: target.id,
        caseId: target.caseId || currentCtx.caseId || '',
        doc,
        context: {
          source: currentCtx.source || source,
          caseId: currentCtx.caseId || '',
          followupId: currentCtx.followupId || '',
        },
      });
    } catch {
      reply = null;
    }
    if (!reply?.ok) {
      const code = reply?.code || 'attach-failed';
      setAttachStatus(en ? `Attachment failed (${code}).` : `Échec de la pièce jointe (${code}).`, true);
      return false;
    }
    existingDoc = reply.doc || doc;
    syncAttachUi();
    setAttachStatus(en ? '✓ Attached to record' : '✓ Joint au dossier');
    options.onClinicalDocsChanged?.({
      action: 'attach',
      targetKind: target.kind,
      targetId: target.id,
      caseId: target.caseId || currentCtx.caseId || '',
      doc: existingDoc,
    });
    return true;
  }

  async function handleAttachClick() {
    if (!linkedTarget) {
      if (inline) {
        pendingAttach = true;
        await openLinkPicker();
      } else {
        setAttachStatus(isEn() ? 'No record linked for this document.' : 'Aucun dossier lié pour ce document.', true);
      }
      return;
    }
    await doAttach();
  }

  function bindEvents() {
    if (!inline) q('cdoc-close')?.addEventListener('click', () => rootEl.close?.());
    for (const btn of rootEl.querySelectorAll('.cdoc-tab-btn')) {
      btn.addEventListener('click', () => setActiveTab(btn.dataset.cdocTab));
    }
    q('cdoc-md-body')?.addEventListener('input', () => { docBodyEdited = true; });
    const types = q('cdoc-doc-types');
    if (types) {
      for (const chip of types.querySelectorAll('.chip')) {
        chip.addEventListener('click', () => {
          const nextType = chip.dataset.noticeType || 'opinion';
          const regenerated = buildDoctorCommunicationDraft(currentCtx, isEn() ? 'en' : 'fr', { overrideNoticeType: nextType });
          docState = {
            ...(docState || {}),
            noticeType: nextType,
            includeReplyBox: regenerated.includeReplyBox,
          };
          syncNoticeTypeUi();
          if (q('cdoc-md-reply-box')) {
            q('cdoc-md-reply-box').checked = Boolean(regenerated.includeReplyBox);
          }
          if (!docBodyEdited) {
            if (q('cdoc-md-subject')) q('cdoc-md-subject').value = regenerated.subject;
            if (q('cdoc-md-body')) q('cdoc-md-body').value = regenerated.body;
            if (q('cdoc-md-followup')) q('cdoc-md-followup').value = regenerated.followUp;
          }
        });
      }
    }
    q('cdoc-lab-grid')?.addEventListener('change', () => syncLabCount());
    const panels = q('cdoc-lab-panels');
    if (panels) {
      for (const pBtn of panels.querySelectorAll('.cdoc-panel-chip')) {
        pBtn.addEventListener('click', () => {
          const panel = LAB_QUICK_PANELS.find((x) => x.id === pBtn.dataset.labPanel);
          if (!panel) return;
          const current = new Set(syncLabCount());
          const allPresent = panel.tests.every((id) => current.has(id));
          if (allPresent) {
            for (const id of panel.tests) current.delete(id);
          } else {
            for (const id of panel.tests) current.add(id);
            if (panel.trough && q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = true;
            const ind = q('cdoc-lab-indication');
            if (ind && !ind.value.trim()) ind.value = isEn() ? panel.indicationEn : panel.indicationFr;
          }
          applyLabChecks([...current]);
        });
      }
    }
    q('cdoc-lab-clear')?.addEventListener('click', () => {
      applyLabChecks([]);
      if (q('cdoc-lab-fasting')) q('cdoc-lab-fasting').checked = false;
      if (q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = false;
      if (q('cdoc-lab-urgent')) q('cdoc-lab-urgent').checked = false;
      if (q('cdoc-lab-other')) q('cdoc-lab-other').value = '';
    });

    q('cdoc-unverified-clean')?.addEventListener('click', () => {
      for (const id of activeTabTextFieldIds()) {
        const fieldEl = q(id);
        if (fieldEl && typeof fieldEl.value === 'string') {
          fieldEl.value = stripUnverifiedTraceMarkers(fieldEl.value);
        }
      }
      syncUnverifiedGateUi();
      setStatus(isEn() ? 'Unverified markers cleared after review.' : 'Marqueurs non vérifiés retirés après révision.');
    });
    for (const id of ['cdoc-md-subject', 'cdoc-md-body', 'cdoc-md-followup', 'cdoc-lab-indication', 'cdoc-lab-other', 'cdoc-plan-title', 'cdoc-plan-summary', 'cdoc-plan-how', 'cdoc-plan-expect', 'cdoc-plan-redflags', 'cdoc-plan-next']) {
      q(id)?.addEventListener('input', () => { syncUnverifiedGateUi(); });
    }

    q('cdoc-md-print')?.addEventListener('click', () => {
      if (!requireUnverifiedExportApproval()) return;
      const doc = readDoctorFromInputs();
      const meta = readMetaFromInputs();
      void maybeLogArt265(doc, meta).catch(() => null);
      openClinicalPrintHost('clinical-doc-md', buildDoctorPrintNodes(doc, meta));
      setStatus(isEn() ? 'Print / Save PDF dialog opened.' : 'Fenêtre d’impression / PDF ouverte.');
    });
    q('cdoc-md-copy')?.addEventListener('click', async () => {
      if (!requireUnverifiedExportApproval()) return;
      const doc = readDoctorFromInputs();
      const meta = readMetaFromInputs();
      const ok = await copyText(formatDoctorPlainText(doc, meta, isEn() ? 'en' : 'fr'));
      if (ok) await maybeLogArt265(doc, meta);
      setStatus(ok ? (isEn() ? 'Doctor notice copied.' : 'Avis médecin copié.') : (isEn() ? 'Copy failed.' : 'Copie impossible.'));
    });
    q('cdoc-md-ai')?.addEventListener('click', () => { void runAiAssist('doctor'); });

    q('cdoc-lab-print')?.addEventListener('click', () => {
      if (!requireUnverifiedExportApproval()) return;
      const lab = readLabFromInputs();
      if (lab.selectedIds.length === 0 && !lab.other) {
        setStatus(isEn() ? 'Select at least one test (or enter one in Other tests).' : 'Cochez au moins une analyse (ou précisez dans Autres analyses).');
        return;
      }
      const meta = readMetaFromInputs();
      openClinicalPrintHost('clinical-doc-lab', buildLabPrintNodes(lab.selectedIds, meta));
      setStatus(isEn() ? 'Lab requisition PDF ready.' : 'Requête d’analyses prête à imprimer / enregistrer en PDF.');
    });
    q('cdoc-lab-copy')?.addEventListener('click', async () => {
      if (!requireUnverifiedExportApproval()) return;
      const en = isEn();
      const lab = readLabFromInputs();
      const labels = lab.selectedIds.map((id) => {
        const def = LAB_TEST_MAP.get(id);
        return def ? `${en ? def.labelEn : def.labelFr} (${def.code})` : id;
      });
      if (lab.other) labels.push(lab.other);
      const flags = [
        lab.fasting ? (en ? 'Fasting 8–12h' : 'À jeun (8–12 h)') : '',
        lab.trough ? (en ? 'Trough / pre-dose' : 'Creux / avant dose') : '',
        lab.urgent ? 'URGENT' : '',
      ].filter(Boolean).join(' · ');
      const txt = [
        en ? 'LABORATORY REQUISITION' : 'REQUÊTE D’ANALYSES DE LABORATOIRE',
        labels.length ? labels.map((l) => `• ${l}`).join('\n') : '—',
        flags ? `${en ? 'Conditions' : 'Conditions'} : ${flags}` : '',
        lab.indication ? `${en ? 'Indication' : 'Indication'} : ${lab.indication}` : '',
      ].filter(Boolean).join('\n');
      const ok = await copyText(txt);
      setStatus(ok ? (en ? 'Lab list copied.' : 'Liste d’analyses copiée.') : (en ? 'Copy failed.' : 'Copie impossible.'));
    });
    q('cdoc-lab-ai')?.addEventListener('click', () => { void runAiAssist('lab'); });

    q('cdoc-plan-print')?.addEventListener('click', () => {
      if (!requireUnverifiedExportApproval()) return;
      const plan = readPlanFromInputs();
      const meta = readMetaFromInputs();
      openClinicalPrintHost('clinical-doc-plan', buildPatientPlanPrintNodes(plan, meta));
      setStatus(isEn() ? 'Patient Action Plan PDF ready.' : 'Plan d’action patient prêt à imprimer / PDF.');
    });
    q('cdoc-plan-copy')?.addEventListener('click', async () => {
      if (!requireUnverifiedExportApproval()) return;
      const plan = readPlanFromInputs();
      const meta = readMetaFromInputs();
      const ok = await copyText(formatPatientActionPlainText(plan, meta, isEn() ? 'en' : 'fr'));
      setStatus(ok ? (en ? 'Plain-language plan copied.' : 'Plan patient copié.') : (isEn() ? 'Copy failed.' : 'Copie impossible.'));
    });
    const shareDocToTeam = (docTab, target) => {
      const en = isEn();
      if (typeof options.onShareToTeam !== 'function') {
        setStatus(en ? 'Team sharing unavailable.' : 'Partage à l’équipe indisponible.');
        return;
      }
      const meta = readMetaFromInputs();
      const patientLabel = meta.patientName || currentCtx.patientName || (en ? 'Patient' : 'Patient');
      const sourceKind = currentCtx.source === 'followup' ? 'followup' : 'consultation';
      const recordId = sourceKind === 'followup'
        ? (currentCtx.followupId || currentCtx.caseId || '')
        : (currentCtx.caseId || currentCtx.followupId || '');
      if (!recordId) {
        setStatus(en ? 'Link a patient record first before sharing.' : 'Liez d’abord un dossier patient avant de partager.');
        return;
      }
      const caseId = currentCtx.caseId || '';
      if (docTab === 'doctor') {
        const doc = readDoctorFromInputs();
        const faxBit = doc.prescriberFax ? ` (${en ? 'fax' : 'téléc.'} ${doc.prescriberFax})` : '';
        const prescBit = doc.prescriberName ? ` — ${doc.prescriberName}` : '';
        const subjBit = doc.subject ? ` : ${doc.subject}` : '';
        const defaultText = en
          ? `Fax MD notice${prescBit}${faxBit}${subjBit}`
          : `Télécopier avis MD${prescBit}${faxBit}${subjBit}`;
        const linkMeta = [doc.subject || (en ? 'MD notice' : 'Avis MD'), doc.prescriberFax ? `Fax ${doc.prescriberFax}` : ''].filter(Boolean).join(' · ');
        if (!inline) rootEl.close?.();
        void options.onShareToTeam({
          target,
          kind: 'avis-md',
          subKind: sourceKind,
          recordId,
          caseId,
          label: patientLabel,
          meta: linkMeta,
          defaultText,
        });
        return;
      }
      if (docTab === 'lab') {
        const lab = readLabFromInputs();
        const codes = lab.selectedIds.map((id) => LAB_TEST_MAP.get(id)?.code || id).slice(0, 6);
        if (lab.other) codes.push(lab.other.slice(0, 40));
        const codesStr = codes.join(', ');
        const defaultText = en
          ? `Print lab requisition${codesStr ? ` (${codesStr})` : ''}`
          : `Imprimer requête labo${codesStr ? ` (${codesStr})` : ''}`;
        const linkMeta = [codesStr || (en ? 'Lab requisition' : 'Requête labo'), lab.date].filter(Boolean).join(' · ');
        if (!inline) rootEl.close?.();
        void options.onShareToTeam({
          target,
          kind: 'lab-req',
          subKind: sourceKind,
          recordId,
          caseId,
          label: patientLabel,
          meta: linkMeta,
          defaultText,
        });
        return;
      }
      const plan = readPlanFromInputs();
      const titleBit = plan.title ? ` — ${plan.title}` : '';
      const defaultText = en
        ? `Hand out patient action plan${titleBit}`
        : `Remettre plan d’action patient${titleBit}`;
      if (!inline) rootEl.close?.();
      void options.onShareToTeam({
        target,
        kind: 'patient-plan',
        subKind: sourceKind,
        recordId,
        caseId,
        label: patientLabel,
        meta: plan.title || (en ? 'Patient plan' : 'Plan patient'),
        defaultText,
      });
    };

    q('cdoc-md-agenda')?.addEventListener('click', () => shareDocToTeam('doctor', 'agenda'));
    q('cdoc-md-chat')?.addEventListener('click', () => shareDocToTeam('doctor', 'chat'));
    q('cdoc-lab-agenda')?.addEventListener('click', () => shareDocToTeam('lab', 'agenda'));
    q('cdoc-lab-chat')?.addEventListener('click', () => shareDocToTeam('lab', 'chat'));
    q('cdoc-plan-agenda')?.addEventListener('click', () => shareDocToTeam('patient', 'agenda'));
    q('cdoc-plan-chat')?.addEventListener('click', () => shareDocToTeam('patient', 'chat'));
    q('cdoc-plan-ai')?.addEventListener('click', () => { void runAiAssist('patient'); });
  }

  function open(ctx = {}, { initialTab = 'doctor', singleMode: isSingle = true, existingDoc: incomingDoc = null } = {}) {
    const en = isEn();
    const locale = en ? 'en' : 'fr';
    singleMode = Boolean(isSingle);
    currentCtx = ctx || {};
    existingDoc = incomingDoc && typeof incomingDoc === 'object' ? incomingDoc : null;
    activeTab = tabs.includes(initialTab) ? initialTab : tabs[0];

    const source = currentCtx.source === 'followup' ? 'followup' : (currentCtx.source === 'consultation' ? 'consultation' : '');
    const targetId = source === 'followup'
      ? String(currentCtx.followupId || '').trim()
      : (source === 'consultation' ? String(currentCtx.caseId || '').trim() : '');
    if (targetId) {
      linkedTarget = {
        kind: source,
        id: targetId,
        caseId: String(currentCtx.caseId || '').trim(),
        label: String(currentCtx.patientName || '').trim(),
      };
    } else {
      linkedTarget = null;
    }

    patientMeta = {
      name: String(existingDoc?.patientName || currentCtx.patientName || '').trim(),
      dob: String(existingDoc?.patientDob || currentCtx.patientDob || '').trim(),
      ramq: String(existingDoc?.patientRamq || currentCtx.patientRamq || '').trim(),
      sex: String(currentCtx.patientSex || '').trim(),
      phone: String(currentCtx.patientPhone || '').trim(),
    };
    const defaultPharm = options.getPharmacist?.() ?? {};
    pharmMeta = {
      name: String(currentCtx.pharmacistName || defaultPharm.name || '').trim(),
      license: String(currentCtx.pharmacistLicense || defaultPharm.license || '').trim(),
    };

    docState = buildDoctorCommunicationDraft(currentCtx, locale);
    docBodyEdited = false;
    labState = suggestLabRequisitionFromContext(currentCtx, locale);
    planState = buildPatientActionPlanDraft(currentCtx, locale);

    if (existingDoc) {
      if (existingDoc.kind === 'lab') {
        activeTab = 'lab';
        const p = existingDoc.payload && typeof existingDoc.payload === 'object' ? existingDoc.payload : {};
        labState = {
          ...labState,
          testIds: Array.isArray(p.selectedIds) ? p.selectedIds : [],
          fasting: Boolean(p.fasting),
          trough: Boolean(p.trough),
          urgent: p.urgency === 'urgent' || p.urgent === true,
          indication: String(p.clinicalIndication ?? p.indication ?? ''),
          otherTests: String(p.otherText ?? p.otherTests ?? ''),
        };
      } else {
        activeTab = 'doctor';
        const p = existingDoc.payload && typeof existingDoc.payload === 'object' ? existingDoc.payload : {};
        docState = {
          ...docState,
          noticeType: p.noticeType || docState.noticeType,
          prescriberName: p.prescriberName ?? docState.prescriberName,
          prescriberFax: p.prescriberFax ?? docState.prescriberFax,
          prescriberClinic: p.prescriberClinic ?? docState.prescriberClinic,
          subject: p.subject ?? docState.subject,
          body: p.body ?? docState.body,
          followUp: p.followUp ?? (typeof p.includeFollowUp === 'string' ? p.includeFollowUp : docState.followUp),
          includeReplyBox: p.includeReplyBox !== undefined ? Boolean(p.includeReplyBox) : docState.includeReplyBox,
          logToArt265: p.logToArt265 !== false,
        };
        docBodyEdited = true;
      }
    }
    if (!tabs.includes(activeTab)) activeTab = tabs[0];

    applyLang();
    syncCtxPill();
    populateIdentityInputs();
    populateDoctorFields();
    populateLabFields(currentCtx, existingDoc);
    populatePlanFields();
    setActiveTab(activeTab);
    if (existingDoc) setAttachStatus(en ? '✓ Attached to record' : '✓ Joint au dossier');
    else setAttachStatus('');
    syncAttachUi();
    if (!inline && !rootEl.open) rootEl.showModal?.();
  }

  buildDom();
  applyLang();
  return {
    open,
    applyLang,
    applyContext: (ctx) => applyContextToForm(ctx || {}, { regenerate: true }),
    reset() {
      currentCtx = {};
      linkedTarget = null;
      existingDoc = null;
      pendingAttach = false;
      selectedPatientKey = '';
      linkSearch = '';
      if (linkSearchInput) linkSearchInput.value = '';
      patientMeta = { name: '', dob: '', ramq: '', sex: '', phone: '' };
      populateIdentityInputs();
      setAttachStatus('');
      syncAttachUi();
      setStatus('');
    },
    getExistingDoc: () => existingDoc,
  };
}

export function mountClinicalDocsModal(dialogEl, options = {}) {
  if (!dialogEl) return null;
  const workspace = createClinicalDocsWorkspace(dialogEl, options, {
    prefix: 'cdoc',
    inline: false,
    tabs: ['doctor', 'lab', 'patient'],
  });
  return {
    open(ctx = {}, opts = {}) {
      workspace.open(ctx, {
        initialTab: opts.initialTab || 'doctor',
        singleMode: opts.singleMode !== false,
        existingDoc: opts.existingDoc || null,
      });
    },
    applyLang: workspace.applyLang,
    reset: workspace.reset,
  };
}

export function mountClinicalDocsInline(hostEl, options = {}) {
  if (!hostEl) return null;
  const kind = options.kind === 'lab' ? 'lab' : 'doctor';
  const workspace = createClinicalDocsWorkspace(hostEl, options, {
    prefix: `cdoc-inline-${kind}`,
    inline: true,
    kind,
    tabs: [kind],
  });
  workspace.open({}, { initialTab: kind, singleMode: true });
  return workspace;
}
