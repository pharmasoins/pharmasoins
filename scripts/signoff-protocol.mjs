#!/usr/bin/env node
/**
 * Pharmasoins human pharmacist clinical sign-off helper & review-packet generator.
 *
 * Strictly enforces AGENTS.md Rule 2: protocols stay `community-proposed` /
 * `automatically curated; not human verified` unless `--apply` AND explicit
 * `--confirm-human-pharmacist-review` are passed with a human pharmacist reviewer name.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateClinicalProtocol } from '../clinical/shared/protocols.mjs';
import { compileAll, pushCompiledAssetsOverSsh } from './compile-protocols-to-dkg.mjs';
import { pharmasoinsGraphId } from './dkg.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const SAFE_PROTOCOL_ID_RE = /^[a-z0-9][a-z0-9._-]{0,120}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const AUTOMATED_REVIEWER_RE = /^(?:ai|bot|llm|agent|auto|automated|system|script|claude|gpt|gemini|openbot)\b/i;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function locText(value, lang = 'fr') {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const primary = typeof value[lang] === 'string' ? value[lang].trim() : '';
    if (primary) return primary;
    const alt = lang === 'fr' ? value.en : value.fr;
    if (typeof alt === 'string' && alt.trim()) return alt.trim();
  }
  return '';
}

function escapeMdCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function updateBuildReportSignoffRow(reportPath, protocolId, reviewStatus) {
  if (!reportPath || !fs.existsSync(reportPath)) return false;
  const content = fs.readFileSync(reportPath, 'utf8');
  const lineRe = new RegExp(
    `^(\\|\\s*)\\[[ xX]\\](\\s*\\|\\s*\`${escapeRegExp(protocolId)}\`\\s*\\|.*\\|\\s*\`)(?:community-proposed|pharmacist-verified)(\`\\s*\\|)$`,
    'gm',
  );
  let replaced = false;
  const updated = content.replace(lineRe, (_full, p1, p2, p3) => {
    replaced = true;
    const mark = reviewStatus === 'pharmacist-verified' ? '[x]' : '[ ]';
    return `${p1}${mark}${p2}${reviewStatus}${p3}`;
  });
  if (replaced && updated !== content) {
    fs.writeFileSync(reportPath, updated, 'utf8');
  }
  return replaced;
}

/**
 * Promote a single protocol JSON from community-proposed to pharmacist-verified
 * only after explicit human pharmacist review confirmation.
 */
export function applyProtocolSignoff({
  root = ROOT,
  protocolId,
  reviewer = '',
  reviewDate = todayUtc(),
  notes = '',
  apply = false,
  confirmHumanReview = false,
  reportPath = null,
} = {}) {
  if (typeof protocolId !== 'string' || !SAFE_PROTOCOL_ID_RE.test(protocolId.trim())) {
    throw new Error(`Invalid protocolId: "${String(protocolId ?? '')}"`);
  }
  const cleanId = protocolId.trim();
  const cleanDate = typeof reviewDate === 'string' ? reviewDate.trim() : '';
  if (!ISO_DATE_RE.test(cleanDate)) {
    throw new Error(`Invalid reviewDate (expected YYYY-MM-DD): "${cleanDate}"`);
  }

  const filePath = path.join(root, 'protocols', 'conditions', `${cleanId}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Protocol file not found for id "${cleanId}"`);
  }

  const cleanReviewer = typeof reviewer === 'string' ? reviewer.trim() : '';
  const cleanNotes = typeof notes === 'string' ? notes.trim() : '';

  if (apply) {
    if (confirmHumanReview !== true) {
      throw new Error('Refusing --apply without explicit --confirm-human-pharmacist-review confirmation');
    }
    if (cleanReviewer.length < 3) {
      throw new Error('Reviewer name (minimum 3 characters, e.g. "Nom, pharmacien(ne) OPQ #XXXXX") is required for --apply');
    }
    if (AUTOMATED_REVIEWER_RE.test(cleanReviewer)) {
      throw new Error(`Automated reviewer identity "${cleanReviewer}" cannot certify pharmacist review`);
    }
  } else if (cleanReviewer && AUTOMATED_REVIEWER_RE.test(cleanReviewer)) {
    throw new Error(`Automated reviewer identity "${cleanReviewer}" cannot certify pharmacist review`);
  }

  const current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const updated = structuredClone(current);
  updated.verificationStatus = 'pharmacist-verified';
  updated.provenance = {
    ...(updated.provenance && typeof updated.provenance === 'object' ? updated.provenance : {}),
    humanVerification: 'pharmacist-verified',
    curationMode: 'pharmacist-verified',
    lastReviewedAt: cleanDate,
    reviewedBy: cleanReviewer || 'Dry-Run Preview Reviewer (OPQ #00000)',
    ...(cleanNotes ? { reviewNotes: cleanNotes } : {}),
  };

  const validation = validateClinicalProtocol(updated);
  if (!validation.ok) {
    throw new Error(`Signed protocol "${cleanId}" failed validation: ${validation.errors.join('; ')}`);
  }

  const resolvedReportPath = reportPath || path.join(root, 'docs', 'pharmasoins-cg-build-report.md');
  let reportRowUpdated = false;

  if (apply) {
    fs.writeFileSync(filePath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
    reportRowUpdated = updateBuildReportSignoffRow(resolvedReportPath, cleanId, 'pharmacist-verified');
  }

  return {
    ok: true,
    applied: Boolean(apply),
    protocolId: cleanId,
    verificationStatus: apply ? updated.verificationStatus : current.verificationStatus,
    proposedStatus: updated.verificationStatus,
    reviewDate: cleanDate,
    reviewer: apply ? cleanReviewer : cleanReviewer || null,
    reportRowUpdated,
    validation,
  };
}

