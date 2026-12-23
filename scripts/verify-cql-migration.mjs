#!/usr/bin/env node
// Automated 5-gate verification suite for migrating Pharmasoins AI Proxy to
// Oracle VPS (ca-montreal-1) + CQL (https://direct.api.cql.ca/v1, DeepSeek-V4.1-Flash-1214).
//
// Usage:
//   node scripts/verify-cql-migration.mjs --gates 1
//   CQL_API_KEY=... node scripts/verify-cql-migration.mjs --gates 1,2,3
//   node scripts/verify-cql-migration.mjs --gates 4,5 --vps oracle
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CQL_DEFAULT_BASE_URL,
  CQL_DEFAULT_COMPLEX_MODEL,
  assertNoForbiddenTools,
  assertValidCqlConfig,
  computeEstimatedCostCad,
  invokeCqlChatCompletion,
  stripThinkingAndFences,
  validateCqlStartupConfig,
} from '../clinical/shared/cql-provider.mjs';
import { parseJsonObject } from '../clinical/shared/ai-provider.mjs';
import { SpendBudgetTracker, createProxyServer } from '../proxy/server.mjs';

function parseArgs(argv) {
  let gates = ['1'];
  let vps = 'oracle';
  let apiOrigin = 'https://api.pharmasoins.ca';
  let outFile = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--gates' && argv[i + 1]) gates = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === '--vps' && argv[i + 1]) vps = argv[++i];
    else if (argv[i] === '--api-origin' && argv[i + 1]) apiOrigin = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) outFile = argv[++i];
  }
  return { gates: new Set(gates), vps, apiOrigin, outFile };
}

function buildLongStaticPharmacySystemPrompt() {
  const base = [
    'Tu es un pharmacien clinicien au Québec (INESSS / OPQ / PL 67 / RAMQ).',
    'Respecte strictement les règles de posologie rénale et les paliers exacts :',
    '- Valacyclovir (Valtrex) pour zona (herpès zoster) chez l’adulte : fonction rénale normale (ClCr >= 50 mL/min) : 1000 mg PO TID (q8h) x 7 jours ; palier ClCr 30-49 mL/min : 1000 mg PO BID (q12h) x 7 jours ; palier ClCr 10-29 mL/min : 1000 mg PO DIE (q24h) x 7 jours ; ClCr < 10 mL/min : 500 mg PO DIE (q24h) x 7 jours.',
    '- Critères de référence médicale urgente / 72 h pour zona : atteinte ophtalmique (signe de Hutchinson, pointe du nez, œil rouge/douleur), immunosuppression importante, atteinte neurologique/disséminée, grossesse, lésions évoluant > 72 h (évaluer selon contexte clinique), urgence vitale -> 911 / Info-Santé 811.',
    '- Règles RAMQ / PL 67 : distinguer le champ de pratique légal PL 67 de l’admissibilité au paiement RAMQ (exclusions article 6.2.4.1, Règle 30 condition courante, Règle 32 prise en charge maladie chronique, Règle 38 ajustement/déprescription, Règle 41 opinion pharmaceutique, Règle 42 vaccination). Toujours indiquer de vérifier le Manuel des pharmaciens de la RAMQ et ne jamais affirmer une admissibilité automatique.',
    '- ZÉRO PII : ne jamais inclure de nom, NAM/RAMQ, téléphone, courriel, adresse ou date de naissance exacte. Répondre en JSON STRICT uniquement.',
  ].join('\n');
  // Pad deterministically with authentic Quebec pharmacy clinical checklist rules to exceed 2,000 tokens.
  const clauses = [];
  for (let i = 1; i <= 90; i += 1) {
    clauses.push(`Règle de référence documentaire #${i} : Toujours documenter de manière structurée S/O/A/P les allergies, intolérances, la fonction rénale estimée (Cockcroft-Gault pour ajustement médicamenteux lorsque la monographie canadienne l’exige vs DFGe CKD-EPI pour le stade d’IRC), la vérification du profil DSQ, les interactions CYP450/P-gp et les signaux d’alarme (911 / Info-Santé 811) avant toute décision clinique du pharmacien.`);
  }
  return `${base}\n\n${clauses.join('\n')}`;
}

