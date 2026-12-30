// Zero-PHI AI usage telemetry & T3-inspired analytics view for Pharmasoins Assistant IA.
// Pure ESM, zero innerHTML, zero inline style mutations (uses pure SVG attributes for charts/bars).
// Never stores prompts, clinical content, or patient identifiers — aggregate token/cost counters only.

const USAGE_EVENTS_KEY = 'pharmasoins:ai-usage-events-v1';
const MAX_STORED_EVENTS = 1500;
const SVG_NS = 'http://www.w3.org/2000/svg';

// Published CQL Canada pricing (CAD per 1M tokens)
export const ASSISTANT_MODEL_PRICING_CAD = Object.freeze({
  'Digby-Dart-1': Object.freeze({ uncachedIn: 0.14, cachedIn: 0.007, out: 0.70 }),
  'DeepSeek-V4.1-Flash-1214': Object.freeze({ uncachedIn: 0.40, cachedIn: 0.008, out: 1.60 }),
});

export function computeUsageCostsCad({
  provider = 'cql',
  model = 'Digby-Dart-1',
  promptTokens = 0,
  cachedTokens = 0,
  completionTokens = 0,
} = {}) {
  const prompt = Math.max(0, Number(promptTokens) || 0);
  const cached = Math.max(0, Math.min(prompt, Number(cachedTokens) || 0));
  const uncached = Math.max(0, prompt - cached);
  const output = Math.max(0, Number(completionTokens) || 0);
  if (provider === 'local') {
    return {
      uncachedTokens: uncached,
      cachedTokens: cached,
      outputTokens: output,
      totalTokens: prompt + output,
      inputCostCad: 0,
      cacheCostCad: 0,
      outputCostCad: 0,
      totalCostCad: 0,
      cacheSavingsCad: 0,
    };
  }
  const rate = ASSISTANT_MODEL_PRICING_CAD[model] || ASSISTANT_MODEL_PRICING_CAD['Digby-Dart-1'];
  const inputCostCad = (uncached * rate.uncachedIn) / 1_000_000;
  const cacheCostCad = (cached * rate.cachedIn) / 1_000_000;
  const outputCostCad = (output * rate.out) / 1_000_000;
  const totalCostCad = inputCostCad + cacheCostCad + outputCostCad;
  const cacheSavingsCad = (cached * Math.max(0, rate.uncachedIn - rate.cachedIn)) / 1_000_000;
  return {
    uncachedTokens: uncached,
    cachedTokens: cached,
    outputTokens: output,
    totalTokens: prompt + output,
    inputCostCad: Number(inputCostCad.toFixed(8)),
    cacheCostCad: Number(cacheCostCad.toFixed(8)),
    outputCostCad: Number(outputCostCad.toFixed(8)),
    totalCostCad: Number(totalCostCad.toFixed(8)),
    cacheSavingsCad: Number(cacheSavingsCad.toFixed(8)),
  };
}

export function loadUsageEvents(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem?.(USAGE_EVENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((e) => e && typeof e === 'object' && Number.isFinite(Number(e.ts))) : [];
  } catch {
    return [];
  }
}

export function appendUsageEvent(entry, storage = globalThis.localStorage) {
  const ts = Number(entry?.ts) || Date.now();
  const d = new Date(ts);
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const provider = entry?.provider === 'local' ? 'local' : (entry?.provider === 'cql-byok' ? 'cql-byok' : 'cql');
  const model = String(entry?.model || 'Digby-Dart-1').slice(0, 80);
  const costs = computeUsageCostsCad({
    provider: provider === 'local' ? 'local' : 'cql',
    model,
    promptTokens: entry?.promptTokens,
    cachedTokens: entry?.cachedTokens,
    completionTokens: entry?.completionTokens,
  });
  const ev = {
    ts,
    date,
    sessionId: String(entry?.sessionId || '').slice(0, 48),
    provider,
    model,
    variant: String(entry?.variant || '').slice(0, 24),
    promptTokens: costs.uncachedTokens + costs.cachedTokens,
    uncachedTokens: costs.uncachedTokens,
    cachedTokens: costs.cachedTokens,
    outputTokens: costs.outputTokens,
    totalTokens: costs.totalTokens,
    inputCostCad: costs.inputCostCad,
    cacheCostCad: costs.cacheCostCad,
    outputCostCad: costs.outputCostCad,
    costCad: costs.totalCostCad,
    cacheSavingsCad: costs.cacheSavingsCad,
    redactions: Math.max(0, Number(entry?.redactions) || 0),
    latencyMs: Math.max(0, Number(entry?.latencyMs) || 0),
  };
  const prev = loadUsageEvents(storage);
  const next = [...prev, ev].slice(-MAX_STORED_EVENTS);
  try {
    storage?.setItem?.(USAGE_EVENTS_KEY, JSON.stringify(next));
  } catch { /* ignore quota */ }
  return { event: ev, events: next };
}

