# Vendor and EFVP checklist — ready-to-sign template (Loi 25 / LRSSS)

Status: template for the pharmacy's privacy officer (RPRP) and counsel. Empty boxes mean **unresolved**.
A checked box is not legal approval and is not evidence that a contract or assessment exists. Complete
one copy per pharmacy, keep it with the pharmacy's privacy governance records, and review it at least
annually or whenever an integration, region or vendor changes.

This template reflects the code as of 2026-12-24: `functions/api/*`, `cloudflare/worker/*`,
`proxy/server.mjs`, `clinical/shared/*` and the local-first consultation app in `site/`. If a new integration is added,
update Section 2 **before** it is enabled for real patients.

## 1. Architecture and access control

### 1.1 Local-first by design

- [ ] Consultation notes, SOAP drafts and Bill 67 / PL 67 documentation are created and stored in the
      pharmacy's own local folder. There is **no central patient database**: the platform does not
      hold clinical dossiers, and no clinical record is uploaded to a central store.
- [ ] The optional relay fails closed. `functions/relay/v1/[[path]].js` returns
      `404 { ok: false, code: 'handoff-disabled', localFirst: true }` unless an operator explicitly sets
      `CONSULTATION_CLOUD_ENABLED=true` on a self-hosted private deployment.
- [ ] The app remains usable offline; cloud AI is optional and can be disabled entirely.

### 1.2 Access control: no central/cloud staff accounts (optional local nominative registry)

- [ ] Confirm there are **no central/cloud staff login accounts** in the local-first app: no central
      staff directory on `pharmasoins.ca`, no server-side password or clinical session store, and no
      cloud identity to phish. Access requires possession of the pharmacy workstation plus the local
      vault secret.
- [ ] Enable the **local nominative staff registry** inside **Paramètres → Dossier & sauvegardes**
      (stored exclusively inside the pharmacy's encrypted local folder, with per-user role, initials,
      OPQ permit number where applicable, and PBKDF2-SHA-256 local PIN, aligned with
      `docs/adoption-loi25-pharmacie.md` and `docs/registre-pst-art107-modele.md`) so every case read
      and write is attributed in the non-truncated local audit log.
- [ ] Each staff member uses their own operating-system account. Shared Windows sessions are not used
      for clinical work.
- [ ] The workstation locks automatically (target: 5 minutes or less) and is locked manually whenever
      the pharmacist walks away. Screen savers do not substitute for a lock.
- [ ] Full-disk encryption is enabled on the workstation (for example BitLocker) and the recovery key is
      held by the pharmacy, not by the platform.
- [ ] Local folder permissions (NTFS ACLs) are restricted to the pharmacy's clinical staff group. Other
      local users, guests, interns and remote-support tools do not have read access.

### 1.3 Vault encryption and password default

- [ ] The local vault is protected by a **team password by default** (radio option
      `vault-create-mode-password` is pre-selected in `site/tableau.html`).
- [ ] Records and backups are encrypted with **AES-256-GCM**. The vault master key is wrapped by a key
      derived from the team password with **PBKDF2-SHA-256, 600,000 iterations** (`clinical/shared/vault-crypto.mjs`);
      a separate recovery key wraps the same master key.
- [ ] The team password is not stored in the vault, in the repository, in a ticket, or in a shared
      password note. The recovery key is printed/stored offline in a sealed envelope or safe.
- [ ] Encrypted backups (`.psbackup.enc`) are tested by restoring onto a clean workstation; the backup
      passphrase is not stored beside the backup.
- [ ] If **passwordless direct open** is used, the pharmacy has signed a written justification (see
      Section 4) acknowledging that records are then protected only by OS folder permissions, and the
      folder is **never** placed in OneDrive, Dropbox, Google Drive or any other sync service.

### 1.4 Supporting controls

- [ ] No third-party analytics, session-replay or advertising scripts run inside the clinical app.
- [ ] Staff are trained not to type patient identifiers into free-text fields sent to AI, and to use the
      built-in two-layer identifier reduction (see Section 2, Proxy Montréal + CQL Canada & self-hosted rows).
- [ ] Access to `info@pharmasoins.ca` / `confidentialite@pharmasoins.ca` is limited to named individuals;
      neither mailbox is used for clinical content.

## 2. Complete vendor and data-flow matrix

