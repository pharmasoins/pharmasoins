# Lawful Source Entitlement Resolution — Pharmasoins / AI PharmAgent

Updated: 2026-11-23. **Operational engineering & rights-triage record only; not legal advice.**

This document records the live public licensing/copyright/robots checks, read-only inbox triage measurements, lawful entitlement pathways, and draft written authorization requests for Pharmasoins clinical reference ingestion.

## Hard Non-Negotiable Boundaries

- **No automatic exception switches**: Never implement or rely on `fairDealingGranted`, `wholeHostGranted`, or automatic fair-dealing switches (`scripts/rights-manifest.mjs`).
- **No access-control bypass**: HTTP `403`, Cloudflare Managed Challenge (`cf-mitigated: challenge`), and `robots.txt` refusals must never be bypassed or retried in a loop.
- **Separate tracks**:
  1. Technical **acquisition** from an authoritative host requires BOTH a verified entitlement basis (reviewed rights manifest or OGL-Canada dataset licence) AND `robots.txt` clearance (`acquireVerifiedOriginal`).
  2. Public **SWM reuse** (`aipharmagent` context graph) additionally requires exact source support, complete provenance, valid accounting, passed Bill 25 `INTAKE_PHI` screening, and automatic curation labeling (`"automatically curated; not human verified"`).
  3. **Clinical use** still requires pharmacist verification at the point of care.

---

## 1. Live Inbox Backlog & Disjoint Triage (Measured 2026-11-23)

Measured read-only (`metadataOnly: true`, `reviewOnly: true`, `acquisitionAuthorized: false`, `publicationEligible: false`) against `<private-inbox-dir>` on `<private-staging-host>` without modifying files or contacting publisher origins:

### 1.1 Legacy Backlog Inventory (`node scripts/curation-backlog.mjs`)
- `sourceFolders`: **265** (`validPrivateSources`: **265**, `integrityBlocked`: **0**)
- `currentProposals`: **265** (`emptyProposals`: **84**, `staleProposals`: **0**, `invalidProposals`: **0**)
- `rightsRecorded`: **22** (`14` `www.inesss.qc.ca` under `INESSS-noncommercial-attribution`, `8` `www.opq.org` under `OPQ-partial-reproduction`)
- `rightsUnresolved`: **243**
- `publicationRecorded`: **19** (`publishedWithoutAccounting`: **1**, `invalidPublicationRecords`: **0**)

### 1.2 Disjoint A1 Triage (`node scripts/curation-backlog.mjs --lawful-plan`)
Population of non-published receipt-verified `official-*` / `pl67-*` folders (`scanned`: **152**, `dispositionsSum === 152`):

| Disposition | Count | Host Breakdown | Operational Cause / Next Lawful Step |
| --- | ---: | --- | --- |
| `never-attempted` | **91** | `www.inesss.qc.ca` (**70**), `www.opq.org` (**21**) | Receipt-verified positive proposals whose document-contained grant notices were never checked because `curator-loop.mjs:87` and `foundation-loop.mjs:79` skip `resolve-source-reuse.mjs` when `item.idempotent === true`. Can be lawfully evaluated under A1/A3 once operator-reviewed manifests and bounded worker wiring are authorized. |
| `attention-proposal` | **34** | `www.opq.org` (**31**), `www.inesss.qc.ca` (**3**) | Valid receipt & host, but `empty-proposal` (`0` extracted candidates). Requires curation/prompt review, not rights expansion. |
| `blocked-acquisition-unresolved` | **13** | Crown/MSSS/LegisQuebec/Publications QC (**13**) | `unsupported-host`: Québec Crown hosts require prior written authorization before automated acquisition or SWM publication. |
| `blocked-accounting` | **12** | Legacy no-URL wrapper slugs (**12**) | `invalid-accounting`: Missing or non-uniform original hashes; must be repaired or re-intaken manually, never bypassed. |
| `blocked-integrity` | **1** | `www.inesss.qc.ca` (**1**) | `invalid-publication`: Fails `strictPublication` (`pharm:ClinicalCandidate` / `reuseAttribution` / receipt binding). |
| `rights-recorded-unverified` | **1** | `www.inesss.qc.ca` (**1**) | `publication-eligibility.json` recorded locally, pending full verification/accounting check. |

*(Raw filesystem directory census across all `602` inbox directories including already-published/legacy folders: `www.inesss.qc.ca` `252`, `www.opq.org` `100`, `msss.gouv.qc.ca` `16`, `www.publicationsduquebec.gouv.qc.ca` `7`, `www.legisquebec.gouv.qc.ca` `6`, `publications.msss.gouv.qc.ca` `3`, legacy wrapper without top-level `sourceDocument.@id` `218`.)*

