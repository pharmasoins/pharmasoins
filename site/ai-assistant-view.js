// Clean, modern AI chat workspace ("Assistant IA") built specifically for Quebec pharmacists.
// Zero innerHTML, zero inline style mutations, 100% Trusted Types & strict CSP compliant.
// Privacy & Quebec compliance invariants preserved under the hood:
// - Client-side reversible Zero-PHI pseudonymization before any outbound call (Loi 25 art. 17 / LRSSS art. 78).
// - Local-first file upload & RAG indexed inside <pharmacy-folder>/ai-rag/ (or IndexedDB fallback) with Zero-PHI scrubbing.
// - Mandatory explicit pharmacist confirmation card before ANY vault mutation (Loi 25 art. 12.1 + OPQ).

import { createVaultPrivacySession } from './ai-assistant-privacy.js';
import {
  ingestLocalRagFile,
  loadRagIndex,
  removeLocalRagDoc,
  retrieveRagContext,
} from './ai-assistant-rag.js';
import {
  buildAssistantSystemPrompt,
  buildOfflineAssistantReply,
  executeApprovedActions,
  parseAndValidateActionPlan,
  resolveAssistantAutoRoute,
} from './ai-assistant-tools.js';
import {
  aggregateUsage,
  appendUsageEvent,
  formatCadAmount,
  formatTokensCompact,
  loadUsageEvents,
  renderUsageAnalyticsPanel,
} from './ai-assistant-usage.js';

const CQL_MODELS = Object.freeze([
  {
    id: 'auto',
    short: 'Auto',
    frTitle: 'Auto',
    enTitle: 'Auto',
    frSub: 'Choix automatique',
    enSub: 'Automatic selection',
  },
  {
    id: 'Digby-Dart-1',
    short: 'Digby-Dart-1',
    frTitle: 'Rapide',
    enTitle: 'Fast',
    frSub: 'Digby-Dart-1',
    enSub: 'Digby-Dart-1',
  },
  {
    id: 'DeepSeek-V4.1-Flash-1214',
    short: 'DeepSeek-V4.1',
    frTitle: 'Approfondi',
    enTitle: 'Deep',
    frSub: 'DeepSeek-V4.1-Flash-1214',
    enSub: 'DeepSeek-V4.1-Flash-1214',
  },
]);

const CQL_THINKING_LEVELS = Object.freeze([
  { id: 'off', fr: 'Instantané', en: 'Instant', shortFr: 'Instantané', shortEn: 'Instant' },
  { id: 'low', fr: 'Rapide', en: 'Fast', shortFr: 'Rapide', shortEn: 'Fast' },
  { id: 'high', fr: 'Approfondi', en: 'Deep', shortFr: 'Approfondi', shortEn: 'Deep' },
  { id: 'xhigh', fr: 'Maximum', en: 'Maximum', shortFr: 'Maximum', shortEn: 'Maximum' },
]);

const LOCAL_THINKING_LEVELS = Object.freeze([
  { id: 'precise', temp: 0.1, fr: 'Précis (0,1)', en: 'Precise (0.1)', shortFr: 'Précis', shortEn: 'Precise' },
  { id: 'balanced', temp: 0.4, fr: 'Équilibré (0,4)', en: 'Balanced (0.4)', shortFr: 'Équilibré', shortEn: 'Balanced' },
  { id: 'creative', temp: 0.7, fr: 'Détaillé (0,7)', en: 'Detailed (0.7)', shortFr: 'Détaillé', shortEn: 'Detailed' },
]);

const STARTER_PROMPTS = Object.freeze([
  {
    id: 'followups-summary',
    frTitle: 'Suivis en retard & aujourd’hui',
    enTitle: 'Overdue & today’s follow-ups',
    frPrompt: 'Résume mes suivis en retard et ceux prévus aujourd’hui, classés par priorité clinique.',
    enPrompt: 'Summarize my overdue follow-ups and those due today, ranked by clinical priority.',
  },
  {
    id: 'followups-cleanup',
    frTitle: 'Reporter les suivis en retard',
    enTitle: 'Reschedule overdue follow-ups',
    frPrompt: 'Prépare un plan pour reporter tous mes suivis en retard à demain afin que je puisse les approuver d’un coup.',
    enPrompt: 'Prepare a plan to reschedule all my overdue follow-ups to tomorrow so I can approve them in one click.',
  },
  {
    id: 'urgent-cases',
    frTitle: 'Triage consultations urgentes',
    enTitle: 'Urgent consultations triage',
    frPrompt: 'Résume les consultations en attente (en commençant par les urgentes) et indique les éléments manquants à vérifier.',
    enPrompt: 'Summarize open consultations (starting with urgent ones) and list key missing details to check.',
  },
  {
    id: 'clinical-qa',
    frTitle: 'Question clinique (INESSS / PL 67)',
    enTitle: 'Clinical Q&A (INESSS / Bill 67)',
    frPrompt: 'Quels sont les critères et ajustements clés (PL 67 / INESSS) pour une cystite simple chez la femme adulte avec allergie aux sulfamides ?',
    enPrompt: 'What are the key Quebec criteria and adjustments (Bill 67 / INESSS) for uncomplicated cystitis in an adult female with sulfa allergy?',
  },
]);

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function makeIcon(paths, { size = 16, className = 'assistant-icon' } = {}) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  if (className) svg.setAttribute('class', className);
  for (const d of (Array.isArray(paths) ? paths : [paths])) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

const ICONS = {
  sidebar: () => makeIcon(['M4 6h16', 'M4 12h16', 'M4 18h16'], { size: 16 }),
  plus: () => makeIcon(['M12 5v14', 'M5 12h14'], { size: 16 }),
  send: () => makeIcon(['M12 19V5', 'M5 12l7-7 7 7'], { size: 16 }),
  stop: () => makeIcon(['M6 6h12v12H6z'], { size: 14 }),
  copy: () => makeIcon(['M9 9h10v10H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'], { size: 14 }),
  check: () => makeIcon(['M20 6L9 17l-5-5'], { size: 14 }),
  edit: () => makeIcon(['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'], { size: 14 }),
  refresh: () => makeIcon(['M21 12a9 9 0 1 1-3-6.7L21 8', 'M21 3v5h-5'], { size: 14 }),
  branch: () => makeIcon(['M6 3v12', 'M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M18 9a9 9 0 0 1-9 9'], { size: 14 }),
  info: () => makeIcon(['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 16v-4', 'M12 8h.01'], { size: 14 }),
  trash: () => makeIcon(['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6'], { size: 15 }),
  gear: () => makeIcon(['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'], { size: 15 }),
  link: () => makeIcon(['M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71'], { size: 14 }),
  chevUp: () => makeIcon(['M18 15l-6-6-6 6'], { size: 13 }),
  chevRight: () => makeIcon(['M9 18l6-6-6-6'], { size: 13 }),
  doc: () => makeIcon(['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6'], { size: 13 }),
  chart: () => makeIcon(['M4 19h16', 'M7 15v-4', 'M12 15V7', 'M17 15v-6'], { size: 14 }),
};

