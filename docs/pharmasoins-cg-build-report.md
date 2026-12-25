# Pharmasoins Clean-Room Context Graph & Protocol Build Report

> **Clinical & Legal Restraint Notice:** All 55 authored protocols in `protocols/conditions/` and in the `pharmasoins` DKG Shared Working Memory (SWM) carry `verificationStatus: "community-proposed"` and `curationLabel: "automatically curated; not human verified"`. Neither compilation nor publication constitutes automated clinical validation, Law 25 certification, or RAMQ billing adjudication. Every protocol preserves explicit **911** emergency routing and **Info-Santé 811** notices, and every clinical decision must be verified at the point of care by a licensed Quebec pharmacist against official primary authorities (OPQ, INESSS, MSSS/INSPQ, Santé Canada, RAMQ).

---

## 1. Executive Summary & Live Infrastructure State

- **Context Graph ID:** `0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins` (public SWM, clean-room ontology namespace `https://pharmasoins.ca/ontology#`; MCP `graph_info` `contextGraphId: "pharmasoins"`).
- **Blue/Green Production Cutover & Wave 2–3 Readiness (`https://pharmasoins.ca/mcp`):** Cut over `server.mjs` (`pharmasoins` v0.3.0 with `search_protocols` pagination `limit <= 100` and `offset`), `scripts/dkg.mjs`, `pharmasoins-graph.mjs`, `query-guard.mjs`, `scripts/readiness.mjs`, `site/agent.html`, `site/llms.txt`, `docs/mcp-ai-harnesses.md`, and `docs/examples/mcp/generic-streamable-http.json` to `pharmasoins` as primary context graph while retaining `legacyArchiveContextGraphId: "aipharmagent"` as a read-only archive. Deployed updated runtime files to the production node (`aipharmagent-mcp.service` active); updated `site/agent.html` and `site/llms.txt` will go live on Cloudflare Pages when this branch is pushed/merged.
- **Primary Citation URL Audit & Clean-Replace Republish (`scripts/verify-citation-urls.mjs`):** Audited all `201` unique protocol and catalog reference URLs, repaired `14` stale/404 URLs across `13` protocol JSONs and `1` catalog entry to verified live primary sources (`0` HTTP `404`/`410` remaining), and clean-replaced the `14` updated KAs (`7,117` triples) into live `pharmasoins` DKG SWM with `0` duplicate `ps:protocolSha256` hashes.
- **Clean-Replace DKG Lifecycle Fix (`scripts/compile-protocols-to-dkg.mjs`):** Updated `pushCompiledAssetsOverSsh()` to detect multi-hash or drifted `ps:protocolSha256` entries via `Map<string, Set<string>>` and execute the DKG v10 clean-replace sequence (`dkg ka pull-from --layer swm --on-conflict replace` → `dkg ka discard` → `dkg ka create --share`), eliminating duplicate SWM triples across updated protocols.
- **Legacy `aipharmagent` Writers Isolated (`DKG edge host`):** Confirmed via systemd status that all four automated writer timers (`aipharmagent-curator.timer`, `aipharmagent-ingest.timer`, `aipharmagent-topics.timer`, `aipharmagent-check.timer`) remain `disabled` and `inactive`, while live runtime services (`dkg.service`, `aipharmagent-mcp.service`, `pharmasoins-mcp-tunnel.service`) remain `active`.
- **Santé Canada DPD Enrichment (`scripts/build-dpd-for-protocols.mjs`):** Added bidirectional FR/EN `INN_SYNONYM_GROUPS`, salt/dosage stopword filtering, non-drug advisory exclusions, human-only scope enforcement, and marketed product preference under **Open Government Licence – Canada (Version 2.0)**. Fetched **160 human DPD products** (`60` seed + `100` extra, `0` seed errors, `rateLimitedAborted: false`), matching **187 / 210** protocol `medicationInn` entries (`23` unmatched entries are primarily non-DIN NHPs, devices, barrier pastes, oral rehydration salts, and supportive/behavioral items).

---

## 2. Live `pharmasoins` SWM Graph Metrics (Verified SPARQL Counts)

Queried directly from `0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins` (`--include-shared-memory`) across `/_shared_memory/` named graphs:

| Metric | Live SWM Count |
|---|---:|
| SWM Named Asset Graphs | **58** (`55` protocols + `1` ontology header + `1` references catalog + `1` DPD products) |
| Total RDF Triples (SWM) | **31,653** |
| Total Distinct Subjects (SWM) | **3,826** |
| Duplicate / Drifted `ps:protocolSha256` Hashes | **0** |
| Distinct Linked `ps:matchesMedicationInn` Values | **187** |

### Breakdown by `rdf:type`

| RDF Class (`https://pharmasoins.ca/ontology#...`) | Distinct Subjects |
|---|---:|
| `IntakeQuestion` | 645 |
| `RedFlagRule` | 463 |
| `DecisionNode` | 448 |
| `TherapeuticRegimen` | 287 |
| `CalculatorItem` | 229 |
| `PrimaryCitation` | 229 |
| `ChecklistItem` | 182 |
| `LegalExclusion` | 169 |
| `ProductMetadata` (Health Canada DPD, OGL-Canada v2.0) | 160 |
| `Prerequisite` | 124 |
| `NonPharmacologicMeasure` | 121 |
| `FollowUpMilestone` | 116 |
| `ActionTemplate` | 111 |
| `ReferenceCatalogEntry` | 110 |
| `DocumentationRequirement` | 108 |
| `CalculatorBand` | 98 |
| `ExternalCatalogLink` | 79 |
| `RegulatoryEligibility` | 55 |
| `ClinicalProtocol` | 55 |
| `ClinicalCalculator` | 36 |
| `OntologyHeader` | 1 |

---

## 3. Clean-Room, Schema & Verification Gate Results

| Check / Suite | Scope | Result |
|---|---|---|
| `node scripts/validate-protocols.mjs` | All `56` condition files (`55` v2 protocols + `1` v1 starter template) & `5` RAMQ codes | **PASS** (`ok: true`, `errors: []`) |
| `node scripts/audit-protocols.mjs --summary` (against private ABCPQ corpus) | `56` condition files vs `46` private corpus documents (8-word shingle overlap, forbidden host/boilerplate guard, `urgent-911` routing check) | **PASS** (`56/56` passed, `0` failures, `0` warnings) |
| Localized string & empty-default scan (`55` v2 protocols) | All FR/EN strings `<= 480` chars; empty `{}` answers never emit `initiate-therapy` or `adjust-therapy` | **PASS** (`flags: 0`, `maxOverall: 474`) |
| `npm run check` | Repository syntax check (`scripts/check.mjs`) | **PASS** (`205` files OK) |
| `node scripts/build-pages.mjs` | Static Cloudflare Pages bundle build | **PASS** (`82` entries written to `dist/`) |
| `node scripts/verify-citation-urls.mjs --json` | Live HTTP liveness audit of all unique protocol & catalog URLs (`201` total) | **PASS** (**`0` broken `404`/`410`**; direct HTTP `2xx-3xx` plus publisher WAF `403`/filtered) |
| `node scripts/signoff-protocol.mjs --status` | Sign-off tracker status across Waves 1, 2, 3A (`PL31`), 3B (`PL41`) | **PASS** (`total: 55`, `verified: 0`, `pending: 55`) |
| `git diff --check` | Trailing whitespace & conflict markers | **PASS** (exit `0`) |
| Targeted portable suites (**39 suites**) | Batch 1 (`14` suites: mcp, mcp-examples, site, site-comment, readiness, guard, compile-protocols-to-dkg, protocols, **protocols-waves**, pages-build, catalog, evidence, ai-clinical, dashboard-overhaul), Batch 2 (`12` suites: PL 67/RAMQ claimability & decision-tree suites, health-canada-dpd, product-metadata-contract, references-catalog, owner-mcp, pharmacy-vault, pharmacy-graph, clinical-metrics, pl67-worksheet, public-ux, uri-boundary), Batch 3 (`13` suites: dkg-compat, ramq, status, landing-i18n, don-checkout, faq-cookies, production-copy, redesign-copy, rights-manifest, document-partitions, pl67-decision-trees, places-autocomplete, remote-vault) | **PASS** (all **39** portable suites passing, `0` failures, `0` skipped — including exhaustive 55-protocol wave counts, `448` decision-tree branches, `36` calculators, and `urgent-911` routing checks in `test/protocols-waves.test.mjs`) |
| Full `npm run test:ci` on Windows workstation | Targets `ubuntu-latest` per `.github/workflows/ci.yml` | **Not runnable natively on Windows** (`owner-lock`, `privacy-attention`, curator/collect/promote/publish suites fail with `spawn /usr/bin/flock ENOENT`; `connector-win-security.test.mjs` fails due to permissive `%TEMP%` parent ACLs; `relay-e2e.test.mjs` stalled after 5 min). Must run on `ubuntu-latest` CI alongside `test/*-browser.mjs` Playwright checks before merge. |

---

## 4. Complete 55-Condition Coverage Matrix & Pharmacist Clinical Sign-Off Queue

Every authored protocol below has passed schema validation, clean-room provenance verification, independent clinical/monograph audit, and live DKG SWM compilation. Check off `[x]` only after a licensed Quebec pharmacist verifies clinical applicability and primary citations and flips `verificationStatus` from `community-proposed` to `pharmacist-verified`.

### Wave 1 — Bill 67 (`PL 67`, 10 Conditions)