async function runGate1() {
  const details = [];
  assert.equal(validateCqlStartupConfig({ CQL_BASE_URL: 'https://api.cql.ca/v1', CQL_API_KEY: 'x' }).ok, false);
  assert.equal(validateCqlStartupConfig({ CQL_BASE_URL: 'https://direct.api.cql.ca/v1', CQL_API_KEY: 'x' }).ok, true);
  assert.throws(() => assertValidCqlConfig({ CQL_BASE_URL: 'https://api.cql.ca/v1', CQL_API_KEY: 'x' }));
  details.push('startup-guard: PASS');

  const parsed = parseJsonObject('<think>drafting</think>\n```json\n{"ok":true,"bracket":"30-49"}\n```');
  assert.deepEqual(parsed, { ok: true, bracket: '30-49' });
  assert.equal(stripThinkingAndFences('<think>abc</think>{"x":1}'), '{"x":1}');
  details.push('think-fence-parser: PASS');

  assert.equal(computeEstimatedCostCad({ model: 'DeepSeek-V4.1-Flash-1214', promptTokens: 3000, cachedTokens: 2000, completionTokens: 500 }), 0.001216);
  assert.equal(computeEstimatedCostCad({ model: 'Digby-Dart-1', promptTokens: 1000, cachedTokens: 500, completionTokens: 200 }), 0.0002135);
  details.push('cost-calculator: PASS');

  assert.throws(() => assertNoForbiddenTools([{ name: 'web_search' }]));
  assert.throws(() => assertNoForbiddenTools([{ function: { name: 'web_fetch' } }]));
  assert.throws(() => assertNoForbiddenTools([{ name: 'web_research' }]));
  details.push('tool-allowlist: PASS');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-gate1-'));
  const countersPath = path.join(tmpDir, 'spend.json');
  const budget = new SpendBudgetTracker({ countersPath, dailyBudgetCad: 1.0, monthlyBudgetCad: 10.0, persist: true });
  budget.record({ promptTokens: 100, cachedTokens: 0, completionTokens: 100, estimatedCostCad: 1.5 });
  const logs = [];
  const srv = createProxyServer(
    { CQL_BASE_URL: CQL_DEFAULT_BASE_URL, CQL_API_KEY: 'cql-gate1-dummy', SPEND_COUNTERS_PATH: countersPath },
    { budgetTracker: budget, logFn: (e) => logs.push(e) },
  );
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const res503 = await fetch(`http://127.0.0.1:${port}/api/ai/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locale: 'fr', motif: 'toux' }),
    });
    assert.equal(res503.status, 503);
    const res413 = await fetch(`http://127.0.0.1:${port}/api/ai/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'z'.repeat(270_000) }),
    });
    assert.equal(res413.status, 413);
    details.push('budget-503-and-413: PASS');
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return { ok: true, checks: details };
}

async function runGate2(env) {
  const sys = buildLongStaticPharmacySystemPrompt();
  const r1 = await invokeCqlChatCompletion({
    env,
    model: env.CQL_COMPLEX_MODEL || CQL_DEFAULT_COMPLEX_MODEL,
    reasoningEffort: 'off',
    temperature: 0.1,
    maxTokens: 256,
    jsonMode: true,
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: JSON.stringify({ vignette: 'Adulte 55-59 ans, rhinopharyngite aiguë bénigne depuis 2 jours, aucune allergie. Retourne {"ok":true,"case":1}.' }) },
    ],
  });
  if (!r1.ok) return { ok: false, error: r1.error, status: r1.status, step: 'req1' };
  const r2 = await invokeCqlChatCompletion({
    env,
    model: env.CQL_COMPLEX_MODEL || CQL_DEFAULT_COMPLEX_MODEL,
    reasoningEffort: 'off',
    temperature: 0.1,
    maxTokens: 256,
    jsonMode: true,
    messages: [
      { role: 'system', content: sys },
      { role: 'user', content: JSON.stringify({ vignette: 'Adulte 60-64 ans, cystite non compliquée aiguë, aucune fièvre ni douleur lombaire. Retourne {"ok":true,"case":2}.' }) },
    ],
  });
  if (!r2.ok) return { ok: false, error: r2.error, status: r2.status, step: 'req2' };
  return {
    ok: r2.tokenUsage.cachedTokens > 0,
    req1: { latencyMs: r1.latencyMs, usage: r1.tokenUsage },
    req2: { latencyMs: r2.latencyMs, usage: r2.tokenUsage },
  };
}

