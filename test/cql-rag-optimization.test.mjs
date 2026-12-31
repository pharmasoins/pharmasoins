// Unit tests for Digby-Dart-1 + Pharmasoins MCP RAG optimization (Phases 2–4 + Follow-up hardening):
// - Locked top-level reasoning_effort helper + per-task model/effort env overrides + xhigh multi-factor routing
// - DeepSeek-V4.1-Flash-1214 120s timeout default + CQL-internal timeout fallback to Digby-Dart-1 xhigh
// - INESSS 2025 R1 side-chain beta-lactam allergy logic (shared R1 vs dissimilar R1 vs SCAR)
// - Safety-first promptBlock ordering, deduplicated compaction, quarantined anecdotalPracticeNotes, and structured triggers
// - Post-LLM deterministic identifier validator (URL/PMID/DIN/labCode/CAD fee) + 911/811/CAPQ invariants
// - Unverified trace marker pharmacist review banners & export gate blocking silent leaks
// - Byte-identical static system prompt across follow-up templates for CQL KV prefix caching
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildCqlReasoningPayload,
  computeClinicalReasoningEffort,
  invokeClinicalAi,
  readCqlEnv,
} from '../clinical/shared/ai-provider.mjs';
import {
  CQL_DEFAULT_DEEP_TIMEOUT_MS,
} from '../clinical/shared/cql-provider.mjs';
import {
  clearDkgRagCache,
  fetchClinicalKnowledgeContext,
  screenAllergiesLocally,
} from '../clinical/shared/dkg-rag.mjs';
import {
  buildGroundingTraceAllowlist,
  CAPQ_NUMBER,
  validateGroundedClinicalOutput,
} from '../clinical/shared/clinical-output-validator.mjs';
import {
  coerceSoapDraftToString,
  generateClinicalDocDraft,
  generateFollowUpSoapDraft,
} from '../clinical/shared/ai-workflow-assist.mjs';
import { chatClinicalAssistant } from '../clinical/shared/ai-chat.mjs';
import { callCqlByok } from '../clinical/shared/byok-client.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildCqlReasoningPayload locks top-level reasoning_effort and readCqlEnv supports per-task overrides & deep timeout', () => {
  assert.deepEqual(buildCqlReasoningPayload('xhigh'), { reasoning_effort: 'xhigh' });
  assert.deepEqual(buildCqlReasoningPayload('OFF'), { reasoning_effort: 'off' });
  assert.deepEqual(buildCqlReasoningPayload('invalid-value', 'low'), { reasoning_effort: 'low' });
  assert.equal(CQL_DEFAULT_DEEP_TIMEOUT_MS, 120_000);

  const cfg = readCqlEnv({
    CQL_API_KEY: 'test-key',
    CQL_MODEL_ANALYZE: 'DeepSeek-V4.1-Flash-1214',
    CQL_EFFORT_FOLLOWUP_SOAP: 'high',
    CQL_XHIGH_REASONING_EFFORT: 'xhigh',
    CQL_CACHE_SCOPE_SALT: 'clinic_mtl_01',
    CQL_DEEP_TIMEOUT_MS: '135000',
  });
  assert.equal(cfg.taskModels.analyze, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(cfg.taskEfforts['followup-soap'], 'high');
  assert.equal(cfg.xhighEffort, 'xhigh');
  assert.equal(cfg.cacheScopeSalt, 'clinic_mtl_01');
  assert.equal(cfg.deepTimeoutMs, 135_000);
});