| Sign-Off | Protocol ID | Title (FR) | Framework | Questions | Red Flags | Calculators | Decision Nodes | Regimens | Citations | Status |
| :---: |---|---|---:|---:|---:|---:|---:|---:|---:|---|
| [ ] | `pl67-conjonctivite-bacterienne` | Conjonctivite bactérienne aiguë (PL 67) | `PL67` | 8 | 6 | 0 | 5 | 5 | 5 | `community-proposed` |
| [ ] | `pl67-douleur-legere-a-moderee` | Douleur aiguë légère à modérée (PL 67) | `PL67` | 17 | 12 | 1 | 12 | 8 | 5 | `community-proposed` |
| [ ] | `pl67-dysfonction-erectile` | Dysfonction érectile (PL 67) | `PL67` | 16 | 9 | 1 | 7 | 4 | 5 | `community-proposed` |
| [ ] | `pl67-impetigo` | Impétigo cutané aigu (PL 67) | `PL67` | 10 | 8 | 1 | 5 | 5 | 5 | `community-proposed` |
| [ ] | `pl67-morsures-cutanees` | Morsures cutanées (chien et chat) — antibioprophylaxie et triage (PL 67) | `PL67` | 15 | 11 | 1 | 4 | 5 | 8 | `community-proposed` |
| [ ] | `pl67-onychomycose` | Onychomycose — dermatophytose unguéale (PL 67) | `PL67` | 12 | 8 | 1 | 6 | 5 | 5 | `community-proposed` |
| [ ] | `pl67-pharyngite-streptocoque` | Pharyngite aiguë à streptocoque du groupe A (PL 67) | `PL67` | 16 | 6 | 1 | 6 | 8 | 5 | `community-proposed` |
| [ ] | `pl67-prophylaxie-pre-exposition-vih` | Prophylaxie préexposition au VIH — PrEP (PL 67) | `PL67` | 11 | 9 | 0 | 6 | 4 | 7 | `community-proposed` |
| [ ] | `pl67-sinusite-bacterienne-aigue` | Rhinosinusite bactérienne aiguë (PL 67) | `PL67` | 17 | 9 | 1 | 7 | 6 | 6 | `community-proposed` |
| [ ] | `pl67-vaginose-bacterienne` | Vaginose bactérienne (PL 67) | `PL67` | 14 | 13 | 0 | 5 | 6 | 4 | `community-proposed` |

### Wave 2 — Chronic-Care Adjustment (`chronic-adjustment`, 9 Conditions)

| Sign-Off | Protocol ID | Title (FR) | Framework | Questions | Red Flags | Calculators | Decision Nodes | Regimens | Citations | Status |
| :---: |---|---|---:|---:|---:|---:|---:|---:|---:|---|
| [ ] | `chronic-anticoagulotherapie` | Suivi et ajustement de l’anticoagulothérapie orale (Warfarine et AOD) | `chronic-adjustment` | 24 | 10 | 2 | 13 | 5 | 5 | `community-proposed` |
| [ ] | `chronic-asthme` | Ajustement thérapeutique de l’asthme chronique | `chronic-adjustment` | 16 | 8 | 1 | 11 | 6 | 4 | `community-proposed` |
| [ ] | `chronic-diabete-type-2` | Diabète de type 2 — Ajustement et sécurité pharmacothérapeutique | `chronic-adjustment` | 15 | 10 | 1 | 15 | 8 | 4 | `community-proposed` |
| [ ] | `chronic-dyslipidemie` | Dyslipidémie — Ajustement des hypolipémiants et risque cardiovasculaire | `chronic-adjustment` | 13 | 7 | 1 | 12 | 6 | 4 | `community-proposed` |
| [ ] | `chronic-hypertension-arterielle` | Hypertension artérielle — Ajustement et suivi thérapeutique | `chronic-adjustment` | 14 | 10 | 1 | 12 | 8 | 4 | `community-proposed` |
| [ ] | `chronic-hypothyroidie` | Suivi et ajustement de l’hypothyroïdie chronique | `chronic-adjustment` | 10 | 6 | 0 | 14 | 4 | 5 | `community-proposed` |
| [ ] | `chronic-migraine` | Suivi et ajustement de la migraine chronique et épisodique | `chronic-adjustment` | 11 | 7 | 0 | 8 | 7 | 3 | `community-proposed` |
| [ ] | `chronic-mpoc` | Ajustement thérapeutique de la MPOC stable | `chronic-adjustment` | 14 | 8 | 2 | 12 | 5 | 5 | `community-proposed` |
| [ ] | `chronic-tdah` | Ajustement et suivi du traitement du TDAH | `chronic-adjustment` | 15 | 14 | 0 | 11 | 5 | 5 | `community-proposed` |

### Wave 3 — Legacy `PL 41` / `PL 31` Reconciled to 2026 `PL 67` (`Décrets 1340-2026 & 1341-2026`, 36 Conditions)

| Sign-Off | Protocol ID | Title (FR) | Framework | Questions | Red Flags | Calculators | Decision Nodes | Regimens | Citations | Status |
| :---: |---|---|---:|---:|---:|---:|---:|---:|---:|---|
| [ ] | `pl31-gonorrhee-chlamydia` | Infection à Chlamydia trachomatis ou Neisseria gonorrhoeae — TAP (PL 31 / PL 67) | `PL31` | 10 | 9 | 0 | 13 | 4 | 4 | `community-proposed` |
| [ ] | `pl31-influenza-prophylaxie-contacts` | Influenza — Prophylaxie post-exposition des contacts (PL 31 / PL 67) | `PL31` | 10 | 5 | 1 | 6 | 5 | 3 | `community-proposed` |
| [ ] | `pl31-influenza-traitement-risque` | Influenza — Traitement antiviral des patients à risque (PL 31 / PL 67) | `PL31` | 12 | 10 | 1 | 11 | 7 | 3 | `community-proposed` |
| [ ] | `pl31-maladie-lyme-prophylaxie` | Maladie de Lyme — Prophylaxie post-exposition (PL 31 / PL 67) | `PL31` | 11 | 5 | 1 | 7 | 3 | 4 | `community-proposed` |
| [ ] | `pl31-nausees-vomissements` | Nausées et vomissements (hors grossesse) (PL 31 / PL 67) | `PL31` | 13 | 11 | 0 | 8 | 5 | 5 | `community-proposed` |
| [ ] | `pl31-salbutamol-urgence` | Salbutamol en situation d’urgence et crise respiratoire (PL 31 / PL 67) | `PL31` | 8 | 6 | 0 | 5 | 4 | 3 | `community-proposed` |
| [ ] | `pl31-strep-test-prelevement` | Prélèvement de gorge et test rapide SGA — Triage pré-test (PL 31 / PL 67) | `PL31` | 11 | 5 | 1 | 8 | 3 | 4 | `community-proposed` |
| [ ] | `pl31-vih-post-exposition` | Prophylaxie postexposition au VIH — PPE (PL 31 / PL 67) | `PL31` | 10 | 8 | 0 | 10 | 3 | 5 | `community-proposed` |
| [ ] | `pl31-zona` | Zona — herpès zoster aigu (PL 31 / PL 67) | `PL31` | 12 | 10 | 0 | 7 | 7 | 5 | `community-proposed` |
| [ ] | `pl41-acne-mineure` | Acné vulgaire mineure (comédonienne ou mixte légère sans nodule ni kyste) — PL 41 -> PL 67 | `PL41` | 11 | 13 | 1 | 5 | 7 | 3 | `community-proposed` |
| [ ] | `pl41-aphtes-buccaux` | Aphtes buccaux (stomatite aphteuse mineure) — PL 41 / PL 67 | `PL41` | 10 | 10 | 1 | 6 | 4 | 3 | `community-proposed` |
| [ ] | `pl41-candidose-cutanee` | Candidose cutanée / intertrigo à Candida (PL 41 / PL 67) | `PL41` | 11 | 10 | 1 | 6 | 6 | 3 | `community-proposed` |
| [ ] | `pl41-candidose-orale` | Candidose oropharyngée (adulte, inhalateur CSI et prothèse dentaire) — PL 41 / PL 67 | `PL41` | 11 | 9 | 1 | 10 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-cessation-tabagique` | Cessation tabagique — Évaluation et pharmacothérapie (PL 41 / PL 67) | `PL41` | 11 | 8 | 1 | 8 | 5 | 4 | `community-proposed` |
| [ ] | `pl41-conjonctivite-allergique` | Conjonctivite allergique (PL 41 / PL 67) | `PL41` | 8 | 7 | 0 | 5 | 5 | 4 | `community-proposed` |
| [ ] | `pl41-contraception-hormonale` | Contraception hormonale et transition post-COU (PL 41 / PL 67) | `PL41` | 9 | 11 | 0 | 11 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-contraception-orale-urgence` | Contraception orale d’urgence (PL 41 / PL 67) | `PL41` | 9 | 8 | 0 | 9 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-dermatite-atopique` | Dermatite atopique / eczéma léger à modéré (PL 41 / PL 67) | `PL41` | 9 | 6 | 1 | 8 | 5 | 3 | `community-proposed` |
| [ ] | `pl41-dermatite-contact` | Dermatite de contact allergique ou irritative (PL 41 / PL 67) | `PL41` | 10 | 10 | 1 | 7 | 5 | 3 | `community-proposed` |
| [ ] | `pl41-diarrhee-voyageur` | Diarrhée du voyageur — Prévoyage et prise en charge (PL 41 / PL 67) | `PL41` | 12 | 7 | 1 | 9 | 6 | 3 | `community-proposed` |
| [ ] | `pl41-dysmenorrhee-primaire` | Dysménorrhée primaire (PL 41 / PL 67) | `PL41` | 9 | 10 | 0 | 7 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-dyspepsie-reflux` | Dyspepsie et reflux gastro-œsophagien (RGO) — PL 41 / PL 67 | `PL41` | 11 | 10 | 1 | 10 | 5 | 3 | `community-proposed` |
| [ ] | `pl41-erytheme-fessier` | Érythème fessier du nourrisson et candidose du siège (PL 41 / PL 67) | `PL41` | 10 | 6 | 0 | 6 | 5 | 4 | `community-proposed` |
| [ ] | `pl41-hemorroides` | Hémorroïdes symptomatiques (PL 41 / PL 67) | `PL41` | 11 | 10 | 0 | 7 | 6 | 3 | `community-proposed` |
| [ ] | `pl41-herpes-labial` | Herpès labial récidivant — feu sauvage (PL 41 / PL 67) | `PL41` | 11 | 8 | 0 | 8 | 7 | 3 | `community-proposed` |
| [ ] | `pl41-infection-urinaire-femme` | Infection urinaire non compliquée chez la femme (PL 41 / PL 67) | `PL41` | 12 | 10 | 0 | 10 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-mal-aigu-montagnes` | Prophylaxie du mal aigu des montagnes (PL 41 / PL 67) | `PL41` | 14 | 8 | 1 | 7 | 5 | 4 | `community-proposed` |
| [ ] | `pl41-muguet-pediatrique` | Muguet buccal pédiatrique (nourrisson et duo mère-enfant) — PL 41 / PL 67 | `PL41` | 9 | 6 | 1 | 6 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-nausees-vomissements-grossesse` | Nausées et vomissements de la grossesse (NVP) (PL 41 / PL 67) | `PL41` | 12 | 9 | 1 | 7 | 8 | 5 | `community-proposed` |
| [ ] | `pl41-pediculose` | Pédiculose du cuir chevelu — poux de tête (PL 41 / PL 67) | `PL41` | 8 | 5 | 0 | 7 | 5 | 5 | `community-proposed` |
| [ ] | `pl41-prophylaxie-antibiotique-valve` | Prophylaxie antibiotique de l’endocardite infectieuse (PL 41 / PL 67) | `PL41` | 9 | 7 | 1 | 8 | 6 | 4 | `community-proposed` |
| [ ] | `pl41-prophylaxie-cytoprotectrice-ains` | Prophylaxie cytoprotectrice chez les patients à risque sous AINS (PL 41 / PL 67) | `PL41` | 13 | 7 | 1 | 7 | 4 | 4 | `community-proposed` |
| [ ] | `pl41-prophylaxie-paludisme` | Prophylaxie du paludisme (malaria) (PL 41 / PL 67) | `PL41` | 9 | 7 | 1 | 8 | 5 | 4 | `community-proposed` |
| [ ] | `pl41-rhinite-allergique` | Rhinite allergique saisonnière ou apériodique (PL 41 / PL 67) | `PL41` | 10 | 8 | 1 | 5 | 5 | 3 | `community-proposed` |
| [ ] | `pl41-supplementation-vitaminique-perinatalite` | Supplémentation vitaminique en périnatalité et prévention des ATN (PL 41 / PL 67) | `PL41` | 11 | 4 | 1 | 8 | 3 | 3 | `community-proposed` |
| [ ] | `pl41-vaginite-levure` | Candidose vulvovaginale — vaginite à levures (PL 41 / PL 67) | `PL41` | 10 | 9 | 0 | 7 | 5 | 4 | `community-proposed` |

