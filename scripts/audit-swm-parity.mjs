#!/usr/bin/env node
// Clean-room parity auditor across local Pharmasoins protocol packs, DKG shared working memory
// (root graph + `practice-notes` sub-graph), and live MCP Streamable HTTP tool responses.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pharmasoinsGraphId } from './dkg.mjs';
import { PL67_DECISION_TREES } from '../clinical/shared/pl67-decision-trees.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PS_ONTOLOGY = 'https://pharmasoins.ca/ontology#';
export const PRACTICE_NOTES_SUBGRAPH = 'practice-notes';

const SAFE_SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;

const DUPLICATE_HASH_PREDICATES = Object.freeze([
  'protocolSha256',
  'guidelineSha256',
  'catalogSha256',
  'evidenceSha256',
  'decisionTreeSha256',
  'billingScheduleSha256',
  'billingSha256',
  'activitiesSha256',
  'drugRefSha256',
  'drugInteractionSha256',
  'lactationPregnancySha256',
  'pediatricDosingSha256',
  'renalHepaticSha256',
  'counterMatrixSha256',
  'travelDestSha256',
  'piqVaccineSha256',
  'labIntervalSha256',
  'labRequisitionSha256',
  'safetyAlertSha256',
  'ramqCodesSha256',
  'practiceNotesSha256',
]);

export const TRACKED_ROOT_CLASSES = Object.freeze([
  'ClinicalProtocol',
  'ClinicalGuideline',
  'ClinicalEvidenceItem',
  'DrugReferenceEntry',
  'InteractionPair',
  'LactationPregnancyProfile',
  'PediatricDosingRule',
  'PediatricHardExclusion',
  'RenalHepaticDosingRule',
  'SickDayRule',
  'DosageFormSafetyRule',
  'OpenedProductStabilityRule',
  'InhalerDevicePlatform',
  'TopicalSteroidRule',
  'FtuBodyAreaRule',
  'LabInterval',
  'LabRequisitionForm',
  'LabRequisitionTest',
  'LabFollowUpPanel',
  'PiqVaccine',
  'TravelDestination',
  'SafetyAlert',
  'BillingAct',
  'BillingItem',
  'RamqCodeEntry',
  'ProfessionalActivity',
  'PracticeQuestion',
  'BillingDecisionTree',
  'ReferenceCatalogEntry',
]);

function readJsonFiles(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  return fs.readdirSync(dirPath)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.template.json'))
    .sort()
    .map((file) => ({
      file,
      doc: JSON.parse(fs.readFileSync(path.join(dirPath, file), 'utf8')),
    }));
}

/**
 * Count every local Pharmasoins pack and domain entity under `protocols/`.
 */