test('computeClinicalReasoningEffort escalates multi-factor severe cases to xhigh while keeping light tasks at off/0.0', async () => {
  const complex = computeClinicalReasoningEffort({
    task: 'analyze',
    scrubbed: {
      motif: 'Ajustement warfarine et metformine en insuffisance rénale',
      pregnant: 'yes',
      medications: ['warfarine', 'metformine', 'ramipril', 'furosemide', 'atorvastatine', 'apixaban'],
      labs: [{ name: 'DFGe', value: '34' }, { name: 'INR', value: '4.6' }],
    },
    extra: { metrics: { egfr: 34 } },
  });
  assert.equal(complex.effort, 'high');
  assert.equal(complex.multiFactorSevere, true);
  assert.equal(complex.cqlEffort, 'xhigh');

  const sentBodies = [];
  const mockFetch = async (_url, init) => {
    sentBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      model: 'Digby-Dart-1',
      choices: [{ message: { content: JSON.stringify({ ok: true }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 180 } },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-cql-serving-region': 'CA-BC',
        'x-cql-capacity-class': 'cql-hardware',
      },
    });
  };
  const env = { CQL_API_KEY: 'test-key' };

  const xhighRes = await invokeClinicalAi({
    env,
    task: 'analyze',
    reasoningEffort: complex,
    messages: [{ role: 'system', content: 'Static sys' }, { role: 'user', content: 'Case' }],
    fetchImpl: mockFetch,
  });
  assert.equal(sentBodies[0].reasoning_effort, 'xhigh');
  assert.equal(xhighRes.aiMeta.tokenCounts.cachedTokens, 180);
  assert.equal(xhighRes.aiMeta.tokenCounts.cacheHitRate, 0.9);

  await invokeClinicalAi({
    env,
    task: 'translate',
    reasoningEffort: 'low',
    messages: [{ role: 'system', content: 'Static trans' }, { role: 'user', content: 'Text' }],
    fetchImpl: mockFetch,
  });
  assert.equal(sentBodies[1].reasoning_effort, 'off');
  assert.equal(sentBodies[1].temperature, 0);
});