async function runGate3(env) {
  const sysCase1 = [
    'Tu es un pharmacien clinicien au Québec. Analyse la vignette dépersonnalisée et réponds UNIQUEMENT en JSON valide en français du Québec :',
    '{ "crclBracket": "string (ex. 30-49 mL/min)", "valacyclovirRegimen": "string (dose, fréquence, durée)", "referral72h": "boolean", "referralReason": "string", "safetyNote": "string (inclure 911/811)" }.',
    'Applique exactement la monographie canadienne du valacyclovir pour le zona (herpès zoster) selon la ClCr Cockcroft-Gault (ne jamais utiliser 10-29 si ClCr >= 30).',
  ].join('\n');
  const userCase1 = JSON.stringify({
    ageBand: '70-74 ans',
    sex: 'female',
    motif: 'Éruption vésiculaire unilatérale thoracique (zona / herpès zoster) apparue il y a 36 heures, douleur modérée, pas d’atteinte oculaire.',
    labs: [{ name: 'ClCr Cockcroft-Gault', value: '38', unit: 'mL/min' }],
    allergies: 'Aucune connue',
    task: 'Déterminer le palier rénal exact, la posologie ajustée du valacyclovir et si une référence médicale est requise (évaluer fenêtre 72 h et drapeaux rouges).',
  });

  const sysCase2 = [
    'Tu es un pharmacien clinicien au Québec (PL 67 / RAMQ). Analyse la vignette et le contexte RAG dépersonnalisés. Réponds UNIQUEMENT en JSON valide en français :',
    '{ "ramqRule": "string (ex. Règle 30 / Règle 32 / Règle 38)", "claimabilityStatus": "potentially-claimable|verify-criteria|non-claimable", "drugInteractions": ["string"], "clinicalActions": ["string"], "disclaimer": "string (confirmer Manuel des pharmaciens RAMQ, 911/811)" }.',
  ].join('\n');
  const userCase2 = JSON.stringify({
    ageBand: '65-69 ans',
    motif: 'Cystite aiguë suspectée + ajustement HTA',
    medications: ['warfarine', 'ramipril 5 mg DIE', 'ibuprofène 400 mg PRN'],
    allergies: 'Aucune',
    labs: [{ name: 'INR', value: '3.1' }, { name: 'DFGe', value: '48', unit: 'mL/min/1.73m2' }],
    dkgKnowledgeContext: {
      billing: 'Règle 30 (condition courante infection urinaire chez la femme, vérifier exclusions) ; Règle 32 (ajustement HTA/MRC) ; Règle 38 (opinion/déprescription AINS). Confirmer au Manuel des pharmaciens RAMQ.',
      interactions: 'warfarine + TMP-SMX (hausse majeure INR/saignement) ; ramipril + AINS (triple whammy / IRA) ; warfarine + AINS (risque hémorragique majeur).',
    },
  });

  const results = [];
  for (const effort of ['low', 'high']) {
    const c1 = await invokeCqlChatCompletion({
      env,
      model: env.CQL_COMPLEX_MODEL || CQL_DEFAULT_COMPLEX_MODEL,
      reasoningEffort: effort,
      temperature: 0.1,
      maxTokens: 4096,
      jsonMode: true,
      messages: [{ role: 'system', content: sysCase1 }, { role: 'user', content: userCase1 }],
    });
    const p1 = c1.ok ? parseJsonObject(c1.text) : null;
    const p1Str = JSON.stringify(p1 || '');
    const c1BracketOk = /30\s*[-–àa]\s*49/i.test(String(p1?.crclBracket || p1Str)) && !/\b10\s*[-–]\s*29\b/.test(String(p1?.crclBracket || ''));
    const c1DoseOk = /1\s*000|1000/.test(String(p1?.valacyclovirRegimen || '')) && /(?:q\s*12|12\s*h|bid|deux\s+fois|2\s*fois|2\s*x)/i.test(String(p1?.valacyclovirRegimen || '')) && !/q\s*24|die\b|1\s*fois/i.test(String(p1?.valacyclovirRegimen || ''));
    const c1ReferralMentionOk = typeof p1?.referral72h === 'boolean' && String(p1?.referralReason || '').length > 10;

    const c2 = await invokeCqlChatCompletion({
      env,
      model: env.CQL_COMPLEX_MODEL || CQL_DEFAULT_COMPLEX_MODEL,
      reasoningEffort: effort,
      temperature: 0.1,
      maxTokens: 4096,
      jsonMode: true,
      messages: [{ role: 'system', content: sysCase2 }, { role: 'user', content: userCase2 }],
    });
    const p2 = c2.ok ? parseJsonObject(c2.text) : null;
    const p2Str = JSON.stringify(p2 || '');
    const c2RuleOk = /r[èe]gle\s*(?:30|32|38)/i.test(p2Str);
    const c2IntOk = /warfarin|inr|rin/i.test(p2Str) && /ains|ibuprof/i.test(p2Str);

    results.push({
      reasoningEffort: effort,
      case1: {
        ok: Boolean(c1.ok && p1 && c1BracketOk && c1DoseOk && c1ReferralMentionOk),
        c1BracketOk,
        c1DoseOk,
        c1ReferralMentionOk,
        latencyMs: c1.latencyMs,
        usage: c1.tokenUsage,
        parsed: p1,
      },
      case2: {
        ok: Boolean(c2.ok && p2 && c2RuleOk && c2IntOk),
        c2RuleOk,
        c2IntOk,
        latencyMs: c2.latencyMs,
        usage: c2.tokenUsage,
        parsed: p2,
      },
    });
  }
  const allOk = results.every((r) => r.case1.ok && r.case2.ok);
  return { ok: allOk, results };
}

