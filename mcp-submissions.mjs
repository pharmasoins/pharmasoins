// Curator-gated contributor staging queue for Pharmasoins MCP.
// Strictly fail-closed on PHI, social URLs, chat headers, and missing consent.
// Never writes directly to DKG Working Memory or Shared Working Memory (SWM);
// every draft requires explicit owner/curator approval.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTAKE_PHI } from './scripts/curate.mjs';
import { ALLOWED_HOSTS } from './scripts/intake.mjs';
import {
  PRACTICE_NOTES_SUBGRAPH_NAME,
  PRACTICE_NOTES_V1_SCHEMA_VERSION,
  PRACTICE_NOTE_ALIGNMENT_LEVELS,
  PRACTICE_NOTE_CLAIMABILITY_SIGNALS,
  PRACTICE_NOTE_CONSENSUS_LEVELS,
  PRACTICE_NOTE_CURATION_MODE,
  PRACTICE_NOTE_EVIDENCE_TIER,
  PRACTICE_NOTE_TOPICS,
  PRACTICE_NOTE_VERIFICATION_STATUS,
  validatePracticeNotesPack,
} from './clinical/shared/practice-notes.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
export const DEFAULT_SUBMISSIONS_PATH = path.join(ROOT, 'data', 'mcp-submissions.json');

const LOCK_TIMEOUT_MS = 3500;
const LOCK_STALE_MS = 15000;
const MAX_DAILY_PER_GRANT = 20;
const MAX_SUBMISSION_BYTES = 32 * 1024;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const PRIVATE_METADATA_RE = /(?:^|\n)\s*(?:user|assistant|system|developer|from|to|sent|sender|recipient|author|conversation[_ -]?id|session[_ -]?id|message[_ -]?id|patient[_ -]?id|chart[_ -]?(?:id|number)|dossier|nom|name|courriel|email|t[eé]l[eé]phone|phone|address|adresse)\s*[:=]|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}\b/imu;
const SOCIAL_URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com|fb\.me|messenger\.com|instagram\.com|whatsapp\.com|t\.me)(?:\/|\b)/i;

const OFFICIAL_SOURCE_HOSTS = new Set([
  ...ALLOWED_HOSTS,
  'publicationsduquebec.gouv.qc.ca',
  'www.inspq.qc.ca',
  'inspq.qc.ca',
  'www.canada.ca',
  'canada.ca',
  'pubmed.ncbi.nlm.nih.gov',
]);

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms) {
  Atomics.wait(SLEEP_BUF, 0, 0, Math.max(1, ms));
}

export function resolveSubmissionsPath(explicitPath = null) {
  const raw = explicitPath || process.env.AIPHARM_SUBMISSIONS_PATH || DEFAULT_SUBMISSIONS_PATH;
  return path.resolve(String(raw));
}

function makeSubId() {
  return `sub_${randomBytes(4).toString('hex')}`;
}

function emptyQueue() {
  return { version: 1, submissions: [] };
}

function normalizeQueue(raw) {
  if (!raw || typeof raw !== 'object') return emptyQueue();
  return {
    version: 1,
    submissions: Array.isArray(raw.submissions) ? raw.submissions : [],
  };
}

