#!/usr/bin/env node
/**
 * Safe, auditable, dry-run-default pruner for superseded legacy migration KAs
 * (`migrated-swm-0001..0095` duplicate `*Sha256` packs and pure legacy
 * `migrated-legacy-swm-0001..0120` `ps:SafetyAlert` assets).
 *
 * Read-only inspection reads each promoted KA's SWM `assertionGraph` via `/api/query`
 * without pulling or discarding drafts. `--apply` explicitly supersedes ONLY KAs
 * classified as `action === 'prune'`.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PS_ONTOLOGY,
  queryLocalSwmParity,
  queryRemoteSwmParity,
} from './audit-swm-parity.mjs';
import { pharmasoinsGraphId } from './dkg.mjs';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
const LEGACY_RECALL_PREFIX = 'https://aipharmagent.org/healthcanada/recall-';
const SAFE_SSH_HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/;
const SAFE_KA_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,140}$/i;

const SHA256_PREDICATE_CLASSES = Object.freeze({
  protocolSha256: ['ClinicalProtocol'],
  guidelineSha256: ['ClinicalGuideline'],
  catalogSha256: ['ReferenceCatalogEntry'],
  evidenceSha256: ['ClinicalEvidenceItem'],
  decisionTreeSha256: ['BillingDecisionTree'],
  billingScheduleSha256: ['BillingAct', 'BillingItem'],
  billingSha256: ['BillingAct', 'BillingItem'],
  activitiesSha256: ['ProfessionalActivity', 'PracticeQuestion'],
  drugRefSha256: ['DrugReferenceEntry'],
  drugInteractionSha256: ['InteractionPair'],
  lactationPregnancySha256: ['LactationPregnancyProfile'],
  pediatricDosingSha256: ['PediatricDosingRule', 'PediatricHardExclusion'],
  renalHepaticSha256: ['RenalHepaticDosingRule', 'SickDayRule'],
  counterMatrixSha256: [
    'DosageFormSafetyRule',
    'OpenedProductStabilityRule',
    'InhalerDevicePlatform',
    'TopicalSteroidRule',
    'FtuBodyAreaRule',
  ],
  travelDestSha256: ['TravelDestination'],
  piqVaccineSha256: ['PiqVaccine'],
  labIntervalSha256: ['LabInterval'],
  labRequisitionSha256: ['LabRequisitionForm', 'LabRequisitionTest', 'LabFollowUpPanel'],
  safetyAlertSha256: ['SafetyAlert'],
  ramqCodesSha256: ['RamqCodeEntry'],
  practiceNotesSha256: ['PracticeNote'],
});

export const TRACKED_UNIQUE_DOMAIN_CLASSES = Object.freeze([
  'ClinicalProtocol',
  'ClinicalGuideline',
  'ClinicalEvidenceItem',
  'DrugReferenceEntry',
  'ProductMetadata',
  'BillingAct',
  'BillingItem',
  'BillingDecisionTree',
  'PiqVaccine',
  'TravelDestination',
  'LabInterval',
  'LabRequisitionTest',
  'LabRequisitionForm',
  'LabFollowUpPanel',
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
  'ReferenceCatalogEntry',
  'PracticeNote',
  'RamqCodeEntry',
  'ProfessionalActivity',
  'PracticeQuestion',
]);

const UNIQUE_DOMAIN_CLASS_SET = new Set(TRACKED_UNIQUE_DOMAIN_CLASSES);
const SHA256_PREDICATE_IRIS = Object.keys(SHA256_PREDICATE_CLASSES).map((p) => `<${PS_ONTOLOGY}${p}>`);

function shortPsName(iri) {
  const s = String(iri || '');
  if (s.startsWith(PS_ONTOLOGY)) return s.slice(PS_ONTOLOGY.length);
  return null;
}

function normalizeQuad(q) {
  const subject = String(q?.subject ?? q?.s ?? '').trim();
  const predicate = String(q?.predicate ?? q?.p ?? '').trim();
  const object = String(q?.object ?? q?.o ?? '').trim();
  return { subject, predicate, object };
}

function lookupCanonicalExists(canonicalKaExists, subject) {
  if (typeof canonicalKaExists === 'boolean') return canonicalKaExists;
  if (typeof canonicalKaExists === 'function') return Boolean(canonicalKaExists(subject));
  if (canonicalKaExists instanceof Map) return Boolean(canonicalKaExists.get(subject));
  if (canonicalKaExists instanceof Set) return canonicalKaExists.has(subject);
  if (canonicalKaExists && typeof canonicalKaExists === 'object') {
    return Boolean(canonicalKaExists[subject]);
  }
  return false;
}

/**
 * Maps a canonical Pharmasoins subject IRI to the KA name emitted by `compile-protocols-to-dkg.mjs`.
 */