---

## 2. Source-Family Entitlement Matrix (Verified 2026-11-23)

| Source Family / Host | Live `robots.txt` & Policy Endpoints (2026-11-23) | Legal & Licence Basis | Resolution Status | Required Next Step |
| --- | --- | --- | --- | --- |
| **Health Canada DPD** (`health-products.canada.ca`) | `robots.txt` -> HTTP **404**; Open Gov Portal dataset `bf55e42a-63cb-4556-bfd8-44f26e5a36fe`; OGL-Canada (`https://open.canada.ca/en/open-government-licence-canada`) -> HTTP **200** | **Open Government Licence – Canada v2.0** (worldwide, royalty-free, perpetual, non-exclusive, including commercial use). Mandatory attribution (*"Contains information licensed under the Open Government Licence – Canada."*), non-endorsement, excludes personal info, official symbols, and third-party IP (e.g. sponsor product monographs). | **Resolved at licence level** (`DPD_LICENCE_MANIFEST` in `scripts/health-canada-dpd.mjs`, `recheckAfter: 2027-05-22`, contract in `kg/schema/product-metadata.schema.json`). | Operator-authorized wiring/handoff to run `pharm:ProductMetadata` ingestion separately from clinical claim extraction. |
| **INESSS** (`www.inesss.qc.ca`) | `robots.txt` -> HTTP **200** (`Disallow: /*tx_solr%5Bfilter%5D` only); `https://www.inesss.qc.ca/droits-dauteur.html` -> HTTP **200** | Since **2022-11-15**, INESSS manages its own copyright centrally via **DAIS** (`droitdauteur@inesss.qc.ca`). General document notices allow total/partial reproduction for **non-commercial, educational, or research purposes** with mandatory attribution (excluding third-party photos/figures/quotes). Modification or **commercial use** requires prior written DAIS authorization. | **Partially resolved (non-commercial notice path)**; **70** `never-attempted` inbox folders already carry INESSS positive proposals awaiting A1/A3 evaluation; blanket/commercial SaaS use requires written DAIS licence. | 1) Evaluate the 70 `never-attempted` INESSS items against exact document-contained grants under A3 manifests (`noncommercialScope: true`). 2) Send **Draft Request A** to `droitdauteur@inesss.qc.ca` for explicit automated indexing/RAG & any commercial scope. |
| **OPQ** (`www.opq.org`) | `robots.txt` -> HTTP **200** (disallows only `/wp-admin/`, WooCommerce logs/uploads/cart); `https://www.opq.org/politique-de-confidentialite/` -> HTTP **200** | OPQ retains exclusive IP on site and publications. Many OPQ PDFs include the explicit grant `"La reproduction partielle de ce document est autorisée à condition d’en mentionner la source."` (`OPQ-partial-reproduction`). Integral reproduction, adaptation, or **commercial use** without that notice (or beyond partial excerpts) requires written permission. | **Partially resolved (exact partial-reproduction notice path)**; `8` folders permitted, **21** `never-attempted` folders unchecked; blanket/commercial/automated-ingestion clarity requires written OPQ authorization. | 1) Evaluate the 21 `never-attempted` OPQ items via exact document-contained notice verification. 2) Send **Draft Request B** to OPQ Direction des communications / affaires juridiques. |
| **Québec Crown / LégisQuébec / Publications du Québec / MSSS** (`www.legisquebec.gouv.qc.ca`, `www.publicationsduquebec.gouv.qc.ca`, `msss.gouv.qc.ca`, `publications.msss.gouv.qc.ca`) | `www.quebec.ca/droit-auteur` -> HTTP **200**; `www.quebec.ca/droit-auteur/demande-autorisation` -> HTTP **200**; `legisquebec.gouv.qc.ca/robots.txt` -> HTTP **403**; `publicationsduquebec.gouv.qc.ca/robots.txt` -> HTTP **200**; `msss.gouv.qc.ca/robots.txt` -> HTTP **200**; `publications.msss.gouv.qc.ca/robots.txt` -> HTTP **404** | Québec Government Crown copyright applies: *"Il est interdit de reproduire, télécharger, stocker, traduire, adapter, publier ou représenter en public les contenus du gouvernement du Québec sans autorisation préalable."* Statutory exceptions and Crown permissions are handled through Publications du Québec / MCC (`droitdauteur@mcc.gouv.qc.ca`, ~15 business days) and individual ministries/agencies (e.g. MSSS under the 2022-11-15 M/O norms). | **Unresolved — prior written authorization legally required** (`13` inbox items blocked cleanly). Never scrape or bypass `legisquebec` 403. | Submit **Draft Request C** via `quebec.ca/droit-auteur/demande-autorisation` (or `droitdauteur@mcc.gouv.qc.ca`) + obtain counsel review on statutory/official law text reproduction. |
| **RAMQ** (`www.ramq.gouv.qc.ca`) | Cloudflare Managed Challenge -> HTTP **403** (`cf-mitigated: challenge`) | Québec Crown / agency copyright + active bot-protection access control. | **Blocked** (never bypass 403 challenge or scrape). | Manual lawful document acquisition + formal written authorization from RAMQ / Publications du Québec before reuse. |

