# Patient callback launch checklist — privacy and legal foundation

Updated 2026-12-17. Architecture status: **local-first client vault is implemented on `/formulaire` and `/tableau`, and managed AI routes (`/api/ai/*`) are active with strict client/server scrubbing (`realPatientReady: false` remains fail-closed on central `/relay/v1/*` handoff, and Santé Québec PST/TGV certification has NOT been obtained).** Use synthetic data only until a pharmacy RPRP and counsel complete all governance, contractual, and certification gates (LRSSS art. 77, 78, 92–93, 106, 107, 265 ; `R-22.1, r. 1` & `r. 2` ; *C.T. 212626*). This document is not legal advice, a privacy certification or evidence of compliance.

Related: [patient-callback-flow.md](patient-callback-flow.md), [patient-service-boundary.md](patient-service-boundary.md), [public-claims-audit.md](public-claims-audit.md), [contrat-art77-modele.md](contrat-art77-modele.md), [efvp-art106-art78-modele.md](efvp-art106-art78-modele.md), [registre-pst-art107-modele.md](registre-pst-art107-modele.md), [security-review-pack.md](security-review-pack.md), [../clinical/workflow.mjs](../clinical/workflow.mjs).

## 1. Legal applicability and control matrix

The operator is a Québec private enterprise. "Loi 25" below means the private-sector regime resulting from the 2021 amending Act, principally the *Loi sur la protection des renseignements personnels dans le secteur privé* (CQLR P-39.1). A community pharmacy's clinical service may also be governed by the health-specific regime. Applicability must be decided by qualified Québec counsel, not inferred from the brand or hosting location.

| Regime | Status for this project | Controls that matter | Evidence / gap |
|---|---|---|---|
| Loi 25 / private-sector law (P-39.1) | **Applies** to personal information held by the operator, including website, contributor, security and future patient data. | Privacy officer with published contact; plain-language privacy policy; transparency at collection; purpose-specific manifest consent; confidentiality by default; EFVP; access/correction/portability; retention/destruction; incident register and notifications; written processor terms; outside-Québec assessment and agreement. | CAI, *Principaux changements apportés par la Loi 25*, verified 2026-11-07: https://www.cai.gouv.qc.ca/protection-renseignements-personnels/sujets-et-domaines-dinteret/principaux-changements-loi-25 |
| *Loi sur les renseignements de santé et de services sociaux* (LRSSS, CQLR R-22.1 ; `r. 1` / `r. 2` ; *C.T. 212626*) | **Applies to health-sector bodies / pharmacies; Pharmasoins is NOT Santé Québec PST/TGV certified (`realPatientReady: false`).** The LRSSS and its two regulations — `R-22.1, r. 1` (*Règlement d’application de certaines dispositions de la LRSSS* : operational formalities for consent, restriction and refusal) and `R-22.1, r. 2` (*Règlement sur la gouvernance des renseignements de santé et de services sociaux* : governance rules, mandatory training, periodic compliance review of the art. 265 communications register and access logs) — together with PST/TGV certification under LRSSS art. 92–93 (no art. 92 regulation currently in force) and the 2013 governance rule *C.T. 212626*, govern certified PSTs/SIP-C systems, outside-Québec transfers (art. 78), processor mandates (art. 77), nominative auditability, EFVPs (art. 106), PST registries (art. 107) and communication registers (art. 265). | Certification evaluation before clinical production; written art. 77 contracts; art. 106 / 78 EFVP (including British Columbia inference via `direct.api.cql.ca` unless self-hosted/offline) and CQL DPA (`privacy@cql.ca`); nominative staff access (implemented in local vault), uncapped audit log (implemented), art. 265 communications register (implemented); art. 107 governance register. | Working templates added in `docs/contrat-art77-modele.md`, `docs/efvp-art106-art78-modele.md`, `docs/registre-pst-art107-modele.md`; legal counsel & Santé Québec certification remain open. |
| PIPEDA / LPRPDE (federal) | **Conditional.** Québec's private-sector law is recognized as substantially similar; PIPEDA is not the default intra-Québec regime. It can apply to federal undertakings or commercial activity outside the provincial model. Assess before adding interprovincial or federal-workplace processing. | Fair information principles, consent, access, safeguards, breach reporting where applicable. | Do not present PIPEDA as the governing law without a fact-specific analysis. |
| HIPAA (US) | **Not a default Québec obligation.** | Only if the operator becomes a US covered entity/business associate. | Not planned; do not advertise HIPAA compliance. |
| GDPR (EU) | **Not a default Québec obligation.** | Only with an EU establishment or Art. 3 targeting. | Not planned; do not advertise GDPR compliance. |
| OPQ professional secrecy and recordkeeping | **Applies to the pharmacist's professional record.** | Professional secrecy; access to the pharmacological record; retention of the record while active and at least two years of inactivity (or after death); prescriptions at least two years; secure destruction; no disclosure beyond what is necessary. | OPQ public FAQ, *Dossier pharmacologique et confidentialité*, verified 2026-11-07: https://www.opq.org/protection-du-public/votre-pharmacien-et-vous/vos-questions-des-reponses/dossier-pharmacologique-et-confidentialite |
| Civil liability / contracts / insurance | **Open.** | Processor contracts, confidentiality engagements, subprocessors, insurance, incident cost allocation. | No processor contract reviewed; no insurance confirmation. |