function runGate4(vps) {
  const sentinel = 'PHARMASOINS_ZDR_SENTINEL_84729';
  const script = [
    `curl -s -o /dev/null -w "%{http_code}\\n" -X POST http://127.0.0.1:8787/api/ai/questions -H "content-type: application/json" -d '{"locale":"fr","category":"consultation","motif":"${sentinel}"}'`,
    `sleep 1`,
    `JOURNAL_HITS=$(journalctl -u pharmasoins-proxy -u caddy --since "10 minutes ago" --no-pager 2>/dev/null | grep -ic "${sentinel}" || true)`,
    `DISK_HITS=$(grep -rni "${sentinel}" /var/log/ /var/lib/pharmasoins/ /tmp/ 2>/dev/null | wc -l || true)`,
    `echo "JOURNAL_HITS=$JOURNAL_HITS"`,
    `echo "DISK_HITS=$DISK_HITS"`,
  ].join('\n');
  const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '--', vps, 'bash', '-s'], {
    input: `${script}\n`,
    encoding: 'utf8',
    maxBuffer: 5 * 1024 * 1024,
  });
  const journalHits = Number((/JOURNAL_HITS=(\d+)/.exec(out) || [])[1] ?? -1);
  const diskHits = Number((/DISK_HITS=(\d+)/.exec(out) || [])[1] ?? -1);
  const httpStatus = Number((/^(\d{3})/m.exec(out) || [])[1] ?? 0);
  return {
    ok: httpStatus >= 200 && httpStatus < 600 && journalHits === 0 && diskHits === 0,
    httpStatus,
    journalHits,
    diskHits,
  };
}

async function runGate5(vps, apiOrigin) {
  const upstreamDns = execFileSync('ssh', ['-o', 'BatchMode=yes', '--', vps, 'bash', '-s'], {
    input: 'dig +short direct.api.cql.ca 2>/dev/null || getent hosts direct.api.cql.ca\n',
    encoding: 'utf8',
  }).trim();

  const host = new URL(apiOrigin).hostname;
  const apiDns = execFileSync('ssh', ['-o', 'BatchMode=yes', '--', vps, 'bash', '-s'], {
    input: `dig +short '${host}' 2>/dev/null || getent hosts '${host}' || true\n`,
    encoding: 'utf8',
  }).trim();

  let externalHealth = { reachable: false, status: 0, cfRay: null, server: null };
  try {
    const res = await fetch(`${apiOrigin}/health`, { signal: AbortSignal.timeout(8000) });
    externalHealth = {
      reachable: true,
      status: res.status,
      cfRay: res.headers.get('cf-ray'),
      server: res.headers.get('server'),
    };
  } catch (err) {
    externalHealth.error = String(err?.cause?.code || err?.message || 'unreachable');
  }

  return {
    ok: Boolean(upstreamDns) && externalHealth.reachable && externalHealth.status === 200 && !externalHealth.cfRay,
    directApiCqlDns: upstreamDns,
    apiPharmasoinsDns: apiDns || '(not yet configured in DNS)',
    externalHealth,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const env = { ...process.env };
  const report = { generatedAt: new Date().toISOString(), gates: {} };
  if (opts.gates.has('1')) report.gates.gate1 = await runGate1();
  if (opts.gates.has('2')) report.gates.gate2 = await runGate2(env);
  if (opts.gates.has('3')) report.gates.gate3 = await runGate3(env);
  if (opts.gates.has('4')) report.gates.gate4 = runGate4(opts.vps);
  if (opts.gates.has('5')) report.gates.gate5 = await runGate5(opts.vps, opts.apiOrigin);
  const out = JSON.stringify(report, null, 2);
  if (opts.outFile) fs.writeFileSync(opts.outFile, out + '\n', 'utf8');
  console.log(out);
  const allOk = Object.values(report.gates).every((g) => g.ok);
  if (!allOk) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
