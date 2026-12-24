# Data boundary and confidentiality statement

Status: code-inspected boundary for the current implementation. Not a Loi 25 / PIPEDA certification and
not legal advice. No real patient data was used.

## Runtime environment and clinical gate (2026-11-18, C1)

Every clinical-adjacent process resolves an explicit environment: `development | demonstration |
clinical`. The configured `environment` and `AIPHARM_ENV` must agree; an unknown value or a conflict
refuses startup. With neither set the safe nonclinical default is `demonstration`. `NODE_ENV=production`
is never read and never implies clinical authorization — it can only mean hosting a demonstration.

`clinical` is a valid enum member so intent is refused with a bounded error (`clinical-mode-disabled`).
This slice disables real-patient processing everywhere: the connector and relay refuse the label, a
directly constructed consultation service or HTTP mount refuses it, and the legacy collecte/test mount
refuses it at startup. A flag, an HTTPS origin, a key or an approval reference cannot promote a
deployment in this slice. Status responses now expose the environment and `authorization:
'nonclinical-only'`, with `clinicalEnabled`, `clinicalReady` and `realPatientData` all false.

## AI lock (2026-11-18, C1)

No environment variable activates an AI provider. The former implicit `DEEPSEEK_API_KEY` default was
removed from the assistant and the consultation service; a key in the process environment now has no
effect and produces zero external calls. The assistant runs the static question sequence unless an
explicit, validated opt-in object (provider plus a nonempty `approvedAssessmentRef`) is supplied, and
even then C1 refuses an external endpoint: only an injected in-process transport (tests) is accepted.
The reference is metadata, not legal or clinical approval.

## Central relay (aipharmagent.com or a fork's own relay)

| Data | Stored centrally? | Notes |
|---|---|---|
| Public directory: pharmacy name, address, city, postal code, telephone, timezone | Yes | Public matching metadata only; operator verification gates it |
| Connector public key + key id, publication time | Yes | Public key only; the private key never leaves the pharmacy |
| Connector id and secret / enrollment token | Hash only | Secrets are returned once and hashed at rest |
| Request/response bodies | Ciphertext, short-lived | AES-GCM envelopes; deleted on expiry or after one delivery |
| Patient name, date of birth, RAMQ, telephone, answers, notes, transcript, laboratories | **No** | Exist only in the pharmacy's local databases |
| Operation name, request id, timestamps, sizes | Yes | Unavoidable routing metadata |
| Staff session token, staff username, role | **No** | Exists only on the pharmacy server; the browser talks to the pharmacy origin directly over TLS and the relay never receives the cookie or a staff operation |
| Staff credentials (password, salted hash) | **No** | Verified and stored only on the pharmacy server. The relay has no account table, reset endpoint or session authority |
| Staff reset code / owner recovery credential | **No** | Pharmacy-local; reset codes and the recovery credential are stored as one-way hashes, shown once, and never accepted by the relay or an HTTP recovery route |
| Pharmacy registration claim: name, address, city, postal code, submitted phone, owner and representative names/role, optional contact/note | Yes, bounded | Public establishment/contact facts and a claim, not identity documents or patient data; no OTP is sent and phone control stays unverified until manual review |
| Optional registration geolocation | Yes, bounded | Latitude/longitude quantized to three decimals by the client and again by the server, accuracy rounded to the nearest metre, capture time; no third-party geolocation API; refusing or removing it has no effect on the claim |
| Operator review evidence: source URL, retrieval date, facility id, official name/address/phone, owner-status result, reviewer identity, callback date/reference | Yes, bounded | Point-in-time verification evidence for accountability; no raw copied registry documents, private identity papers or secrets |
| Aggregate counters | Not automatically | Only through an explicitly authorized local export; no public display |

The relay cannot read an envelope, open a pharmacy database, execute SQL or fetch a file. A compromised
relay can deny service, observe metadata and, if it also controls the delivered page code or substitutes
a key on first contact, attack confidentiality. Those limits are not solved by the envelope. Public
self-start trusts the platform directory for the pharmacy-key association by explicit owner decision
(2026-11-17); that is stated in the UI and is not independent key verification. Case-bound invitations,
preserved independent pins and key-bound tracking links keep their stronger anchors.