**Conclusion:** the project can truthfully describe its current public/synthetic architecture now. It cannot truthfully call itself "Loi 25 compliant", "LRSSS compliant", "HIPAA/GDPR compliant", "Quebec-hosted" or "end-to-end encrypted". Those are launch-gated claims.

## 2. Data-flow inventory (code-inspected)

| Flow / asset | Personal or health data | Where it goes | Protection actually implemented | Retention / deletion | Status |
|---|---|---|---|---|---|
| Public static site (`site/index.html`, `documents.html`, `faq.html`, `llms.txt`) | None intentionally in clinical forms; zero third-party ad cookies. Optional first-party zero-PHI aggregate counters (`usage-beacon.js` → `/api/usage/beacon`). | Cloudflare Pages CDN (TLS). | CSP + zero third-party scripts + opt-out `ps_usage_telemetry_opt_out_v1` (off in strict offline mode). | Aggregate counters without IP/PHI; host proxy logs external. | **Implemented (aggregate counters only).** |
| Local-first patient form & pharmacy vault (`site/formulaire.html`, `site/tableau.html`, `site/pharmacy-vault.js`) | Patient/pharmacy entries encrypted client-side in pharmacy's own folder/LAN/backup (AES-256-GCM); central `/relay/v1/*` handoff fails closed `404` (`realPatientReady: false`). Ephemeral 24h zero-knowledge public-inbox drops (if enabled) are deleted upon fetch. | Pharmacy local folder / LAN / browser; optional zero-knowledge encrypted dropbox; managed AI inference (`/api/ai/*`) runs client-scrubbed via Montréal proxy (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only, zero payload disk logging) to **CQL Canada direct (`https://direct.api.cql.ca/v1`, BC, `Digby-Dart-1` / *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR, zero training, zero external web tools)**. Browser voice dictation disabled; outside-Québec BC inference requires art. 78 EFVP + CQL DPA (`privacy@cql.ca`) unless self-hosted/offline. | Client-side scrubbing before `/api/ai/questions`, local staff roster + PBKDF2 PIN, uncapped audit log, art. 265 register, strictly documentation-only AI (`documentationOnly: true`; no automated triage, no `planRapide`, and no dosing calculators — SaMD safeguard). | Local pharmacy custody & retention policy; not a certified SIP-C/LGP (`realPatientReady: false`). | **Active for synthetic/pre-certification workflow; real-patient certification open.** |
| Patient demo (`site/patient-demo.html`, `patient-demo.js`) | Fictional answers and optional fictional narrative; real data prohibited. | Browser tab memory only. CSP blocks connections and form submission; no storage, transmission or model call. | No clinical encryption because no clinical record is created. | Cleared on reload/close. | **Implemented, synthetic only.** |
| Owner source intake (`writer.mjs` mounted at `/writer-api` behind the authenticated MCP, CLI `scripts/intake.mjs`) | Owner credential; professional source text/file; explicitly no patient data. | HTTPS request to the intake endpoint; private working memory; receipts. | Bearer owner scrypt password hash; size/type/host validation; private intake and provenance. No browser writer page. | Source/provenance retention for review and traceability; no formal schedule. | **Implemented; weak password rotation is an open blocker.** |
| MCP reader (`server.mjs`, `evidence.mjs`) | Bearer token; general non-identifying query terms. | Shared memory (SWM) only; no draft fallback. | Reader/owner separation; bounded typed queries; graph scope hardcoded to `aipharmagent`; no writes. | Query/access logs not established as a clinical audit trail. | **Implemented; not a patient-data system.** |
| Curator / ingestion (`scripts/`, prompts) | Professional sources and model prompts; no patient records. | Private working memory, private originals, model provider used for extraction. | Privacy screening, receipt/hash checks, bounded outputs, separate automatic publication gates. | Private source retention; no clinical retention schedule. | **Implemented; provider clinical authorization not applicable while synthetic/source-only.** |
| Clinical workflow module (`clinical/workflow.mjs`) | Synthetic contact, reason, answers, consent flags, slot. | Local encrypted file in a private directory; no HTTP route; imported only by tests. | AES-256-GCM, explicit 32-byte external key, pharmacy/time-zone binding, atomic writes, 1 MiB cap, private permissions, wrong-key/corrupt-backup refusal. | **No retention or deletion implemented.** | **Offline synthetic core only.** |
| Callback inbox / booking | Would contain patient identifiers and health information. | Not implemented in production. | Local synthetic reservation only; not an external calendar confirmation. | Not implemented. | **Blocked.** |
| Reminders / SMS / email | Optional pharmacist-triggered generic QR-poster link SMS (`direct-link.js` / `consultation-sms.mjs`: phone number + pharmacy name + generic public URL only; zero clinical data); patient clinical reminders would contain contact data and health context. | SMS carrier (Telnyx; DPA signed) for zero-PHI generic poster links only; clinical reminder automation not implemented. | Zero clinical data or personal access code allowed in SMS payload; patient reminders blocked. | No clinical retention on SMS gateway; carrier metadata logs only. | **Generic QR-link SMS available (zero PHI); clinical reminders blocked.** |
| Clinical model processing | Would contain patient information. | No clinical provider/account authorized. | No contract, no verified no-training or retention terms, no data-location assessment. | None. | **Blocked.** |
| Development agents / local sessions | Must never receive patient data. | Local development sessions and logs. | Synthetic-only profiles; deny-all tool rules where configured. | Session retention outside clinical control. | **Not an authorized clinical system.** |
| Public status endpoint (`/status`) | Aggregates only. | Public HTTP. | Counts and operational status; no patient content. | Runtime logs. | **Implemented; must remain aggregate-only.** |