export function mapSubjectToCanonicalKaName(subjectIri) {
  const raw = String(subjectIri || '').trim();
  const prefix = 'https://pharmasoins.ca/ka/';
  if (!raw.startsWith(prefix)) return null;
  const rest = raw.slice(prefix.length).split('#')[0];
  const slashIdx = rest.indexOf('/');
  if (slashIdx < 0) {
    return rest === 'pharmasoins-references-catalog' || rest === 'pharmasoins-dpd-products'
      ? rest
      : null;
  }
  const kind = rest.slice(0, slashIdx);
  let id;
  try {
    id = decodeURIComponent(rest.slice(slashIdx + 1));
  } catch {
    return null;
  }
  if (!id) return null;

  switch (kind) {
    case 'protocol': return `protocol-${id}`;
    case 'guideline': return `guideline-${id}`;
    case 'decision-tree': return `decision-tree-${id}`;
    case 'billing': return `billing-${id}`;
    case 'activities': return `activities-${id}`;
    case 'evidence': return `evidence-${id}`;
    case 'drug-ref': return `drugref-${id}`;
    case 'drug-interactions': return `drug-interactions-${id}`;
    case 'lactation-pregnancy': return `lactation-pregnancy-${id}`;
    case 'pediatric-dosing': return `pediatric-dosing-${id}`;
    case 'renal-hepatic-dosing': return `renal-hepatic-dosing-${id}`;
    case 'counter-matrices': return id;
    case 'travel-dest': return `travel-dest-${id}`;
    case 'piq-vaccines': return `piq-vaccines-${id}`;
    case 'practice-notes': return `practice-notes-${id}`;
    case 'lab-intervals': return `lab-intervals-${id}`;
    case 'lab-requisitions': return `lab-requisitions-${id}`;
    case 'safety-alerts': return `safety-alerts-${id}`;
    case 'ramq-codes': return 'ramq-codes-quebec';
    default: return null;
  }
}

/**
 * Pure safety classifier deciding whether a legacy migrated KA may be superseded.
 * Fails closed (`keep`) on missing canonicals, mixed classes, or unexpected assets.
 */
