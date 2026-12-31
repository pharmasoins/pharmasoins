# Documentation index — Pharmasoins

This directory holds the project's architecture, privacy/compliance and operational notes. Nothing
here is a clinical approval, a legal opinion or a Law 25 certification.

## Privacy, security and compliance

- [`privacy-data-boundary.md`](privacy-data-boundary.md) — what data lives where (browser, pharmacy folder, relay).
- [`privacy-rights-procedure.md`](privacy-rights-procedure.md) — access/correction/deletion procedure.
- [`vendor-efvp-checklist.md`](vendor-efvp-checklist.md) — vendor inventory, EFVP / Law 25 s. 17 outside-Quebec
  transfer analysis, including the AI provider table.
- [`public-claims-audit.md`](public-claims-audit.md) — documentary audit of public claims.
- [`incident-response.md`](incident-response.md) — incident handling and privacy register.
- [`adoption-loi25-pharmacie.md`](adoption-loi25-pharmacie.md) — printable pre-adoption Law 25 / LRSSS checklist for pharmacies.
- [`relay-threat-model.md`](relay-threat-model.md) — threats for the optional encrypted relay.
- [`local-sovereignty-architecture.md`](local-sovereignty-architecture.md) — local-first / no-central-database design.
- [`cloudflare-data-flow.md`](cloudflare-data-flow.md) — public plane data flow.

## Architecture and delivery

- [`consultation.md`](consultation.md), [`standalone-consultation.md`](standalone-consultation.md),
  [`local-consultation-preview.md`](local-consultation-preview.md) — consultation flows.
- [`patient-callback-flow.md`](patient-callback-flow.md), [`patient-service-boundary.md`](patient-service-boundary.md),
  [`patient-launch-checklist.md`](patient-launch-checklist.md) — patient-facing boundaries and launch gates.
- [`clinical-model.md`](clinical-model.md), [`clinical-case-testing.md`](clinical-case-testing.md),
  [`continuing-education.md`](continuing-education.md) — clinical modelling and testing.
- [`local-staff-app.md`](local-staff-app.md), [`connector-deployment.md`](connector-deployment.md),
  [`connector-windows.md`](connector-windows.md) — pharmacy workstation and connector notes.
- [`relay-architecture.md`](relay-architecture.md), [`relay-self-hosting.md`](relay-self-hosting.md) — optional relay.
- [`hermes-connector-ingestion.md`](hermes-connector-ingestion.md), [`hermes-operations.md`](hermes-operations.md) — Hermes ingestion and operations.
- [`voluntary-support.md`](voluntary-support.md) — voluntary donations (no clinical effect).
- [`backend-readiness.md`](backend-readiness.md), [`backend-delivery-gates.md`](backend-delivery-gates.md),
  [`readiness-checks.md`](readiness-checks.md), [`foundation-loop.md`](foundation-loop.md) — readiness and delivery.
- [`feedback-agent-ingestion.md`](feedback-agent-ingestion.md) — website feedback form (`/commentaires`) and `pharmasoins.feedback.v1` agent ingestion contract.
- [`browser-checks.md`](browser-checks.md), [`cloudflare-benchmark.md`](cloudflare-benchmark.md) — verification tooling.
- [`professional-site-checkpoint.md`](professional-site-checkpoint.md), [`review.md`](review.md) — checkpoints.
- [`pharmasoins-cg-build-report.md`](pharmasoins-cg-build-report.md) — build report.

## Knowledge graph, MCP and curation

- [`mcp-ai-harnesses.md`](mcp-ai-harnesses.md) — MCP / AI harness integration.
- [`agent-clinical-workflow.md`](agent-clinical-workflow.md) — read-only agent workflow.
- [`manual-source-intake.md`](manual-source-intake.md), [`source-entitlement-resolution.md`](source-entitlement-resolution.md),
  [`blocked-opq-inspection.md`](blocked-opq-inspection.md) — source intake and rights.
- [`product-metadata-contract.md`](product-metadata-contract.md), [`legal-discovery.md`](legal-discovery.md),
  [`contributions.md`](contributions.md) — metadata, discovery and contribution rules.
- [`examples/mcp/`](examples/mcp/) — MCP example payloads.

## Law 67 / PL 67 research