function loadV2Protocols(root) {
  const condDir = path.join(root, 'protocols', 'conditions');
  if (!fs.existsSync(condDir)) return [];
  const files = fs.readdirSync(condDir).filter((f) => f.endsWith('.json')).sort();
  const loaded = files.map((file) => JSON.parse(fs.readFileSync(path.join(condDir, file), 'utf8')));
  return loaded.filter((p) => p?.schemaVersion === 'pharmasoins-protocol-v2');
}

function summarizeWaveBucket(protocols, packet) {
  const total = protocols.length;
  const verified = protocols.filter((p) => p.verificationStatus === 'pharmacist-verified').length;
  return {
    total,
    verified,
    pending: total - verified,
    packet,
  };
}

/**
 * Summarize human pharmacist sign-off status across all v2 protocol JSON files and waves.
 */
export function summarizeSignoffStatus({ root = ROOT } = {}) {
  const v2 = loadV2Protocols(root);
  const total = v2.length;
  const verified = v2.filter((p) => p.verificationStatus === 'pharmacist-verified').length;
  return {
    ok: true,
    total,
    verified,
    pending: total - verified,
    waves: {
      wave1: summarizeWaveBucket(v2.filter((p) => p.framework === 'PL67'), 'docs/signoff-wave1-pl67.md'),
      wave2: summarizeWaveBucket(v2.filter((p) => p.framework === 'chronic-adjustment'), 'docs/signoff-wave2-chronic.md'),
      'wave3-pl31': summarizeWaveBucket(v2.filter((p) => p.framework === 'PL31'), 'docs/signoff-wave3-pl31.md'),
      'wave3-pl41': summarizeWaveBucket(v2.filter((p) => p.framework === 'PL41'), 'docs/signoff-wave3-pl41.md'),
    },
  };
}