export function classifyLegacyKaForPrune({
  kaName,
  quads = [],
  duplicateSubjects = [],
  canonicalKaExists = false,
  canonicalCoversAllSubjects = false,
} = {}) {
  const safeName = String(kaName || '');
  const dupSet = duplicateSubjects instanceof Set
    ? duplicateSubjects
    : new Set(Array.isArray(duplicateSubjects) ? duplicateSubjects : []);

  if (!Array.isArray(quads) || quads.length === 0) {
    return {
      action: 'keep',
      category: 'empty',
      reason: 'No quads present in KA assertion graph.',
      classes: [],
      sha256Subjects: [],
      missingCanonicals: [],
    };
  }

  const classSet = new Set();
  const sha256SubjectSet = new Set();
  const sha256PredSet = new Set();
  let hasLegacyRecallSubject = false;

  for (const rawQuad of quads) {
    const { subject, predicate, object } = normalizeQuad(rawQuad);
    if (!subject && !predicate && !object) continue;

    if (predicate === RDF_TYPE) {
      const cls = shortPsName(object);
      if (cls) classSet.add(cls);
    }

    const predName = shortPsName(predicate);
    if (predName && predName.endsWith('Sha256')) {
      sha256SubjectSet.add(subject);
      sha256PredSet.add(predName);
    }

    if (subject.startsWith(LEGACY_RECALL_PREFIX)) {
      hasLegacyRecallSubject = true;
    }
  }

  const classes = [...classSet].sort();
  const sha256Subjects = [...sha256SubjectSet].sort();
  const uniqueClasses = classes.filter((c) => UNIQUE_DOMAIN_CLASS_SET.has(c));

  if (classes.length === 1 && classes[0] === 'SupersededMigrationAsset') {
    return {
      action: 'keep',
      category: 'empty',
      reason: 'Asset is already a SupersededMigrationAsset tombstone.',
      classes,
      sha256Subjects,
      missingCanonicals: [],
    };
  }

  // Set A: migrated-swm-* duplicate *Sha256 packs
  if (/^migrated-swm-/.test(safeName)) {
    if (sha256Subjects.length === 0) {
      return {
        action: 'keep',
        category: uniqueClasses.length > 0 ? 'unique-asset' : 'unknown',
        reason: uniqueClasses.length > 0
          ? `No *Sha256 duplicate marker; holds unique class(es): ${uniqueClasses.join(', ')}`
          : 'No *Sha256 duplicate marker present in migrated-swm asset.',
        classes,
        sha256Subjects,
        missingCanonicals: [],
      };
    }

    const allowedClassesForPreds = new Set();
    for (const predName of sha256PredSet) {
      for (const cls of SHA256_PREDICATE_CLASSES[predName] || []) {
        allowedClassesForPreds.add(cls);
      }
    }
    const unexpectedUniqueClasses = uniqueClasses.filter((c) => !allowedClassesForPreds.has(c));

    const duplicateHits = sha256Subjects.filter((s) => dupSet.has(s));
    const nonDuplicateSubjects = sha256Subjects.filter((s) => !dupSet.has(s));
    if (nonDuplicateSubjects.length > 0) {
      const allCanonicalExist = sha256Subjects.every((s) => lookupCanonicalExists(canonicalKaExists, s));
      const allCovered = sha256Subjects.every((s) => lookupCanonicalExists(canonicalCoversAllSubjects, s));
      if (allCanonicalExist && allCovered) {
        if (unexpectedUniqueClasses.length > 0) {
          return {
            action: 'keep',
            category: 'mixed-asset',
            reason: `Superseded *Sha256 pack is bundled with unrelated unique class(es): ${unexpectedUniqueClasses.join(', ')}`,
            classes,
            sha256Subjects,
            missingCanonicals: [],
          };
        }
        return {
          action: 'prune',
          category: 'superseded-by-canonical',
          reason: `100% of typed subjects are covered by promoted canonical KA(s) (${sha256Subjects.length}) with zero unrelated classes.`,
          classes,
          sha256Subjects,
          missingCanonicals: [],
        };
      }
      return {
        action: 'keep',
        category: duplicateHits.length > 0 ? 'mixed-asset' : 'unique-asset',
        reason: duplicateHits.length > 0
          ? `Mixes duplicate and non-duplicate *Sha256 subject(s): ${nonDuplicateSubjects.join(', ')}`
          : `Contains only non-duplicate *Sha256 subject(s): ${nonDuplicateSubjects.join(', ')}`,
        classes,
        sha256Subjects,
        missingCanonicals: [],
      };
    }

    const missingCanonicals = sha256Subjects.filter((s) => !lookupCanonicalExists(canonicalKaExists, s));
    if (missingCanonicals.length > 0) {
      return {
        action: 'keep',
        category: 'unique-asset',
        reason: `Canonical KA missing for duplicate subject(s): ${missingCanonicals.join(', ')}`,
        classes,
        sha256Subjects,
        missingCanonicals,
      };
    }

    if (unexpectedUniqueClasses.length > 0) {
      return {
        action: 'keep',
        category: 'mixed-asset',
        reason: `Duplicate *Sha256 pack is bundled with unrelated unique class(es): ${unexpectedUniqueClasses.join(', ')}`,
        classes,
        sha256Subjects,
        missingCanonicals: [],
      };
    }

    return {
      action: 'prune',
      category: 'duplicate-sha256',
      reason: `Verified duplicate *Sha256 subject(s) (${sha256Subjects.length}) with canonical KA present and zero unrelated classes.`,
      classes,
      sha256Subjects,
      missingCanonicals: [],
    };
  }

  // Set B: migrated-legacy-swm-* pure legacy SafetyAlert assets
  if (/^migrated-legacy-swm-/.test(safeName)) {
    const hasSafetyAlert = classSet.has('SafetyAlert') || hasLegacyRecallSubject;
    if (hasSafetyAlert && uniqueClasses.length === 0) {
      return {
        action: 'prune',
        category: 'legacy-safety-alert',
        reason: 'Pure legacy SafetyAlert asset with zero unique domain classes.',
        classes,
        sha256Subjects,
        missingCanonicals: [],
      };
    }
    if (hasSafetyAlert && uniqueClasses.length > 0) {
      return {
        action: 'keep',
        category: 'mixed-asset',
        reason: `Legacy SafetyAlert mixed with unique domain class(es): ${uniqueClasses.join(', ')}`,
        classes,
        sha256Subjects,
        missingCanonicals: [],
      };
    }
    return {
      action: 'keep',
      category: uniqueClasses.length > 0 ? 'unique-asset' : 'unknown',
      reason: uniqueClasses.length > 0
        ? `Contains unique domain class(es): ${uniqueClasses.join(', ')}`
        : 'Does not contain legacy SafetyAlert entities.',
      classes,
      sha256Subjects,
      missingCanonicals: [],
    };
  }

  return {
    action: 'keep',
    category: 'unknown',
    reason: 'KA name is outside legacy migrated-swm-* / migrated-legacy-swm-* prune prefixes.',
    classes,
    sha256Subjects,
    missingCanonicals: [],
  };
}