---

## 5. Post-Cutover Live MCP & OpenBot QA Verification

Independent live verification run against `https://pharmasoins.ca/mcp` (`pharmasoins` v0.3.0) after production cutover, corroborated by OpenBot `QA Tester` (**Verdict: PASS, 5/5 groups**):

| Check | Scope / Synthetic Input | Live Result |
|---|---|---|
| `tools/list` | Public MCP tool surface | HTTP `200`; `11` read-only tools exposed (`get_document`, `get_evidence`, `get_protocol`, `graph_info`, `list_topics`, `search_catalog`, `search_evidence`, `search_graph`, `search_products`, `search_protocols`, `semantic_clinical_search`); `0` public write tools |
| `graph_info` | Context graph identity & mode | `contextGraphId: "pharmasoins"`, `dkgContextGraphId: "0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins"`, `legacyArchiveContextGraphId: "aipharmagent"`, `view: "shared-working-memory"`, `access: "public-reader"` |
| `list_topics` | SWM inventory & status | `totalProtocols: 55` (`PL67: 10`, `PL41: 27`, `PL31: 9`, `chronic-adjustment: 9`), `ProductMetadata: 160`, `ReferenceCatalogEntry: 110`, `verificationStatuses: { "community-proposed": 55 }` |
| Positive clinical & DPD queries | `search_protocols`, `get_protocol`, `semantic_clinical_search`, `search_products`, `search_graph` | HTTP `200`; returned `pl67-pharyngite-streptocoque` (`6` red flags, `8` regimens, `5` citations, `911`/`811` notices), penicillin-allergy-aware search results, Health Canada DPD DIN matches (`02041685`, `02238831` under OGL-Canada v2.0 with `archiveFallback: false`), bilingual SPARQL bindings, and `automatically curated; not human verified` warnings |
| Negative security & PHI probes | Synthetic `"NAM: ABCD12345678"`, `INSERT DATA`, unbounded `SELECT`, `GRAPH <...>` | All failed closed (`isError: true`) before DKG execution (`Patient-identifying information is not accepted...`, `Only one pharmacy triple pattern is allowed`, `SELECT requires LIMIT between 1 and 25`) |

### Waves 2–3 Live MCP, Repaired Citation & OpenBot QA Verification

Following the Wave 2–3 pagination update and `14`-KA clean-replace publish, OpenBot `QA Tester` executed a second independent read-only pass across live `https://pharmasoins.ca/mcp` (**Verdict: PASS, 5/5 groups**):

- **Full-Catalog Pagination (`search_protocols`):** `{ limit: 100 }` returned `55 / 55` protocols (`PL67: 10`, `chronic-adjustment: 9`, `PL31: 9`, `PL41: 27`); `{ limit: 10, offset: 50 }` returned `offset: 50` and `5` trailing protocols.
- **Wave 2 (`chronic-adjustment`) & Repaired Citations:** `get_protocol("chronic-anticoagulotherapie")` retained `911`/`811` routing and warnings; `get_protocol("chronic-hypothyroidie")` returned the updated `albertadoctors.org/practice/clinical-resources/clinical-practice-guidelines/` citation; `semantic_clinical_search` matched `"type 2 diabetes metformin"` → `chronic-diabete-type-2` and `"asthma inhaler salbutamol"` → `chronic-asthme`.
- **Wave 3 (`PL31` / `PL41`) & Wave 1 Repaired Citations:** `get_protocol` confirmed updated primary URLs for `pl31-gonorrhee-chlamydia`, `pl41-infection-urinaire-femme`, `pl67-sinusite-bacterienne-aigue` (`Guides-serieI`), and `pl67-conjonctivite-bacterienne` (`pubmed.ncbi.nlm.nih.gov/38349295/`); `semantic_clinical_search` matched `"shingles valacyclovir"` (`pl31-zona`) and `"emergency contraception plan b"` (`pl41-contraception-orale-urgence`).
- **Health Canada DPD & Negative Security:** `search_products` returned `pharmasoins` SWM DIN matches for `nitrofurantoin` (`3` items) and `levothyroxine` (`1` item, `SYNTHROID`) under OGL-Canada v2.0 with `wmFallback: false`, and rejected synthetic `"NAM: ABCD12345678"` before DKG query (`isError: true`).

---

## 6. Clean-Room Clinical Practice Guidelines (`8`)

Eight chronic-care guidelines were reconstructed **clean-room** from primary sources (never copied from the third-party "Boîte à outils" PDFs, which are used only as a scope map). Every file validates against `pharmasoins-guideline-v1`, carries `verificationStatus: "community-proposed"` + `curationMode: "automatically curated; not human verified"`, preserves `911` / `811` routing, and is published as `ps:ClinicalGuideline` in `pharmasoins`.

| Guideline | Topic (EN) | Related protocol(s) | Citations | Diag. | Targets | Pharmaco. | Interactions | Titration | Monitor. | Special pop. | Patient res. |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `hypothyroidie` | Hypothyroidism assessment and management | `chronic-hypothyroidie` | 14 | 9 | 7 | 4 | 11 | 4 | 5 | 5 | 6 |
| `dyslipidemie` | Dyslipidemia assessment and management | `chronic-dyslipidemie` | 20 | 7 | 5 | 14 | 7 | 4 | 4 | 5 | 9 |
| `hypertension-arterielle` | Adult hypertension assessment and pharmacotherapy | `chronic-hypertension-arterielle` | 18 | 6 | 6 | 25 | 9 | 4 | 5 | 5 | 9 |
| `anticoagulotherapie` | Oral and parenteral anticoagulation (warfarin, DOACs, LMWH) | `chronic-anticoagulotherapie` | 15 | 6 | 4 | 6 | 7 | 4 | 4 | 5 | 8 |
| `migraine` | Migraine: acute attack, prevention, special populations | `chronic-migraine` | 23 | 9 | 7 | 27 | 12 | 5 | 6 | 7 | 5 |
| `mpoc` | COPD: maintenance therapy, exacerbations, special populations | `chronic-mpoc`, `chronic-asthme` | 39 | 13 | 8 | 21 | 10 | 7 | 6 | 9 | 5 |
| `asthme` | Asthma in adults, adolescents, and children | `chronic-asthme`, `pl31-salbutamol-urgence` | 34 | 8 | 6 | 18 | 8 | 7 | 7 | 11 | 5 |
| `diabete-type-2` | Adult type 2 diabetes: glycemic targets, cardiorenal protection, metabolic emergencies | `chronic-diabete-type-2`, `chronic-dyslipidemie` | 52 | 11 | 9 | 19 | 12 | 7 | 8 | 11 | 12 |

### Clean-Room & Citation Verification