function isEn() {
  return String(document.documentElement?.lang || 'fr').toLowerCase().startsWith('en');
}

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function buildSmartFallbackTitle(prompt, en) {
  const low = String(prompt || '').toLowerCase();
  if (/(?:report|d[eé]plac|reschedul|nettoy|clean)/i.test(low) && /(?:suivi|follow-?up|retard|overdue)/i.test(low)) {
    return en ? 'Reschedule overdue follow-ups' : 'Report des suivis en retard';
  }
  if (/(?:suivi|follow-?up)/i.test(low) && /(?:retard|overdue|aujourd|today)/i.test(low)) {
    return en ? 'Overdue & today’s follow-ups' : 'Suivis en retard et du jour';
  }
  if (/(?:consultation|triage|urgent)/i.test(low)) {
    return en ? 'Urgent consultations triage' : 'Triage consultations urgentes';
  }
  if (/(?:vaccin|shingrix|grippe|piq)/i.test(low)) {
    return en ? 'Vaccination clinic summary' : 'Résumé clinique vaccination';
  }
  if (/(?:cystite|uti|urinaire)/i.test(low)) {
    return en ? 'Uncomplicated cystitis criteria' : 'Critères cystite simple (PL 67)';
  }
  if (/(?:apixaban|warfarine|rni|inr|anticoag)/i.test(low)) {
    return en ? 'Anticoagulation dosing check' : 'Vérification anticoagulation';
  }
  const cleaned = String(prompt || '')
    .replace(/^(?:peux-tu|pouvez-vous|s['’]il vous pla[iî]t|merci de|fais-moi|donne-moi|pr[eé]pare|can you|please|give me|summarize)\s+/i, '')
    .replace(/[?!.]+$/g, '')
    .trim();
  const words = cleaned.split(/\s+/).filter(Boolean).slice(0, 6).join(' ');
  const titled = words ? words[0].toUpperCase() + words.slice(1) : (en ? 'Clinical chat' : 'Discussion clinique');
  return titled.slice(0, 48);
}

/**
 * Pure-DOM inline Markdown parser (zero innerHTML). Supports **bold**, *italic*, `code`.
 */
function appendInlineMarkdown(doc, parent, text) {
  const src = String(text ?? '');
  const re = /(\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`)/g;
  let lastIdx = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > lastIdx) {
      parent.append(doc.createTextNode(src.slice(lastIdx, m.index)));
    }
    if (m[2] !== undefined) {
      const s = doc.createElement('strong');
      s.textContent = m[2];
      parent.append(s);
    } else if (m[3] !== undefined) {
      const em = doc.createElement('em');
      em.textContent = m[3];
      parent.append(em);
    } else if (m[4] !== undefined) {
      const c = doc.createElement('code');
      c.className = 'assistant-inline-code';
      c.textContent = m[4];
      parent.append(c);
    }
    lastIdx = re.lastIndex;
  }
  if (lastIdx < src.length) {
    parent.append(doc.createTextNode(src.slice(lastIdx)));
  }
}

/**
 * Pure-DOM block Markdown renderer (headings, lists, tables, blockquotes, code blocks, paragraphs).
 */
export function renderAssistantMarkdown(doc, markdownText) {
  const root = doc.createElement('div');
  root.className = 'assistant-md';
  const lines = String(markdownText ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const pre = doc.createElement('pre');
      pre.className = 'assistant-code-block';
      const code = doc.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.append(code);
      root.append(pre);
      continue;
    }

    const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      const level = Math.min(4, Math.max(3, hMatch[1].length + 1));
      const h = doc.createElement(`h${level}`);
      h.className = 'assistant-md-heading';
      appendInlineMarkdown(doc, h, hMatch[2]);
      root.append(h);
      i += 1;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const bq = doc.createElement('blockquote');
      bq.className = 'assistant-md-quote';
      const qLines = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      const p = doc.createElement('p');
      appendInlineMarkdown(doc, p, qLines.join(' '));
      bq.append(p);
      root.append(bq);
      continue;
    }

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?[\s:-]+\|/.test(lines[i + 1].trim())) {
      const parseCells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const headers = parseCells(lines[i]);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseCells(lines[i]));
        i += 1;
      }
      const wrap = doc.createElement('div');
      wrap.className = 'assistant-table-wrap';
      const tbl = doc.createElement('table');
      tbl.className = 'assistant-md-table';
      const thead = doc.createElement('thead');
      const hr = doc.createElement('tr');
      for (const hText of headers) {
        const th = doc.createElement('th');
        appendInlineMarkdown(doc, th, hText);
        hr.append(th);
      }
      thead.append(hr);
      tbl.append(thead);
      const tbody = doc.createElement('tbody');
      for (const rowCells of bodyRows) {
        const tr = doc.createElement('tr');
        for (let cIdx = 0; cIdx < headers.length; cIdx += 1) {
          const td = doc.createElement('td');
          appendInlineMarkdown(doc, td, rowCells[cIdx] ?? '');
          tr.append(td);
        }
        tbody.append(tr);
      }
      tbl.append(tbody);
      wrap.append(tbl);
      root.append(wrap);
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const ul = doc.createElement('ul');
      ul.className = 'assistant-md-list';
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const li = doc.createElement('li');
        appendInlineMarkdown(doc, li, lines[i].replace(/^\s*[-*•]\s+/, ''));
        ul.append(li);
        i += 1;
      }
      root.append(ul);
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const ol = doc.createElement('ol');
      ol.className = 'assistant-md-list';
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const li = doc.createElement('li');
        appendInlineMarkdown(doc, li, lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        ol.append(li);
        i += 1;
      }
      root.append(ol);
      continue;
    }

    const pLines = [];
    while (
      i < lines.length
      && lines[i].trim()
      && !lines[i].trim().startsWith('```')
      && !/^#{1,4}\s+/.test(lines[i].trim())
      && !lines[i].trim().startsWith('>')
      && !/^\s*[-*•]\s+/.test(lines[i])
      && !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      pLines.push(lines[i].trim());
      i += 1;
    }
    const p = doc.createElement('p');
    appendInlineMarkdown(doc, p, pLines.join(' '));
    root.append(p);
  }

  return root;
}

export function mountAiAssistantView(container, options = {}) {
  const PREFS_KEY = 'pharmasoins:ai-assistant-prefs-v1';

  let sessions = [];
  let activeSessionId = '';
  let sidebarCollapsed = Boolean(globalThis.innerWidth && globalThis.innerWidth <= 860);
  let sessionSearch = '';
  let sessionFilter = 'all'; // 'all' | 'linked' | 'general'
  let renamingSessionId = '';
  let linkPopoverOpen = false;
  let linkSearch = '';
  let modelMenuOpen = false;
  let thinkingSubmenuOpen = false;
  let usageModalOpen = false;
  let usageViewState = { windowKey: '7d', metricTab: 'cost', breakdownTab: 'model', providerFilter: 'all' };
  let editingMsgId = '';
  let openInfoMsgId = '';
  let copiedMsgId = '';
  let copyResetTimer = null;
  let busy = false;
  let activeAbort = null;
  let vaultPrivacySession = null;
  let localModels = [];
  let localProbeStatus = '';
  let ragDocs = [];
  let ragStatusText = '';
  let cqlAccountState = { loading: false, ok: false, balance: null, usage: null, limit: null, currency: 'CAD', checkedAt: 0, error: '' };
  let usageEvents = [];

  let prefs = {
    provider: 'cql', // 'cql' | 'local'
    cqlModel: 'auto',
    cqlVariant: 'low',
    localModel: '',
    localVariant: 'precise',
  };

  function loadPrefs() {
    try {
      const raw = globalThis.localStorage?.getItem(PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.provider === 'cql' || parsed.provider === 'local') prefs.provider = parsed.provider;
          if (CQL_MODELS.some((m) => m.id === parsed.cqlModel)) prefs.cqlModel = parsed.cqlModel;
          if (CQL_THINKING_LEVELS.some((v) => v.id === parsed.cqlVariant)) prefs.cqlVariant = parsed.cqlVariant;
          if (typeof parsed.localModel === 'string') prefs.localModel = parsed.localModel.trim();
          if (LOCAL_THINKING_LEVELS.some((v) => v.id === parsed.localVariant)) prefs.localVariant = parsed.localVariant;
        }
      }
    } catch { /* ignore */ }
    const byok = options.getByokConfig?.();
    if (byok?.localEnabled && !byok?.cqlEnabled && !hasExplicitPrefs()) {
      prefs.provider = 'local';
    }
    if (!prefs.localModel && byok?.localModel) {
      prefs.localModel = byok.localModel;
    }
  }

  function hasExplicitPrefs() {
    try {
      return Boolean(globalThis.localStorage?.getItem(PREFS_KEY));
    } catch {
      return false;
    }
  }

  function savePrefs() {
    try {
      globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch { /* ignore */ }
  }

  function loadUsageStats() {
    usageEvents = loadUsageEvents(globalThis.localStorage);
  }

  function recordLocalUsage({
    sessionId = '',
    provider = 'cql',
    model = '',
    variant = '',
    promptTokens = 0,
    cachedTokens = 0,
    completionTokens = 0,
    redactions = 0,
    latencyMs = 0,
  } = {}) {
    const res = appendUsageEvent({
      sessionId,
      provider,
      model,
      variant,
      promptTokens,
      cachedTokens,
      completionTokens,
      redactions,
      latencyMs,
    }, globalThis.localStorage);
    usageEvents = res.events;
    renderUsageWidget();
    if (usageModalOpen) renderUsageOverlay();
  }

  function createSession({ title = '', linkedRecord = null, branchedFrom = '', messages = [] } = {}) {
    const id = `asst-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const session = {
      id,
      title: title || (isEn() ? 'New conversation' : 'Nouvelle conversation'),
      createdAt: Date.now(),
      linkedRecord,
      branchedFrom,
      autoTitled: Boolean(title),
      manuallyRenamed: false,
      messages: messages.map((m) => ({ ...m })),
    };
    sessions.unshift(session);
    activeSessionId = id;
    return session;
  }

  function currentSession() {
    let s = sessions.find((item) => item.id === activeSessionId);
    if (!s) {
      s = sessions[0] || createSession();
      activeSessionId = s.id;
    }
    return s;
  }

  const q = (id) => container.querySelector(`#${id}`);

  function syncTextareaRows(ta) {
    if (!ta) return;
    const lineCount = String(ta.value || '').split('\n').length;
    const approxWrapped = Math.ceil(String(ta.value || '').length / 72);
    ta.rows = Math.max(1, Math.min(6, Math.max(lineCount, approxWrapped)));
  }

  function buildSkeleton() {
    const en = isEn();
    container.replaceChildren();

    const shell = el('div', 'assistant-shell');
    shell.id = 'assistant-shell';

    // ---- LEFT SIDEBAR ----
    const sidebar = el('aside', 'assistant-sidebar');
    sidebar.id = 'assistant-sidebar';
    sidebar.setAttribute('aria-label', en ? 'Conversations' : 'Discussions');

    const sidebarTop = el('div', 'assistant-sidebar-top');
    const sidebarTopRow = el('div', 'assistant-sidebar-top-row');
    const newChatBtn = el('button', 'primary assistant-new-chat-btn');
    newChatBtn.type = 'button';
    newChatBtn.id = 'assistant-new-chat-btn';
    newChatBtn.append(ICONS.plus(), el('span', '', en ? 'New chat' : 'Nouvelle discussion'));

    const closeSidebarBtn = el('button', 'ghost compact-btn assistant-sidebar-close-btn', '×');
    closeSidebarBtn.type = 'button';
    closeSidebarBtn.id = 'assistant-sidebar-close';
    closeSidebarBtn.title = en ? 'Close sidebar' : 'Fermer le panneau';
    closeSidebarBtn.setAttribute('aria-label', closeSidebarBtn.title);
    sidebarTopRow.append(newChatBtn, closeSidebarBtn);

    const searchInput = el('input', 'assistant-session-search');
    searchInput.type = 'search';
    searchInput.id = 'assistant-session-search';
    searchInput.placeholder = en ? 'Search chats…' : 'Rechercher une discussion…';
    searchInput.setAttribute('aria-label', searchInput.placeholder);
    searchInput.value = sessionSearch;

    const filterBar = el('div', 'assistant-session-filters');
    filterBar.setAttribute('role', 'group');
    filterBar.setAttribute('aria-label', en ? 'Filter sessions' : 'Filtrer les discussions');
    for (const [k, fr, enStr] of [
      ['all', 'Toutes', 'All'],
      ['linked', 'Liées', 'Linked'],
      ['general', 'Générales', 'General'],
    ]) {
      const fBtn = el('button', 'assistant-filter-pill', en ? enStr : fr);
      fBtn.type = 'button';
      fBtn.dataset.sessionFilter = k;
      fBtn.setAttribute('aria-pressed', String(sessionFilter === k));
      filterBar.append(fBtn);
    }
    sidebarTop.append(sidebarTopRow, searchInput, filterBar);

    const sidebarScroll = el('div', 'assistant-sidebar-scroll');
    const sessionsList = el('div', 'assistant-sessions-list');
    sessionsList.id = 'assistant-sessions-list';

    const quickDetails = el('details', 'assistant-quick-details');
    quickDetails.id = 'assistant-quick-details';
    const quickSummary = el('summary', 'assistant-quick-summary small muted', en ? 'Quick prompts' : 'Actions rapides');
    const quickList = el('div', 'assistant-quick-list');
    quickList.id = 'assistant-quick-list';
    quickDetails.append(quickSummary, quickList);

    sidebarScroll.append(sessionsList, quickDetails);

    // Pinned bottom Usage & CQL Account Widget + Gear icon
    const sidebarFooter = el('div', 'assistant-sidebar-footer');
    const usageWidget = el('div', 'assistant-usage-widget');
    usageWidget.id = 'assistant-usage-widget';
    const gearBtn = el('button', 'ghost compact-btn assistant-settings-gear');
    gearBtn.type = 'button';
    gearBtn.id = 'assistant-settings-gear';
    gearBtn.title = en ? 'AI Settings' : 'Paramètres IA';
    gearBtn.setAttribute('aria-label', gearBtn.title);
    gearBtn.append(ICONS.gear());
    sidebarFooter.append(usageWidget, gearBtn);

    sidebar.append(sidebarTop, sidebarScroll, sidebarFooter);

    // ---- MAIN CHAT WORKSPACE ----
    const main = el('div', 'assistant-main');

    // Minimal decluttered top bar
    const topbar = el('div', 'assistant-topbar');
    const topLeft = el('div', 'assistant-topbar-left');

    const toggleSideBtn = el('button', 'ghost compact-btn assistant-icon-btn');
    toggleSideBtn.type = 'button';
    toggleSideBtn.id = 'assistant-sidebar-toggle';
    toggleSideBtn.setAttribute('aria-expanded', String(!sidebarCollapsed));
    toggleSideBtn.setAttribute('aria-controls', 'assistant-sidebar');
    toggleSideBtn.title = en ? 'Toggle sidebar' : 'Afficher / masquer le panneau';
    toggleSideBtn.setAttribute('aria-label', toggleSideBtn.title);
    toggleSideBtn.append(ICONS.sidebar());

    const titleEl = el('h2', 'assistant-session-heading', '');
    titleEl.id = 'assistant-panel-title';

    const linkSlot = el('div', 'assistant-link-slot');
    linkSlot.id = 'assistant-link-slot';

    topLeft.append(toggleSideBtn, titleEl, linkSlot);

    const topRight = el('div', 'assistant-topbar-right');
    const clearBtn = el('button', 'ghost compact-btn assistant-icon-btn');
    clearBtn.type = 'button';
    clearBtn.id = 'assistant-clear-btn';
    clearBtn.title = en ? 'Clear conversation' : 'Effacer la discussion';
    clearBtn.setAttribute('aria-label', clearBtn.title);
    clearBtn.append(ICONS.trash());
    topRight.append(clearBtn);

    // Link patient/consultation popover anchored to topbar
    const linkPopover = el('div', 'assistant-link-popover');
    linkPopover.id = 'assistant-link-popover';
    linkPopover.hidden = true;

    topbar.append(topLeft, topRight, linkPopover);

    // Messages stream
    const messagesStage = el('div', 'assistant-messages-stage');
    const messagesList = el('div', 'assistant-messages');
    messagesList.id = 'assistant-messages';
    messagesList.setAttribute('role', 'log');
    messagesList.setAttribute('aria-live', 'polite');

    const scrollBtn = el('button', 'secondary compact-btn assistant-scroll-bottom-btn', en ? '↓ Bottom' : '↓ Bas');
    scrollBtn.type = 'button';
    scrollBtn.id = 'assistant-scroll-bottom-btn';
    scrollBtn.hidden = true;
    messagesStage.append(messagesList, scrollBtn);

    // Modern Composer Dock (clean, zero bottom disclaimer)
    const dock = el('div', 'assistant-composer-dock');
    const form = el('form', 'assistant-composer-form');
    form.id = 'assistant-composer-form';

    const ragChipsBar = el('div', 'assistant-rag-chips');
    ragChipsBar.id = 'assistant-rag-chips';
    ragChipsBar.hidden = true;

    const composerBox = el('div', 'assistant-composer-box');

    const textarea = el('textarea', 'assistant-composer-input');
    textarea.id = 'assistant-composer-input';
    textarea.rows = 1;
    textarea.maxLength = 4000;
    textarea.placeholder = en
      ? 'Ask a clinical question, summarize follow-ups, or attach a local PDF/document…'
      : 'Posez une question clinique, résumez des suivis ou joignez un document local…';

    const composerBar = el('div', 'assistant-composer-bar');

    // Left: circular + upload button for local RAG
    const barLeft = el('div', 'assistant-composer-bar-left');
    const fileInput = el('input', 'visually-hidden');
    fileInput.type = 'file';
    fileInput.id = 'assistant-file-input';
    fileInput.multiple = true;
    fileInput.accept = '.pdf,.txt,.md,.docx,.csv,.json,image/*';

    const uploadBtn = el('button', 'assistant-upload-btn', '+');
    uploadBtn.type = 'button';
    uploadBtn.id = 'assistant-upload-btn';
    uploadBtn.title = en ? 'Attach local files for RAG (PDF, DOCX, TXT, CSV, images)' : 'Joindre des fichiers locaux pour RAG (PDF, DOCX, TXT, CSV, images)';
    uploadBtn.setAttribute('aria-label', uploadBtn.title);

    const ragStatus = el('span', 'small muted assistant-rag-status', '');
    ragStatus.id = 'assistant-rag-status';
    barLeft.append(fileInput, uploadBtn, ragChipsBar, ragStatus);

    // Right: compact Model & Thinking drop-up pill + Send/Stop button
    const barRight = el('div', 'assistant-composer-bar-right');

    const modelWrap = el('div', 'assistant-model-dropup-wrap');
    const modelPill = el('button', 'assistant-model-pill');
    modelPill.type = 'button';
    modelPill.id = 'assistant-model-pill';
    modelPill.setAttribute('aria-haspopup', 'menu');
    modelPill.setAttribute('aria-expanded', 'false');

    const modelPopover = el('div', 'assistant-model-popover');
    modelPopover.id = 'assistant-model-popover';
    modelPopover.setAttribute('role', 'menu');
    modelPopover.hidden = true;

    modelWrap.append(modelPopover, modelPill);

    const sendBtn = el('button', 'primary assistant-send-btn');
    sendBtn.type = 'submit';
    sendBtn.id = 'assistant-send-btn';
    sendBtn.title = en ? 'Send (Enter)' : 'Envoyer (Entrée)';
    sendBtn.setAttribute('aria-label', sendBtn.title);
    sendBtn.append(ICONS.send());

    const stopBtn = el('button', 'secondary assistant-stop-btn');
    stopBtn.type = 'button';
    stopBtn.id = 'assistant-stop-btn';
    stopBtn.hidden = true;
    stopBtn.title = en ? 'Stop generating' : 'Arrêter la génération';
    stopBtn.setAttribute('aria-label', stopBtn.title);
    stopBtn.append(ICONS.stop(), el('span', '', en ? 'Stop' : 'Arrêter'));

    barRight.append(modelWrap, sendBtn, stopBtn);
    composerBar.append(barLeft, barRight);
    composerBox.append(textarea, composerBar);
    form.append(composerBox);
    dock.append(form);

    // Dedicated in-tab Usage & Quotas Analytics overlay (T3-inspired)
    const usageHost = el('div', 'assistant-usage-overlay');
    usageHost.id = 'assistant-usage-overlay';
    usageHost.hidden = true;

    main.append(topbar, messagesStage, dock, usageHost);
    shell.append(sidebar, main);
    container.append(shell);

    bindEvents();
  }

  async function refreshVaultContext() {
    const data = await options.getVaultSnapshot?.();
    vaultPrivacySession = createVaultPrivacySession({
      cases: data?.cases ?? [],
      followUps: data?.followUps ?? [],
      vaccinations: data?.vaccinations ?? null,
      chat: data?.chat ?? null,
      todayIso: localTodayIso(),
    });
    renderTopbar();
    if (linkPopoverOpen) renderLinkPopover();
  }

  async function refreshRagDocs() {
    const dirHandle = options.getVaultDirectoryHandle?.() ?? null;
    const vaultId = options.getVaultId?.() || 'default';
    ragDocs = await loadRagIndex({ directoryHandle: dirHandle, vaultId });
    renderRagChips();
  }

  async function refreshCqlAccount({ force = false } = {}) {
    const byok = options.getByokConfig?.();
    if (!byok?.cqlEnabled || !byok?.cqlApiKey) {
      cqlAccountState = { loading: false, ok: false, balance: null, usage: null, limit: null, currency: 'CAD', checkedAt: 0, error: '' };
      renderUsageWidget();
      if (usageModalOpen) renderUsageOverlay();
      return;
    }
    if (!force && cqlAccountState.checkedAt && Date.now() - cqlAccountState.checkedAt < 60_000) {
      renderUsageWidget();
      return;
    }
    cqlAccountState = { ...cqlAccountState, loading: true };
    renderUsageWidget();
    if (usageModalOpen) renderUsageOverlay();
    const res = await options.fetchCqlAccountStatus?.(byok);
    cqlAccountState = {
      loading: false,
      ok: Boolean(res?.ok),
      balance: res?.balance ?? null,
      usage: res?.usage ?? null,
      limit: res?.limit ?? null,
      currency: res?.currency || 'CAD',
      checkedAt: Date.now(),
      error: res?.ok ? '' : (res?.code || 'unavailable'),
    };
    renderUsageWidget();
    if (usageModalOpen) renderUsageOverlay();
  }

  async function probeLocalModels() {
    const en = isEn();
    const byok = options.getByokConfig?.();
    const endpoint = String(byok?.localEndpoint || 'http://localhost:11434/v1').replace(/\/+$/, '');
    localProbeStatus = en ? 'Checking…' : 'Vérification…';
    if (modelMenuOpen) renderModelPopover();
    try {
      const headers = {};
      if (byok?.localApiKey) headers.Authorization = `Bearer ${byok.localApiKey}`;
      const res = await fetch(`${endpoint}/models`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json().catch(() => null);
      const list = Array.isArray(json?.data) ? json.data : (Array.isArray(json?.models) ? json.models : []);
      const ids = [...new Set(list.map((m) => (typeof m === 'string' ? m : (m?.id || m?.name || m?.model || ''))).filter(Boolean))];
      localModels = ids;
      if (ids.length > 0 && (!prefs.localModel || !ids.includes(prefs.localModel))) {
        prefs.localModel = ids[0];
        savePrefs();
      }
      localProbeStatus = ids.length
        ? (en ? `${ids.length} model(s)` : `${ids.length} modèle(s)`)
        : (en ? 'No models found' : 'Aucun modèle');
    } catch {
      localProbeStatus = en ? 'Unreachable' : 'Inaccessible';
    }
    renderModelPill();
    if (modelMenuOpen) renderModelPopover();
    renderUsageWidget();
  }

  function activeModelShortLabel() {
    if (prefs.provider === 'local') {
      return prefs.localModel || (isEn() ? 'Local model' : 'Modèle local');
    }
    const found = CQL_MODELS.find((m) => m.id === prefs.cqlModel);
    return found ? found.short : prefs.cqlModel;
  }

  function activeThinkingShortLabel() {
    const en = isEn();
    if (prefs.provider === 'local') {
      const found = LOCAL_THINKING_LEVELS.find((v) => v.id === prefs.localVariant);
      return found ? (en ? found.shortEn : found.shortFr) : (en ? 'Precise' : 'Précis');
    }
    const found = CQL_THINKING_LEVELS.find((v) => v.id === prefs.cqlVariant);
    return found ? (en ? found.shortEn : found.shortFr) : (en ? 'Fast' : 'Rapide');
  }

  function renderModelPill() {
    const pill = q('assistant-model-pill');
    if (!pill) return;
    pill.setAttribute('aria-expanded', String(modelMenuOpen));
    const isAuto = prefs.provider === 'cql' && prefs.cqlModel === 'auto';
    const children = [el('span', 'assistant-model-pill-name', activeModelShortLabel())];
    if (!isAuto) {
      children.push(el('span', 'assistant-model-pill-effort', activeThinkingShortLabel()));
    }
    children.push(ICONS.chevUp());
    pill.replaceChildren(...children);
  }

  function renderModelPopover() {
    const pop = q('assistant-model-popover');
    if (!pop) return;
    pop.hidden = !modelMenuOpen;
    if (!modelMenuOpen) return;
    const en = isEn();

    const frag = [];
    const headerRow = el('div', 'assistant-menu-head');
    headerRow.append(
      el('span', 'small muted', en ? 'Models' : 'Modèles'),
    );
    frag.push(headerRow);

    if (prefs.provider === 'cql') {
      for (const m of CQL_MODELS) {
        const active = prefs.cqlModel === m.id;
        const item = el('button', `assistant-menu-item${active ? ' is-active' : ''}`);
        item.type = 'button';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', String(active));
        item.dataset.modelId = m.id;
        const body = el('span', 'assistant-menu-item-body');
        body.append(
          el('strong', 'assistant-menu-item-title', en ? m.enTitle : m.frTitle),
          el('span', 'assistant-menu-item-sub small muted', en ? m.enSub : m.frSub),
        );
        const tick = el('span', 'assistant-menu-check', active ? '✓' : '');
        item.append(body, tick);
        item.addEventListener('click', () => {
          prefs.cqlModel = m.id;
          savePrefs();
          modelMenuOpen = false;
          thinkingSubmenuOpen = false;
          renderModelPill();
          renderModelPopover();
        });
        frag.push(item);
      }
    } else {
      const byok = options.getByokConfig?.();
      const combined = [...new Set([
        ...localModels,
        ...(prefs.localModel ? [prefs.localModel] : []),
        ...(byok?.localModel ? [byok.localModel] : []),
      ])];
      if (!combined.length) {
        frag.push(el('p', 'small muted assistant-menu-empty', localProbeStatus || (en ? 'No local model detected.' : 'Aucun modèle local détecté.')));
      } else {
        for (const id of combined) {
          const active = prefs.localModel === id;
          const item = el('button', `assistant-menu-item${active ? ' is-active' : ''}`);
          item.type = 'button';
          item.setAttribute('role', 'menuitemradio');
          item.setAttribute('aria-checked', String(active));
          item.dataset.modelId = id;
          const body = el('span', 'assistant-menu-item-body');
          body.append(
            el('strong', 'assistant-menu-item-title', id),
            el('span', 'assistant-menu-item-sub small muted', en ? 'Local workstation / LAN' : 'Poste local / réseau interne'),
          );
          item.append(body, el('span', 'assistant-menu-check', active ? '✓' : ''));
          item.addEventListener('click', () => {
            prefs.localModel = id;
            savePrefs();
            modelMenuOpen = false;
            thinkingSubmenuOpen = false;
            renderModelPill();
            renderModelPopover();
          });
          frag.push(item);
        }
      }
      const detectBtn = el('button', 'assistant-menu-row-btn small');
      detectBtn.type = 'button';
      detectBtn.append(ICONS.refresh(), el('span', '', en ? 'Detect local models' : 'Détecter les modèles locaux'));
      detectBtn.addEventListener('click', () => { void probeLocalModels(); });
      frag.push(detectBtn);
    }

    frag.push(el('div', 'assistant-menu-divider'));

    // Thinking level submenu row (hidden in Auto mode, which picks effort automatically)
    const isCqlAuto = prefs.provider === 'cql' && prefs.cqlModel === 'auto';
    if (!isCqlAuto) {
      const thinkRow = el('button', `assistant-menu-row-btn${thinkingSubmenuOpen ? ' is-open' : ''}`);
      thinkRow.type = 'button';
      thinkRow.id = 'assistant-thinking-trigger';
      thinkRow.setAttribute('aria-expanded', String(thinkingSubmenuOpen));
      const currentThinkObj = prefs.provider === 'cql'
        ? CQL_THINKING_LEVELS.find((v) => v.id === prefs.cqlVariant)
        : LOCAL_THINKING_LEVELS.find((v) => v.id === prefs.localVariant);
      const thinkLeft = el('span', 'assistant-menu-row-label', en ? 'Thinking level' : 'Niveau de réflexion');
      const thinkRight = el('span', 'assistant-menu-row-meta small muted');
      thinkRight.append(el('span', '', currentThinkObj ? (en ? currentThinkObj.shortEn : currentThinkObj.shortFr) : ''), ICONS.chevRight());
      thinkRow.append(thinkLeft, thinkRight);
      thinkRow.addEventListener('click', (ev) => {
        ev.stopPropagation();
        thinkingSubmenuOpen = !thinkingSubmenuOpen;
        renderModelPopover();
      });
      frag.push(thinkRow);

      if (thinkingSubmenuOpen) {
        const sub = el('div', 'assistant-thinking-submenu');
        sub.id = 'assistant-thinking-submenu';
        const levels = prefs.provider === 'cql' ? CQL_THINKING_LEVELS : LOCAL_THINKING_LEVELS;
        const curVal = prefs.provider === 'cql' ? prefs.cqlVariant : prefs.localVariant;
        for (const lvl of levels) {
          const active = curVal === lvl.id;
          const opt = el('button', `assistant-submenu-item${active ? ' is-active' : ''}`);
          opt.type = 'button';
          opt.dataset.thinkingId = lvl.id;
          opt.append(el('span', '', en ? lvl.en : lvl.fr), el('span', 'assistant-menu-check', active ? '✓' : ''));
          opt.addEventListener('click', () => {
            if (prefs.provider === 'cql') prefs.cqlVariant = lvl.id;
            else prefs.localVariant = lvl.id;
            savePrefs();
            thinkingSubmenuOpen = false;
            modelMenuOpen = false;
            renderModelPill();
            renderModelPopover();
          });
          sub.append(opt);
        }
        frag.push(sub);
      }

      frag.push(el('div', 'assistant-menu-divider'));
    }

    // Tucked provider switcher row
    const switchProvBtn = el('button', 'assistant-menu-row-btn small');
    switchProvBtn.type = 'button';
    switchProvBtn.id = 'assistant-switch-provider-btn';
    const nextProvLabel = prefs.provider === 'cql'
      ? (en ? 'Local server' : 'Serveur local')
      : 'CQL Canada';
    switchProvBtn.append(el('span', '', nextProvLabel));
    switchProvBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      prefs.provider = prefs.provider === 'cql' ? 'local' : 'cql';
      thinkingSubmenuOpen = false;
      savePrefs();
      renderModelPill();
      renderModelPopover();
      renderUsageWidget();
      if (prefs.provider === 'local' && localModels.length === 0) {
        void probeLocalModels();
      }
    });
    frag.push(switchProvBtn);

    pop.replaceChildren(...frag);
  }

  function renderTopbar() {
    const en = isEn();
    const session = currentSession();
    const titleEl = q('assistant-panel-title');
    if (titleEl) titleEl.textContent = session.title;

    const slot = q('assistant-link-slot');
    if (!slot) return;
    slot.replaceChildren();

    if (session.linkedRecord) {
      const rec = session.linkedRecord;
      const pill = el('div', 'assistant-linked-pill');
      pill.id = 'assistant-linked-pill';
      const openBtn = el('button', 'assistant-linked-pill-open');
      openBtn.type = 'button';
      openBtn.title = en ? 'Open linked record' : 'Ouvrir le dossier lié';
      openBtn.append(
        ICONS.link(),
        el('span', 'assistant-linked-pill-text', `${rec.kind === 'consultation' ? (en ? 'Case' : 'Consultation') : 'Patient'} · ${rec.label}`),
      );
      openBtn.addEventListener('click', () => {
        if (rec.kind === 'consultation' && rec.id) {
          void options.onOpenLinkedRecord?.({ kind: 'consultation', recordId: rec.id, label: rec.label });
        } else {
          linkPopoverOpen = !linkPopoverOpen;
          renderLinkPopover();
        }
      });
      const unlinkBtn = el('button', 'ghost compact-btn assistant-linked-pill-rm', '×');
      unlinkBtn.type = 'button';
      unlinkBtn.title = en ? 'Unlink dossier' : 'Délier le dossier';
      unlinkBtn.setAttribute('aria-label', unlinkBtn.title);
      unlinkBtn.addEventListener('click', () => {
        session.linkedRecord = null;
        renderTopbar();
        renderSidebar();
      });
      pill.append(openBtn, unlinkBtn);
      slot.append(pill);
    } else {
      const btn = el('button', 'ghost compact-btn assistant-link-trigger');
      btn.type = 'button';
      btn.id = 'assistant-link-trigger';
      btn.setAttribute('aria-expanded', String(linkPopoverOpen));
      btn.append(ICONS.link(), el('span', '', en ? 'Link patient / case' : 'Lier dossier'));
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        linkPopoverOpen = !linkPopoverOpen;
        renderLinkPopover();
      });
      slot.append(btn);
    }
  }

  function renderLinkPopover() {
    const pop = q('assistant-link-popover');
    if (!pop) return;
    pop.hidden = !linkPopoverOpen;
    if (!linkPopoverOpen) return;
    const en = isEn();
    const session = currentSession();
    const { patients = [], consultations = [] } = vaultPrivacySession?.listLinkableRecords?.() ?? {};

    const wrap = [];
    const head = el('div', 'assistant-link-pop-head');
    const search = el('input', 'assistant-link-pop-search');
    search.type = 'search';
    search.id = 'assistant-link-search';
    search.placeholder = en ? 'Filter patients or consultations…' : 'Filtrer patients ou consultations…';
    search.value = linkSearch;
    search.addEventListener('input', () => {
      linkSearch = search.value;
      renderLinkPopoverList(listEl, patients, consultations, session);
    });
    const closeBtn = el('button', 'ghost compact-btn', '×');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      linkPopoverOpen = false;
      renderLinkPopover();
    });
    head.append(search, closeBtn);
    wrap.push(head);

    const listEl = el('div', 'assistant-link-pop-list');
    renderLinkPopoverList(listEl, patients, consultations, session);
    wrap.push(listEl);

    pop.replaceChildren(...wrap);
    search.focus();
  }

  function renderLinkPopoverList(listEl, patients, consultations, session) {
    const en = isEn();
    const needle = linkSearch.trim().toLowerCase();
    const matches = (item) => !needle || `${item.label} ${item.meta} ${item.alias}`.toLowerCase().includes(needle);
    const items = [];

    const filteredCases = consultations.filter(matches).slice(0, 12);
    const filteredPatients = patients.filter(matches).slice(0, 12);

    if (filteredCases.length) {
      items.push(el('div', 'assistant-link-pop-group small muted', 'Consultations'));
      for (const c of filteredCases) {
        const b = el('button', 'assistant-link-pop-item');
        b.type = 'button';
        b.append(
          el('span', 'assistant-link-pop-title', c.label),
          el('span', 'assistant-link-pop-meta', c.meta || (en ? 'Consultation' : 'Consultation')),
        );
        b.addEventListener('click', () => {
          session.linkedRecord = { kind: 'consultation', id: c.id, alias: c.alias, patientAlias: c.patientAlias, label: c.label };
          linkPopoverOpen = false;
          linkSearch = '';
          renderLinkPopover();
          renderTopbar();
          renderSidebar();
        });
        items.push(b);
      }
    }
    if (filteredPatients.length) {
      items.push(el('div', 'assistant-link-pop-group small muted', 'Patients'));
      for (const p of filteredPatients) {
        const b = el('button', 'assistant-link-pop-item');
        b.type = 'button';
        b.append(
          el('span', 'assistant-link-pop-title', p.label),
          el('span', 'assistant-link-pop-meta', p.meta || (en ? 'Patient file' : 'Dossier patient')),
        );
        b.addEventListener('click', () => {
          session.linkedRecord = { kind: 'patient', id: p.id, alias: p.alias, label: p.label };
          linkPopoverOpen = false;
          linkSearch = '';
          renderLinkPopover();
          renderTopbar();
          renderSidebar();
        });
        items.push(b);
      }
    }
    if (!items.length) {
      items.push(el('p', 'small muted assistant-menu-empty', en ? 'No matching patient or consultation.' : 'Aucun patient ou dossier correspondant.'));
    }
    listEl.replaceChildren(...items);
  }

  function renderRagChips() {
    const bar = q('assistant-rag-chips');
    const status = q('assistant-rag-status');
    if (status) status.textContent = ragStatusText;
    if (!bar) return;
    if (!ragDocs.length) {
      bar.hidden = true;
      bar.replaceChildren();
      return;
    }
    const en = isEn();
    bar.hidden = false;
    const chips = ragDocs.map((doc) => {
      const chip = el('span', `assistant-rag-chip${doc.active === false ? ' is-inactive' : ''}`);
      chip.dataset.ragDocId = doc.id;
      const meta = doc.chunkCount > 0
        ? (en ? `${doc.chunkCount} chunks` : `${doc.chunkCount} extraits`)
        : (doc.kind === 'image' ? (en ? 'image' : 'image') : 'doc');
      const isInactive = doc.active === false;
      const toggleBtn = el('button', 'assistant-rag-chip-main');
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-pressed', String(!isInactive));
      toggleBtn.title = isInactive
        ? (en ? 'Excluded (not read by AI) · Click to re-enable' : 'Exclu (non lu par l’IA) · Cliquer pour réactiver')
        : (en ? 'Included in next message · Click to exclude' : 'Inclus dans le prochain message · Cliquer pour exclure');
      toggleBtn.append(
        ICONS.doc(),
        el('span', 'assistant-rag-chip-name', doc.name),
        el('span', 'assistant-rag-chip-meta', meta),
      );
      toggleBtn.addEventListener('click', () => {
        doc.active = doc.active === false;
        renderRagChips();
      });

      const rm = el('button', 'assistant-rag-chip-rm', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', en ? `Remove ${doc.name}` : `Retirer ${doc.name}`);
      rm.addEventListener('click', async () => {
        const dirHandle = options.getVaultDirectoryHandle?.() ?? null;
        const vaultId = options.getVaultId?.() || 'default';
        ragDocs = await removeLocalRagDoc(doc.id, { directoryHandle: dirHandle, vaultId, existingDocs: ragDocs });
        renderRagChips();
      });
      chip.append(toggleBtn, rm);
      return chip;
    });
    bar.replaceChildren(...chips);
  }

  function renderUsageOverlay() {
    const host = q('assistant-usage-overlay');
    if (!host) return;
    host.hidden = !usageModalOpen;
    if (!usageModalOpen) {
      host.replaceChildren();
      return;
    }
    renderUsageAnalyticsPanel(host, {
      events: usageEvents,
      state: usageViewState,
      cqlAccountState,
      byokConfig: options.getByokConfig?.() ?? {},
      ragDocsCount: ragDocs.length,
      en: isEn(),
      onStateChange: (patch) => {
        usageViewState = { ...usageViewState, ...patch };
        renderUsageOverlay();
      },
      onRefreshCql: () => { void refreshCqlAccount({ force: true }); },
      onOpenSettings: () => { options.onOpenAiSettings?.(); },
      onClose: () => {
        usageModalOpen = false;
        renderUsageOverlay();
        renderUsageWidget();
      },
    });
  }

  function renderUsageWidget() {
    const host = q('assistant-usage-widget');
    if (!host) return;
    const en = isEn();
    const byok = options.getByokConfig?.();
    const isLocal = prefs.provider === 'local';
    const hasCqlByok = Boolean(byok?.cqlEnabled && byok?.cqlApiKey);
    const agg30 = aggregateUsage(usageEvents, { windowKey: '30d' });

    const providerStatus = isLocal
      ? (en ? 'Local LLM' : 'Serveur local')
      : (hasCqlByok ? 'CQL BYOK (CA)' : 'CQL Canada');

    const openBtn = el('button', 'assistant-usage-main');
    openBtn.type = 'button';
    openBtn.id = 'assistant-usage-open-btn';
    openBtn.title = en ? 'Open AI Usage & Quotas' : 'Ouvrir les statistiques et quotas IA';
    openBtn.setAttribute('aria-expanded', String(usageModalOpen));
    openBtn.addEventListener('click', () => {
      usageModalOpen = !usageModalOpen;
      if (usageModalOpen && globalThis.innerWidth && globalThis.innerWidth <= 860) {
        sidebarCollapsed = true;
        renderSidebar();
      }
      renderUsageOverlay();
      renderUsageWidget();
      if (usageModalOpen) void refreshCqlAccount();
    });

    const topLine = el('div', 'assistant-usage-top');
    topLine.append(
      el('span', `assistant-usage-dot is-${isLocal ? 'local' : (hasCqlByok ? 'byok' : 'proxy')}`),
      el('strong', 'assistant-usage-provider', providerStatus),
      ICONS.chart(),
    );

    const metricLine = el('div', 'assistant-usage-sub small muted');
    if (!isLocal && hasCqlByok && cqlAccountState.ok && cqlAccountState.balance !== null) {
      metricLine.textContent = `${formatCadAmount(cqlAccountState.balance, { en, compact: true })} · ${formatTokensCompact(agg30.totalTokens)} ${en ? 'tok' : 'jet.'}`;
    } else if (agg30.totalTokens > 0) {
      metricLine.textContent = `${formatTokensCompact(agg30.totalTokens)} ${en ? 'tok' : 'jet.'} · ${formatCadAmount(agg30.totalCostCad, { en, compact: true })}`;
    } else {
      metricLine.textContent = en ? 'Usage & quotas' : 'Statistiques et quotas';
    }

    openBtn.append(topLine, metricLine);
    host.replaceChildren(openBtn);
  }

  function renderSidebar() {
    const en = isEn();
    const shell = q('assistant-shell');
    const toggleBtn = q('assistant-sidebar-toggle');
    if (shell) shell.classList.toggle('is-sidebar-collapsed', sidebarCollapsed);
    if (toggleBtn) toggleBtn.setAttribute('aria-expanded', String(!sidebarCollapsed));

    for (const fBtn of container.querySelectorAll('.assistant-filter-pill')) {
      fBtn.setAttribute('aria-pressed', String(fBtn.dataset.sessionFilter === sessionFilter));
    }

    const needle = sessionSearch.trim().toLowerCase();
    const visibleSessions = sessions.filter((s) => {
      if (sessionFilter === 'linked' && !s.linkedRecord) return false;
      if (sessionFilter === 'general' && s.linkedRecord) return false;
      if (needle) {
        const hay = `${s.title} ${s.linkedRecord?.label || ''}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    const listEl = q('assistant-sessions-list');
    if (listEl) {
      if (!visibleSessions.length) {
        listEl.replaceChildren(el('p', 'small muted assistant-menu-empty', en ? 'No matching chats.' : 'Aucune discussion correspondante.'));
      } else {
        const items = visibleSessions.map((s) => {
          const isActive = s.id === activeSessionId;
          const row = el('div', `assistant-session-item${isActive ? ' is-active' : ''}`);
          row.dataset.sessionId = s.id;

          if (renamingSessionId === s.id) {
            const form = el('form', 'assistant-session-rename-form');
            const inp = el('input', 'assistant-session-rename-input');
            inp.type = 'text';
            inp.value = s.title;
            inp.maxLength = 80;
            inp.setAttribute('aria-label', en ? 'Rename chat' : 'Renommer la discussion');
            inp.addEventListener('keydown', (ev) => {
              if (ev.key === 'Escape') {
                renamingSessionId = '';
                renderSidebar();
              }
            });
            form.addEventListener('submit', (ev) => {
              ev.preventDefault();
              const next = inp.value.trim();
              if (next) {
                s.title = next;
                s.manuallyRenamed = true;
              }
              renamingSessionId = '';
              renderSidebar();
              renderTopbar();
            });
            form.append(inp);
            row.append(form);
            setTimeout(() => inp.focus(), 0);
            return row;
          }

          const btn = el('button', 'assistant-session-btn');
          btn.type = 'button';
          btn.title = s.title;
          const titleSpan = el('span', 'assistant-session-title', s.title);
          btn.append(titleSpan);
          if (s.linkedRecord || s.branchedFrom) {
            const metaRow = el('span', 'assistant-session-badges');
            if (s.linkedRecord) {
              metaRow.append(el('span', 'assistant-session-tag', s.linkedRecord.label));
            }
            if (s.branchedFrom) {
              metaRow.append(el('span', 'assistant-session-branch-tag', en ? 'Branch' : 'Branche'));
            }
            btn.append(metaRow);
          }
          btn.addEventListener('click', () => {
            activeSessionId = s.id;
            editingMsgId = '';
            openInfoMsgId = '';
            if (globalThis.innerWidth && globalThis.innerWidth <= 860) {
              sidebarCollapsed = true;
            }
            renderTopbar();
            renderSidebar();
            renderMessages();
          });

          const actions = el('div', 'assistant-session-actions');
          const renBtn = el('button', 'ghost compact-btn assistant-session-act');
          renBtn.type = 'button';
          renBtn.title = en ? 'Rename' : 'Renommer';
          renBtn.setAttribute('aria-label', renBtn.title);
          renBtn.append(ICONS.edit());
          renBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            renamingSessionId = s.id;
            renderSidebar();
          });

          const delBtn = el('button', 'ghost compact-btn assistant-session-act', '×');
          delBtn.type = 'button';
          delBtn.title = en ? 'Delete' : 'Supprimer';
          delBtn.setAttribute('aria-label', delBtn.title);
          delBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            sessions = sessions.filter((x) => x.id !== s.id);
            if (activeSessionId === s.id) activeSessionId = sessions[0]?.id || '';
            if (!sessions.length) createSession();
            renderTopbar();
            renderSidebar();
            renderMessages();
          });
          actions.append(renBtn, delBtn);
          row.append(btn, actions);
          return row;
        });
        listEl.replaceChildren(...items);
      }
    }

    const quickEl = q('assistant-quick-list');
    if (quickEl) {
      const btns = STARTER_PROMPTS.map((sp) => {
        const btn = el('button', 'assistant-quick-btn', en ? sp.enTitle : sp.frTitle);
        btn.type = 'button';
        btn.addEventListener('click', () => {
          void sendPrompt(en ? sp.enPrompt : sp.frPrompt);
        });
        return btn;
      });
      quickEl.replaceChildren(...btns);
    }
  }

  function buildActionPlanCard(msg) {
    const en = isEn();
    const plan = msg.plan;
    const card = el('div', `assistant-action-card${plan.applied ? ' is-applied' : ''}`);
    card.dataset.planCard = msg.id;

    const head = el('div', 'assistant-action-card-head');
    head.append(
      el('strong', '', en ? 'Proposed actions (approval required)' : 'Plan d’actions proposé (approbation requise)'),
      el('span', 'assistant-law-pill', en ? 'Law 25 art. 12.1' : 'Loi 25 art. 12.1'),
    );
    const summaryP = el('p', 'small muted assistant-action-summary', plan.summary);

    const list = el('div', 'assistant-action-list');
    for (const act of plan.actions) {
      const row = el('div', `assistant-action-item is-${act.status || 'pending'}`);
      const labelEl = el('label', 'assistant-action-check-wrap');
      const cb = el('input', 'assistant-action-checkbox');
      cb.type = 'checkbox';
      cb.checked = act.checked !== false;
      cb.disabled = Boolean(plan.applied || plan.applying || act.status === 'done');
      cb.addEventListener('change', () => {
        act.checked = cb.checked;
        renderMessages();
      });
      const textWrap = el('span', 'assistant-action-item-text');
      textWrap.append(el('strong', 'small', act.label));
      if (act.detail) textWrap.append(el('span', 'small muted', act.detail));
      labelEl.append(cb, textWrap);
      row.append(labelEl);

      const right = el('div', 'assistant-action-item-right');
      if (act.status === 'done') {
        right.append(el('span', 'assistant-action-status is-done', en ? '✓ Applied' : '✓ Appliqué'));
      } else if (act.status === 'error') {
        right.append(el('span', 'assistant-action-status is-error', act.error || (en ? 'Error' : 'Erreur')));
      }
      if (act.link) {
        const openBtn = el('button', 'ghost compact-btn', en ? 'Open →' : 'Ouvrir →');
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => {
          void options.onOpenLinkedRecord?.(act.link);
        });
        right.append(openBtn);
      }
      if (act.openClinicalDoc) {
        const openFormBtn = el('button', 'secondary compact-btn assistant-open-clinical-doc-btn', en ? 'Open form →' : 'Ouvrir le formulaire →');
        openFormBtn.type = 'button';
        openFormBtn.addEventListener('click', () => {
          options.onOpenClinicalDocDraft?.(act.openClinicalDoc);
        });
        right.append(openFormBtn);
      }
      row.append(right);
      list.append(row);
    }

    const foot = el('div', 'assistant-action-card-foot');
    const selectedCount = plan.actions.filter((a) => a.checked !== false && a.status !== 'done').length;
    const actor = options.getActiveStaffActor?.();
    const actorTxt = actor?.name
      ? (en ? `Recorded under: ${actor.name}` : `Enregistré par : ${actor.name}`)
      : (en ? 'Select a user to sign edits' : 'Sélectionnez un utilisateur pour signer');

    if (plan.applied) {
      foot.append(el('span', 'small assistant-action-done-msg', plan.applyMessage || (en ? 'Approved changes applied.' : 'Modifications approuvées appliquées.')));
    } else if (plan.cancelled) {
      foot.append(el('span', 'small muted', en ? 'Cancelled — no changes made.' : 'Annulé — aucune modification effectuée.'));
    } else {
      const applyBtn = el(
        'button',
        'primary compact-btn assistant-apply-btn',
        plan.applying
          ? (en ? 'Applying…' : 'Application…')
          : (en ? `Apply checked (${selectedCount})` : `Appliquer (${selectedCount})`),
      );
      applyBtn.type = 'button';
      applyBtn.disabled = Boolean(plan.applying || selectedCount === 0);
      applyBtn.addEventListener('click', () => { void applyPlan(msg); });

      const cancelBtn = el('button', 'ghost compact-btn assistant-cancel-plan-btn', en ? 'Cancel' : 'Annuler');
      cancelBtn.type = 'button';
      cancelBtn.disabled = Boolean(plan.applying);
      cancelBtn.addEventListener('click', () => {
        plan.cancelled = true;
        renderMessages();
      });

      foot.append(applyBtn, cancelBtn, el('span', 'small muted assistant-action-actor', actorTxt));
    }

    card.append(head, summaryP, list, foot);
    return card;
  }

  async function applyPlan(msg) {
    const plan = msg.plan;
    if (!plan || plan.applied || plan.applying) return;
    const en = isEn();
    const actor = options.getActiveStaffActor?.();
    if (!actor?.name && typeof options.onRequireStaffActor === 'function') {
      const ok = await options.onRequireStaffActor();
      if (!ok) return;
    }
    plan.applying = true;
    renderMessages();
    const execRes = await executeApprovedActions(plan.actions, {
      api: options.api,
      activeActor: options.getActiveStaffActor?.(),
    });
    for (const r of execRes.results) {
      const target = plan.actions.find((a) => a.id === r.id);
      if (target) {
        target.status = r.ok ? 'done' : 'error';
        target.error = r.error || '';
        if (r.openClinicalDoc) target.openClinicalDoc = r.openClinicalDoc;
      }
    }
    const firstOpenDoc = execRes.results.find((r) => r.ok && r.openClinicalDoc)?.openClinicalDoc || null;
    plan.applying = false;
    plan.applied = execRes.appliedCount > 0 && execRes.failedCount === 0;
    plan.applyMessage = en
      ? `${execRes.appliedCount} action(s) applied${execRes.failedCount ? `, ${execRes.failedCount} failed` : ''}.`
      : `${execRes.appliedCount} action(s) appliquée(s)${execRes.failedCount ? `, ${execRes.failedCount} échec(s)` : ''}.`;
    await options.onVaultMutated?.(execRes.touchedPanels);
    await refreshVaultContext();
    renderMessages();
    if (firstOpenDoc) options.onOpenClinicalDocDraft?.(firstOpenDoc);
  }

  async function copyMessageText(msgId, text) {
    try {
      await navigator.clipboard?.writeText?.(String(text || ''));
    } catch { /* fallback ignored in restricted contexts */ }
    copiedMsgId = msgId;
    if (copyResetTimer) clearTimeout(copyResetTimer);
    renderMessages();
    copyResetTimer = setTimeout(() => {
      copiedMsgId = '';
      renderMessages();
    }, 1500);
  }

  function branchFromMessage(msgIndex) {
    const session = currentSession();
    const slice = session.messages.slice(0, msgIndex + 1).map((m) => ({
      ...m,
      plan: m.plan ? { ...m.plan, actions: m.plan.actions.map((a) => ({ ...a })) } : null,
    }));
    const en = isEn();
    const baseTitle = session.title.replace(/^\(Branche\)\s*|^\(Branch\)\s*/i, '');
    createSession({
      title: `${baseTitle}`,
      linkedRecord: session.linkedRecord ? { ...session.linkedRecord } : null,
      branchedFrom: session.id,
      messages: slice,
    });
    renderTopbar();
    renderSidebar();
    renderMessages();
    options.onStatus?.(en ? 'Branched into a new conversation.' : 'Nouvelle branche créée à partir de cette réponse.');
  }

  async function regenerateAssistantMessage(msgIndex) {
    if (busy) return;
    const session = currentSession();
    // Find the preceding user message
    let userIdx = -1;
    for (let i = msgIndex - 1; i >= 0; i -= 1) {
      if (session.messages[i]?.role === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx < 0) return;
    const userText = session.messages[userIdx].text;
    session.messages = session.messages.slice(0, userIdx);
    await sendPrompt(userText);
  }

  async function saveAndResendUserMessage(msgIndex, nextText) {
    const clean = String(nextText ?? '').trim();
    if (!clean || busy) return;
    const session = currentSession();
    editingMsgId = '';
    session.messages = session.messages.slice(0, msgIndex);
    await sendPrompt(clean);
  }

  function renderMessages() {
    const host = q('assistant-messages');
    if (!host) return;
    const en = isEn();
    const session = currentSession();

    if (!session.messages.length) {
      const welcome = el('div', 'assistant-welcome');
      welcome.append(
        el('h3', 'assistant-welcome-title', en ? 'How can I help your pharmacy today?' : 'Comment puis-je aider votre pharmacie aujourd’hui ?'),
        el('p', 'assistant-welcome-sub muted', en
          ? 'Ask clinical questions, summarize or clean up follow-ups, or drop local PDFs/documents with +.'
          : 'Posez vos questions cliniques, résumez ou nettoyez vos suivis, ou joignez des documents locaux avec +.'),
      );
      if (!hasDirectAssistantProvider()) {
        const notice = el('div', 'assistant-rejected-box');
        notice.id = 'assistant-direct-required-banner';
        notice.setAttribute('role', 'status');
        notice.append(
          el('strong', '', en
            ? 'AI Assistant requires your own direct AI connection (disabled in free Demo mode)'
            : 'L’Assistant IA exige votre propre connexion IA directe (désactivé en mode démo gratuit)'),
          el('p', 'small muted', en
            ? 'To protect patient privacy (Law 25 / LRSSS) and avoid free-relay abuse, AI Assistant never sends data to Pharmasoins servers (api.pharmasoins.ca). Connect your own CQL Canada key (direct.api.cql.ca), a local server (Ollama / LM Studio), or a self-hosted server in Settings.'
            : 'Pour protéger la confidentialité des dossiers (Loi 25 / LRSSS) et éviter toute transmission aux serveurs Pharmasoins, l’Assistant IA n’utilise jamais le relais public (api.pharmasoins.ca). Connectez votre propre clé CQL Canada (direct.api.cql.ca) ou un serveur local (Ollama / LM Studio) dans Paramètres.'),
        );
        if (typeof options.onOpenAiSettings === 'function') {
          const cfgBtn = el('button', 'primary compact-btn', en ? 'Configure my AI (Settings)' : 'Configurer mon IA (Paramètres)');
          cfgBtn.type = 'button';
          cfgBtn.id = 'assistant-open-settings-btn';
          cfgBtn.addEventListener('click', () => { options.onOpenAiSettings?.(); });
          notice.append(cfgBtn);
        }
        welcome.append(notice);
      } else {
        const grid = el('div', 'assistant-welcome-grid');
        for (const sp of STARTER_PROMPTS) {
          const card = el('button', 'assistant-starter-card');
          card.type = 'button';
          card.dataset.starterId = sp.id;
          card.append(
            el('strong', '', en ? sp.enTitle : sp.frTitle),
            el('span', 'small muted', en ? sp.enPrompt : sp.frPrompt),
          );
          card.addEventListener('click', () => {
            void sendPrompt(en ? sp.enPrompt : sp.frPrompt);
          });
          grid.append(card);
        }
        welcome.append(grid);
      }
      host.replaceChildren(welcome);
      syncComposerDirectGate();
      updateScrollBottom();
      return;
    }

    const nodes = session.messages.map((msg, idx) => {
      const art = el('article', `assistant-msg is-${msg.role}`);
      art.dataset.msgId = msg.id;

      if (msg.role === 'user') {
        if (editingMsgId === msg.id) {
          const editForm = el('form', 'assistant-user-edit-form');
          const ta = el('textarea', 'assistant-user-edit-input');
          ta.rows = 3;
          ta.maxLength = 4000;
          ta.value = msg.text;
          ta.setAttribute('aria-label', en ? 'Edit prompt' : 'Modifier le message');
          ta.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape') {
              editingMsgId = '';
              renderMessages();
            }
          });
          const editBtns = el('div', 'assistant-user-edit-actions');
          const saveBtn = el('button', 'primary compact-btn assistant-edit-save-btn', en ? 'Save & send' : 'Enregistrer et envoyer');
          saveBtn.type = 'submit';
          const cancelBtn = el('button', 'ghost compact-btn', en ? 'Cancel' : 'Annuler');
          cancelBtn.type = 'button';
          cancelBtn.addEventListener('click', () => {
            editingMsgId = '';
            renderMessages();
          });
          editBtns.append(cancelBtn, saveBtn);
          editForm.append(ta, editBtns);
          editForm.addEventListener('submit', (ev) => {
            ev.preventDefault();
            void saveAndResendUserMessage(idx, ta.value);
          });
          art.append(editForm);
          setTimeout(() => ta.focus(), 0);
          return art;
        }

        const bubble = el('div', 'assistant-user-bubble');
        if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
          const attRow = el('div', 'assistant-msg-attachments');
          for (const att of msg.attachments) {
            if (!att) continue;
            const pill = el('span', 'assistant-msg-att-pill');
            pill.append(ICONS.doc(), el('span', 'assistant-msg-att-name', att.name || ''));
            attRow.append(pill);
          }
          bubble.append(attRow);
        }
        bubble.append(el('p', 'assistant-user-text', msg.text));
        art.append(bubble);

        const actions = el('div', 'assistant-msg-actions is-user-actions');
        const editBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
        editBtn.type = 'button';
        editBtn.dataset.msgAction = 'edit';
        editBtn.title = en ? 'Edit prompt' : 'Modifier';
        editBtn.setAttribute('aria-label', editBtn.title);
        editBtn.disabled = busy;
        editBtn.append(ICONS.edit());
        editBtn.addEventListener('click', () => {
          editingMsgId = msg.id;
          renderMessages();
        });

        const copyBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
        copyBtn.type = 'button';
        copyBtn.dataset.msgAction = 'copy';
        copyBtn.title = copiedMsgId === msg.id ? (en ? 'Copied' : 'Copié') : (en ? 'Copy' : 'Copier');
        copyBtn.setAttribute('aria-label', copyBtn.title);
        copyBtn.append(copiedMsgId === msg.id ? ICONS.check() : ICONS.copy());
        copyBtn.addEventListener('click', () => { void copyMessageText(msg.id, msg.text); });

        actions.append(editBtn, copyBtn);
        art.append(actions);
        return art;
      }

      // Assistant response — clean, borderless full-width Markdown flow
      if (msg.pending) {
        art.append(el('div', 'assistant-typing', en ? 'Thinking…' : 'Réflexion en cours…'));
        return art;
      }

      if (msg.reasoning) {
        const det = el('details', 'assistant-thinking-details');
        det.append(el('summary', 'small muted', en ? 'Show reasoning' : 'Afficher le raisonnement'));
        const body = el('div', 'assistant-thinking-body small');
        body.textContent = msg.reasoning;
        det.append(body);
        art.append(det);
      }

      art.append(renderAssistantMarkdown(document, msg.text));

      if (Array.isArray(msg.allergyAlerts) && msg.allergyAlerts.length > 0) {
        const alertBox = el('div', 'assistant-allergy-box');
        alertBox.append(el('strong', 'small', en ? 'Local allergy alerts (INESSS 2025)' : 'Alertes allergies locales (INESSS 2025)'));
        const ul = el('ul', 'assistant-md-list');
        for (const a of msg.allergyAlerts) ul.append(el('li', 'small', a.message));
        alertBox.append(ul);
        art.append(alertBox);
      }

      if (Array.isArray(msg.clinicalReferences) && msg.clinicalReferences.length > 0) {
        const refsBox = el('div', 'assistant-refs-box');
        refsBox.append(el('strong', 'small', en ? 'Quebec clinical sources' : 'Sources cliniques Québec'));
        const ul = el('ul', 'assistant-refs-list');
        for (const r of msg.clinicalReferences) {
          const li = el('li', 'small');
          const txt = [r.title, r.source, r.date].filter(Boolean).join(' · ');
          li.textContent = `${txt}${r.verified ? '' : (en ? ' (auto-curated)' : ' (curation auto)')}`;
          ul.append(li);
        }
        refsBox.append(ul);
        art.append(refsBox);
      }

      if (Array.isArray(msg.rejectedActions) && msg.rejectedActions.length > 0) {
        const rej = el('div', 'assistant-rejected-box small');
        rej.append(el('strong', '', en ? 'Blocked by safety policy:' : 'Bloqué par la politique de sécurité :'));
        for (const item of msg.rejectedActions) rej.append(el('div', '', `• ${item.reason}`));
        art.append(rej);
      }

      if (msg.plan) {
        art.append(buildActionPlanCard(msg));
      }

      // Subtle anchored below-message toolbar: Copy, Regenerate, Branch, Info
      const actions = el('div', 'assistant-msg-actions is-assistant-actions');

      const copyBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
      copyBtn.type = 'button';
      copyBtn.dataset.msgAction = 'copy';
      copyBtn.title = copiedMsgId === msg.id ? (en ? 'Copied' : 'Copié') : (en ? 'Copy response' : 'Copier');
      copyBtn.setAttribute('aria-label', copyBtn.title);
      copyBtn.append(copiedMsgId === msg.id ? ICONS.check() : ICONS.copy());
      copyBtn.addEventListener('click', () => { void copyMessageText(msg.id, msg.text); });

      const regenBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
      regenBtn.type = 'button';
      regenBtn.dataset.msgAction = 'regenerate';
      regenBtn.title = en ? 'Regenerate response' : 'Régénérer la réponse';
      regenBtn.setAttribute('aria-label', regenBtn.title);
      regenBtn.disabled = busy;
      regenBtn.append(ICONS.refresh());
      regenBtn.addEventListener('click', () => { void regenerateAssistantMessage(idx); });

      const branchBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
      branchBtn.type = 'button';
      branchBtn.dataset.msgAction = 'branch';
      branchBtn.title = en ? 'Branch into new chat' : 'Créer une branche à partir d’ici';
      branchBtn.setAttribute('aria-label', branchBtn.title);
      branchBtn.append(ICONS.branch());
      branchBtn.addEventListener('click', () => { branchFromMessage(idx); });

      const infoBtn = el('button', 'ghost compact-btn assistant-action-icon-btn');
      infoBtn.type = 'button';
      infoBtn.dataset.msgAction = 'info';
      infoBtn.title = en ? 'Model & privacy details' : 'Détails modèle et confidentialité';
      infoBtn.setAttribute('aria-label', infoBtn.title);
      infoBtn.setAttribute('aria-expanded', String(openInfoMsgId === msg.id));
      infoBtn.append(ICONS.info());
      infoBtn.addEventListener('click', () => {
        openInfoMsgId = openInfoMsgId === msg.id ? '' : msg.id;
        renderMessages();
      });

      actions.append(copyBtn, regenBtn, branchBtn, infoBtn);
      art.append(actions);

      if (openInfoMsgId === msg.id && msg.metaInfo) {
        const infoBox = el('div', 'assistant-msg-info-pop small muted');
        infoBox.textContent = msg.metaInfo;
        art.append(infoBox);
      }

      return art;
    });

    host.replaceChildren(...nodes);
    scrollToBottom();
  }

  function updateScrollBottom() {
    const list = q('assistant-messages');
    const btn = q('assistant-scroll-bottom-btn');
    if (!list || !btn) return;
    const dist = list.scrollHeight - list.scrollTop - list.clientHeight;
    btn.hidden = dist <= 96;
  }

  function scrollToBottom() {
    const list = q('assistant-messages');
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    updateScrollBottom();
  }

  function hasDirectAssistantProvider() {
    const byok = options.getByokConfig?.();
    if (prefs.provider === 'local' && Boolean(prefs.localModel || byok?.localEnabled)) return true;
    if (byok?.cqlEnabled && byok?.cqlApiKey) return true;
    if (options.getSelfHostedConfig?.()) return true;
    return false;
  }

  function syncComposerDirectGate() {
    const directReady = hasDirectAssistantProvider();
    const en = isEn();
    const input = q('assistant-composer-input');
    const sendBtn = q('assistant-send-btn');
    if (input && !busy) {
      input.disabled = !directReady;
      if (!directReady) {
        input.placeholder = en
          ? 'Connect your own CQL Canada key or Local AI in Settings to use AI Assistant…'
          : 'Connectez votre clé CQL Canada ou une IA locale dans Paramètres pour activer l’Assistant IA…';
      } else {
        input.placeholder = en
          ? 'Ask anything about your clinical work or follow-ups…'
          : 'Posez une question clinique ou opérationnelle…';
      }
    }
    if (sendBtn && !busy) {
      sendBtn.disabled = !directReady;
    }
  }

  function setBusyState(nextBusy) {
    busy = nextBusy;
    const directReady = hasDirectAssistantProvider();
    const sendBtn = q('assistant-send-btn');
    const stopBtn = q('assistant-stop-btn');
    const input = q('assistant-composer-input');
    if (sendBtn) {
      sendBtn.hidden = busy;
      sendBtn.disabled = busy || !directReady;
    }
    if (stopBtn) stopBtn.hidden = !busy;
    if (input) input.disabled = busy || !directReady;
  }

  // Zero-Intermediary Invariant: AI Assistant NEVER calls Pharmasoins hosted API (/api/ai/chat).
  // Free demo relay is disabled, and in real-patient mode patient data must never touch api.pharmasoins.ca.
  // Only pharmacy-controlled direct connections are allowed: Local AI (localhost), Mode 2 CQL BYOK
  // (browser -> direct.api.cql.ca), or pharmacy Self-Hosted OpenAI.
  async function callConnectedModel({
    outboundMessages,
    signal,
    latestScrubbedUserText = '',
    hasRagDocs = false,
    hasLinkedRecord = false,
    historyLength = 0,
    language = 'fr',
  }) {
    const byok = options.getByokConfig?.();
    const selfHosted = options.getSelfHostedConfig?.();

    if (prefs.provider === 'local') {
      const localVariant = LOCAL_THINKING_LEVELS.find((v) => v.id === prefs.localVariant) || LOCAL_THINKING_LEVELS[0];
      const targetModel = prefs.localModel || byok?.localModel || '';
      if (!targetModel) {
        return { ok: false, unconfigured: true, fallbackReason: isEn() ? 'No local model selected' : 'Aucun modèle local sélectionné' };
      }
      const res = await options.callLocalByok?.({
        config: { ...(byok || {}), localModel: targetModel },
        messages: outboundMessages,
        model: targetModel,
        temperature: localVariant.temp,
        maxTokens: 4096,
        jsonMode: false,
        signal,
      });
      if (res?.ok) {
        return {
          ok: true,
          text: res.text || '',
          reasoning: res.reasoning || '',
          model: res.model || targetModel,
          variant: localVariant.id,
          providerKey: 'local',
          providerLabel: isEn() ? 'Local server (offline)' : 'Serveur local (hors ligne)',
          promptTokens: res.usage?.prompt_tokens || 0,
          cachedTokens: 0,
          completionTokens: res.usage?.completion_tokens || 0,
          latencyMs: res.latencyMs || 0,
          clinicalReferences: [],
          allergyAlerts: [],
        };
      }
      return {
        ok: false,
        aborted: res?.error === 'ABORTED',
        fallbackReason: res?.message || (isEn() ? 'Local server unavailable' : 'Serveur local indisponible'),
      };
    }

    if (byok?.cqlEnabled && byok?.cqlApiKey) {
      const isAuto = prefs.cqlModel === 'auto';
      const autoRoute = isAuto
        ? resolveAssistantAutoRoute({
          prompt: latestScrubbedUserText,
          hasRagDocs,
          hasLinkedRecord,
          historyLength,
          language,
        })
        : null;
      const requestModel = autoRoute ? autoRoute.model : prefs.cqlModel;
      const requestEffort = autoRoute ? autoRoute.reasoningEffort : prefs.cqlVariant;
      const res = await options.callCqlByok?.({
        config: byok,
        task: 'assistant-chat',
        messages: outboundMessages,
        model: requestModel,
        reasoningEffort: requestEffort,
        temperature: 0.15,
        maxTokens: 4096,
        jsonMode: false,
        signal,
      });
      if (res?.ok) {
        return {
          ok: true,
          text: res.text || '',
          reasoning: '',
          model: res.model || requestModel,
          variant: requestEffort,
          providerKey: 'cql-byok',
          providerLabel: 'CQL BYOK (direct.api.cql.ca · CA-BC ZDR)',
          promptTokens: res.tokenCounts?.promptTokens || res.usage?.prompt_tokens || 0,
          cachedTokens: res.tokenCounts?.cachedTokens || 0,
          completionTokens: res.tokenCounts?.completionTokens || res.usage?.completion_tokens || 0,
          latencyMs: res.latencyMs || 0,
          clinicalReferences: [],
          allergyAlerts: [],
          ...(autoRoute
            ? {
              autoChosen: true,
              autoModel: autoRoute.model,
              autoLabel: language === 'en' ? autoRoute.labelEn : autoRoute.labelFr,
            }
            : {}),
        };
      }
      return {
        ok: false,
        aborted: res?.error === 'ABORTED',
        fallbackReason: res?.message || (isEn() ? 'Direct CQL error' : 'Erreur CQL directe'),
      };
    }

    if (selfHosted && typeof options.callSelfHostedOpenAi === 'function') {
      const res = await options.callSelfHostedOpenAi({
        config: selfHosted,
        messages: outboundMessages,
        temperature: 0.15,
        maxTokens: 4096,
        jsonMode: false,
        signal,
      });
      if (res?.ok) {
        return {
          ok: true,
          text: res.text || res.rawText || '',
          reasoning: '',
          model: res.model || selfHosted.model || 'self-hosted',
          variant: 'default',
          providerKey: 'self-hosted',
          providerLabel: isEn() ? 'Self-hosted server' : 'Serveur auto-hébergé',
          promptTokens: res.usage?.prompt_tokens || 0,
          cachedTokens: 0,
          completionTokens: res.usage?.completion_tokens || 0,
          latencyMs: res.latencyMs || 0,
          clinicalReferences: [],
          allergyAlerts: [],
        };
      }
      return {
        ok: false,
        aborted: res?.error === 'ABORTED',
        fallbackReason: res?.message || (isEn() ? 'Self-hosted server unavailable' : 'Serveur auto-hébergé indisponible'),
      };
    }

    return {
      ok: false,
      unconfigured: true,
      fallbackReason: isEn()
        ? 'AI Assistant requires your own CQL Canada key (direct.api.cql.ca) or Local AI — never routed through Pharmasoins servers.'
        : 'L’Assistant IA exige votre propre clé CQL Canada (direct.api.cql.ca) ou une IA locale — aucun passage par les serveurs Pharmasoins.',
    };
  }

  async function generateSmartSessionTitle(session, scrubbedPrompt, scrubbedReply, language) {
    if (!session || session.manuallyRenamed || session.autoTitled) return;
    session.autoTitled = true;
    const en = language === 'en';
    const sys = en
      ? 'Generate a concise, clear 3-to-6-word title summarizing this pharmacy chat. Output ONLY the title, no quotes, no trailing punctuation, no prefix.'
      : 'Génère un titre clair et concis de 3 à 6 mots résumant cette demande pharmaceutique en français québécois. Réponds UNIQUEMENT par le titre, sans guillemets, sans préfixe ni point final.';
    const snippet = `Question: ${String(scrubbedPrompt || '').slice(0, 320)}\nRésumé réponse: ${String(scrubbedReply || '').slice(0, 260)}`;
    const titleMessages = [
      { role: 'system', content: sys },
      { role: 'user', content: snippet },
    ];
    try {
      const byok = options.getByokConfig?.();
      let rawTitle = '';
      if (prefs.provider === 'local' && (prefs.localModel || byok?.localModel)) {
        const titleModel = prefs.localModel || byok?.localModel;
        const res = await options.callLocalByok?.({
          config: { ...(byok || {}), localModel: titleModel },
          messages: titleMessages,
          model: titleModel,
          temperature: 0.1,
          maxTokens: 32,
          jsonMode: false,
          timeoutMs: 12_000,
        });
        if (res?.ok) {
          rawTitle = res.text || '';
          if (res.usage?.prompt_tokens || res.usage?.completion_tokens) {
            recordLocalUsage({
              sessionId: session.id,
              provider: 'local',
              model: res.model || titleModel,
              variant: 'title',
              promptTokens: res.usage?.prompt_tokens || 0,
              cachedTokens: 0,
              completionTokens: res.usage?.completion_tokens || 0,
              latencyMs: res.latencyMs || 0,
            });
          }
        }
      } else if (byok?.cqlEnabled && byok?.cqlApiKey) {
        const res = await options.callCqlByok?.({
          config: byok,
          task: 'assistant-title',
          messages: titleMessages,
          model: 'Digby-Dart-1',
          reasoningEffort: 'off',
          temperature: 0.1,
          maxTokens: 32,
          jsonMode: false,
          timeoutMs: 12_000,
        });
        if (res?.ok) {
          rawTitle = res.text || '';
          if (res.tokenCounts?.promptTokens || res.tokenCounts?.completionTokens || res.usage?.prompt_tokens) {
            recordLocalUsage({
              sessionId: session.id,
              provider: 'cql-byok',
              model: res.model || 'Digby-Dart-1',
              variant: 'off',
              promptTokens: res.tokenCounts?.promptTokens || res.usage?.prompt_tokens || 0,
              cachedTokens: res.tokenCounts?.cachedTokens || 0,
              completionTokens: res.tokenCounts?.completionTokens || res.usage?.completion_tokens || 0,
              latencyMs: res.latencyMs || 0,
            });
          }
        }
      } else {
        // Zero-Intermediary Invariant: never call Pharmasoins /api/ai/chat for session titles.
        return;
      }

      const cleaned = String(rawTitle || '')
        .split('\n')[0]
        .replace(/^(?:titre|title)\s*[:–-]\s*/i, '')
        .replace(/^["'«»`*#\s]+|["'«»`*#.:;\s]+$/g, '')
        .trim()
        .slice(0, 60);

      if (cleaned.length >= 3 && !session.manuallyRenamed) {
        session.title = vaultPrivacySession
          ? vaultPrivacySession.rehydrateDisplayText(cleaned)
          : cleaned;
        renderTopbar();
        renderSidebar();
      }
    } catch {
      // Keep the smart deterministic fallback title silently.
    }
  }

  async function sendPrompt(rawText) {
    const clean = String(rawText ?? '').trim();
    if (!clean || busy) return;
    const en = isEn();
    if (!hasDirectAssistantProvider()) {
      options.onStatus?.(en
        ? 'AI Assistant requires your own CQL Canada key (direct.api.cql.ca) or Local AI in Settings — disabled in Demo mode.'
        : 'L’Assistant IA exige votre propre clé CQL Canada (direct.api.cql.ca) ou une IA locale dans Paramètres — désactivé en mode démo.');
      renderMessages();
      return;
    }
    const session = currentSession();
    const isFirstTurn = session.messages.length === 0;
    await refreshVaultContext();

    if (isFirstTurn && !session.manuallyRenamed) {
      session.title = buildSmartFallbackTitle(clean, en);
    }

    // Always pseudonymize & scrub prompt + local RAG chunks before any outbound transmission
    const scrub = vaultPrivacySession.scrubPrompt(clean);
    const activeDocs = ragDocs.filter((d) => d && d.active !== false);
    const excludedDocNames = ragDocs
      .filter((d) => d && d.active === false)
      .map((d) => d.name)
      .filter(Boolean);
    const rag = retrieveRagContext(activeDocs, clean, vaultPrivacySession);

    const userMsg = {
      id: `m-u-${Date.now()}`,
      role: 'user',
      text: clean,
      scrubbedText: scrub.text,
      attachments: activeDocs.map((d) => ({ id: d.id, name: d.name, chunkCount: d.chunkCount || 0 })),
      createdAt: Date.now(),
    };
    const pendingMsg = {
      id: `m-a-${Date.now() + 1}`,
      role: 'assistant',
      pending: true,
      text: '',
      createdAt: Date.now(),
    };
    session.messages.push(userMsg, pendingMsg);
    renderTopbar();
    renderSidebar();
    renderMessages();

    const input = q('assistant-composer-input');
    if (input) {
      input.value = '';
      syncTextareaRows(input);
    }

    activeAbort = typeof AbortController === 'function' ? new AbortController() : null;
    setBusyState(true);

    try {
      const language = en ? 'en' : 'fr';
      const systemPrompt = buildAssistantSystemPrompt(vaultPrivacySession, {
        language,
        ragContextBlock: rag.promptBlock,
        excludedDocNames,
        linkedFocus: session.linkedRecord || null,
      });
      const historyTurns = session.messages
        .filter((m) => !m.pending)
        .slice(-12)
        .map((m) => ({
          role: m.role,
          content: m.role === 'user' ? (m.scrubbedText || vaultPrivacySession.scrubPrompt(m.text).text) : (m.scrubbedText || m.text),
        }));
      const outboundMessages = [{ role: 'system', content: systemPrompt }, ...historyTurns];

      const aiRes = await callConnectedModel({
        outboundMessages,
        latestScrubbedUserText: scrub.text,
        hasRagDocs: rag.hits.length > 0,
        hasLinkedRecord: Boolean(session.linkedRecord),
        historyLength: historyTurns.length,
        language,
        signal: activeAbort?.signal,
      });

      let rawReplyText = '';
      let reasoning = '';
      let clinicalReferences = [];
      let allergyAlerts = [];
      let metaInfo = '';
      const totalRedactions = (scrub.redactionCount || 0) + (rag.redactionCount || 0);
      const ragNote = rag.hits.length
        ? (en ? ` · ${rag.hits.length} local RAG excerpt(s)` : ` · ${rag.hits.length} extrait(s) RAG local`)
        : '';

      if (aiRes.ok) {
        rawReplyText = aiRes.text;
        reasoning = aiRes.reasoning || '';
        clinicalReferences = aiRes.clinicalReferences || [];
        allergyAlerts = aiRes.allergyAlerts || [];
        recordLocalUsage({
          sessionId: session.id,
          provider: aiRes.providerKey || (prefs.provider === 'local' ? 'local' : 'cql'),
          model: aiRes.model,
          variant: aiRes.variant,
          promptTokens: aiRes.promptTokens,
          cachedTokens: aiRes.cachedTokens || 0,
          completionTokens: aiRes.completionTokens,
          redactions: totalRedactions,
          latencyMs: aiRes.latencyMs || 0,
        });
        const variantLabel = aiRes.autoChosen
          ? (aiRes.autoLabel || activeThinkingShortLabel())
          : activeThinkingShortLabel();
        const modelLabel = aiRes.autoChosen
          ? (CQL_MODELS.find((m) => m.id === (aiRes.autoModel || aiRes.model))?.short || aiRes.autoModel || aiRes.model)
          : aiRes.model;
        const modelPrefix = aiRes.autoChosen ? `Auto → ${modelLabel}` : modelLabel;
        metaInfo = en
          ? `${modelPrefix} (${variantLabel}) · ${aiRes.providerLabel} · Zero-PHI (${totalRedactions} scrubbed)${ragNote}`
          : `${modelPrefix} (${variantLabel}) · ${aiRes.providerLabel} · Zéro-PHI (${totalRedactions} pseudonymisé(s))${ragNote}`;
      } else if (aiRes.aborted) {
        rawReplyText = en ? '_Generation stopped._' : '_Génération interrompue._';
        metaInfo = en ? 'Stopped by user' : 'Interrompu par l’utilisateur';
      } else {
        const offline = buildOfflineAssistantReply(clean, vaultPrivacySession, {
          language,
          reason: aiRes.fallbackReason,
        });
        rawReplyText = offline.text;
        metaInfo = en
          ? `Local deterministic fallback (${aiRes.fallbackReason || 'offline'})${ragNote}`
          : `Mode local déterministe (${aiRes.fallbackReason || 'hors ligne'})${ragNote}`;
      }

      const { displayMarkdown, plan, rejected } = parseAndValidateActionPlan(
        rawReplyText,
        vaultPrivacySession,
        { language },
      );
      const rehydratedMarkdown = vaultPrivacySession.rehydrateDisplayText(displayMarkdown);

      Object.assign(pendingMsg, {
        pending: false,
        text: rehydratedMarkdown,
        scrubbedText: displayMarkdown,
        reasoning: reasoning ? vaultPrivacySession.rehydrateDisplayText(reasoning) : '',
        metaInfo,
        plan,
        rejectedActions: rejected,
        clinicalReferences,
        allergyAlerts,
        createdAt: Date.now(),
      });

      if (isFirstTurn && aiRes.ok && !session.manuallyRenamed) {
        void generateSmartSessionTitle(session, scrub.text, displayMarkdown, language);
      }
    } finally {
      activeAbort = null;
      setBusyState(false);
      renderMessages();
      q('assistant-composer-input')?.focus?.();
    }
  }

  async function handleFileSelection(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const en = isEn();
    const dirHandle = options.getVaultDirectoryHandle?.() ?? null;
    const vaultId = options.getVaultId?.() || 'default';
    ragStatusText = en ? `Indexing ${files.length} file(s)…` : `Indexation de ${files.length} fichier(s)…`;
    renderRagChips();

    let added = 0;
    for (const file of files) {
      const res = await ingestLocalRagFile(file, {
        directoryHandle: dirHandle,
        vaultId,
        existingDocs: ragDocs,
      });
      if (res.ok) {
        ragDocs = res.docs;
        added += 1;
      }
    }
    ragStatusText = added > 0
      ? (en ? `${added} local RAG file(s) ready` : `${added} document(s) RAG local prêt(s)`)
      : (en ? 'File too large (max 10 MB)' : 'Fichier trop volumineux (max 10 Mo)');
    renderRagChips();
    setTimeout(() => {
      ragStatusText = '';
      renderRagChips();
    }, 3200);
  }

  function bindEvents() {
    q('assistant-sidebar-toggle')?.addEventListener('click', () => {
      sidebarCollapsed = !sidebarCollapsed;
      renderSidebar();
    });

    q('assistant-sidebar-close')?.addEventListener('click', () => {
      sidebarCollapsed = true;
      renderSidebar();
    });

    q('assistant-new-chat-btn')?.addEventListener('click', () => {
      createSession();
      editingMsgId = '';
      openInfoMsgId = '';
      if (globalThis.innerWidth && globalThis.innerWidth <= 860) {
        sidebarCollapsed = true;
      }
      renderTopbar();
      renderSidebar();
      renderMessages();
      q('assistant-composer-input')?.focus?.();
    });

    q('assistant-session-search')?.addEventListener('input', (ev) => {
      sessionSearch = ev.target?.value || '';
      renderSidebar();
    });

    for (const fBtn of container.querySelectorAll('.assistant-filter-pill')) {
      fBtn.addEventListener('click', () => {
        sessionFilter = fBtn.dataset.sessionFilter || 'all';
        renderSidebar();
      });
    }

    q('assistant-settings-gear')?.addEventListener('click', () => {
      options.onOpenAiSettings?.();
    });

    q('assistant-clear-btn')?.addEventListener('click', () => {
      const s = currentSession();
      s.messages = [];
      s.title = isEn() ? 'New conversation' : 'Nouvelle conversation';
      s.autoTitled = false;
      s.manuallyRenamed = false;
      editingMsgId = '';
      openInfoMsgId = '';
      renderTopbar();
      renderSidebar();
      renderMessages();
    });

    q('assistant-upload-btn')?.addEventListener('click', () => {
      q('assistant-file-input')?.click?.();
    });

    q('assistant-file-input')?.addEventListener('change', (ev) => {
      const files = ev.target?.files;
      if (files?.length) void handleFileSelection(files);
      if (ev.target) ev.target.value = '';
    });

    q('assistant-model-pill')?.addEventListener('click', (ev) => {
      ev.stopPropagation();
      modelMenuOpen = !modelMenuOpen;
      if (!modelMenuOpen) thinkingSubmenuOpen = false;
      renderModelPill();
      renderModelPopover();
    });

    q('assistant-messages')?.addEventListener('scroll', () => {
      updateScrollBottom();
    });

    q('assistant-scroll-bottom-btn')?.addEventListener('click', () => {
      scrollToBottom();
    });

    q('assistant-stop-btn')?.addEventListener('click', () => {
      activeAbort?.abort?.();
    });

    const ta = q('assistant-composer-input');
    ta?.addEventListener('input', () => {
      syncTextareaRows(ta);
    });
    ta?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        void sendPrompt(ev.currentTarget.value);
      }
    });

    q('assistant-composer-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void sendPrompt(q('assistant-composer-input')?.value || '');
    });

    document.addEventListener('click', (ev) => {
      const target = ev.target;
      if (modelMenuOpen) {
        const pop = q('assistant-model-popover');
        const pill = q('assistant-model-pill');
        if (pop && !pop.contains(target) && pill !== target && !pill?.contains?.(target)) {
          modelMenuOpen = false;
          thinkingSubmenuOpen = false;
          renderModelPill();
          renderModelPopover();
        }
      }
      if (linkPopoverOpen) {
        const pop = q('assistant-link-popover');
        const slot = q('assistant-link-slot');
        if (pop && !pop.contains(target) && (!slot || !slot.contains(target))) {
          linkPopoverOpen = false;
          renderLinkPopover();
          renderTopbar();
        }
      }
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && (modelMenuOpen || linkPopoverOpen || usageModalOpen)) {
        modelMenuOpen = false;
        thinkingSubmenuOpen = false;
        linkPopoverOpen = false;
        usageModalOpen = false;
        renderModelPill();
        renderModelPopover();
        renderLinkPopover();
        renderUsageOverlay();
        renderTopbar();
      }
    });
  }

  async function activate() {
    await Promise.all([
      refreshVaultContext(),
      refreshRagDocs(),
    ]);
    renderTopbar();
    renderModelPill();
    renderSidebar();
    renderUsageWidget();
    renderMessages();
    syncComposerDirectGate();
    void refreshCqlAccount();
    if (prefs.provider === 'local' && localModels.length === 0) {
      void probeLocalModels();
    }
    q('assistant-composer-input')?.focus?.();
  }

  function reset() {
    activeAbort?.abort?.();
    activeAbort = null;
    busy = false;
    sessions = [];
    activeSessionId = '';
    vaultPrivacySession = null;
    ragDocs = [];
    ragStatusText = '';
    editingMsgId = '';
    openInfoMsgId = '';
    modelMenuOpen = false;
    thinkingSubmenuOpen = false;
    linkPopoverOpen = false;
    usageModalOpen = false;
    createSession();
    renderTopbar();
    renderModelPill();
    renderModelPopover();
    renderRagChips();
    renderSidebar();
    renderUsageWidget();
    renderUsageOverlay();
    renderMessages();
  }

  loadPrefs();
  loadUsageStats();
  createSession();
  buildSkeleton();
  renderTopbar();
  renderModelPill();
  renderSidebar();
  renderUsageWidget();
  renderMessages();

  window.addEventListener('pharmasoins:langchange', () => {
    buildSkeleton();
    renderTopbar();
    renderModelPill();
    renderModelPopover();
    renderRagChips();
    renderSidebar();
    renderUsageWidget();
    if (usageModalOpen) renderUsageOverlay();
    renderMessages();
  });

  return { activate, refresh: refreshVaultContext, reset };
}
