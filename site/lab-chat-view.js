// Private lab chat ("Clavardage") and Team Agenda ("Agenda d'équipe") for the Pharmasoins dashboard.
// All discussions, stickies, dated team agenda notes, and linked record cards stay strictly inside
// the pharmacy's local encrypted PharmacyVault. Pure DOM APIs (zero innerHTML, zero inline styles).

import {
  buildMonthCalendarCells,
  buildWeekDays,
  filterAgendaItems,
  formatAgendaDateHeading,
  formatCreatedStamp,
  formatMonthTitle,
  formatShortAgendaDate,
  isAgendaItemDone,
  isValidIsoDate,
  localIsoDate,
  parseIsoDateLocal,
  shiftIsoDate,
  summarizeAgendaByDate,
} from './lab-chat-agenda-utils.js?v=20261231-chat3';
import {
  CHAT_FONT_FAMILY_OPTIONS,
  CHAT_FONT_SIZE_OPTIONS,
  CHAT_TONE_OPTIONS,
  EMOJI_CATEGORIES,
  QUICK_REACTIONS,
  buildEditorNodesFromMarkup,
  buildFormattedMessageNode,
  deserializeMarkupToEditor,
  formatClasses,
  insertIntoEditor,
  insertPlainTextIntoEditor,
  isEditorEmpty,
  normalizeFormatClient,
  rememberRecentEmoji,
  searchEmojis,
  serializeEditorToMarkup,
} from './lab-chat-rich.js?v=20261231-chat3';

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
  'lab-req': 'Labo à imprimer',
  'avis-md': 'Avis MD à faxer',
  'patient-plan': 'Plan patient',
  doc: 'Document clinique',
});

const KIND_LABELS_EN = Object.freeze({
  consultation: 'Consultation',
  followup: 'Follow-up',
  vaccination: 'Vaccination',
  'lab-req': 'Lab req to print',
  'avis-md': 'MD notice to fax',
  'patient-plan': 'Patient plan',
  doc: 'Clinical doc',
});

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

const SHIFT_LABELS_FR = Object.freeze({
  am: 'Matin',
  pm: 'Après-midi',
  evening: 'Soir',
});

const SHIFT_LABELS_EN = Object.freeze({
  am: 'Morning',
  pm: 'Afternoon',
  evening: 'Evening',
});

// Monday-first weekday headers matching Horaire (#month-calendar)
const WEEKDAYS_FR = Object.freeze(['LUN', 'MAR', 'MER', 'JEU', 'VEN', 'SAM', 'DIM']);
const WEEKDAYS_EN = Object.freeze(['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']);
const STICKY_COLORS = Object.freeze(['amber', 'blue', 'teal', 'rose']);

