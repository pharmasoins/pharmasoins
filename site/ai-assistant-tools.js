// Safe, Quebec-law-compliant tool & action-staging engine for the Pharmasoins AI Assistant tab.
// - Read-only workspace context is pre-pseudonymized by site/ai-assistant-privacy.js.
// - Every write/cleanup mutation MUST be validated here and explicitly approved by a pharmacist
//   via the interactive Action Confirmation Card (Loi 25 art. 12.1 + OPQ professional judgment).
// - Destructive operations (patient/case deletion, vault export, BYOK/key edits, auto-SMS/email)
//   are permanently blocked.
// Pure ESM with zero Node built-ins and zero relative imports.

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_URGENCIES = new Set(['urgent', 'semi-urgent', 'non-urgent']);
const ALLOWED_FOLLOWUP_STATUSES = new Set(['pending', 'completed', 'cancelled']);
const ALLOWED_FOLLOWUP_OUTCOMES = new Set(['intervention', 'stable', 'adjusted', 'referred', 'unreachable', 'other']);
const ALLOWED_CASE_STATUSES = new Set(['received', 'callback', 'done', 'cancelled', 'unreachable', 'refused']);
const ALLOWED_SHIFT_SLOTS = new Set(['', 'am', 'pm', 'evening']);
const ALLOWED_STICKY_COLORS = new Set(['amber', 'blue', 'teal', 'rose']);
const ALLOWED_VAX_STATUSES = new Set(['planned', 'to_confirm', 'to_call', 'present', 'vaccinated', 'cancelled']);
const ALLOWED_ACTION_TYPES = new Set([
  'followup.create',
  'followup.update',
  'followup.bulk_reschedule',
  'consultation.add_note',
  'consultation.update_meta',
  'consultation.draft_soap',
  'vaccination.update_status',
  'agenda.add',
  'agenda.update',
  'chat.post',
  'chat.sticky_add',
]);

const ACTION_BLOCK_RE = /```pharmasoins-actions\s*([\s\S]*?)```/i;