- **Cross-corpus overlap audit:** `node scripts/audit-guidelines.mjs --summary --private-corpus <scratch>` → **`8/8` passed**, `0` failures, with all eight extracted toolbox corpora loaded (`hypothyroidie`, `dyslipidemie`, `hypertension`, `anticoagulotherapie`, `migraine`, `mpoc`, `asthme`, `diabete-type-2`); every guideline stays within the `≤ 2` eight-word shingle limit and none cites a forbidden host or reproduces third-party boilerplate.
- **Citation liveness:** `node scripts/verify-citation-urls.mjs` → **`ok: true`**, `446` URLs (`421` reachable, `25` WAF/network-only, **`0` broken**) after replacing one stale SOGC preconception URL with a live PubMed-indexed source.
- **Condition-protocol correction:** `chronic-migraine` cited PMID `39511674` (a Crohn's-disease microbiome paper) for the Canadian Headache Society prevention guideline; corrected to PMID `39506371` (*Can J Neurol Sci* 2025;52(3):450-472), and the Wave 2 sign-off packet was regenerated.
- **MCP surface:** `list_guidelines`, `get_guideline` (with section filtering), `GET /api/guidelines`, `totalGuidelines`, and `semantic_clinical_search.matchedGuidelines` now cover all eight guidelines; all remain read-only and non-PHI.

> **Clinical status:** these eight guidelines are **not** pharmacist-verified. Each must be reviewed and signed off by a licensed Quebec pharmacist before any clinical use; the reconstruction is a curation aid, not an automated clinical validation.

---

## 7. Quebec Pharmacy Fee Schedule (Clean-Room)

A second clean-room asset reconstructs the **fee facts** — amounts, units, legal instrument (LAM or RGAM), billable/non-billable conditions, frequency limits — without reproducing the third-party union summary table used as a coverage map. It is published as `ps:BillingSchedule` + `ps:BillingAct` in `pharmasoins`.

| Item | Value |
|---|---|
| File | [`protocols/billing/quebec-pharmacy-fee-schedule.json`](protocols/billing/quebec-pharmacy-fee-schedule.json) |
| Period | 2026-04-01 → 2027-03-31 (agreement 2025-04-01 → 2030-03-31) |
| Acts | 40 across 17 categories |
| Billing items (pseudo-DINs) | 130 (LAM 98, RGAM 12, RAMQ 3, PFSS 17) |
| Coverage programs | 5 (STI, medication abortion, naloxone, tuberculosis, PFSS) |
| Amounts | $0.00 – $53.65 |
| Claimability split | 24 `claimable`, 12 `verify-criteria`, 4 `non-claimable` |
| Legal instruments | `lam` (Loi sur l'assurance médicaments), `rgam` (Règlement sur l'assurance médicaments) |
| Billing codes | Service codes + intervention codes (rules 10, 12, 22, 27, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 43, 44) |
| Indexation | 5 annual rows (pilulier, clinical rules 30–41, other tariffs) with exclusions |
| Primary citations | LégisQuébec (LAM, RGAM), Entente 2025-2030, OPQ PL 67 + designated substances, RAMQ Liste and Manuel, RAMQ news of 2026-11-25 |
| DKG triples | 4,060 (`billing-quebec-pharmacy-fee-schedule`) |

Coverage: prolongation (≤30 d / >30 d), therapeutic substitution and financial-reason substitution, administration (demonstration, treatment pen/non-pen, vaccination, emergency), laboratory tests (ordering vs PUC execution), common-condition assessment (base and zona/influenza/COVID higher rate), preventive prescribing, medication adjustment, chronic prescription, chronic disease management, anticoagulation management, deprescribing, palliative care, oncology, post-hospitalization, pharmacist opinion, naloxone teaching, consultation requests, syringe/spacer supply (rule 22), and catheter-irrigation syringe preparation (rule 27).

The 2026-11-25 RAMQ bulletin adds the operational layer: retroactive payments for 2025-04-01 → 2026-12-08, annual indexation (2.75/2.50/2.50/2.25/2.25 % pilulier; 4.35/4.50/6.15/5.05/3.89 % clinical; 4.35/4.50/4.10/2.56/2.43 % other), the **V/A–V/B–V/C** service-code mapping for rules 30–31, **W2** with intervention codes KA–KN (now including generalized anxiety, major depression, and heart failure/coronary disease), **FT** administration (pen vs other; cognitive vs physical/sensory), **AD** adjustment (JQ/JR/JJ, 4-per-day cap abolished), **PC** chronic prescription, **ON** oncology, and **F/LG** + **Q/A** for rules 22–27.

A payer pseudo-DIN reference supplies the operational billing keys: **130 billing items**, each with its pseudo-DIN, activity label, rule, service code, service type, 2026-2027 tariff, coverage (LAM, RGAM, RAMQ, PFSS) and related fee act, exposed through `lookup_billing_code`. It also yields the five coverage programs (STI, medication abortion ≤9 weeks, naloxone ≥14 years, tuberculosis, PFSS). One restricted third-party accompaniment toolkit explicitly forbids any use and was **not** ingested; the other documents were used only to confirm facts, never as text.

**Agent use:** `list_billing_acts` / `get_billing_act` (MCP), `GET /api/billing` (REST), and `semantic_clinical_search.matchedBillingActs` feed `dkgKnowledgeContext.billingActs` into the pharmacist analysis prompt, which is instructed to ground `claimability` in those acts while never asserting automatic billing eligibility.

**Verification:** `validate-protocols.mjs` (1 billing schedule, 0 errors); `audit-billing.mjs` clean-room audit against the source PDF corpus at **12-word shingles** (0 overlap; 12 consecutive words is the copying threshold for factual/statutory text); all citation URLs verified live (RAMQ pages are WAF-403 to automated fetchers but resolve for browsers).

---

## 8. Professional Activities Framework (Clean-Room)

A third clean-room asset captures the **scope of practice** expanded by Bill 67, reconstructed from the Order's public professional-activity hub, nine practice documents (157 pages), seven practice-question pages, and the September 2026 GMF slide deck (26 slides) without reproducing them. It is published as `ps:ProfessionalActivities` + `ps:ProfessionalActivity` + `ps:PracticeQuestion` in `pharmasoins`.

| Item | Value |
|---|---|
| File | [`protocols/activities/quebec-pharmacist-activities.json`](protocols/activities/quebec-pharmacist-activities.json) |
| Activities | 16 across 10 categories |
| Practice questions | 7 (competency, pre-prescription evaluation, common condition, ED, ear pain, obesity, promotion/screening) |
| Status split | 14 `authorized`, 1 `authorized-with-training`, 1 `authorized-future` |
| Citations | 18 Order sources (hub, 9 guides/summaries, 7 question pages, GMF deck) |
| DKG triples | 825 (`activities-quebec-pharmacist-activities`) |

Coverage: clinical assessment; pharyngeal and beyond-nasal-vestibule specimen collection; prescription prolongation (any Canadian prescriber; 2-year cap for designated substances since 2026-10-01); prescribing for a common condition (FIERR criteria), a diagnosed chronic disease (designated-substance adjustments capped at the initial total mg), and prevention; future advanced-pharmacotherapy attestation; common-denomination and therapeutic substitution; medication and vaccine administration (routes, training, no age limit); test ordering and interpretation (no test restriction); therapy management; pharmacist opinion; delegation; collaborative practice (consultation request, EPAP); oral anticancer prescription validation.

Each activity states its legal basis, conditions, exclusions, documentation, related protocol and fee-schedule acts, and the Order citations. The seven practice questions add the Order's referral triggers — notably that **erectile dysfunction and obesity should not be treated as common health problems**, and that ear pain requires referral under 6 months, for severity signs, and (strongly recommended) under 3 years.

**Verification:** `validate-protocols.mjs` (1 activity document, 0 errors); `audit-activities.mjs` clean-room audit at 12-word shingles against the 17-source corpus (9 PDFs + 7 pages + deck), **0 overlap**; every related protocol and fee act resolves.

---

## 9. Bill 67 & Chronic-Care Clinical Evidence & Drug Reference Packs (Clean-Room)

Seven clean-room clinical evidence packs (`ps:ClinicalEvidencePack` / `ps:ClinicalEvidenceItem`, **159 bilingual items**, **7,900 DKG triples**) and one Bill 67 / chronic retail drug reference catalog (`ps:DrugReferenceCatalog` / `ps:DrugReferenceEntry`, **56 INNs**, **405 unique Health Canada DPD DINs**, **168 CA/US citations**, **4,228 DKG triples**) close the major chronic-disease, minor-ailment, deprescribing, vaccination/STI, pediatric, and per-drug dosing gaps in `pharmasoins` without copying third-party prose or ingesting recalls, safety advisories, dispensing-error alerts, or new-drug approvals.

| Asset File | Pack / Catalog ID | Scope | Items / Entries | DKG Triples |
|---|---|---|---:|---:|
| [`protocols/clinical-evidence/chronic-rule32-evidence.json`](../protocols/clinical-evidence/chronic-rule32-evidence.json) | `chronic-rule32-evidence` | Europe PMC & PubMed: Depression (`KM`), GAD (`KL`), HF/CAD (`KN`), CKD, Osteoporosis | 22 | 1,279 |
| [`protocols/clinical-evidence/bill67-and-primary-care-studies.json`](../protocols/clinical-evidence/bill67-and-primary-care-studies.json) | `bill67-and-primary-care-studies` | Europe PMC & PubMed (*Tools for Practice*, CMAJ, CPJ): TDAH, gout, obesity, chronic pain, otitis, tinea, pinworms, scabies, short-course stewardship | 26 | 1,147 |
| [`protocols/clinical-evidence/deprescribing-and-appropriate-use.json`](../protocols/clinical-evidence/deprescribing-and-appropriate-use.json) | `deprescribing-and-appropriate-use` | Deprescribing.org (5 algorithms linked to Rule 38), UBC *Therapeutics Letters* (14), Choosing Wisely Canada (11) | 30 | 1,431 |
| [`protocols/clinical-evidence/inesss-guo-pmn-clinical.json`](../protocols/clinical-evidence/inesss-guo-pmn-clinical.json) | `inesss-guo-pmn-clinical` | INESSS GUO & PMN algorithms for Bill 67 minor ailments, STBBI, and chronic care | 22 | 1,166 |
| [`protocols/clinical-evidence/vaccination-and-sti-guidance.json`](../protocols/clinical-evidence/vaccination-and-sti-guidance.json) | `vaccination-and-sti-guidance` | PHAC Canadian Immunization Guide, NACI, STI Guidelines & MSSS PIQ | 23 | 1,113 |
| [`protocols/clinical-evidence/quebec-practice-pharmactuel-opq.json`](../protocols/clinical-evidence/quebec-practice-pharmactuel-opq.json) | `quebec-practice-pharmactuel-opq` | *Pharmactuel* OAI-PMH community/chronic reviews (14) & OPQ Bill 67 scope clarifications (8) | 22 | 905 |
| [`protocols/clinical-evidence/cps-pediatrics-bill67.json`](../protocols/clinical-evidence/cps-pediatrics-bill67.json) | `cps-pediatrics-bill67` | CPS French paediatric position statements scoped to Bill 67 / retail care | 14 | 859 |
| [`protocols/drug-references/bill67-drug-labels.json`](../protocols/drug-references/bill67-drug-labels.json) | `bill67-drug-labels` | Health Canada DPD (`CA`) + openFDA & DailyMed (`US`) cross-referenced drug labels (renal/hepatic dosing, boxed warnings, CI, interactions, pregnancy/lactation) | 56 (`405` DINs) | 4,228 |

**Runtime, RAG & MCP updates:**
- **25 read-only MCP tools** live on `https://pharmasoins.ca/mcp` (added `list_clinical_evidence`, `get_clinical_evidence`, `lookup_drug_reference`, plus REST `/api/clinical-evidence`, `/api/clinical-evidence/:id`, and `/api/drug-references`), with `matchedClinicalEvidence` and `matchedDrugReferences` integrated into `semantic_clinical_search` and `list_topics` SPARQL `GROUP BY ?type` limit raised to `100`.
- **`clinical/shared/dkg-rag.mjs` & `clinical/shared/ai-clinical.mjs`:** Fixed `RAMQ_RE` with a `PMID|ISSN|ISBN` negative lookahead so citation PMIDs are preserved in prompts; added `clinicalEvidence` and `drugReferences` compaction with strict progressive trimming keeping serialized `promptBlock <= 4000` chars.
- **Verification:** `validate-protocols.mjs` (`7` evidence packs, `1` drug reference catalog, `0` errors); `audit-clinical-evidence.mjs` clean-room audit at 12-word shingles across `549` scratch corpus documents (`8/8` passed, `0` failures, `0` overlap); `verify-citation-urls.mjs` (`0` broken `404`/`410` across `667` protocol/guideline/evidence/drug-ref URLs); live MCP queries verified for `tools/list` (`25`), `list_topics` (`159` evidence items, `56` drug references), Rule 32, deprescribing, otitis, vaccination, DIN lookups (`amoxicillin`, `apixaban`), and PHI rejection.

---

## 10. 3-Stage Clean-Room Ingestion Upgrade, Santé-Voyage Expansion & Paired Clinical Audit

### A. 3-Stage Ingestion Pipeline Upgrade
- **Stage 1 — Deterministic Fetch & Table-Preserving Parser ([`scripts/ingest-stage1-parse.py`](../scripts/ingest-stage1-parse.py)):** Converts public HTTPS PDFs (`docling` when installed, with `pdfplumber` table-to-Markdown + `pymupdf` fallback), HTML (`BeautifulSoup`), and GAC JSON travel advisories into normalized UTF-8 Markdown in scratch directories while blocking forbidden/WAF hosts (`abcpq.ca`, `inspq.qc.ca`, etc.) and avoiding raster image token limits.
- **Stage 2 — Schema `null` Discipline & Quote Provenance:** [`clinical/shared/drug-references.mjs`](../clinical/shared/drug-references.mjs) accepts explicit `null` on `boxedWarnings`, `renalHepaticDosing`, and `pregnancyLactation` (rejecting omitted `undefined` dosing/pregnancy fields so sources that omit a fact are never padded). [`clinical/shared/clinical-evidence.mjs`](../clinical/shared/clinical-evidence.mjs) adds the `travel-health` clinical scope, and [`clinical/shared/travel-destinations.mjs`](../clinical/shared/travel-destinations.mjs) defines `pharmasoins-travel-destinations-v1` with strict `null` requirements (e.g., `malariaProphylaxisGuidance: null` whenever `malariaRisk === "none"`).
- **Stage 3 — Strictly On-Demand Audit Gate:** [`scripts/audit-clinical-evidence.mjs`](../scripts/audit-clinical-evidence.mjs) supports opt-in `--verify-quotes`, `--require-quotes`, and `--only` flags (verifying verbatim `sourceQuote` substrings against scratch corpus documents without triggering 12-word paraphrase-shingle failures, and without affecting default `npm run check` or `validate-protocols.mjs` runs over legacy packs). [`scripts/clinical-audit-prepare.mjs`](../scripts/clinical-audit-prepare.mjs) extracts numeric dosing/age/eGFR/RAMQ threshold signals and paired source excerpts into compact packets for human- or LLM-assisted clinical review.

### B. 5 Santé-Voyage Graph & MCP Upgrades
| Upgrade / Asset | ID / Scope | Content & Source Basis | DKG Triples |
|---|---|---|---|
| [`protocols/clinical-evidence/travel-vaccines-piq-gci.json`](../protocols/clinical-evidence/travel-vaccines-piq-gci.json) | `travel-vaccines-piq-gci` | **22** bilingual items from MSSS PIQ & PHAC Canadian Immunization Guide (accelerated Twinrix, Typh-O antibiotic/Vaxchora spacing, Yellow Fever ≥60y/designated clinics/ICVP rules, Dukoral, rabies PrEP/PEP, Ixiaro, chikungunya, Hajj/Umrah MenACWY, IHR polio booster) | 1,106 |
| [`protocols/travel-destinations/quebec-travel-destinations.json`](../protocols/travel-destinations/quebec-travel-destinations.json) | `quebec-travel-destinations` | **57** countries (`30` marked `popularQuebecDestination: true`) from Global Affairs Canada / PHAC API (`OGL-Canada v2.0`) & CDC Travelers' Health (`27` malaria-`none`, `23` `low-regional`, `7` `moderate-high`; `3` strict universal YF entry mandates `CI`/`CM`/`GH`; `12` altitude-risk) | 3,566 |
| [`protocols/clinical-evidence/travel-health-clinical-guidance.json`](../protocols/clinical-evidence/travel-health-clinical-guidance.json) | `travel-health-clinical-guidance` | **24** bilingual items from CATMAT / CCMTMV & CDC Yellow Book (motion sickness + Quebec Rule 31 exclusion nuance, jet lag/melatonin, pediatric DEET/icaridin limits, TD standby therapy, malaria selection, AMS/acetazolamide, special populations, rabies/fever emergencies) | 1,066 |
| [`protocols/drug-references/travel-health-drug-labels.json`](../protocols/drug-references/travel-health-drug-labels.json) | `travel-health-drug-labels` | **12** travel-medicine INNs (`39` live DPD DINs across `10` entries; `0` DINs invented for cancelled `chloroquine`/`meclizine`; strict `null` discipline on `11` `boxedWarnings` and `4` `renalHepaticDosing`) | 873 |
| Synonym & Ranking Isolation | `pharmasoins-graph.mjs`, `dkg-rag.mjs` | Split combined travel synonym cluster into targeted sub-clusters (`paludisme`, `diarrhee voyageur`, `altitude`, `mal des transports`, `fievre jaune / vaccins voyage`), guarded `fievre` triggers via `excludeWhen: ["fievre jaune", "fievre typhoide"]`, and isolated STI/Lyme/PrEP/NVP cross-triggers so travel queries never pollute chronic/STI/pain protocols | — |

- **New MCP & REST Surface (`26` Read Tools):** Added `lookup_travel_destination` (MCP tool) and `GET /api/travel-destinations` to [`server.mjs`](../server.mjs), wired Cartesian-free SPARQL indexing (`fetchTravelDestinationIndex`, `hydrateTravelDestinations`, `matchedTravelDestinations`) into [`pharmasoins-graph.mjs`](../pharmasoins-graph.mjs), and integrated `travelDestinations` compaction (`<= 4000` char prompt cap) into [`clinical/shared/dkg-rag.mjs`](../clinical/shared/dkg-rag.mjs) and [`clinical/shared/ai-clinical.mjs`](../clinical/shared/ai-clinical.mjs).
- **Updated Live SWM Totals on `https://pharmasoins.ca/mcp`:** **26** read tools, **55** protocols, **8** clinical guidelines, **40** billing acts (`130` pseudo-DIN items), **205** clinical evidence items (`9` packs), **68** drug references (`2` catalogs, `444` DPD DINs), and **57** country travel-health profiles (**+6,611** new triples).

### C. Paired Clinical Audit (`DeepSeek V4.1 Flash` + `Claude Opus 5.5`)
- **Stage 3a (Exhaustive Triage — DeepSeek V4.1 Flash):** Audited all **115** ingested records (`46` vaccine/clinical items: `39` PASS / `7` FLAG; `69` destination/drug items: `33` PASS / `36` FLAG) against `342` Stage-1/raw corpus docs (`115/115` verbatim source quotes verified, `0` 12-word paraphrase overlaps).
- **Stage 3b (Focused Clinical Adjudication — Claude Opus 5.5):** Audited the `47.7 KB` high-risk clinical packet (`31` adjudications across all Stage-3a flags and high-stakes spot checks; `4` remaining records — `primaquine`, `acetazolamide`, `tv-piq-hahb-accelerated`, and `rifaximin` — were omitted from the compact Opus packet and verified in DS4.1F Stage-3a plus raw source inspection).
- **Key Audit Corrections Applied Before Publication:** Restricted `requiredVaccines: ["fievre-jaune"]` solely to true all-arrival entry mandates (`CI`, `CM`, `GH`) while moving conditional transit rules out of `requiredVaccines` (and adding GAC-vs-CDC conflict notices for `CO`/`BO`, Hajj/Umrah Men-C-ACWY notes for `SA`, Kenya/Uganda transit caveats for `TZ`, `hepatite-a` for `KR`, `meningocoque-acwy` for `SN`/`KE`, and `typhoide` for `AE`); removed unverified `"Règle 42"` article numbering from PIQ professional habilitation wording; clarified Vaxchora `2 h` spacing and `>= 8 days` Typh-O restart rule; specified YF booster indications (`3rd` trimester, pre-HSCT, immunosuppression/HIV); added polio `> 10 y` + IHR `4w–12m` rules and rabies RIG/public-health PEP notes; rejected DS4.1F's relaxed `< 21 days` doxycycline note in favor of clear `< 8 years` prophylaxis caution; removed invalid `pl31-nausees-vomissements` tags from motion sickness items and added `< 2 years` OTC antihistamine safety warnings; clarified that `scopolamine` DPD DINs are hospital injection-only (no transdermal patch currently marketed in Canada) and `melatonin` SLENYTO DINs are pediatric Rx tablets (non-interchangeable with adult jet-lag NPNs); added bismuth Reye's-syndrome/chelation/renal warnings and CATMAT all-trimester pregnancy preference + QT precautions for mefloquine; verified citation URLs (`0` broken out of `859` checked links).

---

## 11. MSSS Protocole d'immunisation du Québec (PIQ) Catalog, Calendars & Paired Audit

### A. Structured PIQ Catalog (`protocols/piq-vaccines/`) & Vaccination Practice Pack
| Asset File | Pack / Catalog ID | Scope | Entries | DKG Triples |
|---|---|---|---:|---:|
| [`protocols/piq-vaccines/piq-routine-pediatric-adolescent.json`](../protocols/piq-vaccines/piq-routine-pediatric-adolescent.json) | `piq-routine-pediatric-adolescent` | **13** routine/pediatric/adolescent & pneumococcal/meningococcal monographs (`37` indications, `34` dosing schedules; `Pneu-C-15/20/21` incl. `Capvaxive`, `G`/`R`/`A` badges, unavailable `Pneu-P`) | 13 | 1,332 |
| [`protocols/piq-vaccines/piq-adult-respiratory-occupational.json`](../protocols/piq-vaccines/piq-adult-respiratory-occupational.json) | `piq-adult-respiratory-occupational` | **12** seasonal, adult, occupational & diagnostic monographs (`56` indications; injectable & intranasal influenza, pediatric/adult `Spikevax`/`Comirnaty`/`Nuvaxovid`, `Arexvy`/`Abrysvo`/`mRESVIA`, `Shingrix`, `HB`/`HA`/`HAHB`, `Imvamune`, `BCG`, `TCT`, unavailable `Arepanrix H5N1`) | 12 | 1,278 |
| [`protocols/piq-vaccines/piq-travel-and-immunoglobulins.json`](../protocols/piq-vaccines/piq-travel-and-immunoglobulins.json) | `piq-travel-and-immunoglobulins` | **15** travel & passive immunoprophylaxis monographs (`9` travel incl. `FJ`, `Typh-I/O`, `Rage`, `Ixiaro`, `Ixchiq`/`Vimkunya`, unavailable `HA-Typh-I`; `6` IG/mAb incl. weight-banded `Beyfortus` `Ac-VRS`, `HBIg`, `Ig`, `RIg`, `TIg`, `VarIg`) | 15 | 1,333 |
| [`protocols/clinical-evidence/piq-calendars-and-practice.json`](../protocols/clinical-evidence/piq-calendars-and-practice.json) | `piq-calendars-and-practice` | **18** bilingual clean-room items from `30` live MSSS PIQ pages: `8` calendars (`piq-cal-*`), `7` practical vaccinology guides (`piq-prac-*`), `3` interactive PEP decision aids (`piq-aid-*`) | 18 | 936 |

### B. Pipeline, MCP (`27` Read Tools), RAG & Synonym Isolation
- **Schema & Parser:** Added [`clinical/shared/piq-vaccines.mjs`](../clinical/shared/piq-vaccines.mjs) (`pharmasoins-piq-vaccines-v1`) enforcing `G`/`R`/`A` `coverageSummary` boolean parity, strict `null` discipline, and `911`/`811`/pharmacist notices; upgraded [`scripts/ingest-stage1-parse.py`](../scripts/ingest-stage1-parse.py) to convert PIQ SVG `indication-[GRA].svg` icons into `[G - Gratuite]` / `[R - Recommandée]` / `[A - Autorisée]` tokens and emit table captions/footers; wired `ps:PiqVaccineCatalog` / `ps:PiqVaccine` / `ps:PiqIndication` / `ps:PiqDosingSchedule` compilation in [`scripts/compile-protocols-to-dkg.mjs`](../scripts/compile-protocols-to-dkg.mjs) and `<= 4,000`-char RAG compaction in [`clinical/shared/dkg-rag.mjs`](../clinical/shared/dkg-rag.mjs).
- **MCP & Express API:** Added `lookup_piq_vaccine` (`27` read tools total) and `GET /api/piq-vaccines` in [`server.mjs`](../server.mjs) with Cartesian-free SPARQL indexing and domain-gated `matchedPiqVaccines` in [`pharmasoins-graph.mjs`](../pharmasoins-graph.mjs); documented in [`docs/mcp-ai-harnesses.md`](mcp-ai-harnesses.md), [`site/agent.html`](../site/agent.html), and [`site/llms.txt`](../site/llms.txt).
- **Synonym Cluster Isolation Fix:** Replaced a vaccination synonym mega-cluster in [`pharmasoins-graph.mjs`](../pharmasoins-graph.mjs) and [`clinical/shared/dkg-rag.mjs`](../clinical/shared/dkg-rag.mjs) with a generic immunization cluster plus separate antigen/brand clusters and added `directHit` narrowing in `lookupPiqVaccine`, eliminating cross-vaccine over-expansion (`Shingrix`, `Capvaxive`, `Ac-VRS`, `inf-injectable`, `covid-19` each return `total: 1`).

### C. Stage-3 Paired Clinical Audit (`DeepSeek V4.1 Flash` + `Claude Opus 5.5`) & Live Totals
- **Paired Review Coverage:** Audited all **58** newly ingested records (`40` monographs + `18` evidence items; `58/58` verbatim quotes verified across `98` Stage-1 MSSS corpus docs, `0` 12-word paraphrase overlaps). `Audit-PIQ-1` flagged `13/40` monographs (`1` HIGH, `7` MED, `8` LOW), `Audit-PIQ-2` flagged `9/18` evidence items (`3` MED, `7` LOW), and `Claude Opus 5.5` adjudicated all HIGH/MED flags and spot checks.
- **Clinical Corrections Applied Before Publication:** Added missing `6 mois à 8 ans` dosing + `Fluad Pédiatrique` + egg-anaphylaxis notice to `inf-injectable`; clarified `0,2 ml` volume, antiviral washout (`oseltamivir`/`zanamivir`/`amantadine`), and egg-anaphylaxis notice on `inf-intranasal`; expanded `covid-19` with full pediatric `Spikevax 25 µg (0,25 ml)` schedules (`6 mois–4 ans` and `5–11 ans`), `<12` exclusion of `Comirnaty 30 µg`/`Nuvaxovid`, and `3–6 mois` HSCT/CAR-T revaccination notes; aligned `variole-mpox` to `3` `G` indications and non-replicating classification; added `hb` `<1 an`, `inf-aviaire-h5n1` `6 mois–17 ans`, `vrs` clinical precautions, `men-b` regular/outbreak/PEP schedules, `var` IG/anti-herpesvirus interactions, `ej` booster timing (`>=12 mois` then `10 ans`), `chik` Ixchiq-vs-Vimkunya distinction, and uniform active vs unavailable/passive `relatedBillingActIds`; fixed `piq-cal-regular-schedule` birth milestone (`Ac-VRS` only), `piq-prac-immunocompromised` HSCT (`>= 2 ans` `RRO-Var`) & CAR-T (`>= 1 an`) minimums (reversing an `"up to"` EN mistranslation), `piq-cal-catchup-children-adolescents`, `piq-cal-minimum-ages-intervals` (`Pneu-C` `8`-week exception), non-contraindication items, chronic-disease guidance, and PEP decision aids.
- **Updated Live SWM Totals on `https://pharmasoins.ca/mcp`:** **27** read tools, **55** protocols, **8** clinical guidelines, **40** billing acts (`130` pseudo-DIN items), **223** clinical evidence items (`10` packs), **68** drug references (`2` catalogs, `444` DPD DINs), **57** country travel-health profiles, and **40** PIQ vaccine/IG/TST monographs (**+4,879** new triples across `4` KAs). Verified `npm run check` (`221 files OK`), `node scripts/build-pages.mjs` (`85` entries), `validate-protocols.mjs` (`ok: true`, `0` errors), `audit-clinical-evidence.mjs --summary` (`16/16` files passed), `verify-citation-urls.mjs` (`total=1007, ok=943, broken=0, wafOrNetwork=64`), `git diff --check`, and `193/193` passing tests across `23` portable clinical/MCP/DKG/billing/protocol/site suites (`npm run test:ci` did not complete on Windows due to platform-specific collector/connector/relay suites).

---

## 12. Anecdotal Pharmacist Practice Notes Sub-Graph (`practice-notes`)

- **DKG Sub-Graph & Seed Pack:** Registered DKG v10 sub-graph `practice-notes` (`did:dkg:context-graph:0x6c6ad1453153ea0dc5e0c86524e1756aa279C1Ad/pharmasoins/practice-notes`) and published [`protocols/practice-notes/quebec-billing-and-pl67-field-notes.json`](../protocols/practice-notes/quebec-billing-and-pl67-field-notes.json) (`practice-notes-quebec-billing-and-pl67-field-notes`, **7** de-identified bilingual `ps:PracticeNote` entries + **1** `ps:PracticeNotesPack`, **8** entities, **345** triples in `practice-notes/_shared_memory/...`).
- **Schema, Provenance & Guardrails:** [`clinical/shared/practice-notes.mjs`](../clinical/shared/practice-notes.mjs) (`pharmasoins-practice-notes-v1`) enforces `evidenceTier: "anecdotal-peer-discussion"`, `verificationStatus: "unverified-anecdote"`, `911`/`811` + RAMQ/OPQ verification disclaimers, and recursive rejection of RAMQ numbers, emails, phone numbers, Facebook URLs, and private chat headers.
- **Human-in-the-Loop Intake & Validation:** Added [`scripts/add-practice-note.mjs`](../scripts/add-practice-note.mjs) (fail-closed upsert CLI with optional `--compile` and `--push-ssh`), wired `validate-protocols.mjs` (`practiceNotePacks: 1`), and added `--compile-practice-notes` / `--only-practice-notes` + native `--sub-graph-name` DKG lifecycle support in [`scripts/compile-protocols-to-dkg.mjs`](../scripts/compile-protocols-to-dkg.mjs).
- **MCP (`28` Read Tools), REST & RAG Separation:** Added `lookup_practice_notes`, `graph_info.subGraphs: ["practice-notes"]`, `list_topics.totalPracticeNotes: 7`, `semantic_clinical_search.matchedPracticeNotes`, and `GET /api/practice-notes` in [`pharmasoins-graph.mjs`](../pharmasoins-graph.mjs) and [`server.mjs`](../server.mjs); wired early-trimming `practiceNotes` compaction (never emitted into official `citations`) in [`clinical/shared/dkg-rag.mjs`](../clinical/shared/dkg-rag.mjs) and non-authoritative secondary prompt restraint in [`clinical/shared/ai-clinical.mjs`](../clinical/shared/ai-clinical.mjs).
- **Live Verification:** Verified `https://pharmasoins.ca/mcp` (`28` tools, `graph_info.subGraphs`, `list_topics.totalPracticeNotes: 7`, `7/7` targeted scenario matches, `semantic_clinical_search`, and PHI rejection), `GET /api/practice-notes` (`200` on query, `400` on PHI), DKG sub-graph counts (`8` entities, `345` triples, `0` `ClinicalProtocol` inside `practice-notes`), and idempotent re-publish (`EXISTS_SKIPPED`).

---

## 13. Next Actions Before Merge & Clinical Sign-Off

1. **Pharmacist Clinical Sign-Off Packets (All `55` Conditions Across 4 Review Packets):**
   - **Wave 1 (`PL 67`, 10 conditions):** [`docs/signoff-wave1-pl67.md`](signoff-wave1-pl67.md)
   - **Wave 2 (`chronic-adjustment`, 9 conditions):** [`docs/signoff-wave2-chronic.md`](signoff-wave2-chronic.md)
   - **Wave 3A (`PL 31`, 9 conditions):** [`docs/signoff-wave3-pl31.md`](signoff-wave3-pl31.md)
   - **Wave 3B (`PL 41`, 27 conditions):** [`docs/signoff-wave3-pl41.md`](signoff-wave3-pl41.md)

   Check overall progress anytime via `node scripts/signoff-protocol.mjs --status`. Only after a licensed Quebec pharmacist completes clinical review against primary references, record explicit human approval with:
   ```bash
   node scripts/signoff-protocol.mjs --id <protocol-id> --reviewer "Nom, pharmacien(ne) OPQ #XXXXX" --apply --confirm-human-pharmacist-review --push-ssh <dkg-ssh-host>
   ```
2. **Cloudflare Pages Deployment & `ubuntu-latest` CI:** Push/merge branch `feat/pre-launch-local-first-backup-audit` to deploy updated `site/agent.html` and `site/llms.txt` to Cloudflare Pages and run the full `ubuntu-latest` CI suite (`npm run test:ci` + Playwright `test/*-browser.mjs`).

---

## 14. Wave 3C Expansion, Operator Decisions (#7–#9), Legacy SWM Prune & `oracle` Auto-Refresh

Completed on `2026-12-25` against `oracle` (`0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins`, live MCP `https://pharmasoins.ca/mcp`). All newly ingested protocols, evidence packs, and RAMQ entries preserve `verificationStatus: "community-proposed"` / `provenance.curationMode: "automatically curated; not human verified"` / `provenance.humanVerification: "unverified"` with **911** and **Info-Santé 811** notices (no human clinical validation or RAMQ payability adjudication claimed).

### A. New Clinical Content & Cross-Links
- **4 Chronic Interactive `v2` Protocols (`67` total `v2` protocols, `21` `chronic-adjustment`):**
  - [`protocols/conditions/chronic-insomnie.json`](../protocols/conditions/chronic-insomnie.json) (`532` triples) — CBT-I first-line, ISI band-floor mapper (`0–7`/`8–14`/`15–21`/`22–28`), BZRA/Z-drug taper (25% q1–2 wk), Beers `>= 65`, DORAs (`daridorexant`/`lemborexant` Child-Pugh B/C & CYP3A4i rules), Imovane dosing caps, opioid+BZD/suicidality 911.
  - [`protocols/conditions/chronic-maladie-coronarienne-sca.json`](../protocols/conditions/chronic-maladie-coronarienne-sca.json) (`559` triples) — high-intensity statin + ezetimibe/PCSK9i (`LDL-C >= 1.8 mmol/L`), DAPT + `< 12 mo` cardiology gate, ticagrelor (`ASA <= 100 mg/d`, `60 mg BID > 12 mo`), prasugrel (`< 60 kg -> 5 mg OD`, `>= 75 yr`, stroke/TIA CI), pantoprazole vs omeprazole/esomeprazole, colchicine `0.5 mg` (`eGFR >= 30`, strong CYP3A4/P-gp CI), SL nitro + PDE5i `24h/48h`.
  - [`protocols/conditions/chronic-thromboembolie-veineuse.json`](../protocols/conditions/chronic-thromboembolie-veineuse.json) (`573` triples) — provoked vs unprovoked extended reduced-dose (`apixaban 2.5 mg BID`, `rivaroxaban 10 mg OD`), Cockcroft-Gault CrCl cutoffs (incl. dabigatran `110 mg BID >= 80 y` or `>= 75 y` w/ bleeding risk), rivaroxaban 15/20 mg with food, triple-positive APS warfarin requirement, active cancer LMWH caution, pregnancy/lactation DOAC CI.
  - [`protocols/conditions/chronic-trouble-bipolaire.json`](../protocols/conditions/chronic-trouble-bipolaire.json) (`536` triples) — lithium 12-h trough (`0.6–0.8`/`0.8–1.0 mmol/L`), eGFR/TSH/Ca2+, SADMANS/SGLT2i (`~12%` mean cohort drop, up to `25–35%` case reports), unconfirmed-stability `1.01–1.49 mmol/L` MD-review branch, valproate PPP teratogenicity CI, lamotrigine titration (`25 mg QOD x 2 wk` w/ valproate, `>= 5 d` restart, SJS/TEN 911), atypical antipsychotic metabolic/QTc/EPS/TD monitoring.
  - Cross-linked `4` matching guidelines (`guideline-insomnie-sommeil`, `guideline-maladie-coronarienne-sca`, `guideline-thromboembolie-veineuse`, `guideline-trouble-bipolaire`) and `23` drug-reference entries (`11` in `mental-health-migraine-drug-labels`, `12` in `cardiovascular-circulation-drug-labels`).
- **3 Clean-Room Retail Counter Evidence Packs (`23` packs, `356` total items, `+29` new; `29/29` verbatim quotes verified, `0` 12-word overlaps):**
  - [`protocols/clinical-evidence/piq-immunization-catchup-coadministration.json`](../protocols/clinical-evidence/piq-immunization-catchup-coadministration.json) (`10` items, `608` triples) — never restart series, same-visit `>= 2.5 cm` vs `>= 28 d` live-vaccine spacing, immunocompromise/steroid waits, RSV, `Shingrix`, `Pneu-C-20`/`21`, `Gardasil 9`, `Men-B`/`Men-C-ACWY`, `Tdap` pregnancy, Québec PQI vaccination scope.
  - [`protocols/clinical-evidence/otc-self-care-red-flag-and-nhp-triage.json`](../protocols/clinical-evidence/otc-self-care-red-flag-and-nhp-triage.json) (`10` items, `675` triples) — `< 6 yr` OTC cough/cold exclusion, dextromethorphan serotonin risk, Beers `>= 65`, pediatric fever (`5 doses/24 h` acetaminophen, `40 mg/kg/d` ibuprofen, `< 3 mo >= 38.0°C` ED), ORS/dehydration, PEG/psyllium vs docusate, loperamide exclusions/QT, lice/scabies/warts, BAK/red eye, botanicals (`St. John's Wort`, ginkgo/garlic/omega-3, ginseng, red yeast rice), split `dolutegravir` vs `bictegravir` (non-pregnant/pregnant) chelation spacing.
  - [`protocols/clinical-evidence/cold-chain-excursions-and-biosimilars-qc.json`](../protocols/clinical-evidence/cold-chain-excursions-and-biosimilars-qc.json) (`9` items, `604` triples) — MSSS PIQ `2–8°C` / DSP reporting / aluminum-adjuvanted freeze sensitivity, insulin/GLP-1 & mAb excursions, Québec biosimilar transition framework, and live Health Canada DPD-verified marketed biosimilars across `8` INNs (`adalimumab`, `etanercept`, `infliximab` incl. `REMDANTRY` formerly `INFLECTRA`, `insulin glargine`, `insulin aspart`, `insulin lispro`, `ustekinumab`, `denosumab`).

### B. Operator Decisions (#7–#9), Legacy SWM Prune (#6) & Daily Auto-Refresh Timer (#1)
- **Item #7 (RAMQ *Médicaments d'exception* Pipeline — Zero WAF Bypass, Zero Fabricated Codes):** Extended `validateRamqCodeCatalog` (`clinical/shared/protocols.mjs`), added offline outside-repo importer [`scripts/import-ramq-exception-codes.mjs`](../scripts/import-ramq-exception-codes.mjs) (`assertOutsideRepo`, RFC-4180 CSV/JSON, PII scrub), manual-drop guide [`docs/ramq-manual-drop.md`](ramq-manual-drop.md), SWM compiler flag `--only-ramq-codes` (`ramq-codes-quebec`, `145` triples, `5` verified placeholders `O`/`N`/`6`/`P`/`G`), `--push-local`/`--local` modes, `RamqCodeEntry` parity tracking, and `lookupRamqCodes` enriched into `lookup_billing_code` (preserving exact `36`-tool MCP contract).
- **Item #8 (Shortages Excluded):** Set `health-product-shortages-canada` to `status: "disabled"` in [`protocols/sources/registry.json`](../protocols/sources/registry.json) while keeping `robotsPolicy: "waf-challenge"`.
- **Item #9 (Automated Curator Double-Check):** Independent read-only Curator Reviewer audited all `10` scoped files (`PASS_WITH_FINDINGS`: `0 HIGH, 6 MEDIUM, 9 LOW`); all `6 MEDIUM` and `6 LOW` fixes were applied and re-verified while keeping `community-proposed` / `unverified`.
- **Item #6 (Legacy Dec 21 SWM Duplicate Prune):** [`scripts/prune-legacy-swm-duplicates.mjs`](../scripts/prune-legacy-swm-duplicates.mjs) cleanly superseded `32` duplicates (`7` duplicate `*Sha256` `migrated-swm-*` + `25` legacy `SafetyAlert` `migrated-legacy-swm-0061..0085`, `mixedAssets: []`), plus final `3` pure legacy `SafetyAlert` KAs (`migrated-legacy-swm-0185`, `0187`, `0190`) -> `35` `ps:SupersededMigrationAsset` tombstones total.
- **Item #1 (Daily/Weekly Auto-Refresh `systemd` Timer on `oracle`):** Deployed [`scripts/refresh-travel-advisories.mjs`](../scripts/refresh-travel-advisories.mjs), [`scripts/oracle-auto-refresh.mjs`](../scripts/oracle-auto-refresh.mjs), and LF-clean [`deploy/oracle-vps/pharmasoins-refresh.service`](../deploy/oracle-vps/pharmasoins-refresh.service) + [`deploy/oracle-vps/pharmasoins-refresh.timer`](../deploy/oracle-vps/pharmasoins-refresh.timer) (`05:15 UTC` daily, `Persistent=true`), enabled and verified live (`ok: true`, `recalls: 250`, `travel: fresh`, `parity.ok: true`, `mismatches: 0`, `duplicateHashes: 0`).

### C. Verification & Live SWM Parity Summary
- **Local Checks:** `npm run check` (`269 files OK`), `validate-protocols.mjs` (`ok: true`, `0` errors), `audit-clinical-evidence.mjs --only ... --verify-quotes` (`3/3`, `29/29` quotes, `0` overlapping shingles), `refresh-sources.mjs --check` (`152/152` fresh, `stale: 0`, `disabled: 11`, `permission-required: 0`), live citation URL check (`97/97` valid: `55` HTTP 2xx, `42` PubMed 203, `0` broken, `0` WAF), `build-pages.mjs` (`241` entries).
- **Live SWM Parity (`audit-swm-parity.mjs --ssh oracle`):** **`ok: true`, `30/30` exact matches, `mismatches: []`, `warnings: []`, `duplicateHashes: []`**, `191,994` triples, `14,882` distinct subjects (`ClinicalProtocol: 67/67`, `ClinicalGuideline: 34/34`, `ClinicalEvidenceItem: 356/356`, `SafetyAlert: 250/250`, `RamqCodeEntry: 5/5`, `TravelDestination: 57/57`, `ProductMetadata: 598`, `PracticeNote (practice-notes): 7/7`).
- **Live MCP Smoke (`https://pharmasoins.ca/mcp`):** `401` unauthenticated (`WWW-Authenticate`), `36` reader tools, `list_topics` exact counts (`67`/`356`/`250`), `4/4` new `get_protocol` `200`, `4/4` Wave 3C `semantic_clinical_search` queries hitting target packs/protocols, `lookup_billing_code` returning `ramqExceptionCodes`, PHI query fail-closed (`isError: true`), transient verification key immediately revoked.

---

## 15. Oracle VPS (`ca-montreal-1`) End-to-End Audit, Security Hardening & RAG/AI Optimization

Completed on `2026-12-25` across OS/network/systemd/Caddy/backup posture, DKG v10 SWM + Oxigraph query engine, MCP server, and sovereign clinical AI proxy (`ca-montreal-1` -> `https://direct.api.cql.ca/v1`, CA-BC ZDR).

### A. Context Graph & RAG Latency Optimization (`12x–25x` Speedup, Zero RAG Timeouts)
- **Root Causes Identified on Baseline:** Cold `/api/clinical-search` took `14,851 ms` (silently exceeding `dkg-rag.mjs` `timeoutMs = 8500` ms) and warm queries took `7,496–7,993 ms` due to (1) 60s index cache TTL, (2) zero caching on entity details, (3) 7 unindexed full-graph `FILTER(STR(?s) = ... || STRSTARTS(...))` scans over `191,994` triples, (4) sequential execution of 18 domain lookups, (5) fetching gated Wave 3A/3B indexes before checking gate terms, and (6) routing proxy RAG traffic out through Cloudflare Tunnel instead of loopback.
- **Changes Implemented:**
  - [`pharmasoins-graph.mjs`](../pharmasoins-graph.mjs): Raised default `INDEX_CACHE_TTL_MS` from `60_000` ms to `600_000` ms (configurable via `PHARMASOINS_INDEX_CACHE_TTL_MS`), added bounded `256`-entry LRU `detailEntityCache`, exported `warmPharmasoinsGraphCache` for non-blocking startup warming, replaced all 7 unindexed `STRSTARTS` entity scans with indexed 1–2 hop SPO lookups (`fetchEntitySubgraphTriples`) with triple deduplication (eliminating duplicate rows across `19` multi-version SWM root entities), moved `LP_GATE`/`PD_GATE`/`RH_GATE`/`CM_GATE` checks ahead of `fetch*Index(...)`, and parallelized `searchClinicalKnowledge` via `Promise.all`.
  - [`server.mjs`](../server.mjs): Invokes non-blocking `warmPharmasoinsGraphCache({ language: "fr" })` on startup unless `PHARMASOINS_WARM_CACHE=false`.
  - [`clinical/shared/dkg-rag.mjs`](../clinical/shared/dkg-rag.mjs): Added `isAllowedMcpEndpoint` permitting strict loopback `http://127.0.0.1:<port>` / `localhost` / `[::1]` while still blocking non-loopback HTTP/SSRF and keeping `isSafePublicHttpsUrl` strictly public HTTPS; updated proxy env on `oracle` to `PHARMASOINS_MCP_ORIGIN=http://127.0.0.1:27133` and canonical `PHARMASOINS_DKG_GRAPH_ID`.
  - [`clinical/shared/ai-provider.mjs`](../clinical/shared/ai-provider.mjs): Added zero-PHI `deriveZeroPhiPromptCacheKey(task, model, messages)` hashing strictly `role === 'system'` prompts (+ task/model) and forwarding `promptCacheKey` to CQL (`direct.api.cql.ca`).
- **Before / After Live Oracle Benchmarks:**
  - `pharyngite` cold-detail: `14,851 ms` -> `1,237 ms` (`12.0x` faster, `114,409` identical bytes)
  - `pharyngite` warm-detail: `7,496–7,993 ms` -> `305 ms` (`25.1x` faster)
  - `uti` cold-detail / warm-detail: `930 ms` / `303 ms` (`108,054` bytes)
  - `diabetes` chronic cold-detail: `1,203 ms` (`213,474` deduplicated bytes vs `331,173` duplicated pre-fix)
  - Gated `counter-matrix` / `lactation` cold-detail: `917 ms` / `694 ms`
  - End-to-end `/api/ai/analyze` (`Digby-Dart-1`, loopback RAG + SOAP): `5,825 ms`, `200 OK`, **`1,024` CQL `cachedTokens`** (previously `0`), `$0.00143 CAD`.

### B. Security, Privacy & Ops Hardening Applied on `oracle`
- **Permanently Disabled SWM Auto-Expiration:** Persisted `"sharedMemoryTtlMs": 0` and `"workspaceTtlMs": 0` via `PUT /api/settings/shared-memory-ttl`.
- **Caddy Global Zero-Access-Log ([`deploy/oracle-vps/Caddyfile`](../deploy/oracle-vps/Caddyfile)):** Added global `log default { exclude http.log.access }` so raw `:80` scanner probes no longer log remote IPs/URIs to `journald` (verified `0` `http.log.access` hits after probe while `https://api.pharmasoins.ca/api/ai/status` serves `HTTP/2 200` over `TLS 1.3` with HSTS/nosniff/DENY/no-referrer).
- **OS, SSH, Swap, Permissions & Backups:** Disabled and masked `rpcbind.socket`/`.service` (port `111` removed); hardened `sshd` (`X11Forwarding no`, `MaxAuthTries 3`, `AllowAgentForwarding no`); enabled `fail2ban` `sshd` jail (`backend = systemd`); fixed permissions (`0750` MCP dir, `0600` DKG config, `0` world-writable files under `/opt/pharmasoins`); added `/etc/logrotate.d/dkg` (`maxsize 50M`, `copytruncate`); added `4 GiB` `/swapfile` (`vm.swappiness=10`); hardened `pharmasoins-mcp.service` (`MemoryMax=1G`, `NoNewPrivileges=true`, `PrivateTmp=true`); deployed and verified daily `0600` backup timer ([`pharmasoins-backup.service`](../deploy/oracle-vps/pharmasoins-backup.service), [`pharmasoins-backup.timer`](../deploy/oracle-vps/pharmasoins-backup.timer), `22,544` bytes archive verified).
- **Verification:** `npm run check` (`269 files OK`), `100/100` unit tests passing across `19` graph/MCP/Wave/proxy suites including [`test/dkg-rag-loopback-and-cache.test.mjs`](../test/dkg-rag-loopback-and-cache.test.mjs), and `audit-swm-parity.mjs --ssh oracle` `30/30` exact (`ok: true`, `191,994` triples, `0` mismatches, `0` duplicates).