No flow above establishes that patient data never reaches a processor. The truthful position is: **no real patient data should be entered anywhere in the current system.**

## 3. Roles and responsibilities

| Role | Accountable for | Assigned? |
|---|---|---|
| Operator / legal entity | Legal controller under P-39.1/LRSSS as applicable; resources, insurance, processor contracts, public notices. Pharmasoins is an independent, open-source, donation-supported project maintained by its project maintainer; it is **not** owned or operated by a participating pharmacy. Formal legal operator identity remains to be finalized. | **Independent open-source project; participating pharmacies hold their own encrypted data locally.** |
| Privacy officer (responsable de la protection des renseignements personnels) | Privacy policy, access/correction, consent records, EFVP, incident register and notifications, processor oversight, staff training, CAI contact. Public contact (title and email exactly): `Responsable de la protection des renseignements personnels — Projet Pharmasoins`, `confidentialite@pharmasoins.ca`, held by the project maintainer without inventing a personal name, designation or legal entity. | **Public contact published; formal legal designation and authority not confirmed.** |
| Responsible pharmacist | Clinical scope, service offering, emergency/referral routing, professional record, pharmacist review, use-time applicability. | **Unassigned.** |
| Key custodian / security lead | Key generation, custody, rotation, backup/restore, access review, incident containment. | **Unassigned.** |
| Clinical staff / delegates | Least-privilege access, secrecy, training, escalation. | **Not authorized.** |
| Processors (hosting, model, messaging, calendar) | Written mandate, confidentiality, security, no own-purpose use, no training on patient data, retention/deletion, subprocessor and location disclosure, incident notice. | **None authorized for patient data.** |
| Patient | Informed consent, accuracy, access/correction, withdrawal, emergency routing. | **No real patient onboarding.** |