- [`pl67-decision-trees.md`](pl67-decision-trees.md), [`pl67-extracts.md`](pl67-extracts.md),
  [`pl67-entente-2025-analysis.md`](pl67-entente-2025-analysis.md),
  [`pl67-primary-verification.md`](pl67-primary-verification.md), [`pl67-source-audit.md`](pl67-source-audit.md),
  [`claimability.md`](claimability.md), [`reclamacie-corpus.md`](reclamacie-corpus.md).
- [`signoff-wave1-pl67.md`](signoff-wave1-pl67.md), [`signoff-wave2-chronic.md`](signoff-wave2-chronic.md),
  [`signoff-wave3-pl31.md`](signoff-wave3-pl31.md), [`signoff-wave3-pl41.md`](signoff-wave3-pl41.md).

## Legal drafts

- [`legal/avis-patient-non-urgent.md`](legal/avis-patient-non-urgent.md)
- [`legal/conditions-participation-pharmacie.md`](legal/conditions-participation-pharmacie.md)

## Releases

Release notes are kept per live deployment under [`releases/`](releases/). Each note lists the shipped
commits, user-facing changes, operational requirements, verification, known limitations, and rollback.
Start from [`releases/TEMPLATE.md`](releases/TEMPLATE.md); the requirement is recorded in
[`CONTRIBUTING.md`](../CONTRIBUTING.md).

- [`releases/2026-12-08-1.md`](releases/2026-12-08-1.md) — dashboard/toolbox fixes, sync performance, chronic guidelines
- [`releases/2026-12-08-2.md`](releases/2026-12-08-2.md) — zero-knowledge patient status back-channel for local-first receipts
- [`releases/2026-12-09-1.md`](releases/2026-12-09-1.md) — photo-sized submissions and access-code UX
- [`releases/2026-12-09-2.md`](releases/2026-12-09-2.md) — word access code, resume tracking, authenticated sends
- [`releases/2026-12-09-3.md`](releases/2026-12-09-3.md) — live `PublicInboxHub` DO WebSocket hibernation activation & hardening
- [`releases/2026-12-09-4.md`](releases/2026-12-09-4.md) — vector SVG QR printing fix, consolidated waiting-room poster UI & upgraded templates
- [`releases/2026-12-09-5.md`](releases/2026-12-09-5.md) — legacy Réclamacie suivis import, Rx-only scheduling & follow-up identity editor
- [`releases/2026-12-09-6.md`](releases/2026-12-09-6.md) — compact scrollable Horaire sidebar, Importation tab, 1-click reopen & SMS sender resolution
- [`releases/2026-12-09-7.md`](releases/2026-12-09-7.md) — Telnyx HTTP 409 sender resolution & unified QR / direct-link button
- [`releases/2026-12-09-8.md`](releases/2026-12-09-8.md) — dossier accordion flow, minimized Laboratoires tab & permanent consultation deletion
- [`releases/2026-12-10.md`](releases/2026-12-10.md) — PIQ vaccination & travel health catalogs, D1 usage counters, multilingual AI/MCP RAG & Traiter workflow
- [`releases/2026-12-11.md`](releases/2026-12-11.md) — concise SOAP-S summary, Tech-confirmed AI workflow, Paramètres note styles, Print/PDF, Suivi & live QR sync
- [`releases/2026-12-11-2.md`](releases/2026-12-11-2.md) — slim pharmacist DSQ capture bar, `(i)` disclosure, **Importer image** fix & `?v=20261211-capture`
- [`releases/2026-12-11-3.md`](releases/2026-12-11-3.md) - Vertex AI Montréal (`gemini-3.8-flash` + `thinkingLevel`), two-layer Law 25 privacy pipeline & browser-direct self-hosted endpoint
- [`releases/2026-12-11-4.md`](releases/2026-12-11-4.md) - password-first vaults and dev-OTP hard block
- [`releases/2026-12-11-5.md`](releases/2026-12-11-5.md) - Law 25 / LRSSS governance suite and patient consent
- [`releases/2026-12-12.md`](releases/2026-12-12.md) — Law 25 audit remediation, RPRP contact links, bilingual vault gate & mobile footer wrap
- [`releases/2026-12-13.md`](releases/2026-12-13.md) — AWS Bedrock Canada primary AI, audit & Trusted Types hardening, `/commentaires`, MCP OAuth 2.1/admin, compact dashboard, Reclamacie-aligned print sheets & named Horaire presets
- [`releases/2026-12-25.md`](releases/2026-12-25.md) — Two-mode zero-intermediary architecture, sovereign Canadian CQL AI (`Digby-Dart-1` / `DeepSeek-V4.1-Flash-1214`), multi-provider SMS & own-email sharing, 4-step setup wizard, Horaire calendar views, security/privacy audit hardening & full Quebec French revision
- [`releases/2026-12-28.md`](releases/2026-12-28.md) — Clinical Precision redesign, sovereign Montréal cutover (`ca-montreal-1`), dedicated Team Agenda (inline edit, À faire/Complétées, delete confirmation, session-locked authorship), Admin-only Settings & Users CRUD, 1-click clinical docs, AI follow-up SOAP, expandable Horaire notes, compact Consultations/Vaccination, 176-ref Toolbox & Law 25 compliance hub
- [`releases/2026-12-30.md`](releases/2026-12-30.md) — Quebec-compliant AI Assistant tab (Zero-PHI pseudonymization, local-folder RAG, approved vault actions, bilingual drop-up model/thinking selector, in-tab Usage & Quotas analytics, responsive viewport fit), modernized Clavardage (rich formatting, emojis, reactions, built-in & proxied GIFs), Art. 77 / zero-intermediary hardening & CQL/MCP clinical RAG optimization