function buildLegacyCandidates() {
  const names = [];
  for (let i = 1; i <= 95; i += 1) {
    names.push(`migrated-swm-${String(i).padStart(4, '0')}`);
  }
  for (let i = 1; i <= 120; i += 1) {
    names.push(`migrated-legacy-swm-${String(i).padStart(4, '0')}`);
  }
  return names;
}

function buildInspectionScript({ graphId, candidateNames, canonicalSubjects, includeSuperseded = false }) {
  const shaValues = SHA256_PREDICATE_IRIS.join(' ');
  const subjectMappings = canonicalSubjects.map((subject) => ({
    subject,
    kaName: mapSubjectToCanonicalKaName(subject),
  }));

  return `
node - <<'EOF'
const fs = require("node:fs");
const RDF_TYPE = ${JSON.stringify(RDF_TYPE)};
const PS_ONTOLOGY = ${JSON.stringify(PS_ONTOLOGY)};
const GRAPH_ID = ${JSON.stringify(graphId)};
const CANDIDATES = ${JSON.stringify(candidateNames)};
const CANONICALS = ${JSON.stringify(subjectMappings)};
const SHA_VALUES = ${JSON.stringify(shaValues)};
const LEGACY_RECALL_PREFIX = ${JSON.stringify(LEGACY_RECALL_PREFIX)};
const INCLUDE_SUPERSEDED = ${JSON.stringify(Boolean(includeSuperseded))};

const mapSubjectToCanonicalKaName = ${mapSubjectToCanonicalKaName.toString()};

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
  console.error("Missing DKG API token");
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

async function getKa(name) {
  const url = "http://127.0.0.1:9200/api/knowledge-assets/" + encodeURIComponent(name)
    + "?contextGraphId=" + encodeURIComponent(GRAPH_ID);
  const res = await fetch(url, { headers: { authorization: "Bearer " + tok } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("GET KA " + name + " failed HTTP " + res.status);
  return res.json();
}

async function runQuery(sparql) {
  const res = await fetch("http://127.0.0.1:9200/api/query", {
    method: "POST",
    headers: { authorization: "Bearer " + tok, "content-type": "application/json" },
    body: JSON.stringify({
      sparql,
      contextGraphId: GRAPH_ID,
      view: "shared-working-memory",
    }),
  });
  if (!res.ok) throw new Error("SPARQL query failed HTTP " + res.status);
  const data = await res.json();
  return data?.result?.bindings ?? data?.results?.bindings ?? [];
}

async function inspectKa(name) {
  const meta = await getKa(name);
  if (!meta) return null;
  const ag = meta.assertionGraph;
  if (!ag) {
    return { kaName: name, state: meta.state ?? null, memoryLayer: meta.memoryLayer ?? null, assertionGraph: null, tripleCount: 0, quads: [] };
  }
  const [countRows, typeRows, shaRows, recallRows] = await Promise.all([
    runQuery("SELECT (COUNT(*) AS ?n) WHERE { GRAPH <" + ag + "> { ?s ?p ?o } }"),
    runQuery("SELECT DISTINCT ?s ?type WHERE { GRAPH <" + ag + "> { ?s <" + RDF_TYPE + "> ?type } } LIMIT 5000"),
    runQuery("SELECT ?s ?p ?o WHERE { GRAPH <" + ag + "> { VALUES ?p { " + SHA_VALUES + " } ?s ?p ?o } } LIMIT 500"),
    runQuery("SELECT ?s WHERE { GRAPH <" + ag + "> { ?s ?p ?o } FILTER(STRSTARTS(STR(?s), " + JSON.stringify(LEGACY_RECALL_PREFIX) + ")) } LIMIT 5"),
  ]);
  const quads = [];
  for (const r of typeRows) {
    quads.push({ subject: decode(r.s), predicate: RDF_TYPE, object: decode(r.type) });
  }
  for (const r of shaRows) {
    quads.push({ subject: decode(r.s), predicate: decode(r.p), object: decode(r.o) });
  }
  for (const r of recallRows) {
    quads.push({ subject: decode(r.s), predicate: "http://www.w3.org/2000/01/rdf-schema#label", object: "recall-marker" });
  }
  return {
    kaName: name,
    state: meta.state ?? null,
    memoryLayer: meta.memoryLayer ?? null,
    assertionGraph: ag,
    tripleCount: Number(decode(countRows[0]?.n)) || 0,
    quads,
  };
}

(async () => {
  const canonicalStatus = {};
  const ensureCanonical = async (subject) => {
    if (canonicalStatus[subject]) return canonicalStatus[subject];
    const kaName = mapSubjectToCanonicalKaName(subject);
    if (!kaName) {
      canonicalStatus[subject] = { kaName: null, exists: false, assertionGraph: null };
      return canonicalStatus[subject];
    }
    const meta = await getKa(kaName);
    const exists = Boolean(meta && (meta.state === "promoted" || meta.memoryLayer === "SWM"));
    canonicalStatus[subject] = {
      kaName,
      exists,
      state: meta?.state ?? null,
      assertionGraph: meta?.assertionGraph ?? null,
    };
    return canonicalStatus[subject];
  };

  for (const item of CANONICALS) {
    await ensureCanonical(item.subject);
  }

  const assets = [];
  const errors = [];
  for (const name of CANDIDATES) {
    try {
      const info = await inspectKa(name);
      if (info) assets.push(info);
    } catch (err) {
      errors.push({ kaName: name, error: err?.message || String(err) });
    }
  }

  if (INCLUDE_SUPERSEDED) {
    for (const asset of assets) {
      if (!/^migrated-swm-/.test(asset.kaName) || !asset.assertionGraph) continue;
      const shaSubjects = [...new Set(
        (asset.quads || [])
          .filter((q) => typeof q.predicate === "string" && q.predicate.startsWith(PS_ONTOLOGY) && q.predicate.endsWith("Sha256"))
          .map((q) => q.subject)
          .filter(Boolean),
      )];
      if (shaSubjects.length !== 1) continue;
      const subj = shaSubjects[0];
      const canonical = await ensureCanonical(subj);
      if (!canonical.exists || !canonical.assertionGraph || canonical.assertionGraph === asset.assertionGraph) {
        asset.canonicalCoverage = { subject: subj, covered: false, legacySubjects: null, onlyInLegacy: null };
        continue;
      }
      try {
        const [totalRows, missingRows] = await Promise.all([
          runQuery("SELECT (COUNT(DISTINCT ?s) AS ?n) WHERE { GRAPH <" + asset.assertionGraph + "> { ?s <" + RDF_TYPE + "> ?t } }"),
          runQuery("SELECT (COUNT(DISTINCT ?s) AS ?n) WHERE { GRAPH <" + asset.assertionGraph + "> { ?s <" + RDF_TYPE + "> ?t } FILTER NOT EXISTS { GRAPH <" + canonical.assertionGraph + "> { ?s <" + RDF_TYPE + "> ?t2 } } }"),
        ]);
        const legacySubjects = Number(decode(totalRows[0]?.n)) || 0;
        const onlyInLegacy = Number(decode(missingRows[0]?.n));
        const covered = legacySubjects > 0 && Number.isFinite(onlyInLegacy) && onlyInLegacy === 0;
        asset.canonicalCoverage = {
          subject: subj,
          canonicalKaName: canonical.kaName,
          covered,
          legacySubjects,
          onlyInLegacy: Number.isFinite(onlyInLegacy) ? onlyInLegacy : null,
        };
      } catch (err) {
        errors.push({ kaName: asset.kaName, error: "coverage check failed: " + (err?.message || String(err)) });
      }
    }
  }

  process.stdout.write(JSON.stringify({ canonicalStatus, assets, errors }));
})().catch((err) => {
  console.error(err?.message || String(err));
  process.exit(1);
});
EOF
`;
}