function cleanStr(v, max = 500) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(v, max = 4000) {
  return String(v ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

function isValidIsoDate(s) {
  if (!ISO_DATE_RE.test(String(s || ''))) return false;
  const [y, m, d] = String(s).split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

export function addDaysToIso(iso, days) {
  const base = isValidIsoDate(iso) ? iso : new Date().toISOString().slice(0, 10);
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(y, m - 1, d + (Number(days) || 0));
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

/**
 * Build the grounded system prompt with compact pseudonymized vault context and the strict
 * action-proposal contract. Never contains any real patient identifier.
 */
export function buildAssistantSystemPrompt(privacySession, {
  language = 'fr',
  clinicalContextBlock = '',
  ragContextBlock = '',
  linkedFocus = null,
} = {}) {
  const isEn = language === 'en';
  const ctx = privacySession?.scrubbedContext ?? {
    today: new Date().toISOString().slice(0, 10),
    cases: [],
    followUps: [],
    vaccinations: [],
    chatTabs: [],
    agendaTasks: [],
    stickies: [],
  };

  // Bound serialized context cleanly so even large vaults fit easily in fast context windows.
  const compactCtx = {
    today: ctx.today,
    counts: privacySession?.stats ?? {},
    followUps: ctx.followUps.slice(0, 60),
    cases: ctx.cases.slice(0, 40),
    vaccinations: ctx.vaccinations.slice(0, 30),
    chatTabs: ctx.chatTabs.slice(0, 20),
    agendaTasks: ctx.agendaTasks.slice(0, 40),
    stickies: ctx.stickies.slice(0, 12),
  };

  const langRule = isEn
    ? 'Respond in clear, concise Canadian clinical English (switch to Quebec French if the pharmacist writes in French).'
    : 'Réponds en français québécois professionnel clair et concis (bascule en anglais si le pharmacien écrit en anglais).';

  const parts = [
    'Tu es l’Assistant IA clinique et opérationnel de Pharmasoins, destiné exclusivement aux pharmaciens et à leur équipe au Québec.',
    langRule,
    '',
    'RÈGLES DE CONFORMITÉ QUÉBEC (LOI 25, LRSSS, OPQ) — NON NÉGOCIABLES :',
    '1. Confidentialité Zéro-PHI : les patients sont représentés uniquement par des alias pseudonymisés ([P-01], [P-02]…), les consultations par CASE-1… et les suivis par FU-1…. Conserve toujours ces alias exacts dans ta réponse et dans les blocs d’actions (l’interface locale réhydrate les noms en toute confidentialité).',
    '2. Jugement professionnel (OPQ) : tu es un outil d’aide à la documentation, au triage et à l’organisation. Ne prétends jamais remplacer le jugement du pharmacien, ni certifier la conformité Loi 25 ou la facturation RAMQ.',
    '3. Urgences cliniques : rappelle systématiquement le 911 (signaux d’alarme) et Info-Santé 811 lorsqu’une question clinique implique une évaluation patient.',
    '4. Décisions humaines (Loi 25 art. 12.1) : pour TOUTE création, modification ou nettoyage de dossiers (suivis, notes de consultation, vaccination, agenda d’équipe, clavardage), tu ne modifies rien seul — tu proposes un bloc JSON structuré ```pharmasoins-actions``` que le pharmacien pourra cocher et approuver en un clic.',
    '5. Actions interdites : ne propose jamais de supprimer définitivement un dossier patient ou une consultation, ni d’envoyer automatiquement un SMS/courriel/fax à un patient.',
    '',
    'FORMAT DU BLOC D’ACTIONS (UNIQUEMENT lorsque le pharmacien demande de créer, modifier, reporter, compléter ou nettoyer des éléments) :',
    '```pharmasoins-actions',
    '{',
    '  "summary": "Résumé court en français des changements proposés",',
    '  "actions": [',
    '    { "type": "followup.update", "followUpAlias": "FU-1", "dueOn": "2026-12-31", "urgency": "urgent", "note": "..." },',
    '    { "type": "followup.create", "caseAlias": "CASE-2", "firstDueOn": "2027-01-06", "actType": "suivi-clinique", "urgency": "non-urgent", "note": "..." },',
    '    { "type": "followup.bulk_reschedule", "filter": "overdue", "targetDate": "2026-12-31" },',
    '    { "type": "consultation.add_note", "caseAlias": "CASE-1", "text": "..." },',
    '    { "type": "consultation.update_meta", "caseAlias": "CASE-1", "status": "callback", "urgency": "urgent" },',
    '    { "type": "consultation.draft_soap", "caseAlias": "CASE-1", "soapDraft": "..." },',
    '    { "type": "vaccination.update_status", "vaxAlias": "VAX-1", "status": "to_confirm" },',
    '    { "type": "agenda.add", "dueDate": "2026-12-31", "shiftSlot": "am", "urgent": false, "text": "..." },',
    '    { "type": "agenda.update", "taskAlias": "TASK-1", "dueDate": "2026-12-31", "taskStatus": "done" },',
    '    { "type": "chat.post", "tabAlias": "TAB-1", "text": "...", "isTask": true, "urgent": false },',
    '    { "type": "chat.sticky_add", "color": "amber", "text": "..." }',
    '  ]',
    '}',
    '```',
    'Utilise UNIQUEMENT les alias présents dans le contexte ci-dessous. Pour les questions purement informatives ou cliniques sans modification demandée, n’inclus PAS de bloc pharmasoins-actions.',
    '',
    'ÉTAT PSEUDONYMISÉ DU TABLEAU DE BORD LOCAL (JSON) :',
    JSON.stringify(compactCtx),
  ];

  if (linkedFocus && linkedFocus.alias) {
    parts.push(
      '',
      linkedFocus.kind === 'consultation'
        ? `DOSSIER PRINCIPAL DE CETTE DISCUSSION : Consultation ${linkedFocus.alias}${linkedFocus.patientAlias ? ` (patient ${linkedFocus.patientAlias})` : ''}. Priorise ce dossier dans tes réponses et actions.`
        : `DOSSIER PRINCIPAL DE CETTE DISCUSSION : Patient ${linkedFocus.alias}. Priorise les consultations, suivis et vaccinations liés à ${linkedFocus.alias}.`,
    );
  }

  if (ragContextBlock) {
    parts.push('', 'DOCUMENTS LOCAUX ATTACHÉS (RAG LOCAL — DÉNOMINALISÉS) :', ragContextBlock);
  }

  if (clinicalContextBlock) {
    parts.push('', 'RÉFÉRENCES CLINIQUES QUÉBEC (DKG / OPQ / INESSS / RAMQ — VÉRIFIER À LA SOURCE) :', clinicalContextBlock);
  }

  return parts.join('\n');
}

/**
 * Detect whether a user message likely contains a clinical pharmacy question worth grounding
 * with Pharmasoins' zero-PII DKG / MCP Quebec clinical retrieval.
 */
export function isLikelyClinicalQuestion(text) {
  const s = String(text || '').toLowerCase();
  if (!s || s.length < 6) return false;
  return /\b(?:dose|posologie|clcr|dfge|egfr|crcl|r[eé]nal|h[eé]patique|interaction|allergie|p[eé]nicilline|b[eê]ta-?lactame|c[eé]falex|cephalex|grossesse|allaitement|p[eé]diatri|pl\s*67|loi\s*31|loi\s*67|inesss|opq|ramq|facturation|r[eè]gle\s*\d+|code\s+d['’]acte|prolongation|ajustement|substitu|vaccin|piq|shingrix|zona|cystite|uti|urinaire|sinusite|otite|pharyngite|strep|cou|contraception|apixaban|eliquis|warfarine|rni|inr|metformine|statine|antibiotique|cortico|asthme|mpoc|diab[eè]te|ozempic|hta|hypertension|antiviral|paxlovid|valacyclovir|nitrofuranto|amoxicilline|doxycycline|sadmans|chum-?\d*|optilab|rappel|din\b|migraine|goutte|acn[eé]|ecz[eé]ma|rgo|reflux|voyage|effets?\s+secondaires?|contre-?indication|protocole|ligne\s+directrice|guideline)\b/i.test(s);
}

const AUTO_EXPLICIT_DEEP_RE = /\b(?:analyse\s+approfondie|revue\s+compl[eè]te|diagnostic\s+diff[eé]rentiel|diff[eé]rentiel|comparer\s+les\s+options|deep\s+analysis|comprehensive\s+review|differential|compare\s+options)\b/i;
const AUTO_HIGH_COMPLEXITY_RES = Object.freeze([
  /\b(?:clcr|dfge|egfr|crcl|r[eé]nal|h[eé]patique|insuffisance\s+r[eé]nale|cirrhose|dialyse|sadmans)\b/i,
  /\b(?:grossesse|enceinte|allaitement|pregnan|lactat|t[eé]ratog)/i,
  /\b(?:p[eé]diatri|enfant|nourrisson|mg\/kg|pediatric|infant)\b/i,
  /\b(?:911|hyperkali|potassium|k\+|inr|rin|ta\s*\d{3}|urgence|choc|anaphylax|douleur\s+thoracique|avc|suicid|scar|sjs|ten|dress)\b/i,
  /\b(?:interaction|polypharm|allergie|r[eé]activit[eé]\s+crois[eé]e|cha[iî]ne\s+r1|cyp\w*|antagon|contre-?indication)\b/i,
  /\b(?:r[eè]gle\s*(?:30|31|32|38|10)|non-?cumul|concomit|pl\s*67|loi\s*67|6\.2\.4\.1|chum-\d+|optilab)\b/i,
]);

/**
 * Pure deterministic Auto-routing policy for the assistant model picker.
 * Zero network, zero side effects: picks one of four clinical effort tiers.
 */
export function resolveAssistantAutoRoute({
  prompt = '',
  hasRagDocs = false,
  hasLinkedRecord = false,
  historyLength = 0,
  language = 'fr',
} = {}) {
  const text = String(prompt ?? '');
  const explicitDeep = AUTO_EXPLICIT_DEEP_RE.test(text);
  let highComplexityCount = 0;
  for (const re of AUTO_HIGH_COMPLEXITY_RES) {
    if (re.test(text)) highComplexityCount += 1;
  }

  if (
    explicitDeep
    || highComplexityCount >= 3
    || (hasRagDocs && highComplexityCount >= 2)
  ) {
    return {
      model: 'DeepSeek-V4.1-Flash-1214',
      reasoningEffort: 'low',
      tier: 'deep',
      labelFr: 'Approfondi',
      labelEn: 'Deep',
    };
  }

  if (
    highComplexityCount >= 2
    || (highComplexityCount >= 1 && text.length >= 260)
  ) {
    return {
      model: 'Digby-Dart-1',
      reasoningEffort: 'high',
      tier: 'clinical-high',
      labelFr: 'Approfondi',
      labelEn: 'Deep',
    };
  }

  if (
    isLikelyClinicalQuestion(text)
    || highComplexityCount === 1
    || (hasLinkedRecord && text.length >= 80)
  ) {
    return {
      model: 'Digby-Dart-1',
      reasoningEffort: 'low',
      tier: 'clinical-fast',
      labelFr: 'Rapide',
      labelEn: 'Fast',
    };
  }

  return {
    model: 'Digby-Dart-1',
    reasoningEffort: 'off',
    tier: 'instant',
    labelFr: 'Instantané',
    labelEn: 'Instant',
  };
}

/**
 * Extract, strip, validate, and locally rehydrate any proposed ```pharmasoins-actions``` block
 * from an assistant response. Rejects unknown or destructive operations cleanly.
 */
export function parseAndValidateActionPlan(rawText, privacySession, { language = 'fr' } = {}) {
  const en = language === 'en';
  const source = String(rawText ?? '');
  const match = ACTION_BLOCK_RE.exec(source);
  const displayMarkdown = (match
    ? `${source.slice(0, match.index).trimEnd()}\n\n${source.slice(match.index + match[0].length).trimStart()}`
    : source).trim();

  if (!match) {
    return { displayMarkdown, plan: null, rejected: [] };
  }

  let parsed = null;
  try {
    parsed = JSON.parse(match[1].trim());
  } catch {
    return {
      displayMarkdown,
      plan: null,
      rejected: [{ type: 'parse-error', reason: en ? 'Invalid action block JSON' : 'Bloc d’actions JSON invalide' }],
    };
  }

  const rawActions = Array.isArray(parsed?.actions) ? parsed.actions.slice(0, 25) : [];
  const actions = [];
  const rejected = [];
  let seq = 0;

  const pushValid = (entry) => {
    actions.push({
      id: `act-${++seq}`,
      checked: true,
      status: 'pending',
      error: '',
      ...entry,
    });
  };

  for (const raw of rawActions) {
    if (!raw || typeof raw !== 'object') continue;
    const type = cleanStr(raw.type, 48).toLowerCase();
    if (!ALLOWED_ACTION_TYPES.has(type)) {
      rejected.push({
        type: type || 'unknown',
        reason: en
          ? `Blocked action "${type || 'unknown'}" (not permitted by safety policy).`
          : `Action bloquée « ${type || 'inconnue'} » (interdite par la politique de sécurité).`,
      });
      continue;
    }

    if (type === 'followup.bulk_reschedule') {
      const targetDate = cleanStr(raw.targetDate || raw.dueOn, 16);
      if (!isValidIsoDate(targetDate)) {
        rejected.push({ type, reason: en ? 'Invalid target date' : 'Date cible invalide' });
        continue;
      }
      const filter = cleanStr(raw.filter, 24).toLowerCase() || 'overdue';
      const today = privacySession?.today || new Date().toISOString().slice(0, 10);
      const list = privacySession?.scrubbedContext?.followUps ?? [];
      const matching = list.filter((f) => {
        if (f.status !== 'pending') return false;
        if (filter === 'overdue') return f.dueOn && f.dueOn < today;
        if (filter === 'today') return f.dueOn === today;
        if (filter === 'overdue_and_today') return f.dueOn && f.dueOn <= today;
        return false;
      }).slice(0, 25);
      for (const item of matching) {
        const resolved = privacySession.resolveFollowUp(item.alias);
        if (!resolved) continue;
        const patName = resolved.patient?.fullName || item.patientAlias;
        pushValid({
          type: 'followup.update',
          label: en
            ? `Reschedule follow-up for ${patName}`
            : `Reporter le suivi de ${patName}`,
          detail: `${resolved.raw.dueOn || '—'} → ${targetDate}${resolved.raw.note ? ` · ${cleanStr(resolved.raw.note, 80)}` : ''}`,
          payload: { id: resolved.id, dueOn: targetDate },
          link: { kind: 'followup', recordId: resolved.id, label: patName },
        });
      }
      continue;
    }

    if (type === 'followup.update') {
      const resolved = privacySession?.resolveFollowUp?.(raw.followUpAlias || raw.id);
      if (!resolved) {
        rejected.push({ type, reason: en ? 'Follow-up reference not found' : 'Référence de suivi introuvable' });
        continue;
      }
      const payload = { id: resolved.id };
      const changes = [];
      if (raw.dueOn !== undefined && raw.dueOn !== '') {
        const d = cleanStr(raw.dueOn, 16);
        if (!isValidIsoDate(d)) {
          rejected.push({ type, reason: en ? 'Invalid follow-up date' : 'Date de suivi invalide' });
          continue;
        }
        payload.dueOn = d;
        changes.push(`${resolved.raw.dueOn || '—'} → ${d}`);
      }
      if (raw.status !== undefined && raw.status !== '') {
        const st = cleanStr(raw.status, 24).toLowerCase();
        if (!ALLOWED_FOLLOWUP_STATUSES.has(st)) {
          rejected.push({ type, reason: en ? 'Invalid follow-up status' : 'Statut de suivi invalide' });
          continue;
        }
        payload.status = st;
        changes.push(en ? `Status: ${st}` : `Statut : ${st === 'completed' ? 'Complété' : (st === 'cancelled' ? 'Annulé' : 'En attente')}`);
      }
      if (raw.outcome !== undefined && raw.outcome !== '') {
        const out = cleanStr(raw.outcome, 32).toLowerCase();
        if (ALLOWED_FOLLOWUP_OUTCOMES.has(out)) {
          payload.outcome = out;
          changes.push(en ? `Outcome: ${out}` : `Issue : ${out}`);
        }
      }
      if (raw.urgency !== undefined && raw.urgency !== '') {
        const u = cleanStr(raw.urgency, 24).toLowerCase();
        if (ALLOWED_URGENCIES.has(u)) {
          payload.urgency = u;
          changes.push(en ? `Urgency: ${u}` : `Urgence : ${u}`);
        }
      }
      if (raw.actType !== undefined && cleanStr(raw.actType, 120)) {
        payload.actType = cleanStr(raw.actType, 120);
        changes.push(payload.actType);
      }
      if (raw.note !== undefined) {
        const note = privacySession.rehydrateDisplayText(cleanMultiline(raw.note, 2000));
        payload.note = note;
        changes.push(en ? `Note: ${cleanStr(note, 90)}` : `Note : ${cleanStr(note, 90)}`);
      }
      if (raw.interventionNote !== undefined) {
        const inote = privacySession.rehydrateDisplayText(cleanMultiline(raw.interventionNote, 4000));
        payload.interventionNote = inote;
        changes.push(en ? `Intervention: ${cleanStr(inote, 90)}` : `Intervention : ${cleanStr(inote, 90)}`);
      }
      if (changes.length === 0) continue;
      const patName = resolved.patient?.fullName || resolved.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update follow-up — ${patName}` : `Modifier le suivi — ${patName}`,
        detail: changes.join(' · '),
        payload,
        link: { kind: 'followup', recordId: resolved.id, label: patName },
      });
      continue;
    }

    if (type === 'followup.create') {
      const firstDueOn = cleanStr(raw.firstDueOn || raw.dueOn, 16);
      if (!isValidIsoDate(firstDueOn)) {
        rejected.push({ type, reason: en ? 'Invalid due date' : 'Date d’échéance invalide' });
        continue;
      }
      const plannedCount = raw.plannedCount === undefined ? 1 : Number(raw.plannedCount);
      const intervalDays = raw.intervalDays === undefined ? 14 : Number(raw.intervalDays);
      if (!Number.isInteger(plannedCount) || plannedCount < 1 || plannedCount > 12) {
        rejected.push({ type, reason: en ? 'Invalid occurrence count' : 'Nombre d’occurrences invalide' });
        continue;
      }
      const urgency = ALLOWED_URGENCIES.has(cleanStr(raw.urgency, 24).toLowerCase())
        ? cleanStr(raw.urgency, 24).toLowerCase()
        : 'non-urgent';
      const actType = cleanStr(raw.actType, 120) || 'suivi-clinique';
      const note = privacySession.rehydrateDisplayText(cleanStr(raw.note, 1000));
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.caseId);
      if (resolvedCase) {
        const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
        pushValid({
          type: 'followup.create_by_case',
          label: en ? `Create follow-up — ${patName}` : `Ajouter un suivi — ${patName}`,
          detail: `${firstDueOn} · ${actType}${plannedCount > 1 ? ` (${plannedCount}× / ${intervalDays} j)` : ''}${note ? ` · ${cleanStr(note, 90)}` : ''}`,
          payload: {
            id: resolvedCase.id,
            firstDueOn,
            plannedCount,
            intervalDays: Number.isInteger(intervalDays) && intervalDays >= 1 && intervalDays <= 365 ? intervalDays : 14,
            urgency,
            actType,
            note,
          },
          link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
        });
        continue;
      }
      const resolvedPat = privacySession?.resolvePatient?.(raw.patientAlias || raw.patient);
      if (resolvedPat && (resolvedPat.ramq?.length >= 4 || (resolvedPat.firstName && resolvedPat.lastName && resolvedPat.phone))) {
        pushValid({
          type: 'followup.create',
          label: en ? `Create follow-up — ${resolvedPat.fullName}` : `Ajouter un suivi — ${resolvedPat.fullName}`,
          detail: `${firstDueOn} · ${actType}${note ? ` · ${cleanStr(note, 90)}` : ''}`,
          payload: {
            firstName: resolvedPat.firstName || '',
            lastName: resolvedPat.lastName || '',
            phone: resolvedPat.phone || '',
            ramq: resolvedPat.ramq || '',
            firstDueOn,
            plannedCount,
            intervalDays: Number.isInteger(intervalDays) && intervalDays >= 1 && intervalDays <= 365 ? intervalDays : 14,
            urgency,
            actType,
            note,
          },
        });
      } else {
        rejected.push({ type, reason: en ? 'Target patient or consultation not found' : 'Patient ou consultation cible introuvable' });
      }
      continue;
    }

    if (type === 'consultation.add_note') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      const textVal = privacySession.rehydrateDisplayText(cleanMultiline(raw.text || raw.note, 2000));
      if (!resolvedCase || !textVal) {
        rejected.push({ type, reason: en ? 'Missing consultation or note text' : 'Consultation ou texte de note manquant' });
        continue;
      }
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Add consultation note — ${patName}` : `Ajouter une note au dossier — ${patName}`,
        detail: cleanStr(textVal, 120),
        payload: { id: resolvedCase.id, text: textVal },
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'consultation.update_meta') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      if (!resolvedCase) {
        rejected.push({ type, reason: en ? 'Consultation not found' : 'Consultation introuvable' });
        continue;
      }
      const status = cleanStr(raw.status, 24).toLowerCase();
      const urgency = cleanStr(raw.urgency, 24).toLowerCase();
      const changes = [];
      const payload = { id: resolvedCase.id };
      if (ALLOWED_CASE_STATUSES.has(status)) {
        payload.status = status;
        changes.push(en ? `Status: ${status}` : `Statut : ${status}`);
      }
      if (ALLOWED_URGENCIES.has(urgency)) {
        payload.urgency = urgency;
        changes.push(en ? `Urgency: ${urgency}` : `Urgence : ${urgency}`);
      }
      if (!changes.length) continue;
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update consultation — ${patName}` : `Mettre à jour la consultation — ${patName}`,
        detail: changes.join(' · '),
        payload,
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'consultation.draft_soap') {
      const resolvedCase = privacySession?.resolveCase?.(raw.caseAlias || raw.id);
      const soapDraft = privacySession.rehydrateDisplayText(cleanMultiline(raw.soapDraft || raw.text, 6000));
      if (!resolvedCase || !soapDraft) {
        rejected.push({ type, reason: en ? 'Missing consultation or draft SOAP' : 'Consultation ou brouillon SOAP manquant' });
        continue;
      }
      const patName = resolvedCase.patient?.fullName || resolvedCase.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Save draft SOAP — ${patName} (review required)` : `Enregistrer brouillon SOAP — ${patName} (à réviser)`,
        detail: cleanStr(soapDraft, 130),
        payload: { id: resolvedCase.id, soapDraft },
        link: { kind: 'consultation', recordId: resolvedCase.id, label: patName },
      });
      continue;
    }

    if (type === 'vaccination.update_status') {
      const resolvedVax = privacySession?.resolveVaccination?.(raw.vaxAlias || raw.id);
      const nextStatus = cleanStr(raw.status, 32).toLowerCase();
      if (!resolvedVax || !ALLOWED_VAX_STATUSES.has(nextStatus)) {
        rejected.push({ type, reason: en ? 'Invalid vaccination record or status' : 'Rendez-vous ou statut vaccination invalide' });
        continue;
      }
      const patName = resolvedVax.patient?.fullName || resolvedVax.summary.patientAlias;
      pushValid({
        type,
        label: en ? `Update vaccination — ${patName}` : `Mettre à jour vaccination — ${patName}`,
        detail: `${resolvedVax.summary.status} → ${nextStatus}${resolvedVax.summary.date ? ` (${resolvedVax.summary.date})` : ''}`,
        payload: { id: resolvedVax.id, appointment: { ...resolvedVax.raw, status: nextStatus } },
        link: { kind: 'vaccination', recordId: resolvedVax.id, label: patName },
      });
      continue;
    }

    if (type === 'agenda.add') {
      const dueDate = cleanStr(raw.dueDate, 16);
      const textVal = privacySession.rehydrateDisplayText(cleanStr(raw.text, 1000));
      if (!isValidIsoDate(dueDate) || !textVal) {
        rejected.push({ type, reason: en ? 'Invalid agenda date or note' : 'Date ou note d’agenda invalide' });
        continue;
      }
      const shiftSlot = ALLOWED_SHIFT_SLOTS.has(cleanStr(raw.shiftSlot, 16).toLowerCase())
        ? cleanStr(raw.shiftSlot, 16).toLowerCase()
        : '';
      const tab = privacySession?.resolveChatTab?.(raw.tabAlias);
      pushValid({
        type,
        label: en ? `Add team agenda note (${dueDate})` : `Ajouter une note à l’agenda (${dueDate})`,
        detail: `${shiftSlot ? `[${shiftSlot}] ` : ''}${raw.urgent ? 'Urgent · ' : ''}${cleanStr(textVal, 110)}`,
        payload: {
          tabId: tab?.id || 'lab-general',
          text: textVal,
          isTask: true,
          dueDate,
          shiftSlot,
          urgent: Boolean(raw.urgent),
        },
      });
      continue;
    }

    if (type === 'agenda.update') {
      const resolvedTask = privacySession?.resolveAgendaTask?.(raw.taskAlias || raw.id);
      if (!resolvedTask) {
        rejected.push({ type, reason: en ? 'Team agenda task not found' : 'Note d’agenda introuvable' });
        continue;
      }
      const payload = { id: resolvedTask.id };
      const changes = [];
      if (raw.dueDate !== undefined && raw.dueDate !== '') {
        const d = cleanStr(raw.dueDate, 16);
        if (!isValidIsoDate(d)) continue;
        payload.dueDate = d;
        changes.push(`${resolvedTask.summary.dueDate || '—'} → ${d}`);
      }
      if (raw.taskStatus && ['todo', 'doing', 'done'].includes(cleanStr(raw.taskStatus, 16).toLowerCase())) {
        payload.taskStatus = cleanStr(raw.taskStatus, 16).toLowerCase();
        changes.push(payload.taskStatus === 'done' ? (en ? 'Done ✓' : 'Fait ✓') : payload.taskStatus);
      }
      if (raw.text !== undefined && cleanStr(raw.text, 1000)) {
        payload.text = privacySession.rehydrateDisplayText(cleanStr(raw.text, 1000));
        changes.push(cleanStr(payload.text, 90));
      }
      if (!changes.length) continue;
      pushValid({
        type,
        label: en ? 'Update team agenda note' : 'Modifier la note d’agenda',
        detail: changes.join(' · '),
        payload,
      });
      continue;
    }

    if (type === 'chat.post') {
      const textVal = privacySession.rehydrateDisplayText(cleanMultiline(raw.text, 1500));
      if (!textVal) continue;
      const tab = privacySession?.resolveChatTab?.(raw.tabAlias);
      pushValid({
        type,
        label: en ? `Post in Team chat (${tab?.title || 'Laboratoire'})` : `Publier dans Clavardage (${tab?.title || 'Laboratoire'})`,
        detail: cleanStr(textVal, 110),
        payload: {
          tabId: tab?.id || 'lab-general',
          text: textVal,
          isTask: Boolean(raw.isTask),
          urgent: Boolean(raw.urgent),
        },
      });
      continue;
    }

    if (type === 'chat.sticky_add') {
      const textVal = privacySession.rehydrateDisplayText(cleanStr(raw.text, 240));
      if (!textVal) continue;
      const color = ALLOWED_STICKY_COLORS.has(cleanStr(raw.color, 16).toLowerCase())
        ? cleanStr(raw.color, 16).toLowerCase()
        : 'amber';
      pushValid({
        type,
        label: en ? 'Pin team sticky note' : 'Épingler un post-it d’équipe',
        detail: cleanStr(textVal, 110),
        payload: { text: textVal, color },
      });
    }
  }

  if (actions.length === 0) {
    return { displayMarkdown, plan: null, rejected };
  }

  return {
    displayMarkdown,
    plan: {
      summary: privacySession.rehydrateDisplayText(cleanStr(parsed?.summary, 240))
        || (en ? `${actions.length} proposed action(s)` : `${actions.length} action(s) proposée(s)`),
      actions,
      applied: false,
    },
    rejected,
  };
}

/**
 * Execute ONLY pharmacist-approved actions through the local encrypted PharmacyVault dispatch API,
 * stamping the active logged-in staff member on every mutation.
 */
export async function executeApprovedActions(actions, { api, activeActor = null } = {}) {
  const actorName = cleanStr(activeActor?.name, 120) || 'Pharmacien';
  const actorRole = cleanStr(activeActor?.role, 32) || 'pharmacist';
  const results = [];
  const touchedPanels = new Set();

  for (const act of actions) {
    if (!act || act.checked === false || act.status === 'done') continue;
    let reply = null;
    try {
      if (act.type === 'followup.update') {
        reply = await api('pharmacy-followup-update', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'followup.create_by_case') {
        reply = await api('pharmacy-followup-create-by-case', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'followup.create') {
        reply = await api('pharmacy-followup-create', act.payload);
        touchedPanels.add('schedule');
      } else if (act.type === 'consultation.add_note') {
        reply = await api('pharmacy-case-note', {
          id: act.payload.id,
          note: `[${actorName}] ${act.payload.text}`,
        });
        touchedPanels.add('cases');
      } else if (act.type === 'consultation.update_meta') {
        if (act.payload.status) {
          reply = await api('pharmacy-case-status', { id: act.payload.id, status: act.payload.status });
        }
        if (act.payload.urgency && (!reply || reply.ok)) {
          reply = await api('pharmacy-case-meta', { id: act.payload.id, urgency: act.payload.urgency });
        }
        touchedPanels.add('cases');
      } else if (act.type === 'consultation.draft_soap') {
        reply = await api('pharmacy-case-clinical', {
          id: act.payload.id,
          documentation: {
            soapDraft: act.payload.soapDraft,
            draftByAiAssistant: true,
            requiresPharmacistReview: true,
          },
        });
        touchedPanels.add('cases');
      } else if (act.type === 'vaccination.update_status') {
        reply = await api('pharmacy-vaccination-appointment-save', {
          appointment: act.payload.appointment,
        });
        touchedPanels.add('vaccination');
      } else if (act.type === 'agenda.add' || act.type === 'chat.post') {
        reply = await api('pharmacy-chat-message-add', {
          ...act.payload,
          senderName: actorName,
          senderRole: actorRole,
        });
        touchedPanels.add('chat');
      } else if (act.type === 'agenda.update') {
        reply = await api('pharmacy-chat-message-update', {
          ...act.payload,
          ...(act.payload.taskStatus === 'done' ? { completedBy: actorName } : {}),
        });
        touchedPanels.add('chat');
      } else if (act.type === 'chat.sticky_add') {
        reply = await api('pharmacy-chat-sticky-save', {
          ...act.payload,
          authorName: actorName,
          authorRole: actorRole,
        });
        touchedPanels.add('chat');
      } else {
        reply = { ok: false, code: 'action-unsupported' };
      }
    } catch (err) {
      reply = { ok: false, code: err?.message || 'action-failed' };
    }

    results.push({
      id: act.id,
      ok: Boolean(reply?.ok),
      error: reply?.ok ? '' : (reply?.code || 'action-failed'),
    });
  }

  return {
    results,
    appliedCount: results.filter((r) => r.ok).length,
    failedCount: results.filter((r) => !r.ok).length,
    touchedPanels: [...touchedPanels],
  };
}

/**
 * Deterministic zero-network local fallback when neither CQL nor a local Ollama/LM Studio server
 * is currently reachable. Lets pharmacists still summarize follow-ups/consultations and stage
 * common cleanup actions even completely offline.
 */
export function buildOfflineAssistantReply(userText, privacySession, { language = 'fr', reason = '' } = {}) {
  const en = language === 'en';
  const low = String(userText || '').toLowerCase();
  const ctx = privacySession?.scrubbedContext ?? { today: '', cases: [], followUps: [], vaccinations: [], agendaTasks: [] };
  const overdue = ctx.followUps.filter((f) => f.overdue);
  const dueToday = ctx.followUps.filter((f) => f.dueToday);
  const openCases = ctx.cases.filter((c) => c.status !== 'done');
  const urgentCases = openCases.filter((c) => c.urgency === 'urgent');
  const openTasks = ctx.agendaTasks.filter((t) => t.taskStatus !== 'done');

  const lines = [];
  if (reason) {
    lines.push(en
      ? `> **Local deterministic mode** (${reason}). Connect CQL Canada or a local Ollama / LM Studio server in **Settings** for full clinical reasoning.`
      : `> **Mode local déterministe** (${reason}). Connectez CQL Canada ou un serveur local Ollama / LM Studio dans **Paramètres** pour le raisonnement clinique complet.`);
    lines.push('');
  }

  // Detect bulk reschedule request for overdue follow-ups
  if (/(?:report|d[eé]plac|reschedul|nettoy|clean)/i.test(low) && /(?:suivi|follow-?up|retard|overdue)/i.test(low)) {
    const tomorrow = addDaysToIso(ctx.today, 1);
    if (overdue.length === 0) {
      lines.push(en
        ? 'No overdue follow-ups were found in the local vault.'
        : 'Aucun suivi en retard n’a été trouvé dans le dossier local.');
      return { text: lines.join('\n'), offline: true };
    }
    lines.push(en
      ? `Found **${overdue.length} overdue follow-up(s)**. Review and approve the reschedule plan below to move them to **${tomorrow}**:`
      : `J’ai trouvé **${overdue.length} suivi(s) en retard**. Vérifiez et approuvez le plan ci-dessous pour les reporter au **${tomorrow}** :`);
    lines.push('');
    lines.push('```pharmasoins-actions');
    lines.push(JSON.stringify({
      summary: en ? `Reschedule ${overdue.length} overdue follow-up(s) to ${tomorrow}` : `Reporter ${overdue.length} suivi(s) en retard au ${tomorrow}`,
      actions: [{ type: 'followup.bulk_reschedule', filter: 'overdue', targetDate: tomorrow }],
    }, null, 2));
    lines.push('```');
    return { text: lines.join('\n'), offline: true };
  }

  // Follow-ups summary
  if (/(?:suivi|follow-?up|retard|overdue|aujourd|today)/i.test(low)) {
    lines.push(en ? `### Follow-ups Summary (${ctx.today})` : `### Résumé des suivis (${ctx.today})`);
    lines.push('');
    lines.push(en
      ? `- **Overdue:** ${overdue.length}`
      : `- **En retard :** ${overdue.length}`);
    for (const f of overdue.slice(0, 10)) {
      lines.push(`  - ${f.patientAlias} (${f.dueOn}) — ${f.actType}${f.note ? ` : ${f.note}` : ''}`);
    }
    lines.push(en
      ? `- **Due today:** ${dueToday.length}`
      : `- **Prévus aujourd’hui :** ${dueToday.length}`);
    for (const f of dueToday.slice(0, 10)) {
      lines.push(`  - ${f.patientAlias} — ${f.actType}${f.note ? ` : ${f.note}` : ''}`);
    }
    return { text: lines.join('\n'), offline: true };
  }

  // Default comprehensive workspace digest
  lines.push(en ? `### Workspace Overview (${ctx.today})` : `### Aperçu du tableau de bord (${ctx.today})`);
  lines.push('');
  lines.push(en
    ? `- **Consultations open:** ${openCases.length} (${urgentCases.length} urgent)`
    : `- **Consultations en cours :** ${openCases.length} (${urgentCases.length} urgente(s))`);
  lines.push(en
    ? `- **Follow-ups:** ${overdue.length} overdue · ${dueToday.length} due today · ${ctx.followUps.length} total`
    : `- **Suivis :** ${overdue.length} en retard · ${dueToday.length} aujourd’hui · ${ctx.followUps.length} au total`);
  lines.push(en
    ? `- **Vaccination appointments:** ${ctx.vaccinations.length}`
    : `- **Rendez-vous vaccination :** ${ctx.vaccinations.length}`);
  lines.push(en
    ? `- **Open team agenda / tasks:** ${openTasks.length}`
    : `- **Notes d’agenda / tâches ouvertes :** ${openTasks.length}`);
  lines.push('');
  lines.push(en
    ? '_Tip: ask me to summarize overdue follow-ups, reschedule overdue follow-ups to tomorrow, or connect CQL / Ollama for full clinical Q&A._'
    : '_Astuce : demandez-moi de résumer les suivis en retard, de les reporter à demain, ou connectez CQL / Ollama pour vos questions cliniques._');
  return { text: lines.join('\n'), offline: true };
}