## Archive

Point-in-time review snapshots are kept for traceability only. They are **not** current guidance.

- [`archive/backend-case-review-2026-10-30.md`](archive/backend-case-review-2026-10-30.md)
- [`archive/backend-progress-2026-10-30.md`](archive/backend-progress-2026-10-30.md)
- [`archive/backend-review-2026-10-30.md`](archive/backend-review-2026-10-30.md)
- [`archive/curator-safety-priority-2026-10-31.md`](archive/curator-safety-priority-2026-10-31.md)
- [`archive/french-source-candidate-qa-2026-10-31.md`](archive/french-source-candidate-qa-2026-10-31.md)
- [`archive/full-flow-review-2026-10-30.md`](archive/full-flow-review-2026-10-30.md)
- [`archive/patient-editorial-review-2026-10-30.md`](archive/patient-editorial-review-2026-10-30.md)
- [`archive/primary-acquisition-2026-10-30.md`](archive/primary-acquisition-2026-10-30.md)
- [`archive/source-expansion-2026-10-30.md`](archive/source-expansion-2026-10-30.md)
- [`archive/website-flow-review-2026-10-30.md`](archive/website-flow-review-2026-10-30.md)

## OriginTrail / DKG & migration `aipharmagent` → `pharmasoins`

### Assets stay in Shared Working Memory (SWM) for now

`scripts/swm-publish.mjs` publishes curated quads only to **Shared Working Memory (SWM)** and
explicitly **never to Verified Memory (VM)**. Auto-published assets remain in SWM until OriginTrail
V10 exact-payload-bound Verified Memory semantics are confirmed and each payload has been
human-reviewed (provenance, `sourceQuote`, `sourceDocument`, dates, rights, and absence of
patient-identifying information — the script refuses identifying fields and control characters).

Rationale:

- SWM is a working, revisable layer. VM is a durable claim of verified knowledge; publishing there
  prematurely would assert a verification the project cannot currently defend.
- OriginTrail V10 VM semantics are still being confirmed (exact payload binding, hashing, and
  publisher/verifier roles). Until confirmed, automatic promotion would risk binding the wrong bytes
  to a permanent assertion.
- Human review must precede any promotion: automated extraction and model output are candidate
  material, not evidence.

### Planned standalone Knowledge Asset for the ontology

Plan: publish `https://pharmasoins.ca/ontology#` as its own standalone Knowledge Asset / schema
(versioned, with its terms and provenance) instead of inlining ontology definitions into every data
asset. This keeps the schema addressable, reviewable and reusable across the `pharmasoins` graph and
future assets.

### Legacy `aipharmagent` identifiers during the staged transition

The project is migrating from `aipharmagent` to `pharmasoins`. The following legacy identifiers are
kept stable on purpose during the staged transition, to avoid breaking deployments, automation and
archive references:

- `AIPHARM_GRAPH_ID` (environment variable; the archived graph remains readable).
- `aipharmagent.com` / `aipharmagent.org` (legacy domains still referenced).
- `aipharmagent-*` systemd units (service names on self-hosted hosts).

They will be renamed only with an explicit, documented migration step — never silently, and never
by rewriting published assets.