function runBash(scriptText, { sshHost = null } = {}) {
  const normalized = String(scriptText).replace(/\r\n/g, '\n').replace(/\r/g, '');
  if (sshHost) {
    if (!SAFE_SSH_HOST_RE.test(sshHost)) {
      throw new Error(`Invalid SSH host: ${sshHost}`);
    }
    return execFileSync('ssh', ['-o', 'BatchMode=yes', '--', sshHost, 'bash', '-s'], {
      input: normalized,
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
    });
  }
  return execFileSync('bash', ['-s'], {
    input: normalized,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  });
}

function supersedeKa(kaName, { graphId, sshHost = null, today = new Date().toISOString().slice(0, 10) } = {}) {
  if (!SAFE_KA_NAME_RE.test(kaName)) {
    throw new Error(`Unsafe KA name: ${kaName}`);
  }
  const tombstoneNt = [
    `<https://pharmasoins.ca/ka/superseded/${kaName}> <${RDF_TYPE}> <${PS_ONTOLOGY}SupersededMigrationAsset> .`,
    `<https://pharmasoins.ca/ka/superseded/${kaName}> <${PS_ONTOLOGY}supersededAt> "${today}" .`,
    '',
  ].join('\n');
  const ntB64 = Buffer.from(tombstoneNt, 'utf8').toString('base64');
  const stagedNt = `/tmp/pharmasoins-tombstone-${kaName}-${Date.now()}.nt`;

  const script = `
set -euo pipefail
trap 'rm -f "${stagedNt}"' EXIT
echo '${ntB64}' | base64 -d > '${stagedNt}'
dkg ka pull-from '${kaName}' -c '${graphId}' --layer swm --on-conflict replace >/dev/null 2>&1 || true
dkg ka discard '${kaName}' -c '${graphId}' >/dev/null 2>&1 || true
dkg ka create '${kaName}' -c '${graphId}' -f '${stagedNt}' --format ntriples --share >/dev/null
echo "SUPERSEDED ${kaName}"
`;
  return runBash(script, { sshHost }).trim();
}