## 4. Unresolved owner and legal decisions

1. Confirm the legal controller and designate a named privacy officer; publish title and contact.
2. Obtain a written Québec legal opinion on LRSSS applicability to the pharmacy's proposed clinical service, and on the interaction with P-39.1 and professional secrecy.
3. Decide whether real patient processing will occur at all. If yes, complete an EFVP **before** building or acquiring the system.
4. Select authorized hosting and processing locations; complete outside-Québec assessments and written agreements before any transfer.
5. Select any clinical model/provider; verify account, data location, subprocessors, no-training commitment, retention and deletion terms in a contract. A consumer/development subscription is not authorization.
6. Define retention periods for intake, inbox, appointment, audit, backups, incidents and logs, including legal holds and deletion from backups.
7. Define consent wording, withdrawal behavior, minors/incapacity/representative rules, and third-party access.
8. Define incident severity, notification ownership, CAI/individual communication, and evidence preservation.
9. Confirm professional record integration and the two-year minimum retention rule with the responsible pharmacist.
10. Confirm service offering, fees/RAMQ eligibility, languages, accessibility and emergency/referral protocol.
11. Confirm insurance and processor liability allocation.
12. Reassess before any commercial use, interprovincial/federal processing, or EU/US patient targeting.

## 5. EFVP (privacy impact assessment) requirements

An EFVP is required, proportionate to sensitivity, purpose, volume, distribution and medium, for any information-system project involving personal information and before any communication outside Québec. This project therefore needs one before opening real intake, booking, reminders, pharmacist inbox or model processing, and a new one for material changes.

Minimum content:

- Description of the project, purposes and necessity; alternatives with less privacy impact.
- Categories of data, data subjects, sources, flows, recipients, processors and locations.
- Legal basis and consent design; sensitive-data handling.
- Risk analysis for access, disclosure, loss, re-identification, unauthorized use and function creep.
- Safeguards: minimization, access control, encryption/key management, logging, retention/deletion, incident response, vendor oversight.
- Outside-Québec transfer analysis demonstrating adequate protection, plus the required written agreement.
- Residual risk, approval by the privacy officer/operator, review date and change triggers.
- Consultation with the responsible pharmacist and, where required, legal counsel.

An EFVP is not a one-time checkbox and does not by itself create compliance.

## 6. Outside-Québec processing

Processing outside Québec is **not automatically prohibited**. It requires:

- an EFVP showing that the information would benefit from adequate protection in the destination;
- a written agreement with the recipient containing the required protections and modalities;
- transparency to individuals, including the possibility of outside-Québec communication;
- ongoing vendor/subprocessor oversight and incident notification.

Hosting location is not a compliance badge. Encryption at rest plus TLS is not end-to-end encryption. A Quebec server does not cure weak access control, and a foreign server is not automatically unlawful. Do not publish a hosting-location or E2EE claim until the actual architecture and contracts are verified.

## 7. Consent, purposes and minimization

- Collect only what is necessary for a defined purpose: intake, callback, pharmacist review, reminder, or recordkeeping. Each purpose gets its own choice.
- Consent must be manifest, free, informed, purpose-specific, in simple terms, and never preselected. Written consent must be presented separately from other information.
- Sensitive health information used for a **new** purpose requires express consent, unless a legal exception applies.
- Withdrawal must be as easy as consent and must not be hidden; explain the consequences (for example, ending callback handling) without implying withdrawal blocks emergency care.
- Unknown and refused answers remain distinct from "no" and from missing data. Never infer consent from silence or from questionnaire completion.
- Do not request RAMQ number, SIN, date of birth or identity documents unless a verified legal/clinical need and an authorized system exist.
- No patient data in graph tools, source intake, curator prompts, development sessions, public telemetry or conversation exports.

## 8. Access, correction and export

