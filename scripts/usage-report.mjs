#!/usr/bin/env node
// Zero-Worker-invocation usage metrics report CLI & founder dashboard generator for Pharmasoins.
// Queries Cloudflare D1 directly via the D1 HTTP REST API or `npx wrangler@4 d1 execute --remote`.
//
//   node scripts/usage-report.mjs
//   node scripts/usage-report.mjs --json
//   node scripts/usage-report.mjs --html
//   node scripts/usage-report.mjs --public-json

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPublicUsageSnapshot, queryUsageSummary } from '../cloudflare/worker/usage-metrics.mjs';
import { fetchStripeDonationsSummary } from '../cloudflare/worker/stripe-donations.mjs';
import { buildTransparencyEconomics, computeClinicalImpact } from '../cloudflare/worker/transparency-economics.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DB = 'pharmasoins-remote-vault';
const DEFAULT_HTML_OUT = path.join('.tmp-usage', 'pharmasoins-usage-report.html');
const MIGRATION_REL = path.join('cloudflare', 'remote-vault-migrations', '0003_usage_metrics.sql');
const IS_WINDOWS = process.platform === 'win32';
const NPX = IS_WINDOWS ? 'npx.cmd' : 'npx';
const WRANGLER = ['--yes', 'wrangler@4'];

export function usageText() {
  return `Usage:
  node scripts/usage-report.mjs [options]

Options:
  --json                 Print raw JSON usage summary
  --html [path]          Generate a self-contained HTML dashboard (default: ${DEFAULT_HTML_OUT})
  --open                 Generate the HTML dashboard and open it in the default browser
  --public-json [path]   Output buildPublicUsageSnapshot JSON (stdout if omitted)
  --migrate              Apply 0003_usage_metrics.sql to remote D1 before querying
  --db <name>            D1 database name for Wrangler mode / auto-discovery (default: ${DEFAULT_DB})
  --days <n>             Summary lookback window in days, 1-365 (default: 30)
  --help, -h             Show this help

Authentication (zero Worker invocations):
  Option 1: CLOUDFLARE_API_TOKEN (auto-resolves account & D1 ID) + optional CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_D1_DATABASE_ID
  Option 2: Authenticated Wrangler CLI (npx wrangler@4 login)`;
}

export function parseArgs(argv) {
  const opts = {
    json: false,
    html: null,
    open: false,
    publicJson: null,
    migrate: false,
    help: false,
    db: DEFAULT_DB,
    days: 30,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '--json': opts.json = true; break;
      case '--migrate': opts.migrate = true; break;
      case '--open':
        opts.open = true;
        if (!opts.html) opts.html = DEFAULT_HTML_OUT;
        break;
      case '--html': {
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          opts.html = next;
          i += 1;
        } else {
          opts.html = DEFAULT_HTML_OUT;
        }
        break;
      }
      case '--public-json': {
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          opts.publicJson = next;
          i += 1;
        } else {
          opts.publicJson = '-';
        }
        break;
      }
      case '--db': opts.db = argv[i + 1] ?? opts.db; i += 1; break;
      case '--days': {
        const parsed = Number(argv[i + 1]);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 365) {
          opts.days = Math.trunc(parsed);
        }
        i += 1;
        break;
      }
      case '--help':
      case '-h': opts.help = true; break;
      default:
        console.warn(`Ignoring unknown argument: ${arg}`);
    }
  }
  return opts;
}

export function formatSqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) throw new Error('Invalid SQL numeric parameter');
    return String(Math.trunc(val));
  }
  if (typeof val === 'string') {
    if (/[\u0000]/.test(val)) throw new Error('Invalid null byte in SQL string parameter');
    return `'${val.replace(/'/g, "''")}'`;
  }
  throw new Error(`Unsupported SQL parameter type: ${typeof val}`);
}

export function bindSqlLiterals(sql, params = []) {
  let out = String(sql);
  for (let idx = params.length; idx >= 1; idx -= 1) {
    out = out.replaceAll(`?${idx}`, formatSqlLiteral(params[idx - 1]));
  }
  return out;
}