function parseCliArgs(argv) {
  const out = {
    ssh: null,
    local: false,
    graph: null,
    apply: false,
    includeSuperseded: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--ssh' && argv[i + 1]) out.ssh = argv[++i];
    else if (arg === '--local') out.local = true;
    else if (arg === '--graph' && argv[i + 1]) out.graph = argv[++i];
    else if (arg === '--apply') out.apply = true;
    else if (arg === '--include-superseded') out.includeSuperseded = true;
    else if (arg === '--json') out.json = true;
    else if (arg === '--help' || arg === '-h') out.help = true;
  }
  return out;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/prune-legacy-swm-duplicates.mjs (--ssh <host> | --local) --graph <graphId> [--include-superseded] [--apply] [--json]');
    process.exit(0);
  }
  if (opts.ssh && opts.local) {
    throw new Error('Specify only one of --ssh <host> or --local.');
  }
  if (!opts.ssh && !opts.local) {
    throw new Error('Specify --ssh <host> or --local.');
  }
  if (!opts.graph) {
    throw new Error('--graph <graphId> is required.');
  }

  const safeGraphId = pharmasoinsGraphId({ PHARMASOINS_DKG_GRAPH_ID: String(opts.graph) });
  const parity = opts.local
    ? await queryLocalSwmParity({ graphId: safeGraphId })
    : queryRemoteSwmParity({ host: opts.ssh, graphId: safeGraphId });

  const duplicateSubjects = [...new Set((parity?.duplicateHashes || []).map((d) => d.subject).filter(Boolean))].sort();
  const duplicateSet = new Set(duplicateSubjects);
  const candidateNames = buildLegacyCandidates();

  const inspectRaw = runBash(
    buildInspectionScript({
      graphId: safeGraphId,
      candidateNames,
      canonicalSubjects: duplicateSubjects,
      includeSuperseded: opts.includeSuperseded,
    }),
    { sshHost: opts.ssh },
  );
  const inspectData = JSON.parse(inspectRaw);
  const canonicalExistsMap = new Map(
    Object.entries(inspectData.canonicalStatus || {}).map(([subj, info]) => [subj, Boolean(info?.exists)]),
  );

  const pruneList = [];
  const keepList = [];
  const mixedAssets = [];
  const errors = [...(inspectData.errors || [])];

  for (const asset of inspectData.assets || []) {
    const coverageMap = new Map();
    if (asset.canonicalCoverage?.subject && asset.canonicalCoverage?.covered === true) {
      coverageMap.set(asset.canonicalCoverage.subject, true);
    }
    const decision = classifyLegacyKaForPrune({
      kaName: asset.kaName,
      quads: asset.quads,
      duplicateSubjects: duplicateSet,
      canonicalKaExists: canonicalExistsMap,
      canonicalCoversAllSubjects: coverageMap,
    });
    const entry = {
      kaName: asset.kaName,
      tripleCount: asset.tripleCount,
      ...(asset.canonicalCoverage ? { canonicalCoverage: asset.canonicalCoverage } : {}),
      ...decision,
    };
    if (decision.action === 'prune') {
      pruneList.push(entry);
    } else {
      keepList.push(entry);
      if (decision.category === 'mixed-asset') {
        mixedAssets.push(entry);
      }
    }
  }

  const applied = [];
  if (opts.apply && pruneList.length > 0) {
    const today = new Date().toISOString().slice(0, 10);
    for (const item of pruneList) {
      try {
        const result = supersedeKa(item.kaName, {
          graphId: safeGraphId,
          sshHost: opts.ssh,
          today,
        });
        applied.push({ kaName: item.kaName, status: result });
      } catch (err) {
        errors.push({ kaName: item.kaName, error: err?.message || String(err) });
      }
    }
  }

  const summary = {
    ok: errors.length === 0,
    mode: opts.apply ? 'apply' : 'dry-run',
    graphId: safeGraphId,
    duplicateSubjectCount: duplicateSubjects.length,
    canonicalStatus: inspectData.canonicalStatus || {},
    inspected: (inspectData.assets || []).length,
    pruneCount: pruneList.length,
    keepCount: keepList.length,
    pruneList,
    keepList,
    mixedAssets,
    ...(opts.apply ? { applied } : {}),
    errors,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`prune-legacy-swm-duplicates (${summary.mode}): inspected=${summary.inspected}, prune=${summary.pruneCount}, keep=${summary.keepCount}, mixed=${summary.mixedAssets.length}, errors=${summary.errors.length}`);
    for (const p of pruneList) {
      console.log(`  PRUNE ${p.kaName} [${p.category}] triples=${p.tripleCount} — ${p.reason}`);
    }
    for (const m of mixedAssets) {
      console.log(`  MIXED ${m.kaName} triples=${m.tripleCount} — ${m.reason}`);
    }
  }

  process.exitCode = summary.ok ? 0 : 1;
}

const isMainModule = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  main().catch((err) => {
    console.error(`prune-legacy-swm-duplicates error: ${err?.message || String(err)}`);
    process.exit(1);
  });
}