- Written request to the privacy officer; verify identity and authority (representative, heir, liquidator, parental authority).
- Respond within **30 days** for a private enterprise; silence is a refusal. Access is in principle free; only reproduction/transmission costs may be charged with prior estimate.
- Provide computerized information collected from the person in a structured, commonly used technological format on request (portability), and transmit it to an authorized third party on request.
- Correct inaccurate, incomplete or ambiguous information, and information collected/kept unlawfully; notify recipients where required.
- Document the request, identity check, decision, redactions and response. Access can be restricted where it would cause serious harm to health, subject to law.
- **Implemented in local-first client vault (`site/pharmacy-vault.js`, `site/tableau.html`):** single-patient structured JSON portability export (`pharmasoins.patient-portability.v1`), printable PDF access summary (`recordPatientAccessPrint`), automatic audit-log + art. 265 register recording on each export/print, and an encrypted 30-day patient rights request register (`recordRightsRequest`, `updateRightsRequestStatus`, CSV/JSON export).
- **Still open before real-patient production:** written pharmacy SOP for identity/authority verification, pharmacist harm-restriction review, and legal RPRP validation.

## 9. Retention, deletion and exceptions

- Destroy or anonymize when the purpose is accomplished, subject to legal retention.
- Pharmacist record: keep while active; destruction after at least **two years of inactivity** or after death; prescriptions at least **two years**. Confirm against the current regulation and professional guidance before implementation.
- Define separate schedules for intake, appointment, audit, incident, support, logs and backups.
- Legal hold / litigation / investigation / mandatory retention suspends deletion; document the hold.
- Delete from live systems **and** backups within a defined period; verify restore paths do not resurrect deleted records.
- Anonymization is not a casual de-identification step: it requires recognized best practices and the government regulation criteria. De-identified data that can still identify someone remains personal information.
- **Implemented in local-first client vault (`site/pharmacy-vault.js`, `site/tableau.html`):** configurable closed-case inactivity policy (default `730` days / 2 years OPQ minimum), per-case legal holds (`setCaseLegalHold`, blocking both manual deletion and scheduled purge), dry-run preview (`previewRetentionPurge`), confirmed purge (`executeRetentionPurge`) emitting tombstone-safe `case.delete` events (verified non-resurrected on `restoreBackup(..., { mode: 'merge' })`), zero-PHI `retention.purge` audit entries, JSON destruction certificates, and explicit operator prompt to rotate superseded `.psbackup.enc` archives. (`clinical/workflow.mjs` remains an offline synthetic core without retention scheduling.)

## 10. Incident response

1. Detect and record: unauthorized access, use, disclosure, loss or other protection breach.
2. Contain and preserve evidence; do not destroy logs or records.
3. Assess sensitivity, consequences, probability of harmful use, number of people and cause. Consult the privacy officer.
4. If a risk of serious injury is present, notify the CAI **promptly** and inform affected individuals; the regulation sets content and modalities. Do not invent a 24/72-hour deadline.
5. Notify processors/insurers/authorities as required; a processor must notify the operator without delay.
6. Record **all** incidents, including those without serious risk, in the incident register; provide it to the CAI on request.
7. Remediate, communicate, and update the EFVP/controls. Conduct a synthetic tabletop before launch.
8. Current system: no incident register, on-call owner, notification template or processor notice clause. **Gap.**

## 11. Professional secrecy and recordkeeping

- The pharmacist must keep professional secrecy and disclose only what is necessary for the service.
- Access is limited to authorized persons with a need to know; technical administrators are not automatically authorized to read clinical content.
- Use authenticated, encrypted channels. Do not use ordinary email, SMS, chat, development sessions or shared documents for patient records.
- Keep an audit trail of access and changes; define who can read, export, correct or delete.
- Preserve the professional record and prescriptions for the applicable minimum period; do not let a product retention rule override it.
- Emergency communication is a narrow legal exception, not a general permission; document the necessity and scope.
- The synthetic module's encrypted local inbox is **not** a professional record system.

## 12. Clinical processor authorization (model, hosting, messaging, calendar)

Before any processor receives patient data, obtain a written mandate that covers:

- exact purposes, data categories and instructions; no use for the processor's own purposes;
- **no training** on patient data, and no secondary use, advertising or model improvement;
- retention period, deletion/return on termination, and deletion from backups;
- storage/processing locations and all subprocessors, with change notice;
- confidentiality engagements for personnel, least-privilege access and audit rights;
- encryption/key management, incident notification and cooperation;
- prohibition on re-identification and on cross-border transfer without approval;
- liability, insurance and termination/transition.