Every runtime integration currently present in `functions/api` and `cloudflare/worker` is listed below.
Rows marked **not configured** must stay disabled until a separate assessment is signed.

| Integration (code reference) | Role | Jurisdiction / processing location | Personal information involved | Protection and retention | Contract / due diligence |
| --- | --- | --- | --- | --- | --- |
| **Local pharmacy folder** (`site/tableau.html`, `site/pharmacy-vault.js`, `clinical/shared/vault-crypto.mjs`) | Local-first consultation, SOAP and Bill 67 documentation | Québec — pharmacy's on-premise workstation / server | Full clinical dossiers, patient identifiers, notes | AES-256-GCM under a pharmacy-controlled vault key; team password (PBKDF2-SHA-256, 600k) wraps the key; encrypted backups. **Never uploaded to a central database.** Retention set by the pharmacy's recordkeeping schedule. | No vendor. Pharmacy owns the device, folder and keys. |
| **CQL Canada — Mode 1 (Public dénominalisé) & Mode 2 (BYOK direct)** (`proxy/server.mjs`, `clinical/shared/cql-provider.mjs`, `clinical/shared/byok-client.mjs`) | **Mode 1 :** référence publique dénominalisée via proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca`) avec bloqueur PII client synchrone (`pii-guard.mjs`). **Mode 2 (BYOK) :** navigateur → `https://direct.api.cql.ca/v1` directement avec la clé propre à la pharmacie (aucun transit `api.pharmasoins.ca`). | Montréal, QC (Mode 1 uniquement) → CQL direct non-Cloudflare (`direct.api.cql.ca/v1`, Colombie-Britannique, Canada) | Mode 1 : requêtes cliniques strictement dénominalisées (bloqueur client + réduction 2 couches). Mode 2 : contrat direct 2 parties Pharmacie ↔ CQL. | Modèles souverains épinglés uniquement : `Digby-Dart-1` et `DeepSeek-V4.1-Flash-1214` (`Muse-Glimmer-1.5-30B` retiré). ZDR, zéro entraînement, vérification `X-CQL-Serving-Region: CA-BC` & `X-CQL-Capacity-Class: cql-hardware`, fail-closed HTTP `503`, `prompt_cache_key` aléatoire 128 bits par clinique. | En Mode 2, la pharmacie demande son pack EFVP/DPA Loi 25 / LRSSS art. 77 et l’épinglage `sovereign_models` directement à `privacy@cql.ca`. |
| **Self-hosted OpenAI-compatible provider** (`clinical/shared/self-hosted-openai-provider.mjs`) | Optional local AI for pharmacies that require 100% zero cloud egress | Pharmacy infrastructure (Ollama, vLLM or llama.cpp); browser calls the local endpoint directly | De-identified clinical text only, same local reduction | No third party receives the prompt. Security, logging, backups and model choice are the pharmacy's responsibility. | No vendor transfer to Pharmasoins. Pharmacy's own Loi 25 / LRSSS assessment applies. |
| **Cloudflare** (Pages, Workers, D1, optional R2, QR relay, Turnstile; `cloudflare/worker/*`, `functions/api/remote-vault/*`) | App hosting, static site, encrypted QR intake relay, optional zero-knowledge encrypted vault mirror, abuse protection (`challenges.cloudflare.com/turnstile`) | Global network, primarily United States; account/zone configurable | Registration/contact metadata, routing metadata, operator review evidence, Turnstile abuse signals, logs. QR and optional remote-vault blobs are **ciphertext only** (P-256 + HKDF-SHA-256 + AES-256-GCM / PBKDF2), unreadable by Cloudflare. **No plaintext clinical record and no central patient DB.** | QR `public_inbox` blobs are deleted on retrieval or purged within **24 hours maximum**. No ciphertext, token, password or patient answer is intentionally logged; exact platform log retention is a vendor setting. | Cloudflare customer DPA: https://www.cloudflare.com/cloudflare-customer-dpa/. Confirm subprocessor list, plan and exact processing locations. |
| **Telnyx** (`functions/api/direct-link.js`, `functions/api/telnyx/fax-webhook.js`, `clinical/shared/byok-client.mjs`, `docs/telnyx-byok-relay/`) | **Désactivé sur le mode public hébergé** sauf `SELF_HOSTED_MODE=true`. **Mode 2 (BYOK) :** envoi direct navigateur → `api.telnyx.com/v2/messages` (ou relais privé de la pharmacie via `telnyxRelayUrl`) avec la clé Telnyx de la pharmacie. | United States / global carrier network (Data Locality Canada recommandée au repos pour CDR/MDR) | Numéro de téléphone et métadonnées de livraison. **Garde-fou zéro-PHI obligatoire :** message générique de lien uniquement (aucun médicament, diagnostic, NAM ou nom). | Webhook fax et route SMS hébergée fermés par défaut (`reason: 'self-hosted-only'`) tant que `SELF_HOSTED_MODE` ≠ `true`. Repli local sans serveur : Copier le SMS / QR / `sms:`. | Contrat direct 2 parties Pharmacie ↔ Telnyx LLC — DPA : https://telnyx.com/legal/data-processing-addendum. |
| **Resend** (`functions/api/email-receipt.js`, `functions/api/feedback.js`, `cloudflare/worker/consultation-email.mjs`, `cloudflare/worker/remote-vault-core.mjs`) | Transactional operational, verification-code, and product-feedback email | United States / global | Recipient email address, opaque link, remote-vault verification code, receipt metadata, or non-clinical website feedback (`pharmasoins.feedback.v1` with client + server PII blocker). **No clinical content.** | Used only for non-clinical operational/verification/feedback messages. **Resend is not HIPAA-compliant and must never carry SOAP notes, diagnoses, laboratory values or any clinical data.** | Resend DPA: https://resend.com/legal/dpa · Security / GDPR: https://resend.com/security/gdpr. Confirm current subprocessors. |
| **Google Places** (`functions/api/places/search.js`, `functions/api/places/detail.js`, `cloudflare/worker/consultation-places.mjs`) | Public pharmacy directory lookup | Global (Google) | **Zero patient data.** Public place names/addresses only. | Server-side API key; no clinical or patient payload. | Google Cloud/Google Maps terms; confirm key restrictions and quota. |
| **Stripe** (`functions/api/donate/checkout.js`) | Voluntary support payments (donations) | Global (Stripe) | **Zero patient data.** Donor payment data handled by Stripe. | Hosted Checkout / Payment Links; no card data touches Pharmasoins servers. | Stripe services agreement / DPA. Donations have no clinical effect and grant no access. |