function isEn() {
  return window.pharmasoinsSiteLang?.get?.() === 'en' || document.documentElement?.lang === 'en';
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

function assigneeLabel(role) {
  const map = isEn() ? ASSIGNEE_LABELS_EN : ASSIGNEE_LABELS_FR;
  return role && Object.hasOwn(map, role) ? map[role] : '';
}

function shiftLabel(slot) {
  const map = isEn() ? SHIFT_LABELS_EN : SHIFT_LABELS_FR;
  return slot && Object.hasOwn(map, slot) ? map[slot] : '';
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

/**
 * Pure helper for dynamic viewport fitting: compute the exact pixel height left
 * between the chat panel's top edge and the visual viewport bottom (mobile-safe).
 */
export function computeChatAvailableHeight(panelTop, viewportHeight, minHeight = 320, bottomGap = 8) {
  const top = Math.max(0, Number(panelTop) || 0);
  const vh = Number(viewportHeight) || 0;
  if (!vh) return 0;
  return Math.max(Number(minHeight) || 0, Math.floor(vh - top - (Number(bottomGap) || 0)));
}

export function mountLabChatView(container, options = {}) {
  if (!container) return null;

  let chatState = { tabs: [], messages: [], stickies: [], updatedAt: 0 };
  let staffRoster = [];
  let activeVaultActor = null;
  let workspaceMode = 'chat'; // 'chat' | 'agenda'
  let tabFilter = 'active';
  let activeTabId = 'lab-general';
  let pendingLinks = [];
  let linkPickerOpen = false;
  let linkCategory = 'all';
  let linkSearch = '';
  let linkOptions = { consultations: [], followups: [], vaccinations: [] };
  let renameOpen = false;
  let newTabOpen = false;
  let stickyDialogOpen = false;
  let stickyColor = 'amber';
  let composeIsTask = false;
  let composeUrgent = false;
  let composeAssignee = 'comptoir';
  let composeDueDate = '';
  let composeFormat = { fontSize: 'md', fontFamily: 'sans', tone: '' };
  let pendingGif = null;
  let emojiPopoverOpen = false;
  let emojiCategory = 'pharmacy';
  let emojiSearch = '';
  let emojiTarget = { mode: 'composer', msgId: '' };
  let gifPopoverOpen = false;
  let gifSearch = '';
  let gifItems = [];
  let gifLoading = false;
  let gifState = 'idle'; // 'idle' | 'ready' | 'unconfigured' | 'error'
  let gifProvider = '';
  let gifFetchSeq = 0;
  let gifDebounceTimer = null;
  let schedulePopoverMsgId = '';
  let chatEditMsgId = '';
  let chatConfirmDeleteId = '';
  let contextMenuEl = null;
  let contextMenuMsgId = '';
  let threadContextMenuEl = null;
  let viewportRaf = 0;
  let lastViewportHeightValue = 0;

  // Team agenda ("Agenda d'équipe") state
  const initToday = localIsoDate();
  const initParsed = parseIsoDateLocal(initToday) || new Date();
  let agendaSelectedDate = initToday;
  let agendaCalYear = initParsed.getFullYear();
  let agendaCalMonth = initParsed.getMonth();
  let agendaView = 'day'; // 'day' | 'week' | 'month' | 'list'
  let agendaUrgentOnly = false;
  let agendaQuery = '';
  let agendaShift = '';
  let agendaUrgent = false;
  let agendaPendingLinks = [];
  let agendaEditMsgId = '';
  let agendaConfirmDeleteId = '';

  let readCursors = {};
  let localSessionId = '';
  let scopePrefix = '';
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
    }
    return { scopePrefix, localSessionId };
  }

  function persistReadCursors() {
    const h = helpers();
    if (scopePrefix && h?.saveLocalChatReadCursors) {
      readCursors = h.saveLocalChatReadCursors(scopePrefix, readCursors);
    }
  }

  // Strictly bound to the logged-in Pharmasoins session user (no free-form author picker)
  // so every note, message, and completion carries reliable clinical traceability.
  function resolveActiveSender() {
    if (activeVaultActor?.name) {
      return {
        source: 'staff',
        id: activeVaultActor.id || '',
        name: activeVaultActor.name,
        role: activeVaultActor.role || '',
      };
    }
    return null;
  }

  function requireSessionActor() {
    const actor = resolveActiveSender();
    if (actor) return actor;
    const en = isEn();
    setStatus(en
      ? 'Sign in to your Pharmasoins session first to write or update notes.'
      : 'Connectez-vous à votre session Pharmasoins pour écrire ou modifier une note.');
    options.onOpenStaffSelector?.();
    return null;
  }

  function isOwnChatMessage(m) {
    const actorName = String(activeVaultActor?.name ?? '').trim().toLowerCase();
    const msgSender = String(m?.senderName ?? '').trim().toLowerCase();
    if (actorName && msgSender && actorName === msgSender) return true;
    return Boolean(m?.senderSessionId && localSessionId && m.senderSessionId === localSessionId);
  }

  function isGifOnlyMessage(m) {
    return Boolean(m?.gif?.url) && !String(m?.text ?? '').trim();
  }

  // Dynamic viewport fitting (same pattern as AI Chat Tab 1ac2cd8): keep header + composer
  // visible inside the visual viewport across desktop, tablet, and mobile screens.
  function syncViewportHeight() {
    if (!container || container.hidden) return;
    const rect = container.getBoundingClientRect?.();
    if (!rect) return;
    const viewportH = Number(globalThis.visualViewport?.height)
      || Number(globalThis.innerHeight)
      || Number(document.documentElement?.clientHeight)
      || 0;
    const available = computeChatAvailableHeight(rect.top, viewportH, 320, 8);
    if (!available || available === lastViewportHeightValue) return;
    lastViewportHeightValue = available;
    container.style?.setProperty?.('--chat-available-height', `${available}px`);
  }

  function scheduleViewportSync() {
    if (viewportRaf) return;
    const raf = typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame.bind(globalThis)
      : (cb) => setTimeout(cb, 16);
    viewportRaf = raf(() => {
      viewportRaf = 0;
      syncViewportHeight();
    });
  }

  function bindViewportSync() {
    if (typeof window === 'undefined') return;
    const onViewportChange = () => scheduleViewportSync();
    window.addEventListener('resize', onViewportChange, { passive: true });
    window.addEventListener('scroll', onViewportChange, { passive: true });
    window.visualViewport?.addEventListener?.('resize', onViewportChange);
    window.visualViewport?.addEventListener?.('scroll', onViewportChange);
    document.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(onViewportChange);
      ro.observe(container);
      if (container.parentElement) ro.observe(container.parentElement);
      if (document.body) ro.observe(document.body);
    }
    scheduleViewportSync();
  }

  function syncComposerPlaceholder() {
    const input = q('chat-composer-input');
    if (!input) return;
    input.classList?.toggle?.('is-empty', isEditorEmpty(input));
  }

  function clearComposerEditor() {
    const input = q('chat-composer-input');
    if (!input) return;
    if (typeof input.replaceChildren === 'function') input.replaceChildren();
    else input.textContent = '';
    input.classList?.add?.('is-empty');
  }

  function setComposerEditorText(text) {
    const input = q('chat-composer-input');
    if (!input) return;
    deserializeMarkupToEditor(input, text || '');
    syncComposerPlaceholder();
  }

  function getComposerEditorText() {
    const input = q('chat-composer-input');
    return input ? serializeEditorToMarkup(input).trim() : '';
  }

  function computeUnread() {
    ensureLocalScope();
    const h = helpers();
    if (h?.computeChatUnreadSummary) {
      return h.computeChatUnreadSummary(chatState, {
        sessionId: localSessionId,
        readCursors,
        todayIso: localIsoDate(),
      });
    }
    return {
      total: 0,
      byTab: {},
      latestByTab: {},
      openTasks: 0,
      urgentUnread: 0,
      stickyCount: 0,
      stickyColors: [],
      agendaTodayOpen: 0,
      agendaOverdue: 0,
      agendaUpcoming: 0,
    };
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

  function archivedTabIdSet() {
    return new Set((chatState.tabs || []).filter((t) => t.archived).map((t) => t.id));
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

  function selectAgendaDate(iso) {
    if (!isValidIsoDate(iso)) return;
    agendaSelectedDate = iso;
    const parsed = parseIsoDateLocal(iso);
    if (parsed) {
      agendaCalYear = parsed.getFullYear();
      agendaCalMonth = parsed.getMonth();
    }
    const dateInput = q('chat-agenda-date');
    if (dateInput) dateInput.value = iso;
  }

  function openAgendaOnDate(iso = '') {
    workspaceMode = 'agenda';
    linkPickerOpen = false;
    schedulePopoverMsgId = '';
    chatEditMsgId = '';
    chatConfirmDeleteId = '';
    agendaEditMsgId = '';
    agendaConfirmDeleteId = '';
    if (isValidIsoDate(iso)) selectAgendaDate(iso);
    if (typeof options.onSwitchWorkspaceMode === 'function') {
      options.onSwitchWorkspaceMode('agenda');
    } else {
      render();
    }
  }

  function activePendingLinks() {
    return workspaceMode === 'agenda' ? agendaPendingLinks : pendingLinks;
  }

  function setActivePendingLinks(next) {
    if (workspaceMode === 'agenda') agendaPendingLinks = next;
    else pendingLinks = next;
  }

  function buildSkeleton() {
    const en = isEn();
    container.replaceChildren();

    const shell = el('div', 'chat-workspace-shell');

    // Compact single-line header: View title + read-only session stamp (no unauthenticated sender picker)
    const topbar = el('div', 'chat-workspace-topbar');
    const title = el('h2', 'chat-workspace-title', en ? 'Team chat' : 'Clavardage');
    title.id = 'chat-panel-title';

    const senderBar = el('div', 'chat-sender-bar');
    senderBar.id = 'chat-sender-bar';
    topbar.append(title, senderBar);

    // Shared local record link picker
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

    // ---- VIEW 1: CLAVARDAGE (DISCUSSIONS) ----
    const layout = el('div', 'chat-layout');
    layout.id = 'chat-discussions-pane';

    const sidebar = el('aside', 'chat-sidebar');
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

    const sidebarActions = el('div', 'chat-sidebar-actions');
    const newTabBtn = el('button', 'primary compact-btn chat-new-tab-btn', '+ Onglet');
    newTabBtn.type = 'button';
    newTabBtn.id = 'chat-new-tab-btn';
    const stickyToggleBtn = el('button', 'secondary compact-btn chat-sticky-toggle-btn', '+ Post-it');
    stickyToggleBtn.type = 'button';
    stickyToggleBtn.id = 'chat-sticky-toggle';
    sidebarActions.append(newTabBtn, stickyToggleBtn);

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

    sidebar.append(filterBar, sidebarActions, newTabForm, tabsList);

    const main = el('div', 'chat-main');
    const activeTabTitle = el('h3', 'sr-only', 'Laboratoire');
    activeTabTitle.id = 'chat-active-tab-title';
    activeTabTitle.setAttribute('aria-live', 'polite');

    const stickiesBar = el('div', 'chat-stickies-bar');
    stickiesBar.id = 'chat-stickies-bar';
    stickiesBar.hidden = true;
    const stickiesList = el('div', 'chat-stickies-list');
    stickiesList.id = 'chat-stickies-list';
    stickiesBar.append(stickiesList);

    const stickyDialog = el('dialog', 'chat-sticky-dialog');
    stickyDialog.id = 'chat-sticky-dialog';
    stickyDialog.setAttribute('aria-labelledby', 'chat-sticky-dialog-title');
    const stickyForm = el('form', 'chat-sticky-form chat-sticky-dialog-form');
    stickyForm.id = 'chat-sticky-form';
    const stickyDialogTitle = el('h3', 'chat-sticky-dialog-title', 'Nouveau post-it');
    stickyDialogTitle.id = 'chat-sticky-dialog-title';
    const stickyFieldLbl = el('label', 'chat-sticky-dialog-label small', 'Note d’équipe');
    stickyFieldLbl.id = 'chat-sticky-dialog-label';
    stickyFieldLbl.setAttribute('for', 'chat-sticky-input');
    stickyFieldLbl.dataset.fr = 'Note d’équipe';
    stickyFieldLbl.dataset.en = 'Team note';
    const stickyInput = el('textarea', 'chat-sticky-input');
    stickyInput.id = 'chat-sticky-input';
    stickyInput.rows = 3;
    stickyInput.maxLength = 400;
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
    const stickyActions = el('div', 'chat-sticky-dialog-actions');
    const stickyCancelBtn = el('button', 'ghost compact-btn', 'Annuler');
    stickyCancelBtn.type = 'button';
    stickyCancelBtn.id = 'chat-sticky-cancel';
    const stickySaveBtn = el('button', 'primary compact-btn', 'Épingler');
    stickySaveBtn.type = 'submit';
    stickySaveBtn.id = 'chat-sticky-save';
    stickyActions.append(stickyCancelBtn, stickySaveBtn);
    stickyForm.append(stickyDialogTitle, stickyFieldLbl, stickyInput, stickyColorsWrap, stickyActions);
    stickyDialog.append(stickyForm);

    const renameForm = el('form', 'chat-inline-form chat-rename-form');
    renameForm.id = 'chat-rename-tab-form';
    renameForm.hidden = true;
    const renameInput = el('input', '');
    renameInput.type = 'text';
    renameInput.id = 'chat-rename-tab-input';
    renameInput.maxLength = 80;
    renameInput.autocomplete = 'off';
    const renameSave = el('button', 'primary compact-btn', en ? 'Save' : 'Enregistrer');
    renameSave.type = 'submit';
    renameSave.id = 'chat-rename-tab-save';
    const renameCancel = el('button', 'secondary compact-btn', en ? 'Cancel' : 'Annuler');
    renameCancel.type = 'button';
    renameCancel.id = 'chat-rename-tab-cancel';
    renameForm.append(renameInput, renameSave, renameCancel);

    const pinnedBar = el('div', 'chat-pinned-bar');
    pinnedBar.id = 'chat-pinned-bar';
    pinnedBar.hidden = true;

    const messagesStage = el('div', 'chat-messages-stage');
    messagesStage.id = 'chat-messages-stage';

    const messagesList = el('div', 'chat-messages-list');
    messagesList.id = 'chat-messages-list';
    messagesList.setAttribute('role', 'log');
    messagesList.setAttribute('aria-live', 'polite');

    const emptyState = el('p', 'small muted chat-empty-state', en ? 'No messages in this tab yet.' : 'Aucun message dans cet onglet pour le moment.');
    emptyState.id = 'chat-empty-state';
    emptyState.hidden = true;

    const scrollBottomBtn = el('button', 'secondary compact-btn chat-scroll-bottom-btn', en ? '↓ Scroll to bottom' : '↓ Aller en bas');
    scrollBottomBtn.type = 'button';
    scrollBottomBtn.id = 'chat-scroll-bottom-btn';
    scrollBottomBtn.hidden = true;
    scrollBottomBtn.setAttribute('aria-label', en ? 'Scroll to newest messages' : 'Aller aux messages les plus récents');

    messagesStage.append(messagesList, emptyState, scrollBottomBtn);

    const archivedNotice = el('div', 'chat-archived-notice');
    archivedNotice.id = 'chat-archived-notice';
    archivedNotice.hidden = true;
    const archivedMsg = el('span', 'small', en ? 'This tab is archived. Restore it to write a new message.' : 'Cet onglet est archivé. Restaurez-le pour écrire un nouveau message.');
    archivedMsg.id = 'chat-archived-notice-text';
    const restoreInlineBtn = el('button', 'secondary compact-btn', en ? 'Restore' : 'Restaurer');
    restoreInlineBtn.type = 'button';
    restoreInlineBtn.id = 'chat-restore-inline-btn';
    archivedNotice.append(archivedMsg, restoreInlineBtn);

    const pendingStrip = el('div', 'chat-pending-links');
    pendingStrip.id = 'chat-pending-links';
    pendingStrip.hidden = true;

    const pendingGifStrip = el('div', 'chat-pending-gif');
    pendingGifStrip.id = 'chat-pending-gif';
    pendingGifStrip.hidden = true;

    // Emoji picker popover (shared for composer insertion & message reactions)
    const emojiPopover = el('div', 'chat-popover chat-emoji-popover');
    emojiPopover.id = 'chat-emoji-popover';
    emojiPopover.hidden = true;
    emojiPopover.setAttribute('role', 'dialog');
    emojiPopover.setAttribute('aria-label', en ? 'Emoji picker' : 'Sélecteur d’émojis');
    const emojiPopHead = el('div', 'chat-popover-head');
    const emojiSearchInput = el('input', 'chat-popover-search');
    emojiSearchInput.type = 'search';
    emojiSearchInput.id = 'chat-emoji-search';
    emojiSearchInput.autocomplete = 'off';
    emojiSearchInput.placeholder = en ? 'Search emojis…' : 'Rechercher un émoji…';
    const emojiCloseBtn = el('button', 'ghost compact-btn chat-popover-close', '×');
    emojiCloseBtn.type = 'button';
    emojiCloseBtn.id = 'chat-emoji-close';
    emojiCloseBtn.setAttribute('aria-label', en ? 'Close' : 'Fermer');
    emojiPopHead.append(emojiSearchInput, emojiCloseBtn);
    const emojiCatRow = el('div', 'chat-emoji-cats');
    emojiCatRow.id = 'chat-emoji-cats';
    emojiCatRow.setAttribute('role', 'tablist');
    for (const cat of EMOJI_CATEGORIES) {
      const cBtn = el('button', 'ghost compact-btn chat-emoji-cat-btn', cat.icon);
      cBtn.type = 'button';
      cBtn.dataset.emojiCat = cat.id;
      cBtn.title = en ? cat.en : cat.fr;
      cBtn.setAttribute('aria-label', en ? cat.en : cat.fr);
      cBtn.setAttribute('aria-pressed', String(cat.id === emojiCategory));
      emojiCatRow.append(cBtn);
    }
    const emojiGrid = el('div', 'chat-emoji-grid');
    emojiGrid.id = 'chat-emoji-grid';
    emojiPopover.append(emojiPopHead, emojiCatRow, emojiGrid);

    // GIF picker popover
    const gifPopover = el('div', 'chat-popover chat-gif-popover');
    gifPopover.id = 'chat-gif-popover';
    gifPopover.hidden = true;
    gifPopover.setAttribute('role', 'dialog');
    gifPopover.setAttribute('aria-label', en ? 'GIF picker' : 'Sélecteur de GIF');
    const gifPopHead = el('div', 'chat-popover-head');
    const gifSearchInput = el('input', 'chat-popover-search');
    gifSearchInput.type = 'search';
    gifSearchInput.id = 'chat-gif-search';
    gifSearchInput.autocomplete = 'off';
    gifSearchInput.placeholder = en ? 'Search GIFs…' : 'Rechercher un GIF…';
    const gifCloseBtn = el('button', 'ghost compact-btn chat-popover-close', '×');
    gifCloseBtn.type = 'button';
    gifCloseBtn.id = 'chat-gif-close';
    gifCloseBtn.setAttribute('aria-label', en ? 'Close' : 'Fermer');
    gifPopHead.append(gifSearchInput, gifCloseBtn);
    const gifBody = el('div', 'chat-gif-body');
    gifBody.id = 'chat-gif-body';
    gifPopover.append(gifPopHead, gifBody);

    const composerDock = el('div', 'chat-composer-dock');
    composerDock.id = 'chat-composer-dock';

    const composerForm = el('form', 'chat-composer-form');
    composerForm.id = 'chat-composer-form';

    // Compact formatting + emoji/GIF toolbar directly above message textarea
    const fmtBar = el('div', 'chat-format-toolbar');
    fmtBar.id = 'chat-format-toolbar';
    fmtBar.setAttribute('role', 'toolbar');
    fmtBar.setAttribute('aria-label', en ? 'Text formatting' : 'Mise en forme du texte');

    const fmtStyleGroup = el('div', 'chat-fmt-group');
    const fmtButtons = [
      { id: 'chat-fmt-bold', cmd: 'bold', label: 'B', cls: 'is-bold', fr: 'Gras (Ctrl+B)', en: 'Bold (Ctrl+B)' },
      { id: 'chat-fmt-italic', cmd: 'italic', label: 'I', cls: 'is-italic', fr: 'Italique (Ctrl+I)', en: 'Italic (Ctrl+I)' },
      { id: 'chat-fmt-underline', cmd: 'underline', label: 'U', cls: 'is-underline', fr: 'Souligné (Ctrl+U)', en: 'Underline (Ctrl+U)' },
      { id: 'chat-fmt-strike', cmd: 'strike', label: 'S', cls: 'is-strike', fr: 'Barré (Ctrl+Maj+X)', en: 'Strikethrough (Ctrl+Shift+X)' },
      { id: 'chat-fmt-ul', cmd: 'ul', label: '•≡', cls: '', fr: 'Liste à puces', en: 'Bulleted list' },
      { id: 'chat-fmt-ol', cmd: 'ol', label: '1.', cls: '', fr: 'Liste numérotée', en: 'Numbered list' },
    ];
    for (const def of fmtButtons) {
      const btn = el('button', `ghost chat-fmt-btn ${def.cls}`.trim(), def.label);
      btn.type = 'button';
      btn.id = def.id;
      btn.dataset.fmtCmd = def.cmd;
      btn.setAttribute('aria-pressed', 'false');
      btn.title = en ? def.en : def.fr;
      btn.setAttribute('aria-label', en ? def.en : def.fr);
      fmtStyleGroup.append(btn);
    }

    const fmtFontGroup = el('div', 'chat-fmt-group chat-fmt-selects');
    const fontSizeSel = el('select', 'chat-fmt-select');
    fontSizeSel.id = 'chat-fmt-size';
    fontSizeSel.setAttribute('aria-label', en ? 'Font size' : 'Taille du texte');
    fontSizeSel.title = en ? 'Font size' : 'Taille du texte';
    for (const optDef of CHAT_FONT_SIZE_OPTIONS) {
      const opt = el('option', '', en ? optDef.en : optDef.fr);
      opt.value = optDef.value;
      if (optDef.value === 'md') opt.selected = true;
      fontSizeSel.append(opt);
    }

    const fontFamilySel = el('select', 'chat-fmt-select');
    fontFamilySel.id = 'chat-fmt-family';
    fontFamilySel.setAttribute('aria-label', en ? 'Font family' : 'Police');
    fontFamilySel.title = en ? 'Font family' : 'Police';
    for (const optDef of CHAT_FONT_FAMILY_OPTIONS) {
      const opt = el('option', '', en ? optDef.en : optDef.fr);
      opt.value = optDef.value;
      if (optDef.value === 'sans') opt.selected = true;
      fontFamilySel.append(opt);
    }

    const toneSel = el('select', 'chat-fmt-select chat-fmt-tone-select');
    toneSel.id = 'chat-fmt-tone';
    toneSel.setAttribute('aria-label', en ? 'Text color or highlight' : 'Couleur ou surlignage');
    toneSel.title = en ? 'Text color or highlight' : 'Couleur ou surlignage';
    for (const optDef of CHAT_TONE_OPTIONS) {
      const opt = el('option', '', en ? optDef.en : optDef.fr);
      opt.value = optDef.value;
      toneSel.append(opt);
    }
    fmtFontGroup.append(fontSizeSel, fontFamilySel, toneSel);

    const fmtMediaGroup = el('div', 'chat-fmt-group chat-fmt-media-group');
    const emojiToggleBtn = el('button', 'ghost chat-media-btn', '😊');
    emojiToggleBtn.type = 'button';
    emojiToggleBtn.id = 'chat-emoji-toggle';
    emojiToggleBtn.title = en ? 'Insert emoji' : 'Insérer un émoji';
    emojiToggleBtn.setAttribute('aria-label', en ? 'Insert emoji' : 'Insérer un émoji');
    emojiToggleBtn.setAttribute('aria-expanded', 'false');

    const gifToggleBtn = el('button', 'ghost chat-media-btn chat-gif-btn', 'GIF');
    gifToggleBtn.type = 'button';
    gifToggleBtn.id = 'chat-gif-toggle';
    gifToggleBtn.title = en ? 'Insert GIF' : 'Insérer un GIF';
    gifToggleBtn.setAttribute('aria-label', en ? 'Insert GIF' : 'Insérer un GIF');
    gifToggleBtn.setAttribute('aria-expanded', 'false');

    fmtMediaGroup.append(emojiToggleBtn, gifToggleBtn);
    fmtBar.append(fmtStyleGroup, fmtFontGroup, fmtMediaGroup);

    const composerInput = el('div', 'chat-composer-input chat-wysiwyg is-empty');
    composerInput.id = 'chat-composer-input';
    composerInput.setAttribute('contenteditable', 'true');
    composerInput.contentEditable = 'true';
    composerInput.setAttribute('role', 'textbox');
    composerInput.setAttribute('aria-multiline', 'true');
    composerInput.setAttribute('aria-label', en ? 'Message' : 'Message');
    composerInput.spellcheck = true;
    composerInput.dataset.placeholder = 'Écrire un message ou une tâche pour l’équipe… (Entrée pour envoyer)';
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
    for (const [val, txt] of [['comptoir', 'Comptoir'], ['atp', 'Tech / ATP'], ['pharmacist', 'Pharmacien']]) {
      const opt = el('option', '', txt);
      opt.value = val;
      assigneeSelect.append(opt);
    }
    const composerDueWrap = el('label', 'chat-composer-due-wrap');
    composerDueWrap.id = 'chat-composer-due-wrap';
    composerDueWrap.hidden = true;
    const composerDueLbl = el('span', 'visually-hidden', 'Date agenda');
    const composerDueInput = el('input', 'chat-composer-due-input');
    composerDueInput.type = 'date';
    composerDueInput.id = 'chat-composer-due-date';
    composerDueInput.setAttribute('aria-label', 'Date agenda (optionnelle)');
    composerDueWrap.append(composerDueLbl, composerDueInput);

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
    composerBar.append(attachBtn, taskToggleBtn, assigneeSelect, composerDueWrap, urgentToggleBtn, statusLine, sendBtn);
    composerForm.append(fmtBar, composerInput, composerBar);

    composerDock.append(
      emojiPopover,
      gifPopover,
      archivedNotice,
      pendingStrip,
      pendingGifStrip,
      composerForm,
    );

    main.append(
      activeTabTitle,
      renameForm,
      stickiesBar,
      pinnedBar,
      messagesStage,
      composerDock,
    );
    layout.append(sidebar, main);

    // ---- VIEW 2: AGENDA D'ÉQUIPE (FAST, COLOR-CODED, SUIVI-STYLE CALENDAR) ----
    const agendaPane = el('div', 'chat-agenda-layout');
    agendaPane.id = 'chat-agenda-pane';
    agendaPane.hidden = true;

    // Main left/center board
    const agendaBoard = el('div', 'chat-agenda-board');
    agendaBoard.id = 'chat-agenda-board';

    // Top command bar: Date nav + Aujourd'hui | View switcher (Jour / Semaine / Mois / Liste) | Search | Print
    const boardHead = el('div', 'chat-agenda-board-head');

    const navCluster = el('div', 'chat-agenda-board-nav');
    const prevDateBtn = el('button', 'secondary compact-btn', '‹');
    prevDateBtn.type = 'button';
    prevDateBtn.id = 'chat-agenda-prev-step';
    prevDateBtn.setAttribute('aria-label', en ? 'Previous' : 'Précédent');
    const todayBtn = el('button', 'secondary compact-btn', en ? 'Today' : 'Aujourd’hui');
    todayBtn.type = 'button';
    todayBtn.id = 'chat-agenda-today-btn';
    const nextDateBtn = el('button', 'secondary compact-btn', '›');
    nextDateBtn.type = 'button';
    nextDateBtn.id = 'chat-agenda-next-step';
    nextDateBtn.setAttribute('aria-label', en ? 'Next' : 'Suivant');
    const headingWrap = el('div', 'chat-agenda-heading-wrap');
    const agendaHeading = el('h3', 'chat-agenda-heading', '');
    agendaHeading.id = 'chat-agenda-heading';
    const agendaRelPill = el('span', 'chat-agenda-rel-pill', '');
    agendaRelPill.id = 'chat-agenda-rel-pill';
    agendaRelPill.hidden = true;
    headingWrap.append(agendaHeading, agendaRelPill);
    navCluster.append(prevDateBtn, todayBtn, nextDateBtn, headingWrap);

    const viewSwitch = el('div', 'schedule-view-switch chat-agenda-view-switch');
    viewSwitch.id = 'chat-agenda-view-switch';
    viewSwitch.setAttribute('role', 'group');
    viewSwitch.setAttribute('aria-label', en ? 'Agenda view' : 'Affichage de l’agenda');
    for (const [k, fr, enStr] of [
      ['day', 'Jour', 'Day'],
      ['week', 'Semaine', 'Week'],
      ['month', 'Mois', 'Month'],
      ['list', 'Liste', 'List'],
    ]) {
      const btn = el('button', 'schedule-view-btn chat-agenda-view-btn', en ? enStr : fr);
      btn.type = 'button';
      btn.id = `chat-agenda-view-${k}`;
      btn.dataset.agendaView = k;
      btn.setAttribute('aria-pressed', String(k === agendaView));
      viewSwitch.append(btn);
    }

    const printAgendaBtn = el('button', 'secondary compact-btn chat-agenda-print-btn', en ? 'Print' : 'Imprimer');
    printAgendaBtn.type = 'button';
    printAgendaBtn.id = 'chat-agenda-print-btn';

    boardHead.append(navCluster, viewSwitch, printAgendaBtn);

    // Search + single clean Urgent filter toggle (no role/status button clutter)
    const queryBar = el('div', 'chat-agenda-query-bar');
    const searchWrap = el('div', 'chat-agenda-search-wrap');
    const searchInput = el('input', 'chat-agenda-search');
    searchInput.type = 'search';
    searchInput.id = 'chat-agenda-search';
    searchInput.autocomplete = 'off';
    searchInput.placeholder = en ? 'Search notes, author, patient…' : 'Rechercher une note, un auteur, un dossier…';
    searchInput.setAttribute('aria-label', searchInput.placeholder);
    searchWrap.append(searchInput);

    const urgentFilterBtn = el('button', 'chat-agenda-color-pill chat-agenda-urgent-filter-btn');
    urgentFilterBtn.type = 'button';
    urgentFilterBtn.id = 'chat-agenda-urgent-filter';
    urgentFilterBtn.setAttribute('aria-pressed', 'false');
    urgentFilterBtn.append(el('span', 'chat-color-dot is-urgent', ''), el('span', 'chat-agenda-role-lbl', 'Urgent'));

    queryBar.append(searchWrap, urgentFilterBtn);

    // Compact inline composer: note input + date/shift/urgent/attach + Ajouter on one balanced flex row
    const agendaForm = el('form', 'chat-agenda-form chat-agenda-composer');
    agendaForm.id = 'chat-agenda-form';
    const agendaMainRow = el('div', 'chat-agenda-composer-main');
    const agendaInput = el('input', 'chat-agenda-input');
    agendaInput.type = 'text';
    agendaInput.id = 'chat-agenda-input';
    agendaInput.autocomplete = 'off';
    agendaInput.placeholder = en
      ? 'Write a note for this date… (Enter to add)'
      : 'Écrire une note pour cette date… (Entrée pour ajouter)';

    const agendaDateInput = el('input', 'chat-agenda-date-input');
    agendaDateInput.type = 'date';
    agendaDateInput.id = 'chat-agenda-date';
    agendaDateInput.value = agendaSelectedDate;
    agendaDateInput.setAttribute('aria-label', en ? 'Target date' : 'Date cible');

    const agendaShiftSel = el('select', 'chat-assignee-select');
    agendaShiftSel.id = 'chat-agenda-shift';
    agendaShiftSel.setAttribute('aria-label', en ? 'Shift' : 'Quart');
    for (const [val, txt] of [['', 'Journée'], ['am', 'Matin'], ['pm', 'Après-midi'], ['evening', 'Soir']]) {
      const opt = el('option', '', txt);
      opt.value = val;
      agendaShiftSel.append(opt);
    }

    const agendaUrgentBtn = el('button', 'secondary compact-btn chat-mode-toggle chat-urgent-toggle', 'Urgent');
    agendaUrgentBtn.type = 'button';
    agendaUrgentBtn.id = 'chat-agenda-urgent';
    agendaUrgentBtn.setAttribute('aria-pressed', 'false');

    const agendaAttachBtn = el('button', 'secondary compact-btn', en ? 'Link record' : 'Lier');
    agendaAttachBtn.type = 'button';
    agendaAttachBtn.id = 'chat-agenda-attach';

    const agendaSubmitBtn = el('button', 'primary compact-btn', en ? 'Add' : 'Ajouter');
    agendaSubmitBtn.type = 'submit';
    agendaSubmitBtn.id = 'chat-agenda-submit';

    const agendaStatusLine = el('p', 'small status chat-status', '');
    agendaStatusLine.id = 'chat-agenda-status';
    agendaStatusLine.setAttribute('role', 'status');
    agendaStatusLine.setAttribute('aria-live', 'polite');

    agendaMainRow.append(
      agendaInput,
      agendaDateInput,
      agendaShiftSel,
      agendaUrgentBtn,
      agendaAttachBtn,
      agendaSubmitBtn,
      agendaStatusLine,
    );

    const agendaPendingStrip = el('div', 'chat-pending-links');
    agendaPendingStrip.id = 'chat-agenda-pending-links';
    agendaPendingStrip.hidden = true;

    agendaForm.append(agendaMainRow, agendaPendingStrip);

    const searchBanner = el('div', 'chat-agenda-search-banner');
    searchBanner.id = 'chat-agenda-search-banner';
    searchBanner.hidden = true;
    const searchBannerText = el('span', 'small', '');
    searchBannerText.id = 'chat-agenda-search-banner-text';
    const searchClearBtn = el('button', 'ghost compact-btn', en ? 'Clear' : 'Effacer');
    searchClearBtn.type = 'button';
    searchClearBtn.id = 'chat-agenda-search-clear';
    searchBanner.append(searchBannerText, searchClearBtn);

    const agendaList = el('div', 'chat-agenda-list');
    agendaList.id = 'chat-agenda-list';

    agendaBoard.append(boardHead, queryBar, agendaForm, searchBanner, agendaList);

    // Right sidebar (mirrors Horaire layout: main content left, month calendar right!)
    const agendaRail = el('aside', 'chat-agenda-rail');

    const calBox = el('div', 'chat-agenda-cal');
    const calHead = el('div', 'chat-agenda-cal-head');
    const calPrevBtn = el('button', 'secondary compact-btn chat-agenda-cal-nav', '‹');
    calPrevBtn.type = 'button';
    calPrevBtn.id = 'chat-agenda-cal-prev';
    calPrevBtn.setAttribute('aria-label', en ? 'Previous month' : 'Mois précédent');
    const calTitle = el('strong', 'chat-agenda-cal-title', '');
    calTitle.id = 'chat-agenda-cal-title';
    const calNextBtn = el('button', 'secondary compact-btn chat-agenda-cal-nav', '›');
    calNextBtn.type = 'button';
    calNextBtn.id = 'chat-agenda-cal-next';
    calNextBtn.setAttribute('aria-label', en ? 'Next month' : 'Mois suivant');
    calHead.append(calPrevBtn, calTitle, calNextBtn);

    const calWeekdays = el('div', 'chat-agenda-cal-weekdays');
    calWeekdays.id = 'chat-agenda-cal-weekdays';
    const calGrid = el('div', 'chat-agenda-cal-grid');
    calGrid.id = 'chat-agenda-cal-grid';

    const calLegend = el('div', 'chat-agenda-cal-legend small muted');
    calLegend.id = 'chat-agenda-cal-legend';
    for (const [cls, lbl] of [
      ['is-urgent', 'Urgent'],
      ['is-pharmacist', 'À faire'],
      ['is-done', 'Complétées'],
    ]) {
      const item = el('span', 'chat-agenda-legend-item');
      item.append(el('span', `chat-color-dot ${cls}`, ''), el('span', '', lbl));
      calLegend.append(item);
    }

    calBox.append(calHead, calWeekdays, calGrid, calLegend);

    const overdueBox = el('section', 'chat-agenda-overdue-box');
    overdueBox.id = 'chat-agenda-overdue';
    overdueBox.hidden = true;
    const overdueHead = el('div', 'chat-agenda-overdue-head');
    const overdueTitle = el('h3', 'chat-agenda-overdue-title', en ? 'Overdue' : 'En retard');
    overdueTitle.id = 'chat-agenda-overdue-title';
    const overdueMoveAllBtn = el('button', 'secondary compact-btn', en ? 'All → Today' : 'Tout → Auj.');
    overdueMoveAllBtn.type = 'button';
    overdueMoveAllBtn.id = 'chat-agenda-overdue-move-all';
    overdueHead.append(overdueTitle, overdueMoveAllBtn);
    const overdueList = el('div', 'chat-agenda-overdue-list');
    overdueList.id = 'chat-agenda-overdue-list';
    overdueBox.append(overdueHead, overdueList);

    agendaRail.append(calBox, overdueBox);
    agendaPane.append(agendaBoard, agendaRail);

    shell.append(topbar, linkPicker, layout, agendaPane, stickyDialog);
    container.append(shell);

    bindEvents();
  }

  const q = (id) => container.querySelector(`#${id}`);

  function setStatus(msg) {
    const id = workspaceMode === 'agenda' ? 'chat-agenda-status' : 'chat-status';
    const node = q(id);
    if (node) node.textContent = msg || '';
  }

  function applyStaticLang() {
    const en = isEn();
    const t = (id, fr, enStr) => {
      const node = q(id);
      if (node) node.textContent = en ? enStr : fr;
    };
    t(
      'chat-panel-title',
      workspaceMode === 'agenda' ? 'Agenda d’équipe' : 'Clavardage',
      workspaceMode === 'agenda' ? 'Team agenda' : 'Team chat',
    );
    t('chat-sender-prefix', 'Par :', 'By:');
    t('chat-new-tab-btn', '+ Onglet', '+ Tab');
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
    t('chat-attach-toggle', 'Lier un dossier', 'Link record');
    t('chat-task-toggle', 'Tâche', 'Task');
    t('chat-urgent-toggle', 'Urgent', 'Urgent');
    t('chat-sticky-toggle', '+ Post-it', '+ Sticky');
    t('chat-sticky-dialog-title', 'Nouveau post-it', 'New sticky note');
    t('chat-sticky-dialog-label', 'Note d’équipe', 'Team note');
    t('chat-sticky-save', 'Épingler', 'Pin');
    t('chat-sticky-cancel', 'Annuler', 'Cancel');
    t('chat-link-picker-close', 'Fermer', 'Close');
    t('chat-send-btn', 'Envoyer', 'Send');
    t('chat-scroll-bottom-btn', '↓ Aller en bas', '↓ Scroll to bottom');
    t('chat-agenda-today-btn', 'Aujourd’hui', 'Today');
    t('chat-agenda-view-day', 'Jour', 'Day');
    t('chat-agenda-view-week', 'Semaine', 'Week');
    t('chat-agenda-view-month', 'Mois', 'Month');
    t('chat-agenda-view-list', 'Liste', 'List');
    t('chat-agenda-overdue-move-all', 'Tout → Auj.', 'All → Today');
    t('chat-agenda-print-btn', 'Imprimer', 'Print');
    t('chat-agenda-urgent', 'Urgent', 'Urgent');
    t('chat-agenda-attach', 'Lier', 'Link');
    t('chat-agenda-submit', 'Ajouter', 'Add');
    t('chat-agenda-search-clear', 'Effacer', 'Clear');

    const stickyIn = q('chat-sticky-input');
    if (stickyIn) {
      stickyIn.placeholder = en
        ? 'Quick team note (backorder, fridge, evening shift…)'
        : 'Note rapide d’équipe (rupture, frigo, quart de soir…)';
    }
    const asSel = q('chat-assignee-select');
    if (asSel && asSel.options.length >= 3) {
      asSel.options[0].textContent = en ? 'Counter' : 'Comptoir';
      asSel.options[1].textContent = en ? 'Tech / PTA' : 'Tech / ATP';
      asSel.options[2].textContent = en ? 'Pharmacist' : 'Pharmacien';
    }
    const shSel = q('chat-agenda-shift');
    if (shSel && shSel.options.length >= 4) {
      shSel.options[0].textContent = en ? 'All day' : 'Journée';
      shSel.options[1].textContent = en ? 'Morning' : 'Matin';
      shSel.options[2].textContent = en ? 'Afternoon' : 'Après-midi';
      shSel.options[3].textContent = en ? 'Evening' : 'Soir';
    }
    const newInput = q('chat-new-tab-input');
    if (newInput) newInput.placeholder = en ? 'e.g., Blister packs, Counter 2…' : 'Ex. : Piluliers, Comptoir 2…';
    const lpSearch = q('chat-link-search');
    if (lpSearch) lpSearch.placeholder = en ? 'Search local records…' : 'Rechercher un dossier local…';
    const agSearch = q('chat-agenda-search');
    if (agSearch) agSearch.placeholder = en ? 'Search notes, author, patient…' : 'Rechercher une note, un auteur, un dossier…';

    const emojiSearchEl = q('chat-emoji-search');
    if (emojiSearchEl) emojiSearchEl.placeholder = en ? 'Search emojis…' : 'Rechercher un émoji…';
    const gifSearchEl = q('chat-gif-search');
    if (gifSearchEl) gifSearchEl.placeholder = en ? 'Search GIFs…' : 'Rechercher un GIF…';
    const fmtTip = (id, fr, enStr) => {
      const n = q(id);
      if (!n) return;
      const txt = en ? enStr : fr;
      n.title = txt;
      n.setAttribute('aria-label', txt);
    };
    fmtTip('chat-fmt-bold', 'Gras (Ctrl+B)', 'Bold (Ctrl+B)');
    fmtTip('chat-fmt-italic', 'Italique (Ctrl+I)', 'Italic (Ctrl+I)');
    fmtTip('chat-fmt-underline', 'Souligné (Ctrl+U)', 'Underline (Ctrl+U)');
    fmtTip('chat-fmt-strike', 'Barré (Ctrl+Maj+X)', 'Strikethrough (Ctrl+Shift+X)');
    fmtTip('chat-fmt-ul', 'Liste à puces', 'Bulleted list');
    fmtTip('chat-fmt-ol', 'Liste numérotée', 'Numbered list');
    fmtTip('chat-fmt-size', 'Taille du texte', 'Font size');
    fmtTip('chat-fmt-family', 'Police', 'Font family');
    fmtTip('chat-fmt-tone', 'Couleur ou surlignage', 'Text color or highlight');
    fmtTip('chat-emoji-toggle', 'Insérer un émoji', 'Insert emoji');
    fmtTip('chat-gif-toggle', 'Insérer un GIF', 'Insert GIF');
    const sizeSel = q('chat-fmt-size');
    if (sizeSel) {
      CHAT_FONT_SIZE_OPTIONS.forEach((optDef, idx) => {
        if (sizeSel.options[idx]) sizeSel.options[idx].textContent = en ? optDef.en : optDef.fr;
      });
    }
    const famSel = q('chat-fmt-family');
    if (famSel) {
      CHAT_FONT_FAMILY_OPTIONS.forEach((optDef, idx) => {
        if (famSel.options[idx]) famSel.options[idx].textContent = en ? optDef.en : optDef.fr;
      });
    }
    const toneSel = q('chat-fmt-tone');
    if (toneSel) {
      CHAT_TONE_OPTIONS.forEach((optDef, idx) => {
        if (toneSel.options[idx]) toneSel.options[idx].textContent = en ? optDef.en : optDef.fr;
      });
    }
    for (const cBtn of container.querySelectorAll('.chat-emoji-cat-btn')) {
      const cat = EMOJI_CATEGORIES.find((c) => c.id === cBtn.dataset.emojiCat);
      if (cat) {
        const lbl = en ? cat.en : cat.fr;
        cBtn.title = lbl;
        cBtn.setAttribute('aria-label', lbl);
      }
    }
    const hasSession = Boolean(resolveActiveSender());
    const comp = q('chat-composer-input');
    if (comp) {
      comp.dataset.placeholder = hasSession
        ? (en ? 'Write a message for the lab… (Enter to send)' : 'Écrire un message pour le laboratoire… (Entrée pour envoyer)')
        : (en ? 'Sign in to your session to write…' : 'Connectez-vous à votre session pour écrire…');
      comp.setAttribute('aria-label', en ? 'Message' : 'Message');
      syncComposerPlaceholder();
    }
    for (const editInput of container.querySelectorAll('.chat-msg-edit-input')) {
      editInput.dataset.placeholder = en ? 'Edit message…' : 'Modifier le message…';
    }
    const agIn = q('chat-agenda-input');
    if (agIn) {
      const targetLbl = formatShortAgendaDate(agendaSelectedDate, en);
      agIn.placeholder = hasSession
        ? (en ? `Write a note for ${targetLbl}… (Enter to add)` : `Écrire une note pour le ${targetLbl}… (Entrée pour ajouter)`)
        : (en ? 'Sign in to your session to add a note…' : 'Connectez-vous à votre session pour ajouter une note…');
    }
    for (const btn of container.querySelectorAll('.chat-link-cat-btn')) {
      const cat = btn.dataset.linkCat;
      if (cat === 'all') btn.textContent = en ? 'All' : 'Tous';
      else if (cat === 'consultation') btn.textContent = 'Consultations';
      else if (cat === 'followup') btn.textContent = en ? 'Follow-ups' : 'Suivis';
      else if (cat === 'vaccination') btn.textContent = 'Vaccination';
    }
    for (const btn of container.querySelectorAll('.chat-agenda-status-btn')) {
      const st = btn.dataset.agendaStatus;
      if (st === 'open') btn.textContent = en ? 'To do' : 'À faire';
      else if (st === 'all') btn.textContent = en ? 'All' : 'Toutes';
      else if (st === 'done') btn.textContent = en ? 'Done' : 'Faites';
    }
    for (const btn of container.querySelectorAll('.chat-agenda-role-btn')) {
      const r = btn.dataset.agendaRole;
      const lbl = btn.querySelector('.chat-agenda-role-lbl');
      if (!lbl) continue;
      if (r === 'all') lbl.textContent = en ? 'All' : 'Tout';
      else if (r === 'pharmacist') lbl.textContent = en ? 'Pharmacist' : 'Pharmacien';
      else if (r === 'atp') lbl.textContent = en ? 'Tech / PTA' : 'Tech / ATP';
      else if (r === 'comptoir') lbl.textContent = en ? 'Counter' : 'Comptoir';
      else if (r === 'urgent') lbl.textContent = 'Urgent';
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
      if (tab.id === activeTabId) btn.setAttribute('aria-current', 'true');
      const left = el('span', 'chat-thread-tab-main');
      left.append(el('span', 'chat-thread-tab-title', tab.title));
      const latestTs = unread.latestByTab?.[tab.id] || 0;
      const count = chatState.messages.filter((m) => m.tabId === tab.id).length;
      const metaText = latestTs ? `${formatMessageTime(latestTs)} · ${count}` : `${count} msg`;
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
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        closeMediaPopovers();
        openThreadContextMenu(tab, ev.clientX, ev.clientY);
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

  // Read-only session authorship stamp: notes are strictly attributed to the logged-in Pharmasoins user.
  function renderSenders() {
    const en = isEn();
    const active = resolveActiveSender();
    const host = q('chat-sender-bar');
    if (!host) return;

    if (active) {
      const badge = el('span', 'chat-session-author');
      badge.id = 'chat-session-author';
      const dotTone = active.role === 'pharmacist' ? 'is-pharmacist'
        : (active.role === 'atp' ? 'is-atp' : 'is-comptoir');
      badge.append(el('span', `chat-color-dot ${dotTone}`, ''));
      const prefix = el('span', 'small muted', en ? 'Signed by:' : 'Signé par :');
      const nameEl = el('strong', 'chat-session-author-name', active.name);
      badge.append(prefix, nameEl);
      const rLbl = roleLabel(active.role);
      if (rLbl) badge.append(el('span', 'small muted', `· ${rLbl}`));

      const switchBtn = el('button', 'secondary compact-btn chat-session-switch-btn', en ? 'Switch session' : 'Changer de session');
      switchBtn.type = 'button';
      switchBtn.id = 'chat-session-switch-btn';
      switchBtn.title = en
        ? 'Sign in as another team member (Pharmasoins session)'
        : 'Se connecter avec un autre compte (session Pharmasoins)';
      switchBtn.addEventListener('click', () => options.onOpenStaffSelector?.());
      host.replaceChildren(badge, switchBtn);
    } else {
      const warn = el('span', 'chat-session-required', en
        ? 'Sign in to write notes'
        : 'Connexion requise pour écrire');
      warn.id = 'chat-session-required';
      const loginBtn = el('button', 'primary compact-btn', en ? 'Sign in' : 'Se connecter');
      loginBtn.type = 'button';
      loginBtn.id = 'chat-session-login-btn';
      loginBtn.addEventListener('click', () => options.onOpenStaffSelector?.());
      host.replaceChildren(warn, loginBtn);
    }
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
    const attachPendingLink = (linkItem) => {
      const list = activePendingLinks();
      const k = linkKey(linkItem);
      if (list.some((p) => linkKey(p) === k)) return;
      if (list.length >= 5) {
        setStatus(en ? 'Maximum 5 linked records per note.' : 'Maximum de 5 dossiers liés par note.');
        return;
      }
      setActivePendingLinks([...list, linkItem]);
      renderPendingLinks();
      setStatus('');
    };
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
      attach.addEventListener('click', () => attachPendingLink(item));
      actions.append(attach);
      if (item.kind === 'consultation' || item.kind === 'followup') {
        const makeDocLink = (docKind) => ({
          kind: docKind,
          subKind: item.kind,
          recordId: item.recordId,
          caseId: item.caseId || (item.kind === 'consultation' ? item.recordId : ''),
          label: item.label,
          meta: item.meta || '',
        });
        const docShortcuts = [
          { kind: 'lab-req', label: en ? 'Lab req' : 'Labo à imprimer' },
          { kind: 'avis-md', label: en ? 'MD notice' : 'Avis MD à faxer' },
          { kind: 'patient-plan', label: en ? 'Patient plan' : 'Plan patient' },
        ];
        const docGroup = el('div', 'chat-link-doc-actions');
        for (const sc of docShortcuts) {
          const dBtn = el('button', 'ghost compact-btn chat-link-doc-btn', sc.label);
          dBtn.type = 'button';
          dBtn.dataset.docLinkKind = sc.kind;
          dBtn.addEventListener('click', () => attachPendingLink(makeDocLink(sc.kind)));
          docGroup.append(dBtn);
        }
        actions.append(docGroup);
      }
      if (workspaceMode === 'chat') {
        const pin = el('button', 'secondary compact-btn', en ? 'Pin' : 'Épingler');
        pin.type = 'button';
        pin.addEventListener('click', () => { void pinLinkToActiveTab(item); });
        actions.append(pin);
      }
      row.append(info, actions);
      return row;
    });
    host.replaceChildren(...rows);
  }

  function renderPendingLinksFor(stripId, list, onRemove) {
    const strip = q(stripId);
    if (!strip) return;
    strip.hidden = list.length === 0;
    if (!list.length) {
      strip.replaceChildren();
      return;
    }
    const chips = list.map((item, idx) => {
      const chip = el('span', 'chat-pending-chip');
      chip.append(el('span', 'chat-link-kind', kindLabel(item.kind)));
      chip.append(el('span', '', item.label || item.recordId));
      const rm = el('button', 'chat-pending-remove', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', isEn() ? `Remove ${item.label}` : `Retirer ${item.label}`);
      rm.addEventListener('click', () => onRemove(idx));
      chip.append(rm);
      return chip;
    });
    strip.replaceChildren(...chips);
  }

  function renderPendingLinks() {
    renderPendingLinksFor('chat-pending-links', pendingLinks, (idx) => {
      pendingLinks = pendingLinks.filter((_, i) => i !== idx);
      renderPendingLinks();
    });
    renderPendingLinksFor('chat-agenda-pending-links', agendaPendingLinks, (idx) => {
      agendaPendingLinks = agendaPendingLinks.filter((_, i) => i !== idx);
      renderPendingLinks();
    });
  }

  function updateScrollBottomButton() {
    const list = q('chat-messages-list');
    const btn = q('chat-scroll-bottom-btn');
    if (!list || !btn) return;
    if (list.hidden) {
      btn.hidden = true;
      return;
    }
    const distanceFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
    btn.hidden = distanceFromBottom <= 96;
  }

  function scrollMessagesToBottom({ smooth = false } = {}) {
    const list = q('chat-messages-list');
    if (!list) return;
    const snap = () => {
      if (smooth && typeof list.scrollTo === 'function') {
        try {
          list.scrollTo({ top: list.scrollHeight, behavior: 'smooth' });
        } catch {
          list.scrollTop = list.scrollHeight;
        }
      } else {
        list.scrollTop = list.scrollHeight;
      }
      updateScrollBottomButton();
    };
    snap();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(snap);
    }
  }

  function syncComposerFormatUi() {
    const fmt = normalizeFormatClient(composeFormat);
    composeFormat = fmt;
    const sizeSel = q('chat-fmt-size');
    const famSel = q('chat-fmt-family');
    const toneSel = q('chat-fmt-tone');
    if (sizeSel && sizeSel.value !== fmt.fontSize) sizeSel.value = fmt.fontSize;
    if (famSel && famSel.value !== fmt.fontFamily) famSel.value = fmt.fontFamily;
    if (toneSel && toneSel.value !== fmt.tone) toneSel.value = fmt.tone;
    const input = q('chat-composer-input');
    if (input) {
      input.className = [
        'chat-composer-input',
        'chat-wysiwyg',
        ...formatClasses(fmt),
        isEditorEmpty(input) ? 'is-empty' : '',
      ].filter(Boolean).join(' ');
    }
  }

  function applyWysiwygCommand(editor, cmd) {
    if (!editor) return;
    const doc = editor.ownerDocument || document;
    editor.focus?.();
    const commandMap = {
      bold: 'bold',
      italic: 'italic',
      underline: 'underline',
      strike: 'strikeThrough',
      ul: 'insertUnorderedList',
      ol: 'insertOrderedList',
    };
    const execCmd = commandMap[cmd];
    try {
      if (typeof doc.execCommand === 'function') {
        doc.execCommand('styleWithCSS', false, false);
        if (execCmd) doc.execCommand(execCmd, false, null);
      }
    } catch {
      // ignore unsupported legacy execCommand environments
    }
    syncComposerPlaceholder();
    syncFormatToolbarState();
  }

  function queryFormatCommandState(cmd) {
    try {
      const map = {
        bold: 'bold',
        italic: 'italic',
        underline: 'underline',
        strike: 'strikeThrough',
        ul: 'insertUnorderedList',
        ol: 'insertOrderedList',
      };
      const qcmd = map[cmd];
      if (!qcmd || typeof document.queryCommandState !== 'function') return false;
      return Boolean(document.queryCommandState(qcmd));
    } catch {
      return false;
    }
  }

  function syncFormatToolbarState() {
    const composer = q('chat-composer-input');
    const editEditor = container.querySelector('.chat-msg-edit-input');
    const active = document.activeElement;
    const inComposer = Boolean(composer && active && (active === composer || composer.contains?.(active)));
    const inEdit = Boolean(editEditor && active && (active === editEditor || editEditor.contains?.(active)));
    if (!inComposer && !inEdit) return;
    for (const btn of container.querySelectorAll('.chat-fmt-btn')) {
      const cmd = btn.dataset.fmtCmd || '';
      const isActive = queryFormatCommandState(cmd);
      btn.setAttribute('aria-pressed', String(isActive));
      btn.classList.toggle('is-active', isActive);
    }
  }

  function applyFormattingShortcut(editor, ev) {
    if (!editor || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return false;
    const key = String(ev.key || '').toLowerCase();
    let cmd = '';
    if (key === 'b' && !ev.shiftKey) cmd = 'bold';
    else if (key === 'i' && !ev.shiftKey) cmd = 'italic';
    else if (key === 'u' && !ev.shiftKey) cmd = 'underline';
    else if (key === 'x' && ev.shiftKey) cmd = 'strike';
    if (!cmd) return false;
    ev.preventDefault();
    applyWysiwygCommand(editor, cmd);
    return true;
  }

  function insertPlainTextAtComposerCursor(editor, text) {
    if (!editor) return;
    insertPlainTextIntoEditor(editor, text);
    syncComposerPlaceholder();
  }

  function closeMediaPopovers() {
    emojiPopoverOpen = false;
    gifPopoverOpen = false;
    renderEmojiPopover();
    renderGifPopover();
  }

  function renderPendingGif() {
    const strip = q('chat-pending-gif');
    if (!strip) return;
    if (!pendingGif) {
      strip.hidden = true;
      strip.replaceChildren();
      return;
    }
    const en = isEn();
    strip.hidden = false;
    const thumb = el('img', 'chat-pending-gif-thumb');
    thumb.src = pendingGif.previewUrl || pendingGif.url;
    thumb.alt = pendingGif.title || 'GIF';
    thumb.loading = 'lazy';
    thumb.decoding = 'async';
    const meta = el('div', 'chat-pending-gif-meta');
    meta.append(
      el('strong', 'small', pendingGif.title || 'GIF'),
      el('span', 'small muted', en ? 'Ready to send — add an optional caption or send now' : 'Prêt à envoyer — ajoutez un texte ou envoyez maintenant'),
    );
    const actions = el('div', 'chat-pending-gif-actions');
    const sendNowBtn = el('button', 'primary compact-btn', en ? 'Send GIF' : 'Envoyer le GIF');
    sendNowBtn.type = 'button';
    sendNowBtn.id = 'chat-pending-gif-send';
    sendNowBtn.addEventListener('click', () => { void sendMessage(); });
    const removeBtn = el('button', 'ghost compact-btn', '×');
    removeBtn.type = 'button';
    removeBtn.id = 'chat-pending-gif-remove';
    removeBtn.setAttribute('aria-label', en ? 'Remove GIF' : 'Retirer le GIF');
    removeBtn.addEventListener('click', () => {
      pendingGif = null;
      renderPendingGif();
    });
    actions.append(sendNowBtn, removeBtn);
    strip.replaceChildren(thumb, meta, actions);
  }

  function renderEmojiPopover() {
    const pop = q('chat-emoji-popover');
    const toggleBtn = q('chat-emoji-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(emojiPopoverOpen && emojiTarget.mode === 'composer'));
    if (!pop) return;
    pop.hidden = !emojiPopoverOpen;
    if (!emojiPopoverOpen) return;
    const en = isEn();
    for (const cBtn of pop.querySelectorAll('.chat-emoji-cat-btn')) {
      cBtn.setAttribute('aria-pressed', String(!emojiSearch.trim() && cBtn.dataset.emojiCat === emojiCategory));
    }
    const grid = q('chat-emoji-grid');
    if (!grid) return;
    const results = searchEmojis(emojiSearch, emojiCategory);
    if (!results.length) {
      grid.replaceChildren(el('p', 'small muted chat-popover-empty', en ? 'No matching emojis.' : 'Aucun émoji correspondant.'));
      return;
    }
    const buttons = results.map((item) => {
      const btn = el('button', 'chat-emoji-btn', item.emoji);
      btn.type = 'button';
      btn.dataset.emoji = item.emoji;
      const tip = en ? item.en : item.fr;
      btn.title = tip;
      btn.setAttribute('aria-label', `${item.emoji} ${tip}`);
      btn.addEventListener('click', () => {
        rememberRecentEmoji(item.emoji);
        if (emojiTarget.mode === 'reaction' && emojiTarget.msgId) {
          const targetMsgId = emojiTarget.msgId;
          emojiPopoverOpen = false;
          renderEmojiPopover();
          void toggleReaction(targetMsgId, item.emoji);
        } else {
          const input = q('chat-composer-input');
          insertIntoEditor(input, item.emoji);
          syncComposerPlaceholder();
          emojiPopoverOpen = false;
          renderEmojiPopover();
        }
      });
      return btn;
    });
    grid.replaceChildren(...buttons);
  }

  async function fetchGifs(query = '') {
    const seq = ++gifFetchSeq;
    gifLoading = true;
    renderGifPopover();
    try {
      const params = new URLSearchParams({ limit: '24', lang: isEn() ? 'en' : 'fr' });
      if (query.trim()) params.set('q', query.trim());
      const res = await fetch(`/api/chat/gif?${params.toString()}`, {
        headers: { accept: 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (seq !== gifFetchSeq) return;
      gifLoading = false;
      if (data && data.configured === false) {
        gifState = 'unconfigured';
        gifItems = Array.isArray(data.items) ? data.items : [];
        gifProvider = data.provider || 'builtin';
      } else if (res.ok && data?.ok) {
        gifState = 'ready';
        gifItems = Array.isArray(data.items) ? data.items : [];
        gifProvider = data.provider || '';
      } else {
        gifState = 'error';
        gifItems = [];
      }
      renderGifPopover();
    } catch {
      if (seq !== gifFetchSeq) return;
      gifLoading = false;
      gifState = 'error';
      gifItems = [];
      renderGifPopover();
    }
  }

  function renderGifPopover() {
    const pop = q('chat-gif-popover');
    const toggleBtn = q('chat-gif-toggle');
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(gifPopoverOpen));
    if (!pop) return;
    pop.hidden = !gifPopoverOpen;
    if (!gifPopoverOpen) return;
    const en = isEn();
    const body = q('chat-gif-body');
    if (!body) return;

    if (gifLoading) {
      const skelGrid = el('div', 'chat-gif-grid');
      for (let i = 0; i < 6; i += 1) {
        const sk = el('div', 'chat-gif-skeleton');
        sk.setAttribute('aria-hidden', 'true');
        skelGrid.append(sk);
      }
      body.replaceChildren(skelGrid);
      return;
    }

    if (gifState === 'error') {
      const box = el('div', 'chat-gif-fallback');
      box.append(
        el('p', 'small muted', en ? 'Unable to load GIFs right now.' : 'Impossible de charger les GIFs pour le moment.'),
      );
      const retry = el('button', 'secondary compact-btn', en ? 'Retry' : 'Réessayer');
      retry.type = 'button';
      retry.addEventListener('click', () => { void fetchGifs(gifSearch); });
      box.append(retry);
      body.replaceChildren(box);
      return;
    }

    const buildGrid = () => {
      const grid = el('div', 'chat-gif-grid');
      grid.setAttribute('role', 'listbox');
      grid.setAttribute('aria-label', en ? 'GIF results' : 'Résultats GIF');
      const tiles = gifItems.map((item, idx) => {
        const btn = el('button', 'chat-gif-tile');
        btn.type = 'button';
        btn.dataset.gifIndex = String(idx);
        btn.title = item.title || 'GIF';
        btn.setAttribute('aria-label', item.title || 'GIF');
        const img = el('img', 'chat-gif-tile-img');
        img.src = item.previewUrl || item.url;
        img.alt = item.title || 'GIF';
        img.loading = 'lazy';
        img.decoding = 'async';
        btn.append(img);
        btn.addEventListener('click', () => {
          pendingGif = {
            id: item.id || '',
            title: item.title || 'GIF',
            url: item.url,
            previewUrl: item.previewUrl || item.url,
            width: item.width || 0,
            height: item.height || 0,
            provider: item.provider || gifProvider || 'builtin',
          };
          gifPopoverOpen = false;
          renderGifPopover();
          renderPendingGif();
          q('chat-composer-input')?.focus?.();
        });
        return btn;
      });
      grid.replaceChildren(...tiles);
      return grid;
    };

    if (gifState === 'unconfigured') {
      const nodes = [];
      if (gifItems.length > 0) {
        nodes.push(buildGrid());
      } else {
        nodes.push(el('p', 'small muted chat-popover-empty', en
          ? 'No built-in GIF matches this search.'
          : 'Aucun GIF intégré ne correspond à cette recherche.'));
      }
      body.replaceChildren(...nodes);
      return;
    }

    if (!gifItems.length) {
      body.replaceChildren(el('p', 'small muted chat-popover-empty', en ? 'No GIFs found for this search.' : 'Aucun GIF trouvé pour cette recherche.'));
      return;
    }

    body.replaceChildren(buildGrid());
  }

  function renderStickies() {
    const en = isEn();
    const bar = q('chat-stickies-bar');
    const list = q('chat-stickies-list');
    if (!bar || !list) return;
    const stickies = Array.isArray(chatState.stickies) ? chatState.stickies : [];
    bar.hidden = stickies.length === 0;
    for (const dot of container.querySelectorAll('.chat-sticky-color-dot')) {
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

  function openStickyDialog() {
    const tab = currentTab();
    if (!tab || tab.archived) return;
    const dialog = q('chat-sticky-dialog');
    const input = q('chat-sticky-input');
    if (!dialog) return;
    stickyDialogOpen = true;
    if (input) input.value = '';
    renderStickies();
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    input?.focus?.();
  }

  function closeStickyDialog() {
    const dialog = q('chat-sticky-dialog');
    const input = q('chat-sticky-input');
    stickyDialogOpen = false;
    if (input) input.value = '';
    if (dialog?.open && typeof dialog.close === 'function') dialog.close();
    else dialog?.removeAttribute?.('open');
  }

  function openRenameTab(tab) {
    if (!tab) return;
    activeTabId = tab.id;
    renameOpen = true;
    render();
    const input = q('chat-rename-tab-input');
    if (input) {
      input.value = tab.title;
      input.focus?.();
    }
  }

  async function setTabArchived(tab) {
    if (!tab) return;
    const nextArchived = !tab.archived;
    const reply = await options.api?.('pharmacy-chat-tab-save', {
      id: tab.id,
      archived: nextArchived,
    });
    if (!reply?.ok) return;
    chatState = reply.chat;
    renameOpen = false;
    closeThreadContextMenu();
    tabFilter = 'active';
    if (nextArchived) {
      const remaining = filteredTabs();
      if (!remaining.some((t) => t.id === activeTabId)) {
        activeTabId = remaining[0]?.id || '';
      }
    } else {
      activeTabId = tab.id;
    }
    setStatus(nextArchived
      ? (isEn() ? 'Conversation archived.' : 'Conversation archivée.')
      : (isEn() ? 'Conversation restored.' : 'Conversation restaurée.'));
    render();
  }

  function syncComposerModeUi() {
    const tBtn = q('chat-task-toggle');
    const uBtn = q('chat-urgent-toggle');
    const asSel = q('chat-assignee-select');
    const dueWrap = q('chat-composer-due-wrap');
    const dueInput = q('chat-composer-due-date');
    if (tBtn) tBtn.setAttribute('aria-pressed', String(composeIsTask));
    if (uBtn) uBtn.setAttribute('aria-pressed', String(composeUrgent));
    if (asSel) {
      asSel.hidden = !composeIsTask;
      asSel.value = composeAssignee;
    }
    if (dueWrap) dueWrap.hidden = !composeIsTask;
    if (dueInput && document.activeElement !== dueInput) dueInput.value = composeDueDate;

    const agUrg = q('chat-agenda-urgent');
    if (agUrg) agUrg.setAttribute('aria-pressed', String(agendaUrgent));
    const agShift = q('chat-agenda-shift');
    if (agShift) agShift.value = agendaShift;
    const agDate = q('chat-agenda-date');
    if (agDate && document.activeElement !== agDate) agDate.value = agendaSelectedDate;
  }

  function roleToneClass(m) {
    if (isAgendaItemDone(m)) return 'is-done';
    if (m.urgent) return 'is-urgent';
    return 'is-role-pharmacist';
  }

  function buildAgendaCard(m, { todayIso, showDateChip = false } = {}) {
    const en = isEn();
    const done = isAgendaItemDone(m);
    const overdue = Boolean(m.dueDate && m.dueDate < todayIso && !done);
    const isEditing = agendaEditMsgId === m.id;
    const cls = [
      'chat-agenda-card',
      'is-role-pharmacist',
      m.urgent ? 'is-urgent' : '',
      done ? 'is-done' : '',
      overdue ? 'is-overdue' : '',
    ].filter(Boolean).join(' ');
    const card = el('article', cls);
    card.dataset.agendaId = m.id;

    const row = el('div', 'chat-agenda-card-row');

    // Left 1-click check button (moves between À faire and Complétées while stamping active user)
    const checkBtn = el('button', `chat-agenda-check chat-task-done-btn${done ? ' is-checked' : ''}`, done ? '✓' : '');
    checkBtn.type = 'button';
    checkBtn.setAttribute('aria-pressed', String(done));
    checkBtn.setAttribute('aria-label', done ? (en ? 'Reopen note' : 'Rouvrir la note') : (en ? 'Mark note done' : 'Marquer complétée'));
    checkBtn.addEventListener('click', () => {
      void updateTaskStatus(m.id, done ? 'todo' : 'done');
    });

    // Center content: note text + scannable Who / When written / Completed by metadata
    const body = el('div', 'chat-agenda-card-body');
    if (m.text) {
      body.append(el('p', 'chat-agenda-card-text', m.text));
    }

    const meta = el('div', 'chat-agenda-card-meta');
    if (showDateChip && m.dueDate) {
      const dLbl = formatShortAgendaDate(m.dueDate, en);
      const dPill = el('span', `chat-due-pill${overdue ? ' is-overdue' : ''}`, en ? `For ${dLbl}` : `Pour le ${dLbl}`);
      meta.append(dPill);
    }
    const sh = shiftLabel(m.shiftSlot);
    if (sh) meta.append(el('span', `chat-shift-pill is-${m.shiftSlot}`, sh));

    if (m.urgent) meta.append(el('span', 'chat-urgent-pill', 'Urgent'));

    const writtenStamp = formatCreatedStamp(m.createdAt, en);
    const authorLine = [m.senderName, writtenStamp].filter(Boolean).join(' · ');
    if (authorLine) {
      meta.append(el('span', 'chat-agenda-author-meta small muted', en ? `by ${authorLine}` : `par ${authorLine}`));
    }
    if (done) {
      const doneStamp = m.taskCompletedAt ? formatCreatedStamp(m.taskCompletedAt, en) : '';
      const doneBy = [m.taskCompletedBy, doneStamp].filter(Boolean).join(' · ');
      meta.append(el('span', 'chat-agenda-done-meta small', en
        ? `✓ Completed${doneBy ? ` by ${doneBy}` : ''}`
        : `✓ Complété${doneBy ? ` par ${doneBy}` : ''}`));
    }
    body.append(meta);

    if (Array.isArray(m.links) && m.links.length > 0) {
      const linksWrap = el('div', 'chat-message-links');
      for (const link of m.links) {
        linksWrap.append(makeLinkCard(link));
      }
      body.append(linksWrap);
    }

    // Quiet right actions: Rollover (+1d), Edit (text/date/shift/urgent), Delete
    const actions = el('div', 'chat-agenda-card-actions');
    if (!done) {
      const baseDate = m.dueDate && m.dueDate >= todayIso ? m.dueDate : todayIso;
      const nextDay = shiftIsoDate(baseDate, 1);
      const rollBtn = el('button', 'ghost compact-btn', en ? '+1d' : '→ Dem.');
      rollBtn.type = 'button';
      rollBtn.title = en ? `Move to ${nextDay}` : `Reporter au ${nextDay}`;
      rollBtn.addEventListener('click', () => { void updateMessageSchedule(m.id, { dueDate: nextDay }); });
      actions.append(rollBtn);
    }

    const editBtn = el('button', 'ghost compact-btn chat-agenda-edit-btn', en ? 'Edit' : 'Modifier');
    editBtn.type = 'button';
    editBtn.setAttribute('aria-expanded', String(isEditing));
    editBtn.addEventListener('click', () => {
      agendaEditMsgId = isEditing ? '' : m.id;
      renderAgendaView();
      if (!isEditing) {
        card.parentElement?.querySelector?.(`[data-agenda-id="${m.id}"] .chat-agenda-edit-input`)?.focus?.();
      }
    });
    actions.append(editBtn);

    const delBtn = el('button', 'ghost compact-btn chat-agenda-del-btn', '×');
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', en ? 'Delete note' : 'Supprimer la note');
    delBtn.title = en ? 'Delete note' : 'Supprimer la note';
    delBtn.addEventListener('click', () => {
      agendaEditMsgId = '';
      agendaConfirmDeleteId = agendaConfirmDeleteId === m.id ? '' : m.id;
      renderAgendaView();
    });
    actions.append(delBtn);

    row.append(checkBtn, body, actions);
    card.append(row);

    if (agendaConfirmDeleteId === m.id) {
      const confirmBar = el('div', 'chat-agenda-del-confirm');
      confirmBar.setAttribute('role', 'alert');
      confirmBar.append(el('span', 'small', en ? 'Delete this note?' : 'Supprimer cette note ?'));
      const yesBtn = el('button', 'danger-subtle compact-btn chat-agenda-del-yes', en ? 'Delete' : 'Supprimer');
      yesBtn.type = 'button';
      yesBtn.addEventListener('click', () => {
        agendaConfirmDeleteId = '';
        void deleteChatMessage(m.id);
      });
      const noBtn = el('button', 'ghost compact-btn', en ? 'Cancel' : 'Annuler');
      noBtn.type = 'button';
      noBtn.addEventListener('click', () => {
        agendaConfirmDeleteId = '';
        renderAgendaView();
      });
      confirmBar.append(yesBtn, noBtn);
      card.append(confirmBar);
    }

    if (isEditing) {
      let editUrgent = Boolean(m.urgent);
      const editForm = el('form', 'chat-agenda-edit-form');
      const txtIn = el('input', 'chat-agenda-edit-input');
      txtIn.type = 'text';
      txtIn.value = m.text || '';
      txtIn.autocomplete = 'off';
      txtIn.setAttribute('aria-label', en ? 'Edit note text' : 'Modifier le texte de la note');

      const editControls = el('div', 'chat-agenda-move-row');
      const dIn = el('input', 'chat-agenda-date-input');
      dIn.type = 'date';
      dIn.value = m.dueDate || agendaSelectedDate;
      dIn.setAttribute('aria-label', en ? 'Target date' : 'Date cible');
      const sIn = el('select', 'chat-assignee-select');
      sIn.setAttribute('aria-label', en ? 'Shift' : 'Quart');
      for (const [val, fr, enStr] of [['', 'Journée', 'All day'], ['am', 'Matin', 'Morning'], ['pm', 'Après-midi', 'Afternoon'], ['evening', 'Soir', 'Evening']]) {
        const opt = el('option', '', en ? enStr : fr);
        opt.value = val;
        if (val === (m.shiftSlot || '')) opt.selected = true;
        sIn.append(opt);
      }
      const urgBtn = el('button', 'secondary compact-btn chat-mode-toggle chat-urgent-toggle', 'Urgent');
      urgBtn.type = 'button';
      urgBtn.setAttribute('aria-pressed', String(editUrgent));
      urgBtn.addEventListener('click', () => {
        editUrgent = !editUrgent;
        urgBtn.setAttribute('aria-pressed', String(editUrgent));
      });
      const saveBtn = el('button', 'primary compact-btn chat-agenda-edit-save', en ? 'Save' : 'Enregistrer');
      saveBtn.type = 'submit';
      const cancelBtn = el('button', 'ghost compact-btn', en ? 'Cancel' : 'Annuler');
      cancelBtn.type = 'button';
      cancelBtn.addEventListener('click', () => {
        agendaEditMsgId = '';
        renderAgendaView();
      });
      txtIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          agendaEditMsgId = '';
          renderAgendaView();
        }
      });
      editForm.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const nextText = txtIn.value.trim();
        if (!nextText || !isValidIsoDate(dIn.value)) return;
        agendaEditMsgId = '';
        void updateAgendaNote(m.id, {
          text: nextText,
          dueDate: dIn.value,
          shiftSlot: sIn.value,
          urgent: editUrgent,
        });
      });
      editControls.append(dIn, sIn, urgBtn, saveBtn, cancelBtn);
      editForm.append(txtIn, editControls);
      card.append(editForm);
    }

    return card;
  }

  function renderAgendaMiniCalendar(summary, todayIso) {
    const en = isEn();
    const calTitle = q('chat-agenda-cal-title');
    if (calTitle) calTitle.textContent = formatMonthTitle(agendaCalYear, agendaCalMonth, en);
    const wdRow = q('chat-agenda-cal-weekdays');
    if (wdRow) {
      const names = en ? WEEKDAYS_EN : WEEKDAYS_FR;
      wdRow.replaceChildren(...names.map((w) => el('span', 'chat-agenda-cal-wd', w)));
    }
    const calGrid = q('chat-agenda-cal-grid');
    if (!calGrid) return;

    const cells = buildMonthCalendarCells(agendaCalYear, agendaCalMonth);
    const weekHighlight = agendaView === 'week' ? new Set(buildWeekDays(agendaSelectedDate)) : null;

    const cellNodes = cells.map((cell) => {
      const stats = summary.byDate.get(cell.iso);
      const hasOverdue = Boolean(stats?.overdue);
      const hasUrgent = Boolean(stats?.urgent);
      const cls = [
        'chat-agenda-cal-cell',
        cell.inMonth ? '' : 'is-outside',
        cell.iso === todayIso ? 'is-today' : '',
        cell.iso === agendaSelectedDate ? 'is-selected' : '',
        weekHighlight?.has(cell.iso) ? 'is-in-week' : '',
        stats?.open ? 'is-has-open' : '',
        hasUrgent || hasOverdue ? 'is-has-urgent' : '',
        stats && !stats.open && stats.done ? 'is-all-done' : '',
      ].filter(Boolean).join(' ');

      const btn = el('button', cls);
      btn.type = 'button';
      btn.dataset.agendaCell = cell.iso;
      btn.setAttribute('aria-pressed', String(cell.iso === agendaSelectedDate));
      const openCnt = stats?.open || 0;
      const doneCnt = stats?.done || 0;
      btn.setAttribute(
        'aria-label',
        en
          ? `${cell.iso}, ${openCnt} open, ${doneCnt} done`
          : `${cell.iso}, ${openCnt} à faire, ${doneCnt} fait(s)`,
      );

      btn.append(el('span', 'chat-agenda-cal-day', String(cell.day)));

      if (openCnt > 0) {
        btn.append(el('span', 'chat-agenda-cal-count', String(openCnt)));
      }

      // Simple status color dots: Urgent/Overdue (red), Open (blue), All done (green)
      if (stats) {
        const dots = el('span', 'chat-agenda-cal-dots');
        dots.setAttribute('aria-hidden', 'true');
        if (hasUrgent || hasOverdue) dots.append(el('span', 'chat-cal-sign is-urgent', ''));
        if (openCnt > 0) dots.append(el('span', 'chat-cal-sign is-pharmacist', ''));
        if (doneCnt > 0) dots.append(el('span', 'chat-cal-sign is-done', ''));
        if (dots.childNodes.length > 0) btn.append(dots);
      }

      btn.addEventListener('click', () => {
        selectAgendaDate(cell.iso);
        if (agendaView === 'month') agendaView = 'day';
        applyStaticLang();
        renderAgendaView();
      });
      return btn;
    });

    calGrid.replaceChildren(...cellNodes);
  }

  function renderAgendaOverdue(summary, todayIso) {
    const en = isEn();
    const box = q('chat-agenda-overdue');
    const titleEl = q('chat-agenda-overdue-title');
    const listEl = q('chat-agenda-overdue-list');
    if (!box || !listEl) return;
    if (!summary.overdue.length) {
      box.hidden = true;
      listEl.replaceChildren();
      return;
    }
    box.hidden = false;
    if (titleEl) {
      titleEl.textContent = en ? `Overdue (${summary.overdue.length})` : `En retard (${summary.overdue.length})`;
    }
    const items = summary.overdue.slice(0, 10).map((item) => {
      const row = el('div', 'chat-agenda-overdue-item');
      const meta = el('div', 'chat-agenda-overdue-meta');
      meta.append(el('span', 'chat-due-pill is-overdue', formatShortAgendaDate(item.dueDate, en)));
      if (item.urgent) meta.append(el('span', 'chat-urgent-pill', 'Urgent'));
      const txt = el('p', 'chat-agenda-overdue-text', item.text || '—');
      const act = el('div', 'chat-agenda-overdue-actions');
      const toToday = el('button', 'secondary compact-btn', en ? '→ Today' : '→ Auj.');
      toToday.type = 'button';
      toToday.addEventListener('click', () => { void updateMessageSchedule(item.id, { dueDate: todayIso }); });
      const doneBtn = el('button', 'ghost compact-btn', '✓');
      doneBtn.type = 'button';
      doneBtn.setAttribute('aria-label', en ? 'Mark done' : 'Marquer fait');
      doneBtn.addEventListener('click', () => { void updateTaskStatus(item.id, 'done'); });
      act.append(toToday, doneBtn);
      row.append(meta, txt, act);
      return row;
    });
    listEl.replaceChildren(...items);
  }

  function renderAgendaMonthGrid(archivedIds, todayIso) {
    const en = isEn();
    const cells = buildMonthCalendarCells(agendaCalYear, agendaCalMonth);
    const cellSet = new Set(cells.map((c) => c.iso));
    const items = filterAgendaItems(chatState.messages, {
      dateSet: cellSet,
      archivedTabIds: archivedIds,
      roleFilter: agendaUrgentOnly ? 'urgent' : 'all',
      statusFilter: 'all',
    });
    const byDate = new Map();
    for (const item of items) {
      const arr = byDate.get(item.dueDate) || [];
      arr.push(item);
      byDate.set(item.dueDate, arr);
    }

    const wrap = el('div', 'chat-agenda-month-board');
    const wdRow = el('div', 'chat-agenda-month-weekdays');
    for (const w of (en ? WEEKDAYS_EN : WEEKDAYS_FR)) {
      wdRow.append(el('span', 'chat-agenda-cal-wd', w));
    }
    const grid = el('div', 'chat-agenda-month-grid');
    for (const cell of cells) {
      const dayItems = byDate.get(cell.iso) || [];
      const box = el('div', [
        'chat-agenda-month-cell',
        cell.inMonth ? '' : 'is-outside',
        cell.iso === todayIso ? 'is-today' : '',
        cell.iso === agendaSelectedDate ? 'is-selected' : '',
      ].filter(Boolean).join(' '));
      box.dataset.monthDay = cell.iso;

      const head = el('div', 'chat-agenda-month-cell-head');
      const numBtn = el('button', 'chat-agenda-month-day-btn', String(cell.day));
      numBtn.type = 'button';
      numBtn.addEventListener('click', () => {
        selectAgendaDate(cell.iso);
        agendaView = 'day';
        applyStaticLang();
        renderAgendaView();
      });
      const addBtn = el('button', 'ghost compact-btn chat-agenda-month-add', '+');
      addBtn.type = 'button';
      addBtn.setAttribute('aria-label', en ? `Add note for ${cell.iso}` : `Ajouter une note pour le ${cell.iso}`);
      addBtn.addEventListener('click', () => {
        selectAgendaDate(cell.iso);
        applyStaticLang();
        renderAgendaView();
        q('chat-agenda-input')?.focus?.();
      });
      head.append(numBtn, addBtn);
      box.append(head);

      if (dayItems.length > 0) {
        const list = el('div', 'chat-agenda-month-items');
        for (const item of dayItems.slice(0, 3)) {
          const pill = el('button', `chat-agenda-month-pill ${roleToneClass(item)}`, item.text || '—');
          pill.type = 'button';
          pill.title = `${item.text || ''} (${item.senderName || ''})`;
          pill.addEventListener('click', () => {
            selectAgendaDate(cell.iso);
            agendaView = 'day';
            applyStaticLang();
            renderAgendaView();
          });
          list.append(pill);
        }
        if (dayItems.length > 3) {
          const more = el('button', 'chat-agenda-month-more', `+${dayItems.length - 3}`);
          more.type = 'button';
          more.addEventListener('click', () => {
            selectAgendaDate(cell.iso);
            agendaView = 'day';
            applyStaticLang();
            renderAgendaView();
          });
          list.append(more);
        }
        box.append(list);
      }
      grid.append(box);
    }
    wrap.append(wdRow, grid);
    return wrap;
  }

  function renderAgendaChronologicalList(items, todayIso) {
    const en = isEn();
    if (!items.length) {
      return [el('p', 'small muted chat-agenda-empty',
        agendaQuery.trim()
          ? (en ? 'No matching notes found.' : 'Aucune note ne correspond à cette recherche.')
          : (en ? 'No scheduled team notes yet.' : 'Aucune note planifiée pour le moment.'))];
    }
    const groups = new Map();
    for (const item of items) {
      const key = item.dueDate || 'undated';
      const arr = groups.get(key) || [];
      arr.push(item);
      groups.set(key, arr);
    }
    const sections = [];
    for (const [dateIso, groupItems] of groups.entries()) {
      const info = formatAgendaDateHeading(dateIso, { todayIso, en });
      const isOverdueGroup = dateIso < todayIso && groupItems.some((m) => !isAgendaItemDone(m));
      const sec = el('section', `chat-agenda-list-group${dateIso === todayIso ? ' is-today' : ''}${isOverdueGroup ? ' is-overdue' : ''}`);
      const head = el('div', 'chat-agenda-list-group-head');
      const titleBtn = el('button', 'chat-agenda-week-day-title', info.label);
      titleBtn.type = 'button';
      titleBtn.addEventListener('click', () => {
        selectAgendaDate(dateIso);
        agendaView = 'day';
        agendaQuery = '';
        const sIn = q('chat-agenda-search');
        if (sIn) sIn.value = '';
        applyStaticLang();
        renderAgendaView();
      });
      const meta = el('div', 'chat-agenda-week-day-meta');
      if (info.relative) {
        meta.append(el('span', `chat-agenda-rel-pill${isOverdueGroup ? ' is-overdue' : ''}`, info.relative));
      }
      meta.append(el('span', 'small muted', String(groupItems.length)));
      head.append(titleBtn, meta);
      sec.append(head);

      const stack = el('div', 'chat-agenda-cards-stack');
      for (const item of groupItems) {
        stack.append(buildAgendaCard(item, { todayIso, showDateChip: false }));
      }
      sec.append(stack);
      sections.push(sec);
    }
    return sections;
  }

  function renderAgendaSplitSections(items, { todayIso, emptyText = '' } = {}) {
    const en = isEn();
    const openItems = items.filter((m) => !isAgendaItemDone(m));
    const doneItems = items.filter((m) => isAgendaItemDone(m));
    if (openItems.length === 0 && doneItems.length === 0) {
      return [el('p', 'small muted chat-agenda-empty', emptyText || (en
        ? 'No notes for this date — type above and press Enter.'
        : 'Aucune note pour cette date — écrivez ci-dessus puis Entrée.'))];
    }
    const sections = [];

    const todoSec = el('section', 'chat-agenda-subsection is-todo');
    todoSec.dataset.agendaSection = 'todo';
    const todoHead = el('div', 'chat-agenda-subsection-head');
    todoHead.append(
      el('h4', 'chat-agenda-subsection-title', en ? 'To do' : 'À faire'),
      el('span', 'chat-agenda-subsection-count', String(openItems.length)),
    );
    todoSec.append(todoHead);
    if (openItems.length === 0) {
      todoSec.append(el('p', 'small muted chat-agenda-empty', en ? 'Everything is completed for this day.' : 'Tout est complété pour cette journée.'));
    } else {
      const stack = el('div', 'chat-agenda-cards-stack');
      for (const item of openItems) stack.append(buildAgendaCard(item, { todayIso }));
      todoSec.append(stack);
    }
    sections.push(todoSec);

    if (doneItems.length > 0) {
      const doneSec = el('section', 'chat-agenda-subsection is-done');
      doneSec.dataset.agendaSection = 'done';
      const doneHead = el('div', 'chat-agenda-subsection-head');
      doneHead.append(
        el('h4', 'chat-agenda-subsection-title', en ? 'Completed' : 'Complétées'),
        el('span', 'chat-agenda-subsection-count is-done', String(doneItems.length)),
      );
      doneSec.append(doneHead);
      const stack = el('div', 'chat-agenda-cards-stack');
      for (const item of doneItems) stack.append(buildAgendaCard(item, { todayIso }));
      doneSec.append(stack);
      sections.push(doneSec);
    }

    return sections;
  }

  function renderAgendaView() {
    const en = isEn();
    const todayIso = localIsoDate();
    const archivedIds = archivedTabIdSet();
    const summary = summarizeAgendaByDate(chatState.messages, { archivedTabIds: archivedIds, todayIso });

    if (workspaceMode !== 'agenda') return;

    for (const btn of container.querySelectorAll('.chat-agenda-view-btn')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.agendaView === agendaView));
    }
    const urgFilterBtn = q('chat-agenda-urgent-filter');
    if (urgFilterBtn) urgFilterBtn.setAttribute('aria-pressed', String(agendaUrgentOnly));

    renderAgendaMiniCalendar(summary, todayIso);
    renderAgendaOverdue(summary, todayIso);

    const headingEl = q('chat-agenda-heading');
    const relPill = q('chat-agenda-rel-pill');
    const listHost = q('chat-agenda-list');
    const searchBanner = q('chat-agenda-search-banner');
    const searchBannerText = q('chat-agenda-search-banner-text');
    if (!listHost) return;

    const activeRoleFilter = agendaUrgentOnly ? 'urgent' : 'all';
    const trimmedQuery = agendaQuery.trim();
    if (trimmedQuery) {
      const matches = filterAgendaItems(chatState.messages, {
        archivedTabIds: archivedIds,
        roleFilter: activeRoleFilter,
        statusFilter: 'all',
        query: trimmedQuery,
        chronological: true,
      });
      if (headingEl) headingEl.textContent = en ? 'Search results' : 'Résultats de recherche';
      if (relPill) relPill.hidden = true;
      if (searchBanner) searchBanner.hidden = false;
      if (searchBannerText) {
        searchBannerText.textContent = en
          ? `${matches.length} note(s) matching “${trimmedQuery}” across all dates`
          : `${matches.length} note(s) correspondant à « ${trimmedQuery} » (toutes les dates)`;
      }
      listHost.replaceChildren(...renderAgendaChronologicalList(matches, todayIso));
      return;
    }

    if (searchBanner) searchBanner.hidden = true;

    if (agendaView === 'list') {
      const allItems = filterAgendaItems(chatState.messages, {
        archivedTabIds: archivedIds,
        roleFilter: activeRoleFilter,
        statusFilter: 'all',
        chronological: true,
      });
      if (headingEl) headingEl.textContent = en ? 'All notes (chronological)' : 'Toutes les notes (chronologique)';
      if (relPill) {
        relPill.hidden = false;
        relPill.textContent = String(allItems.length);
      }
      listHost.replaceChildren(...renderAgendaChronologicalList(allItems, todayIso));
      return;
    }

    if (agendaView === 'month') {
      if (headingEl) headingEl.textContent = formatMonthTitle(agendaCalYear, agendaCalMonth, en);
      if (relPill) relPill.hidden = true;
      listHost.replaceChildren(renderAgendaMonthGrid(archivedIds, todayIso));
      return;
    }

    if (agendaView === 'week') {
      const days = buildWeekDays(agendaSelectedDate);
      const firstLbl = formatShortAgendaDate(days[0], en);
      const lastLbl = formatShortAgendaDate(days[days.length - 1], en);
      if (headingEl) {
        headingEl.textContent = en ? `Week of ${firstLbl} – ${lastLbl}` : `Semaine du ${firstLbl} au ${lastLbl}`;
      }
      if (relPill) relPill.hidden = true;
      const sections = days.map((dayIso) => {
        const items = filterAgendaItems(chatState.messages, {
          dateIso: dayIso,
          archivedTabIds: archivedIds,
          roleFilter: activeRoleFilter,
          statusFilter: 'all',
        });
        const sec = el('section', `chat-agenda-week-day${dayIso === todayIso ? ' is-today' : ''}${dayIso === agendaSelectedDate ? ' is-selected' : ''}`);
        const dHead = el('div', 'chat-agenda-week-day-head');
        const info = formatAgendaDateHeading(dayIso, { todayIso, en });
        const titleBtn = el('button', 'chat-agenda-week-day-title', info.label);
        titleBtn.type = 'button';
        titleBtn.addEventListener('click', () => {
          selectAgendaDate(dayIso);
          agendaView = 'day';
          applyStaticLang();
          renderAgendaView();
        });
        const right = el('div', 'chat-agenda-week-day-meta');
        if (info.relative) right.append(el('span', 'chat-agenda-rel-pill', info.relative));
        const addHereBtn = el('button', 'ghost compact-btn', '+');
        addHereBtn.type = 'button';
        addHereBtn.setAttribute('aria-label', en ? `Add note for ${dayIso}` : `Ajouter une note pour le ${dayIso}`);
        addHereBtn.addEventListener('click', () => {
          selectAgendaDate(dayIso);
          applyStaticLang();
          renderAgendaView();
          q('chat-agenda-input')?.focus?.();
        });
        right.append(addHereBtn);
        dHead.append(titleBtn, right);
        sec.append(dHead);

        if (items.length === 0) {
          sec.append(el('p', 'small muted chat-agenda-week-empty', en ? 'No notes' : 'Aucune note'));
        } else {
          const cardsWrap = el('div', 'chat-agenda-cards-stack');
          for (const item of items) {
            cardsWrap.append(buildAgendaCard(item, { todayIso }));
          }
          sec.append(cardsWrap);
        }
        return sec;
      });
      listHost.replaceChildren(...sections);
      return;
    }

    // Default: Day view with explicit À faire & Complétées subsections
    const info = formatAgendaDateHeading(agendaSelectedDate, { todayIso, en });
    if (headingEl) headingEl.textContent = info.label;
    if (relPill) {
      relPill.hidden = !info.relative;
      relPill.textContent = info.relative;
    }
    const items = filterAgendaItems(chatState.messages, {
      dateIso: agendaSelectedDate,
      archivedTabIds: archivedIds,
      roleFilter: activeRoleFilter,
      statusFilter: 'all',
    });
    listHost.replaceChildren(...renderAgendaSplitSections(items, { todayIso }));
  }

  function focusMessageEditEditor(msgId) {
    const node = container.querySelector(`.chat-message[data-message-id="${msgId}"] .chat-msg-edit-input`);
    if (!node) return;
    node.focus?.();
    try {
      const doc = node.ownerDocument || document;
      const range = doc.createRange?.();
      const sel = globalThis.getSelection?.() || doc.getSelection?.();
      if (range && sel) {
        range.selectNodeContents(node);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // ignore caret placement failures
    }
  }

  function messageActionSpecs(m, { en, own, gifOnly, menu = false } = {}) {
    const specs = [];
    const pick = (compact, full) => (menu ? full : compact);
    if (!gifOnly) {
      if (m.isTask) {
        const st = m.taskStatus || 'todo';
        if (st === 'todo') {
          specs.push({
            key: 'doing',
            cls: 'chat-task-doing-btn',
            label: pick(en ? 'In progress' : 'En cours', en ? 'Mark in progress' : 'Marquer en cours'),
            title: en ? 'Mark in progress' : 'Marquer en cours',
            run: () => { void updateTaskStatus(m.id, 'doing'); },
          });
          specs.push({
            key: 'done',
            cls: 'chat-task-done-btn',
            primary: true,
            label: pick(en ? 'Done ✓' : 'Fait ✓', en ? 'Mark done ✓' : 'Marquer fait ✓'),
            title: en ? 'Mark as done' : 'Marquer comme fait',
            run: () => { void updateTaskStatus(m.id, 'done'); },
          });
        } else if (st === 'doing') {
          specs.push({
            key: 'done',
            cls: 'chat-task-done-btn',
            primary: true,
            label: pick(en ? 'Done ✓' : 'Fait ✓', en ? 'Mark done ✓' : 'Marquer fait ✓'),
            title: en ? 'Mark as done' : 'Marquer comme fait',
            run: () => { void updateTaskStatus(m.id, 'done'); },
          });
          specs.push({
            key: 'abandon',
            cls: 'chat-task-abandon-btn',
            label: pick(en ? 'Abandon' : 'Abandonner', en ? 'Abandon (back to to-do)' : 'Abandonner (remettre à faire)'),
            title: en ? 'Back to to-do' : 'Remettre à faire',
            run: () => { void updateTaskStatus(m.id, 'todo'); },
          });
        } else if (st === 'done') {
          specs.push({
            key: 'reopen',
            cls: 'chat-task-reopen-btn',
            label: pick(en ? 'Reopen' : 'Rouvrir', en ? 'Reopen' : 'Rouvrir'),
            title: en ? 'Reopen task' : 'Rouvrir la tâche',
            run: () => { void updateTaskStatus(m.id, 'todo'); },
          });
        }
      }
      const agendaLabel = m.dueDate ? (en ? 'Reschedule' : 'Changer date') : '+ Agenda';
      specs.push({
        key: 'agenda',
        cls: 'chat-msg-agenda-btn',
        label: agendaLabel,
        title: m.dueDate
          ? (en ? 'Change agenda date' : 'Changer la date agenda')
          : (en ? 'Add to agenda' : 'Ajouter à l’agenda'),
        expanded: schedulePopoverMsgId === m.id,
        run: () => {
          closeMessageContextMenu();
          schedulePopoverMsgId = schedulePopoverMsgId === m.id ? '' : m.id;
          render();
        },
      });
    }
    if (own) {
      if (!gifOnly) {
        specs.push({
          key: 'edit',
          cls: 'chat-msg-edit-btn',
          label: pick(en ? 'Edit' : 'Modifier', en ? 'Edit message' : 'Modifier le message'),
          title: en ? 'Edit message' : 'Modifier le message',
          expanded: chatEditMsgId === m.id,
          run: () => {
            closeMessageContextMenu();
            chatConfirmDeleteId = '';
            schedulePopoverMsgId = '';
            chatEditMsgId = chatEditMsgId === m.id ? '' : m.id;
            render();
            if (chatEditMsgId === m.id) focusMessageEditEditor(m.id);
          },
        });
      }
      specs.push({
        key: 'delete',
        cls: 'danger-subtle chat-msg-delete-btn',
        danger: true,
        label: pick(en ? 'Delete' : 'Supprimer', en ? 'Delete message' : 'Supprimer le message'),
        title: en ? 'Delete message' : 'Supprimer le message',
        run: () => {
          closeMessageContextMenu();
          chatEditMsgId = '';
          schedulePopoverMsgId = '';
          chatConfirmDeleteId = chatConfirmDeleteId === m.id ? '' : m.id;
          render();
        },
      });
    }
    return specs;
  }

  function buildMessageHoverBar(m, { en, own, gifOnly } = {}) {
    const bar = el('div', 'chat-message-action-bar');
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', en ? 'Message actions' : 'Actions du message');

    const reactGroup = el('div', 'chat-msg-action-group chat-msg-react-group');
    reactGroup.setAttribute('role', 'group');
    reactGroup.setAttribute('aria-label', en ? 'Quick reactions' : 'Réactions rapides');
    for (const emoji of QUICK_REACTIONS) {
      const qBtn = el('button', 'chat-quick-react-btn', emoji);
      qBtn.type = 'button';
      qBtn.dataset.quickEmoji = emoji;
      const tip = en ? `React with ${emoji}` : `Réagir avec ${emoji}`;
      qBtn.title = tip;
      qBtn.setAttribute('aria-label', tip);
      qBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void toggleReaction(m.id, emoji);
      });
      reactGroup.append(qBtn);
    }
    const moreReactBtn = el('button', 'chat-quick-react-btn chat-quick-react-more', '+');
    moreReactBtn.type = 'button';
    moreReactBtn.title = en ? 'More reactions' : 'Plus de réactions';
    moreReactBtn.setAttribute('aria-label', en ? 'More reactions' : 'Plus de réactions');
    moreReactBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      gifPopoverOpen = false;
      closeMessageContextMenu();
      emojiTarget = { mode: 'reaction', msgId: m.id };
      emojiPopoverOpen = true;
      renderGifPopover();
      renderEmojiPopover();
      q('chat-emoji-search')?.focus?.();
    });
    reactGroup.append(moreReactBtn);
    bar.append(reactGroup);

    const specs = messageActionSpecs(m, { en, own, gifOnly, menu: false });
    if (specs.length > 0) {
      const actionsGroup = el('div', 'chat-msg-action-group chat-msg-actions-group');
      actionsGroup.setAttribute('role', 'group');
      actionsGroup.setAttribute('aria-label', en ? 'Actions' : 'Actions');
      for (const spec of specs) {
        const btn = el(
          'button',
          `chat-msg-action-btn${spec.primary ? ' is-primary' : ''}${spec.danger ? ' is-danger' : ''}${spec.cls ? ` ${spec.cls}` : ''}`,
          spec.label,
        );
        btn.type = 'button';
        btn.title = spec.title;
        btn.setAttribute('aria-label', spec.title);
        if (spec.expanded !== undefined) btn.setAttribute('aria-expanded', String(Boolean(spec.expanded)));
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          spec.run();
        });
        actionsGroup.append(btn);
      }
      bar.append(actionsGroup);
    }
    return bar;
  }

  function closeMessageContextMenu() {
    if (contextMenuEl?.parentNode) contextMenuEl.parentNode.removeChild(contextMenuEl);
    contextMenuEl = null;
    contextMenuMsgId = '';
    for (const node of container.querySelectorAll('.chat-message.is-context-open')) {
      node.classList.remove('is-context-open');
    }
  }

  function openMessageContextMenu(m, x, y, { own, gifOnly } = {}) {
    closeMessageContextMenu();
    const en = isEn();
    const doc = container.ownerDocument || document;
    const menu = el('div', 'chat-msg-context-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', en ? 'Message actions' : 'Actions du message');
    menu.dataset.messageId = m.id;

    const reactRow = el('div', 'chat-ctx-emoji-row');
    reactRow.setAttribute('role', 'group');
    reactRow.setAttribute('aria-label', en ? 'Quick reactions' : 'Réactions rapides');
    const ctxEmojis = [...QUICK_REACTIONS, '😂'];
    for (const emoji of ctxEmojis) {
      const btn = el('button', 'chat-quick-react-btn chat-ctx-emoji-btn', emoji);
      btn.type = 'button';
      btn.dataset.quickEmoji = emoji;
      btn.setAttribute('role', 'menuitem');
      const tip = en ? `React with ${emoji}` : `Réagir avec ${emoji}`;
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeMessageContextMenu();
        void toggleReaction(m.id, emoji);
      });
      reactRow.append(btn);
    }
    const moreBtn = el('button', 'chat-quick-react-btn chat-quick-react-more chat-ctx-emoji-btn', '+');
    moreBtn.type = 'button';
    moreBtn.setAttribute('role', 'menuitem');
    moreBtn.title = en ? 'More reactions' : 'Plus de réactions';
    moreBtn.setAttribute('aria-label', en ? 'More reactions' : 'Plus de réactions');
    moreBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      closeMessageContextMenu();
      gifPopoverOpen = false;
      emojiTarget = { mode: 'reaction', msgId: m.id };
      emojiPopoverOpen = true;
      renderGifPopover();
      renderEmojiPopover();
      q('chat-emoji-search')?.focus?.();
    });
    reactRow.append(moreBtn);
    menu.append(reactRow);

    const specs = messageActionSpecs(m, { en, own: Boolean(own), gifOnly: Boolean(gifOnly), menu: true });
    if (specs.length > 0) {
      const sep = el('div', 'chat-ctx-sep');
      sep.setAttribute('role', 'separator');
      menu.append(sep);
      for (const spec of specs) {
        const item = el(
          'button',
          `chat-ctx-item${spec.primary ? ' is-primary' : ''}${spec.danger ? ' is-danger' : ''}${spec.cls ? ` ${spec.cls}` : ''}`,
          spec.label,
        );
        item.type = 'button';
        item.setAttribute('role', 'menuitem');
        item.title = spec.title;
        item.setAttribute('aria-label', spec.title);
        item.dataset.ctxAction = spec.key;
        item.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeMessageContextMenu();
          spec.run();
        });
        menu.append(item);
      }
    }

    (doc.body || container).append(menu);
    const rect = menu.getBoundingClientRect?.() || { width: 220, height: 240 };
    const vw = Number(globalThis.innerWidth) || Number(doc.documentElement?.clientWidth) || 0;
    const vh = Number(globalThis.visualViewport?.height)
      || Number(globalThis.innerHeight)
      || Number(doc.documentElement?.clientHeight)
      || 0;
    const margin = 8;
    let left = Math.max(margin, Number(x) || margin);
    let top = Math.max(margin, Number(y) || margin);
    if (vw > 0) left = Math.min(left, Math.max(margin, vw - (rect.width || 0) - margin));
    if (vh > 0) top = Math.min(top, Math.max(margin, vh - (rect.height || 0) - margin));
    menu.style.setProperty('--chat-menu-x', `${Math.round(left)}px`);
    menu.style.setProperty('--chat-menu-y', `${Math.round(top)}px`);
    contextMenuEl = menu;
    contextMenuMsgId = m.id;
    container.querySelector(`.chat-message[data-message-id="${m.id}"]`)?.classList.add('is-context-open');
  }

  function closeThreadContextMenu() {
    if (threadContextMenuEl?.parentNode) threadContextMenuEl.parentNode.removeChild(threadContextMenuEl);
    threadContextMenuEl = null;
  }

  function openThreadContextMenu(tab, x, y) {
    if (!tab) return;
    closeThreadContextMenu();
    closeMessageContextMenu();
    const en = isEn();
    const doc = container.ownerDocument || document;
    const menu = el('div', 'chat-msg-context-menu chat-thread-context-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', en ? 'Channel actions' : 'Actions de l’onglet');
    menu.dataset.tabId = tab.id;

    const addItem = (label, key, run, opts = {}) => {
      const item = el(
        'button',
        `chat-ctx-item${opts.primary ? ' is-primary' : ''}${opts.danger ? ' is-danger' : ''}`,
        label,
      );
      item.type = 'button';
      item.setAttribute('role', 'menuitem');
      item.dataset.ctxAction = key;
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        closeThreadContextMenu();
        run();
      });
      menu.append(item);
    };

    addItem(en ? 'Rename' : 'Renommer', 'rename', () => { openRenameTab(tab); });
    if (tab.archived) {
      addItem(en ? 'Unarchive' : 'Désarchiver', 'unarchive', () => { void setTabArchived(tab); });
    } else {
      addItem('+ Post-it', 'sticky', () => {
        activeTabId = tab.id;
        renameOpen = false;
        render();
        openStickyDialog();
      }, { primary: true });
      addItem(en ? 'Archive' : 'Archiver', 'archive', () => { void setTabArchived(tab); }, { danger: true });
    }

    (doc.body || container).append(menu);
    const rect = menu.getBoundingClientRect?.() || { width: 200, height: 120 };
    const vw = Number(globalThis.innerWidth) || Number(doc.documentElement?.clientWidth) || 0;
    const vh = Number(globalThis.visualViewport?.height)
      || Number(globalThis.innerHeight)
      || Number(doc.documentElement?.clientHeight)
      || 0;
    const margin = 8;
    let left = Math.max(margin, Number(x) || margin);
    let top = Math.max(margin, Number(y) || margin);
    if (vw > 0) left = Math.min(left, Math.max(margin, vw - (rect.width || 0) - margin));
    if (vh > 0) top = Math.min(top, Math.max(margin, vh - (rect.height || 0) - margin));
    menu.style.setProperty('--chat-menu-x', `${Math.round(left)}px`);
    menu.style.setProperty('--chat-menu-y', `${Math.round(top)}px`);
    threadContextMenuEl = menu;
  }

  function render() {
    ensureLocalScope();
    closeMessageContextMenu();
    closeThreadContextMenu();
    scheduleViewportSync();
    applyStaticLang();
    const en = isEn();
    const todayIso = localIsoDate();
    const unread = notifyUnread();

    const discussionsPane = q('chat-discussions-pane');
    const agendaPane = q('chat-agenda-pane');
    container.dataset.workspaceMode = workspaceMode;
    if (discussionsPane) discussionsPane.hidden = workspaceMode !== 'chat';
    if (agendaPane) agendaPane.hidden = workspaceMode !== 'agenda';

    renderSenders();
    renderAgendaView();
    renderTabs(unread);
    renderStickies();
    syncComposerModeUi();
    syncComposerFormatUi();
    renderPendingGif();
    renderEmojiPopover();
    renderGifPopover();

    const tab = currentTab();
    const titleEl = q('chat-active-tab-title');
    const renameForm = q('chat-rename-tab-form');
    const pinnedBar = q('chat-pinned-bar');
    const messagesList = q('chat-messages-list');
    const emptyState = q('chat-empty-state');
    const archivedNotice = q('chat-archived-notice');
    const composerForm = q('chat-composer-form');
    const stickyToggleBtn = q('chat-sticky-toggle');
    const canAddSticky = Boolean(tab && !tab.archived);
    if (stickyToggleBtn) {
      stickyToggleBtn.disabled = !canAddSticky;
      stickyToggleBtn.setAttribute('aria-disabled', String(!canAddSticky));
      stickyToggleBtn.title = canAddSticky
        ? (en ? 'Add a sticky note' : 'Ajouter un post-it')
        : (en ? 'Select an active channel first' : 'Sélectionnez un onglet actif d’abord');
    }
    const stickyDialog = q('chat-sticky-dialog');
    if (stickyDialog?.open && (!tab || tab.archived)) closeStickyDialog();

    const tabAllMsgs = tab ? chatState.messages.filter((m) => m.tabId === tab.id) : [];

    if (!tab) {
      if (titleEl) titleEl.textContent = en ? 'No chat selected' : 'Aucune discussion sélectionnée';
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
      renderLinkPicker();
      renderPendingLinks();
      return;
    }

    if (titleEl) titleEl.textContent = tab.title;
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

    const msgs = tabAllMsgs;
    if (messagesList) {
      const nodes = msgs.map((m) => {
        const own = isOwnChatMessage(m);
        const gifOnly = isGifOnlyMessage(m);
        const cls = [
          'chat-message',
          own ? 'is-own-session' : '',
          m.urgent ? 'is-urgent' : '',
          m.isTask ? `is-task is-task-${m.taskStatus || 'todo'}` : '',
        ].filter(Boolean).join(' ');
        const article = el('article', cls);
        article.dataset.messageId = m.id;
        const head = el('div', 'chat-message-head');
        head.append(el('strong', 'chat-message-sender', m.senderName));
        const rLabel = roleLabel(m.senderRole);
        if (rLabel) head.append(el('span', 'chat-role-pill', rLabel));
        if (m.urgent) head.append(el('span', 'chat-urgent-pill', 'Urgent'));
        if (m.isTask) {
          const aLabel = assigneeLabel(m.assigneeRole);
          if (aLabel) head.append(el('span', `chat-agenda-role-tag is-${m.assigneeRole || 'comptoir'}`, aLabel));
          const stText = m.taskStatus === 'done'
            ? (en ? `Done ✓${m.taskCompletedBy ? ` · ${m.taskCompletedBy}` : ''}` : `Fait ✓${m.taskCompletedBy ? ` · ${m.taskCompletedBy}` : ''}`)
            : (m.taskStatus === 'doing' ? (en ? 'In progress' : 'En cours') : (en ? 'To do' : 'À faire'));
          head.append(el('span', `chat-task-status-pill is-${m.taskStatus || 'todo'}`, stText));
        }
        if (m.dueDate) {
          const isOver = m.dueDate < todayIso && !isAgendaItemDone(m);
          const sh = shiftLabel(m.shiftSlot);
          const dueLbl = `Agenda · ${formatShortAgendaDate(m.dueDate, en)}${sh ? ` (${sh})` : ''}`;
          const dueBtn = el('button', `chat-due-pill chat-agenda-pill${isOver ? ' is-overdue' : ''}`, dueLbl);
          dueBtn.type = 'button';
          dueBtn.title = en ? 'Open team agenda for this date' : 'Ouvrir l’agenda d’équipe pour cette date';
          dueBtn.setAttribute('aria-label', dueLbl);
          dueBtn.addEventListener('click', () => openAgendaOnDate(m.dueDate));
          head.append(dueBtn);
        }
        head.append(el('time', 'chat-message-time small muted', formatMessageTime(m.createdAt)));
        if (m.updatedAt && m.createdAt && m.updatedAt > m.createdAt) {
          head.append(el('span', 'chat-edited-tag small muted', en ? '(edited)' : '(modifié)'));
        }
        article.append(head);
        if (!tab.archived) {
          article.append(buildMessageHoverBar(m, { en, own, gifOnly }));
        }
        if (chatEditMsgId === m.id && own && !tab.archived && !gifOnly) {
          const editForm = el('form', 'chat-msg-edit-form');
          const editEditor = el('div', `chat-msg-edit-input chat-wysiwyg${m.format ? ` ${formatClasses(m.format).join(' ')}` : ''}`.trim());
          editEditor.setAttribute('contenteditable', 'true');
          editEditor.contentEditable = 'true';
          editEditor.setAttribute('role', 'textbox');
          editEditor.setAttribute('aria-multiline', 'true');
          editEditor.setAttribute('aria-label', en ? 'Edit message' : 'Modifier le message');
          editEditor.dataset.placeholder = en ? 'Edit message…' : 'Modifier le message…';
          deserializeMarkupToEditor(editEditor, m.text || '');
          editEditor.classList.toggle('is-empty', isEditorEmpty(editEditor));
          editEditor.addEventListener('keydown', (ev) => {
            if (applyFormattingShortcut(editEditor, ev)) return;
            if (ev.key === 'Escape') {
              ev.preventDefault();
              chatEditMsgId = '';
              render();
            }
          });
          editEditor.addEventListener('input', () => {
            editEditor.classList.toggle('is-empty', isEditorEmpty(editEditor));
          });
          editEditor.addEventListener('paste', (ev) => {
            const plain = ev.clipboardData?.getData?.('text/plain');
            if (typeof plain !== 'string') return;
            ev.preventDefault();
            insertPlainTextIntoEditor(editEditor, plain);
            editEditor.classList.toggle('is-empty', isEditorEmpty(editEditor));
          });
          const editActions = el('div', 'chat-msg-edit-actions');
          const saveBtn = el('button', 'primary compact-btn chat-msg-edit-save', en ? 'Save' : 'Enregistrer');
          saveBtn.type = 'submit';
          const cancelBtn = el('button', 'ghost compact-btn chat-msg-edit-cancel', en ? 'Cancel' : 'Annuler');
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', () => {
            chatEditMsgId = '';
            render();
          });
          editActions.append(saveBtn, cancelBtn);
          editForm.append(editEditor, editActions);
          editForm.addEventListener('submit', (ev) => {
            ev.preventDefault();
            const nextText = serializeEditorToMarkup(editEditor).trim();
            if (!nextText) return;
            chatEditMsgId = '';
            void editChatMessageText(m.id, nextText);
          });
          article.append(editForm);
        } else if (m.text) {
          article.append(buildFormattedMessageNode(document, m.text, m.format));
        }
        if (m.gif && m.gif.url) {
          const gifFigure = el('figure', 'chat-message-gif');
          const gifImg = el('img', 'chat-message-gif-img');
          gifImg.src = m.gif.url;
          gifImg.alt = m.gif.title || 'GIF';
          gifImg.loading = 'lazy';
          gifImg.decoding = 'async';
          gifFigure.append(gifImg);
          article.append(gifFigure);
        }
        if (Array.isArray(m.links) && m.links.length > 0) {
          const linksWrap = el('div', 'chat-message-links');
          for (const link of m.links) {
            linksWrap.append(makeLinkCard(link, { showPinBtn: !tab.archived }));
          }
          article.append(linksWrap);
        }
        if (Array.isArray(m.reactions) && m.reactions.length > 0) {
          const reactRow = el('div', 'chat-reactions-row');
          const actorKey = String(activeVaultActor?.id || activeVaultActor?.name || '').trim().toLowerCase();
          const actorNameLow = String(activeVaultActor?.name || '').trim().toLowerCase();
          for (const entry of m.reactions) {
            if (!entry?.emoji || !Array.isArray(entry.users) || entry.users.length === 0) continue;
            const reactedByMe = Boolean(actorNameLow) && entry.users.some(
              (u) => (u.key && u.key.toLowerCase() === actorKey) || (u.name && u.name.toLowerCase() === actorNameLow),
            );
            const names = entry.users.map((u) => u.name).filter(Boolean).join(', ');
            const pill = el('button', `chat-reaction-pill${reactedByMe ? ' is-mine' : ''}`);
            pill.type = 'button';
            pill.dataset.reactionEmoji = entry.emoji;
            pill.setAttribute('aria-pressed', String(reactedByMe));
            pill.title = names || entry.emoji;
            pill.setAttribute('aria-label', `${entry.emoji} (${entry.users.length})${names ? ` — ${names}` : ''}`);
            pill.disabled = Boolean(tab.archived);
            pill.append(
              el('span', 'chat-reaction-emoji', entry.emoji),
              el('span', 'chat-reaction-count', String(entry.users.length)),
            );
            if (!tab.archived) {
              pill.addEventListener('click', () => { void toggleReaction(m.id, entry.emoji); });
            }
            reactRow.append(pill);
          }
          if (reactRow.childNodes.length > 0) article.append(reactRow);
        }
        if (!tab.archived) {
          if (own && chatConfirmDeleteId === m.id) {
            const confirmRow = el('div', 'chat-msg-delete-confirm');
            confirmRow.append(el('span', 'small', en ? 'Delete this message?' : 'Supprimer ce message ?'));
            const yesBtn = el('button', 'danger compact-btn chat-msg-delete-confirm-yes', en ? 'Delete' : 'Supprimer');
            yesBtn.type = 'button';
            yesBtn.addEventListener('click', () => {
              chatConfirmDeleteId = '';
              void deleteChatMessage(m.id);
            });
            const noBtn = el('button', 'ghost compact-btn chat-msg-delete-confirm-no', en ? 'Cancel' : 'Annuler');
            noBtn.type = 'button';
            noBtn.addEventListener('click', () => {
              chatConfirmDeleteId = '';
              render();
            });
            confirmRow.append(yesBtn, noBtn);
            article.append(confirmRow);
          }

          if (schedulePopoverMsgId === m.id) {
            const schedForm = el('form', 'chat-agenda-move-row');
            const dIn = el('input', 'chat-agenda-date-input');
            dIn.type = 'date';
            dIn.value = m.dueDate || todayIso;
            dIn.setAttribute('aria-label', en ? 'Agenda date' : 'Date agenda');
            const todayQuick = el('button', 'secondary compact-btn', en ? 'Today' : 'Auj.');
            todayQuick.type = 'button';
            todayQuick.addEventListener('click', () => {
              schedulePopoverMsgId = '';
              void updateMessageSchedule(m.id, { dueDate: todayIso });
            });
            const tomQuick = el('button', 'secondary compact-btn', en ? 'Tomorrow' : 'Dem.');
            tomQuick.type = 'button';
            tomQuick.addEventListener('click', () => {
              schedulePopoverMsgId = '';
              void updateMessageSchedule(m.id, { dueDate: shiftIsoDate(todayIso, 1) });
            });
            const okBtn = el('button', 'primary compact-btn', 'OK');
            okBtn.type = 'submit';
            schedForm.append(todayQuick, tomQuick, dIn, okBtn);
            if (m.dueDate) {
              const clearBtn = el('button', 'ghost compact-btn', en ? 'Remove' : 'Retirer');
              clearBtn.type = 'button';
              clearBtn.addEventListener('click', () => {
                schedulePopoverMsgId = '';
                void updateMessageSchedule(m.id, { dueDate: '', shiftSlot: '' });
              });
              schedForm.append(clearBtn);
            }
            schedForm.addEventListener('submit', (ev) => {
              ev.preventDefault();
              if (!isValidIsoDate(dIn.value)) return;
              schedulePopoverMsgId = '';
              void updateMessageSchedule(m.id, { dueDate: dIn.value });
            });
            article.append(schedForm);
          }
        }
        return article;
      });
      const prevScrollTop = messagesList.scrollTop;
      const wasNearBottom = (messagesList.scrollHeight - messagesList.scrollTop - messagesList.clientHeight) <= 96;
      messagesList.replaceChildren(...nodes);
      messagesList.hidden = msgs.length === 0;
      if (msgs.length > 0) {
        if (wasNearBottom) {
          messagesList.scrollTop = messagesList.scrollHeight;
        } else {
          messagesList.scrollTop = prevScrollTop;
        }
      }
      updateScrollBottomButton();
    }
    if (emptyState) {
      emptyState.hidden = msgs.length > 0;
      emptyState.textContent = en ? 'No messages in this tab yet.' : 'Aucun message dans cet onglet pour le moment.';
    }
    if (archivedNotice) archivedNotice.hidden = !tab.archived;
    if (composerForm) composerForm.hidden = Boolean(tab.archived);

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
    const sender = requireSessionActor();
    if (!sender) return;
    const reply = await options.api?.('pharmacy-chat-tab-save', {
      id: tab.id,
      pinnedLink: link,
      pinnedBy: sender.name,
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
    if (!requireSessionActor()) return;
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
    const sender = requireSessionActor();
    if (!sender) return;
    const reply = await options.api?.('pharmacy-chat-message-update', {
      id: msgId,
      taskStatus,
      completedBy: sender.name,
    });
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function updateMessageSchedule(msgId, { dueDate, shiftSlot } = {}) {
    if (!requireSessionActor()) return;
    const payload = { id: msgId, dueDate: dueDate || '' };
    if (shiftSlot !== undefined) payload.shiftSlot = shiftSlot;
    const reply = await options.api?.('pharmacy-chat-message-update', payload);
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function updateAgendaNote(msgId, { text, dueDate, shiftSlot, urgent } = {}) {
    if (!requireSessionActor()) return;
    const payload = {
      id: msgId,
      ...(text !== undefined ? { text } : {}),
      ...(dueDate !== undefined ? { dueDate } : {}),
      ...(shiftSlot !== undefined ? { shiftSlot } : {}),
      ...(urgent !== undefined ? { urgent: Boolean(urgent) } : {}),
    };
    const reply = await options.api?.('pharmacy-chat-message-update', payload);
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function editChatMessageText(msgId, nextText) {
    if (!requireSessionActor()) return;
    const clean = String(nextText ?? '').trim();
    if (!clean) return;
    const reply = await options.api?.('pharmacy-chat-message-update', { id: msgId, text: clean });
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function deleteChatMessage(msgId) {
    if (!requireSessionActor()) return;
    const reply = await options.api?.('pharmacy-chat-message-delete', { id: msgId });
    if (reply?.ok) {
      chatState = reply.chat;
      render();
    }
  }

  async function toggleReaction(msgId, emoji) {
    const sender = requireSessionActor();
    if (!sender) return;
    const reply = await options.api?.('pharmacy-chat-message-react', {
      id: msgId,
      emoji,
      userKey: sender.id || sender.name,
      userName: sender.name,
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
    const sender = requireSessionActor();
    if (!sender) return;
    const input = q('chat-composer-input');
    const textVal = getComposerEditorText();
    if (!textVal && pendingLinks.length === 0 && !pendingGif) {
      setStatus(en ? 'Write a message, add a GIF, or link a record first.' : 'Écrivez un message, ajoutez un GIF ou liez un dossier.');
      input?.focus?.();
      return;
    }
    const sendBtn = q('chat-send-btn');
    if (sendBtn) sendBtn.disabled = true;
    try {
      ensureLocalScope();
      const dueDateVal = composeIsTask && isValidIsoDate(composeDueDate) ? composeDueDate : '';
      const fmt = normalizeFormatClient(composeFormat);
      const hasFormat = fmt.fontSize !== 'md' || fmt.fontFamily !== 'sans' || Boolean(fmt.tone);
      const reply = await options.api?.('pharmacy-chat-message-add', {
        tabId: tab.id,
        senderName: sender.name,
        senderRole: sender.role,
        senderStaffId: sender.id,
        senderSessionId: localSessionId,
        text: textVal,
        ...(hasFormat ? { format: fmt } : {}),
        ...(pendingGif ? { gif: pendingGif } : {}),
        links: pendingLinks,
        isTask: composeIsTask || Boolean(dueDateVal),
        assigneeRole: composeIsTask ? composeAssignee : '',
        dueDate: dueDateVal,
        urgent: composeUrgent,
      });
      if (!reply?.ok) {
        setStatus(en ? 'Unable to send message.' : 'Impossible d’envoyer le message.');
        return;
      }
      chatState = reply.chat;
      if (reply.message?.createdAt) markTabRead(tab.id, reply.message.createdAt);
      clearComposerEditor();
      pendingLinks = [];
      pendingGif = null;
      linkPickerOpen = false;
      emojiPopoverOpen = false;
      gifPopoverOpen = false;
      composeIsTask = false;
      composeUrgent = false;
      composeDueDate = '';
      composeFormat = { fontSize: 'md', fontFamily: 'sans', tone: '' };
      setStatus('');
      render();
      scrollMessagesToBottom();
      input?.focus?.();
    } finally {
      if (sendBtn) sendBtn.disabled = false;
    }
  }

  async function addAgendaItem() {
    const en = isEn();
    const sender = requireSessionActor();
    if (!sender) return;
    const input = q('chat-agenda-input');
    const textVal = input?.value?.trim?.() ?? '';
    if (!textVal && agendaPendingLinks.length === 0) {
      setStatus(en ? 'Write a note or link a record.' : 'Écrivez une note ou liez un dossier.');
      input?.focus?.();
      return;
    }
    const dateVal = q('chat-agenda-date')?.value || agendaSelectedDate;
    if (!isValidIsoDate(dateVal)) {
      setStatus(en ? 'Select a valid date.' : 'Choisissez une date valide.');
      q('chat-agenda-date')?.focus?.();
      return;
    }
    const submitBtn = q('chat-agenda-submit');
    if (submitBtn) submitBtn.disabled = true;
    try {
      ensureLocalScope();
      const targetTab = (chatState.tabs || []).find((t) => t.id === 'lab-general' && !t.archived)
        || filteredTabs()[0]
        || { id: 'lab-general' };
      const reply = await options.api?.('pharmacy-chat-message-add', {
        tabId: targetTab.id,
        senderName: sender.name,
        senderRole: sender.role,
        senderStaffId: sender.id,
        senderSessionId: localSessionId,
        text: textVal,
        links: agendaPendingLinks,
        isTask: true,
        assigneeRole: '',
        dueDate: dateVal,
        shiftSlot: agendaShift,
        urgent: agendaUrgent,
      });
      if (!reply?.ok) {
        setStatus(en ? 'Unable to add note.' : 'Impossible d’ajouter la note.');
        return;
      }
      chatState = reply.chat;
      if (reply.message?.createdAt) markTabRead(targetTab.id, reply.message.createdAt);
      if (input) input.value = '';
      agendaPendingLinks = [];
      linkPickerOpen = false;
      agendaUrgent = false;
      selectAgendaDate(dateVal);
      setStatus('');
      render();
      input?.focus?.();
    } finally {
      if (submitBtn) submitBtn.disabled = false;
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
      const sender = requireSessionActor();
      if (!sender) return;
      const reply = await options.api?.('pharmacy-chat-tab-save', {
        title: titleVal,
        archived: false,
        createdBy: sender.name,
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

    q('chat-restore-inline-btn')?.addEventListener('click', () => {
      void setTabArchived(currentTab());
    });

    const toggleLinkPicker = () => {
      linkPickerOpen = !linkPickerOpen;
      renderLinkPicker();
      if (linkPickerOpen) {
        void refreshLinkOptions();
        q('chat-link-search')?.focus?.();
      }
    };
    q('chat-attach-toggle')?.addEventListener('click', toggleLinkPicker);
    q('chat-agenda-attach')?.addEventListener('click', toggleLinkPicker);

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

    q('chat-sticky-toggle')?.addEventListener('click', () => {
      openStickyDialog();
    });

    q('chat-sticky-cancel')?.addEventListener('click', () => {
      closeStickyDialog();
    });

    q('chat-sticky-dialog')?.addEventListener('click', (ev) => {
      if (ev.target === ev.currentTarget) closeStickyDialog();
    });

    q('chat-sticky-dialog')?.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      closeStickyDialog();
    });

    q('chat-sticky-dialog')?.addEventListener('close', () => {
      stickyDialogOpen = false;
      const si = q('chat-sticky-input');
      if (si) si.value = '';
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
      const sender = requireSessionActor();
      if (!sender) return;
      const reply = await options.api?.('pharmacy-chat-sticky-save', {
        text: textVal,
        color: stickyColor,
        authorName: sender.name,
        authorRole: sender.role,
      });
      if (reply?.ok) {
        chatState = reply.chat;
        closeStickyDialog();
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

    q('chat-composer-due-date')?.addEventListener('change', (ev) => {
      composeDueDate = ev.target?.value || '';
    });

    q('chat-urgent-toggle')?.addEventListener('click', () => {
      composeUrgent = !composeUrgent;
      syncComposerModeUi();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-messages-list')?.addEventListener('scroll', () => {
      updateScrollBottomButton();
    });

    q('chat-scroll-bottom-btn')?.addEventListener('click', () => {
      scrollMessagesToBottom({ smooth: true });
    });

    for (const btn of container.querySelectorAll('.chat-fmt-btn')) {
      btn.addEventListener('mousedown', (ev) => {
        // Keep the contenteditable selection while clicking toolbar buttons.
        ev.preventDefault();
      });
      btn.addEventListener('click', () => {
        const input = q('chat-composer-input');
        applyWysiwygCommand(input, btn.dataset.fmtCmd || '');
        input?.focus?.();
      });
    }

    q('chat-fmt-size')?.addEventListener('change', (ev) => {
      composeFormat = { ...composeFormat, fontSize: ev.target?.value || 'md' };
      syncComposerFormatUi();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-fmt-family')?.addEventListener('change', (ev) => {
      composeFormat = { ...composeFormat, fontFamily: ev.target?.value || 'sans' };
      syncComposerFormatUi();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-fmt-tone')?.addEventListener('change', (ev) => {
      composeFormat = { ...composeFormat, tone: ev.target?.value || '' };
      syncComposerFormatUi();
      q('chat-composer-input')?.focus?.();
    });

    q('chat-emoji-toggle')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const opening = !(emojiPopoverOpen && emojiTarget.mode === 'composer');
      gifPopoverOpen = false;
      emojiTarget = { mode: 'composer', msgId: '' };
      emojiPopoverOpen = opening;
      renderGifPopover();
      renderEmojiPopover();
      if (opening) q('chat-emoji-search')?.focus?.();
    });

    q('chat-emoji-close')?.addEventListener('click', () => {
      emojiPopoverOpen = false;
      renderEmojiPopover();
    });

    q('chat-emoji-search')?.addEventListener('input', (ev) => {
      emojiSearch = ev.target?.value ?? '';
      renderEmojiPopover();
    });

    q('chat-emoji-popover')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        emojiPopoverOpen = false;
        renderEmojiPopover();
        q('chat-composer-input')?.focus?.();
      }
    });

    for (const cBtn of container.querySelectorAll('.chat-emoji-cat-btn')) {
      cBtn.addEventListener('click', () => {
        emojiCategory = cBtn.dataset.emojiCat || 'pharmacy';
        emojiSearch = '';
        const sIn = q('chat-emoji-search');
        if (sIn) sIn.value = '';
        renderEmojiPopover();
      });
    }

    q('chat-gif-toggle')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const opening = !gifPopoverOpen;
      emojiPopoverOpen = false;
      gifPopoverOpen = opening;
      renderEmojiPopover();
      renderGifPopover();
      if (opening) {
        q('chat-gif-search')?.focus?.();
        if (gifState === 'idle') void fetchGifs(gifSearch);
      }
    });

    q('chat-gif-close')?.addEventListener('click', () => {
      gifPopoverOpen = false;
      renderGifPopover();
    });

    q('chat-gif-search')?.addEventListener('input', (ev) => {
      gifSearch = ev.target?.value ?? '';
      if (gifDebounceTimer) clearTimeout(gifDebounceTimer);
      gifDebounceTimer = setTimeout(() => {
        void fetchGifs(gifSearch);
      }, 280);
    });

    q('chat-gif-popover')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        gifPopoverOpen = false;
        renderGifPopover();
        q('chat-composer-input')?.focus?.();
        return;
      }
      if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(ev.key)) {
        const tiles = Array.from(q('chat-gif-body')?.querySelectorAll?.('.chat-gif-tile') ?? []);
        if (!tiles.length) return;
        const activeIdx = tiles.indexOf(document.activeElement);
        if (document.activeElement === q('chat-gif-search') && ev.key === 'ArrowDown') {
          ev.preventDefault();
          tiles[0]?.focus?.();
          return;
        }
        if (activeIdx >= 0) {
          ev.preventDefault();
          const cols = 3;
          let nextIdx = activeIdx;
          if (ev.key === 'ArrowRight') nextIdx = Math.min(tiles.length - 1, activeIdx + 1);
          else if (ev.key === 'ArrowLeft') nextIdx = Math.max(0, activeIdx - 1);
          else if (ev.key === 'ArrowDown') nextIdx = Math.min(tiles.length - 1, activeIdx + cols);
          else if (ev.key === 'ArrowUp') nextIdx = activeIdx - cols;
          if (nextIdx < 0) q('chat-gif-search')?.focus?.();
          else tiles[nextIdx]?.focus?.();
        }
      }
    });

    document.addEventListener('click', (ev) => {
      if (contextMenuEl && !contextMenuEl.contains(ev.target)) closeMessageContextMenu();
      if (threadContextMenuEl && !threadContextMenuEl.contains(ev.target)) closeThreadContextMenu();
      if (!emojiPopoverOpen && !gifPopoverOpen) return;
      const target = ev.target;
      if (emojiPopoverOpen) {
        const pop = q('chat-emoji-popover');
        const toggle = q('chat-emoji-toggle');
        if (pop && !pop.contains(target) && toggle !== target && !toggle?.contains?.(target)) {
          emojiPopoverOpen = false;
          renderEmojiPopover();
        }
      }
      if (gifPopoverOpen) {
        const pop = q('chat-gif-popover');
        const toggle = q('chat-gif-toggle');
        if (pop && !pop.contains(target) && toggle !== target && !toggle?.contains?.(target)) {
          gifPopoverOpen = false;
          renderGifPopover();
        }
      }
    });

    q('chat-messages-list')?.addEventListener('contextmenu', (ev) => {
      const article = ev.target?.closest?.('.chat-message');
      if (!article) return;
      if (ev.target?.closest?.('input, textarea, select, [contenteditable="true"], .chat-msg-edit-form, .chat-agenda-move-row')) return;
      const msgId = article.dataset.messageId || '';
      const msg = (chatState.messages || []).find((item) => item.id === msgId);
      const tab = currentTab();
      if (!msg || !tab || tab.archived) return;
      ev.preventDefault();
      closeMediaPopovers();
      openMessageContextMenu(msg, ev.clientX, ev.clientY, {
        own: isOwnChatMessage(msg),
        gifOnly: isGifOnlyMessage(msg),
      });
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      if (contextMenuEl) {
        ev.preventDefault();
        closeMessageContextMenu();
      }
      if (threadContextMenuEl) {
        ev.preventDefault();
        closeThreadContextMenu();
      }
    });
    document.addEventListener('scroll', (ev) => {
      if (threadContextMenuEl && !threadContextMenuEl.contains?.(ev.target)) closeThreadContextMenu();
      if (!contextMenuEl) return;
      if (contextMenuEl.contains?.(ev.target)) return;
      closeMessageContextMenu();
    }, true);
    window.addEventListener('resize', () => {
      if (contextMenuEl) closeMessageContextMenu();
      if (threadContextMenuEl) closeThreadContextMenu();
    }, { passive: true });

    const composerEditor = q('chat-composer-input');
    composerEditor?.addEventListener('keydown', (ev) => {
      if (ev.isComposing) return;
      if (applyFormattingShortcut(ev.currentTarget, ev)) return;
      if (ev.key === 'Escape' && (emojiPopoverOpen || gifPopoverOpen)) {
        ev.preventDefault();
        closeMediaPopovers();
        return;
      }
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        void sendMessage();
      }
    });
    composerEditor?.addEventListener('input', () => {
      syncComposerPlaceholder();
    });
    composerEditor?.addEventListener('paste', (ev) => {
      const plain = ev.clipboardData?.getData?.('text/plain');
      if (typeof plain !== 'string') return;
      ev.preventDefault();
      insertPlainTextAtComposerCursor(ev.currentTarget, plain);
    });
    composerEditor?.addEventListener('keyup', () => syncFormatToolbarState());
    composerEditor?.addEventListener('mouseup', () => syncFormatToolbarState());
    composerEditor?.addEventListener('focus', () => syncFormatToolbarState());
    container.addEventListener('focusin', (ev) => {
      if (ev.target?.classList?.contains?.('chat-msg-edit-input')) syncFormatToolbarState();
    });
    document.addEventListener('selectionchange', () => {
      syncFormatToolbarState();
    });

    q('chat-composer-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void sendMessage();
    });

    // ---- Agenda events ----
    q('chat-agenda-today-btn')?.addEventListener('click', () => {
      selectAgendaDate(localIsoDate());
      if (agendaView === 'list') agendaView = 'day';
      applyStaticLang();
      renderAgendaView();
    });

    for (const btn of container.querySelectorAll('.chat-agenda-view-btn')) {
      btn.addEventListener('click', () => {
        const nextView = btn.dataset.agendaView;
        if (['day', 'week', 'month', 'list'].includes(nextView)) {
          agendaView = nextView;
          renderAgendaView();
        }
      });
    }

    q('chat-agenda-search')?.addEventListener('input', (ev) => {
      agendaQuery = ev.target?.value ?? '';
      renderAgendaView();
    });

    q('chat-agenda-search-clear')?.addEventListener('click', () => {
      agendaQuery = '';
      const sIn = q('chat-agenda-search');
      if (sIn) sIn.value = '';
      renderAgendaView();
      sIn?.focus?.();
    });

    q('chat-agenda-cal-prev')?.addEventListener('click', () => {
      agendaCalMonth -= 1;
      if (agendaCalMonth < 0) {
        agendaCalMonth = 11;
        agendaCalYear -= 1;
      }
      renderAgendaView();
    });

    q('chat-agenda-cal-next')?.addEventListener('click', () => {
      agendaCalMonth += 1;
      if (agendaCalMonth > 11) {
        agendaCalMonth = 0;
        agendaCalYear += 1;
      }
      renderAgendaView();
    });

    q('chat-agenda-prev-step')?.addEventListener('click', () => {
      if (agendaView === 'month') {
        agendaCalMonth -= 1;
        if (agendaCalMonth < 0) { agendaCalMonth = 11; agendaCalYear -= 1; }
      } else {
        selectAgendaDate(shiftIsoDate(agendaSelectedDate, agendaView === 'week' ? -7 : -1));
      }
      applyStaticLang();
      renderAgendaView();
    });

    q('chat-agenda-next-step')?.addEventListener('click', () => {
      if (agendaView === 'month') {
        agendaCalMonth += 1;
        if (agendaCalMonth > 11) { agendaCalMonth = 0; agendaCalYear += 1; }
      } else {
        selectAgendaDate(shiftIsoDate(agendaSelectedDate, agendaView === 'week' ? 7 : 1));
      }
      applyStaticLang();
      renderAgendaView();
    });

    q('chat-agenda-overdue-move-all')?.addEventListener('click', async () => {
      if (!requireSessionActor()) return;
      const todayIso = localIsoDate();
      const summary = summarizeAgendaByDate(chatState.messages, {
        archivedTabIds: archivedTabIdSet(),
        todayIso,
      });
      for (const item of summary.overdue) {
        const reply = await options.api?.('pharmacy-chat-message-update', {
          id: item.id,
          dueDate: todayIso,
        });
        if (reply?.ok) chatState = reply.chat;
      }
      selectAgendaDate(todayIso);
      render();
    });

    q('chat-agenda-print-btn')?.addEventListener('click', () => {
      container.dataset.printAgenda = 'true';
      try {
        window.print?.();
      } finally {
        setTimeout(() => { delete container.dataset.printAgenda; }, 400);
      }
    });

    q('chat-agenda-urgent-filter')?.addEventListener('click', () => {
      agendaUrgentOnly = !agendaUrgentOnly;
      renderAgendaView();
    });

    q('chat-agenda-date')?.addEventListener('change', (ev) => {
      const val = ev.target?.value || '';
      if (isValidIsoDate(val)) {
        selectAgendaDate(val);
        applyStaticLang();
        renderAgendaView();
      }
    });

    q('chat-agenda-shift')?.addEventListener('change', (ev) => {
      agendaShift = ev.target?.value || '';
    });

    q('chat-agenda-urgent')?.addEventListener('click', () => {
      agendaUrgent = !agendaUrgent;
      syncComposerModeUi();
      q('chat-agenda-input')?.focus?.();
    });

    q('chat-agenda-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void addAgendaItem();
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
    if (markReadIfVisible && options.isVisible?.() && workspaceMode === 'chat') {
      const tab = currentTab();
      if (tab && !tab.archived) markTabRead(tab.id);
    }
    render();
  }

  async function activate(mode = '') {
    ensureLocalScope();
    if (mode === 'chat' || mode === 'agenda') {
      workspaceMode = mode;
      linkPickerOpen = false;
      schedulePopoverMsgId = '';
      agendaEditMsgId = '';
      agendaConfirmDeleteId = '';
    }
    await refresh({ markReadIfVisible: true });
    if (workspaceMode === 'chat') scrollMessagesToBottom();
    if (linkPickerOpen) void refreshLinkOptions();
  }

  function syncStaffActor(actor) {
    activeVaultActor = actor ?? null;
    if (activeVaultActor?.name) setStatus('');
    applyStaticLang();
    renderSenders();
  }

  async function composeForRecord(link, { isTask = true, assigneeRole = 'comptoir', urgent = false, text = '', dueDate = '' } = {}) {
    if (isValidIsoDate(dueDate)) {
      await activate('agenda');
      selectAgendaDate(dueDate);
      if (link && link.kind && link.recordId) {
        const k = linkKey(link);
        if (!agendaPendingLinks.some((p) => linkKey(p) === k)) {
          agendaPendingLinks = [...agendaPendingLinks.slice(0, 4), link];
        }
      }
      agendaUrgent = Boolean(urgent);
      render();
      const input = q('chat-agenda-input');
      if (input) {
        if (text && !input.value.trim()) input.value = text;
        input.focus?.();
      }
      return;
    }
    await activate('chat');
    tabFilter = 'active';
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
      if (text && isEditorEmpty(input)) setComposerEditorText(text);
      input.focus?.();
    }
    scrollMessagesToBottom();
  }

  function reset() {
    loadSeq += 1;
    chatState = { tabs: [], messages: [], stickies: [], updatedAt: 0 };
    staffRoster = [];
    activeVaultActor = null;
    workspaceMode = 'chat';
    pendingLinks = [];
    agendaPendingLinks = [];
    linkPickerOpen = false;
    linkSearch = '';
    linkCategory = 'all';
    linkOptions = { consultations: [], followups: [], vaccinations: [] };
    renameOpen = false;
    newTabOpen = false;
    stickyDialogOpen = false;
    stickyColor = 'amber';
    composeIsTask = false;
    composeUrgent = false;
    composeAssignee = 'comptoir';
    composeDueDate = '';
    composeFormat = { fontSize: 'md', fontFamily: 'sans', tone: '' };
    pendingGif = null;
    emojiPopoverOpen = false;
    emojiCategory = 'pharmacy';
    emojiSearch = '';
    emojiTarget = { mode: 'composer', msgId: '' };
    gifPopoverOpen = false;
    gifSearch = '';
    gifItems = [];
    gifLoading = false;
    gifState = 'idle';
    gifProvider = '';
    if (gifDebounceTimer) {
      clearTimeout(gifDebounceTimer);
      gifDebounceTimer = null;
    }
    schedulePopoverMsgId = '';
    chatEditMsgId = '';
    chatConfirmDeleteId = '';
    closeMessageContextMenu();
    closeThreadContextMenu();
    closeStickyDialog();
    agendaEditMsgId = '';
    agendaConfirmDeleteId = '';
    agendaView = 'day';
    agendaUrgentOnly = false;
    agendaQuery = '';
    agendaShift = '';
    agendaUrgent = false;
    selectAgendaDate(localIsoDate());
    tabFilter = 'active';
    activeTabId = 'lab-general';
    scopePrefix = '';
    localSessionId = '';
    readCursors = {};
    clearComposerEditor();
    const agIn = q('chat-agenda-input');
    if (agIn) agIn.value = '';
    const agSearch = q('chat-agenda-search');
    if (agSearch) agSearch.value = '';
    setStatus('');
    render();
  }

  buildSkeleton();
  bindViewportSync();
  window.addEventListener('pharmasoins:langchange', () => {
    render();
  });

  return { activate, refresh, syncStaffActor, reset, composeForRecord, openAgendaOnDate, getUnreadSummary: computeUnread };
}