test('invokeClinicalAi falls back strictly inside CQL from DeepSeek-V4.1-Flash-1214 timeout to Digby-Dart-1 xhigh', async () => {
  const calls = [];
  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ model: body.model, effort: body.reasoning_effort });
    if (body.model === 'DeepSeek-V4.1-Flash-1214') {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
    return new Response(JSON.stringify({
      model: 'Digby-Dart-1',
      choices: [{ message: { content: JSON.stringify({ soapDraft: 'Fallback ok 811/911' }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 180, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 120 } },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-cql-serving-region': 'CA-BC',
        'x-cql-capacity-class': 'cql-hardware',
      },
    });
  };

  const res = await invokeClinicalAi({
    env: { CQL_API_KEY: 'test-key' },
    task: 'analyze',
    userPreference: 'high',
    reasoningEffort: 'high',
    messages: [{ role: 'system', content: 'Static sys' }, { role: 'user', content: 'Complex polypharmacy case' }],
    fetchImpl: mockFetch,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(calls[1].model, 'Digby-Dart-1');
  assert.equal(calls[1].effort, 'xhigh');
  assert.equal(res.source, 'cql');
  assert.equal(res.aiMeta.fallbackUsed, true);
  assert.equal(res.aiMeta.fallbackReason, 'deep-model-timeout-to-digby-xhigh');
  assert.equal(res.aiMeta.model, 'Digby-Dart-1');
});

test('screenAllergiesLocally implements INESSS 2025 R1 side-chain & SCAR beta-lactam logic without false-flagging dissimilar R1 cephalosporins', () => {
  const missing = screenAllergiesLocally({ allergies: [], medications: ['amoxicilline'], language: 'fr' });
  assert.equal(missing.status, 'missing-patient-allergies');
  assert.equal(missing.allergiesScreeningPerformed, true);
  assert.equal(missing.alerts.length, 0);

  // Direct penicillin class match
  const direct = screenAllergiesLocally({ allergies: ['Pénicilline'], medications: ['Amoxicilline 500 mg'], language: 'fr' });
  assert.equal(direct.status, 'checked-locally');
  assert.equal(direct.alerts.length, 1);
  assert.equal(direct.alerts[0].kind, 'direct-class-match');
  assert.equal(direct.alerts[0].severity, 'high');

  // Shared R1 aminopenicillin <-> cephalexin / cefadroxil / cefprozil (flagged high)
  for (const med of ['Cephalexin 500 mg', 'Cefadroxil 500 mg', 'Cefprozil 250 mg']) {
    const shared = screenAllergiesLocally({ allergies: ['Penicillin (hives)'], medications: [med], language: 'en' });
    assert.equal(shared.alerts.length, 1, `shared R1 must alert for ${med}`);
    assert.equal(shared.alerts[0].kind, 'shared-r1-cross-reactivity');
    assert.equal(shared.alerts[0].severity, 'high');
  }

  // Dissimilar R1 cefuroxime / cefixime / ceftriaxone / cefazolin (NO high-risk IgE alert; recorded as info note)
  for (const med of ['Céfuroxime 500 mg', 'Céfixime 400 mg', 'Ceftriaxone 1 g', 'Céfazoline 1 g']) {
    const dissimilar = screenAllergiesLocally({ allergies: ['Pénicilline (urticaire)'], medications: [med], language: 'fr' });
    assert.equal(dissimilar.alerts.length, 0, `dissimilar R1 must NOT false-flag ${med}`);
    assert.equal(dissimilar.lowRiskNotes.length, 1);
    assert.equal(dissimilar.lowRiskNotes[0].kind, 'dissimilar-r1-low-risk');
    assert.equal(dissimilar.lowRiskNotes[0].severity, 'info');
  }

  // SCAR history (SJS/TEN/DRESS/AGEP) -> ABSOLUTE avoidance of ALL beta-lactams including dissimilar R1 ceftriaxone
  const scar = screenAllergiesLocally({
    allergies: ['Amoxicilline (syndrome Stevens-Johnson / DRESS)'],
    medications: ['Ceftriaxone 1 g'],
    language: 'fr',
  });
  assert.equal(scar.alerts.length, 1);
  assert.equal(scar.alerts[0].kind, 'scar-avoid-all');
  assert.equal(scar.alerts[0].severity, 'high');
});

test('fetchClinicalKnowledgeContext puts safetyPriority first, deduplicates matchedProtocols, quarantines practiceNotes, and builds mcpTrace', async () => {
  clearDkgRagCache();
  const capturedPayloads = [];
  const mockFetch = async (_url, init) => {
    capturedPayloads.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      contextGraphId: '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins-curated',
      allergiesScreeningPerformed: false,
      matchedProtocols: [{
        id: 'proto-hta',
        title: 'Hypertension artérielle',
        description: 'Description redondante',
        redFlags: [{ severity: 'urgent-911', label: 'TA >= 180/120 avec symptômes neurologiques' }],
        regulatoryEligibility: { legalExclusions: ['Instabilité hémodynamique'] },
        citations: [{ authority: 'INESSS', title: 'HTA', url: 'https://www.inesss.qc.ca/hta' }],
      }],
      matchedBillingActs: [{
        id: 'ramq-r32',
        title: 'Prise en charge maladie chronique',
        feeAmountCad: 21.50,
        pseudoDin: '00991122',
        claimability: 'claimable',
      }],
      matchedSafetyAlerts: [{
        id: 'hc-recall-1',
        recallClass: 'Type I',
        title: 'Rappel lot valsartan',
        dins: ['02244781'],
      }],
      matchedPracticeNotes: [{
        id: 'pn-r32-tag',
        title: 'Note pairs Règle 32 TAG',
        consensusLevel: 'mixed',
        practicalTakeaway: 'Anecdote de terrain à valider au Manuel RAMQ.',
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  const res = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'http://127.0.0.1:27133' },
    scrubbed: {
      locale: 'fr',
      category: 'consultation',
      motif: 'Ajustement valsartan',
      pregnant: 'yes',
      allergies: 'Pénicilline',
      extractedMeds: ['valsartan', 'amoxicilline'],
      labs: [{ name: 'DFGe', value: '42' }],
    },
    task: 'analyze',
    fetchImpl: mockFetch,
  });

  // Structured triggers auto-enriched into wirePayload.query
  assert.match(capturedPayloads[0].query, /grossesse pregnancy/);
  assert.match(capturedPayloads[0].query, /renal dfge clcr sadmans/);

  // safetyPriority appears BEFORE matchedProtocols; duplicated redFlags/legalExclusions trimmed from matchedProtocols
  const keys = Object.keys(res.promptBlock);
  assert.ok(keys.indexOf('safetyPriority') < keys.indexOf('matchedProtocols'), 'safetyPriority must precede matchedProtocols');
  assert.equal(res.promptBlock.safetyPriority.allergyScreening.status, 'checked-locally');
  assert.equal(res.promptBlock.safetyPriority.allergyScreening.alerts.length, 1);
  assert.equal(res.promptBlock.matchedProtocols[0].redFlags, undefined, 'redFlags should not be duplicated after lifting to safetyPriority');
  assert.equal(res.promptBlock.matchedProtocols[0].legalExclusions, undefined, 'legalExclusions should not be duplicated after lifting to safetyPriority');
  assert.match(res.promptBlock.anecdotalPracticeNotesQuarantine, /ANECDOTAL PEER NOTES ONLY/i);

  // mcpTrace captures exact verbatim identifiers
  assert.ok(res.mcpTrace.dins.includes('02244781'));
  assert.ok(res.mcpTrace.pseudoDins.includes('00991122'));
  assert.ok(res.mcpTrace.feeAmountsCad.includes('21.50'));
  assert.equal(res.mcpTrace.urgent911Required, true);
});

test('validateGroundedClinicalOutput flags hallucinated identifiers and enforces 911 / 811 / CAPQ invariants', () => {
  const allowlist = buildGroundingTraceAllowlist({
    mcpTrace: {
      urls: ['https://www.inesss.qc.ca/hta'],
      pmids: ['31234567'],
      dins: ['02244781'],
      labCodes: ['CHUM-106620'],
      feeAmountsCad: ['21.50'],
      urgent911Required: true,
    },
    scrubbed: {
      motif: 'Ingestion accidentelle chez enfant 3 ans avec K+ à 6,3 mmol/L',
    },
  });

  const sample = [
    'Source valide : https://www.inesss.qc.ca/hta (PMID:31234567, DIN 02244781, CHUM-106620, 21,50 $).',
    'Hallucinations : https://fake.example/bad PMID:99999999 DIN 88887777 CHUM-999999 tarif 48,75 $.',
  ].join('\n');

  const validated = validateGroundedClinicalOutput(sample, allowlist, { locale: 'fr' });
  assert.equal(validated.unverifiedItems.length, 5);
  assert.match(validated.text, /https:\/\/www\.inesss\.qc\.ca\/hta/);
  assert.doesNotMatch(validated.text, /https:\/\/fake\.example\/bad/);
  assert.match(validated.text, /\[NON VÉRIFIÉ — HORS TRACE\]/);
  assert.match(validated.text, /911/);
  assert.ok(validated.text.includes(CAPQ_NUMBER), 'must inject CAPQ number on poisoning context');
  assert.ok(validated.injectedSafetyNotices.includes('urgent-911'));
  assert.ok(validated.injectedSafetyNotices.includes('capq'));
});

test('export UX surfaces unverified trace banners and blocks silent leaks into printable/MD/patient exports', () => {
  const cdocSrc = fs.readFileSync(path.join(REPO_ROOT, 'site/clinical-docs-view.js'), 'utf8');
  const tableauJs = fs.readFileSync(path.join(REPO_ROOT, 'site/tableau.js'), 'utf8');
  const tableauHtml = fs.readFileSync(path.join(REPO_ROOT, 'site/tableau.html'), 'utf8');

  // Pharmacist review UI banners present
  assert.match(tableauHtml, /id="eval-unverified-banner"/);
  assert.match(tableauHtml, /id="followup-unverified-banner"/);
  assert.match(tableauJs, /function syncUnverifiedReviewBanner\(/);
  assert.match(tableauJs, /copy-patient-summary-btn[\s\S]{0,600}UNVERIFIED_TRACE_MARKER_RE/);

  // Clinical document modal gate present and enforced on all 6 export buttons (MD fax, Lab req, Patient plan — print & copy)
  assert.match(cdocSrc, /['"]cdoc-unverified-gate['"]/);
  assert.match(cdocSrc, /['"]cdoc-unverified-ack['"]/);
  assert.match(cdocSrc, /['"]cdoc-unverified-clean['"]/);
  const gateCalls = cdocSrc.match(/if\s*\(!requireUnverifiedExportApproval\(/g) || [];
  assert.equal(gateCalls.length, 6, 'all 6 clinical document print/copy export handlers must enforce unverified acknowledgment');
});

test('generateFollowUpSoapDraft keeps system prompt 100% static across templates for identical prompt_cache_key', async () => {
  const captured = [];
  const mockFetch = async (_url, init) => {
    captured.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      model: 'Digby-Dart-1',
      choices: [{ message: { content: JSON.stringify({ soapNote: 'S — Subjectif : Stable.\nP — Plan : Suivi 811/911.' }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 400, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 350 } },
    }), {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'x-cql-serving-region': 'CA-BC',
        'x-cql-capacity-class': 'cql-hardware',
      },
    });
  };
  const env = { CQL_API_KEY: 'test-key' };
  await generateFollowUpSoapDraft({ locale: 'fr', template: 'soap', rawNotes: 'Stable TA 124/76' }, { env, fetchImpl: mockFetch });
  await generateFollowUpSoapDraft({ locale: 'fr', template: 'ajustement', rawNotes: 'Stable TA 124/76' }, { env, fetchImpl: mockFetch });

  assert.equal(captured[0].messages[0].content, captured[1].messages[0].content, 'system prompt must be byte-identical across templates');
  assert.equal(captured[0].prompt_cache_key, captured[1].prompt_cache_key, 'prompt_cache_key must match across templates');
});

test('vector-only zero-term protocol noise is dropped on direct recall match and panel formNumbers survive RAG compaction', async () => {
  clearDkgRagCache();
  const mockFetch = async () => new Response(JSON.stringify({
    contextGraphId: '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins-curated',
    matchedSafetyAlerts: [{
      id: 'hc-83135',
      score: 56,
      recallClass: 'Type II',
      title: 'Rappel TheraTears gouttes ophtalmiques',
      dins: ['02248854'],
    }],
    matchedProtocols: [
      { id: 'chronic-asthme', title: 'Asthme', score: 23, matchedTerms: [] },
      { id: 'chronic-depression-majeure', title: 'Dépression majeure', score: 22, matchedTerms: [] },
    ],
    matchedLabRequisitions: [{
      id: 'panel-renal-sadmans',
      entryType: 'requisition-panel',
      title: 'Suivi rénal SADMANS et électrolytes',
      formNumbers: ['CHUM-106620'],
      recommendedTestIds: ['creatinine', 'electrolytes'],
    }],
    matchedRenalHepaticDosing: [
      { id: 'rh-1', drugName: 'Metformine', renalMetric: 'eGFR', guidance: 'A'.repeat(2500), sadmansLetter: 'M' },
      { id: 'rh-2', drugName: 'Ramipril', renalMetric: 'eGFR', guidance: 'B'.repeat(1800), sadmansLetter: 'A' },
    ],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const res = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'http://127.0.0.1:27133' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'TheraTears 02248854 rappel et suivi rénal' },
    task: 'analyze',
    fetchImpl: mockFetch,
  });

  // Unrelated zero-term vector protocols dropped when direct safety alert matched
  assert.equal(res.promptBlock.matchedProtocols.length, 0);
  // Panel formNumbers ('CHUM-106620') survive both promptBlock compaction and mcpTrace allowlist
  assert.ok(res.mcpTrace.labCodes.includes('CHUM-106620'));
  assert.deepEqual(res.promptBlock.labRequisitions[0].formNumbers, ['CHUM-106620']);
});

test('coerceSoapDraftToString converts structured JSON object soapDraft cleanly without turning into [object Object]', () => {
  const txt = coerceSoapDraftToString({
    S: ['Vomissements 24 h', 'Déshydratation'],
    O: 'DFGe 38 mL/min, Créatinine 158 µmol/L',
    A: ['SADMANS indiqué'],
    P: ['Requête OPTiLAB CHUM-106620 (créatinine, électrolytes)', 'Urgence 911 / Info-Santé 811'],
  });
  assert.doesNotMatch(txt, /\[object Object\]/);
  assert.match(txt, /^S — Subjectif :/m);
  assert.match(txt, /^O — Objectif :/m);
  assert.match(txt, /^A — Analyse :/m);
  assert.match(txt, /^P — Plan d’intervention :/m);
  assert.match(txt, /CHUM-106620/);
});

test('audit fixes: ai-chat serializes RAG as JSON (never [object Object]), clinical-doc uses high effort + grounding, and tableau.js blocks api.pharmasoins.ca in Actif mode', async () => {
  // 1. ai-chat.mjs must serialize dkg.promptBlock as JSON in trailing user message (never [object Object]) and run grounding validation.
  let seenChatBody = null;
  const chatRes = await chatClinicalAssistant(
    {
      model: 'Digby-Dart-1',
      reasoningEffort: 'low',
      language: 'fr',
      messages: [
        { role: 'system', content: 'Système statique.' },
        { role: 'user', content: 'Protocole SADMANS et code OPTiLAB CHUM-106620 ?' },
      ],
    },
    {
      env: { CQL_API_KEY: 'cql-test-key', PHARMASOINS_MCP_ORIGIN: 'http://127.0.0.1:27133' },
      fetchImpl: async (url, init) => {
        const u = String(url);
        if (u.includes('/api/clinical-search')) {
          return new Response(JSON.stringify({
            ok: true,
            matchedProtocols: [{ id: 'sadmans-sick-day', title: 'Règles SADMANS', matchedTerms: ['sadmans'], score: 90 }],
            matchedLabRequisitions: [{ id: 'lab-bio', title: 'Biochimie', formNumbers: ['CHUM-106620'], score: 80 }],
            citations: [{ id: 'cit-1', title: 'INESSS SADMANS', source: 'INESSS', url: 'https://www.inesss.qc.ca' }],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (u.includes('/api/topics')) {
          return new Response(JSON.stringify({ ok: true, topics: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        seenChatBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
          model: 'Digby-Dart-1',
          choices: [{ message: { content: 'Utiliser CHUM-106620 et voir https://fake.example/hallucinated.' } }],
          usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  );
  assert.equal(chatRes.ok, true);
  assert.equal(seenChatBody.messages[0].content, 'Système statique.', 'system prompt stays static for prefix caching');
  assert.doesNotMatch(seenChatBody.messages[1].content, /\[object Object\]/);
  assert.match(seenChatBody.messages[1].content, /CHUM-106620/);
  assert.match(chatRes.text, /\[NON VÉRIFIÉ — HORS TRACE\]/);
  assert.match(chatRes.text, /811/);

  // 2. generateClinicalDocDraft honours high reasoning effort and validates unverified URLs.
  let seenDocBody = null;
  const docRes = await generateClinicalDocDraft(
    {
      tab: 'doctor',
      locale: 'fr',
      context: { reason: 'HTA', assessment: 'TA 168/98', note: 'Ajustement ramipril' },
    },
    {
      env: { CQL_API_KEY: 'cql-test-key' },
      reasoningMode: 'high',
      fetchImpl: async (_url, init) => {
        seenDocBody = JSON.parse(init.body);
        return new Response(JSON.stringify({
          model: 'Digby-Dart-1',
          choices: [{ message: { content: JSON.stringify({ subject: 'Avis HTA', body: 'Voir https://hallucinated.example/ref', followUp: '2 sem' }) } }],
          usage: { prompt_tokens: 150, completion_tokens: 40, total_tokens: 190 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    },
  );
  assert.equal(docRes.ok, true);
  assert.equal(docRes.groundingValidation.unverifiedCount, 1);
  assert.match(docRes.data.body, /\[NON VÉRIFIÉ — HORS TRACE\]/);
  assert.ok(seenDocBody);

  // 3. callCqlByok falls back from DeepSeek 504 timeout to Digby-Dart-1 high inside direct.api.cql.ca.
  const byokCalls = [];
  const byokFb = await callCqlByok({
    config: { cqlEnabled: true, cqlApiKey: 'cql-key-123', cqlEndpoint: 'https://direct.api.cql.ca/v1', cqlClinicCacheSalt: 'a1b2c3d4e5f60718293a4b5c6d7e8f90' },
    task: 'analyze',
    model: 'DeepSeek-V4.1-Flash-1214',
    reasoningEffort: 'low',
    messages: [{ role: 'user', content: 'test' }],
    fetchImpl: async (url, init) => {
      const b = JSON.parse(init.body);
      byokCalls.push({ url: String(url), model: b.model, effort: b.reasoning_effort, cacheKey: b.prompt_cache_key });
      if (b.model === 'DeepSeek-V4.1-Flash-1214') {
        return new Response('', { status: 504 });
      }
      return new Response(JSON.stringify({
        model: 'Digby-Dart-1',
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 50, completion_tokens: 10 },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-cql-serving-region': 'CA-BC', 'x-cql-capacity-class': 'cql-hardware' },
      });
    },
  });
  assert.equal(byokFb.ok, true);
  assert.equal(byokCalls.length, 2);
  assert.equal(byokCalls[0].model, 'DeepSeek-V4.1-Flash-1214');
  assert.equal(byokCalls[1].model, 'Digby-Dart-1');
  assert.equal(byokCalls[1].effort, 'high');
  assert.match(byokCalls[0].cacheKey, /a1b2c3d4e5f60718293a4b5c6d7e8f90-analyze/);

  // 4. Static zero-intermediary guardrails in site/tableau.js & site/ai-assistant-view.js.
  const tableauSrc = fs.readFileSync(path.join(REPO_ROOT, 'site', 'tableau.js'), 'utf8');
  assert.match(tableauSrc, /function isPharmasoinsHostedAiBlocked\(/);
  assert.match(tableauSrc, /if \(isPharmasoinsHostedAiBlocked\(\) \|\| getActiveLocalByokConfig\(\)\) return null;/);
  assert.doesNotMatch(tableauSrc, /localByok\.localAiModel/);
});