Supporting infrastructure that does not receive patient data at runtime: GitHub (source hosting and CI;
no patient data in builds or logs) and Cloudflare Email Routing for `info@pharmasoins.ca`. Both remain
subject to repository and mailbox access review.

### 2.1 Pharmacy's own compliance binder (Zero-Intermediary Model)

- [ ] Pharmasoins is free, open-source software (**GNU GPLv3**, provided **AS-IS, NO WARRANTY**) and
      `pharmasoins.ca` does **not** act as a clinical data custodian or LRSSS art. 77 intermediary.
- [ ] Each pharmacy obtains and archives its own executed 2-party DPAs and vendor diligence records
      directly with the vendors it enables (e.g., CQL Canada `privacy@cql.ca` for Mode 2 BYOK, chosen
      SMS provider such as Pingram Canada / ClickSend / VoIP.ms / Telnyx, or local hosting provider)
      in a private pharmacy compliance binder outside GitHub.
- [ ] `confidentialite@pharmasoins.ca` is strictly for public-website privacy inquiries — never send
      clinical records or pharmacy vendor contracts to it.
- [ ] Do not invent, paraphrase or "renew" a vendor certification. Request the current report directly
      from the vendor and record its date and scope.

## 3. Risk and mitigation register

| # | Risk | Concrete technical mitigation | Procedural mitigation | Residual risk / owner |
| --- | --- | --- | --- | --- |
| a | **Indirect PII in free text before an AI call.** A pharmacist types a name, RAMQ number or unique detail into a narrative field that the regex pipeline does not recognize. | Two-layer local reduction: known-identifier separation (name, RAMQ, DOB, contact, address stay on device; age → 5-year band) followed by outbound regex/literal firewall (`clinical/shared/privacy-pipeline.mjs`). Show the scrubbed preview before sending. Vision disabled; attachments blocked by default. | Train staff to use structured identifier fields and to review the preview. Spot-audit prompts. Report misses and add patterns. Never paste a full chart or a referral letter into free text. | Names embedded in unusual prose may still escape. Owner: pharmacist on duty / RPRP. |
| b | **Unlocked workstation or cloud sync of a passwordless vault.** A shared PC is left open, or a "direct open" folder is synced to OneDrive/Dropbox/Google Drive, exposing plaintext copies and version history. | Team password is the default (AES-256-GCM + PBKDF2-SHA-256 600k). Auto-lock ≤ 5 min, BitLocker, per-user OS accounts, restricted NTFS ACLs. The app warns on direct-open creation and requires an explicit acknowledgement. | Written justification for any passwordless vault. Prohibit sync-tool installation on clinical workstations or block it by policy/MDM. Quarterly check that the vault folder is local-only. | A determined local admin or stolen unlocked device can still read an open vault. Owner: pharmacy owner / IT. |
| c | **Foreign legal access (e.g. US CLOUD Act) to data held by US-parented vendors.** Cloudflare, Telnyx, Resend and Oracle's US parent may be compelled to disclose data they hold, even when processed elsewhere. | Data minimization and local-first architecture: clinical dossiers never leave the pharmacy. QR relay holds only ciphertext for ≤ 24 h. Managed AI routes through Montréal (`ca-montreal-1`, zero payload persistence on disk) to Canadian sovereign **CQL Canada** (`direct.api.cql.ca/v1`, BC, ZDR, zero training, zero external web tools). Self-hosted AI keeps prompts on pharmacy infrastructure. | Review each vendor's DPA, government-request and transparency terms; record the legal entity and jurisdiction. Prefer the self-hosted provider where the pharmacy's risk tolerance requires zero external egress. Obtain counsel's view before real-patient activation. | Compelled disclosure of metadata or ciphertext remains possible; ciphertext is unreadable without pharmacy keys. Owner: RPRP + counsel. |
| d | **Outside-Québec inference in British Columbia (`direct.api.cql.ca`).** | Proxy runs in Montréal (`ca-montreal-1`, DNS-Only, no Cloudflare proxy) with zero disk payload persistence; inference hits `direct.api.cql.ca` (non-Cloudflare Canadian sovereign ZDR endpoint, zero external web tools). | Complete and sign a Law 25 art. 17 / LRSSS art. 78 outside-Québec EFVP and obtain signed DPA from `privacy@cql.ca` before real-patient clinical use, or use self-hosted local AI (`self-hosted-openai`) / offline mode. | Outside-Québec processing in BC occurs on managed AI unless local/offline mode is used. Owner: RPRP. |

