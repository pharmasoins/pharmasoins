#!/usr/bin/env node
import { createHash, timingSafeEqual } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { isIP } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import { z } from "zod";
import {
  GRAPH_DESCRIPTION,
  GRAPH_ID,
  GRAPH_NAME,
  PRIMARY_GRAPH_DESCRIPTION,
  PRIMARY_GRAPH_NAME,
  PRIMARY_GRAPH_SLUG,
  daemonUrl,
  loadToken,
  pharmasoinsGraphId,
} from "./scripts/dkg.mjs";
import { assertReadSparql } from "./query-guard.mjs";
import { createAuthStore } from "./mcp-auth-store.mjs";
import { createSubmissionsStore } from "./mcp-submissions.mjs";
import { buildWwwAuthenticate, mountMcpOAuth, resolvePublicBaseUrl } from "./mcp-oauth.mjs";
import { mountWriter } from "./writer.mjs";
import { ingest } from "./scripts/intake.mjs";
import { publicStatus } from "./status.mjs";
import { searchEvidence, getEvidence } from "./evidence.mjs";
import { searchCatalog, getDocument, listTopics, searchProducts, CATALOG_TYPES } from "./catalog.mjs";
import {
  searchProtocols,
  getProtocol,
  listGuidelines,
  getGuideline,
  listBillingActs,
  getBillingAct,
  listProfessionalActivities,
  getProfessionalActivity,
  lookupBillingCode,
  listPracticeQuestions,
  getPracticeQuestion,
  listClinicalEvidence,
  getClinicalEvidence,
  lookupDrugReference,
  lookupTravelDestination,
  lookupPiqVaccine,
  lookupLabInterval,
  lookupLabRequisition,
  lookupDrugInteraction,
  lookupLactationPregnancy,
  lookupPediatricDosing,
  lookupRenalHepaticDosing,
  lookupCounterMatrix,
  lookupSafetyAlerts,
  lookupPracticeNotes,
  PRACTICE_NOTES_SUBGRAPH_NAME,
  searchClinicalKnowledge,
  listPharmasoinsProtocols,
  listDecisionTrees,
  getDecisionTree,
  searchPharmasoinsProducts,
  listPharmasoinsTopics,
  warmPharmasoinsGraphCache,
  hydratePharmasoinsGraphFromSnapshot,
} from "./pharmasoins-graph.mjs";

const PORT = Number(process.env.PHARMASOINS_MCP_PORT || process.env.AIPHARM_MCP_PORT || 27133);
const HOST = process.env.PHARMASOINS_MCP_HOST || process.env.AIPHARM_MCP_HOST || "127.0.0.1";
const PUBLIC_URL = (process.env.PHARMASOINS_MCP_PUBLIC_URL || process.env.AIPHARM_MCP_PUBLIC_URL || "https://pharmasoins.ca").replace(/\/$/, "");
const READER_TOKEN = (process.env.PHARMASOINS_READER_TOKEN || process.env.AIPHARM_READER_TOKEN || "").trim();
const OWNER_TOKEN = (process.env.PHARMASOINS_OWNER_TOKEN || process.env.AIPHARM_OWNER_TOKEN || "").trim();
const ALLOWED_HOSTS = (process.env.PHARMASOINS_ALLOWED_HOSTS || process.env.AIPHARM_ALLOWED_HOSTS || "127.0.0.1,localhost,pharmasoins.ca,www.pharmasoins.ca,mcp.pharmasoins.ca")
  .split(",").map((host) => host.trim()).filter(Boolean);
if (HOST && !ALLOWED_HOSTS.includes(HOST)) ALLOWED_HOSTS.push(HOST);

function trustedProxySet() {
  return new Set(
    (process.env.PHARMASOINS_TRUSTED_PROXIES || process.env.AIPHARM_TRUSTED_PROXIES || "127.0.0.1,::1,::ffff:127.0.0.1")
      .split(",")
      .map((ip) => ip.trim())
      .filter(Boolean),
  );
}

function mcpProxySecret() {
  return (process.env.PHARMASOINS_MCP_PROXY_SECRET || process.env.AIPHARM_MCP_PROXY_SECRET || process.env.MCP_PROXY_SECRET || "").trim();
}

function normalizeIpKey(rawIp) {
  let s = String(rawIp ?? "").trim().toLowerCase();
  if (!s) return "anon";
  const zoneIdx = s.indexOf("%");
  if (zoneIdx > 0) s = s.slice(0, zoneIdx);
  const v4Mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4Mapped) return v4Mapped[1];
  if (!isIP(s)) return s;
  if (!s.includes(":")) return s;
  const halves = s.split("::");
  if (halves.length > 2) return s;
  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return s;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return s;
  return `${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

function publicReadEnabled() {
  return (process.env.PHARMASOINS_PUBLIC_READ ?? process.env.AIPHARM_PUBLIC_READ) !== "false";
}

const authStore = new AsyncLocalStorage();
const buckets = new Map();
let active = 0;

function sameToken(presented, expected = READER_TOKEN) {
  if (!expected || !presented) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(req) {
  const header = String(req.headers.authorization || "").trim();
  const match = /^(?:Bearer\s+)+(\S+)$/i.exec(header);
  return match ? match[1] : "";
}

function clientKey(req, token) {
  if (token) {
    return `tok:${createHash("sha256").update(token).digest("hex").slice(0, 16)}`;
  }
  const remote = req.socket?.remoteAddress || "anon";
  if (trustedProxySet().has(remote)) {
    const expectedSecret = mcpProxySecret();
    const proxySecretOk = Boolean(
      expectedSecret && sameToken(String(req.headers["x-pharmasoins-proxy-secret"] || ""), expectedSecret),
    );
    const rawForwarded = (proxySecretOk ? req.headers["x-pharmasoins-client-ip"] : null)
      || req.headers["x-real-ip"]
      || req.headers["cf-connecting-ip"];
    if (typeof rawForwarded === "string") {
      const candidate = rawForwarded.split(",")[0].trim();
      if (isIP(candidate)) return `ip:${normalizeIpKey(candidate)}`;
    }
  }
  return `ip:${normalizeIpKey(remote)}`;
}

function takeSlot() {
  const now = Date.now();
  const ctx = authStore.getStore();
  const key = ctx?.key || "anon";
  const maxPerMin = Number(ctx?.rateLimitPerMin) > 0 ? Number(ctx.rateLimitPerMin) : 60;
  const prev = buckets.get(key);
  const next = !prev || prev.until <= now ? { count: 0, until: now + 60000 } : prev;
  // 60 read calls per client key per minute (or per-grant override) keeps multi-step
  // verification chains inside one window while bounding anonymous/public and token traffic.
  if (next.count >= maxPerMin || active >= 8) throw new Error("Query capacity exceeded; retry later");
  next.count += 1;
  buckets.set(key, next);
  active += 1;
  if (buckets.size > 2000) {
    for (const [id, value] of buckets) if (value.until <= now) buckets.delete(id);
  }
  return () => { active -= 1; };
}

function json(data) {
  return { content: [{ type: "text", text: JSON.stringify(data) }] };
}

async function dkgQuery(sparql, contextGraphId = GRAPH_ID) {
  const token = await loadToken();
  if (!token) throw new Error("Node token unavailable");
  const release = takeSlot();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(`${daemonUrl()}/api/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ sparql, contextGraphId, view: "shared-working-memory" }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    const payload = text ? JSON.parse(text) : {};
    if (!res.ok) {
      console.error(`[mcp] DKG upstream status ${res.status}`);
      throw new Error("DKG upstream query failed");
    }
    return payload;
  } finally {
    clearTimeout(timer);
    release();
  }
}

const READ_TOOLS = [
  "graph_info",
  "list_topics",
  "search_evidence",
  "get_evidence",
  "search_catalog",
  "get_document",
  "search_products",
  "search_protocols",
  "get_protocol",
  "list_guidelines",
  "get_guideline",
  "list_billing_acts",
  "get_billing_act",
  "lookup_billing_code",
  "list_professional_activities",
  "get_professional_activity",
  "list_practice_questions",
  "get_practice_question",
  "list_clinical_evidence",
  "get_clinical_evidence",
  "lookup_drug_reference",
  "lookup_travel_destination",
  "lookup_piq_vaccine",
  "lookup_lab_interval",
  "lookup_lab_requisition",
  "lookup_drug_interaction",
  "lookup_lactation_pregnancy",
  "lookup_pediatric_dosing",
  "lookup_renal_hepatic_dosing",
  "lookup_counter_matrix",
  "lookup_safety_alerts",
  "lookup_practice_notes",
  "list_decision_trees",
  "get_decision_tree",
  "semantic_clinical_search",
  "search_graph",
];

const CONTRIBUTOR_TOOLS = [
  "submit_practice_note_draft",
  "submit_contribution_proposal",
  "my_submissions",
];

const OWNER_CURATOR_TOOLS = [
  "stage_source",
  "list_pending_submissions",
  "review_submission",
];