---

## 3. Private Rights-Manifest Workflow (Phase A3)

Until blanket institutional licences are returned in writing:
1. Keep private manifest drafts strictly **outside** `inbox/` (for example `data/rights-manifests/<publicSourceId>.rights-manifest.json`), using `scripts/entitlement-report.mjs --manifest-template` as a fail-closed skeleton and writing via `writePrivateRightsManifest` (`scripts/rights-manifest.mjs`).
2. `validateRightsManifest` enforces:
   - Supported host (`www.inesss.qc.ca` or `www.opq.org`), HTTPS canonical URL, matching `originalSha256`, publisher-bound `licensingUrl` and `conditionsUrl`, `grantEvidenceLocator`, `grantEvidenceHash`, valid timestamps (`reviewedAt <= now < recheckAt, expiresAt`), empty `unresolvedRestrictions` before permitting acquisition/reuse, `noncommercialScope: true` for `INESSS-noncommercial-attribution`, and non-placeholder human `reviewerProvenance` (`kind: 'human-reviewed'`).
3. Never populate `reviewerProvenance`, `acquisitionPermitted: true`, or `reusePermitted: true` programmatically. Only an authorized human operator/counsel sets them after verifying the exact grant or written permission letter.

---

## 4. Draft Written Authorization Requests (For Operator / Counsel Review & Transmission)

> [!IMPORTANT]
> The templates below are **drafts for operator review and submission**. Do not commit personal phone numbers, residential addresses, API keys, or billing credentials to Git. Fill bracketed `[À COMPLÉTER]` fields outside version control before sending.

### Draft A — INESSS (DAIS — `droitdauteur@inesss.qc.ca`)

- **Destinataire** : Direction des affaires institutionnelles et stratégiques (DAIS), Institut national d'excellence en santé et en services sociaux (`droitdauteur@inesss.qc.ca`)
- **Objet** : Demande d'autorisation de droit d'auteur — Référencement clinique non commercial avec attribution et lien vers la source (Projet Pharmasoins / AI PharmAgent)

```text
Bonjour,

Dans le cadre du projet Pharmasoins (https://pharmasoins.ca), nous développons un outil d'aide à la décision au point de service destiné aux pharmaciens du Québec afin de faciliter la consultation des guides d'usage optimal, protocoles médicaux nationaux (PMN) et outils cliniques publiés par l'INESSS, avec mention systématique de la source et hyperlien vers le document officiel original.

Nous notons que vos avis d'utilisation autorisent déjà la reproduction totale ou partielle à des fins non commerciales, éducatives ou de recherche avec mention de la source, et que toute utilisation commerciale, modification ou demande de licence relève de la DAIS depuis les normes du 15 novembre 2022.

Nous souhaitons obtenir une confirmation écrite / licence précisant les conditions applicables à :
1. L'indexation automatisée et bornée (extraits textuels courts fidèles sans altération ni figures tierces) des documents publics de https://www.inesss.qc.ca à des fins de repérage par des professionnels de la santé;
2. L'affichage en lecture seule des extraits sourcés avec mention « Institut national d'excellence en santé et en services sociaux (INESSS) », URL canonique, date d'extraction et avis « automatically curated; not human verified » (vérification requise par le pharmacien au moment de l'utilisation);
3. Les conditions éventuelles si le service comporte un volet commercial ou d'abonnement pour les pharmacies communautaires.

Documents visés : Guides d'usage optimal (GUO), Protocoles médicaux nationaux (PMN) et outils cliniques publics diffusés sur www.inesss.qc.ca (exclusion explicite des images, figures et contenus appartenant à des tiers).
Date souhaitée de mise en œuvre : [À COMPLÉTER]
Responsable / Organisation à contacter : [NOM, ORGANISATION, COURRIEL info@pharmasoins.ca, ADRESSE PROFESSIONNELLE]

Merci de nous indiquer la marche à suivre, les conditions ou les frais applicables, le cas échéant.

Cordialement,
[NOM COMPLET / TITRE]
Projet Pharmasoins — info@pharmasoins.ca
```