function parseWranglerJsonOutput(rawText) {
  const text = String(rawText ?? '').trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) {
    throw new Error(text.slice(0, 300) || 'Empty Wrangler JSON output');
  }
  const parsed = JSON.parse(text.slice(start, end + 1));
  const entry = Array.isArray(parsed) ? parsed[0] : parsed;
  return Array.isArray(entry?.results) ? entry.results : [];
}

function runWrangler(args, timeout = 90_000) {
  return spawnSync(NPX, [...WRANGLER, ...args], {
    cwd: ROOT,
    shell: IS_WINDOWS,
    encoding: 'utf8',
    timeout,
    stdio: 'pipe',
  });
}

function createWranglerD1Adapter(dbName) {
  const execSql = async (sql, params = []) => {
    const rendered = bindSqlLiterals(sql, params).replace(/\s+/g, ' ').trim();
    const res = runWrangler(['d1', 'execute', dbName, '--remote', '--json', '--command', rendered]);
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(combined || `Wrangler exited with code ${res.status}`);
    }
    return parseWranglerJsonOutput(res.stdout);
  };
  return {
    mode: `wrangler (${dbName})`,
    async applyMigration(migrationFile) {
      const rel = path.relative(ROOT, migrationFile);
      const res = runWrangler(['d1', 'execute', dbName, '--remote', '--yes', '--file', rel]);
      if (res.error) throw res.error;
      if (res.status !== 0) {
        const msg = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
        throw new Error(msg || `Migration failed (${res.status})`);
      }
    },
    prepare(sql) {
      let args = [];
      return {
        bind(...binds) { args = binds; return this; },
        async first() {
          const rows = await execSql(sql, args);
          return rows[0] ?? null;
        },
        async all() {
          const results = await execSql(sql, args);
          return { results };
        },
        async run() {
          await execSql(sql, args);
          return { success: true };
        },
      };
    },
  };
}