function slugifyTitle(raw) {
  const base = String(raw || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return base || `note-${randomBytes(3).toString('hex')}`;
}

function scanDeepForPrivacy(value, fieldPath, errors) {
  if (typeof value === 'string') {
    if (CONTROL_CHAR_RE.test(value)) {
      errors.push(`${fieldPath}: contains forbidden control characters`);
    }
    if (INTAKE_PHI.test(value)) {
      errors.push(`${fieldPath}: possible PHI or patient identifier detected; remove identifying information`);
    }
    if (PRIVATE_METADATA_RE.test(value)) {
      errors.push(`${fieldPath}: private chat/contact metadata not allowed`);
    }
    if (SOCIAL_URL_RE.test(value)) {
      errors.push(`${fieldPath}: social/messaging URLs are not allowed`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => scanDeepForPrivacy(item, `${fieldPath}[${idx}]`, errors));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      scanDeepForPrivacy(v, `${fieldPath}.${k}`, errors);
    }
  }
}

function toLocalizedField(raw, fallbackSameLang = false) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const fr = typeof raw.fr === 'string' ? raw.fr.trim() : '';
    const en = typeof raw.en === 'string' ? raw.en.trim() : '';
    if (fr && en) return { fr, en, needsBilingualPolish: false };
    if (fallbackSameLang && (fr || en)) {
      const single = fr || en;
      return { fr: single, en: single, needsBilingualPolish: true };
    }
    return { fr, en, needsBilingualPolish: false };
  }
  if (typeof raw === 'string' && raw.trim()) {
    const clean = raw.trim();
    return { fr: clean, en: clean, needsBilingualPolish: true };
  }
  return { fr: '', en: '', needsBilingualPolish: false };
}

function validatePracticeNoteSubmission(input, today) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Submission payload must be an object');
  }
  const titleLoc = toLocalizedField(input.title, true);
  const scenarioLoc = toLocalizedField(input.scenario, true);
  const takeawayLoc = toLocalizedField(input.practicalTakeaway, true);
  const crossCheckRaw = input.officialCrossCheck
    ?? {
      fr: 'À valider par le curateur et contre les textes officiels RAMQ / OPQ / INESSS en vigueur.',
      en: 'Pending curator review and cross-check against current official RAMQ / OPQ / INESSS rules.',
    };
  const crossCheckLoc = toLocalizedField(crossCheckRaw, true);

  const rawId = typeof input.id === 'string' && input.id.trim()
    ? input.id.trim().toLowerCase()
    : slugifyTitle(titleLoc.fr || titleLoc.en);

  const localizedList = (raw) => (Array.isArray(raw)
    ? raw.map((c) => {
      const loc = toLocalizedField(c, true);
      return { fr: loc.fr, en: loc.en };
    })
    : []);

  const note = {
    id: rawId,
    topic: PRACTICE_NOTE_TOPICS.includes(input.topic) ? input.topic : 'billing-edge-case',
    observedDate: typeof input.observedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.observedDate)
      ? input.observedDate
      : today,
    consensusLevel: PRACTICE_NOTE_CONSENSUS_LEVELS.includes(input.consensusLevel)
      ? input.consensusLevel
      : 'single-report',
    claimabilitySignal: PRACTICE_NOTE_CLAIMABILITY_SIGNALS.includes(input.claimabilitySignal)
      ? input.claimabilitySignal
      : 'context-dependent',
    officialRuleAlignment: PRACTICE_NOTE_ALIGNMENT_LEVELS.includes(input.officialRuleAlignment)
      ? input.officialRuleAlignment
      : 'nuanced-verify',
    title: { fr: titleLoc.fr, en: titleLoc.en },
    scenario: { fr: scenarioLoc.fr, en: scenarioLoc.en },
    practicalTakeaway: { fr: takeawayLoc.fr, en: takeawayLoc.en },
    officialCrossCheck: { fr: crossCheckLoc.fr, en: crossCheckLoc.en },
    caveats: localizedList(input.caveats),
    intakeQuestionsToEnsure: localizedList(input.intakeQuestionsToEnsure),
    documentationChecklist: localizedList(input.documentationChecklist),
    billingRules: Array.isArray(input.billingRules) ? input.billingRules.map(String) : [],
    relatedBillingActIds: Array.isArray(input.relatedBillingActIds) ? input.relatedBillingActIds.map(String) : [],
    relatedActivityIds: Array.isArray(input.relatedActivityIds) ? input.relatedActivityIds.map(String) : [],
    relatedDecisionTreeIds: Array.isArray(input.relatedDecisionTreeIds) ? input.relatedDecisionTreeIds.map(String) : [],
    relatedProtocolIds: Array.isArray(input.relatedProtocolIds) ? input.relatedProtocolIds.map(String) : [],
    relatedGuidelineIds: Array.isArray(input.relatedGuidelineIds) ? input.relatedGuidelineIds.map(String) : [],
    conditions: Array.isArray(input.conditions) ? input.conditions.map(String) : [],
    medications: Array.isArray(input.medications) ? input.medications.map(String) : [],
    keywords: Array.isArray(input.keywords) ? input.keywords.map(String) : [],
  };

  const privacyErrors = [];
  scanDeepForPrivacy(note, 'note', privacyErrors);
  if (privacyErrors.length) {
    throw new Error(privacyErrors[0]);
  }

  const syntheticPack = {
    schemaVersion: PRACTICE_NOTES_V1_SCHEMA_VERSION,
    id: 'curator-preview-pack',
    subGraphName: PRACTICE_NOTES_SUBGRAPH_NAME,
    jurisdiction: 'QC',
    effectiveDate: today,
    evidenceTier: PRACTICE_NOTE_EVIDENCE_TIER,
    verificationStatus: PRACTICE_NOTE_VERIFICATION_STATUS,
    title: { fr: 'Aperçu de curation', en: 'Curation preview' },
    description: { fr: 'Validation locale avant curation.', en: 'Local pre-curation validation.' },
    disclaimer: {
      fr: 'Note anecdotique de pairs (non vérifiée); un pharmacien doit vérifier RAMQ, OPQ, 911 et Info-Santé 811.',
      en: 'Anecdotal peer note (unverified); a pharmacist must verify RAMQ, OPQ, 911 and Info-Santé 811.',
    },
    provenance: {
      curationMode: PRACTICE_NOTE_CURATION_MODE,
      humanCurated: true,
      deidentifiedConfirmed: true,
      noVerbatimThirdPartyPosts: true,
      lastReviewedAt: today,
    },
    notes: [note],
  };

  const check = validatePracticeNotesPack(syntheticPack);
  if (!check.ok) {
    throw new Error(`Practice note draft validation failed: ${check.errors[0]}`);
  }

  return {
    note,
    needsBilingualPolish: titleLoc.needsBilingualPolish || scenarioLoc.needsBilingualPolish || takeawayLoc.needsBilingualPolish,
  };
}