**Registration retention and privacy contact.** A numerical retention period for pharmacy registration
claims is not defined and no automatic purge is promised; that remains a launch blocker, not an
implemented policy. The public privacy contact is the project maintainer, identified without inventing a
personal name, professional designation or legal entity:

> Responsable de la protection des renseignements personnels — Projet Pharmasoins
> confidentialite@pharmasoins.ca

Pharmasoins is an independent, open-source, donation-supported project. It is not owned or operated by
any single pharmacy, and each pharmacy controls its own encrypted patient records locally. The formal
legal operator identity is still to be finalized. Donations do not imply charity or tax status, and
the GNU GPLv3 licence governs public open-source code.

A hosted synthetic demo of the staff application is served at `https://demo.aipharmagent.com`; browser
TLS ends at the Cloudflare edge and the edge→origin leg is the encrypted Cloudflare Tunnel. The app and
its SQLite records remain on the demonstration host, but this is disclosed as a hosted test, not
pharmacy-local custody. No real patient data is used.

Staff sign-in is **not** routed through this trust decision any more. The central page publishes the
pharmacy's exact HTTPS origin, and the browser connects directly to the pharmacy server, where the
credential is verified. That origin terminates TLS on the pharmacy side and keeps the usual web
security because it is internet-reachable through its tunnel.

## Pharmacy connector and local databases

- `consultation.sqlite`: authoritative account records, consultations, private layer, answers, notes,
  transcript, laboratories, reviews, calendar, follow-ups, notifications. Read by the owning patient
  account (if any) and the verified pharmacy staff only.
- `intake.sqlite`: transient public form drafts, hashed capabilities, durable submission receipts,
  tracking capabilities. No second editable clinical truth; a submitted case is copied into the
  authoritative database.
- `staff_*` tables: local password overrides (salted one-way hashes), role, disabled state, session
  epoch, hashed single-use reset codes and the hashed owner recovery credential. They are included in
  the pharmacy's encrypted backup (payload version 3) so a restore returns login authority without any
  central escrow.
- Staff sessions and CSRF values exist only in a signed, host-only cookie and the pharmacy's own
  account state; they are never written to the relay.
- Identity, enrollment credentials, session/backup keys: local protected files, never in a backup sent
  to the relay.
- Public tracking exposes status, pharmacy contact and a confirmed callback window only. It never
  exposes a name, answer, note, consultation id or staff identity.

## Accountless flow and identity

- No patient account is created for the public flow. The clinical case uses a disabled internal account
  row so the existing authorization model (owning account + tenant) continues to hold.
- A telephone number is a directory lookup key, never a credential. There is no RAMQ-based or
  name-based public recovery.
- The capability tokens are random 256-bit values stored as hashes, single scope, expiring and
  revocable; the form capability cannot read tracking and vice versa.
- A submission whose receipt was lost is held **in the patient's own tab session storage** (capability,
  exact reviewed payload, submission id and the pharmacy's public key) until it is reconciled or the tab
  closes. The final send is refused when that record cannot be written and read back; there is no
  localStorage or server-side fallback, and nothing else is stored. Autosave and case replacement are
  blocked while it exists so an ambiguous outage cannot create a second case; the record is cleared only
  after a confirmed receipt or an authoritative "not received" answer.

## Staff-visible fields

The authenticated, tenant-scoped staff worklist shows the patient name and a bounded single-line
description because the pharmacist must identify the request. Answers, notes, transcript and
laboratories remain in the authorized case view. The central relay and the patient tracking page never
receive those worklist fields.

## Retention and deletion

- Form capability: 15 minutes by default, explicit staff extension only, maximum configured bound.
- Abandoned forms: an editable case expires on its own `expires_at` even if nobody opens it again, and
  housekeeping removes it (with its capabilities) after the existing grace period measured from that
  deadline. Extensions move the deadline; a case with any receipt is reconciled under the receipt rules
  below instead of being treated as an abandoned draft.
- Submission receipts: the transient receipt holds the synthetic case id, the submission id, its
  canonical payload hash, state, consultation id and timestamps — **not the answers, name or
  telephone**; those live in the authoritative clinical record (and encrypted backups). A receipt
  written by an earlier build may still contain a private answer copy until the first cleanup past the
  configured retention replaces it with `{}`.
- During retention: while a case is still editable (and after submission until the configured
  deadline), the transient **case row** keeps a working copy of the answers (`public_answers`/
  `private_answers`) so the form can be reloaded; that is the only transient plaintext copy.
