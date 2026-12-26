// Private lab chat ("Clavardage") view for the Pharmasoins dashboard.
// Stores and syncs tabs, messages, linked record cards, and archive state strictly via
// client-side encrypted PharmacyVault events. Strictly DOM-safe (pure createElement/textContent,
// zero inline styles, zero third-party network calls, zero client cookies).

const ROLE_LABELS_FR = Object.freeze({
  pharmacist: 'Pharmacien',
  atp: 'Tech / ATP',
  intern: 'Interne',
  resident: 'Résident',
  student: 'Étudiant',
  admin: 'Admin',
});

const ROLE_LABELS_EN = Object.freeze({
  pharmacist: 'Pharmacist',
  atp: 'Tech / PTA',
  intern: 'Intern',
  resident: 'Resident',
  student: 'Student',
  admin: 'Admin',
});

const KIND_LABELS_FR = Object.freeze({
  consultation: 'Consultation',
  followup: 'Suivi',
  vaccination: 'Vaccination',
});

const KIND_LABELS_EN = Object.freeze({
  consultation: 'Consultation',
  followup: 'Follow-up',
  vaccination: 'Vaccination',
});

function isEn() {
  return document.documentElement?.lang === 'en';
}

function el(tag, className = '', textContent = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined && textContent !== null && textContent !== '') {
    node.textContent = String(textContent);
  }
  return node;
}

function roleLabel(role) {
  const map = isEn() ? ROLE_LABELS_EN : ROLE_LABELS_FR;
  return role && Object.hasOwn(map, role) ? map[role] : '';
}

function kindLabel(kind) {
  const map = isEn() ? KIND_LABELS_EN : KIND_LABELS_FR;
  return kind && Object.hasOwn(map, kind) ? map[kind] : kind;
}

function formatMessageTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(Number(ts));
    if (Number.isNaN(d.getTime())) return '';
    const today = new Date();
    const sameDay = d.getFullYear() === today.getFullYear()
      && d.getMonth() === today.getMonth()
      && d.getDate() === today.getDate();
    if (sameDay) {
      return d.toLocaleTimeString(isEn() ? 'en-CA' : 'fr-CA', { hour: '2-digit', minute: '2-digit' });
    }
    return d.toLocaleDateString(isEn() ? 'en-CA' : 'fr-CA', { month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function linkKey(link) {
  return `${link?.kind || ''}:${link?.subKind || ''}:${link?.recordId || ''}`;
}

const ASSIGNEE_LABELS_FR = Object.freeze({
  comptoir: 'Comptoir',
  atp: 'Tech / ATP',
  pharmacist: 'Pharmacien',
});

const ASSIGNEE_LABELS_EN = Object.freeze({
  comptoir: 'Counter',
  atp: 'Tech / PTA',
  pharmacist: 'Pharmacist',
});

const QUICK_TASK_PRESETS = Object.freeze([
  { fr: 'Prendre TA', en: 'Take BP' },
  { fr: 'Appeler patient', en: 'Call patient' },
  { fr: 'Faxer MD', en: 'Fax MD' },
  { fr: 'Préparer vaccin', en: 'Prep vaccine' },
  { fr: 'Vérifier assurances', en: 'Check coverage' },
]);

const STICKY_COLORS = Object.freeze(['amber', 'blue', 'teal', 'rose']);

function assigneeLabel(role) {
  const map = isEn() ? ASSIGNEE_LABELS_EN : ASSIGNEE_LABELS_FR;
  return role && Object.hasOwn(map, role) ? map[role] : '';
}

export function mountLabChatView(container, options = {}) {
  if (!container) return null;

  let chatState = { tabs: [], messages: [], stickies: [], updatedAt: 0 };
  let staffRoster = [];
  let activeVaultActor = null;
  let tabFilter = 'active';
  let msgFilter = 'all'; // 'all' | 'tasks' | 'urgent'
  let activeTabId = 'lab-general';
  let pendingLinks = [];
  let linkPickerOpen = false;
  let linkCategory = 'all';
  let linkSearch = '';
  let linkOptions = { consultations: [], followups: [], vaccinations: [] };
  let renameOpen = false;
  let newTabOpen = false;
  let identityFormOpen = false;
  let stickyFormOpen = false;
  let stickyColor = 'amber';
  let composeIsTask = false;
  let composeUrgent = false;
  let composeAssignee = 'comptoir';
  let senderStore = { activeId: '', activeSource: '', activeName: '', activeRole: '', localSenders: [] };
  let readCursors = {};
  let localSessionId = '';
  let scopePrefix = '';
  let userOverrodeStaff = false;
  let loadSeq = 0;

  function helpers() {
    return options.getChatHelpers?.() ?? null;
  }

  function ensureLocalScope() {
    const h = helpers();
    const scope = options.getVaultScope?.() ?? {};
    const nextPrefix = h?.getChatStoragePrefix?.(scope.vaultId || '', scope.adapterKind || 'local')
      || `pharmasoins.chat.v1.${scope.vaultId || 'default'}.${scope.adapterKind || 'local'}`;
    if (nextPrefix !== scopePrefix) {
      scopePrefix = nextPrefix;
      localSessionId = h?.getOrCreateLocalChatSessionId?.(scopePrefix) || `poste-${Date.now()}`;
      readCursors = h?.loadLocalChatReadCursors?.(scopePrefix) || {};
      senderStore = h?.loadLocalChatSenders?.(scopePrefix) || {
        activeId: '', activeSource: '', activeName: '', activeRole: '', localSenders: [],
      };
      userOverrodeStaff = Boolean(senderStore.activeSource === 'local' && senderStore.activeName);
    }
    return { scopePrefix, localSessionId };
  }

  function persistSenders() {
    const h = helpers();
    if (scopePrefix && h?.saveLocalChatSenders) {
      senderStore = h.saveLocalChatSenders(scopePrefix, senderStore);
    }
  }

  function persistReadCursors() {
    const h = helpers();
    if (scopePrefix && h?.saveLocalChatReadCursors) {
      readCursors = h.saveLocalChatReadCursors(scopePrefix, readCursors);
    }
  }

  function resolveActiveSender() {
    if (senderStore.activeName) {
      if (senderStore.activeSource === 'staff') {
        const matched = staffRoster.find((m) => m.id === senderStore.activeId);
        if (matched) {
          return {
            source: 'staff',
            id: matched.id,
            name: matched.name,
            role: matched.role || '',
          };
        }
      } else {
        return {
          source: 'local',
          id: senderStore.activeId || senderStore.activeName,
          name: senderStore.activeName,
          role: senderStore.activeRole || '',
        };
      }
    }
    if (activeVaultActor?.name && !userOverrodeStaff) {
      return {
        source: 'staff',
        id: activeVaultActor.id || '',
        name: activeVaultActor.name,
        role: activeVaultActor.role || '',
      };
    }
    return null;
  }

  function selectSender(sender, { explicit = true } = {}) {
    if (!sender?.name) return;
    if (explicit) userOverrodeStaff = sender.source === 'local';
    senderStore = {
      ...senderStore,
      activeSource: sender.source === 'staff' ? 'staff' : 'local',
      activeId: sender.id || sender.name,
      activeName: sender.name,
      activeRole: sender.role || '',
    };
    if (sender.source === 'local') {
      const idx = senderStore.localSenders.findIndex((s) => s.id === senderStore.activeId || s.name.toLowerCase() === sender.name.toLowerCase());
      const entry = {
        id: idx >= 0 ? senderStore.localSenders[idx].id : (sender.id || `local-${Date.now().toString(36)}`),
        name: sender.name,
        role: sender.role || '',
        lastUsedAt: Date.now(),
      };
      senderStore.activeId = entry.id;
      const next = [...senderStore.localSenders];
      if (idx >= 0) next[idx] = entry;
      else next.unshift(entry);
      senderStore.localSenders = next.slice(0, 12);
    }
    persistSenders();
  }

  function computeUnread() {
    ensureLocalScope();
    const h = helpers();
    if (h?.computeChatUnreadSummary) {
      return h.computeChatUnreadSummary(chatState, { sessionId: localSessionId, readCursors });
    }
    return { total: 0, byTab: {}, latestByTab: {} };
  }

  function markTabRead(tabId, upToTs = 0) {
    if (!tabId) return false;
    ensureLocalScope();
    const tabMessages = chatState.messages.filter((m) => m.tabId === tabId);
    const maxTs = Math.max(
      Number(upToTs) || 0,
      ...tabMessages.map((m) => Number(m.createdAt) || 0),
    );
    if (!maxTs) return false;
    const prev = Number(readCursors[tabId]) || 0;
    if (maxTs <= prev) return false;
    readCursors = { ...readCursors, [tabId]: maxTs };
    persistReadCursors();
    return true;
  }

  function notifyUnread() {
    const summary = computeUnread();
    options.onUnreadChange?.(summary);
    return summary;
  }

  function filteredTabs() {
    return (chatState.tabs || [])
      .filter((t) => (tabFilter === 'archived' ? Boolean(t.archived) : !t.archived))
      .slice()
      .sort((a, b) => {
        if (a.id === 'lab-general' && !a.archived) return -1;
        if (b.id === 'lab-general' && !b.archived) return 1;
        return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
      });
  }

  function currentTab() {
    const all = chatState.tabs || [];
    const exact = all.find((t) => t.id === activeTabId);
    if (exact && (tabFilter === 'archived' ? Boolean(exact.archived) : !exact.archived)) {
      return exact;
    }
    const list = filteredTabs();
    if (list.length > 0) {
      activeTabId = list[0].id;
      return list[0];
    }
    return null;
  }

  function buildSkeleton() {
    container.replaceChildren();
    const layout = el('div', 'chat-layout');

    // Left sidebar
    const sidebar = el('aside', 'chat-sidebar');
    const sideHead = el('div', 'chat-sidebar-head');
    const title = el('h2', '', 'Clavardage');
    title.id = 'chat-panel-title';
    const subtitle = el('p', 'small muted chat-subtitle', 'Messagerie interne du laboratoire · dossier chiffré local');
    subtitle.id = 'chat-panel-subtitle';
    sideHead.append(title, subtitle);

    const filterBar = el('div', 'chat-filter-bar');
    filterBar.id = 'chat-filter-bar';
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', 'Filtre des discussions');
    const activeFilterBtn = el('button', 'secondary compact-btn chat-filter-btn', 'Actifs (1)');
    activeFilterBtn.type = 'button';
    activeFilterBtn.id = 'chat-filter-active';
    activeFilterBtn.setAttribute('aria-pressed', 'true');
    const archivedFilterBtn = el('button', 'secondary compact-btn chat-filter-btn', 'Archivés (0)');
    archivedFilterBtn.type = 'button';
    archivedFilterBtn.id = 'chat-filter-archived';
    archivedFilterBtn.setAttribute('aria-pressed', 'false');
    filterBar.append(activeFilterBtn, archivedFilterBtn);

    const newTabBtn = el('button', 'primary compact-btn chat-new-tab-btn', '+ Nouvel onglet');
    newTabBtn.type = 'button';
    newTabBtn.id = 'chat-new-tab-btn';

    const newTabForm = el('form', 'chat-inline-form');
    newTabForm.id = 'chat-new-tab-form';
    newTabForm.hidden = true;
    const newTabInput = el('input', '');
    newTabInput.type = 'text';
    newTabInput.id = 'chat-new-tab-input';
    newTabInput.maxLength = 80;
    newTabInput.placeholder = 'Ex. : Piluliers, Comptoir 2…';
    newTabInput.autocomplete = 'off';
    const newTabActions = el('div', 'chat-inline-actions');
    const newTabSubmit = el('button', 'primary compact-btn', 'Créer');
    newTabSubmit.type = 'submit';
    newTabSubmit.id = 'chat-new-tab-submit';
    const newTabCancel = el('button', 'secondary compact-btn', 'Annuler');
    newTabCancel.type = 'button';
    newTabCancel.id = 'chat-new-tab-cancel';
    newTabActions.append(newTabSubmit, newTabCancel);
    newTabForm.append(newTabInput, newTabActions);

    const tabsList = el('div', 'chat-tabs-list');
    tabsList.id = 'chat-tabs-list';
    tabsList.setAttribute('role', 'navigation');
    tabsList.setAttribute('aria-label', 'Conversations du laboratoire');

    sidebar.append(sideHead, filterBar, newTabBtn, newTabForm, tabsList);

    // Main thread pane
    const main = el('div', 'chat-main');

    const threadHead = el('div', 'chat-thread-head');
    const threadTitleWrap = el('div', 'chat-thread-title-wrap');
    const threadTitle = el('h3', '', 'Laboratoire');
    threadTitle.id = 'chat-active-tab-title';
    const archivedPill = el('span', 'chat-archived-pill', 'Archivé');
    archivedPill.id = 'chat-archived-pill';
    archivedPill.hidden = true;
    threadTitleWrap.append(threadTitle, archivedPill);

    const threadActions = el('div', 'chat-thread-actions');
    const msgFilterBar = el('div', 'chat-msg-filter-bar');
    msgFilterBar.id = 'chat-msg-filter-bar';
    msgFilterBar.setAttribute('role', 'group');
    msgFilterBar.setAttribute('aria-label', 'Filtrer les messages');
    for (const [k, lbl] of [['all', 'Tous'], ['tasks', 'À faire (0)'], ['urgent', 'Urgent']]) {
      const fBtn = el('button', 'secondary compact-btn chat-msg-filter-btn', lbl);
      fBtn.type = 'button';
      fBtn.dataset.msgFilter = k;
      fBtn.setAttribute('aria-pressed', String(k === 'all'));
      msgFilterBar.append(fBtn);
    }
    const stickyToggleBtn = el('button', 'secondary compact-btn', '+ Post-it');
    stickyToggleBtn.type = 'button';
    stickyToggleBtn.id = 'chat-sticky-toggle';
    const renameBtn = el('button', 'secondary compact-btn', 'Renommer');
    renameBtn.type = 'button';
    renameBtn.id = 'chat-rename-tab-btn';
    const archiveBtn = el('button', 'secondary compact-btn', 'Archiver');
    archiveBtn.type = 'button';
    archiveBtn.id = 'chat-archive-tab-btn';
    threadActions.append(msgFilterBar, stickyToggleBtn, renameBtn, archiveBtn);
    threadHead.append(threadTitleWrap, threadActions);

    // Compact team sticky notes board (hidden when empty & form closed)
    const stickiesBar = el('div', 'chat-stickies-bar');
    stickiesBar.id = 'chat-stickies-bar';
    stickiesBar.hidden = true;
    const stickyForm = el('form', 'chat-sticky-form');
    stickyForm.id = 'chat-sticky-form';
    stickyForm.hidden = true;
    const stickyInput = el('input', 'chat-sticky-input');
    stickyInput.type = 'text';
    stickyInput.id = 'chat-sticky-input';
    stickyInput.maxLength = 400;
    stickyInput.autocomplete = 'off';
    stickyInput.placeholder = 'Note rapide d’équipe (rupture, frigo, quart de soir…)';
    const stickyColorsWrap = el('div', 'chat-sticky-colors');
    stickyColorsWrap.setAttribute('role', 'group');
    stickyColorsWrap.setAttribute('aria-label', 'Couleur du post-it');
    for (const col of STICKY_COLORS) {
      const dot = el('button', `chat-sticky-color-dot is-${col}`, '');
      dot.type = 'button';
      dot.dataset.stickyColor = col;
      dot.setAttribute('aria-label', col);
      dot.setAttribute('aria-pressed', String(col === stickyColor));
      stickyColorsWrap.append(dot);
    }
    const stickySaveBtn = el('button', 'primary compact-btn', 'Épingler');
    stickySaveBtn.type = 'submit';
    stickySaveBtn.id = 'chat-sticky-save';
    const stickyCancelBtn = el('button', 'ghost compact-btn', 'Annuler');
    stickyCancelBtn.type = 'button';
    stickyCancelBtn.id = 'chat-sticky-cancel';
    stickyForm.append(stickyInput, stickyColorsWrap, stickySaveBtn, stickyCancelBtn);
    const stickiesList = el('div', 'chat-stickies-list');
    stickiesList.id = 'chat-stickies-list';
    stickiesBar.append(stickyForm, stickiesList);

    const renameForm = el('form', 'chat-inline-form chat-rename-form');
    renameForm.id = 'chat-rename-tab-form';
    renameForm.hidden = true;
    const renameInput = el('input', '');
    renameInput.type = 'text';
    renameInput.id = 'chat-rename-tab-input';
    renameInput.maxLength = 80;
    renameInput.autocomplete = 'off';
    const renameSave = el('button', 'primary compact-btn', 'Enregistrer');
    renameSave.type = 'submit';
    renameSave.id = 'chat-rename-tab-save';
    const renameCancel = el('button', 'secondary compact-btn', 'Annuler');
    renameCancel.type = 'button';
    renameCancel.id = 'chat-rename-tab-cancel';
    renameForm.append(renameInput, renameSave, renameCancel);

    const pinnedBar = el('div', 'chat-pinned-bar');
    pinnedBar.id = 'chat-pinned-bar';
    pinnedBar.hidden = true;

    const messagesList = el('div', 'chat-messages-list');
    messagesList.id = 'chat-messages-list';
    messagesList.setAttribute('role', 'log');
    messagesList.setAttribute('aria-live', 'polite');

    const emptyState = el('p', 'small muted chat-empty-state', 'Aucun message dans cet onglet pour le moment.');
    emptyState.id = 'chat-empty-state';
    emptyState.hidden = true;

    const archivedNotice = el('div', 'chat-archived-notice');
    archivedNotice.id = 'chat-archived-notice';
    archivedNotice.hidden = true;
    const archivedMsg = el('span', 'small', 'Cet onglet est archivé. Restaurez-le pour écrire un nouveau message.');
    archivedMsg.id = 'chat-archived-notice-text';
    const restoreInlineBtn = el('button', 'secondary compact-btn', 'Restaurer');
    restoreInlineBtn.type = 'button';
    restoreInlineBtn.id = 'chat-restore-inline-btn';
    archivedNotice.append(archivedMsg, restoreInlineBtn);

    // Sender quick-swap pill bar directly above composer
    const senderBar = el('div', 'chat-sender-bar');
    senderBar.id = 'chat-sender-bar';
    const activeChip = el('span', 'chat-active-sender-chip', 'Envoi : non défini');
    activeChip.id = 'chat-active-sender-chip';
    const senderPills = el('div', 'chat-sender-pills');
    senderPills.id = 'chat-sender-pills';
    senderPills.setAttribute('role', 'group');
    senderPills.setAttribute('aria-label', 'Changer rapidement d’expéditeur');
    senderBar.append(activeChip, senderPills);

    // First-use name prompt / quick-add form
    const identityForm = el('form', 'chat-identity-prompt');
    identityForm.id = 'chat-identity-prompt';
    identityForm.hidden = true;
    const idLead = el('p', 'small chat-identity-lead', 'Qui écrit sur ce poste ? Choisissez votre nom avant d’envoyer un message (rôle facultatif).');
    idLead.id = 'chat-identity-lead';
    const idRow = el('div', 'chat-identity-row');
    const idName = el('input', '');
    idName.type = 'text';
    idName.id = 'chat-sender-name-input';
    idName.maxLength = 120;
    idName.placeholder = 'Ex. : Marie, Alex…';
    idName.autocomplete = 'off';
    const idRole = el('select', '');
    idRole.id = 'chat-sender-role-select';
    idRole.setAttribute('aria-label', 'Rôle facultatif');
    for (const [val, txt] of [['', 'Rôle (optionnel)'], ['pharmacist', 'Pharmacien(ne)'], ['atp', 'Tech / ATP']]) {
      const opt = el('option', '', txt);
      opt.value = val;
      idRole.append(opt);
    }
    const idSave = el('button', 'primary compact-btn', 'Confirmer');
    idSave.type = 'submit';
    idSave.id = 'chat-sender-save-btn';
    const idCancel = el('button', 'secondary compact-btn', 'Annuler');
    idCancel.type = 'button';
    idCancel.id = 'chat-sender-cancel-btn';
    idRow.append(idName, idRole, idSave, idCancel);
    identityForm.append(idLead, idRow);

    // Record link picker
    const linkPicker = el('div', 'chat-link-picker');
    linkPicker.id = 'chat-link-picker';
    linkPicker.hidden = true;
    const lpHead = el('div', 'chat-link-picker-head');
    const lpFilters = el('div', 'chat-link-picker-filters');
    for (const [k, label] of [['all', 'Tous'], ['consultation', 'Consultations'], ['followup', 'Suivis'], ['vaccination', 'Vaccination']]) {
      const btn = el('button', 'secondary compact-btn chat-link-cat-btn', label);
      btn.type = 'button';
      btn.dataset.linkCat = k;
      btn.setAttribute('aria-pressed', String(k === 'all'));
      lpFilters.append(btn);
    }
    const lpSearch = el('input', 'chat-link-search');
    lpSearch.type = 'search';
    lpSearch.id = 'chat-link-search';
    lpSearch.placeholder = 'Rechercher un dossier local…';
    lpSearch.autocomplete = 'off';
    const lpClose = el('button', 'secondary compact-btn', 'Fermer');
    lpClose.type = 'button';
    lpClose.id = 'chat-link-picker-close';
    lpHead.append(lpFilters, lpSearch, lpClose);
    const lpResults = el('div', 'chat-link-results');
    lpResults.id = 'chat-link-results';
    linkPicker.append(lpHead, lpResults);

    const pendingStrip = el('div', 'chat-pending-links');
    pendingStrip.id = 'chat-pending-links';
    pendingStrip.hidden = true;

    const composerForm = el('form', 'chat-composer-form');
    composerForm.id = 'chat-composer-form';
    const taskPresetsRow = el('div', 'chat-task-presets');
    taskPresetsRow.id = 'chat-task-presets';
    taskPresetsRow.hidden = true;
    for (const preset of QUICK_TASK_PRESETS) {
      const pBtn = el('button', 'ghost compact-btn chat-task-preset-chip', preset.fr);
      pBtn.type = 'button';
      pBtn.dataset.presetFr = preset.fr;
      pBtn.dataset.presetEn = preset.en;
      taskPresetsRow.append(pBtn);
    }
    const composerInput = el('textarea', 'chat-composer-input');
    composerInput.id = 'chat-composer-input';
    composerInput.rows = 2;
    composerInput.maxLength = 2000;
    composerInput.placeholder = 'Écrire un message ou une tâche pour l’équipe… (Entrée pour envoyer)';
    const composerBar = el('div', 'chat-composer-actions');
    const attachBtn = el('button', 'secondary compact-btn', 'Lier un dossier');
    attachBtn.type = 'button';
    attachBtn.id = 'chat-attach-toggle';
    const taskToggleBtn = el('button', 'secondary compact-btn chat-mode-toggle', 'Tâche');
    taskToggleBtn.type = 'button';
    taskToggleBtn.id = 'chat-task-toggle';
    taskToggleBtn.setAttribute('aria-pressed', 'false');
    const assigneeSelect = el('select', 'chat-assignee-select');
    assigneeSelect.id = 'chat-assignee-select';
    assigneeSelect.setAttribute('aria-label', 'Destinataire de la tâche');
    assigneeSelect.hidden = true;
    for (const [val, txt] of [['comptoir', '→ Comptoir'], ['atp', '→ Tech / ATP'], ['pharmacist', '→ Pharmacien']]) {
      const opt = el('option', '', txt);
      opt.value = val;
      assigneeSelect.append(opt);
    }
    const urgentToggleBtn = el('button', 'secondary compact-btn chat-mode-toggle chat-urgent-toggle', 'Urgent');
    urgentToggleBtn.type = 'button';
    urgentToggleBtn.id = 'chat-urgent-toggle';
    urgentToggleBtn.setAttribute('aria-pressed', 'false');
    const statusLine = el('p', 'small status chat-status', '');
    statusLine.id = 'chat-status';
    statusLine.setAttribute('role', 'status');
    statusLine.setAttribute('aria-live', 'polite');
    const sendBtn = el('button', 'primary compact-btn', 'Envoyer');
    sendBtn.type = 'submit';
    sendBtn.id = 'chat-send-btn';
    composerBar.append(attachBtn, taskToggleBtn, assigneeSelect, urgentToggleBtn, statusLine, sendBtn);
    composerForm.append(taskPresetsRow, composerInput, composerBar);

    main.append(
      threadHead,
      renameForm,
      stickiesBar,
      pinnedBar,
      messagesList,
      emptyState,
      archivedNotice,
      senderBar,
      identityForm,
      linkPicker,
      pendingStrip,
      composerForm,
    );

    layout.append(sidebar, main);
    container.append(layout);

    bindEvents();
  }

  const q = (id) => container.querySelector(`#${id}`);

  function setStatus(msg) {
    const node = q('chat-status');
    if (node) node.textContent = msg || '';
  }

  function applyStaticLang() {
    const en = isEn();
    const t = (id, fr, enStr) => {
      const node = q(id);
      if (node) node.textContent = en ? enStr : fr;
    };
    t('chat-panel-title', 'Clavardage', 'Lab Chat');
    t('chat-panel-subtitle',
      'Messagerie interne du laboratoire · dossier chiffré local',
      'Internal lab chat · local encrypted pharmacy folder');
    t('chat-new-tab-btn', '+ Nouvel onglet', '+ New tab');
    t('chat-new-tab-submit', 'Créer', 'Create');
    t('chat-new-tab-cancel', 'Annuler', 'Cancel');
    t('chat-rename-tab-btn', 'Renommer', 'Rename');
    t('chat-rename-tab-save', 'Enregistrer', 'Save');
    t('chat-rename-tab-cancel', 'Annuler', 'Cancel');
    t('chat-archived-pill', 'Archivé', 'Archived');
    t('chat-archived-notice-text',
      'Cet onglet est archivé. Restaurez-le pour écrire un nouveau message.',
      'This tab is archived. Restore it to send a new message.');
    t('chat-restore-inline-btn', 'Restaurer', 'Restore');
    t('chat-identity-lead',
      'Qui écrit sur ce poste ? Choisissez votre nom avant d’envoyer un message (rôle facultatif).',
      'Who is typing at this workstation? Enter your name before sending (optional role).');
    t('chat-sender-save-btn', 'Confirmer', 'Confirm');
    t('chat-sender-cancel-btn', 'Annuler', 'Cancel');
    t('chat-attach-toggle', 'Lier un dossier', 'Link record');
    t('chat-task-toggle', 'Tâche', 'Task');
    t('chat-urgent-toggle', 'Urgent', 'Urgent');
    t('chat-sticky-toggle', '+ Post-it', '+ Sticky');
    t('chat-sticky-save', 'Épingler', 'Pin');
    t('chat-sticky-cancel', 'Annuler', 'Cancel');
    t('chat-link-picker-close', 'Fermer', 'Close');
    t('chat-send-btn', 'Envoyer', 'Send');
    const stickyIn = q('chat-sticky-input');
    if (stickyIn) {
      stickyIn.placeholder = en
        ? 'Quick team note (backorder, fridge, evening shift…)'
        : 'Note rapide d’équipe (rupture, frigo, quart de soir…)';
    }
    const asSel = q('chat-assignee-select');
    if (asSel && asSel.options.length >= 3) {
      asSel.options[0].textContent = en ? '→ Counter' : '→ Comptoir';
      asSel.options[1].textContent = en ? '→ Tech / PTA' : '→ Tech / ATP';
      asSel.options[2].textContent = en ? '→ Pharmacist' : '→ Pharmacien';
    }
    for (const pBtn of container.querySelectorAll('.chat-task-preset-chip')) {
      pBtn.textContent = en ? (pBtn.dataset.presetEn || '') : (pBtn.dataset.presetFr || '');
    }
    const newInput = q('chat-new-tab-input');
    if (newInput) newInput.placeholder = en ? 'e.g., Blister packs, Counter 2…' : 'Ex. : Piluliers, Comptoir 2…';
    const idName = q('chat-sender-name-input');
    if (idName) idName.placeholder = en ? 'e.g., Marie, Alex…' : 'Ex. : Marie, Alex…';
    const roleSel = q('chat-sender-role-select');
    if (roleSel && roleSel.options.length >= 3) {
      roleSel.options[0].textContent = en ? 'Role (optional)' : 'Rôle (optionnel)';
      roleSel.options[1].textContent = en ? 'Pharmacist' : 'Pharmacien(ne)';
      roleSel.options[2].textContent = en ? 'Tech / PTA' : 'Tech / ATP';
    }
    const lpSearch = q('chat-link-search');
    if (lpSearch) lpSearch.placeholder = en ? 'Search local records…' : 'Rechercher un dossier local…';
    const comp = q('chat-composer-input');
    if (comp) {
      comp.placeholder = en
        ? 'Write a message for the lab… (Enter to send, Shift+Enter for new line)'
        : 'Écrire un message pour le laboratoire… (Entrée pour envoyer, Maj+Entrée pour nouvelle ligne)';
    }
    for (const btn of container.querySelectorAll('.chat-link-cat-btn')) {
      const cat = btn.dataset.linkCat;
      if (cat === 'all') btn.textContent = en ? 'All' : 'Tous';
      else if (cat === 'consultation') btn.textContent = en ? 'Consultations' : 'Consultations';
      else if (cat === 'followup') btn.textContent = en ? 'Follow-ups' : 'Suivis';
      else if (cat === 'vaccination') btn.textContent = en ? 'Vaccination' : 'Vaccination';
    }
  }

  function makeLinkCard(link, { showPinBtn = false, showUnpinBtn = false } = {}) {
    const card = el('div', `chat-link-card is-${link.kind}`);
    const openBtn = el('button', 'chat-link-open');
    openBtn.type = 'button';
    openBtn.dataset.recordKind = link.kind;
    openBtn.dataset.recordId = link.recordId;
    const badge = el('span', 'chat-link-kind', kindLabel(link.kind));
    const body = el('span', 'chat-link-body');
    body.append(el('strong', 'chat-link-title', link.label || kindLabel(link.kind)));
    if (link.meta) body.append(el('span', 'chat-link-meta small muted', link.meta));
    const arrow = el('span', 'chat-link-arrow', isEn() ? 'Open →' : 'Ouvrir →');
    openBtn.append(badge, body, arrow);
    openBtn.addEventListener('click', () => {
      void options.onOpenLinkedRecord?.(link);
    });
    card.append(openBtn);
    if (showPinBtn) {
      const pinBtn = el('button', 'secondary compact-btn chat-link-pin-btn', isEn() ? 'Pin' : 'Épingler');
      pinBtn.type = 'button';
      pinBtn.addEventListener('click', () => { void pinLinkToActiveTab(link); });
      card.append(pinBtn);
    }
    if (showUnpinBtn) {
      const unpinBtn = el('button', 'secondary compact-btn chat-link-unpin-btn', isEn() ? 'Unpin' : 'Désépingler');
      unpinBtn.type = 'button';
      unpinBtn.id = 'chat-unpin-btn';
      unpinBtn.addEventListener('click', () => { void unpinActiveTab(); });
      card.append(unpinBtn);
    }
    return card;
  }

  function renderTabs(unread) {
    const en = isEn();
    const activeCount = (chatState.tabs || []).filter((t) => !t.archived).length;
    const archivedCount = (chatState.tabs || []).filter((t) => t.archived).length;
    const af = q('chat-filter-active');
    const ar = q('chat-filter-archived');
    if (af) {
      af.textContent = en ? `Active (${activeCount})` : `Actifs (${activeCount})`;
      af.setAttribute('aria-pressed', String(tabFilter === 'active'));
    }
    if (ar) {
      ar.textContent = en ? `Archived (${archivedCount})` : `Archivés (${archivedCount})`;
      ar.setAttribute('aria-pressed', String(tabFilter === 'archived'));
    }
    const list = q('chat-tabs-list');
    if (!list) return;
    const tabs = filteredTabs();
    const tabButtons = [];
    for (const tab of tabs) {
      const btn = el('button', 'chat-thread-tab');
      btn.type = 'button';
      btn.dataset.tabId = tab.id;
      const isSelected = tab.id === activeTabId;
      if (isSelected) btn.setAttribute('aria-current', 'true');
      const left = el('span', 'chat-thread-tab-main');
      left.append(el('span', 'chat-thread-tab-title', tab.title));
      const latestTs = unread.latestByTab?.[tab.id] || 0;
      const count = chatState.messages.filter((m) => m.tabId === tab.id).length;
      const metaText = latestTs
        ? `${formatMessageTime(latestTs)} · ${count}`
        : (en ? `${count} msg` : `${count} msg`);
      left.append(el('span', 'chat-thread-tab-meta small muted', metaText));
      const tabUnread = unread.byTab?.[tab.id] || 0;
      const badge = el('span', 'chat-tab-unread', tabUnread > 99 ? '99+' : String(tabUnread));
      badge.hidden = tabUnread <= 0;
      btn.append(left, badge);
      btn.addEventListener('click', () => {
        activeTabId = tab.id;
        renameOpen = false;
        markTabRead(tab.id);
        render();
        scrollMessagesToBottom();
      });
      tabButtons.push(btn);
    }
    if (!tabButtons.length) {
      tabButtons.push(el('p', 'small muted chat-no-tabs',
        tabFilter === 'archived'
          ? (en ? 'No archived chats.' : 'Aucune discussion archivée.')
          : (en ? 'No active chats.' : 'Aucune discussion active.')));
    }
    list.replaceChildren(...tabButtons);
  }

  function renderSenders() {
    const en = isEn();
    const active = resolveActiveSender();
    const chip = q('chat-active-sender-chip');
    if (chip) {
      if (active) {
        const role = roleLabel(active.role);
        chip.textContent = en
          ? `Sending as: ${active.name}${role ? ` · ${role}` : ''}`
          : `Envoi : ${active.name}${role ? ` · ${role}` : ''}`;
        chip.classList.remove('is-unset');
      } else {
        chip.textContent = en ? 'Sender: not set' : 'Envoi : nom requis';
        chip.classList.add('is-unset');
      }
    }
    const pillsHost = q('chat-sender-pills');
    if (pillsHost) {
      const seenNames = new Set();
      const pills = [];
      const addPill = (sender) => {
        const key = `${sender.source}:${sender.id}`;
        const labelText = sender.role ? `${sender.name} (${roleLabel(sender.role)})` : sender.name;
        if (seenNames.has(key)) return;
        seenNames.add(key);
        const btn = el('button', 'secondary compact-btn chat-sender-pill', labelText);
        btn.type = 'button';
        btn.dataset.senderKey = key;
        const isCurrent = Boolean(
          active
          && ((active.source === sender.source && active.id === sender.id)
            || (active.name === sender.name && active.role === sender.role)),
        );
        btn.setAttribute('aria-pressed', String(isCurrent));
        btn.addEventListener('click', () => {
          selectSender(sender, { explicit: true });
          identityFormOpen = false;
          setStatus('');
          renderSenders();
          q('chat-identity-prompt').hidden = true;
          q('chat-composer-input')?.focus?.();
        });
        pills.push(btn);
      };
      for (const m of staffRoster) {
        if (!m?.name) continue;
        addPill({ source: 'staff', id: m.id, name: m.name, role: m.role || '' });
      }
      const sortedLocal = [...senderStore.localSenders].sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
      for (const s of sortedLocal) {
        if (!s?.name) continue;
        addPill({ source: 'local', id: s.id, name: s.name, role: s.role || '' });
      }
      const addBtn = el('button', 'secondary compact-btn chat-sender-pill chat-sender-add-btn', en ? '+ Add' : '+ Ajouter');
      addBtn.type = 'button';
      addBtn.id = 'chat-sender-add-btn';
      addBtn.addEventListener('click', () => {
        identityFormOpen = true;
        const form = q('chat-identity-prompt');
        if (form) form.hidden = false;
        const cancelBtn = q('chat-sender-cancel-btn');
        if (cancelBtn) cancelBtn.hidden = !resolveActiveSender();
        q('chat-sender-name-input')?.focus?.();
      });
      pills.push(addBtn);
      pillsHost.replaceChildren(...pills);
    }

    const identityPrompt = q('chat-identity-prompt');
    const shouldForcePrompt = !active && Boolean(currentTab()) && !currentTab()?.archived;
    if (identityPrompt) {
      identityPrompt.hidden = !(identityFormOpen || shouldForcePrompt);
    }
    const cancelBtn = q('chat-sender-cancel-btn');
    if (cancelBtn) cancelBtn.hidden = !active;
  }

  function renderLinkPicker() {
    const picker = q('chat-link-picker');
    if (!picker) return;
    picker.hidden = !linkPickerOpen;
    if (!linkPickerOpen) return;
    const en = isEn();
    for (const btn of container.querySelectorAll('.chat-link-cat-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.linkCat === linkCategory));
    }
    const term = linkSearch.trim().toLowerCase();
    const pool = [];
    if (linkCategory === 'all' || linkCategory === 'consultation') pool.push(...(linkOptions.consultations || []));
    if (linkCategory === 'all' || linkCategory === 'followup') pool.push(...(linkOptions.followups || []));
    if (linkCategory === 'all' || linkCategory === 'vaccination') pool.push(...(linkOptions.vaccinations || []));
    const filtered = term
      ? pool.filter((item) => `${item.label} ${item.meta} ${item.recordId}`.toLowerCase().includes(term))
      : pool;
    const host = q('chat-link-results');
    if (!host) return;
    if (!filtered.length) {
      host.replaceChildren(el('p', 'small muted', en ? 'No matching local records.' : 'Aucun dossier local correspondant.'));
      return;
    }
    const rows = filtered.slice(0, 40).map((item) => {
      const row = el('div', 'chat-link-result-row');
      const info = el('div', 'chat-link-result-info');
      info.append(
        el('span', 'chat-link-kind', kindLabel(item.kind)),
        el('strong', '', item.label),
      );
      if (item.meta) info.append(el('span', 'small muted', item.meta));
      const actions = el('div', 'chat-link-result-actions');
      const attach = el('button', 'secondary compact-btn', en ? 'Attach' : 'Joindre');
      attach.type = 'button';
      attach.addEventListener('click', () => {
        const k = linkKey(item);
        if (pendingLinks.some((p) => linkKey(p) === k)) return;
        if (pendingLinks.length >= 5) {
          setStatus(en ? 'Maximum 5 linked records per message.' : 'Maximum de 5 dossiers liés par message.');
          return;
        }
        pendingLinks = [...pendingLinks, item];
        renderPendingLinks();
        setStatus('');
      });
      const pin = el('button', 'secondary compact-btn', en ? 'Pin' : 'Épingler');
      pin.type = 'button';
      pin.addEventListener('click', () => { void pinLinkToActiveTab(item); });
      actions.append(attach, pin);
      row.append(info, actions);
      return row;
    });
    host.replaceChildren(...rows);
  }

  function renderPendingLinks() {
    const strip = q('chat-pending-links');
    if (!strip) return;
    strip.hidden = pendingLinks.length === 0;
    if (!pendingLinks.length) {
      strip.replaceChildren();
      return;
    }
    const chips = pendingLinks.map((item, idx) => {
      const chip = el('span', 'chat-pending-chip');
      chip.append(el('span', 'chat-link-kind', kindLabel(item.kind)));
      chip.append(el('span', '', item.label || item.recordId));
      const rm = el('button', 'chat-pending-remove', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', isEn() ? `Remove ${item.label}` : `Retirer ${item.label}`);
      rm.addEventListener('click', () => {
        pendingLinks = pendingLinks.filter((_, i) => i !== idx);
        renderPendingLinks();
      });
      chip.append(rm);
      return chip;
    });
    strip.replaceChildren(...chips);
  }

  function scrollMessagesToBottom() {
    const list = q('chat-messages-list');
    if (list) list.scrollTop = list.scrollHeight;
  }

  function renderStickies() {
    const en = isEn();
    const bar = q('chat-stickies-bar');
    const form = q('chat-sticky-form');
    const list = q('chat-stickies-list');
    if (!bar || !form || !list) return;
    const stickies = Array.isArray(chatState.stickies) ? chatState.stickies : [];
    form.hidden = !stickyFormOpen;
    bar.hidden = !stickyFormOpen && stickies.length === 0;
    for (const dot of form.querySelectorAll('.chat-sticky-color-dot')) {
      dot.setAttribute('aria-pressed', String(dot.dataset.stickyColor === stickyColor));
    }
    const cards = stickies.map((st) => {
      const card = el('div', `chat-sticky-card is-${st.color || 'amber'}`);
      card.dataset.stickyId = st.id;
      const textP = el('p', 'chat-sticky-text', st.text);
      const foot = el('div', 'chat-sticky-foot');
      const meta = [st.authorName, formatMessageTime(st.updatedAt || st.createdAt)].filter(Boolean).join(' · ');
      foot.append(el('span', 'small muted', meta));
      const del = el('button', 'ghost compact-btn chat-sticky-del', '×');
      del.type = 'button';
      del.setAttribute('aria-label', en ? 'Delete sticky note' : 'Supprimer le post-it');
      del.addEventListener('click', async () => {
        const reply = await options.api?.('pharmacy-chat-sticky-delete', { id: st.id });
        if (reply?.ok) {
          chatState = reply.chat;
          render();
        }
      });
      foot.append(del);
      card.append(textP, foot);
      return card;
    });
    list.replaceChildren(...cards);
  }

  function syncComposerModeUi() {
    const tBtn = q('chat-task-toggle');
    const uBtn = q('chat-urgent-toggle');
    const asSel = q('chat-assignee-select');
    const presets = q('chat-task-presets');
    if (tBtn) tBtn.setAttribute('aria-pressed', String(composeIsTask));
    if (uBtn) uBtn.setAttribute('aria-pressed', String(composeUrgent));
    if (asSel) {
      asSel.hidden = !composeIsTask;
      asSel.value = composeAssignee;
    }
    if (presets) presets.hidden = !composeIsTask;
  }

  function render() {
    ensureLocalScope();
    applyStaticLang();
    const en = isEn();
    const unread = notifyUnread();
    renderTabs(unread);
    renderStickies();
    syncComposerModeUi();

    const tab = currentTab();
    const titleEl = q('chat-active-tab-title');
    const archivedPill = q('chat-archived-pill');
    const renameBtn = q('chat-rename-tab-btn');
    const archiveBtn = q('chat-archive-tab-btn');
    const renameForm = q('chat-rename-tab-form');
    const pinnedBar = q('chat-pinned-bar');
    const messagesList = q('chat-messages-list');
    const emptyState = q('chat-empty-state');
    const archivedNotice = q('chat-archived-notice');
    const composerForm = q('chat-composer-form');

    // Update message filter pill counts for the current tab
    const tabAllMsgs = tab ? chatState.messages.filter((m) => m.tabId === tab.id) : [];
    const openTabTasks = tabAllMsgs.filter((m) => m.isTask && m.taskStatus !== 'done').length;
    const urgentTabCount = tabAllMsgs.filter((m) => m.urgent).length;
    for (const btn of container.querySelectorAll('.chat-msg-filter-btn')) {
      const fk = btn.dataset.msgFilter;
      btn.setAttribute('aria-pressed', String(fk === msgFilter));
      if (fk === 'all') btn.textContent = en ? 'All' : 'Tous';
      else if (fk === 'tasks') btn.textContent = en ? `To do (${openTabTasks})` : `À faire (${openTabTasks})`;
      else if (fk === 'urgent') btn.textContent = urgentTabCount ? (en ? `Urgent (${urgentTabCount})` : `Urgent (${urgentTabCount})`) : 'Urgent';
    }

    if (!tab) {
      if (titleEl) titleEl.textContent = en ? 'No chat selected' : 'Aucune discussion sélectionnée';
      if (archivedPill) archivedPill.hidden = true;
      if (renameBtn) renameBtn.disabled = true;
      if (archiveBtn) archiveBtn.hidden = true;
      if (renameForm) renameForm.hidden = true;
      if (pinnedBar) pinnedBar.hidden = true;
      if (messagesList) messagesList.replaceChildren();
      if (emptyState) {
        emptyState.hidden = false;
        emptyState.textContent = tabFilter === 'archived'
          ? (en ? 'No archived conversations.' : 'Aucune conversation archivée.')
          : (en ? 'Create a tab to start chatting.' : 'Créez un onglet pour commencer.');
      }
      if (archivedNotice) archivedNotice.hidden = true;
      if (composerForm) composerForm.hidden = true;
      renderSenders();
      renderLinkPicker();
      renderPendingLinks();
      return;
    }

    if (titleEl) titleEl.textContent = tab.title;
    if (archivedPill) archivedPill.hidden = !tab.archived;
    if (renameBtn) renameBtn.disabled = false;
    if (archiveBtn) {
      archiveBtn.hidden = false;
      archiveBtn.textContent = tab.archived ? (en ? 'Restore' : 'Restaurer') : (en ? 'Archive' : 'Archiver');
    }
    if (renameForm) {
      renameForm.hidden = !renameOpen;
      if (renameOpen) {
        const input = q('chat-rename-tab-input');
        if (input && document.activeElement !== input) input.value = tab.title;
      }
    }

    if (pinnedBar) {
      if (tab.pinnedLink) {
        pinnedBar.hidden = false;
        const lbl = el('span', 'chat-pinned-label small', en ? 'Pinned record' : 'Dossier épinglé');
        pinnedBar.replaceChildren(lbl, makeLinkCard(tab.pinnedLink, { showUnpinBtn: true }));
      } else {
        pinnedBar.hidden = true;
        pinnedBar.replaceChildren();
      }
    }

    const msgs = tabAllMsgs.filter((m) => {
      if (msgFilter === 'tasks') return m.isTask && m.taskStatus !== 'done';
      if (msgFilter === 'urgent') return Boolean(m.urgent);
      return true;
    });
    if (messagesList) {
      const nodes = msgs.map((m) => {
        const own = Boolean(m.senderSessionId && localSessionId && m.senderSessionId === localSessionId);
        const cls = [
          'chat-message',
          own ? 'is-own-session' : '',
          m.urgent ? 'is-urgent' : '',
          m.isTask ? `is-task is-task-${m.taskStatus || 'todo'}` : '',
        ].filter(Boolean).join(' ');
        const article = el('article', cls);
        article.dataset.messageId = m.id;
        const head = el('div', 'chat-message-head');
        const senderSpan = el('strong', 'chat-message-sender', m.senderName);
        head.append(senderSpan);
        const rLabel = roleLabel(m.senderRole);
        if (rLabel) head.append(el('span', 'chat-role-pill', rLabel));
        if (m.urgent) head.append(el('span', 'chat-urgent-pill', 'Urgent'));
        if (m.isTask) {
          const aLabel = assigneeLabel(m.assigneeRole);
          if (aLabel) head.append(el('span', 'chat-assignee-pill', `→ ${aLabel}`));
          const stText = m.taskStatus === 'done'
            ? (en ? `Done ✓${m.taskCompletedBy ? ` · ${m.taskCompletedBy}` : ''}` : `Fait ✓${m.taskCompletedBy ? ` · ${m.taskCompletedBy}` : ''}`)
            : (m.taskStatus === 'doing' ? (en ? 'In progress' : 'En cours') : (en ? 'To do' : 'À faire'));
          head.append(el('span', `chat-task-status-pill is-${m.taskStatus || 'todo'}`, stText));
        }
        head.append(el('time', 'chat-message-time small muted', formatMessageTime(m.createdAt)));
        article.append(head);
        if (m.text) {
          article.append(el('p', 'chat-message-text', m.text));
        }
        if (Array.isArray(m.links) && m.links.length > 0) {
          const linksWrap = el('div', 'chat-message-links');
          for (const link of m.links) {
            linksWrap.append(makeLinkCard(link, { showPinBtn: !tab.archived }));
          }
          article.append(linksWrap);
        }
        if (m.isTask && !tab.archived) {
          const taskBar = el('div', 'chat-task-actions');
          if (m.taskStatus === 'todo') {
            const doingBtn = el('button', 'ghost compact-btn', en ? 'In progress' : 'En cours');
            doingBtn.type = 'button';
            doingBtn.addEventListener('click', () => { void updateTaskStatus(m.id, 'doing'); });
            taskBar.append(doingBtn);
          }
          const doneBtn = el(
            'button',
            m.taskStatus === 'done' ? 'ghost compact-btn' : 'primary compact-btn chat-task-done-btn',
            m.taskStatus === 'done' ? (en ? 'Reopen' : 'Rouvrir') : (en ? 'Done ✓' : 'Fait ✓'),
          );
          doneBtn.type = 'button';
          doneBtn.addEventListener('click', () => {
            void updateTaskStatus(m.id, m.taskStatus === 'done' ? 'todo' : 'done');
          });
          taskBar.append(doneBtn);
          article.append(taskBar);
        }
        return article;
      });
      messagesList.replaceChildren(...nodes);
    }
    if (emptyState) {
      emptyState.hidden = msgs.length > 0;
      emptyState.textContent = msgFilter === 'tasks'
        ? (en ? 'No open tasks in this tab.' : 'Aucune tâche en attente dans cet onglet.')
        : msgFilter === 'urgent'
          ? (en ? 'No urgent messages in this tab.' : 'Aucun message urgent dans cet onglet.')
          : (en ? 'No messages in this tab yet.' : 'Aucun message dans cet onglet pour le moment.');
    }
    if (archivedNotice) archivedNotice.hidden = !tab.archived;
    if (composerForm) composerForm.hidden = Boolean(tab.archived);

    renderSenders();
    renderLinkPicker();
    renderPendingLinks();
  }

  async function refreshLinkOptions() {
    const reply = await options.api?.('pharmacy-chat-link-options', {});
    if (reply?.ok && reply.items) {
      linkOptions = reply.items;
      renderLinkPicker();
    }
  }

  async function pinLinkToActiveTab(link) {
    const tab = currentTab();
    if (!tab) return;
    const sender = resolveActiveSender();
    const reply = await options.api?.('pharmacy-chat-tab-save', {
      id: tab.id,
      pinnedLink: link,
      pinnedBy: sender?.name || '',
    });
    if (reply?.ok) {
      chatState = reply.chat;
      setStatus(isEn() ? 'Record pinned to thread header.' : 'Dossier épinglé en en-tête.');
      render();
    }
  }

  async function unpinActiveTab() {
    const tab = currentTab();
    if (!tab) return;
    const reply = await options.api?.('pharmacy-chat-tab-save', {
      id: tab.id,
      clearPinnedLink: true,
    });
    if (reply?.ok) {
      chatState = reply.chat;
      setStatus('');
      render();
    }
  }

  async function updateTaskStatus(msgId, taskStatus) {
    const sender = resolveActiveSender();
    const reply = await options.api?.('pharmacy-chat-message-update', {
      id: msgId,
      taskStatus,
      completedBy: sender?.name || activeVaultActor?.name || '',
    });
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function sendMessage() {
    const en = isEn();
    const tab = currentTab();
    if (!tab || tab.archived) return;
    const sender = resolveActiveSender();
    if (!sender) {
      identityFormOpen = true;
      renderSenders();
      setStatus(en ? 'Enter your name before sending a message.' : 'Indiquez votre nom avant d’envoyer un message.');
      q('chat-sender-name-input')?.focus?.();
      return;
    }
    const input = q('chat-composer-input');
    const textVal = input?.value?.trim?.() ?? '';
    if (!textVal && pendingLinks.length === 0) {
      setStatus(en ? 'Write a message or link a record first.' : 'Écrivez un message ou liez un dossier.');
      input?.focus?.();
      return;
    }
    const sendBtn = q('chat-send-btn');
    if (sendBtn) sendBtn.disabled = true;
    try {
      ensureLocalScope();
      const reply = await options.api?.('pharmacy-chat-message-add', {
        tabId: tab.id,
        senderName: sender.name,
        senderRole: sender.role,
        senderStaffId: sender.source === 'staff' ? sender.id : '',
        senderSessionId: localSessionId,
        text: textVal,
        links: pendingLinks,
        isTask: composeIsTask,
        assigneeRole: composeIsTask ? composeAssignee : '',
        urgent: composeUrgent,
      });
      if (!reply?.ok) {
        setStatus(en ? 'Unable to send message.' : 'Impossible d’envoyer le message.');
        return;
      }
      chatState = reply.chat;
      if (reply.message?.createdAt) markTabRead(tab.id, reply.message.createdAt);
      if (input) input.value = '';
      pendingLinks = [];
      linkPickerOpen = false;
      composeIsTask = false;
      composeUrgent = false;
      setStatus('');
      render();
      scrollMessagesToBottom();
      input?.focus?.();
    } finally {
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  function bindEvents() {
    q('chat-filter-active')?.addEventListener('click', () => {
      tabFilter = 'active';
      renameOpen = false;
      const list = filteredTabs();
      if (list.length && !list.some((t) => t.id === activeTabId)) activeTabId = list[0].id;
      if (options.isVisible?.()) markTabRead(activeTabId);
      render();
    });

    q('chat-filter-archived')?.addEventListener('click', () => {
      tabFilter = 'archived';
      renameOpen = false;
      const list = filteredTabs();
      if (list.length && !list.some((t) => t.id === activeTabId)) activeTabId = list[0].id;
      render();
    });

    q('chat-new-tab-btn')?.addEventListener('click', () => {
      newTabOpen = !newTabOpen;
      const form = q('chat-new-tab-form');
      if (form) form.hidden = !newTabOpen;
      if (newTabOpen) q('chat-new-tab-input')?.focus?.();
    });

    q('chat-new-tab-cancel')?.addEventListener('click', () => {
      newTabOpen = false;
      q('chat-new-tab-form').hidden = true;
      q('chat-new-tab-input').value = '';
    });

    q('chat-new-tab-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const titleVal = q('chat-new-tab-input')?.value?.trim?.() ?? '';
      if (!titleVal) return;
      const sender = resolveActiveSender();
      const reply = await options.api?.('pharmacy-chat-tab-save', {
        title: titleVal,
        archived: false,
        createdBy: sender?.name || '',
      });
      if (reply?.ok) {
        chatState = reply.chat;
        tabFilter = 'active';
        activeTabId = reply.tab.id;
        newTabOpen = false;
        q('chat-new-tab-form').hidden = true;
        q('chat-new-tab-input').value = '';
        setStatus('');
        render();
        q('chat-composer-input')?.focus?.();
      }
    });

    q('chat-rename-tab-btn')?.addEventListener('click', () => {
      const tab = currentTab();
      if (!tab) return;
      renameOpen = !renameOpen;
      const form = q('chat-rename-tab-form');
      if (form) form.hidden = !renameOpen;
      if (renameOpen) {
        const input = q('chat-rename-tab-input');
        if (input) {
          input.value = tab.title;
          input.focus?.();
        }
      }
    });

    q('chat-rename-tab-cancel')?.addEventListener('click', () => {
      renameOpen = false;
      q('chat-rename-tab-form').hidden = true;
    });

    q('chat-rename-tab-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const tab = currentTab();
      if (!tab) return;
      const nextTitle = q('chat-rename-tab-input')?.value?.trim?.() ?? '';
      if (!nextTitle) return;
      const reply = await options.api?.('pharmacy-chat-tab-save', {
        id: tab.id,
        title: nextTitle,
      });
      if (reply?.ok) {
        chatState = reply.chat;
        renameOpen = false;
        setStatus('');
        render();
      }
    });

    const toggleArchive = async () => {
      const tab = currentTab();
      if (!tab) return;
      const nextArchived = !tab.archived;
      const reply = await options.api?.('pharmacy-chat-tab-save', {
        id: tab.id,
        archived: nextArchived,
      });
      if (reply?.ok) {
        chatState = reply.chat;
        renameOpen = false;
        tabFilter = 'active';
        if (nextArchived) {
          const remaining = filteredTabs();
          activeTabId = remaining[0]?.id || '';
        } else {
          activeTabId = tab.id;
        }
        setStatus(nextArchived
          ? (isEn() ? 'Conversation archived.' : 'Conversation archivée.')
          : (isEn() ? 'Conversation restored.' : 'Conversation restaurée.'));
        render();
      }
    };
    q('chat-archive-tab-btn')?.addEventListener('click', () => { void toggleArchive(); });
    q('chat-restore-inline-btn')?.addEventListener('click', () => { void toggleArchive(); });

    q('chat-identity-prompt')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const name = q('chat-sender-name-input')?.value?.trim?.() ?? '';
      const role = q('chat-sender-role-select')?.value ?? '';
      if (!name) {
        setStatus(isEn() ? 'Enter your name.' : 'Entrez votre nom.');
        q('chat-sender-name-input')?.focus?.();
        return;
      }
      selectSender({ source: 'local', id: `local-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || Date.now()}`, name, role }, { explicit: true });
      q('chat-sender-name-input').value = '';
      q('chat-sender-role-select').value = '';
      identityFormOpen = false;
      setStatus('');
      renderSenders();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-sender-cancel-btn')?.addEventListener('click', () => {
      identityFormOpen = false;
      q('chat-identity-prompt').hidden = true;
    });

    q('chat-attach-toggle')?.addEventListener('click', () => {
      linkPickerOpen = !linkPickerOpen;
      renderLinkPicker();
      if (linkPickerOpen) {
        void refreshLinkOptions();
        q('chat-link-search')?.focus?.();
      }
    });

    q('chat-link-picker-close')?.addEventListener('click', () => {
      linkPickerOpen = false;
      renderLinkPicker();
    });

    q('chat-link-search')?.addEventListener('input', (ev) => {
      linkSearch = ev.target?.value ?? '';
      renderLinkPicker();
    });

    for (const btn of container.querySelectorAll('.chat-link-cat-btn')) {
      btn.addEventListener('click', () => {
        linkCategory = btn.dataset.linkCat || 'all';
        renderLinkPicker();
      });
    }

    for (const btn of container.querySelectorAll('.chat-msg-filter-btn')) {
      btn.addEventListener('click', () => {
        msgFilter = btn.dataset.msgFilter || 'all';
        render();
      });
    }

    q('chat-sticky-toggle')?.addEventListener('click', () => {
      stickyFormOpen = !stickyFormOpen;
      renderStickies();
      if (stickyFormOpen) q('chat-sticky-input')?.focus?.();
    });

    q('chat-sticky-cancel')?.addEventListener('click', () => {
      stickyFormOpen = false;
      const si = q('chat-sticky-input');
      if (si) si.value = '';
      renderStickies();
    });

    for (const dot of container.querySelectorAll('.chat-sticky-color-dot')) {
      dot.addEventListener('click', () => {
        stickyColor = dot.dataset.stickyColor || 'amber';
        renderStickies();
      });
    }

    q('chat-sticky-form')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const textVal = q('chat-sticky-input')?.value?.trim?.() ?? '';
      if (!textVal) return;
      const sender = resolveActiveSender();
      const reply = await options.api?.('pharmacy-chat-sticky-save', {
        text: textVal,
        color: stickyColor,
        authorName: sender?.name || activeVaultActor?.name || '',
        authorRole: sender?.role || activeVaultActor?.role || '',
      });
      if (reply?.ok) {
        chatState = reply.chat;
        stickyFormOpen = false;
        const si = q('chat-sticky-input');
        if (si) si.value = '';
        render();
      }
    });

    q('chat-task-toggle')?.addEventListener('click', () => {
      composeIsTask = !composeIsTask;
      syncComposerModeUi();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-assignee-select')?.addEventListener('change', (ev) => {
      composeAssignee = ev.target?.value || 'comptoir';
    });

    q('chat-urgent-toggle')?.addEventListener('click', () => {
      composeUrgent = !composeUrgent;
      syncComposerModeUi();
      q('chat-composer-input')?.focus?.();
    });

    for (const pBtn of container.querySelectorAll('.chat-task-preset-chip')) {
      pBtn.addEventListener('click', () => {
        const input = q('chat-composer-input');
        if (!input) return;
        const snippet = isEn() ? (pBtn.dataset.presetEn || '') : (pBtn.dataset.presetFr || '');
        const prev = input.value.trim();
        input.value = prev ? `${prev} — ${snippet}` : `${snippet} : `;
        input.focus?.();
      });
    }

    q('chat-composer-input')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        void sendMessage();
      }
    });

    q('chat-composer-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void sendMessage();
    });
  }

  async function refresh({ markReadIfVisible = true } = {}) {
    const seq = ++loadSeq;
    ensureLocalScope();
    const reply = await options.api?.('pharmacy-chat-get', {});
    if (seq !== loadSeq || !reply?.ok) return;
    chatState = reply.chat;
    staffRoster = Array.isArray(reply.staffRoster) ? reply.staffRoster : [];
    activeVaultActor = reply.activeActor ?? null;
    if (markReadIfVisible && options.isVisible?.()) {
      const tab = currentTab();
      if (tab && !tab.archived) markTabRead(tab.id);
    }
    render();
  }

  async function activate() {
    ensureLocalScope();
    await refresh({ markReadIfVisible: true });
    scrollMessagesToBottom();
    if (linkPickerOpen) void refreshLinkOptions();
  }

  function syncStaffActor(actor) {
    activeVaultActor = actor ?? null;
    if (actor?.name && !userOverrodeStaff) {
      selectSender({ source: 'staff', id: actor.id || '', name: actor.name, role: actor.role || '' }, { explicit: false });
    }
    renderSenders();
  }

  async function composeForRecord(link, { isTask = true, assigneeRole = 'comptoir', urgent = false, text = '' } = {}) {
    await activate();
    tabFilter = 'active';
    msgFilter = 'all';
    const activeTabs = filteredTabs();
    if (activeTabs.length && !activeTabs.some((t) => t.id === activeTabId)) {
      activeTabId = activeTabs[0].id;
    }
    if (link && link.kind && link.recordId) {
      const k = linkKey(link);
      if (!pendingLinks.some((p) => linkKey(p) === k)) {
        pendingLinks = [...pendingLinks.slice(0, 4), link];
      }
    }
    composeIsTask = Boolean(isTask);
    composeAssignee = assigneeRole || 'comptoir';
    composeUrgent = Boolean(urgent);
    render();
    const input = q('chat-composer-input');
    if (input) {
      if (text && !input.value.trim()) input.value = text;
      input.focus?.();
    }
    scrollMessagesToBottom();
  }

  function reset() {
    loadSeq += 1;
    chatState = { tabs: [], messages: [], stickies: [], updatedAt: 0 };
    staffRoster = [];
    activeVaultActor = null;
    pendingLinks = [];
    linkPickerOpen = false;
    linkSearch = '';
    linkCategory = 'all';
    linkOptions = { consultations: [], followups: [], vaccinations: [] };
    renameOpen = false;
    newTabOpen = false;
    identityFormOpen = false;
    stickyFormOpen = false;
    stickyColor = 'amber';
    composeIsTask = false;
    composeUrgent = false;
    composeAssignee = 'comptoir';
    tabFilter = 'active';
    msgFilter = 'all';
    activeTabId = 'lab-general';
    scopePrefix = '';
    localSessionId = '';
    readCursors = {};
    senderStore = { activeId: '', activeSource: '', activeName: '', activeRole: '', localSenders: [] };
    userOverrodeStaff = false;
    const comp = q('chat-composer-input');
    if (comp) comp.value = '';
    setStatus('');
    render();
  }

  buildSkeleton();
  window.addEventListener('pharmasoins:langchange', () => {
    render();
  });

  return { activate, refresh, syncStaffActor, reset, composeForRecord, getUnreadSummary: computeUnread };
}
