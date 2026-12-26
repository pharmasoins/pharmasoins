// Unified Clinical Outbound Documents modal for Pharmasoins (/tableau):
// - Tab 1: Avis / Communication au prescripteur (fax-ready 1-page PDF + plain text)
// - Tab 2: Requête d'analyses de laboratoire (hospital-style OPTiLAB 1-page PDF + deterministic & optional AI auto-populate)
// - Tab 3: Plan d'action patient (Consultations & Suivis — printable 1-page PDF + plain-language text)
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

export function mountClinicalDocsModal(dialogEl, options = {}) {
  if (!dialogEl) return null;

  let activeTab = 'doctor';
  let singleMode = true; // 'doctor' | 'lab' | 'patient'
  let currentCtx = {};
  let docState = null;
  let labState = null;
  let planState = null;
  let patientMeta = { name: '', dob: '', ramq: '', sex: '', phone: '' };
  let pharmMeta = { name: '', license: '' };
  let aiBusy = false;
  let docBodyEdited = false;

  const q = (id) => dialogEl.querySelector(`#${id}`);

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

  function buildDialogDom() {
    dialogEl.replaceChildren();

    const head = el('div', 'dashboard-topbar cdoc-head');
    const titleWrap = el('div', 'cdoc-title-wrap');
    const title = el('h2', '', 'Documents cliniques');
    title.id = 'cdoc-title';
    const ctxPill = el('span', 'small muted cdoc-ctx-pill', '');
    ctxPill.id = 'cdoc-ctx-pill';
    titleWrap.append(title, ctxPill);
    const closeBtn = el('button', 'secondary', '×');
    closeBtn.type = 'button';
    closeBtn.id = 'cdoc-close';
    closeBtn.setAttribute('aria-label', 'Fermer');
    head.append(titleWrap, closeBtn);

    const tabsRow = el('div', 'cdoc-tabs');
    tabsRow.id = 'cdoc-tabs';
    tabsRow.setAttribute('role', 'tablist');
    for (const [id, fr, enStr] of [
      ['doctor', 'Avis médecin', 'Doctor notice'],
      ['lab', 'Analyses labo', 'Lab requisition'],
      ['patient', 'Plan patient', 'Patient plan'],
    ]) {
      const btn = el('button', 'cdoc-tab-btn', fr);
      btn.type = 'button';
      btn.id = `cdoc-tab-${id}`;
      btn.dataset.cdocTab = id;
      btn.dataset.labelFr = fr;
      btn.dataset.labelEn = enStr;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(id === activeTab));
      tabsRow.append(btn);
    }

    // Compact collapsible local identity / pharmacist bar (auto-filled, editable in 1 click)
    const idDetails = el('details', 'cdoc-id-details');
    idDetails.id = 'cdoc-id-details';
    const idSummary = el('summary', 'small cdoc-id-summary', 'Patient & pharmacien (impression locale)');
    idSummary.id = 'cdoc-id-summary';
    const idGrid = el('div', 'cdoc-id-grid');
    const mkInput = (id, labelFr, placeholder = '', maxLength = 120, labelEn = '') => {
      const wrap = el('label', 'field cdoc-compact-field');
      const lbl = el('span', '', labelFr);
      if (labelEn) { lbl.dataset.fr = labelFr; lbl.dataset.en = labelEn; }
      wrap.append(lbl);
      const inp = el('input', '');
      inp.type = 'text';
      inp.id = id;
      inp.maxLength = maxLength;
      inp.autocomplete = 'off';
      if (placeholder) inp.placeholder = placeholder;
      wrap.append(inp);
      return wrap;
    };
    idGrid.append(
      mkInput('cdoc-pat-name', 'Patient', 'Nom complet', 120, 'Patient'),
      mkInput('cdoc-pat-dob', 'DDN', 'AAAA-MM-JJ', 20, 'DOB'),
      mkInput('cdoc-pat-ramq', 'NAM / RAMQ', 'ABCD 1234 5678', 24, 'RAMQ #'),
      mkInput('cdoc-pat-phone', 'Téléphone', '514-555-0199', 32, 'Phone'),
      mkInput('cdoc-pharm-name', 'Pharmacien(ne)', 'Nom du pharmacien', 120, 'Pharmacist'),
      mkInput('cdoc-pharm-license', 'Permis OPQ #', 'ex. 212345', 24, 'License #'),
    );
    idDetails.append(idSummary, idGrid);

    // --- PANE 1: DOCTOR COMMUNICATION ---
    const paneDoc = el('div', 'cdoc-pane');
    paneDoc.id = 'cdoc-pane-doctor';
    const typeChips = el('div', 'cdoc-type-chips');
    typeChips.id = 'cdoc-doc-types';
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
    docBody.id = 'cdoc-md-body';
    docBody.rows = 5;
    docBody.maxLength = 3000;
    docBodyWrap.append(docBody);
    const docFu = mkInput('cdoc-md-followup', 'Suivi prévu', 'ex. Contrôle TA dans 14 j', 240, 'Planned follow-up');

    const docChecksRow = el('div', 'cdoc-checks-row');
    const replyCheckLbl = el('label', 'inline-check small');
    const replyCheck = el('input', '');
    replyCheck.type = 'checkbox';
    replyCheck.id = 'cdoc-md-reply-box';
    replyCheckLbl.append(replyCheck, el('span', '', 'Inclure bloc réponse médecin (Approuvé / Modifié / Refusé)'));
    const art265Lbl = el('label', 'inline-check small');
    const art265Check = el('input', '');
    art265Check.type = 'checkbox';
    art265Check.id = 'cdoc-md-log-art265';
    art265Check.checked = true;
    art265Lbl.append(art265Check, el('span', '', 'Consigner au registre (art. 265)'));
    docChecksRow.append(replyCheckLbl, art265Lbl);

    const docActions = el('div', 'actions cdoc-actions');
    const docPrintBtn = el('button', 'primary', 'Imprimer / PDF');
    docPrintBtn.type = 'button';
    docPrintBtn.id = 'cdoc-md-print';
    const docCopyBtn = el('button', 'secondary', 'Copier texte');
    docCopyBtn.type = 'button';
    docCopyBtn.id = 'cdoc-md-copy';
    const docAiBtn = el('button', 'ghost', 'Affiner (IA)');
    docAiBtn.type = 'button';
    docAiBtn.id = 'cdoc-md-ai';
    docActions.append(docPrintBtn, docCopyBtn, docAiBtn);

    paneDoc.append(typeChips, docPrescriberGrid, docSubj, docBodyWrap, docFu, docChecksRow, docActions);

    // --- PANE 2: LAB REQUISITION (HOSPITAL-STYLE) ---
    const paneLab = el('div', 'cdoc-pane');
    paneLab.id = 'cdoc-pane-lab';
    paneLab.hidden = true;

    const labTopBar = el('div', 'cdoc-lab-topbar');
    const labPanelsWrap = el('div', 'cdoc-lab-panels');
    labPanelsWrap.id = 'cdoc-lab-panels';
    for (const panel of LAB_QUICK_PANELS) {
      const pBtn = el('button', 'chip cdoc-panel-chip', panel.labelFr);
      pBtn.type = 'button';
      pBtn.dataset.labPanel = panel.id;
      labPanelsWrap.append(pBtn);
    }
    const labToolsRow = el('div', 'cdoc-lab-tools');
    const labCountPill = el('span', 'cdoc-lab-count-pill', '0 analyse');
    labCountPill.id = 'cdoc-lab-count';
    const labAiBtn = el('button', 'secondary compact-btn', 'Suggérer (IA)');
    labAiBtn.type = 'button';
    labAiBtn.id = 'cdoc-lab-ai';
    const labClearBtn = el('button', 'ghost compact-btn', 'Effacer');
    labClearBtn.type = 'button';
    labClearBtn.id = 'cdoc-lab-clear';
    labToolsRow.append(labCountPill, labAiBtn, labClearBtn);
    labTopBar.append(labPanelsWrap, labToolsRow);

    const labMetaRow = el('div', 'cdoc-lab-meta-row');
    const mkFlag = (id, labelFr) => {
      const l = el('label', 'inline-check small');
      const cb = el('input', '');
      cb.type = 'checkbox';
      cb.id = id;
      l.append(cb, el('span', '', labelFr));
      return l;
    };
    const labFlags = el('div', 'cdoc-lab-flags');
    labFlags.append(
      mkFlag('cdoc-lab-fasting', 'À jeun (8–12 h)'),
      mkFlag('cdoc-lab-trough', 'Creux / avant dose'),
      mkFlag('cdoc-lab-urgent', 'Urgent'),
    );
    const labDateIn = mkInput('cdoc-lab-date', 'Date / délai', 'ex. Dans 14 j ou AAAA-MM-JJ', 40);
    const labIndIn = mkInput('cdoc-lab-indication', 'Renseignements cliniques / Médicaments', 'Indication concise…', 260);
    labMetaRow.append(labFlags, labDateIn, labIndIn);

    const labGrid = el('div', 'cdoc-lab-grid');
    labGrid.id = 'cdoc-lab-grid';
    for (const dept of LAB_DEPARTMENTS) {
      const box = el('fieldset', 'cdoc-lab-dept');
      box.append(el('legend', '', dept.labelFr));
      const deptTests = LAB_TESTS.filter((t) => t.dept === dept.id);
      for (const test of deptTests) {
        const lbl = el('label', 'cdoc-lab-check');
        const cb = el('input', '');
        cb.type = 'checkbox';
        cb.value = test.id;
        cb.dataset.labTestId = test.id;
        const nameSpan = el('span', 'cdoc-lab-test-name', test.labelFr);
        const codeSpan = el('code', 'cdoc-lab-code', test.code);
        lbl.append(cb, nameSpan, codeSpan);
        box.append(lbl);
      }
      labGrid.append(box);
    }

    const labOtherIn = mkInput('cdoc-lab-other', 'Autres analyses / Précisions de prélèvement', 'ex. Vitamine D, PSA, site anatomique…', 220);

    const labActions = el('div', 'actions cdoc-actions');
    const labPrintBtn = el('button', 'primary', 'Imprimer / PDF (Requête)');
    labPrintBtn.type = 'button';
    labPrintBtn.id = 'cdoc-lab-print';
    const labCopyBtn = el('button', 'secondary', 'Copier la liste');
    labCopyBtn.type = 'button';
    labCopyBtn.id = 'cdoc-lab-copy';
    labActions.append(labPrintBtn, labCopyBtn);

    paneLab.append(labTopBar, labMetaRow, labGrid, labOtherIn, labActions);

    // --- PANE 3: PATIENT ACTION PLAN ---
    const panePat = el('div', 'cdoc-pane');
    panePat.id = 'cdoc-pane-patient';
    panePat.hidden = true;

    const mkTa = (id, labelFr, rows = 3, max = 1200, labelEn = '') => {
      const wrap = el('label', 'field cdoc-compact-field');
      const lbl = el('span', '', labelFr);
      if (labelEn) { lbl.dataset.fr = labelFr; lbl.dataset.en = labelEn; }
      wrap.append(lbl);
      const ta = el('textarea', '');
      ta.id = id;
      ta.rows = rows;
      ta.maxLength = max;
      wrap.append(ta);
      return wrap;
    };
    const patTitleIn = mkInput('cdoc-plan-title', 'Sujet', 'ex. Traitement infection urinaire / Suivi pression', 140, 'Topic');
    const patSummaryTa = mkTa('cdoc-plan-summary', '1. Votre plan aujourd’hui', 3, 1200, '1. Your plan today');
    const patHowTa = mkTa('cdoc-plan-how', '2. Comment suivre votre traitement', 2, 700, '2. How to follow your treatment');
    const patExpectTa = mkTa('cdoc-plan-expect', '3. À quoi vous attendre', 2, 500, '3. What to expect');
    const patRedTa = mkTa('cdoc-plan-redflags', '4. Signaux d’alarme (911 / Info-Santé 811)', 2, 500, '4. Warning signs (911 / Info-Santé 811)');
    const patNextIn = mkInput('cdoc-plan-next', 'Prochain suivi', 'Date / consigne…', 240, 'Next follow-up');

    const patActions = el('div', 'actions cdoc-actions');
    const patPrintBtn = el('button', 'primary', 'Imprimer / PDF');
    patPrintBtn.type = 'button';
    patPrintBtn.id = 'cdoc-plan-print';
    const patCopyBtn = el('button', 'secondary', 'Copier texte simple');
    patCopyBtn.type = 'button';
    patCopyBtn.id = 'cdoc-plan-copy';
    const patAiBtn = el('button', 'ghost', 'Simplifier (IA)');
    patAiBtn.type = 'button';
    patAiBtn.id = 'cdoc-plan-ai';
    patActions.append(patPrintBtn, patCopyBtn, patAiBtn);

    panePat.append(patTitleIn, patSummaryTa, patHowTa, patExpectTa, patRedTa, patNextIn, patActions);

    const statusBar = el('p', 'small status cdoc-status', '');
    statusBar.id = 'cdoc-status';
    statusBar.setAttribute('role', 'status');
    statusBar.setAttribute('aria-live', 'polite');

    dialogEl.append(head, tabsRow, idDetails, paneDoc, paneLab, panePat, statusBar);
    bindEvents();
  }

  function syncModalTitle() {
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

  function applyLang() {
    const en = isEn();
    syncModalTitle();
    for (const btn of dialogEl.querySelectorAll('.cdoc-tab-btn')) {
      btn.textContent = en ? btn.dataset.labelEn : btn.dataset.labelFr;
    }
    const idSum = q('cdoc-id-summary');
    if (idSum) idSum.textContent = en ? 'Patient & pharmacist (local print only)' : 'Patient & pharmacien (impression locale)';
    for (const c of dialogEl.querySelectorAll('#cdoc-doc-types .chip')) {
      const def = DOCTOR_NOTICE_TYPES.find((t) => t.id === c.dataset.noticeType);
      if (def) c.textContent = en ? def.labelEn : def.labelFr;
    }
    for (const p of dialogEl.querySelectorAll('#cdoc-lab-panels .cdoc-panel-chip')) {
      const def = LAB_QUICK_PANELS.find((x) => x.id === p.dataset.labPanel);
      if (def) p.textContent = en ? def.labelEn : def.labelFr;
    }
    for (const span of dialogEl.querySelectorAll('[data-fr][data-en]')) {
      span.textContent = en ? span.dataset.en : span.dataset.fr;
    }
    const mapText = (id, fr, enStr) => {
      const n = q(id);
      if (n) n.textContent = en ? enStr : fr;
    };
    mapText('cdoc-md-print', 'Imprimer / PDF', 'Print / PDF');
    mapText('cdoc-md-copy', 'Copier texte', 'Copy text');
    mapText('cdoc-md-ai', 'Affiner (IA)', 'Refine (AI)');
    mapText('cdoc-lab-ai', 'Suggérer (IA)', 'Suggest (AI)');
    mapText('cdoc-lab-clear', 'Effacer', 'Clear');
    mapText('cdoc-lab-print', 'Imprimer / PDF (Requête)', 'Print / PDF (Requisition)');
    mapText('cdoc-lab-copy', 'Copier la liste', 'Copy list');
    mapText('cdoc-plan-print', 'Imprimer / PDF', 'Print / PDF');
    mapText('cdoc-plan-copy', 'Copier texte simple', 'Copy plain text');
    mapText('cdoc-plan-ai', 'Simplifier (IA)', 'Simplify (AI)');
  }

  function setActiveTab(tab) {
    activeTab = ['doctor', 'lab', 'patient'].includes(tab) ? tab : 'doctor';
    const tabsRow = q('cdoc-tabs');
    if (tabsRow) tabsRow.hidden = Boolean(singleMode);
    for (const btn of dialogEl.querySelectorAll('.cdoc-tab-btn')) {
      btn.setAttribute('aria-selected', String(btn.dataset.cdocTab === activeTab));
    }
    q('cdoc-pane-doctor').hidden = activeTab !== 'doctor';
    q('cdoc-pane-lab').hidden = activeTab !== 'lab';
    q('cdoc-pane-patient').hidden = activeTab !== 'patient';
    syncModalTitle();
    setStatus('');
  }

  function syncLabCount() {
    const selected = [...dialogEl.querySelectorAll('#cdoc-lab-grid input[type="checkbox"]:checked')].map((cb) => cb.value);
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
    const set = new Set(testIds);
    for (const cb of dialogEl.querySelectorAll('#cdoc-lab-grid input[type="checkbox"]')) {
      cb.checked = set.has(cb.value);
    }
    syncLabCount();
  }

  function syncNoticeTypeUi() {
    const current = docState?.noticeType || 'opinion';
    for (const btn of dialogEl.querySelectorAll('#cdoc-doc-types .chip')) {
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
      logToArt265: Boolean(q('cdoc-md-log-art265')?.checked),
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

    // Two-column To / Patient grid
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
    const fasting = Boolean(q('cdoc-lab-fasting')?.checked);
    const trough = Boolean(q('cdoc-lab-trough')?.checked);
    const urgent = Boolean(q('cdoc-lab-urgent')?.checked);
    const targetDate = q('cdoc-lab-date')?.value?.trim() || '';
    const indication = q('cdoc-lab-indication')?.value?.trim() || '';
    const otherTests = q('cdoc-lab-other')?.value?.trim() || '';

    const sheet = el('article', 'cdoc-print-sheet cdoc-print-lab');

    // Hospital-style top banner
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

    // Hospital 2-box Patient / Prescriber header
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

    // Clinical indication & preanalytical strip
    const clinStrip = el('div', 'cdoc-lab-hosp-clin');
    clinStrip.append(
      el('div', 'cdoc-lab-hosp-flags', `${fasting ? '☑' : '☐'} ${en ? 'Fasting (8–12 h)' : 'À jeun (8–12 h)'}     ${trough ? '☑' : '☐'} ${en ? 'Trough / pre-dose' : 'Prélèvement creux / avant dose'}     ${targetDate ? `${en ? 'Target date' : 'Délai souhaité'} : ${targetDate}` : ''}`),
      el('div', 'cdoc-lab-hosp-ind', `${en ? 'Clinical indication / medications:' : 'Renseignements cliniques / médicaments :'} ${indication || '—'}`),
    );
    sheet.append(clinStrip);

    // 3-column Hospital Checkbox Matrix (compact, fits 1 single Letter page!)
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

    // Other tests + specimen collection + signature footer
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

  function bindEvents() {
    q('cdoc-close')?.addEventListener('click', () => dialogEl.close());
    for (const btn of dialogEl.querySelectorAll('.cdoc-tab-btn')) {
      btn.addEventListener('click', () => setActiveTab(btn.dataset.cdocTab));
    }
    q('cdoc-md-body')?.addEventListener('input', () => { docBodyEdited = true; });
    for (const chip of dialogEl.querySelectorAll('#cdoc-doc-types .chip')) {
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
        // Regenerate paragraph, subject & follow-up cleanly for the selected notice type unless manually edited
        if (!docBodyEdited) {
          if (q('cdoc-md-subject')) q('cdoc-md-subject').value = regenerated.subject;
          if (q('cdoc-md-body')) q('cdoc-md-body').value = regenerated.body;
          if (q('cdoc-md-followup')) q('cdoc-md-followup').value = regenerated.followUp;
        }
      });
    }
    q('cdoc-lab-grid')?.addEventListener('change', () => syncLabCount());
    for (const pBtn of dialogEl.querySelectorAll('#cdoc-lab-panels .cdoc-panel-chip')) {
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
    q('cdoc-lab-clear')?.addEventListener('click', () => {
      applyLabChecks([]);
      if (q('cdoc-lab-fasting')) q('cdoc-lab-fasting').checked = false;
      if (q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = false;
      if (q('cdoc-lab-urgent')) q('cdoc-lab-urgent').checked = false;
      if (q('cdoc-lab-other')) q('cdoc-lab-other').value = '';
    });

    q('cdoc-md-print')?.addEventListener('click', () => {
      const doc = readDoctorFromInputs();
      const meta = readMetaFromInputs();
      void maybeLogArt265(doc, meta).catch(() => null);
      openClinicalPrintHost('clinical-doc-md', buildDoctorPrintNodes(doc, meta));
      setStatus(isEn() ? 'Print / Save PDF dialog opened.' : 'Fenêtre d’impression / PDF ouverte.');
    });
    q('cdoc-md-copy')?.addEventListener('click', async () => {
      const doc = readDoctorFromInputs();
      const meta = readMetaFromInputs();
      const ok = await copyText(formatDoctorPlainText(doc, meta, isEn() ? 'en' : 'fr'));
      if (ok) await maybeLogArt265(doc, meta);
      setStatus(ok ? (isEn() ? 'Doctor notice copied.' : 'Avis médecin copié.') : (isEn() ? 'Copy failed.' : 'Copie impossible.'));
    });
    q('cdoc-md-ai')?.addEventListener('click', () => { void runAiAssist('doctor'); });

    q('cdoc-lab-print')?.addEventListener('click', () => {
      const selected = syncLabCount();
      const other = q('cdoc-lab-other')?.value?.trim() || '';
      if (selected.length === 0 && !other) {
        setStatus(isEn() ? 'Select at least one test (or enter one in Other tests).' : 'Cochez au moins une analyse (ou précisez dans Autres analyses).');
        return;
      }
      const meta = readMetaFromInputs();
      openClinicalPrintHost('clinical-doc-lab', buildLabPrintNodes(selected, meta));
      setStatus(isEn() ? 'Lab requisition PDF ready.' : 'Requête d’analyses prête à imprimer / enregistrer en PDF.');
    });
    q('cdoc-lab-copy')?.addEventListener('click', async () => {
      const en = isEn();
      const selected = syncLabCount();
      const other = q('cdoc-lab-other')?.value?.trim() || '';
      const labels = selected.map((id) => {
        const def = LAB_TEST_MAP.get(id);
        return def ? `${en ? def.labelEn : def.labelFr} (${def.code})` : id;
      });
      if (other) labels.push(other);
      const flags = [
        q('cdoc-lab-fasting')?.checked ? (en ? 'Fasting 8–12h' : 'À jeun (8–12 h)') : '',
        q('cdoc-lab-trough')?.checked ? (en ? 'Trough / pre-dose' : 'Creux / avant dose') : '',
        q('cdoc-lab-urgent')?.checked ? 'URGENT' : '',
      ].filter(Boolean).join(' · ');
      const ind = q('cdoc-lab-indication')?.value?.trim() || '';
      const txt = [
        en ? 'LABORATORY REQUISITION' : 'REQUÊTE D’ANALYSES DE LABORATOIRE',
        labels.length ? labels.map((l) => `• ${l}`).join('\n') : '—',
        flags ? `${en ? 'Conditions' : 'Conditions'} : ${flags}` : '',
        ind ? `${en ? 'Indication' : 'Indication'} : ${ind}` : '',
      ].filter(Boolean).join('\n');
      const ok = await copyText(txt);
      setStatus(ok ? (en ? 'Lab list copied.' : 'Liste d’analyses copiée.') : (en ? 'Copy failed.' : 'Copie impossible.'));
    });
    q('cdoc-lab-ai')?.addEventListener('click', () => { void runAiAssist('lab'); });

    q('cdoc-plan-print')?.addEventListener('click', () => {
      const plan = readPlanFromInputs();
      const meta = readMetaFromInputs();
      openClinicalPrintHost('clinical-doc-plan', buildPatientPlanPrintNodes(plan, meta));
      setStatus(isEn() ? 'Patient Action Plan PDF ready.' : 'Plan d’action patient prêt à imprimer / PDF.');
    });
    q('cdoc-plan-copy')?.addEventListener('click', async () => {
      const plan = readPlanFromInputs();
      const meta = readMetaFromInputs();
      const ok = await copyText(formatPatientActionPlainText(plan, meta, isEn() ? 'en' : 'fr'));
      setStatus(ok ? (isEn() ? 'Plain-language plan copied.' : 'Plan patient copié.') : (isEn() ? 'Copy failed.' : 'Copie impossible.'));
    });
    q('cdoc-plan-ai')?.addEventListener('click', () => { void runAiAssist('patient'); });
  }

  function open(ctx = {}, { initialTab = 'doctor', singleMode: isSingle = true } = {}) {
    const en = isEn();
    const locale = en ? 'en' : 'fr';
    singleMode = Boolean(isSingle);
    activeTab = ['doctor', 'lab', 'patient'].includes(initialTab) ? initialTab : 'doctor';
    currentCtx = ctx || {};
    patientMeta = {
      name: String(ctx.patientName || '').trim(),
      dob: String(ctx.patientDob || '').trim(),
      ramq: String(ctx.patientRamq || '').trim(),
      sex: String(ctx.patientSex || '').trim(),
      phone: String(ctx.patientPhone || '').trim(),
    };
    const defaultPharm = options.getPharmacist?.() ?? {};
    pharmMeta = {
      name: String(ctx.pharmacistName || defaultPharm.name || '').trim(),
      license: String(ctx.pharmacistLicense || defaultPharm.license || '').trim(),
    };

    docState = buildDoctorCommunicationDraft(ctx, locale);
    docBodyEdited = false;
    labState = suggestLabRequisitionFromContext(ctx, locale);
    planState = buildPatientActionPlanDraft(ctx, locale);

    applyLang();
    const ctxPill = q('cdoc-ctx-pill');
    if (ctxPill) {
      const bits = [patientMeta.name || (en ? 'Unnamed patient' : 'Patient non précisé'), ctx.source === 'followup' ? (en ? 'Follow-up' : 'Suivi') : 'Consultation'].filter(Boolean);
      ctxPill.textContent = bits.join(' · ');
    }

    // Populate identity/pharmacist bar
    if (q('cdoc-pat-name')) q('cdoc-pat-name').value = patientMeta.name;
    if (q('cdoc-pat-dob')) q('cdoc-pat-dob').value = patientMeta.dob;
    if (q('cdoc-pat-ramq')) q('cdoc-pat-ramq').value = patientMeta.ramq;
    if (q('cdoc-pat-phone')) q('cdoc-pat-phone').value = patientMeta.phone;
    if (q('cdoc-pharm-name')) q('cdoc-pharm-name').value = pharmMeta.name;
    if (q('cdoc-pharm-license')) q('cdoc-pharm-license').value = pharmMeta.license;
    if (q('cdoc-id-details')) q('cdoc-id-details').open = !patientMeta.name;

    // Populate Doctor tab
    syncNoticeTypeUi();
    if (q('cdoc-md-name')) q('cdoc-md-name').value = docState.prescriberName;
    if (q('cdoc-md-fax')) q('cdoc-md-fax').value = docState.prescriberFax;
    if (q('cdoc-md-clinic')) q('cdoc-md-clinic').value = docState.prescriberClinic;
    if (q('cdoc-md-subject')) q('cdoc-md-subject').value = docState.subject;
    if (q('cdoc-md-body')) q('cdoc-md-body').value = docState.body;
    if (q('cdoc-md-followup')) q('cdoc-md-followup').value = docState.followUp;
    if (q('cdoc-md-reply-box')) q('cdoc-md-reply-box').checked = Boolean(docState.includeReplyBox);
    if (q('cdoc-md-log-art265')) q('cdoc-md-log-art265').checked = true;

    // Populate Lab tab
    applyLabChecks(labState.testIds);
    if (q('cdoc-lab-fasting')) q('cdoc-lab-fasting').checked = Boolean(labState.fasting);
    if (q('cdoc-lab-trough')) q('cdoc-lab-trough').checked = Boolean(labState.trough);
    if (q('cdoc-lab-urgent')) q('cdoc-lab-urgent').checked = Boolean(labState.urgent);
    if (q('cdoc-lab-date')) q('cdoc-lab-date').value = ctx.nextDueOn || ctx.dueOn || '';
    if (q('cdoc-lab-indication')) q('cdoc-lab-indication').value = labState.indication;
    if (q('cdoc-lab-other')) q('cdoc-lab-other').value = labState.otherTests;

    // Populate Patient Action Plan tab
    if (q('cdoc-plan-title')) q('cdoc-plan-title').value = planState.title;
    if (q('cdoc-plan-summary')) q('cdoc-plan-summary').value = planState.summary;
    if (q('cdoc-plan-how')) q('cdoc-plan-how').value = planState.howToTake;
    if (q('cdoc-plan-expect')) q('cdoc-plan-expect').value = planState.whatToExpect;
    if (q('cdoc-plan-redflags')) q('cdoc-plan-redflags').value = planState.redFlags;
    if (q('cdoc-plan-next')) q('cdoc-plan-next').value = planState.nextFollowUp;

    setActiveTab(initialTab);
    if (!dialogEl.open) dialogEl.showModal();
  }

  buildDialogDom();
  return { open };
}
