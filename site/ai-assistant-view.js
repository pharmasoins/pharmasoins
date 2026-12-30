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
  isLikelyClinicalQuestion,
  parseAndValidateActionPlan,
} from './ai-assistant-tools.js';

const CQL_MODELS = Object.freeze([
  {
    id: 'Digby-Dart-1',
    short: 'Digby-Dart-1',
    frTitle: 'Rapide',
    enTitle: 'Fast',
    frSub: 'Digby-Dart-1 · Français québécois & triage',
    enSub: 'Digby-Dart-1 · Everyday clinical & ops',
  },
  {
    id: 'DeepSeek-V4.1-Flash-1214',
    short: 'DeepSeek-V4.1',
    frTitle: 'Analyse approfondie',
    enTitle: 'Deep analysis',
    frSub: 'DeepSeek-V4.1-Flash-1214 · Raisonnement complexe',
    enSub: 'DeepSeek-V4.1-Flash-1214 · Complex reasoning',
  },
]);

const CQL_THINKING_LEVELS = Object.freeze([
  { id: 'off', fr: 'Instantané (off)', en: 'Instant (off)', shortFr: 'off', shortEn: 'off' },
  { id: 'low', fr: 'Rapide (low)', en: 'Fast (low)', shortFr: 'low', shortEn: 'low' },
  { id: 'high', fr: 'Approfondi (high)', en: 'Deep (high)', shortFr: 'high', shortEn: 'high' },
  { id: 'xhigh', fr: 'Maximum (xhigh)', en: 'Maximum (xhigh)', shortFr: 'max', shortEn: 'max' },
]);

const LOCAL_THINKING_LEVELS = Object.freeze([
  { id: 'precise', temp: 0.1, fr: 'Précis (0,1)', en: 'Precise (0.1)', shortFr: '0,1', shortEn: '0.1' },
  { id: 'balanced', temp: 0.4, fr: 'Équilibré (0,4)', en: 'Balanced (0.4)', shortFr: '0,4', shortEn: '0.4' },
  { id: 'creative', temp: 0.7, fr: 'Détaillé (0,7)', en: 'Detailed (0.7)', shortFr: '0,7', shortEn: '0.7' },
]);

const MODEL_PRICING_CAD = Object.freeze({
  'Digby-Dart-1': { inPer1M: 0.14, outPer1M: 0.70 },
  'DeepSeek-V4.1-Flash-1214': { inPer1M: 0.40, outPer1M: 1.60 },
});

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
};

function isEn() {
  return String(document.documentElement?.lang || 'fr').toLowerCase().startsWith('en');
}

function localTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function currentMonthKey() {
  return localTodayIso().slice(0, 7);
}

function formatCompactTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}k`;
  return String(num);
}

function formatCad(n, currency = 'CAD') {
  const num = Number(n);
  if (!Number.isFinite(num)) return '';
  if (num < 0.01 && num > 0) return `< 0,01 $ ${currency}`;
  return `${num.toFixed(2).replace('.', ',')} $ ${currency}`;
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
  const USAGE_KEY = 'pharmasoins:ai-assistant-usage-v1';

  let sessions = [];
  let activeSessionId = '';
  let sidebarCollapsed = false;
  let sessionSearch = '';
  let sessionFilter = 'all'; // 'all' | 'linked' | 'general'
  let renamingSessionId = '';
  let linkPopoverOpen = false;
  let linkSearch = '';
  let modelMenuOpen = false;
  let thinkingSubmenuOpen = false;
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
  let cqlAccountState = { loading: false, ok: false, balance: null, usage: null, currency: 'CAD', checkedAt: 0, error: '' };
  let usageStats = { month: currentMonthKey(), messages: 0, tokens: 0, estCad: 0, sessionMessages: 0, sessionTokens: 0 };

  let prefs = {
    provider: 'cql', // 'cql' | 'local'
    cqlModel: 'Digby-Dart-1',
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
    const month = currentMonthKey();
    try {
      const raw = globalThis.localStorage?.getItem(USAGE_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (p && p.month === month) {
          usageStats.month = month;
          usageStats.messages = Number(p.messages) || 0;
          usageStats.tokens = Number(p.tokens) || 0;
          usageStats.estCad = Number(p.estCad) || 0;
        }
      }
    } catch { /* ignore */ }
  }

  function recordLocalUsage({ promptTokens = 0, completionTokens = 0, model = '' } = {}) {
    const month = currentMonthKey();
    if (usageStats.month !== month) {
      usageStats.month = month;
      usageStats.messages = 0;
      usageStats.tokens = 0;
      usageStats.estCad = 0;
    }
    const pTok = Math.max(0, Number(promptTokens) || 0);
    const cTok = Math.max(0, Number(completionTokens) || 0);
    const total = pTok + cTok;
    usageStats.messages += 1;
    usageStats.sessionMessages += 1;
    usageStats.tokens += total;
    usageStats.sessionTokens += total;
    const rate = MODEL_PRICING_CAD[model];
    if (rate && total > 0) {
      usageStats.estCad = Number((usageStats.estCad + ((pTok * rate.inPer1M + cTok * rate.outPer1M) / 1_000_000)).toFixed(6));
    }
    try {
      globalThis.localStorage?.setItem(USAGE_KEY, JSON.stringify({
        month: usageStats.month,
        messages: usageStats.messages,
        tokens: usageStats.tokens,
        estCad: usageStats.estCad,
      }));
    } catch { /* ignore */ }
    renderUsageWidget();
  }

  function createSession({ title = '', linkedRecord = null, branchedFrom = '', messages = [] } = {}) {
    const id = `asst-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const session = {
      id,
      title: title || (isEn() ? 'New conversation' : 'Nouvelle conversation'),
      createdAt: Date.now(),
      linkedRecord, // { kind: 'patient'|'consultation', id, alias, patientAlias?, label }
      branchedFrom,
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
    const newChatBtn = el('button', 'primary assistant-new-chat-btn');
    newChatBtn.type = 'button';
    newChatBtn.id = 'assistant-new-chat-btn';
    newChatBtn.append(ICONS.plus(), el('span', '', en ? 'New chat' : 'Nouvelle discussion'));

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
    sidebarTop.append(newChatBtn, searchInput, filterBar);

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

    const uploadBtn = el('button', 'assistant-upload-btn');
    uploadBtn.type = 'button';
    uploadBtn.id = 'assistant-upload-btn';
    uploadBtn.title = en ? 'Attach local files for RAG (PDF, DOCX, TXT, CSV, images)' : 'Joindre des fichiers locaux pour RAG (PDF, DOCX, TXT, CSV, images)';
    uploadBtn.setAttribute('aria-label', uploadBtn.title);
    uploadBtn.append(ICONS.plus());

    const ragStatus = el('span', 'small muted assistant-rag-status', '');
    ragStatus.id = 'assistant-rag-status';
    barLeft.append(fileInput, uploadBtn, ragStatus);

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
    form.append(ragChipsBar, composerBox);
    dock.append(form);

    main.append(topbar, messagesStage, dock);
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
      cqlAccountState = { loading: false, ok: false, balance: null, usage: null, currency: 'CAD', checkedAt: 0, error: '' };
      renderUsageWidget();
      return;
    }
    if (!force && cqlAccountState.checkedAt && Date.now() - cqlAccountState.checkedAt < 60_000) {
      renderUsageWidget();
      return;
    }
    cqlAccountState = { ...cqlAccountState, loading: true };
    renderUsageWidget();
    const res = await options.fetchCqlAccountStatus?.(byok);
    cqlAccountState = {
      loading: false,
      ok: Boolean(res?.ok),
      balance: res?.balance ?? null,
      usage: res?.usage ?? null,
      currency: res?.currency || 'CAD',
      checkedAt: Date.now(),
      error: res?.ok ? '' : (res?.code || 'unavailable'),
    };
    renderUsageWidget();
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
      return found ? (en ? found.shortEn : found.shortFr) : '0.1';
    }
    const found = CQL_THINKING_LEVELS.find((v) => v.id === prefs.cqlVariant);
    return found ? (en ? found.shortEn : found.shortFr) : 'low';
  }

  function renderModelPill() {
    const pill = q('assistant-model-pill');
    if (!pill) return;
    pill.setAttribute('aria-expanded', String(modelMenuOpen));
    pill.replaceChildren(
      el('span', 'assistant-model-pill-name', activeModelShortLabel()),
      el('span', 'assistant-model-pill-effort', activeThinkingShortLabel()),
      ICONS.chevUp(),
    );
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
      el('span', 'small muted', prefs.provider === 'local'
        ? (en ? 'Local models (Ollama / LM Studio)' : 'Modèles locaux (Ollama / LM Studio)')
        : (en ? 'Sovereign models (CQL Canada)' : 'Modèles souverains (CQL Canada)')),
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

    // Thinking level submenu row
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

    // Tucked provider switcher row
    const switchProvBtn = el('button', 'assistant-menu-row-btn small');
    switchProvBtn.type = 'button';
    switchProvBtn.id = 'assistant-switch-provider-btn';
    const nextProvLabel = prefs.provider === 'cql'
      ? (en ? 'Switch to Local server (Ollama / LM Studio)' : 'Basculer vers Serveur local (Ollama / LM Studio)')
      : (en ? 'Switch to CQL Canada (ZDR)' : 'Basculer vers CQL Canada (ZDR)');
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
          el('strong', 'small', c.label),
          el('span', 'small muted', c.meta || c.alias),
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
          el('strong', 'small', p.label),
          el('span', 'small muted', p.meta || p.alias),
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
      const toggleBtn = el('button', 'assistant-rag-chip-main');
      toggleBtn.type = 'button';
      toggleBtn.title = doc.savedToFolder
        ? (en ? 'Saved in Pharmasoins local ai-rag folder · Click to toggle context' : 'Enregistré dans le dossier local ai-rag · Cliquer pour activer/désactiver')
        : (en ? 'Indexed locally · Click to toggle context' : 'Indexé localement · Cliquer pour activer/désactiver');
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

  function renderUsageWidget() {
    const host = q('assistant-usage-widget');
    if (!host) return;
    const en = isEn();
    const byok = options.getByokConfig?.();
    const isLocal = prefs.provider === 'local';
    const hasCqlByok = Boolean(byok?.cqlEnabled && byok?.cqlApiKey);

    const providerStatus = isLocal
      ? (en ? 'Local LLM' : 'Serveur local')
      : (hasCqlByok ? 'CQL BYOK (CA)' : 'CQL Canada (ZDR)');

    const openBtn = el('button', 'assistant-usage-main');
    openBtn.type = 'button';
    openBtn.title = en ? 'Open AI Settings' : 'Ouvrir Paramètres IA';
    openBtn.addEventListener('click', () => { options.onOpenAiSettings?.(); });

    const topLine = el('div', 'assistant-usage-top');
    topLine.append(
      el('span', `assistant-usage-dot is-${isLocal ? 'local' : (hasCqlByok ? 'byok' : 'proxy')}`),
      el('strong', 'assistant-usage-provider', providerStatus),
    );

    const metricLine = el('div', 'assistant-usage-sub small muted');
    if (!isLocal && hasCqlByok && cqlAccountState.ok && cqlAccountState.balance !== null) {
      metricLine.textContent = en
        ? `Balance: ${formatCad(cqlAccountState.balance, cqlAccountState.currency)} · ${formatCompactTokens(usageStats.tokens)} tok`
        : `Solde : ${formatCad(cqlAccountState.balance, cqlAccountState.currency)} · ${formatCompactTokens(usageStats.tokens)} jet.`;
    } else if (!isLocal && hasCqlByok && cqlAccountState.loading) {
      metricLine.textContent = en ? 'Checking CQL balance…' : 'Vérification solde CQL…';
    } else {
      const estTxt = usageStats.estCad > 0 ? ` · ~${formatCad(usageStats.estCad)}` : '';
      metricLine.textContent = en
        ? `${usageStats.messages} msg · ${formatCompactTokens(usageStats.tokens)} tok${estTxt}`
        : `${usageStats.messages} msg · ${formatCompactTokens(usageStats.tokens)} jet.${estTxt}`;
    }

    openBtn.append(topLine, metricLine);

    const children = [openBtn];
    if (!isLocal && hasCqlByok) {
      const refBtn = el('button', 'ghost compact-btn assistant-usage-refresh');
      refBtn.type = 'button';
      refBtn.id = 'assistant-usage-refresh-btn';
      refBtn.title = en ? 'Refresh CQL account balance' : 'Actualiser le solde CQL';
      refBtn.setAttribute('aria-label', refBtn.title);
      refBtn.append(ICONS.refresh());
      refBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        void refreshCqlAccount({ force: true });
      });
      children.push(refBtn);
    }

    host.replaceChildren(...children);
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
              if (next) s.title = next;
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
      }
    }
    plan.applying = false;
    plan.applied = execRes.appliedCount > 0 && execRes.failedCount === 0;
    plan.applyMessage = en
      ? `${execRes.appliedCount} action(s) applied${execRes.failedCount ? `, ${execRes.failedCount} failed` : ''}.`
      : `${execRes.appliedCount} action(s) appliquée(s)${execRes.failedCount ? `, ${execRes.failedCount} échec(s)` : ''}.`;
    await options.onVaultMutated?.(execRes.touchedPanels);
    await refreshVaultContext();
    renderMessages();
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
      host.replaceChildren(welcome);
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

  function setBusyState(nextBusy) {
    busy = nextBusy;
    const sendBtn = q('assistant-send-btn');
    const stopBtn = q('assistant-stop-btn');
    const input = q('assistant-composer-input');
    if (sendBtn) sendBtn.hidden = busy;
    if (stopBtn) stopBtn.hidden = !busy;
    if (input) input.disabled = busy;
  }

  async function callConnectedModel({ outboundMessages, latestScrubbedUserText, language, signal }) {
    const byok = options.getByokConfig?.();

    if (prefs.provider === 'local') {
      const localVariant = LOCAL_THINKING_LEVELS.find((v) => v.id === prefs.localVariant) || LOCAL_THINKING_LEVELS[0];
      if (!prefs.localModel) {
        return { ok: false, fallbackReason: isEn() ? 'No local model selected' : 'Aucun modèle local sélectionné' };
      }
      const res = await options.callLocalByok?.({
        config: { ...(byok || {}), localModel: prefs.localModel },
        messages: outboundMessages,
        model: prefs.localModel,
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
          model: res.model || prefs.localModel,
          variant: localVariant.id,
          providerLabel: isEn() ? 'Local server' : 'Serveur local',
          promptTokens: res.usage?.prompt_tokens || 0,
          completionTokens: res.usage?.completion_tokens || 0,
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
      const res = await options.callCqlByok?.({
        config: byok,
        messages: outboundMessages,
        model: prefs.cqlModel,
        reasoningEffort: prefs.cqlVariant,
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
          model: res.model || prefs.cqlModel,
          variant: prefs.cqlVariant,
          providerLabel: 'CQL BYOK (CA-BC ZDR)',
          promptTokens: res.tokenCounts?.promptTokens || res.usage?.prompt_tokens || 0,
          completionTokens: res.tokenCounts?.completionTokens || res.usage?.completion_tokens || 0,
          clinicalReferences: [],
          allergyAlerts: [],
        };
      }
      return {
        ok: false,
        aborted: res?.error === 'ABORTED',
        fallbackReason: res?.message || (isEn() ? 'Direct CQL error' : 'Erreur CQL directe'),
      };
    }

    try {
      const fetchAi = options.fetchAiWithTimeout || fetch;
      const response = await fetchAi('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          messages: outboundMessages,
          model: prefs.cqlModel,
          reasoningEffort: prefs.cqlVariant,
          language,
          includeClinicalRag: isLikelyClinicalQuestion(latestScrubbedUserText),
        }),
        signal,
      });
      const data = await response.json().catch(() => null);
      if (response.ok && data?.ok) {
        return {
          ok: true,
          text: data.text || '',
          reasoning: '',
          model: data.model || prefs.cqlModel,
          variant: data.reasoningEffort || prefs.cqlVariant,
          providerLabel: 'CQL Canada (ZDR)',
          promptTokens: data.tokenUsage?.promptTokens || 0,
          completionTokens: data.tokenUsage?.completionTokens || 0,
          clinicalReferences: Array.isArray(data.clinicalReferences) ? data.clinicalReferences : [],
          allergyAlerts: Array.isArray(data.allergyScreening?.alerts) ? data.allergyScreening.alerts : [],
        };
      }
      return {
        ok: false,
        fallbackReason: data?.message || (data?.code === 'cql-not-configured'
          ? (isEn() ? 'CQL key not configured locally' : 'Clé CQL non configurée localement')
          : (isEn() ? 'CQL relay unavailable' : 'Relais CQL indisponible')),
      };
    } catch (err) {
      return {
        ok: false,
        aborted: err?.name === 'AbortError',
        fallbackReason: isEn() ? 'AI server unreachable' : 'Serveur IA inaccessible',
      };
    }
  }

  async function sendPrompt(rawText) {
    const clean = String(rawText ?? '').trim();
    if (!clean || busy) return;
    const en = isEn();
    const session = currentSession();
    await refreshVaultContext();

    if (session.messages.length === 0) {
      session.title = clean.slice(0, 48) + (clean.length > 48 ? '…' : '');
    }

    // Always pseudonymize & scrub prompt + local RAG chunks before any outbound transmission
    const scrub = vaultPrivacySession.scrubPrompt(clean);
    const rag = retrieveRagContext(ragDocs, clean, vaultPrivacySession);

    const userMsg = {
      id: `m-u-${Date.now()}`,
      role: 'user',
      text: clean,
      scrubbedText: scrub.text,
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
          promptTokens: aiRes.promptTokens,
          completionTokens: aiRes.completionTokens,
          model: aiRes.model,
        });
        metaInfo = en
          ? `${aiRes.model} (${aiRes.variant}) · ${aiRes.providerLabel} · Zero-PHI (${totalRedactions} scrubbed)${ragNote}`
          : `${aiRes.model} (${aiRes.variant}) · ${aiRes.providerLabel} · Zéro-PHI (${totalRedactions} pseudonymisé(s))${ragNote}`;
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

    q('assistant-new-chat-btn')?.addEventListener('click', () => {
      createSession();
      editingMsgId = '';
      openInfoMsgId = '';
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
      if (ev.key === 'Escape' && (modelMenuOpen || linkPopoverOpen)) {
        modelMenuOpen = false;
        thinkingSubmenuOpen = false;
        linkPopoverOpen = false;
        renderModelPill();
        renderModelPopover();
        renderLinkPopover();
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
    createSession();
    renderTopbar();
    renderModelPill();
    renderModelPopover();
    renderRagChips();
    renderSidebar();
    renderUsageWidget();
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
    renderMessages();
  });

  return { activate, refresh: refreshVaultContext, reset };
}