function loadWaveProtocols(root, wave) {
  const v2 = loadV2Protocols(root);

  let filtered;
  let waveLabel;
  if (wave === 'wave1') {
    filtered = v2.filter((p) => p.framework === 'PL67');
    waveLabel = 'Wave 1 — Bill 67 (`PL 67`, Minor Ailments & Screening)';
  } else if (wave === 'wave2') {
    filtered = v2.filter((p) => p.framework === 'chronic-adjustment');
    waveLabel = 'Wave 2 — Chronic-Care Adjustment (`chronic-adjustment`)';
  } else if (wave === 'wave3-pl31') {
    filtered = v2.filter((p) => p.framework === 'PL31');
    waveLabel = 'Wave 3A — Legacy `PL 31` Reconciled to 2026 `PL 67` (9 Conditions)';
  } else if (wave === 'wave3-pl41') {
    filtered = v2.filter((p) => p.framework === 'PL41');
    waveLabel = 'Wave 3B — Legacy `PL 41` Reconciled to 2026 `PL 67` (27 Conditions)';
  } else if (wave === 'wave3') {
    filtered = v2.filter((p) => p.framework === 'PL31' || p.framework === 'PL41');
    waveLabel = 'Wave 3 — Legacy `PL 41` / `PL 31` Reconciled to 2026 `PL 67`';
  } else if (wave === 'all') {
    filtered = v2;
    waveLabel = `All ${v2.length} Clean-Room Clinical Protocols (Waves 1–3)`;
  } else {
    throw new Error(`Unknown sign-off packet wave "${String(wave)}" (expected wave1, wave2, wave3, wave3-pl31, wave3-pl41, or all)`);
  }

  filtered.sort((a, b) => a.id.localeCompare(b.id));
  return { protocols: filtered, waveLabel };
}