## 4. RPRP sign-off

Complete one row per pharmacy. The signature confirms that this assessment was actually performed and
that the residual risks are accepted for this deployment; it does **not** certify any vendor.

| Field | Entry |
| --- | --- |
| Pharmacy legal name | |
| Address / installation site | |
| RPRP name | |
| RPRP title | |
| RPRP email | |
| Date of assessment | |
| Québec legal review status (completed / pending / not required — justify) | |
| Counsel or advisor (if any) | |
| Passwordless direct-open justification attached (yes / no / not used) | |
| AI mode selected (CQL Canada direct BYOK `browser → direct.api.cql.ca` / self-hosted local AI / disabled — never public demo proxy for real patients) | |
| Optional fax integration enabled (yes / no — separate EFVP attached) | |
| Residual risks accepted (Section 3) | |
| Next annual review date | |
| RPRP signature | |
| Pharmacy owner / director signature | |

By signing, the pharmacy confirms that it has read Sections 1–3, that the vendor contracts in Section 2
are executed and archived, and that staff have been trained on the controls above.

## 5. Processing inventory

- [ ] Confirm the legal operator/controller and the RPRP (name/title/contact).
- [ ] Confirm the purposes: public directory, pharmacy enrollment/review, encrypted relay, abuse
      protection, operational audit, pharmacist-assist AI.
- [ ] Confirm categories of personal information: registration contact/identity claims, optional coarse
      geolocation, representative/authority evidence, terms acceptance, routing metadata, operator
      review evidence, logs.
- [ ] Confirm no central clinical data, private key, staff password or clinical session (noting the
      ephemeral 24-hour zero-knowledge ciphertext drop box in D1 `remote_vault_blobs`
      `kind='public_inbox'`, deleted immediately upon ECDH-PoP retrieval by the pharmacy or purged at
      24 hours).