---

### Draft B — Ordre des pharmaciens du Québec (OPQ)

- **Destinataire** : Direction des communications / Affaires juridiques, Ordre des pharmaciens du Québec (`opq.org`)
- **Objet** : Demande d'autorisation de reproduction partielle et d'indexation structurée de guides et normes d'exercice (Projet Pharmasoins)

```text
Bonjour,

Dans le cadre du projet Pharmasoins (https://pharmasoins.ca), outil d'aide à la décision destiné aux pharmaciens du Québec (vérification de l'admissibilité clinique, plan de traitement et repérage réglementaire au point de service), nous souhaitons confirmer par écrit l'étendue des droits de reproduction applicables aux publications publiques de l'Ordre des pharmaciens du Québec (https://www.opq.org).

Plusieurs guides d'exercice et normes de l'OPQ portent la mention « La reproduction partielle de ce document est autorisée à condition d'en mentionner la source. » Nous souhaitons solliciter une autorisation écrite claire couvrant :
1. La conservation privée (non rediffusée intégralement) de documents PDF publics aux fins de vérification d'intégrité et d'exactitude des citations;
2. L'extraction structurée d'extraits courts fidèles (sans altération ni réécriture du texte normatif et sans reproduction des logos/marques de l'OPQ) avec attribution explicite « Ordre des pharmaciens du Québec » et lien direct vers le document officiel;
3. L'usage professionnel / commercial potentiel au sein d'un logiciel utilisé en pharmacie communautaire, sous réserve de la vérification humaine par le pharmacien au moment de l'acte.

Documents visés : Guides d'exercice, normes de pratique, bulletins d'informations professionnelles et foires aux questions publics relatifs aux activités professionnelles (dont la Loi 67) publiés sur www.opq.org.
Demandeur : [NOM, ORGANISATION, info@pharmasoins.ca, ADRESSE PROFESSIONNELLE]

Nous demeurons disponibles pour préciser le périmètre technique (aucune donnée patient dans la base de connaissances; accès en lecture seule sur extraits sourcés).

Cordialement,
[NOM COMPLET / TITRE]
Projet Pharmasoins — info@pharmasoins.ca
```

---

### Draft C — Gouvernement du Québec (Publications du Québec / MCC / MSSS / RAMQ)

- **Guichet officiel** : `https://www.quebec.ca/droit-auteur/demande-autorisation` et `droitdauteur@mcc.gouv.qc.ca` (délai indicatif : 15 jours ouvrables), ainsi que les répondants droits d'auteur de la RAMQ et du MSSS le cas échéant.
- **Note importante** : `www.legisquebec.gouv.qc.ca` et `www.ramq.gouv.qc.ca` retournent `HTTP 403` sur requêtes automatisées — aucune collecte automatisée n'est effectuée sur ces hôtes.

```text
Champs à préparer pour le formulaire Québec.ca (/droit-auteur/demande-autorisation) :
- Demandeur : [Prénom, Nom, Organisation, info@pharmasoins.ca, Adresse de facturation]
- Date d'utilisation souhaitée : [À COMPLÉTER]
- Sources gouvernementales visées :
  1. Loi sur la pharmacie (RLRQ, c. P-10), Code des professions (RLRQ, c. C-26), Règlement sur certaines activités professionnelles qui peuvent être exercées par un pharmacien (RLRQ, c. P-10, r. 3.2), Règlement sur les activités de formation des pharmaciens (P-10, r. 7), Règlement sur les normes de délivrance (P-10, r. 23), et Loi 67 (L.Q. 2024, c. 31) sur LégisQuébec (https://www.legisquebec.gouv.qc.ca);
  2. Répertoire des programmes / guides de facturation et listes de médicaments de la Régie de l'assurance maladie du Québec (RAMQ, https://www.ramq.gouv.qc.ca) acquis manuellement et légalement;
  3. Publications et protocoles du ministère de la Santé et des Services sociaux (MSSS, https://msss.gouv.qc.ca et https://publications.msss.gouv.qc.ca).
- Utilisation prévue :
  Téléchargement manuel, indexation interne privée et restitution de courts extraits textuels fidèles (sans altération ni reproduction intégrale d'ouvrages commerciaux) avec référence légale exacte et hyperlien vers la source officielle, dans un outil d'aide à la décision destiné aux pharmaciens québécois (utilisation potentiellement commerciale en pharmacie communautaire; vérification requise par le pharmacien; aucune donnée de patient stockée dans le graphe documentaire).
- Nombre d'exemplaires / portée : Accès numérique en ligne (base de connaissances partagée en lecture seule avec attribution obligatoire et avertissement non humainement vérifié).
```