function renderProtocolSection(p, index) {
  const lines = [];
  const titleFr = locText(p.title, 'fr');
  const titleEn = locText(p.title, 'en');
  const summaryFr = locText(p.summary, 'fr');
  const summaryEn = locText(p.summary, 'en');
  const curationMode = p.provenance?.curationMode || 'automatically curated; not human verified';
  const humanVerif = p.provenance?.humanVerification || 'unverified';
  const domains = Array.isArray(p.clinicalDomains) ? p.clinicalDomains.join(', ') : '';

  lines.push(`<a id="protocol-${p.id}"></a>`);
  lines.push(`### ${index + 1}. \`${p.id}\` — ${titleFr}`);
  lines.push('');
  if (titleEn && titleEn !== titleFr) {
    lines.push(`*EN Title:* ${titleEn}`);
    lines.push('');
  }
  lines.push('| Attribute | Value |');
  lines.push('|---|---|');
  lines.push(`| **Protocol ID** | \`${p.id}\` |`);
  lines.push(`| **Framework / Category** | \`${p.framework}\` / \`${p.category || 'n/a'}\` |`);
  lines.push(`| **Clinical Domains** | ${escapeMdCell(domains || 'n/a')} |`);
  lines.push(`| **Effective Date** | \`${p.effectiveDate}\` |`);
  lines.push(`| **Current Status** | \`${p.verificationStatus}\` (\`${humanVerif}\` — \`${curationMode}\`) |`);
  lines.push(`| **Clean-Room Basis** | ${escapeMdCell(p.provenance?.cleanRoomBasis || 'n/a')} |`);
  lines.push('');
  if (summaryFr) lines.push(`- **Summary (FR):** ${summaryFr}`);
  if (summaryEn) lines.push(`- **Summary (EN):** ${summaryEn}`);
  lines.push('');

  lines.push('#### Emergency Routing (`911` & `811`)');
  lines.push('');
  lines.push(`- **Urgence (${p.emergencyRouting?.emergencyNumber || '911'}):** ${locText(p.emergencyRouting?.emergencyGuidance, 'fr')}`);
  lines.push(`- **Info-Santé (${p.emergencyRouting?.infoSanteNumber || '811'}):** ${locText(p.emergencyRouting?.infoSanteGuidance, 'fr')}`);
  lines.push('');

  if (p.regulatoryEligibility) {
    const reg = p.regulatoryEligibility;
    lines.push('#### Regulatory Eligibility & Prerequisites (`PL 67` / `OPQ`)');
    lines.push('');
    const lawSummary = locText(reg.activeLawSummary, 'fr');
    if (lawSummary) lines.push(`- **Cadre légal:** ${lawSummary}`);
    for (const pre of reg.prerequisites ?? []) {
      lines.push(`- **Prérequis (\`${pre.id}\`):** ${locText(pre.label, 'fr')}${pre.citationRef ? ` *(réf: \`${pre.citationRef}\`)*` : ''}`);
    }
    for (const exc of reg.legalExclusions ?? []) {
      lines.push(`- **Exclusion légale (\`${exc.id}\`):** ${locText(exc.label, 'fr')}${exc.citationRef ? ` *(réf: \`${exc.citationRef}\`)*` : ''}`);
    }
    lines.push('');
  }

  lines.push(`#### Red Flags (${(p.redFlags ?? []).length})`);
  lines.push('');
  lines.push('| Code | Severity | Clinical Criterion (FR) | Citation |');
  lines.push('|---|---|---|---|');
  for (const rf of p.redFlags ?? []) {
    lines.push(`| \`${rf.code}\` | \`${rf.severity}\` | ${escapeMdCell(locText(rf.label, 'fr'))} | ${rf.citationRef ? `\`${rf.citationRef}\`` : '—'} |`);
  }
  lines.push('');

  const calcs = p.clinicalCalculators ?? [];
  if (calcs.length > 0) {
    lines.push(`#### Clinical Calculators (${calcs.length})`);
    lines.push('');
    for (const calc of calcs) {
      const calcName = locText(calc.name, 'fr') || calc.id;
      lines.push(`- **\`${calc.id}\` — ${calcName}** (${(calc.items ?? []).length} items, ${(calc.bands ?? []).length} risk bands)${calc.citationRef ? ` *(réf: \`${calc.citationRef}\`)*` : ''}`);
    }
    lines.push('');
  }

  lines.push(`#### Decision Tree Outcomes (${(p.decisionTree ?? []).length})`);
  lines.push('');
  lines.push('| Priority | Outcome | Rule Label (FR) | Rationale (FR) | Citation |');
  lines.push('|---:|---|---|---|---|');
  for (const node of [...(p.decisionTree ?? [])].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0))) {
    lines.push(`| ${node.priority} | \`${node.outcome}\` | ${escapeMdCell(locText(node.label, 'fr'))} | ${escapeMdCell(locText(node.rationale, 'fr'))} | ${node.citationRef ? `\`${node.citationRef}\`` : '—'} |`);
  }
  lines.push('');

  lines.push(`#### Therapeutic Regimens (${(p.therapeuticOptions ?? []).length})`);
  lines.push('');
  lines.push('| Line | Population | Medication INN | Route | Regimen (FR) | Duration (FR) | Cautions (FR) | Citation |');
  lines.push('|---|---|---|---|---|---|---|---|');
  for (const opt of p.therapeuticOptions ?? []) {
    lines.push(
      `| \`${opt.line || '—'}\` | ${escapeMdCell(locText(opt.population, 'fr') || '—')} | \`${escapeMdCell(opt.medicationInn || 'non-rx')}\` | ${escapeMdCell(locText(opt.route, 'fr') || '—')} | ${escapeMdCell(locText(opt.regimen, 'fr'))} | ${escapeMdCell(locText(opt.duration, 'fr') || '—')} | ${escapeMdCell(locText(opt.cautions, 'fr') || '—')} | ${opt.citationRef ? `\`${opt.citationRef}\`` : '—'} |`,
    );
  }
  lines.push('');

  if (Array.isArray(p.followUpPlan) && p.followUpPlan.length > 0) {
    lines.push(`#### Follow-Up Plan (${p.followUpPlan.length})`);
    lines.push('');
    for (const fu of p.followUpPlan) {
      lines.push(`- **${locText(fu.timeframe, 'fr') || fu.id}:** ${locText(fu.criteria, 'fr')} *Si non amélioré:* ${locText(fu.actionIfNotImproved, 'fr')}${fu.citationRef ? ` *(réf: \`${fu.citationRef}\`)*` : ''}`);
    }
    lines.push('');
  }

  lines.push(`#### Primary Citations (${(p.citations ?? []).length})`);
  lines.push('');
  lines.push('| Citation ID | Authority | Published | Source Document Title & URL |');
  lines.push('|---|---|---|---|');
  for (const cit of p.citations ?? []) {
    lines.push(`| \`${cit.id}\` | \`${escapeMdCell(cit.authority)}\` | \`${escapeMdCell(cit.publishedDate)}\` | [${escapeMdCell(cit.title)}](${cit.url}) |`);
  }
  lines.push('');

  lines.push('#### Pharmacist Sign-Off Checklist');
  lines.push('');
  lines.push('- [ ] **Regulatory & Legal Exclusions (`PL 67` / `OPQ`):** Verified age thresholds, prerequisites, and mandatory physician communication criteria.');
  lines.push('- [ ] **Red Flags & Emergency Routing (`911` / `811`):** Verified severity triage and mandatory referral triggers.');
  lines.push('- [ ] **Dosing, Duration & Allergy Alternatives (`INESSS` / Monographs):** Verified pediatric/adult/renal regimens and penicillin/sulfa alternatives.');
  lines.push('- [ ] **Primary Citations & Publication Dates:** Verified all URLs and dates above against official primary authorities.');
  lines.push('- [ ] **Sign-off recorded (`verificationStatus: "pharmacist-verified"`):**');
  lines.push('');
  lines.push('```bash');
  lines.push(`# Preview first (dry-run, writes nothing):`);
  lines.push(`node scripts/signoff-protocol.mjs --id ${p.id}`);
  lines.push('');
  lines.push(`# Apply sign-off after manual clinical review & publish updated KA to pharmasoins SWM:`);
  lines.push(`node scripts/signoff-protocol.mjs --id ${p.id} --reviewer "Prénom Nom, pharmacien(ne) OPQ #XXXXX" --apply --confirm-human-pharmacist-review --push-ssh <dkg-ssh-host>`);
  lines.push('```');
  lines.push('');
  lines.push('---');
  lines.push('');
  return lines.join('\n');
}

/**
 * Generate a standalone pharmacist clinical sign-off review packet Markdown document.
 */
export function generateSignoffPacket({ root = ROOT, wave = 'wave1' } = {}) {
  const { protocols, waveLabel } = loadWaveProtocols(root, wave);
  const out = [];

  out.push(`# Pharmacist Clinical Sign-Off Packet — ${waveLabel}`);
  out.push('');
  out.push('> **Clinical & Legal Restraint Notice:** All protocols in this packet currently carry `verificationStatus: "community-proposed"` and `curationLabel: "automatically curated; not human verified"`. Nothing in this document claims automated clinical validation, Law 25 certification, or RAMQ billing adjudication. Every condition preserves mandatory **911** emergency routing and **Info-Santé 811** notices, and must be independently verified by a licensed Quebec pharmacist against primary official references (INESSS, OPQ, MSSS/INSPQ, Santé Canada, CPS, RAMQ) before flipping `verificationStatus` to `"pharmacist-verified"`.');
  out.push('');
  out.push('## How to Record Clinical Sign-Off');
  out.push('');
  out.push('1. Review each condition below section by section (red flags, prerequisites, exclusions, decision logic, dosing regimens, follow-up plan, and primary URLs).');
  out.push('2. Run `node scripts/signoff-protocol.mjs --id <protocol-id>` to preview validation in dry-run mode (modifies no files).');
  out.push('3. Only after completing your clinical review, run:');
  out.push('   ```bash');
  out.push('   node scripts/signoff-protocol.mjs \\');
  out.push('     --id <protocol-id> \\');
  out.push('     --reviewer "Prénom Nom, pharmacien(ne) OPQ #XXXXX" \\');
  out.push('     --notes "Revue clinique complète vs guides INESSS/OPQ" \\');
  out.push('     --apply \\');
  out.push('     --confirm-human-pharmacist-review \\');
  out.push('     --push-ssh <dkg-ssh-host>');
  out.push('   ```');
  out.push('   The script re-validates the protocol schema (`validateClinicalProtocol`), updates `protocols/conditions/<protocol-id>.json`, checks off the row in `docs/pharmasoins-cg-build-report.md`, and optionally recompiles + clean-replaces the single knowledge asset on the live `pharmasoins` DKG context graph.');
  out.push('');
  out.push(`## Review Index (${protocols.length} Conditions)`);
  out.push('');
  out.push('| Signed | Protocol ID | Condition (FR) | Framework | Questions | Red Flags | Calculators | Nodes | Regimens | Citations | Status |');
  out.push('| :---: |---|---|---|---:|---:|---:|---:|---:|---:|---|');
  for (const p of protocols) {
    const qCount = (p.intakeQuestions ?? []).length;
    const rfCount = (p.redFlags ?? []).length;
    const cCount = (p.clinicalCalculators ?? []).length;
    const nCount = (p.decisionTree ?? []).length;
    const rCount = (p.therapeuticOptions ?? []).length;
    const citCount = (p.citations ?? []).length;
    const checked = p.verificationStatus === 'pharmacist-verified' ? '[x]' : '[ ]';
    out.push(`| ${checked} | [\`${p.id}\`](#protocol-${p.id}) | ${escapeMdCell(locText(p.title, 'fr'))} | \`${p.framework}\` | ${qCount} | ${rfCount} | ${cCount} | ${nCount} | ${rCount} | ${citCount} | \`${p.verificationStatus}\` |`);
  }
  out.push('');
  out.push('---');
  out.push('');
  out.push('## Detailed Clinical Review Worksheets');
  out.push('');

  protocols.forEach((p, idx) => {
    out.push(renderProtocolSection(p, idx));
  });

  return out.join('\n');
}

function parseCliArgs(argv) {
  const opts = {
    status: false,
    generatePacket: null,
    out: null,
    id: null,
    reviewer: '',
    date: todayUtc(),
    notes: '',
    apply: false,
    confirmHumanReview: false,
    pushSsh: null,
    graph: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--status') opts.status = true;
    else if (arg === '--generate-packet' && argv[i + 1]) opts.generatePacket = argv[++i];
    else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (arg === '--id' && argv[i + 1]) opts.id = argv[++i];
    else if (arg === '--reviewer' && argv[i + 1]) opts.reviewer = argv[++i];
    else if (arg === '--date' && argv[i + 1]) opts.date = argv[++i];
    else if (arg === '--notes' && argv[i + 1]) opts.notes = argv[++i];
    else if (arg === '--apply') opts.apply = true;
    else if (arg === '--confirm-human-pharmacist-review') opts.confirmHumanReview = true;
    else if (arg === '--push-ssh' && argv[i + 1]) opts.pushSsh = argv[++i];
    else if (arg === '--graph' && argv[i + 1]) opts.graph = argv[++i];
    else throw new Error(`Unknown or incomplete CLI argument: "${arg}"`);
  }
  return opts;
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || (!opts.status && !opts.generatePacket && !opts.id)) {
    console.log([
      'Usage:',
      '  node scripts/signoff-protocol.mjs --status',
      '  node scripts/signoff-protocol.mjs --generate-packet <wave1|wave2|wave3|wave3-pl31|wave3-pl41|all> [--out docs/signoff-wave1-pl67.md]',
      '  node scripts/signoff-protocol.mjs --id <protocol-id> [--reviewer "Name OPQ #..."] [--date YYYY-MM-DD] [--notes "..."] [--apply --confirm-human-pharmacist-review] [--push-ssh <dkg-ssh-host>]',
    ].join('\n'));
    return;
  }

  if (opts.status) {
    console.log(JSON.stringify(summarizeSignoffStatus({ root: ROOT }), null, 2));
    return;
  }

  if (opts.generatePacket) {
    const md = generateSignoffPacket({ root: ROOT, wave: opts.generatePacket });
    if (opts.out) {
      const targetPath = path.resolve(ROOT, opts.out);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, `${md.trimEnd()}\n`, 'utf8');
      console.log(JSON.stringify({ ok: true, wave: opts.generatePacket, out: opts.out, bytes: Buffer.byteLength(md, 'utf8') }, null, 2));
    } else {
      process.stdout.write(md);
    }
    return;
  }

  const result = applyProtocolSignoff({
    root: ROOT,
    protocolId: opts.id,
    reviewer: opts.reviewer,
    reviewDate: opts.date,
    notes: opts.notes,
    apply: opts.apply,
    confirmHumanReview: opts.confirmHumanReview,
  });

  if (opts.apply && opts.pushSsh) {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-signoff-'));
    try {
      const compiled = compileAll({
        root: ROOT,
        outDir: tmpOut,
        compileCatalog: false,
        onlyIds: [result.protocolId],
      });
      const graphId = opts.graph || pharmasoinsGraphId();
      const pushed = pushCompiledAssetsOverSsh(compiled.assets, {
        host: opts.pushSsh,
        graphId,
        forceUpdate: true,
      });
      result.pushed = { graphId, assets: pushed };
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  } else if (!opts.apply && opts.pushSsh) {
    result.pushed = { skipped: true, reason: 'Dry-run mode (--apply not set)' };
  }

  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