- [ ] Confirm retention per category, including backups, logs and CI/build artifacts. Today: undefined /
      platform setting unknown.
- [ ] Confirm the mailbox provider, access list and retention for `info@pharmasoins.ca` and
      `confidentialite@pharmasoins.ca`; neither is a clinical channel.

## 6. Loi 25 art. 17 — EFVP : transferts hors Québec des fournisseurs d’IA

Loi 25 (art. 17) exige que toute communication de renseignements personnels hors Québec soit
évaluée avant la communication, documentée, et que la sensibilité des données, la finalité, les
mesures de protection et le risque résiduel soient pris en compte. Les cases vides restent
**non résolues** ; ce tableau n’est ni une autorisation, ni une certification.

Architecture sans intermédiaire :
- **Mode 1 — Référence publique dénominalisée uniquement (`pharmasoins.ca`, zéro vrai patient) :** requêtes dénominalisées filtrées par pare-feu client PII via le proxy à **Montréal, QC (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only, zéro journalisation des contenus sur disque)** vers **CQL Canada (`https://direct.api.cql.ca/v1`, Colombie-Britannique, `Digby-Dart-1` / `DeepSeek-V4.1-Flash-1214`, ZDR)**. Ce mode ne doit **jamais** servir à des dossiers patients réels.
- **Mode 2 — Pharmacie directe (BYOK, pour dossiers patients réels) :** le navigateur appelle **directement** `https://direct.api.cql.ca/v1` avec la clé propre à la pharmacie (aucun transit par `api.pharmasoins.ca`), sous contrat direct à 2 parties `Pharmacie ↔ CQL` (`privacy@cql.ca`, épinglage `CA-BC` + `cql-hardware`, fail-closed HTTP `503`).

Deux couches de minimisation technique précèdent toute inférence (plus filtrage côté navigateur avant
`/api/ai/questions` via `/relay/v1/privacy-pipeline.js` ; dictée vocale navigateur désactivée) :
séparation locale des identifiants (nom, RAMQ, date de naissance, coordonnées et adresse restent sur
l’appareil ; l’âge est réduit à une bande de 5 ans) puis pare-feu de sortie par expressions régulières,
correspondance littérale et heuristique contextuelle. Cette minimisation technique ne constitue pas une
anonymisation juridique au sens de la Loi 25 ou de la LRSSS. L’analyse **vision (captures d’écran)
demeure désactivée** : les images ne sont pas nettoyées au-delà des métadonnées EXIF.

