# Connect Any AI Harness to the Pharmasoins Context Graph (`/mcp`)

The **Pharmasoins context graph** (`pharmasoins`, with read-only legacy archive `aipharmagent`) is exposed as a **public, free, read-only, auditable Model Context Protocol (MCP)** endpoint over **Streamable HTTP**. Any pharmacy, developer, or researcher can connect it to their preferred AI client—or fork and self-host the entire stack—while keeping **all patient files strictly local on the pharmacy's work computer**.

---

## Connection Contract

- **Public endpoint:** `https://pharmasoins.ca/mcp` (or `http://127.0.0.1:27133/mcp` for a local/forked instance with `AIPHARM_MCP_HOST=127.0.0.1`)
- **Transport:** Streamable HTTP (`HTTP`)
- **Authentication:** Optional `Authorization: Bearer` token (`AIPHARM_READER_TOKEN`, personal invite-redeemed token, or `AIPHARM_OWNER_TOKEN`), or **OAuth 2.1 + PKCE (`S256`)** gated by one-time invite codes (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/access`). When `AIPHARM_PUBLIC_READ=false` is set on the host, anonymous `/mcp` access fails closed (`401`) with RFC 9728 discovery metadata; public/authenticated limits remain **60 reads/min per client, 8 concurrent** (overridable per grant). Never commit tokens or invite codes to Git or paste them in public chats.

---

## Private Invite-Only Access, OAuth 2.1 & Curator-Gated Contributors

When `AIPHARM_PUBLIC_READ=false` is active, the underlying `0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins` context graph remains publicly verifiable on the DKG network, while the hosted `/mcp` compute endpoint is restricted to invited users and Pharmasoins internal services:

- **Pharmasoins internal agents (`dkg-rag.mjs`):** Authenticate using `AIPHARM_READER_TOKEN` in `Authorization: Bearer <TOKEN>` (kept in Cloudflare Pages & server secrets).
- **Web AI connectors (ChatGPT, Claude.ai, OAuth Gemini connectors):** Point the connector to `https://pharmasoins.ca/mcp`. It discovers OAuth 2.1 + PKCE + Dynamic Client Registration automatically and opens `/oauth/authorize`, where the invited user enters their single-use invite code (`PHS-INV-...`) once.
- **CLI / IDE / API harnesses (Gemini CLI, Claude Code, Cursor, OpenCode):** Redeem a one-time invite code once at `https://pharmasoins.ca/oauth/access` (or `POST /oauth/redeem`) to obtain a personal Bearer token (`Authorization: Bearer <PERSONAL_TOKEN>`), or pass a token issued directly via `npm run mcp:keys`.
- **Roles & Curator Gate (`reader`, `contributor`, `admin`):**
  - `reader`: 35 read-only tools (`mcp:read`).
  - `contributor`: 35 read-only tools plus 3 local staging-only tools (`submit_practice_note_draft`, `submit_contribution_proposal`, `my_submissions`) that enforce consent + zero-PHI checks and write **only** to a private local queue (`data/mcp-submissions.json`) — never directly to DKG SWM.
  - `admin`: all 35 read-only tools plus the 3 local staging-only tools (`submit_practice_note_draft`, `submit_contribution_proposal`, `my_submissions`) and the 3 owner/curator tools (`stage_source`, `list_pending_submissions`, `review_submission`) = **41 tools** (`mcp:read mcp:contribute mcp:admin`).
  - `owner` / `curator` (`AIPHARM_OWNER_TOKEN` or `npm run mcp:keys -- queue ...`): inspects, approves, or rejects staged submissions before any compilation or promotion to SWM.
- **Operator CLI (`npm run mcp:keys`):** Interactive TUI menu when run with no arguments, plus scriptable single/batch management (`invite`, `show`, `token`, `list`, `inspect`, `set-role`, `update`, `pause`, `resume`, `rotate`, `revoke`, `remove`, `batch invite|import|set-role|pause|resume|revoke|prune`, `queue list|inspect|approve|reject`, `--ssh <host>`). Role changes, pauses, and revocations take effect immediately without restarting `server.mjs`.
- **Expected graph ID:** Always call `graph_info` first and verify `contextGraphId === "pharmasoins"` (with `pharmasoinsContextGraphId` resolving the full `0x.../pharmasoins` DKG context graph and `legacyArchiveContextGraphId: "aipharmagent"` exposing the read-only historical archive).
- **Authoritative setup file:** [site/llms.txt](../site/llms.txt)

## Read-Only MCP Tools (`server.mjs`)

1. `graph_info` — Confirm server connection and verify `contextGraphId === "pharmasoins"` (plus `dkgContextGraphId` / `legacyArchiveContextGraphId`).
2. `list_topics` — Discover indexed topics and collector freshness.
3. `search_evidence` — Search source-backed clinical excerpts in Shared Working Memory (SWM).
4. `get_evidence` — Retrieve one evidence entity with `sourceQuote`, `sourceDocument`, provenance, and verification status.
5. `search_catalog` — Search indexed guides, laws, standards, and clinical PDFs by title, topic, or source.
6. `get_document` — Retrieve full catalog metadata, official PDF/HTML URLs, and linked claims for a document URI.
7. `search_products` — Look up Santé Canada DPD product records (DIN/DPD, Open Government Licence – Canada v2.0).
8. `search_graph` — Bounded diagnostic triple lookup in SWM.
9. `search_protocols` — Search curated Quebec clinical protocols (PL 67, PL 41, PL 31, chronic care) in the `pharmasoins` context graph.
10. `get_protocol` — Retrieve one compiled clinical protocol by ID or URI with red flags, prerequisites, calculators, and provenance (`automatically curated; not human verified`).
11. `list_guidelines` — List or search clean-room clinical practice guidelines (*lignes directrices cliniques*) in `pharmasoins`.
12. `get_guideline` — Retrieve one compiled clean-room clinical practice guideline (or a single section) with diagnostic criteria, therapeutic targets, pharmacotherapy options, interactions, titration algorithms, monitoring, special populations, counseling, and primary citations (`automatically curated; not human verified`).
13. `list_billing_acts` — List or search the clean-room Quebec pharmacy fee schedule (fees, unit, legal instrument LAM/RGAM, claimability status, and category) for the current agreement period.
14. `get_billing_act` — Retrieve one fee-schedule act with its amount, legal instrument, billable and non-billable conditions, frequency limits, notes, and primary citations (`automatically curated; not human verified`; no automatic claim submission).
15. `list_professional_activities` — List or search the clean-room professional-activity framework (assessment, specimen collection, prolongation, prescribing, substitution, administration, testing, therapy management, opinion, delegation, oral anticancer validation) with legal basis, status, conditions, and exclusions.
16. `get_professional_activity` — Retrieve one activity with its legal basis, status, conditions, exclusions, documentation, related protocol and fee-schedule acts, and the Order's citations.
17. `list_practice_questions` — List or search the Order's practice questions (competency self-assessment, pre-prescription evaluation, common health problems, erectile dysfunction, ear-pain referral, obesity, health promotion and screening) with answers, key points, related activities, and citations.
18. `get_practice_question` — Retrieve one practice question with its answer, key points, related activities, and citations.
19. `list_decision_trees` — List structured Bill 67 / RAMQ billing decision trees in `pharmasoins`.
20. `get_decision_tree` — Retrieve one full Bill 67 / RAMQ billing decision tree (`regle-30`, `regle-31`, `chronique-38-32-10`, `regle-38-cessation`) with nodes, outcomes, non-cumulation rules, and citations.
21. `lookup_billing_code` — Look up a billing item by pseudo-DIN or label/rule/code: pseudo-DIN, activity label, rule, service code, service type, tariff, coverage (LAM, RGAM, RAMQ, PFSS), and related fee-schedule act.
22. `list_clinical_evidence` — List or search clean-room clinical evidence summaries (Rule 32 chronic conditions, Bill 67 minor ailments, deprescribing algorithms, Therapeutics Letters, Choosing Wisely, INESSS GUO/PMN, PHAC/PIQ vaccination & STI guidance, Pharmactuel/OPQ Bill 67 scope, CPS pediatrics) with conditions, medications, freshness TTL, and related billing acts.
23. `get_clinical_evidence` — Retrieve one clinical evidence item with structured bilingual clinical takeaways, related protocol/billing IDs, TTL/stale status, and verified citations (URL/PMID/DOI).
24. `lookup_drug_reference` — Look up Bill 67 / chronic / travel drug reference facts by INN, query, id, or protocolId: Health Canada DPD sample DINs, therapeutic class, boxed warnings, contraindications, renal/hepatic dosing, key interactions, pregnancy/lactation guidance, and official CA/US citations.
25. `lookup_travel_destination` — Look up country-specific Santé-voyage health profiles (recommended/required vaccines, Yellow Fever rules, malaria risk/prophylaxis, altitude risk, vector risks, traveler's diarrhea risk) sourced cleanly from Global Affairs Canada / PHAC and CDC Travelers' Health.
26. `lookup_piq_vaccine` — Look up official Quebec MSSS Protocole d'immunisation du Québec (PIQ) vaccine, immunoglobulin, and monoclonal antibody monographs by `id`, `piqCode`, `query`, Quebec coverage code (`G` Gratuite/free, `R` Recommandée, `A` Autorisée), `category`, or `freeOnly`: indications, dosing schedules, routes, minimum intervals, contraindications, pregnancy/lactation, and PIQ citations.
27. `lookup_practice_notes` — Search human-curated anecdotal Quebec pharmacist peer field notes in the isolated `practice-notes` sub-graph (RAMQ billing edge cases, act sequencing, and practical Bill 67 scope nuances). Always tagged `unverified-anecdote` (`anecdotal-peer-discussion`); never official RAMQ billing adjudication or OPQ/INESSS authority.
28. `lookup_lab_interval` — Look up Quebec SI laboratory reference intervals, therapeutic targets, and narrow-therapeutic-index TDM ranges (lithium, digoxin, vancomycin, phenytoin, carbamazepine, valproic acid, theophylline), including critical 911/811 thresholds, conventional conversions, and sampling guidance (`automatically curated; not human verified`).
29. `lookup_lab_requisition` — Look up official Quebec OPTiLAB Montreal-CHUM laboratory requisitions (`CHUM-106620` outpatient chemistry/hematology/molecular/serology & `CHUM-251350` microbiology), exact lab codes, tubes/transport media, fasting/reflex rules, pharmacist ordering scope, and structured pharmacist follow-up monitoring panels (`automatically curated; not human verified`).
30. `lookup_drug_interaction` — Look up high-risk Quebec retail drug-drug, drug-food, drug-NHP, and drug-cannabis interaction pairs across 8 clinical clusters (anticoagulants/DOACs, Paxlovid renal/washout, RAASi triple whammy/hyperkalemia, NTI drugs, serotonergic/QT with Health Canada domperidone/citalopram/escitalopram/hydroxyzine caveats, CYP retail pairs, absorption/chelation, St. John's wort/grapefruit/vitamin K/CBD-THC). Supports symmetric `(drugA, drugB)` lookup (`automatically curated; not human verified`; 911 / Info-Santé 811).
31. `lookup_lactation_pregnancy` — Look up retail breastfeeding (NIH LactMed) and pregnancy/teratogenicity safety profiles with Canadian INNs, Health Canada vs US FDA reconciliations, RID, milk-supply effects, infant 911/811 monitoring, and safer Canadian alternatives. Note: `teratogenOnly: true` filters strictly structural teratogens (`teratogenicityFlag: true`); use `pregnancyRiskCategory: "contraindicated-teratogen"` to include non-teratogenic pregnancy contraindications such as DOACs, statins, and live vaccines (`automatically curated; not human verified`; 911 / Info-Santé 811).
32. `lookup_pediatric_dosing` — Look up Quebec retail pediatric weight-based dosing references, Canadian liquid concentration traps, reconstituted antibiotic BUD/storage (`DO NOT REFRIGERATE` vs refrigerate), and hard pediatric exclusions. Documentation only — NOT a calculator (`automatically curated; not human verified`; 911 / Info-Santé 811 / CAPQ `1-800-463-5060`).
33. `lookup_renal_hepatic_dosing` — Look up structured Quebec retail renal (`Cockcroft-Gault CrCl` vs `eGFR`) and hepatic (`Child-Pugh A/B/C`) dosing thresholds (53 drugs) and all 7 `SADMANS` sick-day classes (hold/restart, basal insulin continuity, HF weight caveat, SGLT2i euglycemic DKA ketones & pre-op hold). Documentation only — NOT an automated dosing calculator (`automatically curated; not human verified`; 911 / Info-Santé 811).
34. `lookup_safety_alerts` — Look up active Health Canada pharmacy recalls and safety alerts (OGL-Canada v2.0 from `recalls-rappels.canada.ca`) by `id`, `nid`, `query`, `medication`, 8-digit `din`, `category`, or `recallClass` (`Type I`/`II`/`III`). Verify lots/DINs against official notices at use time (`automatically curated; not human verified`).
34. `semantic_clinical_search` — Semantic clinical search across `pharmasoins` protocols, clinical practice guidelines (`matchedGuidelines`), clean-room clinical evidence (`matchedClinicalEvidence`), retail/travel drug references (`matchedDrugReferences`), country travel-health profiles (`matchedTravelDestinations`), Quebec PIQ vaccines & immunoglobulins (`matchedPiqVaccines`), Quebec SI lab reference intervals & TDM targets (`matchedLabIntervals`), OPTiLAB CHUM lab requisition forms & follow-up panels (`matchedLabRequisitions`), high-risk retail drug/food/NHP/cannabis interactions (`matchedDrugInteractions`), lactation/pregnancy safety profiles (`matchedLactationPregnancy`), pediatric dosing/BUD rules (`matchedPediatricDosing`), active Health Canada pharmacy recalls & safety alerts (`matchedSafetyAlerts`), isolated `practice-notes` anecdotal field notes (`matchedPracticeNotes`), fee-schedule acts (`matchedBillingActs`), professional activities (`matchedProfessionalActivities`), practice questions (`matchedPracticeQuestions`), Bill 67 / RAMQ decision trees (`matchedDecisionTrees`), and catalog references (no patient PII; `automatically curated; not human verified`).

---

## Harness Configuration Examples

All configuration files in [`docs/examples/mcp/`](examples/mcp/) contain zero secrets and point to `https://pharmasoins.ca/mcp`.

### Claude Code
See [`docs/examples/mcp/claude-code.json`](examples/mcp/claude-code.json):
```json
{
  "mcpServers": {
    "pharmasoins": {
      "type": "http",
      "url": "https://pharmasoins.ca/mcp"
    }
  }
}
```
Or via CLI:
```bash
claude mcp add --transport http pharmasoins https://pharmasoins.ca/mcp
```

### Claude Desktop (Stock Stdio Bridge)
Stock Claude Desktop `claude_desktop_config.json` launches local stdio commands (`command`/`args`) rather than native remote `url` entries. Use `mcp-remote` as shown in [`docs/examples/mcp/claude-desktop.json`](examples/mcp/claude-desktop.json):
```json
{
  "mcpServers": {
    "pharmasoins": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://pharmasoins.ca/mcp"]
    }
  }
}
```

### OpenCode / CLI Harnesses
See [`docs/examples/mcp/opencode.json`](examples/mcp/opencode.json):
```json
{
  "mcp": {
    "pharmasoins": {
      "type": "remote",
      "url": "https://pharmasoins.ca/mcp",
      "enabled": true
    }
  }
}
```

### Cursor
See [`docs/examples/mcp/cursor.json`](examples/mcp/cursor.json) (standard Cursor remote entry using `url`, without a `type` field):
```json
{
  "mcpServers": {
    "pharmasoins": {
      "url": "https://pharmasoins.ca/mcp"
    }
  }
}
```

### Reference Contract (Pseudoconfig for Custom Streamable HTTP Clients)
See [`docs/examples/mcp/generic-streamable-http.json`](examples/mcp/generic-streamable-http.json). **Note:** This file is a reference specification showing the expected endpoint, transport, and `expectedContextGraphId` check—it is **not** a drop-in client config file.

---

## Self-Hosting / Local Fork Startup

By default, `server.mjs` binds `AIPHARM_MCP_HOST=127.0.0.1` and port `AIPHARM_MCP_PORT=27133`. When running a fork locally on loopback:

```bash
# Required env vars in private .env or process environment (never commit real tokens):
#   DKG_API_TOKEN=<your-dkg-node-token>
#   AIPHARM_MCP_HOST=127.0.0.1
#   AIPHARM_MCP_PORT=27133
#   AIPHARM_PUBLIC_READ=true        # optional (defaults to true; or set AIPHARM_READER_TOKEN)
AIPHARM_MCP_HOST=127.0.0.1 AIPHARM_MCP_PORT=27133 node --env-file=.env server.mjs
```

Then point any client URL above from `https://pharmasoins.ca/mcp` to `http://127.0.0.1:27133/mcp`.

---

## Analyzing Patient Files Locally Without Leaving Your Work Computer

To analyze a consultation file or review an algorithm safely:

1. **Keep patient records strictly local:** Open the patient profile or encrypted local record (`PharmacyVault` / workstation folder) **only inside local tools or a local model on your own hardware** if sending raw file contents.
2. **Send zero patient identifiers to `/mcp`:** Query the **Pharmasoins context graph** only with **general, non-identifying clinical terms** (e.g., `"pharyngite streptocoque criteres PL 67"`, `"warfarine suivi INR INESSS"`, `"conjonctivite bacterienne porteurs lentilles"`).
3. **Inspect provenance every time:** Keep exact `sourceQuote`, `sourceDocument` / official URL, effective date, and verification status (`"automatically curated; not human verified"` vs. pharmacist-verified).

## Catalog Metadata Indexing vs. Local PDFs

The **Pharmasoins context graph** separates **public metadata discovery** from **third-party PDF hosting**:

- Public tools (`search_catalog`, `get_document`) index **document titles, authorities, categories, topics, and official URLs** so any AI harness can immediately locate the exact official source page or PDF needed for a clinical decision.
- Third-party documents that require a member login or carry no-republication/no-modification restrictions are **indexed by title, authority, and official URL** only—full downloaded PDFs remain on the pharmacist's local work computer and are never redistributed publicly on Pharmasoins servers without explicit authorization from the publisher.