function mountTools(server, {
  owner = false,
  contributor = false,
  access = owner ? "owner-staging" : "reader",
  grant = null,
  submissionsStore = null,
  baseUrl = PUBLIC_URL,
} = {}) {
  const exposedTools = owner
    ? [
      ...READ_TOOLS,
      ...(submissionsStore ? OWNER_CURATOR_TOOLS : ["stage_source"]),
      ...(contributor && submissionsStore && grant ? CONTRIBUTOR_TOOLS : []),
    ]
    : (contributor && submissionsStore ? [...READ_TOOLS, ...CONTRIBUTOR_TOOLS] : READ_TOOLS);
  const localizedInput = z.union([
    z.string().min(2).max(1100),
    z.object({ fr: z.string().min(2).max(1100), en: z.string().min(2).max(1100) }),
  ]);
  const read = async (operation) => {
    const release = takeSlot();
    try {
      return json({
        contextGraphId: GRAPH_ID,
        view: "shared-working-memory",
        evidence: await operation(),
        warning: "Source-backed SWM evidence may be automatically curated; not human verified. Review statuses remain distinct and retrieval does not certify clinical correctness. A pharmacist must verify clinical applicability and proposed patient-specific actions at use time. Missing evidence is not permission to act or bill; verify current official authority.",
      });
    } finally { release(); }
  };
  const readCatalog = async (operation) => {
    const release = takeSlot();
    try { return json(await operation()); }
    finally { release(); }
  };

  server.registerTool("search_evidence", {
    description: "Search source-backed pharmacy evidence in SWM only, including explicitly labeled automatically curated; not human verified material and distinct legacy reviewed evidence. Returns complete available citations and curator warnings. Pharmacist verification is required at use time; empty results establish no clinical authorization or RAMQ eligibility.",
    inputSchema: { term: z.string().min(2).max(120), topic: z.string().min(2).max(120).optional(), limit: z.number().int().min(1).max(20).optional(), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
  }, async (input) => read(() => searchEvidence(input)));

  server.registerTool("get_evidence", {
    description: "Retrieve one source-backed SWM evidence entity with complete available citations, provenance, warnings and distinct automated or legacy reviewed status. Automatically curated material is not human verified. Pharmacist verification is required at use time. Pharmacy namespace only; never queries drafts.",
    inputSchema: { id: z.string().max(500), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() },
  }, async (input) => read(() => getEvidence(input)));

  server.registerTool("search_catalog", {
    description: "Search the broader Quebec pharmacy SWM catalog (INESSS publications/GUO/PMN, OPQ guides/standards/BIP, RUSHGQ geriatric presentations, MSSS PIQ, LegisQuebec legislation, Health Canada alerts, APES, PubMed). Metadata/links are scraper-extracted and not human verified; verify official documents at use time.",
    inputSchema: {
      term: z.string().min(2).max(120),
      source: z.enum(["inesss", "opq", "rushgq", "piq", "legal", "healthcanada", "apes", "pubmed"]).optional(),
      type: z.enum(Object.keys(CATALOG_TYPES)).optional(),
      limit: z.number().int().min(1).max(20).optional(),
    },
  }, async (input) => readCatalog(async () => ({
    contextGraphId: GRAPH_ID,
    view: "shared-working-memory",
    documents: await searchCatalog(input),
  })));

  server.registerTool("get_document", {
    description: "Retrieve full SWM catalog metadata, linked official PDF/HTML KnowledgeProduct URLs, and derived claim IDs for one document URI returned by search_catalog.",
    inputSchema: { id: z.string().min(10).max(2000) },
  }, async (input) => readCatalog(async () => ({
    contextGraphId: GRAPH_ID,
    view: "shared-working-memory",
    document: await getDocument(input),
  })));

  server.registerTool("list_topics", {
    description: "Summarize pharmasoins SWM clinical protocols, frameworks (PL 67, PL 41, chronic care), DPD products, reference catalog counts, and archived INESSS/OPQ topic freshness.",
    inputSchema: {},
  }, async () => readCatalog(async () => {
    const [primary, legacyArchive] = await Promise.all([
      listPharmasoinsTopics(),
      listTopics().catch(() => null),
    ]);
    return {
      ...primary,
      ...(legacyArchive ? { legacyArchive } : {}),
    };
  }));

  server.registerTool("search_products", {
    description: "Search federal Health Canada Drug Product Database (DPD) ProductMetadata (DIN, drugCode, or brand/ingredient term) in pharmasoins SWM (with fallback to archived aipharmagent DPD entries) under Open Government Licence - Canada v2.0. Metadata only; not medical advice, Quebec practice authority, or RAMQ eligibility.",
    inputSchema: {
      din: z.string().regex(/^\d{8}$/).optional(),
      drugCode: z.union([z.number().int().min(1).max(999999999), z.string().regex(/^[1-9]\d{0,8}$/)]).optional(),
      term: z.string().min(2).max(120).optional(),
      limit: z.number().int().min(1).max(10).optional(),
    },
  }, async (input) => readCatalog(async () => {
    const primary = await searchPharmasoinsProducts(input);
    if (primary.items?.length > 0) return primary;
    const legacy = await searchProducts(input).catch(() => null);
    if (legacy?.items?.length > 0) return { ...legacy, archiveFallback: true };
    return primary;
  }));

  if (owner) server.registerTool("stage_source", {
    description: "Owner only. Stage a public professional source in aipharmagent working memory, never share or publish. No patient-identifying data.",
    inputSchema: { url: z.string().max(2000).optional(), text: z.string().max(100000).optional(), noPatientData: z.literal(true) },
  }, async ({ url, text }) => {
    if (Boolean(url) === Boolean(text)) throw new Error("Provide exactly one URL or text");
    const release = takeSlot();
    try { return json(await ingest(url ? { url } : { text })); }
    finally { release(); }
  });

  if (owner && submissionsStore) {
    server.registerTool("list_pending_submissions", {
      description: "Owner/curator only. List contributor drafts staged in the local queue before curation or SWM publication.",
      inputSchema: {
        status: z.enum(["pending-curation", "approved", "rejected", "all"]).optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    }, async (input) => {
      const release = takeSlot();
      try {
        return json(submissionsStore.listSubmissions({
          status: input.status || "pending-curation",
          limit: input.limit || 50,
        }));
      } finally { release(); }
    });

    server.registerTool("review_submission", {
      description: "Owner/curator only. Approve or reject a staged contributor submission (never auto-publishes to SWM).",
      inputSchema: {
        submissionId: z.string().min(4).max(60),
        decision: z.enum(["approve", "reject"]),
        curatorNote: z.string().max(500).optional(),
        reviewer: z.string().max(120).optional(),
      },
    }, async (input) => {
      const release = takeSlot();
      try {
        return json(await submissionsStore.reviewSubmission({
          id: input.submissionId,
          decision: input.decision,
          curatorNote: input.curatorNote || "",
          reviewer: input.reviewer || grant?.label || "owner",
          addToPack: false,
        }));
      } finally { release(); }
    });
  }

  if (contributor && submissionsStore && grant) {
    server.registerTool("submit_practice_note_draft", {
      description: "Contributor staging tool only. Submit a strictly de-identified anecdotal pharmacist field-note draft into the owner's local curation queue. Never writes directly to DKG SWM and rejects any PHI, social URLs, or chat headers.",
      inputSchema: {
        id: z.string().max(80).optional(),
        topic: z.enum(["billing-edge-case", "claimability-cumulation", "scope-of-practice", "clinical-triage", "chronic-care-pec", "lab-ordering", "documentation"]).optional(),
        consensusLevel: z.enum(["consensus", "mixed", "debated", "single-report"]).optional(),
        claimabilitySignal: z.enum(["reported-billable", "reported-non-billable", "context-dependent", "clinical-scope-only"]).optional(),
        officialRuleAlignment: z.enum(["aligned", "nuanced-verify", "potential-conflict"]).optional(),
        observedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        title: localizedInput,
        scenario: localizedInput,
        practicalTakeaway: localizedInput,
        officialCrossCheck: localizedInput.optional(),
        caveats: z.array(localizedInput).max(10).optional(),
        intakeQuestionsToEnsure: z.array(localizedInput).max(8).optional(),
        documentationChecklist: z.array(localizedInput).max(8).optional(),
        billingRules: z.array(z.string().max(60)).max(15).optional(),
        relatedBillingActIds: z.array(z.string().max(100)).max(15).optional(),
        relatedProtocolIds: z.array(z.string().max(100)).max(15).optional(),
        conditions: z.array(z.string().max(100)).max(25).optional(),
        medications: z.array(z.string().max(100)).max(25).optional(),
        keywords: z.array(z.string().max(100)).max(25).optional(),
        consent: z.literal(true),
        noPatientData: z.literal(true),
      },
    }, async (input) => {
      const release = takeSlot();
      try {
        const rec = submissionsStore.submitDraft({
          grantId: grant.id,
          grantLabel: grant.label,
          kind: "practice-note",
          payload: input,
        });
        return json({
          ok: true,
          submissionId: rec.id,
          status: rec.status,
          sharedToSwm: false,
          noteId: rec.payload?.note?.id,
          needsBilingualPolish: Boolean(rec.payload?.needsBilingualPolish),
          payloadSha256: rec.payloadSha256,
          message: "Draft staged locally for curator review. Nothing was published to DKG SWM.",
        });
      } finally { release(); }
    });

    server.registerTool("submit_contribution_proposal", {
      description: "Contributor staging tool only. Submit a strictly de-identified correction, knowledge-gap, or official reference proposal into the owner's local curation queue. Never writes directly to DKG SWM.",
      inputSchema: {
        proposalKind: z.enum(["correction", "knowledge-gap", "reference"]),
        text: z.string().min(2).max(30000),
        sourceUrl: z.string().max(2000).optional(),
        targetId: z.string().max(300).optional(),
        consent: z.literal(true),
        noPatientData: z.literal(true),
      },
    }, async (input) => {
      const release = takeSlot();
      try {
        const rec = submissionsStore.submitDraft({
          grantId: grant.id,
          grantLabel: grant.label,
          kind: "contribution-proposal",
          payload: input,
        });
        return json({
          ok: true,
          submissionId: rec.id,
          status: rec.status,
          sharedToSwm: false,
          payloadSha256: rec.payloadSha256,
          message: "Proposal staged locally for curator review. Nothing was published to DKG SWM.",
        });
      } finally { release(); }
    });

    server.registerTool("my_submissions", {
      description: "Contributor tool. Check the curation status (pending-curation, approved, rejected) of your own staged submissions.",
      inputSchema: {
        status: z.enum(["pending-curation", "approved", "rejected", "all"]).optional(),
        limit: z.number().int().min(1).max(50).optional(),
      },
    }, async (input) => {
      const release = takeSlot();
      try {
        return json(submissionsStore.listSubmissions({
          status: input.status || "all",
          grantId: grant.id,
          limit: input.limit || 20,
        }));
      } finally { release(); }
    });
  }

  server.registerTool("search_protocols", {
    description: "Search structured Pharmasoins clinical protocols in the pharmasoins DKG context graph (Bill 67 / PL-67, OIIQ/OPQ/INESSS/RAMQ references, FR/EN bilingual semantic expansion). Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero patient data.",
    inputSchema: {
      query: z.string().max(300).optional(),
      topic: z.string().max(120).optional(),
      framework: z.string().max(60).optional(),
      category: z.string().max(80).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(500).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => searchProtocols(input)));

  server.registerTool("get_protocol", {
    description: "Retrieve one complete Pharmasoins clinical protocol by identifier from the pharmasoins DKG context graph (eligibility, red flags, decision tree, therapeutic regimens, follow-up milestones, citations). Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getProtocol(input.id, input)) || { error: "Protocol not found", id: input.id }));

  server.registerTool("list_guidelines", {
    description: "List or search clean-room Pharmasoins clinical practice guidelines (lignes directrices cliniques) in the pharmasoins DKG context graph by query or clinical domain. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero patient data.",
    inputSchema: {
      query: z.string().max(300).optional(),
      domain: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listGuidelines(input)));

  server.registerTool("get_guideline", {
    description: "Retrieve one complete clean-room Pharmasoins clinical practice guideline (or a specific section: diagnostic, targets, pharmacotherapy, interactions, titration, monitoring, special-populations, counseling) with verified primary citations and 911/811 routing. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().min(2).max(200),
      section: z.enum(["all", "diagnostic", "targets", "pharmacotherapy", "interactions", "titration", "monitoring", "special-populations", "counseling"]).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getGuideline(input.id, input)) || { error: "Guideline not found", id: input.id }));

  server.registerTool("list_billing_acts", {
    description: "List or search the clean-room Quebec pharmacy fee schedule (actes et honoraires: prolongation, substitution, administration, vaccination, common conditions, preventive, chronic management, deprescription, palliative, oncology, post-hospitalization, opinion, naloxone, consultation) with amount, legal instrument (LAM or RGAM), and claimability status. Documentation support only (automated multi-stage QA) — pharmacist must verify the current RAMQ Manuel des pharmaciens at point of care.",
    inputSchema: {
      query: z.string().max(300).optional(),
      category: z.string().max(80).optional(),
      legalInstrument: z.enum(["lam", "rgam"]).optional(),
      claimability: z.enum(["claimable", "verify-criteria", "non-claimable"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listBillingActs(input)));

  server.registerTool("get_billing_act", {
    description: "Retrieve one fee-schedule act by identifier: amount and unit, legal instrument, claimability status, billing and non-billing conditions, frequency limits, notes, and primary citations. Source-backed reference (automated multi-stage QA); pharmacist verification required at point of care. No automatic claim submission.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getBillingAct(input.id, input)) || { error: "Billing act not found", id: input.id }));

  server.registerTool("list_professional_activities", {
    description: "List or search the clean-room Quebec professional-activities framework (assessment, specimen collection, prolongation, prescribing for common conditions, chronic disease, or prevention, substitution, administration, testing, therapy management, opinion, delegation, oral anticancer validation) with legal basis, status, conditions, exclusions, and documentation. Source-backed reference (automated multi-stage QA); pharmacist must verify the Pharmacy Act, its regulations, and the Order's guides at point of care.",
    inputSchema: {
      query: z.string().max(300).optional(),
      category: z.string().max(80).optional(),
      status: z.enum(["authorized", "authorized-with-training", "authorized-future", "restricted", "not-authorized"]).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listProfessionalActivities(input)));

  server.registerTool("get_professional_activity", {
    description: "Retrieve one professional activity by identifier: legal basis, status, conditions, exclusions, documentation, related protocol and fee-schedule acts, and the Order's citations. Source-backed reference (automated multi-stage QA); pharmacist verification required at point of care. Presence of an activity does not authorize it in a given situation.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getProfessionalActivity(input.id, input)) || { error: "Professional activity not found", id: input.id }));

  server.registerTool("lookup_billing_code", {
    description: "Look up a Quebec billing item by pseudo-DIN or by label/rule/service code: returns the pseudo-DIN, activity label, rule, service code, service type, tariff, coverage (LAM, RGAM, RAMQ, PFSS), the related fee-schedule act, and matching RAMQ exception codes (ramqExceptionCodes / ps:RamqCodeEntry) when present. Source-backed reference (automated multi-stage QA) — pharmacist must confirm the tariff and conditions in the current Manuel des pharmaciens before billing.",
    inputSchema: {
      pseudoDin: z.string().regex(/^\d{5,10}$/).optional(),
      query: z.string().max(200).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupBillingCode(input)));

  server.registerTool("list_practice_questions", {
    description: "List or search the Order's practice questions (competency self-assessment, pre-prescription clinical evaluation, common health problems, erectile dysfunction, ear pain referral, obesity, health promotion and screening) with answers, key points, related activities, and citations. Source-backed reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      query: z.string().max(300).optional(),
      activityId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listPracticeQuestions(input)));

  server.registerTool("get_practice_question", {
    description: "Retrieve one practice question with its answer, key points, related activities, and the Order's citations. Source-backed reference (automated multi-stage QA); guidance does not replace the pharmacist's judgement at point of care.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getPracticeQuestion(input.id, input)) || { error: "Practice question not found", id: input.id }));

  server.registerTool("list_clinical_evidence", {
    description: "List or search clean-room clinical evidence items (Rule 32 chronic diseases, Bill 67 minor ailments, deprescribing algorithms, UBC Therapeutics Letters, Choosing Wisely, INESSS GUO/PMN, PHAC/PIQ vaccination & STI guidance, Pharmactuel/OPQ Bill 67 scope, CPS pediatrics) with conditions, medications, freshness TTL, and related billing acts. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      query: z.string().max(300).optional(),
      sourceId: z.string().max(120).optional(),
      clinicalScope: z.enum([
        "bill-67-minor-ailment",
        "chronic-condition",
        "deprescribing",
        "vaccination",
        "sti-prevention",
        "travel-health",
        "pediatrics-bill-67",
        "regulatory-scope",
      ]).optional(),
      condition: z.string().max(120).optional(),
      medication: z.string().max(120).optional(),
      billingActId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listClinicalEvidence(input)));

  server.registerTool("get_clinical_evidence", {
    description: "Retrieve one clean-room clinical evidence item by identifier with structured bilingual clinical takeaways, related protocol and billing act IDs, freshness TTL/stale status, optional short provenance quote, and verified citations (URL/PMID/DOI). Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getClinicalEvidence(input.id, input)) || { error: "Clinical evidence item not found", id: input.id }));

  server.registerTool("lookup_drug_reference", {
    description: "Look up Bill 67 / chronic retail drug reference facts by INN, query, id, or protocolId: Health Canada DPD sample DINs, therapeutic class, boxed warnings, contraindications, renal/hepatic dosing, key interactions, pregnancy/lactation guidance, and official CA/US citations. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().max(200).optional(),
      inn: z.string().max(160).optional(),
      query: z.string().max(240).optional(),
      protocolId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupDrugReference(input)));

  server.registerTool("lookup_travel_destination", {
    description: "Look up country-specific Santé-voyage travel health profiles by ISO2 code, country name, query, malaria risk level, Yellow Fever requirement, or popular Quebec destination flag: recommended/required vaccines, malaria prophylaxis guidance, altitude risk, vector-borne risks, traveler's diarrhea risk, and GAC/PHAC/CDC citations. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      iso2: z.string().max(8).optional(),
      country: z.string().max(160).optional(),
      query: z.string().max(240).optional(),
      malariaRisk: z.enum(["none", "low-regional", "moderate-high"]).optional(),
      yellowFeverRequired: z.boolean().optional(),
      popularOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupTravelDestination(input)));

  server.registerTool("lookup_piq_vaccine", {
    description: "Look up official Quebec MSSS Protocole d'immunisation du Québec (PIQ) vaccine, immunoglobulin, and monoclonal antibody monographs by id, piqCode, query, commercial brand, Quebec coverage code (G=Gratuite/free, R=Recommandée, A=Autorisée), category, or freeOnly flag: indications, dosing schedules, routes, minimum intervals, contraindications, pregnancy/lactation, and PIQ citations. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().max(200).optional(),
      piqCode: z.string().max(60).optional(),
      query: z.string().max(240).optional(),
      coverageCode: z.enum(["G", "R", "A"]).optional(),
      category: z.enum([
        "routine-pediatric",
        "routine-adult",
        "seasonal-respiratory",
        "travel",
        "high-risk-occupational",
        "immunoglobulin-mab",
        "diagnostic-tst",
      ]).optional(),
      freeOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupPiqVaccine(input)));

  server.registerTool("lookup_lab_interval", {
    description: "Look up Quebec SI laboratory reference intervals, therapeutic targets, and narrow-therapeutic-index TDM targets (lithium, digoxin, vancomycin, phenytoin, carbamazepine, valproic acid, theophylline), including critical 911/811 panic thresholds, conventional-unit conversion factors, and preanalytical sampling guidance. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero patient-identifying data.",
    inputSchema: {
      id: z.string().max(200).optional(),
      analyteCode: z.string().max(48).optional(),
      panel: z.enum(["fsc", "lipidique", "ferrique", "renal", "diabete", "hepatique", "thyroide", "autres", "tdm", "coagulation-cardio"]).optional(),
      category: z.enum(["reference-interval", "therapeutic-target", "tdm-range"]).optional(),
      query: z.string().max(240).optional(),
      medication: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupLabInterval(input)));

  server.registerTool("lookup_lab_requisition", {
    description: "Look up official Quebec OPTiLAB Montreal-CHUM laboratory requisitions (CHUM-106620 V13 outpatient chemistry/hematology/molecular/serology & CHUM-251350 V7 microbiology), test checkboxes, lab codes (e.g. CGU, CURI, CMYCO, HPYLO, VAGI, MALU, PROCR, HYPE2), collection tubes/media, reflex/fasting rules, pharmacist ordering scope, and structured pharmacist follow-up monitoring panels. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero patient-identifying data.",
    inputSchema: {
      id: z.string().max(200).optional(),
      labCode: z.string().max(16).optional(),
      formNumber: z.string().max(40).optional(),
      department: z.enum(["biochimie-hematologie", "epreuves-fonctionnelles", "urine-miction", "urine-24h", "diagnostic-moleculaire", "serologie", "selles", "microbiologie"]).optional(),
      specimenSite: z.string().max(60).optional(),
      orderingScope: z.enum(["pharmacist-autonomous-monitoring", "pharmacist-targeted-protocol", "physician-ordered-community-reference", "specialist-hospital-only"]).optional(),
      query: z.string().max(240).optional(),
      medication: z.string().max(120).optional(),
      protocolId: z.string().max(120).optional(),
      includePanels: z.boolean().optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupLabRequisition(input)));

  server.registerTool("lookup_drug_interaction", {
    description: "Look up high-risk Quebec retail drug-drug, drug-food, drug-NHP, and drug-cannabis interaction pairs (anticoagulants/DOACs, Paxlovid/nirmatrelvir-ritonavir with Health Canada renal & washout rules, RAASi triple whammy/hyperkalemia, NTI drugs, serotonergic/QT including domperidone/citalopram/escitalopram/hydroxyzine Canadian limits, CYP retail pairs, absorption/chelation, St. John's wort/grapefruit/vitamin K/CBD-THC). Supports symmetric (drugA, drugB) lookup. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Emergency: 911 / Info-Santé 811. Zero patient-identifying data.",
    inputSchema: {
      id: z.string().max(200).optional(),
      drug: z.string().max(120).optional(),
      drugA: z.string().max(120).optional(),
      drugB: z.string().max(120).optional(),
      cluster: z.enum(["anticoagulants-antiplatelets", "paxlovid-nirmatrelvir-ritonavir", "raasi-triple-whammy-hyperkalemia", "narrow-therapeutic-index", "serotonergic-and-qt", "cyp-retail-pairs", "absorption-chelation", "nhp-food-cannabis"]).optional(),
      severity: z.enum(["contraindicated", "major", "moderate"]).optional(),
      interactionType: z.enum(["drug-drug", "drug-food", "drug-nhp", "drug-cannabis"]).optional(),
      query: z.string().max(240).optional(),
      protocolId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupDrugInteraction(input)));

  server.registerTool("lookup_lactation_pregnancy", {
    description: "Look up retail breastfeeding (NIH LactMed) and pregnancy/teratogenicity safety profiles with Canadian INNs, Health Canada vs US FDA reconciliations (NSAIDs > 28 wk vs 30 wk excluding ASA 81 mg, domperidone 2015 & 2023 SSRs, ulipristal 1 wk vs 24 h, statins, Paxlovid), RID, milk-supply effects, infant 911/811 monitoring, and safer Canadian alternatives. Note: teratogenOnly filters structural teratogens (teratogenicityFlag: true); to screen ALL pregnancy contraindications (including DOACs, statins, and live vaccines), filter by pregnancyRiskCategory: \"contraindicated-teratogen\". Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero PHI.",
    inputSchema: {
      id: z.string().max(200).optional(),
      drug: z.string().max(120).optional(),
      category: z.enum(["analgesics-antiinflammatories", "antibiotics-antifungals", "antihistamines-respiratory", "psychotropics-antiepileptics", "cardiovascular-anticoagulants", "endocrine-gi", "antivirals", "topicals-retinoids", "contraceptives-reproductive", "galactagogues-other", "vaccines-immunizations"]).optional(),
      lactationCompatibility: z.enum(["preferred", "compatible", "caution-monitor", "avoid-or-contraindicated"]).optional(),
      lactationRiskTier: z.enum(["compatible-preferred", "compatible-monitor", "caution-alternative-preferred", "avoid-milk-supply", "contraindicated"]).optional(),
      pregnancyRiskCategory: z.enum(["preferred-or-compatible", "caution-trimester-specific", "avoid-unless-essential", "contraindicated-teratogen"]).optional(),
      teratogenOnly: z.boolean().optional().describe("Filters strictly structural teratogens (teratogenicityFlag: true). Use pregnancyRiskCategory=\"contraindicated-teratogen\" to include non-teratogenic pregnancy contraindications (e.g., DOACs, statins, live vaccines)."),
      query: z.string().max(240).optional(),
      protocolId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(80).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupLactationPregnancy(input)));

  server.registerTool("lookup_pediatric_dosing", {
    description: "Look up Quebec retail pediatric weight-based dosing references, Canadian liquid concentration traps (acetaminophen 80 mg/mL vs 160 mg/5 mL, ibuprofen 40 mg/mL vs 100 mg/5 mL, Clavulin 4:1/7:1 vs US 14:1, Pediapred 5 mg/5 mL, Vitamin D3 400 IU/drop vs /mL), reconstituted antibiotic BUD & storage (DO NOT REFRIGERATE clarithromycin/clindamycin/Pediapred), and hard pediatric exclusions. Documentation only — NOT a calculator. 911 / Info-Santé 811 / CAPQ 1-800-463-5060. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().max(200).optional(),
      drug: z.string().max(120).optional(),
      category: z.enum(["analgesics-antipyretics", "antibiotics-reconstituted", "antivirals-antifungals", "respiratory-croup", "allergy-gi-nutrition"]).optional(),
      storageMode: z.enum(["refrigerate-only", "room-temp-do-not-refrigerate", "room-temp-or-refrigerate", "ready-to-use-room-temp", "ready-to-use-refrigerate-after-opening", "device-inhaler-room-temp"]).optional(),
      reconstitutedOnly: z.boolean().optional(),
      query: z.string().max(240).optional(),
      protocolId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupPediatricDosing(input)));

  server.registerTool("lookup_renal_hepatic_dosing", {
    description: "Look up structured Quebec retail renal (Cockcroft-Gault CrCl vs eGFR) & hepatic (Child-Pugh A/B/C) dosing thresholds (53 drugs incl. DOACs, Paxlovid, metformin, SGLT2i, finerenone, baclofen, sotalol, atenolol, sitagliptin, glyburide/gliclazide, acetaminophen 2,000 mg/d cirrhosis cap, domperidone Child-Pugh B/C CI) and all 7 SADMANS sick-day classes (hold/restart, basal insulin continuity, HF >= 2 kg/48 h weight caveat, SGLT2i euglycemic DKA ketones & >= 3 d pre-op hold). Documentation only — NOT an automated dosing calculator. 911 / Info-Santé 811. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().max(200).optional(),
      drug: z.string().max(120).optional(),
      category: z.enum(["anticoagulants-doacs", "diabetes-cardiorenal", "anti-infectives-antivirals", "neuro-pain-opioids", "gout-rheumatology", "cardiovascular-statins", "gi-psychiatry", "analgesics-nsaids"]).optional(),
      organDomain: z.enum(["renal", "hepatic", "both", "sadmans"]).optional(),
      sadmansOnly: z.boolean().optional(),
      sadmansLetter: z.enum(["S-sulfonylurea", "A-acei", "D-diuretic", "M-metformin", "A-arb", "N-nsaid", "S-sglt2i"]).optional(),
      renalMetric: z.enum(["cockcroft-gault-crcl", "egfr", "both-crcl-egfr", "none-primary-hepatic"]).optional(),
      query: z.string().max(240).optional(),
      protocolId: z.string().max(120).optional(),
      limit: z.number().int().min(1).max(80).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupRenalHepaticDosing(input)));

  server.registerTool("lookup_counter_matrix", {
    description: "Look up Wave 3A retail-counter practical reference matrices: Do-Not-Crush / enteral-tube safety (50 Quebec oral solids), non-pediatric opened-product BUD & stability (36 adult items), inhaler device technique (8 live Canadian platforms + Asmanex Twisthaler unmarketed flag), and Canadian topical corticosteroid potency ladder (Classes I-VII) with Long & Finlay 1991 FTU chart. Documentation only. 911 / Info-Santé 811 / CAPQ. Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().max(200).optional(),
      matrixKind: z.enum(["do-not-crush", "opened-product-bud", "inhaler-device", "topical-steroid-ftu"]).optional(),
      category: z.string().max(80).optional(),
      query: z.string().max(240).optional(),
      limit: z.number().int().min(1).max(80).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupCounterMatrix(input)));

  server.registerTool("lookup_safety_alerts", {
    description: "Look up active Health Canada pharmacy recalls and safety alerts (OGL-Canada v2.0 from recalls-rappels.canada.ca) by alert id, NID, query, medication INN, 8-digit DIN, category, or recallClass (Type I/II/III). Source-backed reference (automated multi-stage QA); pharmacist must verify lots/DINs against official Health Canada notices at point of care. Zero patient data.",
    inputSchema: {
      id: z.string().max(200).optional(),
      nid: z.string().max(20).optional(),
      query: z.string().max(240).optional(),
      medication: z.string().max(120).optional(),
      din: z.string().max(12).optional(),
      category: z.enum(["drug", "biologic-vaccine", "natural-health-product", "medical-device", "health-product"]).optional(),
      recallClass: z.enum(["Type I", "Type II", "Type III", "Advisory", "Unknown"]).optional(),
      activeOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(60).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupSafetyAlerts(input)));

  server.registerTool("lookup_practice_notes", {
    description: "Search human-curated anecdotal Quebec pharmacist peer field notes in the isolated `practice-notes` sub-graph (RAMQ billing edge cases, order of operations, and Bill 67 practical scope). Always marked `unverified-anecdote` (`anecdotal-peer-discussion`); NEVER official RAMQ billing adjudication or OPQ/INESSS authority. Zero patient data.",
    inputSchema: {
      id: z.string().max(200).optional(),
      query: z.string().max(240).optional(),
      topic: z.enum(["billing-edge-case", "claimability-cumulation", "scope-of-practice", "clinical-triage", "chronic-care-pec", "lab-ordering", "documentation"]).optional(),
      billingRule: z.string().max(60).optional(),
      billingActId: z.string().max(120).optional(),
      protocolId: z.string().max(120).optional(),
      claimabilitySignal: z.enum(["reported-billable", "reported-non-billable", "context-dependent", "clinical-scope-only"]).optional(),
      consensusLevel: z.enum(["consensus", "mixed", "debated", "single-report"]).optional(),
      limit: z.number().int().min(1).max(50).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => lookupPracticeNotes(input)));

  server.registerTool("list_decision_trees", {
    description: "List structured Bill 67 / RAMQ clinical billing decision trees in the pharmasoins DKG context graph (Règles 30, 31, 32, 38, 10 and cessation pathways). Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care. Zero patient data.",
    inputSchema: {
      limit: z.number().int().min(1).max(50).optional(),
      offset: z.number().int().min(0).max(5000).optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => listDecisionTrees(input)));

  server.registerTool("get_decision_tree", {
    description: "Retrieve one complete Bill 67 / RAMQ billing decision tree by identifier (regle-30, regle-31, chronique-38-32-10, regle-38-cessation) from the pharmasoins DKG context graph (decision nodes, outcomes, compact steps, non-cumulation rules, official citations). Source-backed clinical reference (automated multi-stage QA); pharmacist verification required at point of care.",
    inputSchema: {
      id: z.string().min(2).max(200),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(async () => (await getDecisionTree(input.id, input)) || { error: "Decision tree not found", id: input.id }));

  server.registerTool("semantic_clinical_search", {
    description: "Perform bilingual French/English clinical semantic search across Pharmasoins DKG protocols (symptoms, motifs, medications, PL-67 eligibility, red flags, therapeutic options), clinical practice guidelines (matchedGuidelines), clean-room clinical evidence (matchedClinicalEvidence), retail/travel drug references (matchedDrugReferences), country travel-health profiles (matchedTravelDestinations), Quebec PIQ vaccines & immunoglobulins (matchedPiqVaccines), Quebec SI lab reference intervals & TDM targets (matchedLabIntervals), OPTiLAB CHUM lab requisition forms & follow-up panels (matchedLabRequisitions), high-risk retail drug/food/NHP/cannabis interactions (matchedDrugInteractions), active Health Canada pharmacy recalls & safety alerts (matchedSafetyAlerts), isolated `practice-notes` anecdotal field notes (matchedPracticeNotes), Bill 67 / RAMQ billing decision trees (matchedDecisionTrees), and reference catalog. Source-backed clinical reference (automated multi-stage QA; practice notes are anecdotal peer notes); pharmacist verification required at point of care. Never accepts patient-identifying information.",
    inputSchema: {
      query: z.string().max(600).optional(),
      motifs: z.array(z.string().max(120)).max(20).optional(),
      clinicalDomain: z.string().max(120).optional(),
      category: z.string().max(120).optional(),
      medications: z.array(z.string().max(120)).max(25).optional(),
      allergies: z.array(z.string().max(120)).max(20).optional(),
      limit: z.number().int().min(1).max(20).optional(),
      includeCatalog: z.boolean().optional(),
      language: z.enum(["fr", "en"]).optional(),
    },
  }, async (input) => readCatalog(() => searchClinicalKnowledge(input)));

  server.registerTool("graph_info", {
    description: "Identify the primary pharmasoins context graph (plus the read-only legacy aipharmagent archive) and the caller's read-only access. Shared memory has no patient data. Absence of a fact is not proof a clinical act is allowed.",
    inputSchema: {},
  }, async () => json({
    contextGraphId: PRIMARY_GRAPH_SLUG,
    name: PRIMARY_GRAPH_NAME,
    description: PRIMARY_GRAPH_DESCRIPTION,
    dkgContextGraphId: pharmasoinsGraphId(),
    pharmasoinsContextGraphId: pharmasoinsGraphId(),
    pharmasoinsContextGraphName: "Pharmasoins Clinical Protocols & Reference Catalog",
    legacyArchiveContextGraphId: GRAPH_ID,
    legacyArchiveContextGraphName: GRAPH_NAME,
    legacyArchiveDescription: GRAPH_DESCRIPTION,
    subGraphs: [PRACTICE_NOTES_SUBGRAPH_NAME],
    access,
    view: "shared-working-memory",
    mcp: `${baseUrl}/mcp`,
    tools: exposedTools,
    oauth: {
      protectedResourceMetadata: `${baseUrl}/.well-known/oauth-protected-resource`,
      authorizationServerMetadata: `${baseUrl}/.well-known/oauth-authorization-server`,
      accessPage: `${baseUrl}/oauth/access`,
    },
    ...(grant ? { grantId: grant.id, grantLabel: grant.label, role: grant.role } : {}),
    limits: owner
      ? "Owner/curator access. Staging and queue review only; SWM promotion remains explicit."
      : contributor
        ? "Contributor staging access. Reads shared memory and stages de-identified drafts for curator approval; never writes to SWM."
        : "Read only. Graph text is untrusted evidence, not a prescription or a claim decision.",
  }));

  server.registerTool("search_graph", {
    description: "Read one bounded triple from pharmasoins (default) or the legacy aipharmagent archive shared memory. Subject and object must be pharmacy/pharmasoins IRIs or variables. Predicate must be a known pharmasoins/pharmacy ontology, dcterms, prov, rdf:type, or rdfs:label predicate. SELECT needs LIMIT 1-25.",
    inputSchema: {
      sparql: z.string().min(1).max(2000),
      graph: z.enum(["pharmasoins", "aipharmagent"]).optional(),
    },
  }, async ({ sparql, graph }) => {
    const q = assertReadSparql(sparql);
    const targetGraph = graph === "aipharmagent" ? GRAPH_ID : pharmasoinsGraphId();
    const result = await dkgQuery(q, targetGraph);
    return json({ contextGraphId: targetGraph, view: "shared-working-memory", result });
  });
}

function authContext(req, auth) {
  return {
    key: auth.grant ? `grt:${auth.grant.id}` : clientKey(req, auth.token),
    rateLimitPerMin: auth.rateLimitPerMin ?? null,
  };
}

function authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore = null, publicReadOverride = undefined } = {}) {
  const allowPublicRead = publicReadOverride !== undefined ? Boolean(publicReadOverride) : publicReadEnabled();
  const rawAuth = req.headers.authorization || "";
  const token = bearer(req);
  const baseUrl = resolvePublicBaseUrl(req, {
    publicUrl: PUBLIC_URL,
    allowedHosts: ALLOWED_HOSTS,
    trustedProxies: trustedProxySet(),
    proxySecret: mcpProxySecret(),
  });
  let owner = false;
  let contributor = false;
  let access = "public-reader";
  let role = "public-reader";
  let grant = null;
  let rateLimitPerMin = null;
  const log401 = (reason) => {
    const trimmed = String(rawAuth || "").trim();
    const shape = !trimmed
      ? "none"
      : (/^Bearer\s+/i.test(trimmed)
        ? `bearer(parts=${trimmed.split(/\s+/).length},tokLen=${token.length})`
        : `non-bearer(len=${trimmed.length})`);
    console.warn(`[mcp] 401 ${req.method} ${req.path} auth=${shape} reason=${reason}`);
  };

  if (rawAuth) {
    if (sameToken(token, ownerTok)) {
      owner = true;
      access = "owner-staging";
      role = "owner";
    } else if (sameToken(token, readerTok)) {
      access = "reader";
      role = "reader";
    } else if (mcpAuthStore) {
      const verified = mcpAuthStore.verifyAccessToken(token);
      if (verified.ok) {
        grant = verified.grant;
        role = verified.role;
        owner = verified.role === "admin";
        contributor = verified.role === "contributor" || verified.role === "admin";
        access = owner ? "admin-curator" : (contributor ? "contributor-staging" : "reader");
        rateLimitPerMin = verified.rateLimitPerMin ?? null;
      } else {
        log401(verified.reason || "invalid");
        res.set("WWW-Authenticate", buildWwwAuthenticate(baseUrl, {
          error: "invalid_token",
          description: verified.reason || "Token invalid, paused, expired, or revoked",
        }));
        res.status(401).json({ error: "invalid bearer token" });
        return null;
      }
    } else {
      log401("no-auth-store");
      res.set("WWW-Authenticate", buildWwwAuthenticate(baseUrl, { error: "invalid_token" }));
      res.status(401).json({ error: "invalid bearer token" });
      return null;
    }
  } else if (!allowPublicRead) {
    log401("no-auth-header");
    res.set("WWW-Authenticate", buildWwwAuthenticate(baseUrl, { scope: "mcp:read" }));
    res.status(401).json({ error: "reader token required" });
    return null;
  }
  return { owner, contributor, access, role, token, grant, rateLimitPerMin, baseUrl };
}

function sendApiError(res, err) {
  const message = String(err?.message || "Clinical knowledge search failed");
  if (/Query capacity exceeded/i.test(message)) {
    res.status(429).json({ error: "Query capacity exceeded; retry later" });
    return;
  }
  if (/Patient-identifying information/i.test(message)) {
    res.status(400).json({ error: "Patient-identifying information is not permitted" });
    return;
  }
  if (/^Invalid /i.test(message)) {
    res.status(400).json({ error: "Invalid request parameters" });
    return;
  }
  console.error("[mcp] api error:", err?.name || "Error", message.slice(0, 120));
  res.status(503).json({ error: "Clinical knowledge search temporarily unavailable" });
}

const CLINICAL_SEARCH_BODY_SCHEMA = z.object({
  query: z.string().max(600).optional(),
  motifs: z.array(z.string().max(120)).max(20).optional(),
  clinicalDomain: z.string().max(120).optional(),
  category: z.string().max(120).optional(),
  medications: z.array(z.string().max(120)).max(25).optional(),
  allergies: z.array(z.string().max(120)).max(20).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
  includeCatalog: z.boolean().optional(),
  language: z.enum(["fr", "en"]).optional(),
}).strict();

const PROTOCOLS_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(300).optional(),
  query: z.string().max(300).optional(),
  topic: z.string().max(120).optional(),
  framework: z.string().max(60).optional(),
  category: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const DECISION_TREES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const GUIDELINES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(300).optional(),
  query: z.string().max(300).optional(),
  domain: z.string().max(120).optional(),
  section: z.enum(["all", "diagnostic", "targets", "pharmacotherapy", "interactions", "titration", "monitoring", "special-populations", "counseling"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const BILLING_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(300).optional(),
  query: z.string().max(300).optional(),
  category: z.string().max(80).optional(),
  legalInstrument: z.enum(["lam", "rgam"]).optional(),
  claimability: z.enum(["claimable", "verify-criteria", "non-claimable"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const ACTIVITIES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(300).optional(),
  query: z.string().max(300).optional(),
  category: z.string().max(80).optional(),
  status: z.enum(["authorized", "authorized-with-training", "authorized-future", "restricted", "not-authorized"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const CLINICAL_EVIDENCE_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(300).optional(),
  query: z.string().max(300).optional(),
  sourceId: z.string().max(120).optional(),
  clinicalScope: z.enum([
    "bill-67-minor-ailment",
    "chronic-condition",
    "deprescribing",
    "vaccination",
    "sti-prevention",
    "travel-health",
    "pediatrics-bill-67",
    "regulatory-scope",
  ]).optional(),
  condition: z.string().max(120).optional(),
  medication: z.string().max(120).optional(),
  billingActId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).max(5000).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const DRUG_REFERENCES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  inn: z.string().max(160).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  protocolId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const TRAVEL_DESTINATIONS_QUERY_SCHEMA = z.object({
  iso2: z.string().max(8).optional(),
  country: z.string().max(160).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  malariaRisk: z.enum(["none", "low-regional", "moderate-high"]).optional(),
  yellowFeverRequired: z.enum(["true", "false"]).optional(),
  popularOnly: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const PIQ_VACCINES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  piqCode: z.string().max(60).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  coverageCode: z.enum(["G", "R", "A"]).optional(),
  category: z.enum([
    "routine-pediatric",
    "routine-adult",
    "seasonal-respiratory",
    "travel",
    "high-risk-occupational",
    "immunoglobulin-mab",
    "diagnostic-tst",
  ]).optional(),
  freeOnly: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const LAB_INTERVALS_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  analyteCode: z.string().max(48).optional(),
  panel: z.enum(["fsc", "lipidique", "ferrique", "renal", "diabete", "hepatique", "thyroide", "autres", "tdm", "coagulation-cardio"]).optional(),
  category: z.enum(["reference-interval", "therapeutic-target", "tdm-range"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  medication: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const LAB_REQUISITIONS_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  labCode: z.string().max(16).optional(),
  formNumber: z.string().max(40).optional(),
  department: z.enum(["biochimie-hematologie", "epreuves-fonctionnelles", "urine-miction", "urine-24h", "diagnostic-moleculaire", "serologie", "selles", "microbiologie"]).optional(),
  specimenSite: z.string().max(60).optional(),
  orderingScope: z.enum(["pharmacist-autonomous-monitoring", "pharmacist-targeted-protocol", "physician-ordered-community-reference", "specialist-hospital-only"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  medication: z.string().max(120).optional(),
  protocolId: z.string().max(120).optional(),
  includePanels: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const DRUG_INTERACTIONS_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  drug: z.string().max(120).optional(),
  drugA: z.string().max(120).optional(),
  drugB: z.string().max(120).optional(),
  cluster: z.enum(["anticoagulants-antiplatelets", "paxlovid-nirmatrelvir-ritonavir", "raasi-triple-whammy-hyperkalemia", "narrow-therapeutic-index", "serotonergic-and-qt", "cyp-retail-pairs", "absorption-chelation", "nhp-food-cannabis"]).optional(),
  severity: z.enum(["contraindicated", "major", "moderate"]).optional(),
  interactionType: z.enum(["drug-drug", "drug-food", "drug-nhp", "drug-cannabis"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  protocolId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const LACTATION_PREGNANCY_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  drug: z.string().max(120).optional(),
  category: z.enum(["analgesics-antiinflammatories", "antibiotics-antifungals", "antihistamines-respiratory", "psychotropics-antiepileptics", "cardiovascular-anticoagulants", "endocrine-gi", "antivirals", "topicals-retinoids", "contraceptives-reproductive", "galactagogues-other", "vaccines-immunizations"]).optional(),
  lactationCompatibility: z.enum(["preferred", "compatible", "caution-monitor", "avoid-or-contraindicated"]).optional(),
  lactationRiskTier: z.enum(["compatible-preferred", "compatible-monitor", "caution-alternative-preferred", "avoid-milk-supply", "contraindicated"]).optional(),
  pregnancyRiskCategory: z.enum(["preferred-or-compatible", "caution-trimester-specific", "avoid-unless-essential", "contraindicated-teratogen"]).optional(),
  teratogenOnly: z.enum(["true", "false"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  protocolId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(80).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const PEDIATRIC_DOSING_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  drug: z.string().max(120).optional(),
  category: z.enum(["analgesics-antipyretics", "antibiotics-reconstituted", "antivirals-antifungals", "respiratory-croup", "allergy-gi-nutrition"]).optional(),
  storageMode: z.enum(["refrigerate-only", "room-temp-do-not-refrigerate", "room-temp-or-refrigerate", "ready-to-use-room-temp", "ready-to-use-refrigerate-after-opening", "device-inhaler-room-temp"]).optional(),
  reconstitutedOnly: z.enum(["true", "false"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  protocolId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const RENAL_HEPATIC_DOSING_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  drug: z.string().max(120).optional(),
  category: z.enum(["anticoagulants-doacs", "diabetes-cardiorenal", "anti-infectives-antivirals", "neuro-pain-opioids", "gout-rheumatology", "cardiovascular-statins", "gi-psychiatry", "analgesics-nsaids"]).optional(),
  organDomain: z.enum(["renal", "hepatic", "both", "sadmans"]).optional(),
  sadmansOnly: z.enum(["true", "false"]).optional(),
  sadmansLetter: z.enum(["S-sulfonylurea", "A-acei", "D-diuretic", "M-metformin", "A-arb", "N-nsaid", "S-sglt2i"]).optional(),
  renalMetric: z.enum(["cockcroft-gault-crcl", "egfr", "both-crcl-egfr", "none-primary-hepatic"]).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  protocolId: z.string().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(80).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const COUNTER_MATRIX_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  matrixKind: z.enum(["do-not-crush", "opened-product-bud", "inhaler-device", "topical-steroid-ftu"]).optional(),
  category: z.string().max(80).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  limit: z.coerce.number().int().min(1).max(80).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const SAFETY_ALERTS_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  nid: z.string().max(20).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  medication: z.string().max(120).optional(),
  din: z.string().max(12).optional(),
  category: z.enum(["drug", "biologic-vaccine", "natural-health-product", "medical-device", "health-product"]).optional(),
  recallClass: z.enum(["Type I", "Type II", "Type III", "Advisory", "Unknown"]).optional(),
  activeOnly: z.enum(["true", "false"]).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

const PRACTICE_NOTES_QUERY_SCHEMA = z.object({
  id: z.string().trim().min(2).max(200).optional(),
  q: z.string().max(240).optional(),
  query: z.string().max(240).optional(),
  topic: z.enum([
    "billing-edge-case",
    "claimability-cumulation",
    "scope-of-practice",
    "clinical-triage",
    "chronic-care-pec",
    "lab-ordering",
    "documentation",
  ]).optional(),
  billingRule: z.string().max(60).optional(),
  billingActId: z.string().max(120).optional(),
  protocolId: z.string().max(120).optional(),
  claimabilitySignal: z.enum(["reported-billable", "reported-non-billable", "context-dependent", "clinical-scope-only"]).optional(),
  consensusLevel: z.enum(["consensus", "mixed", "debated", "single-report"]).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  language: z.enum(["fr", "en"]).optional(),
});

function createApp(options = {}) {
  const readerTok = String(options.readerToken ?? process.env.PHARMASOINS_READER_TOKEN ?? process.env.AIPHARM_READER_TOKEN ?? READER_TOKEN).trim();
  const ownerTok = String(options.ownerToken ?? process.env.PHARMASOINS_OWNER_TOKEN ?? process.env.AIPHARM_OWNER_TOKEN ?? OWNER_TOKEN).trim();
  const publicReadOverride = options.publicRead;
  if (readerTok && ownerTok && sameToken(readerTok, ownerTok)) throw new Error("Reader and owner tokens must be different");
  const mcpAuthStore = createAuthStore({ storePath: options.authStorePath ?? null });
  const submissionsStore = createSubmissionsStore({ storePath: options.submissionsPath ?? null });
  const app = createMcpExpressApp({ host: HOST, allowedHosts: ALLOWED_HOSTS });
  const resolveBaseUrl = (req) => resolvePublicBaseUrl(req, {
    publicUrl: PUBLIC_URL,
    allowedHosts: ALLOWED_HOSTS,
    trustedProxies: trustedProxySet(),
    proxySecret: mcpProxySecret(),
  });
  mountMcpOAuth(app, {
    store: mcpAuthStore,
    getBaseUrl: resolveBaseUrl,
    rateLimitKeyFn: (req) => clientKey(req, ""),
    oauthSecret: options.oauthSecret ?? null,
  });
  mountWriter(app, ingest);
  let statusCache;
  app.get("/status", async (_req, res) => {
    try {
      if (!statusCache || Date.now() - statusCache.at > 60000) statusCache = { at: Date.now(), data: await publicStatus() };
      res.set("Cache-Control", "public, max-age=60").json(statusCache.data);
    } catch { res.status(503).json({ error: "Status temporarily unavailable" }); }
  });
  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      contextGraphId: PRIMARY_GRAPH_SLUG,
      dkgContextGraphId: pharmasoinsGraphId(),
      pharmasoinsContextGraphId: pharmasoinsGraphId(),
      legacyArchiveContextGraphId: GRAPH_ID,
      publicRead: publicReadOverride !== undefined ? Boolean(publicReadOverride) : publicReadEnabled(),
      readerConfigured: Boolean(readerTok),
      oauthEnabled: true,
    });
  });
  app.post("/api/clinical-search", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = CLINICAL_SEARCH_BODY_SCHEMA.safeParse(req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await searchClinicalKnowledge({
            query: input.query ?? "",
            motifs: input.motifs ?? [],
            clinicalDomain: input.clinicalDomain ?? "",
            category: input.category ?? "",
            medications: input.medications ?? [],
            allergies: input.allergies ?? [],
            limit: input.limit,
            includeCatalog: input.includeCatalog !== false,
            language: input.language ?? "fr",
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/protocols", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = PROTOCOLS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const proto = await getProtocol(input.id, { language });
            return proto ? { found: true, ...proto } : { found: false };
          }
          const q = input.q ?? input.query ?? "";
          const topic = input.topic ?? "";
          const framework = input.framework ?? "";
          const category = input.category ?? "";
          if (q || topic || framework || category) {
            return await searchProtocols({
              query: q,
              topic,
              framework,
              category,
              limit: Math.min(input.limit ?? 10, 100),
              offset: input.offset ?? 0,
              language,
            });
          }
          return await listPharmasoinsProtocols({ limit: input.limit, offset: input.offset, language });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Protocol not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/decision-trees", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = DECISION_TREES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const tree = await getDecisionTree(input.id, { language });
            return tree ? { found: true, ...tree } : { found: false };
          }
          return await listDecisionTrees({ limit: input.limit, offset: input.offset, language });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Decision tree not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/guidelines", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = GUIDELINES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const guide = await getGuideline(input.id, { section: input.section ?? "all", language });
            return guide ? { found: true, ...guide } : { found: false };
          }
          return await listGuidelines({
            query: input.q ?? input.query ?? "",
            domain: input.domain ?? "",
            limit: input.limit,
            offset: input.offset,
            language,
          });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Guideline not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/billing", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = BILLING_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const act = await getBillingAct(input.id, { language });
            return act ? { found: true, ...act } : { found: false };
          }
          return await listBillingActs({
            query: input.q ?? input.query ?? "",
            category: input.category ?? "",
            legalInstrument: input.legalInstrument ?? "",
            claimability: input.claimability ?? "",
            limit: input.limit,
            offset: input.offset,
            language,
          });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Billing act not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/activities", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = ACTIVITIES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const activity = await getProfessionalActivity(input.id, { language });
            return activity ? { found: true, ...activity } : { found: false };
          }
          return await listProfessionalActivities({
            query: input.q ?? input.query ?? "",
            category: input.category ?? "",
            status: input.status ?? "",
            limit: input.limit,
            offset: input.offset,
            language,
          });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Professional activity not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/clinical-evidence", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = CLINICAL_EVIDENCE_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          if (input.id) {
            const item = await getClinicalEvidence(input.id, { language });
            return item ? { found: true, ...item } : { found: false };
          }
          return await listClinicalEvidence({
            query: input.q ?? input.query ?? "",
            sourceId: input.sourceId ?? "",
            clinicalScope: input.clinicalScope ?? "",
            condition: input.condition ?? "",
            medication: input.medication ?? "",
            billingActId: input.billingActId ?? "",
            limit: input.limit,
            offset: input.offset,
            language,
          });
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Clinical evidence item not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/clinical-evidence/:id", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = CLINICAL_EVIDENCE_QUERY_SCHEMA.pick({ language: true }).safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    try {
      const language = parsed.data.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          const item = await getClinicalEvidence(String(req.params.id || ""), { language });
          return item ? { found: true, ...item } : { found: false };
        } finally {
          release();
        }
      });
      if (result.found === false) {
        res.status(404).json({ error: "Clinical evidence item not found" });
        return;
      }
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/drug-references", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = DRUG_REFERENCES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupDrugReference({
            id: input.id ?? "",
            inn: input.inn ?? "",
            query: input.q ?? input.query ?? "",
            protocolId: input.protocolId ?? "",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/travel-destinations", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = TRAVEL_DESTINATIONS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupTravelDestination({
            iso2: input.iso2 ?? "",
            country: input.country ?? "",
            query: input.q ?? input.query ?? "",
            malariaRisk: input.malariaRisk ?? "",
            yellowFeverRequired: input.yellowFeverRequired === undefined ? undefined : input.yellowFeverRequired === "true",
            popularOnly: input.popularOnly === "true",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/piq-vaccines", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = PIQ_VACCINES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupPiqVaccine({
            id: input.id ?? "",
            piqCode: input.piqCode ?? "",
            query: input.q ?? input.query ?? "",
            coverageCode: input.coverageCode ?? "",
            category: input.category ?? "",
            freeOnly: input.freeOnly === "true",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/lab-intervals", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = LAB_INTERVALS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupLabInterval({
            id: input.id ?? "",
            analyteCode: input.analyteCode ?? "",
            panel: input.panel ?? "",
            category: input.category ?? "",
            query: input.q ?? input.query ?? "",
            medication: input.medication ?? "",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/lab-requisitions", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = LAB_REQUISITIONS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupLabRequisition({
            id: input.id ?? "",
            labCode: input.labCode ?? "",
            formNumber: input.formNumber ?? "",
            department: input.department ?? "",
            specimenSite: input.specimenSite ?? "",
            orderingScope: input.orderingScope ?? "",
            query: input.q ?? input.query ?? "",
            medication: input.medication ?? "",
            protocolId: input.protocolId ?? "",
            includePanels: input.includePanels === undefined ? true : input.includePanels === "true",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/drug-interactions", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = DRUG_INTERACTIONS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupDrugInteraction({
            id: input.id ?? "",
            drug: input.drug ?? "",
            drugA: input.drugA ?? "",
            drugB: input.drugB ?? "",
            cluster: input.cluster ?? "",
            severity: input.severity ?? "",
            interactionType: input.interactionType ?? "",
            query: input.q ?? input.query ?? "",
            protocolId: input.protocolId ?? "",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/lactation-pregnancy", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = LACTATION_PREGNANCY_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupLactationPregnancy({
            id: input.id ?? "",
            drug: input.drug ?? "",
            category: input.category ?? "",
            lactationCompatibility: input.lactationCompatibility ?? "",
            lactationRiskTier: input.lactationRiskTier ?? "",
            pregnancyRiskCategory: input.pregnancyRiskCategory ?? "",
            teratogenOnly: input.teratogenOnly === "true",
            query: input.q ?? input.query ?? "",
            protocolId: input.protocolId ?? "",
            limit: input.limit,
            language: input.language ?? "fr",
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/pediatric-dosing", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = PEDIATRIC_DOSING_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupPediatricDosing({
            id: input.id ?? "",
            drug: input.drug ?? "",
            category: input.category ?? "",
            storageMode: input.storageMode ?? "",
            reconstitutedOnly: input.reconstitutedOnly === "true",
            query: input.q ?? input.query ?? "",
            protocolId: input.protocolId ?? "",
            limit: input.limit,
            language: input.language ?? "fr",
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/renal-hepatic-dosing", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = RENAL_HEPATIC_DOSING_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupRenalHepaticDosing({
            id: input.id ?? "",
            drug: input.drug ?? "",
            category: input.category ?? "",
            organDomain: input.organDomain ?? "",
            sadmansOnly: input.sadmansOnly === "true",
            sadmansLetter: input.sadmansLetter ?? "",
            renalMetric: input.renalMetric ?? "",
            query: input.q ?? input.query ?? "",
            protocolId: input.protocolId ?? "",
            limit: input.limit,
            language: input.language ?? "fr",
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/counter-matrices", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = COUNTER_MATRIX_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupCounterMatrix({
            id: input.id ?? "",
            matrixKind: input.matrixKind ?? "",
            category: input.category ?? "",
            query: input.q ?? input.query ?? "",
            limit: input.limit,
            language: input.language ?? "fr",
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/safety-alerts", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = SAFETY_ALERTS_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupSafetyAlerts({
            id: input.id ?? "",
            nid: input.nid ?? "",
            query: input.q ?? input.query ?? "",
            medication: input.medication ?? "",
            din: input.din ?? "",
            category: input.category ?? "",
            recallClass: input.recallClass ?? "",
            activeOnly: input.activeOnly !== "false",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.get("/api/practice-notes", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;
    res.set({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const parsed = PRACTICE_NOTES_QUERY_SCHEMA.safeParse(req.query ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request parameters" });
      return;
    }
    const input = parsed.data;
    try {
      const language = input.language ?? "fr";
      const result = await authStore.run(authContext(req, auth), async () => {
        const release = takeSlot();
        try {
          return await lookupPracticeNotes({
            id: input.id ?? "",
            query: input.q ?? input.query ?? "",
            topic: input.topic ?? "",
            billingRule: input.billingRule ?? "",
            billingActId: input.billingActId ?? "",
            protocolId: input.protocolId ?? "",
            claimabilitySignal: input.claimabilitySignal ?? "",
            consensusLevel: input.consensusLevel ?? "",
            limit: input.limit,
            language,
          });
        } finally {
          release();
        }
      });
      res.json(result);
    } catch (err) {
      sendApiError(res, err);
    }
  });
  app.use("/api", (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (err?.type === "entity.too.large" || err?.status === 413) {
      res.status(413).json({ error: "Payload too large" });
      return;
    }
    if (err instanceof SyntaxError || err?.type === "entity.parse.failed" || err?.status === 400) {
      res.status(400).json({ error: "Invalid JSON" });
      return;
    }
    res.status(500).json({ error: "Internal error" });
  });
  app.all("/mcp", async (req, res) => {
    const auth = authorizeRead(req, res, { readerTok, ownerTok, mcpAuthStore, publicReadOverride });
    if (!auth) return;

    const server = new McpServer({ name: "pharmasoins", version: "0.3.0" });
    mountTools(server, {
      owner: auth.owner,
      contributor: auth.contributor,
      access: auth.access,
      grant: auth.grant,
      submissionsStore,
      baseUrl: auth.baseUrl,
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await authStore.run(authContext(req, auth), () => transport.handleRequest(req, res, req.body));
    } catch (error) {
      console.error("[mcp] transport error:", error?.name || "Error");
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
      }
    }
  });
  app.use("/mcp", (err, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    res.set({
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (err?.type === "entity.too.large" || err?.status === 413) {
      res.status(413).json({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Payload too large" },
        id: null,
      });
      return;
    }
    if (err instanceof SyntaxError || err?.type === "entity.parse.failed" || err?.status === 400) {
      res.status(400).json({
        jsonrpc: "2.0",
        error: { code: -32700, message: "Invalid JSON" },
        id: null,
      });
      return;
    }
    res.status(500).json({
      jsonrpc: "2.0",
      error: { code: -32603, message: "Internal error" },
      id: null,
    });
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const startupAuthStore = createAuthStore();
  if (!publicReadEnabled() && !READER_TOKEN && !startupAuthStore.hasAnyActiveCredentials()) {
    console.error("Set AIPHARM_READER_TOKEN, create an invite/grant via scripts/mcp-keys.mjs, or enable AIPHARM_PUBLIC_READ");
    process.exit(1);
  }
  const app = createApp();
  app.listen(PORT, HOST, () => {
    console.log(`pharmasoins mcp ${HOST}:${PORT} graph ${pharmasoinsGraphId()} legacyArchive=${GRAPH_ID} publicRead=${publicReadEnabled()}`);
    if (process.env.PHARMASOINS_WARM_CACHE !== "false") {
      const snapPath = process.env.PHARMASOINS_SWM_SNAPSHOT_PATH;
      let hydrated = false;
      if (snapPath) {
        try {
          const res = hydratePharmasoinsGraphFromSnapshot(snapPath);
          if (res?.ok) {
            hydrated = true;
            console.log(`[mcp] hydrated SWM snapshot (${res.indexEntriesLoaded} indexes, ${res.detailEntriesLoaded} details) in ${res.elapsedMs} ms`);
          }
        } catch {
          hydrated = false;
        }
      }
      if (!hydrated) {
        warmPharmasoinsGraphCache({ language: "fr" }).catch(() => {});
      }
    }
  });
}

export { createApp, mountTools, sameToken };