**Important (art. 17 Loi 25 / art. 78 LRSSS) :** comme l’inférence CQL s’exécute en **Colombie-Britannique
(hors Québec)**, la pharmacie complète sa propre EFVP et signe directement sa DPA auprès de
`privacy@cql.ca` avant toute utilisation avec de vrais patients (voir
[`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md)). Le recours à un serveur local
**auto-hébergé** (`self-hosted-openai` : Ollama, LM Studio, vLLM ou llama.cpp, appel direct avec `OLLAMA_ORIGINS=https://pharmasoins.ca`) ou la désactivation de l’IA externe évite tout traitement hors Québec ; en mode local ou auto-hébergé, la
pharmacie assume ses propres obligations Loi 25 / LRSSS (EFVP), y compris son registre local du
personnel (NIP PBKDF2), son journal d’audit non tronqué et son registre art. 265 LRSSS.

Modèles et guides complémentaires :
- [`docs/contrat-art77-modele.md`](contrat-art77-modele.md) (guide RPRP sans intermédiaire — aucun mandat art. 77 signé avec `pharmasoins.ca`)
- [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md) (EFVP art. 106 et transfert hors Québec art. 78 LRSSS)
- [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md) (registre PST art. 107 et journal art. 265 LRSSS)

| Fournisseur (`provider`) | Juridiction / traitement | Garantie ZDR (*zero data retention*) | Usage prévu | Vision | Risque résiduel documenté |
| --- | --- | --- | --- | --- | --- |
| `cql` Mode 2 BYOK (Navigateur → CQL Canada direct) | Canada — appel **direct du navigateur** vers la **Colombie-Britannique (`direct.api.cql.ca/v1`)**, **zéro transit `api.pharmasoins.ca`** *(Mode 1 démo publique uniquement via proxy Montréal `ca-montreal-1`)* | Politique **ZDR** CQL, zéro entraînement, aucun outil web externe, en-têtes `X-CQL-Serving-Region: CA-BC` & `X-CQL-Capacity-Class: cql-hardware` vérifiés | Texte pré-filtré (`Digby-Dart-1`, mode *Approfondi* `DeepSeek-V4.1-Flash-1214`) sous compte propre à la pharmacie | Désactivée par défaut | Noms non détectés en texte libre ; dépendance au maintien de la DPA directe `Pharmacie ↔ CQL` (`privacy@cql.ca`) et du garde-fou `direct.api.cql.ca` ; EFVP hors Québec requise pour la Colombie-Britannique |
| `self-hosted-openai` (optionnel) | Infrastructure de la pharmacie, aucun transfert à Pharmasoins | Sans objet : aucun tiers ne conserve les requêtes | Texte pré-filtré, appel direct du navigateur (Ollama / LM Studio / vLLM / llama.cpp) | Selon le modèle local ; sous responsabilité de la pharmacie | Sécurité, journalisation et sauvegardes locales ; obligations Loi 25 / LRSSS de la pharmacie |

Points à consigner pour chaque fournisseur avant activation :

- [ ] Base légale et finalité de la communication (assistance documentaire au pharmacien, jamais décision automatisée).
- [ ] Catégories transmises : uniquement du texte filtré par les deux couches de minimisation ; aucune image par défaut.
- [ ] Sensibilité, volume, fréquence et durée de conservation chez le fournisseur (ZDR et absence de journalisation sur le proxy `ca-montreal-1` + CQL ; local pour l’auto-hébergement).
- [ ] Mesures : minimisation, séparation locale des identifiants et bandes d’âge de 5 ans, pare-feu de sortie, TLS 1.3, garde-fou d’hôte `direct.api.cql.ca`, blocage des outils web externes, coupe-circuit budgétaire et secret serveur `CQL_API_KEY` (`/etc/pharmasoins/proxy.env`, `0640`).
- [ ] Risque résiduel : noms de personnes non détectés dans le texte libre ; métadonnées EXIF seules retirées des images.
- [ ] Mention explicite dans la politique de confidentialité (`PRIVACY.md` et `site/documents.html#confidentialite`, section 10).
- [ ] Décision, date, responsable et date de révision.

## 7. Security review inputs

- [ ] Threat model the public Worker, D1, Durable Objects, Pages service binding, GitHub Actions and
      operator token.
- [ ] Verify rate limits use only platform-authenticated client identity.
- [ ] Verify no secret/PHI in logs, URLs, build previews, PR/fork builds or error responses.
- [ ] Verify revocation/replacement races and D1/DO authority split.
- [ ] Verify expiry-before-read and one-time response consumption.
- [ ] Verify backup/restore and deletion limitations are documented, not overclaimed.
- [ ] Independent security/privacy/clinical review signed off.

## 8. Contract and professional questions

- [ ] Determine whether the service is a technology service only; do not claim it is a clinical service.
- [ ] Confirm pharmacy professional obligations, recordkeeping, identity verification and emergency
      routing.
- [ ] Confirm whether LRSSS or another regime applies and obtain counsel's opinion.
- [ ] Confirm mandatory-law carve-outs and the enforceability of the participation conditions.
- [ ] Confirm insurance, liability and the legal entity status (do not invent them).

## 9. Real-patient launch gate

All of the following must be true and recorded by the owner, not by a config boolean:

1. Legal operator/RPRP identified.
2. EFVP completed, including outside-Québec processing in British Columbia (`direct.api.cql.ca`) and CQL ZDR / zero-log proxy verification.
3. Processor contracts and locations recorded; DPAs archived privately.
4. LRSSS/professional opinion obtained.
5. Retention, backup and deletion schedule approved.
6. Access/correction/portability procedure and accountable owner in place.
7. Incident response and private register in place (`docs/incident-response.md`).
8. Independent security, privacy and clinical review complete.
9. Participation conditions validated by Québec counsel and versioned.
10. Explicit owner authorization to collect real patient data.

Until then: synthetic/demo only; `realPatientReady:false`. This template is a practical compliance aid,
not legal advice.