export function countLocalProtocolInventory(root = ROOT) {
  const protocolsDir = path.join(root, 'protocols');
  const packs = {};
  const entities = {
    ClinicalProtocol: 0,
    ClinicalGuideline: 0,
    ClinicalEvidenceItem: 0,
    DrugReferenceEntry: 0,
    InteractionPair: 0,
    LactationPregnancyProfile: 0,
    PediatricDosingRule: 0,
    PediatricHardExclusion: 0,
    RenalHepaticDosingRule: 0,
    SickDayRule: 0,
    DosageFormSafetyRule: 0,
    OpenedProductStabilityRule: 0,
    InhalerDevicePlatform: 0,
    TopicalSteroidRule: 0,
    FtuBodyAreaRule: 0,
    LabInterval: 0,
    LabRequisitionForm: 0,
    LabRequisitionTest: 0,
    LabFollowUpPanel: 0,
    PiqVaccine: 0,
    TravelDestination: 0,
    SafetyAlert: 0,
    BillingAct: 0,
    BillingItem: 0,
    RamqCodeEntry: 0,
    ProfessionalActivity: 0,
    PracticeQuestion: 0,
    BillingDecisionTree: Object.keys(PL67_DECISION_TREES).length,
    ReferenceCatalogEntry: 0,
    PracticeNote: 0,
  };

  const countFolder = (folder, fn) => {
    const items = readJsonFiles(path.join(protocolsDir, folder));
    packs[folder] = items.length;
    for (const { doc } of items) fn(doc);
  };

  countFolder('conditions', () => { entities.ClinicalProtocol += 1; });
  countFolder('guidelines', () => { entities.ClinicalGuideline += 1; });
  countFolder('clinical-evidence', (doc) => { entities.ClinicalEvidenceItem += (doc.items || []).length; });
  countFolder('drug-references', (doc) => { entities.DrugReferenceEntry += (doc.entries || []).length; });
  countFolder('drug-interactions', (doc) => { entities.InteractionPair += (doc.interactions || []).length; });
  countFolder('lactation-pregnancy', (doc) => { entities.LactationPregnancyProfile += (doc.profiles || []).length; });
  countFolder('pediatric-dosing', (doc) => {
    entities.PediatricDosingRule += (doc.rules || []).length;
    entities.PediatricHardExclusion += (doc.hardExclusions || []).length;
  });
  countFolder('renal-hepatic-dosing', (doc) => {
    entities.RenalHepaticDosingRule += (doc.rules || []).length;
    entities.SickDayRule += (doc.sickDayRules || []).length;
  });
  countFolder('counter-matrices', (doc) => {
    if (doc.matrixKind === 'do-not-crush') {
      entities.DosageFormSafetyRule += (doc.rules || []).length;
    } else if (doc.matrixKind === 'opened-product-bud') {
      entities.OpenedProductStabilityRule += (doc.rules || []).length;
    } else if (doc.matrixKind === 'inhaler-device') {
      entities.InhalerDevicePlatform += (doc.platforms || []).length;
    } else if (doc.matrixKind === 'topical-steroid-ftu') {
      entities.TopicalSteroidRule += (doc.steroids || []).length;
      entities.FtuBodyAreaRule += (doc.ftuRules || []).length;
    }
  });
  countFolder('lab-intervals', (doc) => { entities.LabInterval += (doc.intervals || []).length; });
  countFolder('lab-requisitions', (doc) => {
    entities.LabRequisitionForm += (doc.forms || []).length;
    entities.LabRequisitionTest += (doc.tests || []).length;
    entities.LabFollowUpPanel += (doc.followUpPanels || []).length;
  });
  countFolder('piq-vaccines', (doc) => { entities.PiqVaccine += (doc.vaccines || []).length; });
  countFolder('travel-destinations', (doc) => { entities.TravelDestination += (doc.destinations || []).length; });
  countFolder('safety-alerts', (doc) => { entities.SafetyAlert += (doc.alerts || []).length; });
  countFolder('billing', (doc) => {
    entities.BillingAct += (doc.acts || []).length;
    entities.BillingItem += (doc.billingItems || []).length;
  });
  countFolder('activities', (doc) => {
    entities.ProfessionalActivity += (doc.activities || []).length;
    entities.PracticeQuestion += (doc.practiceQuestions || []).length;
  });
  countFolder('practice-notes', (doc) => { entities.PracticeNote += (doc.notes || []).length; });

  const catalogPath = path.join(protocolsDir, 'references-catalog.json');
  if (fs.existsSync(catalogPath)) {
    const cat = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    packs['references-catalog.json'] = 1;
    entities.ReferenceCatalogEntry = Array.isArray(cat.references) ? cat.references.length : 0;
  } else {
    packs['references-catalog.json'] = 0;
  }

  const ramqCodesPath = path.join(protocolsDir, 'ramq-codes.json');
  if (fs.existsSync(ramqCodesPath)) {
    const ramq = JSON.parse(fs.readFileSync(ramqCodesPath, 'utf8'));
    packs['ramq-codes.json'] = 1;
    entities.RamqCodeEntry = Array.isArray(ramq.codes) ? ramq.codes.length : 0;
  } else {
    packs['ramq-codes.json'] = 0;
  }

  const totalPacks = Object.values(packs).reduce((acc, n) => acc + n, 0);
  const totalEntities = Object.values(entities).reduce((acc, n) => acc + n, 0);

  return {
    packs,
    entities,
    subGraphs: {
      [PRACTICE_NOTES_SUBGRAPH]: {
        PracticeNote: entities.PracticeNote,
      },
    },
    totalPacks,
    totalEntities,
  };
}

function validateSshHost(host) {
  if (typeof host !== 'string' || !SAFE_SSH_HOST_RE.test(host)) {
    throw new Error(`Invalid SSH host: ${String(host || '')}`);
  }
  return host;
}