export async function resolveCloudflareD1Ids({
  apiToken,
  accountId = '',
  databaseId = '',
  dbName = DEFAULT_DB,
  fetchImpl = fetch,
}) {
  let resolvedAccountId = String(accountId ?? '').trim();
  let resolvedDatabaseId = String(databaseId ?? '').trim();
  const headers = { authorization: `Bearer ${apiToken}` };

  if (!resolvedAccountId) {
    const res = await fetchImpl('https://api.cloudflare.com/client/v4/accounts?per_page=10', { headers });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !Array.isArray(data.result) || data.result.length === 0) {
      throw new Error('Unable to resolve CLOUDFLARE_ACCOUNT_ID from CLOUDFLARE_API_TOKEN');
    }
    resolvedAccountId = String(data.result[0].id ?? '').trim();
  }

  if (!resolvedDatabaseId) {
    const res = await fetchImpl(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(resolvedAccountId)}/d1/database?name=${encodeURIComponent(dbName)}`,
      { headers },
    );
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success || !Array.isArray(data.result)) {
      throw new Error(`Unable to resolve D1 database ID for ${dbName}`);
    }
    const exact = data.result.find((d) => d?.name === dbName) ?? data.result[0];
    resolvedDatabaseId = String(exact?.uuid ?? exact?.id ?? '').trim();
    if (!resolvedDatabaseId) {
      throw new Error(`D1 database not found: ${dbName}`);
    }
  }

  return { accountId: resolvedAccountId, databaseId: resolvedDatabaseId };
}

export function createRestD1Adapter({ accountId, databaseId, apiToken, fetchImpl = fetch }) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`;
  const execSql = async (sql, params = []) => {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiToken}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ sql, params }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.success) {
      const msg = data?.errors?.map((e) => e?.message).filter(Boolean).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare D1 API error: ${msg}`);
    }
    const first = Array.isArray(data.result) ? data.result[0] : data.result;
    return Array.isArray(first?.results) ? first.results : [];
  };
  return {
    mode: `D1 REST API (${databaseId})`,
    async applyMigration(migrationFile) {
      const sql = fs.readFileSync(migrationFile, 'utf8');
      await execSql(sql, []);
    },
    prepare(sql) {
      let args = [];
      return {
        bind(...binds) { args = binds; return this; },
        async first() {
          const rows = await execSql(sql, args);
          return rows[0] ?? null;
        },
        async all() {
          const results = await execSql(sql, args);
          return { results };
        },
        async run() {
          await execSql(sql, args);
          return { success: true };
        },
      };
    },
  };
}

function n(value) {
  const v = Number(value);
  return Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cad(amount) {
  const num = Number(amount);
  return Number.isFinite(num) ? `$${num.toFixed(2)} CAD` : '—';
}

export function formatUsageReport(
  summary,
  {
    source = 'remote D1',
    impact = computeClinicalImpact(summary),
    economics = buildTransparencyEconomics({ summary }),
  } = {},
) {
  const p = summary?.pharmacies ?? {};
  const f = summary?.folders ?? {};
  const tr = summary?.trials ?? {};
  const c = summary?.consultations ?? {};
  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};
  const winLabel = `${summary?.windowDays ?? 30}d`;
  const aiWin = n(w.aiAnalyses) + n(w.aiAssists) + n(w.aiQuestions) + n(w.aiTranslations);
  const aiAll = n(t.aiAnalyses) + n(t.aiAssists) + n(t.aiQuestions) + n(t.aiTranslations);

  const lines = [
    `Pharmasoins Usage Report (${source})`,
    `Generated: ${summary?.updatedAt ?? new Date().toISOString()}`,
    '',
    'Pharmasoins Folders & Attempts (distinct double-hashed workspaces):',
    `  Folders created (today/7d/30d/all): ${n(f.createdToday)} / ${n(f.created7d)} / ${n(f.created30d)} / ${n(f.createdAllTime)}`,
    `  Folders opened (today/7d/30d/all):  ${n(f.activeToday)} / ${n(f.active7d)} / ${n(f.active30d)} / ${n(f.activeAllTime)}`,
    `  Test mode trials (${winLabel}/all/sessions): ${n(tr.startedWindow)} / ${n(tr.startedAllTime)} / ${n(tr.distinctSessionsAllTime)}`,
    '',
    'Pharmacies (public-inbox & remote mailboxes):',
    `  Active today (UTC):      ${n(p.activeToday)}`,
    `  Active last 7 days:      ${n(p.active7d)}`,
    `  Active last 30 days:     ${n(p.active30d)}`,
    `  All-time recorded:       ${n(p.allTime)}`,
    `  Cloud mirror accounts:   ${n(p.cloudMirrorAccounts)}`,
    `  Live inbox sessions now: ${n(p.liveSessionsNow)}`,
    `  Active remote sessions:  ${n(p.activeRemoteSessionsNow)} (${n(p.trustedRemoteDevicesNow)} trusted devices)`,
    '',
    `Clinical Activity (${winLabel} / all-time):`,
    `  Consultations created:   ${n(c.createdWindow ?? w.consultationsCreated)} / ${n(c.createdAllTime ?? t.consultationsCreated)}`,
    `  Consultations solved:    ${n(c.completedWindow ?? w.consultationsCompleted)} / ${n(c.completedAllTime ?? t.consultationsCompleted)} (${n(c.resolutionRateAllTimePct)}% solved)`,
    `  Follow-ups created:      ${n(w.followupsCreated)} / ${n(t.followupsCreated)}`,
    `  Follow-ups completed:    ${n(w.followupsCompleted)} / ${n(t.followupsCompleted)}`,
    `  Vaccinations recorded:   ${n(w.vaccinationsRecorded)} / ${n(t.vaccinationsRecorded)}`,
    `  Patient submissions:     ${n(w.patientSubmissions)} / ${n(t.patientSubmissions)}`,
    `  Direct SMS links:        ${n(w.directLinksSms)} / ${n(t.directLinksSms)}`,
    `  Direct Email links:      ${n(w.directLinksEmail)} / ${n(t.directLinksEmail)}`,
    `  Email receipts:          ${n(w.emailReceipts)} / ${n(t.emailReceipts)}`,
    `  Short links (/p/*):      ${n(w.shortLinksOpened)} / ${n(t.shortLinksOpened)}`,
    `  Backups exported:        ${n(w.backupsExported)} / ${n(t.backupsExported)}`,
    `  Remote enroll / logins:  ${n(w.remoteEnrollments)} / ${n(t.remoteEnrollments)} enroll | ${n(w.remoteLogins)} / ${n(t.remoteLogins)} logins`,
    `  Feedback submitted:      ${n(w.feedbackSubmitted)} / ${n(t.feedbackSubmitted)}`,
    '',
    `AI Clinical Assistance (${winLabel} / all-time):`,
    `  Analyses:                ${n(w.aiAnalyses)} / ${n(t.aiAnalyses)}`,
    `  Workflow assists:        ${n(w.aiAssists)} / ${n(t.aiAssists)}`,
    `  Adaptive questions:      ${n(w.aiQuestions)} / ${n(t.aiQuestions)}`,
    `  Translations:            ${n(w.aiTranslations)} / ${n(t.aiTranslations)}`,
    `  Total AI calls:          ${aiWin} / ${aiAll}`,
    '',
    'Quebec Pharmacy Impact (cumulative estimates):',
    `  Pharmacies / folders:    ${n(impact?.pharmaciesReachedAllTime)} pharmacies / ${n(impact?.foldersCreatedTotal)} folders`,
    `  Clinical actions:        ${n(impact?.totalClinicalActions)} (${n(impact?.patientSubmissions)} QR · ${n(impact?.consultationsCompleted)} solved · ${n(impact?.followupsCompleted)} FU · ${n(impact?.vaccinationsRecorded)} vacc · ${aiAll} AI)`,
    `  Est. clinical time saved: ${impact?.estimatedHoursSaved ?? 0} hrs (${impact?.estimatedMinutesSaved ?? 0} min)`,
    '',
    `Operating Costs vs. Donations (${economics?.period?.startDate ?? '2026-11-07'}, ${economics?.period?.daysActive ?? 1}d / ${economics?.period?.monthsActive ?? 1} mo):`,
  ];
  for (const item of economics?.costItems ?? []) {
    lines.push(`  - ${item.labelEn.padEnd(46)} ${cad(item.monthlyCad).padStart(12)}/mo | ${cad(item.cumulativeCad).padStart(14)} cum.`);
  }
  const vt = economics?.volunteerTime ?? {};
  const don = economics?.donations ?? {};
  lines.push(
    `  Direct costs subtotal:   ${cad(economics?.directCosts?.monthlyRunRateCad)}/mo | ${cad(economics?.directCosts?.cumulativeCad)} cumulative`,
    `  Founder volunteer time:  ${vt.commits ?? 0} commits (${vt.activeDays ?? 0} active days, ~${vt.estimatedHours ?? 0} hrs @ ${cad(vt.hourlyRateCad)}/hr = ${cad(vt.estimatedValueCad)})`,
    `  Total economic cost:     ${cad(economics?.totalEconomicCostCad)}`,
    `  Donations received:      ${cad(don.netCad)} net (${cad(don.grossCad)} gross - ${cad(don.stripeFeesCad)} processing fees, ${don.donationCount ?? 0} donations, online donations: ${don.stripeStatus})`,
    `  Direct cost coverage:    ${don.coverageDirectPct ?? 0}% (founder out-of-pocket: ${cad(don.founderOutOfPocketCad)})`,
  );
  const daily = Array.isArray(summary?.daily) ? summary.daily : [];
  if (daily.length > 0) {
    lines.push('', 'Recent UTC days:');
    lines.push('  Day         | Phm | FldNew | FldAct | Test | Cons+ | Solved | Forms | AI');
    lines.push('  ------------+-----+--------+--------+------+-------+--------+-------+----');
    for (const row of daily) {
      const aiDay = row.aiTotal !== undefined
        ? n(row.aiTotal)
        : (n(row.aiAnalyses) + n(row.aiAssists) + n(row.aiQuestions) + n(row.aiTranslations));
      lines.push(
        `  ${String(row.day).padEnd(11)} | ${String(n(row.pharmaciesActive)).padStart(3)} | ${String(n(row.foldersCreated)).padStart(6)} | ${String(n(row.foldersActive)).padStart(6)} | ${String(n(row.testModeStarted)).padStart(4)} | ${String(n(row.consultationsCreated)).padStart(5)} | ${String(n(row.consultationsCompleted)).padStart(6)} | ${String(n(row.patientSubmissions)).padStart(5)} | ${String(aiDay).padStart(2)}`,
      );
    }
  } else {
    lines.push('', 'No daily metric rows recorded yet.');
  }
  return lines.join('\n');
}

function renderTrendSvg(dailyDesc) {
  const rows = [...(Array.isArray(dailyDesc) ? dailyDesc : [])].slice(0, 14).reverse();
  if (!rows.length) {
    return '<p class="muted">No daily activity recorded in this window yet.</p>';
  }
  const w = 720;
  const h = 190;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const chartW = w - padL - padR;
  const chartH = h - padT - padB;
  const maxVal = Math.max(
    1,
    ...rows.map((r) => Math.max(n(r.consultationsCreated), n(r.consultationsCompleted), n(r.foldersActive), n(r.patientSubmissions))),
  );
  const slotW = chartW / rows.length;
  const barW = Math.max(4, Math.min(18, Math.floor((slotW - 6) / 2)));

  const bars = [];
  const linePts = [];
  const labels = [];
  rows.forEach((row, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const cH = (n(row.consultationsCreated) / maxVal) * chartH;
    const sH = (n(row.consultationsCompleted) / maxVal) * chartH;
    const fy = padT + chartH - (n(row.foldersActive) / maxVal) * chartH;
    bars.push(`<rect x="${(cx - barW - 1).toFixed(1)}" y="${(padT + chartH - cH).toFixed(1)}" width="${barW}" height="${cH.toFixed(1)}" rx="3" fill="#0f766e" opacity="0.85"><title>${escapeHtml(row.day)}: ${n(row.consultationsCreated)} created</title></rect>`);
    bars.push(`<rect x="${(cx + 1).toFixed(1)}" y="${(padT + chartH - sH).toFixed(1)}" width="${barW}" height="${sH.toFixed(1)}" rx="3" fill="#2563eb" opacity="0.85"><title>${escapeHtml(row.day)}: ${n(row.consultationsCompleted)} solved</title></rect>`);
    linePts.push(`${cx.toFixed(1)},${fy.toFixed(1)}`);
    if (idx === 0 || idx === rows.length - 1 || idx % Math.ceil(rows.length / 5) === 0) {
      labels.push(`<text x="${cx.toFixed(1)}" y="${h - 8}" text-anchor="middle" font-size="10" fill="#526574">${escapeHtml(String(row.day).slice(5))}</text>`);
    }
  });

  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="14-day Pharmasoins trend chart">
    <line x1="${padL}" y1="${padT + chartH}" x2="${w - padR}" y2="${padT + chartH}" stroke="#d5e2ea" stroke-width="1"/>
    <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" font-size="10" fill="#526574">${maxVal}</text>
    <text x="${padL - 6}" y="${padT + chartH}" text-anchor="end" font-size="10" fill="#526574">0</text>
    ${bars.join('')}
    <polyline fill="none" stroke="#d97706" stroke-width="2" points="${linePts.join(' ')}"/>
    ${labels.join('')}
  </svg>`;
}

export function renderUsageHtmlReport(
  summary,
  {
    source = 'remote D1',
    impact = computeClinicalImpact(summary),
    economics = buildTransparencyEconomics({ summary }),
  } = {},
) {
  const p = summary?.pharmacies ?? {};
  const f = summary?.folders ?? {};
  const tr = summary?.trials ?? {};
  const c = summary?.consultations ?? {};
  const t = summary?.totals ?? {};
  const w = summary?.last30d ?? {};
  const daily = Array.isArray(summary?.daily) ? summary.daily : [];
  const aiAll = n(t.aiAnalyses) + n(t.aiAssists) + n(t.aiQuestions) + n(t.aiTranslations);

  const cards = [
    ['Folders created (all-time)', n(f.createdAllTime), `${n(f.created30d)} last 30d · ${n(f.active30d)} active folders (30d)`],
    ['Test mode trials (all-time)', n(tr.startedAllTime), `${n(tr.distinctSessionsAllTime)} distinct trial sessions`],
    ['Consultations created / solved', `${n(c.createdAllTime)} / ${n(c.completedAllTime)}`, `${n(c.resolutionRateAllTimePct)}% solved · ${n(c.completedWindow)} solved (${n(summary?.windowDays || 30)}d)`],
    ['Active pharmacies (30d / all)', `${n(p.active30d)} / ${n(p.allTime)}`, `${n(p.cloudMirrorAccounts)} remote accounts · ${n(p.activeRemoteSessionsNow)} live remote`],
    ['Follow-ups & vaccinations', `${n(t.followupsCompleted)} / ${n(t.vaccinationsRecorded)}`, `${n(t.followupsCreated)} follow-ups created · ${n(t.patientSubmissions)} QR forms`],
    ['AI assistance (total)', aiAll, `${n(t.aiAnalyses)} analyses · ${n(t.aiAssists)} assists · ${n(t.aiQuestions)} Q&amp;A · ${n(t.aiTranslations)} trans.`],
  ];

  const cardHtml = cards.map(([label, value, sub]) => (
    `<article class="kpi"><div class="kpi-label">${escapeHtml(label)}</div><div class="kpi-val">${escapeHtml(String(value))}</div><div class="kpi-sub">${sub}</div></article>`
  )).join('');

  const rowHtml = daily.map((row) => {
    const aiDay = row.aiTotal !== undefined
      ? n(row.aiTotal)
      : (n(row.aiAnalyses) + n(row.aiAssists) + n(row.aiQuestions) + n(row.aiTranslations));
    return `<tr>
      <td>${escapeHtml(row.day)}</td>
      <td>${n(row.pharmaciesActive)}</td>
      <td>${n(row.foldersCreated)}</td>
      <td>${n(row.foldersActive)}</td>
      <td>${n(row.testModeStarted)}</td>
      <td>${n(row.consultationsCreated)}</td>
      <td>${n(row.consultationsCompleted)}</td>
      <td>${n(row.followupsCompleted)}</td>
      <td>${n(row.vaccinationsRecorded)}</td>
      <td>${n(row.patientSubmissions)}</td>
      <td>${aiDay}</td>
    </tr>`;
  }).join('');

  const costRowHtml = (economics?.costItems ?? []).map((item) => `<tr>
    <td>${escapeHtml(item.labelEn)}</td>
    <td style="text-align:left">${escapeHtml(item.formulaEn)}</td>
    <td>${escapeHtml(cad(item.monthlyCad))}</td>
    <td>${escapeHtml(cad(item.cumulativeCad))}</td>
  </tr>`).join('');
  const vt = economics?.volunteerTime ?? {};
  const don = economics?.donations ?? {};

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pharmasoins Zero-PHI Usage Dashboard</title>
<style>
  body{margin:0;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f7fa;color:#11212c}
  .wrap{max-width:1080px;margin:0 auto}
  header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:18px}
  h1{margin:0;font-size:1.5rem;color:#084c47}
  .meta{font-size:0.85rem;color:#526574}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin-bottom:18px}
  .kpi,.card{background:#fff;border:1px solid #d9e4ec;border-radius:12px;padding:14px 16px}
  .kpi-label{font-size:0.82rem;color:#526574;font-weight:600}
  .kpi-val{font-size:1.65rem;font-weight:800;color:#0e2534;margin:4px 0}
  .kpi-sub{font-size:0.8rem;color:#526574}
  .legend{display:flex;flex-wrap:wrap;gap:14px;font-size:0.82rem;color:#3e5260;margin-bottom:8px}
  .dot{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px}
  table{width:100%;border-collapse:collapse;font-size:0.84rem;margin-top:8px}
  th,td{padding:7px 8px;border-bottom:1px solid #e6edf3;text-align:right}
  th:first-child,td:first-child{text-align:left}
  th{color:#3e5260;font-weight:600;background:#f8fbfd}
  .muted{color:#526574;font-size:0.85rem}
  .foot{margin-top:14px;font-size:0.78rem;color:#526574}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Pharmasoins · Zero-PHI Usage Dashboard</h1>
      <div class="meta">Source: ${escapeHtml(source)} · Generated: ${escapeHtml(summary?.updatedAt ?? new Date().toISOString())} · Window: ${n(summary?.windowDays || 30)} days</div>
    </div>
    <div class="meta">Double-hashed opaque metrics only · Zero PHI/PII</div>
  </header>
  <section class="grid">${cardHtml}</section>
  <section class="card" style="margin-bottom:16px">
    <h2 style="margin:0 0 8px;font-size:1rem">Impact &amp; Operating Costs vs. Donations Received</h2>
    <p class="muted" style="margin:0 0 10px">
      Est. clinical time saved: <strong>${escapeHtml(String(impact?.estimatedHoursSaved ?? 0))} hrs</strong> (${n(impact?.totalClinicalActions)} actions across ${n(impact?.pharmaciesReachedAllTime)} pharmacies) ·
      Direct costs: <strong>${escapeHtml(cad(economics?.directCosts?.cumulativeCad))}</strong> (${escapeHtml(cad(economics?.directCosts?.monthlyRunRateCad))}/mo) ·
      Net donations: <strong>${escapeHtml(cad(don.netCad))}</strong> (${escapeHtml(String(don.coverageDirectPct ?? 0))}% direct coverage; founder out-of-pocket: <strong>${escapeHtml(cad(don.founderOutOfPocketCad))}</strong>)
    </p>
    <div style="overflow-x:auto">
      <table>
        <thead><tr><th>Cost Line Item</th><th style="text-align:left">Formula</th><th>Monthly</th><th>Cumulative</th></tr></thead>
        <tbody>
          ${costRowHtml}
          <tr style="font-weight:700;background:#eef5fc"><td colspan="2" style="text-align:left">Subtotal — Direct infrastructure &amp; tool costs</td><td>${escapeHtml(cad(economics?.directCosts?.monthlyRunRateCad))}</td><td>${escapeHtml(cad(economics?.directCosts?.cumulativeCad))}</td></tr>
          <tr><td>Founder volunteer time (${n(vt.commits)} commits · ${n(vt.activeDays)} days · ${n(vt.estimatedHours)} hrs)</td><td style="text-align:left">Estimated GitHub sessions × ${escapeHtml(cad(vt.hourlyRateCad))}/hr</td><td>—</td><td>${escapeHtml(cad(vt.estimatedValueCad))}</td></tr>
          <tr style="font-weight:700;background:#e6f4f1"><td colspan="2" style="text-align:left">Total economic cost (direct + volunteer time)</td><td>—</td><td>${escapeHtml(cad(economics?.totalEconomicCostCad))}</td></tr>
        </tbody>
      </table>
    </div>
  </section>
  <section class="card" style="margin-bottom:16px">
    <h2 style="margin:0 0 8px;font-size:1rem">Recent 14-day Trend</h2>
    <div class="legend">
      <span><i class="dot" style="background:#0f766e"></i>Consultations created</span>
      <span><i class="dot" style="background:#2563eb"></i>Consultations solved</span>
      <span><i class="dot" style="background:#d97706"></i>Active folders</span>
    </div>
    ${renderTrendSvg(daily)}
  </section>
  <section class="card">
    <h2 style="margin:0 0 8px;font-size:1rem">Daily UTC Breakdown (${n(w.remoteEnrollments)} remote enrolls · ${n(w.remoteLogins)} remote logins · ${n(w.emailReceipts)} email receipts · ${n(t.backupsExported)} backups)</h2>
    <div style="overflow-x:auto">
      <table>
        <thead><tr><th>Day (UTC)</th><th>Pharmacies</th><th>Folders+</th><th>Folders Act.</th><th>Trials</th><th>Cons+</th><th>Solved</th><th>FU Done</th><th>Vacc</th><th>QR Forms</th><th>AI</th></tr></thead>
        <tbody>${rowHtml || '<tr><td colspan="11">No daily rows yet</td></tr>'}</tbody>
      </table>
    </div>
  </section>
  <p class="foot">Note: Workstations with strict offline mode enabled or telemetry opted-out in Settings are excluded automatically.</p>
</div>
</body>
</html>`;
}

function openFileInBrowser(targetPath) {
  try {
    if (IS_WINDOWS) {
      const child = spawn('cmd.exe', ['/d', '/c', 'start', '', targetPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      return true;
    }
    const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(cmd, [targetPath], { detached: true, stdio: 'ignore' });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(usageText());
    return;
  }

  const token = String(process.env.CLOUDFLARE_API_TOKEN ?? '').trim();
  let accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim();
  let databaseId = String(process.env.CLOUDFLARE_D1_DATABASE_ID ?? '').trim();

  if (token && (!accountId || !databaseId)) {
    ({ accountId, databaseId } = await resolveCloudflareD1Ids({
      apiToken: token,
      accountId,
      databaseId,
      dbName: opts.db,
    }));
  }

  const adapter = (token && accountId && databaseId)
    ? createRestD1Adapter({ accountId, databaseId, apiToken: token })
    : createWranglerD1Adapter(opts.db);

  try {
    if (opts.migrate) {
      const migPath = path.join(ROOT, MIGRATION_REL);
      await adapter.applyMigration(migPath);
    }
    const [summary, stripeDonations] = await Promise.all([
      queryUsageSummary(adapter, { days: opts.days }),
      fetchStripeDonationsSummary(process.env),
    ]);
    const impact = computeClinicalImpact(summary);
    const economics = buildTransparencyEconomics({
      summary,
      stripeDonations,
      env: process.env,
      publicMode: false,
    });
    if (opts.html) {
      const target = path.resolve(ROOT, opts.html);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(
        target,
        renderUsageHtmlReport(summary, { source: adapter.mode, impact, economics }),
        'utf8',
      );
      console.log(`Generated HTML usage dashboard: ${target}`);
      if (opts.open) {
        const launched = openFileInBrowser(target);
        console.log(launched ? 'Opened dashboard in your default browser.' : 'Open the generated HTML file manually in your browser.');
      }
    }
    if (opts.publicJson) {
      const snap = JSON.stringify(buildPublicUsageSnapshot(summary), null, 2);
      if (opts.publicJson === '-') {
        console.log(snap);
      } else {
        const target = path.resolve(ROOT, opts.publicJson);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${snap}\n`, 'utf8');
        console.log(`Generated public usage snapshot: ${target}`);
      }
    }
    if (opts.json) {
      console.log(JSON.stringify({ summary, impact, economics }, null, 2));
    } else if (!opts.html && !opts.publicJson) {
      console.log(formatUsageReport(summary, { source: adapter.mode, impact, economics }));
    }
  } catch (err) {
    const msg = String(err?.message || err);
    if (/not authenticated|not logged in|please run.*login|CLOUDFLARE_API_TOKEN/i.test(msg)) {
      console.error('Unable to query Cloudflare D1: Wrangler is not authenticated and D1 REST env vars are not set.');
      console.error('Run either:');
      console.error('  npx wrangler@4 login');
      console.error('or set CLOUDFLARE_API_TOKEN (with optional CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_DATABASE_ID).');
    } else {
      console.error(`Usage report failed: ${msg}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