export function formatTokensCompact(n) {
  const v = Math.max(0, Number(n) || 0);
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

export function formatCadAmount(n, { en = false, currency = 'CAD', compact = false } = {}) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) {
    return en ? '$0.00' : '0,00 $';
  }
  if (v < 0.005) {
    if (compact) return en ? '<$0.01' : '<0,01 $';
    const fixed4 = v.toFixed(4);
    return en ? `$${fixed4}` : `${fixed4.replace('.', ',')} $`;
  }
  const fixed2 = v.toFixed(2);
  if (compact) return en ? `$${fixed2}` : `${fixed2.replace('.', ',')} $`;
  return en ? `$${fixed2} ${currency}` : `${fixed2.replace('.', ',')} $ ${currency}`;
}

function isoDateDaysAgo(daysAgo, nowMs = Date.now()) {
  const d = new Date(nowMs - daysAgo * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function isoHourKey(tsMs) {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}`;
}

/**
 * Aggregate usage events for a time window ('24h' | '7d' | '30d' | '90d') & optional provider filter.
 */
export function aggregateUsage(events, { windowKey = '7d', providerFilter = 'all', nowMs = Date.now() } = {}) {
  const isHourly = windowKey === '24h';
  const windowDays = isHourly ? 1 : (windowKey === '30d' ? 30 : (windowKey === '90d' ? 90 : 7));
  const cutoffMs = nowMs - windowDays * 86_400_000;
  const filtered = (Array.isArray(events) ? events : []).filter((e) => {
    if (!e || Number(e.ts) < cutoffMs) return false;
    if (providerFilter === 'cql' && e.provider === 'local') return false;
    if (providerFilter === 'local' && e.provider !== 'local') return false;
    return true;
  });

  const sessionSet = new Set();
  const byProvider = new Map();
  const byModel = new Map();
  const byBucket = new Map();

  // Pre-seed continuous buckets: 24 hourly buckets for 24h, daily buckets for 7d/30d/90d
  if (isHourly) {
    for (let i = 23; i >= 0; i -= 1) {
      const k = isoHourKey(nowMs - i * 3_600_000);
      byBucket.set(k, { date: k, costCad: 0, totalTokens: 0, messages: 0 });
    }
  } else {
    const bucketDays = Math.min(windowDays, 30);
    for (let i = bucketDays - 1; i >= 0; i -= 1) {
      const iso = isoDateDaysAgo(i, nowMs);
      byBucket.set(iso, { date: iso, costCad: 0, totalTokens: 0, messages: 0 });
    }
  }

  let totalCostCad = 0;
  let inputCostCad = 0;
  let cacheCostCad = 0;
  let outputCostCad = 0;
  let cacheSavingsCad = 0;
  let totalTokens = 0;
  let cachedTokens = 0;
  let uncachedTokens = 0;
  let outputTokens = 0;
  let totalRedactions = 0;

  for (const e of filtered) {
    if (e.sessionId) sessionSet.add(e.sessionId);
    totalCostCad += Number(e.costCad) || 0;
    inputCostCad += Number(e.inputCostCad) || 0;
    cacheCostCad += Number(e.cacheCostCad) || 0;
    outputCostCad += Number(e.outputCostCad) || 0;
    cacheSavingsCad += Number(e.cacheSavingsCad) || 0;
    totalTokens += Number(e.totalTokens) || 0;
    cachedTokens += Number(e.cachedTokens) || 0;
    uncachedTokens += Number(e.uncachedTokens) || 0;
    outputTokens += Number(e.outputTokens) || 0;
    totalRedactions += Number(e.redactions) || 0;

    const pKey = e.provider === 'local' ? 'local' : 'cql';
    const pRec = byProvider.get(pKey) || { key: pKey, sessions: new Set(), messages: 0, costCad: 0, totalTokens: 0 };
    if (e.sessionId) pRec.sessions.add(e.sessionId);
    pRec.messages += 1;
    pRec.costCad += Number(e.costCad) || 0;
    pRec.totalTokens += Number(e.totalTokens) || 0;
    byProvider.set(pKey, pRec);

    const mKey = e.model || 'Digby-Dart-1';
    const mRec = byModel.get(mKey) || { model: mKey, provider: pKey, messages: 0, costCad: 0, totalTokens: 0 };
    mRec.messages += 1;
    mRec.costCad += Number(e.costCad) || 0;
    mRec.totalTokens += Number(e.totalTokens) || 0;
    byModel.set(mKey, mRec);

    const bKey = isHourly ? isoHourKey(Number(e.ts)) : (e.date || isoDateDaysAgo(0, e.ts));
    const bRec = byBucket.get(bKey) || { date: bKey, costCad: 0, totalTokens: 0, messages: 0 };
    bRec.costCad += Number(e.costCad) || 0;
    bRec.totalTokens += Number(e.totalTokens) || 0;
    bRec.messages += 1;
    byBucket.set(bKey, bRec);
  }

  const providers = [...byProvider.values()].map((p) => ({
    key: p.key,
    sessionsCount: p.sessions.size,
    messages: p.messages,
    costCad: p.costCad,
    totalTokens: p.totalTokens,
    costShare: totalCostCad > 0 ? (p.costCad / totalCostCad) * 100 : 0,
    tokenShare: totalTokens > 0 ? (p.totalTokens / totalTokens) * 100 : 0,
  })).sort((a, b) => b.costCad - a.costCad || b.totalTokens - a.totalTokens);

  const models = [...byModel.values()].map((m) => ({
    ...m,
    costShare: totalCostCad > 0 ? (m.costCad / totalCostCad) * 100 : 0,
    tokenShare: totalTokens > 0 ? (m.totalTokens / totalTokens) * 100 : 0,
  })).sort((a, b) => b.costCad - a.costCad || b.totalTokens - a.totalTokens);

  const daily = [...byBucket.values()].sort((a, b) => a.date.localeCompare(b.date));

  return {
    windowKey,
    messagesCount: filtered.length,
    sessionsCount: sessionSet.size,
    totalCostCad,
    inputCostCad,
    cacheCostCad,
    outputCostCad,
    cacheSavingsCad,
    totalTokens,
    cachedTokens,
    uncachedTokens,
    outputTokens,
    totalRedactions,
    providers,
    models,
    daily,
  };
}

function el(doc, tag, className = '', text = '') {
  const n = doc.createElement(tag);
  if (className) n.className = className;
  if (text) n.textContent = text;
  return n;
}

function svgEl(doc, tag, attrs = {}) {
  const n = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    n.setAttribute(k, String(v));
  }
  return n;
}

function formatShortAxisDate(iso, en) {
  const hm = /^\d{4}-\d{2}-\d{2}T(\d{2})$/.exec(String(iso || ''));
  if (hm) {
    const h = Number(hm[1]);
    if (en) {
      const h12 = h % 12 || 12;
      return `${h12} ${h >= 12 ? 'PM' : 'AM'}`;
    }
    return `${h} h`;
  }
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return iso;
  const monthsFr = ['JANV.', 'FÉVR.', 'MARS', 'AVR.', 'MAI', 'JUIN', 'JUIL.', 'AOÛT', 'SEPT.', 'OCT.', 'NOV.', 'DÉC.'];
  const monthsEn = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const idx = Number(m[1]) - 1;
  const day = Number(m[2]);
  return en ? `${monthsEn[idx] || m[1]} ${day}` : `${day} ${monthsFr[idx] || m[1]}`;
}

/**
 * Render a clean, smooth pure-SVG area + line chart (zero inline style mutations).
 */
export function buildDailyUsageSvgChart(doc, daily, { mode = 'cost', en = false } = {}) {
  const width = 520;
  const height = 164;
  const padL = 52;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const values = daily.map((d) => (mode === 'tokens' ? d.totalTokens : d.costCad));
  const maxVal = Math.max(...values, mode === 'tokens' ? 1000 : 0.01);

  const svg = svgEl(doc, 'svg', {
    class: 'assistant-usage-chart-svg',
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': mode === 'tokens'
      ? (en ? 'Daily processed tokens chart' : 'Graphique des jetons traités par jour')
      : (en ? 'Daily estimated cost chart' : 'Graphique du coût quotidien estimé'),
  });

  // Subtle horizontal grid lines (0%, 50%, 100%)
  for (const frac of [0, 0.5, 1]) {
    const y = padT + plotH * (1 - frac);
    svg.append(svgEl(doc, 'line', {
      x1: padL,
      y1: y.toFixed(1),
      x2: width - padR,
      y2: y.toFixed(1),
      class: 'assistant-chart-grid',
    }));
    const v = maxVal * frac;
    const lbl = mode === 'tokens'
      ? formatTokensCompact(v)
      : formatCadAmount(v, { en, compact: true });
    const txt = svgEl(doc, 'text', {
      x: padL - 6,
      y: (y + 3.5).toFixed(1),
      'text-anchor': 'end',
      class: 'assistant-chart-label',
    });
    txt.textContent = lbl;
    svg.append(txt);
  }

  const count = daily.length;
  if (count > 0) {
    const pts = daily.map((d, idx) => {
      const x = count === 1 ? padL + plotW / 2 : padL + (idx / (count - 1)) * plotW;
      const val = mode === 'tokens' ? d.totalTokens : d.costCad;
      const y = padT + plotH - (val / maxVal) * plotH;
      return { x, y, date: d.date, val };
    });

    // Smooth cubic path
    let lineD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const cx = ((prev.x + cur.x) / 2).toFixed(1);
      lineD += ` C ${cx} ${prev.y.toFixed(1)}, ${cx} ${cur.y.toFixed(1)}, ${cur.x.toFixed(1)} ${cur.y.toFixed(1)}`;
    }
    const baseY = (padT + plotH).toFixed(1);
    const areaD = `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${baseY} L ${pts[0].x.toFixed(1)} ${baseY} Z`;

    svg.append(svgEl(doc, 'path', { d: areaD, class: 'assistant-chart-area' }));
    svg.append(svgEl(doc, 'path', { d: lineD, class: 'assistant-chart-line' }));

    for (const pt of pts) {
      if (pt.val > 0 || pts.length <= 10) {
        svg.append(svgEl(doc, 'circle', {
          cx: pt.x.toFixed(1),
          cy: pt.y.toFixed(1),
          r: pt.val > 0 ? '3' : '2',
          class: 'assistant-chart-dot',
        }));
      }
    }

    // X-axis date ticks (first, middle, last)
    const tickIdxs = [...new Set([0, Math.floor((count - 1) / 2), count - 1])];
    for (const idx of tickIdxs) {
      const pt = pts[idx];
      const anchor = idx === 0 ? 'start' : (idx === count - 1 ? 'end' : 'middle');
      const txt = svgEl(doc, 'text', {
        x: pt.x.toFixed(1),
        y: height - 6,
        'text-anchor': anchor,
        class: 'assistant-chart-label',
      });
      txt.textContent = formatShortAxisDate(pt.date, en);
      svg.append(txt);
    }
  }

  return svg;
}

/**
 * Pure-SVG proportional stacked bar (zero inline style mutations).
 */
function buildStackedBarSvg(doc, segments) {
  const total = segments.reduce((acc, s) => acc + Math.max(0, Number(s.value) || 0), 0);
  const svg = svgEl(doc, 'svg', {
    class: 'assistant-stacked-bar-svg',
    viewBox: '0 0 400 10',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'rect', { x: 0, y: 0, width: 400, height: 10, rx: 5, class: 'assistant-bar-track' }));
  if (total <= 0) return svg;
  let x = 0;
  for (const seg of segments) {
    const val = Math.max(0, Number(seg.value) || 0);
    if (val <= 0) continue;
    const w = Math.max(4, (val / total) * 400);
    svg.append(svgEl(doc, 'rect', {
      x: x.toFixed(1),
      y: 0,
      width: Math.min(400 - x, w).toFixed(1),
      height: 10,
      rx: 3,
      class: seg.className || 'assistant-bar-seg-1',
    }));
    x += w;
    if (x >= 400) break;
  }
  return svg;
}

function buildMiniProgressBarSvg(doc, pct, className = 'assistant-bar-seg-1') {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const svg = svgEl(doc, 'svg', {
    class: 'assistant-mini-bar-svg',
    viewBox: '0 0 200 6',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  svg.append(svgEl(doc, 'rect', { x: 0, y: 0, width: 200, height: 6, rx: 3, class: 'assistant-bar-track' }));
  if (clamped > 0) {
    svg.append(svgEl(doc, 'rect', {
      x: 0,
      y: 0,
      width: Math.max(4, (clamped / 100) * 200).toFixed(1),
      height: 6,
      rx: 3,
      class: className,
    }));
  }
  return svg;
}

/**
 * Render the T3-inspired Usage & Account Analytics overlay panel inside Assistant IA.
 */
export function renderUsageAnalyticsPanel(host, {
  events = [],
  state = {},
  cqlAccountState = {},
  byokConfig = {},
  ragDocsCount = 0,
  en = false,
  onStateChange = () => {},
  onRefreshCql = () => {},
  onOpenSettings = () => {},
  onClose = () => {},
} = {}) {
  const doc = host.ownerDocument;
  const windowKey = state.windowKey || '7d';
  const metricTab = state.metricTab || 'cost'; // 'cost' | 'tokens' | 'limits'
  const breakdownTab = state.breakdownTab || 'model'; // 'model' | 'day'
  const providerFilter = state.providerFilter || 'all'; // 'all' | 'cql' | 'local'

  const agg = aggregateUsage(events, { windowKey, providerFilter });

  const panel = el(doc, 'div', 'assistant-usage-modal');
  panel.id = 'assistant-usage-analytics';

  // Top header bar (T3-inspired: title / provider filter | timeframe | Cost / Tokens / Limits | refresh | close)
  const head = el(doc, 'div', 'assistant-usage-modal-head');
  const headLeft = el(doc, 'div', 'assistant-usage-head-left');
  headLeft.append(el(doc, 'h3', 'assistant-usage-modal-title', en ? 'AI Usage & Quotas' : 'Utilisation IA et quotas'));

  const provSel = el(doc, 'select', 'assistant-usage-prov-select');
  provSel.setAttribute('aria-label', en ? 'Filter provider' : 'Filtrer le fournisseur');
  for (const [val, fr, enStr] of [
    ['all', 'Tous les fournisseurs', 'All providers'],
    ['cql', 'CQL Canada (ZDR)', 'CQL Canada (ZDR)'],
    ['local', 'Serveur local', 'Local server'],
  ]) {
    const o = el(doc, 'option', '', en ? enStr : fr);
    o.value = val;
    if (val === providerFilter) o.selected = true;
    provSel.append(o);
  }
  provSel.addEventListener('change', () => onStateChange({ providerFilter: provSel.value }));
  headLeft.append(provSel);

  const headRight = el(doc, 'div', 'assistant-usage-head-right');

  if (metricTab !== 'limits') {
    const winGroup = el(doc, 'div', 'assistant-usage-seg');
    for (const [k, fr, enStr] of [
      ['24h', '24 h', '24h'],
      ['7d', '7 j', '7d'],
      ['30d', '30 j', '30d'],
      ['90d', '90 j', '90d'],
    ]) {
      const b = el(doc, 'button', 'assistant-usage-seg-btn', en ? enStr : fr);
      b.type = 'button';
      b.dataset.usageWindow = k;
      b.setAttribute('aria-pressed', String(windowKey === k));
      b.addEventListener('click', () => onStateChange({ windowKey: k }));
      winGroup.append(b);
    }
    headRight.append(winGroup);
  }

  const tabGroup = el(doc, 'div', 'assistant-usage-seg');
  for (const [k, fr, enStr] of [
    ['cost', 'Coût', 'Cost'],
    ['tokens', 'Jetons', 'Tokens'],
    ['limits', 'Limites', 'Limits'],
  ]) {
    const b = el(doc, 'button', 'assistant-usage-seg-btn', en ? enStr : fr);
    b.type = 'button';
    b.dataset.usageTab = k;
    b.setAttribute('aria-pressed', String(metricTab === k));
    b.addEventListener('click', () => onStateChange({ metricTab: k }));
    tabGroup.append(b);
  }
  headRight.append(tabGroup);

  const closeBtn = el(doc, 'button', 'ghost compact-btn assistant-usage-close-btn', '×');
  closeBtn.type = 'button';
  closeBtn.id = 'assistant-usage-close-btn';
  closeBtn.setAttribute('aria-label', en ? 'Close usage view' : 'Fermer l’utilisation');
  closeBtn.addEventListener('click', () => onClose());
  headRight.append(closeBtn);

  head.append(headLeft, headRight);
  panel.append(head);

  const body = el(doc, 'div', 'assistant-usage-modal-body');

  if (metricTab === 'limits') {
    // ---- LIMITS & ACCOUNT TAB (CQL Canada ZDR + Local Server + Law 25 Compliance) ----
    const hasCqlByok = Boolean(byokConfig?.cqlEnabled && byokConfig?.cqlApiKey);
    const todayAgg = aggregateUsage(events, { windowKey: '24h', providerFilter: 'cql' });
    const monthAgg = aggregateUsage(events, { windowKey: '30d', providerFilter: 'cql' });
    const dailyCap = 5.0;
    const monthlyCap = 65.0;
    const dailyLeftPct = Math.max(0, Math.min(100, Math.round((1 - todayAgg.totalCostCad / dailyCap) * 100)));
    const monthLeftPct = Math.max(0, Math.min(100, Math.round((1 - monthAgg.totalCostCad / monthlyCap) * 100)));

    // Card 1: CQL Canada
    const cqlCard = el(doc, 'section', 'assistant-limit-card');
    const cqlHead = el(doc, 'div', 'assistant-limit-card-head');
    cqlHead.append(
      el(doc, 'strong', '', 'CQL Canada (ZDR · Colombie-Britannique)'),
      el(doc, 'span', 'assistant-limit-badge', hasCqlByok
        ? (en ? 'Direct BYOK connected' : 'Clé BYOK directe active')
        : (en ? 'Shared ZDR relay' : 'Relais ZDR dénominalisé')),
    );
    cqlCard.append(cqlHead);

    const cqlGrid = el(doc, 'div', 'assistant-limit-rows');

    // Balance row (if CQL BYOK)
    const balRow = el(doc, 'div', 'assistant-limit-row');
    const balLeft = el(doc, 'div', 'assistant-limit-row-left');
    balLeft.append(el(doc, 'span', 'small muted', en ? 'Account balance / credits' : 'Solde du compte / crédits'));
    const balVal = hasCqlByok
      ? (cqlAccountState.ok && cqlAccountState.balance !== null
        ? formatCadAmount(cqlAccountState.balance, { en, currency: cqlAccountState.currency || 'CAD' })
        : (cqlAccountState.loading
          ? (en ? 'Checking…' : 'Vérification…')
          : (en ? 'Managed on app.cql.ca' : 'Géré sur app.cql.ca')))
      : (en ? 'Add your CQL key in AI Settings' : 'Ajoutez votre clé CQL dans Paramètres IA');
    balLeft.append(el(doc, 'strong', 'assistant-limit-big', balVal));
    const balRight = el(doc, 'div', 'assistant-limit-row-actions');
    if (hasCqlByok) {
      const refBtn = el(doc, 'button', 'secondary compact-btn', en ? 'Refresh' : 'Actualiser');
      refBtn.type = 'button';
      refBtn.addEventListener('click', () => onRefreshCql());
      balRight.append(refBtn);
    }
    const cfgBtn = el(doc, 'button', 'ghost compact-btn', en ? 'AI Settings →' : 'Paramètres IA →');
    cfgBtn.type = 'button';
    cfgBtn.addEventListener('click', () => {
      onClose();
      onOpenSettings();
    });
    balRight.append(cfgBtn);
    balRow.append(balLeft, balRight);
    cqlGrid.append(balRow);

    // Real CQL key limit bar when returned by /v1/auth/key
    if (hasCqlByok && cqlAccountState.ok && Number.isFinite(cqlAccountState.limit) && cqlAccountState.limit > 0) {
      const usedVal = Number.isFinite(cqlAccountState.usage)
        ? cqlAccountState.usage
        : (Number.isFinite(cqlAccountState.balance) ? Math.max(0, cqlAccountState.limit - cqlAccountState.balance) : 0);
      const keyLeftPct = Math.max(0, Math.min(100, Math.round((1 - usedVal / cqlAccountState.limit) * 100)));
      const keyRow = el(doc, 'div', 'assistant-limit-bar-row');
      const keyMeta = el(doc, 'div', 'assistant-limit-bar-meta');
      keyMeta.append(
        el(doc, 'span', 'small', en ? `CQL key quota (${keyLeftPct}% left)` : `Plafond clé CQL (${keyLeftPct} % restant)`),
        el(doc, 'span', 'small muted', `${formatCadAmount(usedVal, { en, currency: cqlAccountState.currency || 'CAD' })} / ${formatCadAmount(cqlAccountState.limit, { en, currency: cqlAccountState.currency || 'CAD' })}`),
      );
      keyRow.append(keyMeta, buildMiniProgressBarSvg(doc, keyLeftPct, 'assistant-bar-seg-3'));
      cqlGrid.append(keyRow);
    }

    // Daily local guardrail benchmark bar
    const dayRow = el(doc, 'div', 'assistant-limit-bar-row');
    const dayMeta = el(doc, 'div', 'assistant-limit-bar-meta');
    dayMeta.append(
      el(doc, 'span', 'small', en ? `Local 24h benchmark (${dailyLeftPct}% left)` : `Repère local 24 h (${dailyLeftPct} % restant)`),
      el(doc, 'span', 'small muted', `${formatCadAmount(todayAgg.totalCostCad, { en })} / ${formatCadAmount(dailyCap, { en })}`),
    );
    dayRow.append(dayMeta, buildMiniProgressBarSvg(doc, dailyLeftPct, 'assistant-bar-seg-1'));
    cqlGrid.append(dayRow);

    // Monthly local guardrail benchmark bar
    const moRow = el(doc, 'div', 'assistant-limit-bar-row');
    const moMeta = el(doc, 'div', 'assistant-limit-bar-meta');
    moMeta.append(
      el(doc, 'span', 'small', en ? `Local 30d benchmark (${monthLeftPct}% left)` : `Repère local 30 j (${monthLeftPct} % restant)`),
      el(doc, 'span', 'small muted', `${formatCadAmount(monthAgg.totalCostCad, { en })} / ${formatCadAmount(monthlyCap, { en })}`),
    );
    moRow.append(moMeta, buildMiniProgressBarSvg(doc, monthLeftPct, 'assistant-bar-seg-2'));
    cqlGrid.append(moRow);

    cqlCard.append(cqlGrid);
    body.append(cqlCard);

    // Card 2: Local LLM + Law 25 Privacy Audit
    const localCard = el(doc, 'section', 'assistant-limit-card');
    const localHead = el(doc, 'div', 'assistant-limit-card-head');
    localHead.append(
      el(doc, 'strong', '', en ? 'Local server & Law 25 safeguards' : 'Serveur local et garde-fous Loi 25'),
      el(doc, 'span', 'assistant-limit-badge is-ok', en ? 'Zero-PHI active' : 'Zéro-PHI actif'),
    );
    const localStats = el(doc, 'div', 'assistant-usage-totals-grid');
    for (const [lbl, val] of [
      [en ? 'Local endpoint' : 'Point local', byokConfig?.localEndpoint || 'http://localhost:11434/v1'],
      [en ? 'Local cost' : 'Coût local', formatCadAmount(0, { en })],
      [en ? 'Identifiers pseudonymized' : 'Identifiants pseudonymisés', String(agg.totalRedactions)],
      [en ? 'Local RAG documents' : 'Documents RAG locaux', String(ragDocsCount)],
    ]) {
      const cell = el(doc, 'div', 'assistant-total-cell');
      cell.append(el(doc, 'span', 'small muted', lbl), el(doc, 'strong', '', val));
      localStats.append(cell);
    }
    localCard.append(localHead, localStats);
    body.append(localCard);
  } else {
    // ---- COST or TOKENS TAB ----
    const isTokens = metricTab === 'tokens';

    const hero = el(doc, 'div', 'assistant-usage-hero');
    const heroLeft = el(doc, 'div', 'assistant-usage-hero-left');
    heroLeft.append(
      el(doc, 'div', 'assistant-usage-big-kpi', isTokens
        ? formatTokensCompact(agg.totalTokens)
        : formatCadAmount(agg.totalCostCad, { en, currency: 'CAD' })),
      el(doc, 'div', 'small muted', en
        ? `${agg.messagesCount} request(s) · ${agg.sessionsCount} session(s) · AI Assistant (this workstation)`
        : `${agg.messagesCount} requête(s) · ${agg.sessionsCount} session(s) · Assistant IA (ce poste)`),
    );

    const provList = el(doc, 'div', 'assistant-usage-provider-list');
    if (!agg.providers.length) {
      provList.append(el(doc, 'p', 'small muted', en ? 'No AI usage recorded in this period yet.' : 'Aucune utilisation IA enregistrée sur cette période.'));
    } else {
      for (const p of agg.providers) {
        const row = el(doc, 'div', 'assistant-usage-prov-row');
        const left = el(doc, 'div', 'assistant-usage-prov-left');
        left.append(
          el(doc, 'span', `assistant-usage-dot is-${p.key === 'local' ? 'local' : 'byok'}`),
          el(doc, 'strong', 'small', p.key === 'local' ? (en ? 'Local LLM' : 'Serveur local') : 'CQL Canada'),
          el(doc, 'span', 'small muted', `${p.messages} msg`),
        );
        const right = el(doc, 'strong', 'small', isTokens
          ? formatTokensCompact(p.totalTokens)
          : formatCadAmount(p.costCad, { en, compact: true }));
        const sub = el(doc, 'div', 'small muted assistant-usage-prov-sub', isTokens
          ? `${p.tokenShare.toFixed(1)}% · ${formatCadAmount(p.costCad, { en, compact: true })}`
          : `${p.costShare.toFixed(1)}% · ${formatTokensCompact(p.totalTokens)} ${en ? 'tokens' : 'jetons'}`);
        row.append(left, right, sub);
        provList.append(row);
      }
    }
    heroLeft.append(provList);

    const heroRight = el(doc, 'div', 'assistant-usage-hero-chart');
    heroRight.append(
      el(doc, 'div', 'small muted assistant-chart-title', windowKey === '24h'
        ? (isTokens
          ? (en ? 'Hourly processed tokens (24h)' : 'Jetons traités par heure (24 h)')
          : (en ? 'Hourly estimated cost (24h · CAD)' : 'Coût estimé par heure (24 h · CAD)'))
        : (isTokens
          ? (en ? 'Daily processed tokens' : 'Jetons traités par jour')
          : (en ? 'Daily estimated cost (CAD)' : 'Coût quotidien estimé (CAD)'))),
      buildDailyUsageSvgChart(doc, agg.daily, { mode: isTokens ? 'tokens' : 'cost', en }),
    );
    hero.append(heroLeft, heroRight);
    body.append(hero);

    // 5-column Totals strip
    const totalsSec = el(doc, 'div', 'assistant-usage-section');
    totalsSec.append(el(doc, 'h4', 'assistant-usage-sec-title', en ? 'Totals' : 'Totaux'));
    const totalsGrid = el(doc, 'div', 'assistant-usage-totals-grid');
    for (const [lbl, val] of [
      [en ? 'Processed tokens' : 'Jetons traités', formatTokensCompact(agg.totalTokens)],
      [en ? 'Cached input' : 'Entrée en cache', formatTokensCompact(agg.cachedTokens)],
      [en ? 'Uncached input' : 'Entrée non cachée', formatTokensCompact(agg.uncachedTokens)],
      [en ? 'Output' : 'Sortie', formatTokensCompact(agg.outputTokens)],
      [en ? 'Cache savings' : 'Économies cache', formatCadAmount(agg.cacheSavingsCad, { en, compact: true })],
    ]) {
      const cell = el(doc, 'div', 'assistant-total-cell');
      cell.append(el(doc, 'span', 'small muted', lbl), el(doc, 'strong', '', val));
      totalsGrid.append(cell);
    }
    totalsSec.append(totalsGrid);
    body.append(totalsSec);

    // Proportional bar by type
    const barSec = el(doc, 'div', 'assistant-usage-section');
    barSec.append(el(doc, 'h4', 'assistant-usage-sec-title', isTokens
      ? (en ? 'Tokens by type' : 'Jetons par type')
      : (en ? 'Cost by type' : 'Coût par type')));
    const segs = isTokens
      ? [
          { label: `${en ? 'Input' : 'Entrée'} ${formatTokensCompact(agg.uncachedTokens)}`, value: agg.uncachedTokens, className: 'assistant-bar-seg-1' },
          { label: `${en ? 'Cache read' : 'Cache lu'} ${formatTokensCompact(agg.cachedTokens)}`, value: agg.cachedTokens, className: 'assistant-bar-seg-2' },
          { label: `${en ? 'Output' : 'Sortie'} ${formatTokensCompact(agg.outputTokens)}`, value: agg.outputTokens, className: 'assistant-bar-seg-3' },
        ]
      : [
          { label: `${en ? 'Input' : 'Entrée'} ${formatCadAmount(agg.inputCostCad, { en, compact: true })}`, value: agg.inputCostCad, className: 'assistant-bar-seg-1' },
          { label: `${en ? 'Cache read' : 'Cache lu'} ${formatCadAmount(agg.cacheCostCad, { en, compact: true })}`, value: agg.cacheCostCad, className: 'assistant-bar-seg-2' },
          { label: `${en ? 'Output' : 'Sortie'} ${formatCadAmount(agg.outputCostCad, { en, compact: true })}`, value: agg.outputCostCad, className: 'assistant-bar-seg-3' },
        ];
    barSec.append(buildStackedBarSvg(doc, segs));
    const legend = el(doc, 'div', 'assistant-bar-legend small muted');
    segs.forEach((s, idx) => {
      const item = el(doc, 'span', 'assistant-bar-legend-item');
      item.append(el(doc, 'span', `assistant-legend-swatch is-s${idx + 1}`), el(doc, 'span', '', s.label));
      legend.append(item);
    });
    barSec.append(legend);
    body.append(barSec);

    // Breakdown table (Model | Day)
    const bdSec = el(doc, 'div', 'assistant-usage-section');
    const bdHead = el(doc, 'div', 'assistant-usage-bd-head');
    bdHead.append(el(doc, 'h4', 'assistant-usage-sec-title', en ? 'Breakdown' : 'Répartition'));
    const bdToggle = el(doc, 'div', 'assistant-usage-seg');
    for (const [k, fr, enStr] of [
      ['model', 'Modèle', 'Model'],
      ['day', windowKey === '24h' ? 'Heure' : 'Jour', windowKey === '24h' ? 'Hour' : 'Day'],
    ]) {
      const b = el(doc, 'button', 'assistant-usage-seg-btn', en ? enStr : fr);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(breakdownTab === k));
      b.addEventListener('click', () => onStateChange({ breakdownTab: k }));
      bdToggle.append(b);
    }
    bdHead.append(bdToggle);
    bdSec.append(bdHead);

    const rowsWrap = el(doc, 'div', 'assistant-breakdown-list');
    if (breakdownTab === 'day') {
      const nonEmptyDays = [...agg.daily].reverse().filter((d) => d.messages > 0);
      if (!nonEmptyDays.length) {
        rowsWrap.append(el(doc, 'p', 'small muted', en ? 'No daily breakdown yet.' : 'Aucune donnée journalière pour le moment.'));
      } else {
        const maxDay = Math.max(...nonEmptyDays.map((d) => (isTokens ? d.totalTokens : d.costCad)), 0.0001);
        nonEmptyDays.forEach((d, idx) => {
          const pct = ((isTokens ? d.totalTokens : d.costCad) / maxDay) * 100;
          const row = el(doc, 'div', 'assistant-bd-row');
          const top = el(doc, 'div', 'assistant-bd-row-top');
          const bucketLabel = /^\d{4}-\d{2}-\d{2}T\d{2}$/.test(d.date)
            ? `${d.date.slice(0, 10)} · ${formatShortAxisDate(d.date, en)}`
            : d.date;
          top.append(
            el(doc, 'span', 'small muted', String(idx + 1)),
            el(doc, 'strong', 'small assistant-bd-name', bucketLabel),
            el(doc, 'span', 'small', formatCadAmount(d.costCad, { en, compact: true })),
            el(doc, 'span', 'small muted', `${d.messages} msg`),
            el(doc, 'span', 'small muted', formatTokensCompact(d.totalTokens)),
          );
          row.append(top, buildMiniProgressBarSvg(doc, pct, 'assistant-bar-seg-1'));
          rowsWrap.append(row);
        });
      }
    } else if (!agg.models.length) {
      rowsWrap.append(el(doc, 'p', 'small muted', en ? 'Send a message to start tracking per-model usage.' : 'Envoyez un message pour suivre l’utilisation par modèle.'));
    } else {
      agg.models.forEach((m, idx) => {
        const share = isTokens ? m.tokenShare : m.costShare;
        const row = el(doc, 'div', 'assistant-bd-row');
        const top = el(doc, 'div', 'assistant-bd-row-top');
        top.append(
          el(doc, 'span', 'small muted', String(idx + 1)),
          el(doc, 'strong', 'small assistant-bd-name', m.model),
          el(doc, 'span', 'small', formatCadAmount(m.costCad, { en, compact: true })),
          el(doc, 'span', 'small muted', `${share.toFixed(1)}%`),
          el(doc, 'span', 'small muted', formatTokensCompact(m.totalTokens)),
        );
        row.append(top, buildMiniProgressBarSvg(doc, share, m.provider === 'local' ? 'assistant-bar-seg-2' : 'assistant-bar-seg-1'));
        rowsWrap.append(row);
      });
    }
    bdSec.append(rowsWrap);
    body.append(bdSec);
  }

  panel.append(body);
  host.replaceChildren(panel);
}