- Committed receipt retention: `receiptRetentionDays` (1–365, default 30, deployment configuration)
  applies to a normally submitted case too. Past it **every** transient answer copy is cleared — both
  case columns and any residual receipt payload — even if the case metadata is still kept for a valid
  tracking link. The transient case/capability/receipt are then deleted once no still-valid tracking
  link needs the case row; only that minimal status/locale/timestamp metadata remains until then.
  Receipts in `prepared`/`committing`/`failed` are never deleted, keep their answers and capability,
  and remain reconcilable (the clinical ledger is authoritative for the exact id/hash/case). This is
  a configured bound, not a production retention decision.
- Post-cleanup replay: the clinical row keeps its exact submission id, hash and origin. An exact replay
  is answered read-only from that ledger; a NULL-origin legacy row whose receipt proof was removed
  fails closed to manual pharmacy reconciliation. It is never called unsent and never duplicated.
- Tracking link: only while `trackingTtlMs` is explicitly configured; no hidden default. Its lifetime
  is independent of receipt retention, and the transient case row is kept while a valid link needs it.
- Submission identity: the same id and hash are stored with the clinical record and preserved exactly
  through the encrypted pharmacy-scope backup/restore (16–128 characters of `[A-Za-z0-9_-]`, 64-hex
  hash). A backup carrying a present value outside that contract is refused rather than silently
  nulled, because a dropped id would allow a duplicate clinical record.
- Abort/tombstone metadata: **none is written.** An unknown id allocates no durable row, so an
  unauthenticated caller cannot create unbounded retention. Any `intake_aborted` table left in a local
  database created by the rejected build is inert (no code reads or writes it) and its disposal is a
  manual operator decision, not an implemented retention policy.
- Authoritative clinical records: governed by the pharmacy's recordkeeping and privacy policy, not by
  this code. The repository does not invent a retention period for health records.
- Backups: encrypted snapshots are retained by the pharmacy's backup policy. The backup key is held by
  the pharmacy; losing it makes the snapshot unrecoverable.

## Analytics and usage counters

Local workflow measures never include patient identifiers, case payloads, IPs or free text. First-party aggregate counter pings (`site/usage-beacon.js` → `/api/usage/beacon`) send only strictly aggregate non-clinical workflow counters hashed one-way per pharmacy folder, are opt-outable (`ps_usage_telemetry_opt_out_v1` in Settings), and remain completely disabled whenever `kiosk.offlineOnly` is active. In standalone private deployments, authorized aggregate export omits patient/case ids, hashed identifiers, clinical descriptions, exact appointment times and raw event streams.

## Open prerequisites before real patient use

Legal controller/privacy officer, EFVP and processor agreements, retention/deletion procedures,
incident response, a qualified pharmacist review of the machine-draft locales, Windows hosting
verification, independent security review, LRSSS PST/TGV compliance assessment (`r. 1` / `r. 2` / `C.T. 212626`), and an explicit decision on tracking retention and relay operation. None of these is provided by passing tests.

## AI-facing consultation copy and client-side scrubbing (updated 2026-12-24)

Browser voice dictation (`SpeechRecognition`) is disabled across all patient and staff flows. Both `/formulaire` (`site/intake.js`) and assisted counter entry (`site/tableau.js`) run client-side identifier scrubbing (`stripIdentifiersForInference` / `scrubOutboundText` via `/relay/v1/privacy-pipeline.js`) before sending `motif` to `/api/ai/questions`. Managed AI routes through the Montréal, QC proxy (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only, zero disk payload logging) to **CQL Canada direct (`https://direct.api.cql.ca/v1`, British Columbia, `Digby-Dart-1` / *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR, zero training, zero external web tools)**; because inference runs in British Columbia outside Québec, a documented Law 25 s. 17 / LRSSS s. 78 EFVP and CQL DPA (`privacy@cql.ca`) apply unless browser-direct self-hosted inference (Ollama / vLLM / llama.cpp) or offline mode is used. `Copier (codes structurés pour IA)` builds a structural whitelist so free-text fields, notes, attachments and identifiers remain absent. Neither client-side scrubbing nor whitelist filtering constitutes legal anonymization under Law 25 or LRSSS; clinicians must still review free text before external inference. Emergency: **911** · **Info-Santé 811**.