Verify the actual account and contract. Provider marketing pages, a development subscription, a free tier or a generic "HIPAA/GDPR" badge are not evidence. Do not claim "no training" or "zero retention" until the executed terms and configuration prove it.

## 13. Public disclosure requirements

The published notice must match the architecture and must not overclaim. Minimum truthful content (implemented in `site/documents.html#confidentialite`):

- operator/project contact and the privacy-officer contact route;
- what the public site and demo do and do not collect;
- purposes of the owner source intake and the prohibition on patient data;
- that the patient service is not open and no real request is received;
- rights of access, correction, portability and withdrawal, and how to exercise them;
- retention/deletion principles and legal exceptions;
- categories of recipients/processors and the possibility of outside-Québec processing;
- incident notification commitment;
- the applicable frameworks (Loi 25; LRSSS to be determined; PIPEDA conditional; HIPAA/GDPR not default);
- explicit non-claims: no certification, no Quebec-hosting guarantee, no E2EE guarantee, no clinical no-training guarantee for future processors.

## 14. Launch gates

### Implemented / verified now

- [x] Synthetic demo with no transmission, storage or model call; CSP blocks connections and forms.
- [x] Owner source intake rejects patient-data confirmation failure and unofficial hosts; source intake stays private.
- [x] MCP reader is read-only, SWM-only, with hardcoded `aipharmagent` scope and no draft fallback.
- [x] Offline synthetic AES-256-GCM state/backups with explicit key, pharmacy binding and non-destructive wrong-key/corrupt-backup refusal.
- [x] Local-first single-patient portability JSON (`pharmasoins.patient-portability.v1`), printable access summary, and 30-day rights request register in `site/pharmacy-vault.js` (technical workflow only — legal SOP remains open).
- [x] Local-first closed-case retention policy (OPQ 730-day default), legal holds, dry-run preview, tombstone-safe purge, and destruction certificates in `site/pharmacy-vault.js` (operator must rotate old `.psbackup.enc` files).
- [x] Automated CI self-audit suite ([`test/security-privacy-audit.test.mjs`](../test/security-privacy-audit.test.mjs)) and reviewer pack ([`docs/security-review-pack.md`](security-review-pack.md)) — supports, does not replace, independent review.
- [x] Public notice states the service is closed and distinguishes automatic curation from human verification.
- [x] Public notice does not claim Loi 25/LRSSS/HIPAA/GDPR compliance, Quebec hosting, E2EE or processor no-training.

### Not met — required before opening real patient collection

- [ ] Legal controller confirmed; named privacy officer and published contact.
- [ ] Written LRSSS/P-39.1 applicability opinion and professional-secrecy review.
- [ ] EFVP approved for the clinical system, vendors and any outside-Québec transfer.
- [ ] Written processor agreements with no-training, retention/deletion, subprocessor and location terms verified (beyond the optional clickwrap art. 77 mandate for `pharmasoins.ca` hosted tools).
- [ ] Consent/purpose/minimization design reviewed by the responsible pharmacist and privacy officer.
- [ ] Written identity-verification & harm-restriction SOP for patient access/correction/portability requests approved by RPRP.
- [ ] Backup rotation schedule & legal-hold governance SOP approved (alongside implemented vault purge tools).
- [ ] Incident register, notification templates, on-call ownership and tabletop completed.
- [ ] Responsible pharmacist identified; service offering, fees/RAMQ eligibility and emergency routing validated.
- [ ] Clinical hosting, authentication, role isolation, session expiry, audit and key custody verified.
- [ ] Pharmacist inbox, notification failure handling, booking/cancellation and time-zone/DST behavior tested.
- [ ] Accessibility and French-language review at 1440/390/320 px, keyboard and screen-reader checks.
- [ ] Independent privacy/security review; no production clinical use until then.

## 15. What can be shown now

Fictional conversation with predefined choices, an optional bounded fictional narrative, simulated summary and simulated booking. No real patient information or request is accepted; typed demonstration text stays in page memory without storage, transmission or model processing. The offline synthetic workflow core tests encrypted persistence and atomic reservations without a production route or real calendar. Agent definitions, where installed, are development-only and cannot process real patient records or operate a clinical schedule.