function validateContributionProposalSubmission(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Submission payload must be an object');
  }
  const proposalKind = String(input.proposalKind || input.kind || '').trim();
  if (!['correction', 'knowledge-gap', 'reference'].includes(proposalKind)) {
    throw new Error('proposalKind must be "correction", "knowledge-gap", or "reference"');
  }
  const text = String(input.text || '');
  if (text.trim().length < 2 || text.length > 30000 || CONTROL_CHAR_RE.test(text)) {
    throw new Error('Proposal text must contain 2..30000 characters without control characters');
  }
  const privacyErrors = [];
  scanDeepForPrivacy(text, 'text', privacyErrors);

  let sourceUrl = null;
  if (input.sourceUrl !== undefined && input.sourceUrl !== null && input.sourceUrl !== '') {
    const rawUrl = String(input.sourceUrl).trim();
    if (rawUrl.length > 2000 || /[\s<>]/u.test(rawUrl)) {
      throw new Error('Invalid official source URL');
    }
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new Error('Invalid official source URL');
    }
    if (parsed.protocol !== 'https:' || !OFFICIAL_SOURCE_HOSTS.has(parsed.hostname) || parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
      throw new Error('Source URL must be an allowlisted official HTTPS host without credentials');
    }
    sourceUrl = parsed.href;
    let decoded = sourceUrl;
    try { decoded = decodeURIComponent(sourceUrl); } catch { throw new Error('Invalid source URL encoding'); }
    scanDeepForPrivacy(decoded, 'sourceUrl', privacyErrors);
  }

  let targetId = null;
  if (input.targetId !== undefined && input.targetId !== null && input.targetId !== '') {
    const rawTarget = String(input.targetId).trim();
    if (rawTarget.length > 300 || CONTROL_CHAR_RE.test(rawTarget)) {
      throw new Error('Invalid targetId');
    }
    scanDeepForPrivacy(rawTarget, 'targetId', privacyErrors);
    targetId = rawTarget;
  }

  if (privacyErrors.length) {
    throw new Error(privacyErrors[0]);
  }

  return {
    proposalKind,
    text: text.trim(),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(targetId ? { targetId } : {}),
  };
}