function runRemoteBash(host, scriptText) {
  validateSshHost(host);
  return execFileSync('ssh', ['-o', 'BatchMode=yes', '--', host, 'bash', '-s'], {
    input: String(scriptText).replace(/\r\n/g, '\n'),
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Query remote DKG SWM (root graph + `practice-notes` sub-graph) over SSH without echoing any tokens.
 */
export function queryRemoteSwmParity({ host, graphId } = {}) {
  validateSshHost(host);
  const safeGraphId = pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: String(graphId || '') });

  const hashValues = DUPLICATE_HASH_PREDICATES.map((p) => `<${PS_ONTOLOGY}${p}>`).join(' ');
  const statsSparql = 'SELECT (COUNT(*) AS ?triples) (COUNT(DISTINCT ?s) AS ?subjects) WHERE { ?s ?p ?o }';
  const classSparql = 'SELECT ?type (COUNT(DISTINCT ?s) AS ?count) WHERE { ?s a ?type } GROUP BY ?type LIMIT 500';
  const dupHashSparql = `SELECT ?s ?pred (COUNT(DISTINCT ?hash) AS ?hashCount) WHERE { VALUES ?pred { ${hashValues} } ?s ?pred ?hash } GROUP BY ?s ?pred HAVING (COUNT(DISTINCT ?hash) > 1) LIMIT 200`;

  const remoteScript = `
set -euo pipefail
node - <<'EOF'
const fs = require("node:fs");
const PS = ${JSON.stringify(PS_ONTOLOGY)};
let tok = "";
for (const envPath of ["/root/pharmasoins-cg/.env", "/root/aipharmagent-cg/.env"]) {
  if (tok || !fs.existsSync(envPath)) continue;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\\r?\\n/)) {
    const m = /^DKG_API_TOKEN=(.+)$/.exec(line.trim());
    if (m) { tok = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
if (!tok && fs.existsSync("/root/.dkg/auth.token")) {
  tok = fs.readFileSync("/root/.dkg/auth.token", "utf8").trim();
}
if (!tok) {
  console.error("Missing DKG API token on remote host");
  process.exit(2);
}

const decode = (v) => {
  const raw = v && typeof v === "object" ? v.value : v;
  if (raw === undefined || raw === null) return "";
  const s = String(raw).trim();
  const typed = /^"(.*)"\\^\\^<[^>]+>$/s.exec(s);
  if (typed) return typed[1];
  const lang = /^"(.*)"@[A-Za-z-]+$/s.exec(s);
  if (lang) return lang[1];
  if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
  if (s.startsWith('<') && s.endsWith('>')) return s.slice(1, -1);
  return s;
};

async function runQuery(sparql, subGraphName = null) {
  const body = {
    sparql,
    contextGraphId: ${JSON.stringify(safeGraphId)},
    view: "shared-working-memory",
    ...(subGraphName ? { subGraphName } : {}),
  };
  const res = await fetch("http://127.0.0.1:9200/api/query", {
    method: "POST",
    headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("SWM query failed with HTTP " + res.status);
  const data = await res.json();
  return data?.result?.bindings ?? data?.results?.bindings ?? [];
}

function shortType(iri) {
  if (iri.startsWith(PS)) return iri.slice(PS.length);
  const hashIdx = iri.lastIndexOf("#");
  if (hashIdx >= 0) return iri.slice(hashIdx + 1);
  const slashIdx = iri.lastIndexOf("/");
  return slashIdx >= 0 ? iri.slice(slashIdx + 1) : iri;
}

(async () => {
  const [rootStats, rootClasses, rootDups, pnStats, pnClasses, pnDups] = await Promise.all([
    runQuery(${JSON.stringify(statsSparql)}),
    runQuery(${JSON.stringify(classSparql)}),
    runQuery(${JSON.stringify(dupHashSparql)}),
    runQuery(${JSON.stringify(statsSparql)}, ${JSON.stringify(PRACTICE_NOTES_SUBGRAPH)}).catch(() => []),
    runQuery(${JSON.stringify(classSparql)}, ${JSON.stringify(PRACTICE_NOTES_SUBGRAPH)}).catch(() => []),
    runQuery(${JSON.stringify(dupHashSparql)}, ${JSON.stringify(PRACTICE_NOTES_SUBGRAPH)}).catch(() => []),
  ]);

  const toClassMap = (rows) => {
    const out = {};
    for (const r of rows) {
      const k = shortType(decode(r.type));
      const c = Number(decode(r.count));
      if (k && Number.isFinite(c)) out[k] = (out[k] || 0) + c;
    }
    return out;
  };
  const toDupList = (rows) => rows.map((r) => ({
    subject: decode(r.s),
    predicate: shortType(decode(r.pred)),
    hashCount: Number(decode(r.hashCount)) || 0,
  }));

  const out = {
    contextGraphId: ${JSON.stringify(safeGraphId)},
    totalTriples: Number(decode(rootStats[0]?.triples)) || 0,
    distinctSubjects: Number(decode(rootStats[0]?.subjects)) || 0,
    classCounts: toClassMap(rootClasses),
    duplicateHashes: toDupList(rootDups),
    subGraphs: {
      [${JSON.stringify(PRACTICE_NOTES_SUBGRAPH)}]: {
        totalTriples: Number(decode(pnStats[0]?.triples)) || 0,
        distinctSubjects: Number(decode(pnStats[0]?.subjects)) || 0,
        classCounts: toClassMap(pnClasses),
        duplicateHashes: toDupList(pnDups),
      },
    },
  };
  process.stdout.write(JSON.stringify(out));
})().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
EOF
`;

  const raw = runRemoteBash(host, remoteScript);
  return JSON.parse(raw);
}

/**
 * Query local DKG SWM (root graph + `practice-notes` sub-graph) over 127.0.0.1:9200 without SSH or echoing tokens.
 */
export async function queryLocalSwmParity({
  graphId,
  fetchImpl = global.fetch,
  envPaths = ['/root/pharmasoins-cg/.env', '/root/aipharmagent-cg/.env'],
  tokenPath = '/root/.dkg/auth.token',
  apiUrl = 'http://127.0.0.1:9200/api/query',
} = {}) {
  const safeGraphId = pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: String(graphId || '') });
  let tok = '';
  for (const envPath of envPaths) {
    if (tok || !fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = /^DKG_API_TOKEN=(.+)$/.exec(line.trim());
      if (m) {
        tok = m[1].replace(/^["']|["']$/g, '');
        break;
      }
    }
  }
  if (!tok && tokenPath && fs.existsSync(tokenPath)) {
    tok = fs.readFileSync(tokenPath, 'utf8').trim();
  }
  if (!tok) {
    throw new Error('Missing DKG API token on local host');
  }

  const hashValues = DUPLICATE_HASH_PREDICATES.map((p) => `<${PS_ONTOLOGY}${p}>`).join(' ');
  const statsSparql = 'SELECT (COUNT(*) AS ?triples) (COUNT(DISTINCT ?s) AS ?subjects) WHERE { ?s ?p ?o }';
  const classSparql = 'SELECT ?type (COUNT(DISTINCT ?s) AS ?count) WHERE { ?s a ?type } GROUP BY ?type LIMIT 500';
  const dupHashSparql = `SELECT ?s ?pred (COUNT(DISTINCT ?hash) AS ?hashCount) WHERE { VALUES ?pred { ${hashValues} } ?s ?pred ?hash } GROUP BY ?s ?pred HAVING (COUNT(DISTINCT ?hash) > 1) LIMIT 200`;

  const decode = (v) => {
    const raw = v && typeof v === 'object' ? v.value : v;
    if (raw === undefined || raw === null) return '';
    const s = String(raw).trim();
    const typed = /^"(.*)"\^\^<[^>]+>$/s.exec(s);
    if (typed) return typed[1];
    const lang = /^"(.*)"@[A-Za-z-]+$/s.exec(s);
    if (lang) return lang[1];
    if (s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
    if (s.startsWith('<') && s.endsWith('>')) return s.slice(1, -1);
    return s;
  };

  const shortType = (iriStr) => {
    if (iriStr.startsWith(PS_ONTOLOGY)) return iriStr.slice(PS_ONTOLOGY.length);
    const hashIdx = iriStr.lastIndexOf('#');
    if (hashIdx >= 0) return iriStr.slice(hashIdx + 1);
    const slashIdx = iriStr.lastIndexOf('/');
    return slashIdx >= 0 ? iriStr.slice(slashIdx + 1) : iriStr;
  };

  const runQuery = async (sparql, subGraphName = null) => {
    const body = {
      sparql,
      contextGraphId: safeGraphId,
      view: 'shared-working-memory',
      ...(subGraphName ? { subGraphName } : {}),
    };
    const res = await fetchImpl(apiUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`SWM query failed with HTTP ${res.status}`);
    const data = await res.json();
    return data?.result?.bindings ?? data?.results?.bindings ?? [];
  };

  const [rootStats, rootClasses, rootDups, pnStats, pnClasses, pnDups] = await Promise.all([
    runQuery(statsSparql),
    runQuery(classSparql),
    runQuery(dupHashSparql),
    runQuery(statsSparql, PRACTICE_NOTES_SUBGRAPH).catch(() => []),
    runQuery(classSparql, PRACTICE_NOTES_SUBGRAPH).catch(() => []),
    runQuery(dupHashSparql, PRACTICE_NOTES_SUBGRAPH).catch(() => []),
  ]);

  const toClassMap = (rows) => {
    const out = {};
    for (const r of rows) {
      const k = shortType(decode(r.type));
      const c = Number(decode(r.count));
      if (k && Number.isFinite(c)) out[k] = (out[k] || 0) + c;
    }
    return out;
  };
  const toDupList = (rows) => rows.map((r) => ({
    subject: decode(r.s),
    predicate: shortType(decode(r.pred)),
    hashCount: Number(decode(r.hashCount)) || 0,
  }));

  return {
    contextGraphId: safeGraphId,
    totalTriples: Number(decode(rootStats[0]?.triples)) || 0,
    distinctSubjects: Number(decode(rootStats[0]?.subjects)) || 0,
    classCounts: toClassMap(rootClasses),
    duplicateHashes: toDupList(rootDups),
    subGraphs: {
      [PRACTICE_NOTES_SUBGRAPH]: {
        totalTriples: Number(decode(pnStats[0]?.triples)) || 0,
        distinctSubjects: Number(decode(pnStats[0]?.subjects)) || 0,
        classCounts: toClassMap(pnClasses),
        duplicateHashes: toDupList(pnDups),
      },
    },
  };
}

/**
 * Read PHARMASOINS_READER_TOKEN (or AIPHARM_READER_TOKEN) from remote `.env` without echoing to logs.
 */
export function fetchRemoteReaderTokenViaSsh(host) {
  validateSshHost(host);
  const script = `
node - <<'EOF' 2>/dev/null || true
const fs = require("node:fs");
let tok = "";
for (const envPath of ["/root/pharmasoins-cg/.env", "/root/aipharmagent-cg/.env"]) {
  if (tok || !fs.existsSync(envPath)) continue;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\\r?\\n/)) {
    const m = /^(?:PHARMASOINS_READER_TOKEN|AIPHARM_READER_TOKEN)=(.+)$/.exec(line.trim());
    if (m) { tok = m[1].replace(/^["']|["']$/g, ""); break; }
  }
}
process.stdout.write(tok);
EOF
`;
  return runRemoteBash(host, script).trim();
}

function assertSafeMcpUrl(rawUrl) {
  const parsed = new URL(String(rawUrl || '').trim());
  const isLocal = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !isLocal) {
    throw new Error(`Unsafe MCP URL protocol: ${parsed.protocol}`);
  }
  return parsed.href;
}

async function callMcpRpc(mcpUrl, method, params, { token = '', fetchImpl = global.fetch, id = 1 } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  if (token) headers.authorization = `Bearer ${token}`;

  const res = await fetchImpl(mcpUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  if (!res.ok) {
    throw new Error(`MCP ${method} failed with HTTP ${res.status}`);
  }
  const raw = await res.text();
  const dataLine = raw.split(/\r?\n/).find((line) => line.startsWith('data:'));
  const payload = JSON.parse(dataLine ? dataLine.slice(5).trim() : raw);
  if (payload?.error) {
    throw new Error(`MCP ${method} RPC error: ${payload.error.message || JSON.stringify(payload.error)}`);
  }
  return payload.result;
}

function parseMcpToolPayload(result) {
  const text = result?.content?.[0]?.text;
  if (typeof text !== 'string') return result;
  return JSON.parse(text);
}

/**
 * Call MCP `tools/list`, `list_topics`, `list_guidelines`, `list_clinical_evidence`, and `search_protocols`.
 */
export async function queryMcpParity({ mcpUrl, token = '', fetchImpl = global.fetch } = {}) {
  const safeUrl = assertSafeMcpUrl(mcpUrl);
  const [toolsRes, topicsRes, guidelinesRes, evidenceRes, protocolsRes] = await Promise.all([
    callMcpRpc(safeUrl, 'tools/list', {}, { token, fetchImpl, id: 1 }),
    callMcpRpc(safeUrl, 'tools/call', { name: 'list_topics', arguments: {} }, { token, fetchImpl, id: 2 }),
    callMcpRpc(safeUrl, 'tools/call', { name: 'list_guidelines', arguments: { limit: 100 } }, { token, fetchImpl, id: 3 }),
    callMcpRpc(safeUrl, 'tools/call', { name: 'list_clinical_evidence', arguments: { limit: 100 } }, { token, fetchImpl, id: 4 }),
    callMcpRpc(safeUrl, 'tools/call', { name: 'search_protocols', arguments: { limit: 100 } }, { token, fetchImpl, id: 5 }),
  ]);

  const tools = (toolsRes?.tools || []).map((t) => t.name).sort();
  const topics = parseMcpToolPayload(topicsRes) || {};
  const guidelines = parseMcpToolPayload(guidelinesRes) || {};
  const evidence = parseMcpToolPayload(evidenceRes) || {};
  const protocols = parseMcpToolPayload(protocolsRes) || {};

  return {
    mcpUrl: safeUrl,
    toolCount: tools.length,
    tools,
    listTopics: {
      totalProtocols: Number(topics.totalProtocols ?? 0),
      totalGuidelines: Number(topics.totalGuidelines ?? 0),
      totalClinicalEvidence: Number(topics.totalClinicalEvidence ?? 0),
      totalDrugReferences: Number(topics.totalDrugReferences ?? 0),
      totalDrugInteractions: Number(topics.totalDrugInteractions ?? 0),
      totalLactationPregnancy: Number(topics.totalLactationPregnancy ?? 0),
      totalPediatricDosingRules: Number(topics.totalPediatricDosingRules ?? 0),
      ...(topics.totalRenalHepaticDosingRules !== undefined ? { totalRenalHepaticDosingRules: Number(topics.totalRenalHepaticDosingRules) } : {}),
      ...(topics.totalSickDayRules !== undefined ? { totalSickDayRules: Number(topics.totalSickDayRules) } : {}),
      ...(topics.totalCounterMatrixItems !== undefined ? { totalCounterMatrixItems: Number(topics.totalCounterMatrixItems) } : {}),
      ...(topics.totalFtuBodyAreaRules !== undefined ? { totalFtuBodyAreaRules: Number(topics.totalFtuBodyAreaRules) } : {}),
      totalLabIntervals: Number(topics.totalLabIntervals ?? 0),
      totalLabRequisitions: Number(topics.totalLabRequisitions ?? 0),
      totalLabFollowUpPanels: Number(topics.totalLabFollowUpPanels ?? 0),
      totalPiqVaccines: Number(topics.totalPiqVaccines ?? 0),
      totalTravelDestinations: Number(topics.totalTravelDestinations ?? 0),
      totalSafetyAlerts: Number(topics.totalSafetyAlerts ?? 0),
      totalBillingActs: Number(topics.totalBillingActs ?? 0),
      totalBillingItems: Number(topics.totalBillingItems ?? 0),
      totalProfessionalActivities: Number(topics.totalProfessionalActivities ?? 0),
      totalPracticeQuestions: Number(topics.totalPracticeQuestions ?? 0),
      totalPracticeNotes: Number(topics.totalPracticeNotes ?? 0),
      entityCounts: topics.entityCounts || {},
    },
    listGuidelines: {
      total: Number(guidelines.total ?? 0),
      returnedCount: Array.isArray(guidelines.guidelines) ? guidelines.guidelines.length : 0,
      limit: Number(guidelines.limit ?? 100),
    },
    listClinicalEvidence: {
      total: Number(evidence.total ?? 0),
      returnedCount: Array.isArray(evidence.items) ? evidence.items.length : 0,
      limit: Number(evidence.limit ?? 100),
    },
    searchProtocols: {
      total: Number(protocols.total ?? 0),
      returnedCount: Array.isArray(protocols.protocols) ? protocols.protocols.length : 0,
      limit: Number(protocols.limit ?? 100),
    },
  };
}

/**
 * Compare local repo inventory vs SWM class counts vs live MCP responses and flag parity gaps or truncation.
 */
export function compareSwmParity({ local, swm = null, mcp = null } = {}) {
  const mismatches = [];
  const warnings = [];
  const classComparison = {};

  if (swm) {
    for (const cls of TRACKED_ROOT_CLASSES) {
      const expected = Number(local?.entities?.[cls] ?? 0);
      const actual = Number(swm?.classCounts?.[cls] ?? 0);
      classComparison[cls] = { local: expected, swm: actual, match: expected === actual };
      if (expected !== actual) {
        mismatches.push({
          scope: 'swm-root',
          key: cls,
          expected,
          actual,
          reason: `SWM class ps:${cls} count (${actual}) != local repo count (${expected})`,
        });
      }
    }

    const pnExpected = Number(local?.subGraphs?.[PRACTICE_NOTES_SUBGRAPH]?.PracticeNote ?? local?.entities?.PracticeNote ?? 0);
    const pnActual = Number(swm?.subGraphs?.[PRACTICE_NOTES_SUBGRAPH]?.classCounts?.PracticeNote ?? 0);
    classComparison['PracticeNote (practice-notes)'] = { local: pnExpected, swm: pnActual, match: pnExpected === pnActual };
    if (pnExpected !== pnActual) {
      mismatches.push({
        scope: `swm-subgraph:${PRACTICE_NOTES_SUBGRAPH}`,
        key: 'PracticeNote',
        expected: pnExpected,
        actual: pnActual,
        reason: `Sub-graph ${PRACTICE_NOTES_SUBGRAPH} ps:PracticeNote count (${pnActual}) != local repo count (${pnExpected})`,
      });
    }

    const dpdCount = Number(swm?.classCounts?.ProductMetadata ?? 0);
    classComparison.ProductMetadata = { local: null, swm: dpdCount, match: dpdCount > 0 };
    if (dpdCount === 0) {
      warnings.push('SWM contains 0 ps:ProductMetadata (DPD) entries.');
    }

    const allDups = [
      ...(swm.duplicateHashes || []).map((d) => ({ ...d, scope: 'swm-root' })),
      ...((swm.subGraphs?.[PRACTICE_NOTES_SUBGRAPH]?.duplicateHashes) || []).map((d) => ({ ...d, scope: `swm-subgraph:${PRACTICE_NOTES_SUBGRAPH}` })),
    ];
    if (allDups.length > 0) {
      mismatches.push({
        scope: 'swm-duplicates',
        key: 'duplicateSha256',
        expected: 0,
        actual: allDups.length,
        duplicates: allDups,
        reason: `Found ${allDups.length} subject(s) with duplicate *Sha256 hash triples in SWM`,
      });
    }
  }

  if (mcp) {
    const refCount = (cls) => {
      if (swm) {
        return cls === 'PracticeNote'
          ? Number(swm?.subGraphs?.[PRACTICE_NOTES_SUBGRAPH]?.classCounts?.PracticeNote ?? 0)
          : Number(swm?.classCounts?.[cls] ?? 0);
      }
      return Number(local?.entities?.[cls] ?? 0);
    };

    const checkToolCount = (toolName, actualTotal, actualReturned, limit, expectedCls) => {
      const expected = refCount(expectedCls);
      if (actualTotal !== expected) {
        mismatches.push({
          scope: 'mcp-tool',
          key: `${toolName}.total`,
          expected,
          actual: actualTotal,
          reason: `MCP ${toolName} total (${actualTotal}) != ${swm ? 'SWM' : 'local'} ps:${expectedCls} (${expected})`,
        });
      }
      const expectedReturned = Math.min(actualTotal, limit);
      if (actualReturned !== expectedReturned) {
        mismatches.push({
          scope: 'mcp-truncation',
          key: `${toolName}.returnedCount`,
          expected: expectedReturned,
          actual: actualReturned,
          reason: `MCP ${toolName} returned ${actualReturned} items when ${expectedReturned} were expected (possible truncation)`,
        });
      }
    };

    checkToolCount('list_guidelines', mcp.listGuidelines.total, mcp.listGuidelines.returnedCount, mcp.listGuidelines.limit, 'ClinicalGuideline');
    checkToolCount('list_clinical_evidence', mcp.listClinicalEvidence.total, mcp.listClinicalEvidence.returnedCount, mcp.listClinicalEvidence.limit, 'ClinicalEvidenceItem');
    checkToolCount('search_protocols', mcp.searchProtocols.total, mcp.searchProtocols.returnedCount, mcp.searchProtocols.limit, 'ClinicalProtocol');

    const topicChecks = [
      ['totalProtocols', 'ClinicalProtocol'],
      ['totalGuidelines', 'ClinicalGuideline'],
      ['totalClinicalEvidence', 'ClinicalEvidenceItem'],
      ['totalDrugReferences', 'DrugReferenceEntry'],
      ['totalDrugInteractions', 'InteractionPair'],
      ['totalLactationPregnancy', 'LactationPregnancyProfile'],
      ['totalPediatricDosingRules', 'PediatricDosingRule'],
      ['totalLabIntervals', 'LabInterval'],
      ['totalLabRequisitions', 'LabRequisitionTest'],
      ['totalLabFollowUpPanels', 'LabFollowUpPanel'],
      ['totalPiqVaccines', 'PiqVaccine'],
      ['totalTravelDestinations', 'TravelDestination'],
      ['totalSafetyAlerts', 'SafetyAlert'],
      ['totalBillingActs', 'BillingAct'],
      ['totalBillingItems', 'BillingItem'],
      ['totalProfessionalActivities', 'ProfessionalActivity'],
      ['totalPracticeQuestions', 'PracticeQuestion'],
      ['totalPracticeNotes', 'PracticeNote'],
    ];
    for (const [topicField, cls] of topicChecks) {
      const actual = Number(mcp.listTopics?.[topicField] ?? 0);
      const expected = refCount(cls);
      if (actual !== expected) {
        mismatches.push({
          scope: 'mcp-list_topics',
          key: topicField,
          expected,
          actual,
          reason: `MCP list_topics.${topicField} (${actual}) != ${swm ? 'SWM' : 'local'} ps:${cls} (${expected})`,
        });
      }
    }
    if (mcp.listTopics?.totalRenalHepaticDosingRules !== undefined) {
      const expected = refCount('RenalHepaticDosingRule');
      if (mcp.listTopics.totalRenalHepaticDosingRules !== expected) {
        mismatches.push({
          scope: 'mcp-list_topics',
          key: 'totalRenalHepaticDosingRules',
          expected,
          actual: mcp.listTopics.totalRenalHepaticDosingRules,
          reason: `MCP list_topics.totalRenalHepaticDosingRules (${mcp.listTopics.totalRenalHepaticDosingRules}) != ${swm ? 'SWM' : 'local'} (${expected})`,
        });
      }
    }
    if (mcp.listTopics?.totalCounterMatrixItems !== undefined) {
      const expected = refCount('DosageFormSafetyRule')
        + refCount('OpenedProductStabilityRule')
        + refCount('InhalerDevicePlatform')
        + refCount('TopicalSteroidRule');
      if (mcp.listTopics.totalCounterMatrixItems !== expected) {
        mismatches.push({
          scope: 'mcp-list_topics',
          key: 'totalCounterMatrixItems',
          expected,
          actual: mcp.listTopics.totalCounterMatrixItems,
          reason: `MCP list_topics.totalCounterMatrixItems (${mcp.listTopics.totalCounterMatrixItems}) != ${swm ? 'SWM' : 'local'} (${expected})`,
        });
      }
    }
  }

  return {
    ok: mismatches.length === 0,
    mismatches,
    warnings,
    classComparison,
    local,
    ...(swm ? { swm } : {}),
    ...(mcp ? { mcp } : {}),
  };
}

function parseCliArgs(argv) {
  const opts = {
    root: ROOT,
    ssh: null,
    local: false,
    graph: null,
    mcpUrl: null,
    tokenSsh: null,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ssh' && argv[i + 1]) opts.ssh = argv[++i];
    else if (arg === '--local') opts.local = true;
    else if (arg === '--graph' && argv[i + 1]) opts.graph = argv[++i];
    else if (arg === '--mcp-url' && argv[i + 1]) opts.mcpUrl = argv[++i];
    else if (arg === '--token-ssh' && argv[i + 1]) opts.tokenSsh = argv[++i];
    else if (arg === '--root' && argv[i + 1]) opts.root = path.resolve(argv[++i]);
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
  }
  return opts;
}

function formatHumanReport(report) {
  const lines = [];
  lines.push(`Pharmasoins SWM Parity Audit — ${report.ok ? 'PASS' : 'FAIL'}`);
  lines.push(`Local inventory: ${report.local.totalPacks} packs, ${report.local.totalEntities} entities`);
  for (const [cls, count] of Object.entries(report.local.entities)) {
    const swmPart = report.swm
      ? ` | swm=${cls === 'PracticeNote' ? (report.swm.subGraphs?.[PRACTICE_NOTES_SUBGRAPH]?.classCounts?.PracticeNote ?? 0) : (report.swm.classCounts?.[cls] ?? 0)}`
      : '';
    lines.push(`  - ${cls}: local=${count}${swmPart}`);
  }
  if (report.swm) {
    lines.push(`SWM root: ${report.swm.totalTriples} triples, ${report.swm.distinctSubjects} distinct subjects, DPD ProductMetadata=${report.swm.classCounts?.ProductMetadata ?? 0}, duplicateHashes=${(report.swm.duplicateHashes || []).length}`);
    const pn = report.swm.subGraphs?.[PRACTICE_NOTES_SUBGRAPH];
    if (pn) {
      lines.push(`SWM sub-graph (${PRACTICE_NOTES_SUBGRAPH}): ${pn.totalTriples} triples, ${pn.distinctSubjects} subjects, PracticeNote=${pn.classCounts?.PracticeNote ?? 0}, duplicateHashes=${(pn.duplicateHashes || []).length}`);
    }
  }
  if (report.mcp) {
    lines.push(`MCP (${report.mcp.mcpUrl}): ${report.mcp.toolCount} tools | guidelines=${report.mcp.listGuidelines.returnedCount}/${report.mcp.listGuidelines.total} | evidence=${report.mcp.listClinicalEvidence.returnedCount}/${report.mcp.listClinicalEvidence.total} | protocols=${report.mcp.searchProtocols.returnedCount}/${report.mcp.searchProtocols.total}`);
  }
  if (report.warnings.length > 0) {
    lines.push('Warnings:');
    for (const w of report.warnings) lines.push(`  ! ${w}`);
  }
  if (report.mismatches.length > 0) {
    lines.push(`Mismatches (${report.mismatches.length}):`);
    for (const m of report.mismatches) lines.push(`  x [${m.scope}] ${m.reason}`);
  }
  return lines.join('\n');
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/audit-swm-parity.mjs [(--ssh <host> | --local) --graph <graphId>] [--mcp-url <url> [--token-ssh <host>]] [--json]');
    process.exit(0);
  }
  if (opts.ssh && opts.local) {
    throw new Error('Specify only one of --ssh <host> or --local');
  }
  if ((opts.ssh && !opts.graph) || (opts.local && !opts.graph) || (!opts.ssh && !opts.local && opts.graph)) {
    throw new Error('--graph <graphId> must be provided together with --ssh <host> or --local');
  }

  const local = countLocalProtocolInventory(opts.root);
  const swm = opts.local
    ? await queryLocalSwmParity({ graphId: opts.graph })
    : (opts.ssh ? queryRemoteSwmParity({ host: opts.ssh, graphId: opts.graph }) : null);
  let mcp = null;
  if (opts.mcpUrl) {
    let token = String(process.env.PHARMASOINS_READER_TOKEN || process.env.AIPHARM_READER_TOKEN || '').trim();
    if (!token && opts.tokenSsh) {
      token = fetchRemoteReaderTokenViaSsh(opts.tokenSsh);
    }
    mcp = await queryMcpParity({ mcpUrl: opts.mcpUrl, token });
  }

  const report = compareSwmParity({ local, swm, mcp });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatHumanReport(report));
  }
  process.exit(report.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`audit-swm-parity error: ${err?.message || String(err)}`);
    process.exit(1);
  });
}