/**
 * Create a local curator-gated submissions queue handle.
 */
export function createSubmissionsStore({ storePath = null } = {}) {
  const getPath = () => resolveSubmissionsPath(storePath);

  function readQueue() {
    const file = getPath();
    try {
      return normalizeQueue(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (err) {
      if (err?.code === 'ENOENT') return emptyQueue();
      throw err;
    }
  }

  function writeAtomic(file, data) {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600, encoding: 'utf8' });
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmp, file);
        try { fs.chmodSync(file, 0o600); } catch { /* ignore on Windows */ }
        return;
      } catch (err) {
        lastErr = err;
        if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
          sleepSync(15 * (attempt + 1));
          continue;
        }
        break;
      }
    }
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw lastErr;
  }

  function withQueueLock(fn) {
    const file = getPath();
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lockPath = `${file}.lock`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let fd = null;
    let delay = 8;

    while (fd === null) {
      try {
        fd = fs.openSync(lockPath, 'wx', 0o600);
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const st = fs.statSync(lockPath);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
            try { fs.unlinkSync(lockPath); } catch { /* raced */ }
            continue;
          }
        } catch {
          continue;
        }
        if (Date.now() >= deadline) throw new Error('Submissions queue lock timeout; retry');
        sleepSync(delay);
        delay = Math.min(delay * 2, 80);
      }
    }

    try {
      const current = readQueue();
      let dirty = true;
      const result = fn(current, { skipSave: () => { dirty = false; } });
      if (dirty) writeAtomic(file, current);
      return result;
    } finally {
      try { fs.closeSync(fd); } catch { /* ignore */ }
      try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
    }
  }

  function submitDraft({ grantId, grantLabel, kind, payload }) {
    if (!grantId) throw new Error('Contributor grant identity is required');
    if (kind !== 'practice-note' && kind !== 'contribution-proposal') {
      throw new Error('Unsupported submission kind');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Submission payload object required');
    }
    if (payload.consent !== true) {
      throw new Error('Explicit informed sharing consent (consent: true) is required');
    }
    if (payload.noPatientData !== true) {
      throw new Error('Explicit no-patient-data confirmation (noPatientData: true) is required');
    }
    if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_SUBMISSION_BYTES) {
      throw new Error('Submission exceeds 32 KB limit');
    }

    const today = new Date().toISOString().slice(0, 10);
    const normalizedPayload = kind === 'practice-note'
      ? validatePracticeNoteSubmission(payload, today)
      : validateContributionProposalSubmission(payload);

    const payloadSha256 = createHash('sha256').update(JSON.stringify(normalizedPayload), 'utf8').digest('hex');

    return withQueueLock((queue) => {
      const cutoff = Date.now() - 86_400_000;
      const recentForGrant = queue.submissions.filter(
        (s) => s.submittedBy?.grantId === grantId && Date.parse(s.submittedAt) > cutoff,
      );
      if (recentForGrant.length >= MAX_DAILY_PER_GRANT) {
        throw new Error(`Daily submission cap (${MAX_DAILY_PER_GRANT}/24h) reached for this contributor token`);
      }

      const duplicate = queue.submissions.find(
        (s) => s.payloadSha256 === payloadSha256 && s.status === 'pending-curation',
      );
      if (duplicate) {
        throw new Error(`An identical draft (${duplicate.id}) is already pending curation`);
      }

      const record = {
        id: makeSubId(),
        kind,
        status: 'pending-curation',
        sharedToSwm: false,
        submittedAt: new Date().toISOString(),
        submittedBy: {
          grantId,
          label: String(grantLabel || grantId),
        },
        payloadSha256,
        payload: normalizedPayload,
        review: null,
      };
      queue.submissions.push(record);
      return { ...record };
    });
  }

  function listSubmissions({ status = 'pending-curation', grantId = null, limit = 50 } = {}) {
    const queue = readQueue();
    const max = Math.max(1, Math.min(200, Number(limit) || 50));
    const normStatus = status === 'pending' ? 'pending-curation' : status;
    let items = queue.submissions.filter((item) => {
      if (grantId && item.submittedBy?.grantId !== grantId) return false;
      if (normStatus && normStatus !== 'all' && item.status !== normStatus) return false;
      return true;
    });
    items = items.slice(-max).reverse();
    return {
      total: items.length,
      submissions: items,
    };
  }

  function getSubmission(id) {
    const queue = readQueue();
    const found = queue.submissions.find((s) => s.id === String(id || '').trim());
    return found ? { ...found } : null;
  }

  async function reviewSubmission({
    id,
    decision,
    reviewer = 'owner',
    curatorNote = '',
    addToPack = false,
    packPath = null,
  }) {
    if (decision !== 'approve' && decision !== 'reject') {
      throw new Error('decision must be "approve" or "reject"');
    }
    const cleanReviewer = String(reviewer || 'owner').trim().slice(0, 120) || 'owner';
    const cleanNote = String(curatorNote || '').replace(CONTROL_CHAR_RE, ' ').trim().slice(0, 500);
    if (decision === 'reject' && !cleanNote) {
      throw new Error('Provide a curatorNote/reason when rejecting a submission');
    }

    let upsertPracticeNotes = null;
    if (decision === 'approve' && addToPack) {
      try {
        ({ upsertPracticeNotes } = await import('./scripts/add-practice-note.mjs'));
      } catch (err) {
        if (err?.code === 'ERR_MODULE_NOT_FOUND') {
          throw new Error('--add-to-pack requires a full repo checkout containing scripts/add-practice-note.mjs and protocols/practice-notes/; approve without --add-to-pack on the VPS runtime, then upsert locally');
        }
        throw err;
      }
    }

    return withQueueLock((queue) => {
      const item = queue.submissions.find((s) => s.id === String(id || '').trim());
      if (!item) throw new Error(`Submission not found: ${id}`);
      if (decision === 'approve' && addToPack && item.kind !== 'practice-note') {
        throw new Error('Only practice-note submissions can be added to a practice-notes pack');
      }

      let packResult = null;
      if (decision === 'approve' && addToPack && item.kind === 'practice-note') {
        const note = item.payload?.note;
        if (!note) throw new Error('Submission has no practice note payload');
        packResult = upsertPracticeNotes({
          ...(packPath ? { packPath } : {}),
          incomingNotes: [note],
        });
      }

      item.status = decision === 'approve' ? 'approved' : 'rejected';
      item.review = {
        decision,
        reviewer: cleanReviewer,
        curatorNote: cleanNote || null,
        reviewedAt: new Date().toISOString(),
        payloadSha256: item.payloadSha256,
        ...(packResult ? { addedToPack: packResult } : {}),
      };
      return { ...item };
    });
  }

  function getQueueCounts() {
    const queue = readQueue();
    const counts = { 'pending-curation': 0, approved: 0, rejected: 0, total: queue.submissions.length };
    for (const item of queue.submissions) {
      counts[item.status] = (counts[item.status] || 0) + 1;
    }
    return counts;
  }

  return {
    getPath,
    submitDraft,
    listSubmissions,
    getSubmission,
    reviewSubmission,
    getQueueCounts,
  };
}
