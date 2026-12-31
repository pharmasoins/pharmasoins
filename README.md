<div align="center">

# 🩺 Pharmasoins

**Plateforme libre et gratuite pour les consultations en pharmacie communautaire au Québec**<br>
*Free, open-source community pharmacy consultation, vaccination & follow-up platform built in Quebec*

[![Site officiel](https://img.shields.io/badge/Site-pharmasoins.ca-2563eb?style=flat-square&logo=googlechrome&logoColor=white)](https://pharmasoins.ca)
[![Facebook](https://img.shields.io/badge/Communaut%C3%A9-Facebook-1877F2?style=flat-square&logo=facebook&logoColor=white)](https://www.facebook.com/profile.php?id=61597707914292)
[![Licence GPLv3](https://img.shields.io/badge/Licence-GNU%20GPLv3-0f766e?style=flat-square)](LICENSE)
[![Local-First](https://img.shields.io/badge/Confidentialit%C3%A9-Local--First%20%C2%B7%20Loi%2025-15803d?style=flat-square)](PRIVACY.md)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![Releases](https://img.shields.io/github/v/release/pharmasoins/pharmasoins?style=flat-square&label=Releases)](https://github.com/pharmasoins/pharmasoins/releases)

**[🇫🇷 Français](#-français)** · **[🇨🇦 English](#-english)** · **[🔒 Confidentialité / Privacy](PRIVACY.md)** · **[🏥 Auto-hébergement / Self-Hosting](SELF-HOSTING.md)** · **[📘 Docs](docs/)**

</div>

---

> ⚠️ **Avertissement clinique / Clinical Disclaimer:** Pharmasoins organise les renseignements fournis par le patient et facilite l’accès aux sources officielles. Il ne pose aucun diagnostic, ne réalise aucun triage automatisé et ne transmet aucune réclamation à la RAMQ. Le pharmacien demeure seul responsable de l’évaluation clinique. **Urgence : 911 · Info-Santé : 811.**
>
> *Pharmasoins structures patient-submitted information and facilitates access to official references. It does not diagnose, perform automated triage, or submit RAMQ claims. The pharmacist retains full clinical responsibility. **Emergency: 911 · Info-Santé: 811.***

---

## 🇫🇷 Français

Conçue au Québec par un pharmacien communautaire, **Pharmasoins** simplifie l’accueil patient (code QR en 8 langues, traduction clinique en français), les consultations (PL 67 / conditions mineures), la vaccination et les suivis cliniques — avec une architecture **locale par défaut** : les dossiers patients restent chiffrés dans le dossier de la pharmacie, **sans base centrale de patients** sur nos serveurs.

**Liens officiels :** [🌐 pharmasoins.ca](https://pharmasoins.ca) · [💬 Page Facebook Pharmasoins](https://www.facebook.com/profile.php?id=61597707914292) · [📦 Notes de version (FR/EN)](https://github.com/pharmasoins/pharmasoins/releases) · [🛡️ Guide RPRP / Loi 25](https://pharmasoins.ca/contrat-art77) · [📄 Fiche propriétaire (1 page)](https://pharmasoins.ca/fiche-proprietaire)

### 🏗️ Architecture sans intermédiaire (3 paliers)

Pharmasoins est un logiciel libre (**GNU GPLv3**) fourni « tel quel » (*AS-IS*, sans garantie). Le mainteneur bénévole de `pharmasoins.ca` n’exploite aucune base centrale de dossiers patients, ne détient aucune clé de déchiffrement des pharmacies et ne signe pas de mandat de fournisseur LRSSS art. 77 / Loi 25 art. 18.3.

| Palier | Usage recommandé | Transit des données | Entente requise |
| :--- | :--- | :--- | :--- |
| **1. Local hors ligne (défaut)** | Accueil QR, 67 protocoles québécois, boîte à outils (176 références), clavardage sécuritaire et agenda d’équipe, requêtes de laboratoire (OPTiLAB), avis médical, transfert d’ordonnance, dossiers locaux chiffrés, vaccination, suivis | 100 % sur le poste ou le dossier partagé de la pharmacie (AES-256-GCM) | **Aucune** |
| **2. Connexion directe pharmacie (BYOK)** | IA documentaire directe avec vrais dossiers (CQL Canada C.-B. ou Ollama / LM Studio) | Directement du navigateur vers le compte CQL de la pharmacie (`direct.api.cql.ca/v1`, épinglage C.-B. libre-service) ou IA locale | Entente directe à 2 parties (`Pharmacie ↔ CQL`) |
| **3. Auto-hébergement complet** | Déploiement interne LAN, Docker ou VPS privé avec relais SMS/courriel dédié | 100 % infrastructure de la pharmacie (`SELF_HOSTED_MODE=true`) | Gouvernance interne de la pharmacie |

> **Statut réglementaire :** Pharmasoins n’est **pas** certifié PST/TGV par Santé Québec (`realPatientReady: false`). En Mode 1 (démo publique sur `pharmasoins.ca`), un pare-feu client bloque les identifiants directs (NAM/RAMQ, nom, téléphone, courriel, code postal, date complète) avant tout appel dénominalisé.

### 🔒 Confidentialité & Sécurité (Loi 25 · LRSSS)

- **Dossier local chiffré (`PharmacyVault`) :** chiffrement côté client **AES-256-GCM + PBKDF2-SHA-256 (600 000 itérations)** dans un dossier partagé local (File System Access API sur Chrome/Edge/Brave), IndexedDB, ou serveur LAN (`scripts/pharmacy-vault-server.mjs`).
- **Codes QR chiffrés en 8 langues :**
  - *Avec affiche QR pharmacie :* enveloppe chiffrée ECDH P-256 + HKDF-SHA256 + AES-256-GCM pour la clé publique de la pharmacie, remise via boîte éphémère à connaissance nulle (TTL max 24 h, effacée dès réception) avec code QR hors ligne `PSV1:` (et mode hors ligne strict `offline=1` disponible).
  - *Sans pharmacie cible :* code QR chiffré hors ligne `PSQ1:` protégé par un code d’accès hybride aléatoire (2 mots + 5 caractères Base32, valide 7 jours), jamais inscrit dans l’URL ni sur le PNG téléchargé.
- **Sauvegardes chiffrées (`.psbackup.enc`) :** sauvegarde manuelle ou planifiée (local, NAS, OneDrive, Google Drive) avec clé de récupération `PS-…`, point de reprise automatique avant restauration et fusion/remplacement sécurisé.
- **IA souveraine canadienne & locale :**
  - *Mode 1 démo publique (dénominalisé uniquement) :* proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca`) → CQL Canada direct (`direct.api.cql.ca/v1`, Colombie-Britannique, ZDR, zéro journalisation, aucun outil Web, aucun entraînement).
  - *Mode 2 pharmacie (dossiers réels) :* connexion directe du navigateur vers le compte CQL propre à la pharmacie (épinglage matériel C.-B. en 1 clic sur `app.cql.ca/account/keys#bc-pinning`, entente directe PDF via `privacy@cql.ca`) ou IA 100 % locale (Ollama / LM Studio).
- **Indépendance — CQL Canada (`cql.ca`) :** Pharmasoins n’a **aucune affiliation commerciale, aucun partenariat, aucun parrainage et aucune commission** avec Canada Quant Labs Inc. (`cql.ca`). CQL est suggéré uniquement comme fournisseur d’IA souverain canadien pratique et très économique (environ 0,002 $ par consultation, paiement à l’usage ; tarifs et offres en vigueur sur `https://cql.ca`), avec épinglage matériel en Colombie-Britannique, ZDR et démarche directe de DPA Loi 25 / LRSSS art. 77 adaptée aux milieux de santé. L’IA locale hors ligne (Ollama, LM Studio) ou l’absence d’IA externe demeurent toujours disponibles.
- **MCP clinique sur invitation (`/mcp`) & sources vérifiables sur GitHub :** interrogation structurée sur invitation (OAuth 2.1 + code à usage unique ou jeton Bearer) des protocoles PL 67, guides INESSS/OPQ/RAMQ et données ouvertes Santé Canada DPD — aucune donnée patient n’y transite, et les fichiers JSON sources demeurent publiquement vérifiables dans [`protocols/`](protocols/).

### 🗺️ Parcours principaux sur `pharmasoins.ca`

| Route | Description |
| :--- | :--- |
| `/patient` & `/formulaire` | Parcours patient en 8 langues avec questions cliniques adaptatives et remise QR chiffrée |
| `/professionnel` & `/tableau` | Espace pharmacien : horaire, consultations, vaccination, patients, historique, Clavardage, Agenda, Boîte à outils (176 réf.), Assistant IA, Transfert, Avis médecin, Requête labo OPTiLAB, plan d’action patient et paramètres |
| `/fiche-proprietaire` | Résumé imprimable (1 page) pour pharmaciens propriétaires et RPRP |
| `/contrat-art77` | Guide RPRP, modèle sans intermédiaire et étapes d’entente directe Loi 25 / LRSSS |
| `/soins` & `/documents` | Guides de soins bilingues, politique de confidentialité et documentation publique |
| `/faq` · `/commentaires` · `/don` | Foire aux questions, commentaires utilisateurs et soutien volontaire (Stripe) |

---

## 🇨🇦 English

Built in Quebec by a community pharmacist, **Pharmasoins** streamlines patient intake (8-language QR form with automatic French clinical translation), consultations (Quebec Bill 67 / minor ailments), vaccination clinics, and clinical follow-ups — using a **local-first, zero-central-patient-database** architecture where clinical records stay encrypted inside the pharmacy’s own folder.

**Official Links:** [🌐 pharmasoins.ca](https://pharmasoins.ca) · [💬 Pharmasoins Facebook Page](https://www.facebook.com/profile.php?id=61597707914292) · [📦 Bilingual Releases (FR/EN)](https://github.com/pharmasoins/pharmasoins/releases) · [🛡️ Privacy Officer Guide](https://pharmasoins.ca/contrat-art77) · [📄 1-Page Owner Summary](https://pharmasoins.ca/fiche-proprietaire)

### 🏗️ Zero-Intermediary Architecture (3 Deployment Tiers)

Pharmasoins is free open-source software (**GNU GPLv3**) provided **AS-IS**, without warranty. The volunteer maintainer of `pharmasoins.ca` operates no central patient database, holds zero pharmacy decryption keys, and does not sign LRSSS s. 77 / Quebec Law 25 s. 18.3 service-provider mandates.

1. **Tier 1 — Local-First Offline (Default):** Client-side encrypted `PharmacyVault` (AES-256-GCM + PBKDF2-SHA-256, 600,000 iterations) stored in a local shared folder (File System Access API), browser IndexedDB, or optional LAN server (`scripts/pharmacy-vault-server.mjs`). Includes 67 Quebec clinical protocols, a 176-reference clinical toolbox, secure local team chat and agenda, OPTiLAB lab requisitions (condition auto-fill or AI suggestions), prescriber notices, prescription transfers, vaccination clinic scheduler, follow-ups, and encrypted `.psbackup.enc` backups. **No external agreement required.**
2. **Tier 2 — Direct Pharmacy Connections (BYOK):** For optional AI clinical drafting on real dossiers, the pharmacy connects directly from its browser to its own **CQL Canada** account (`https://direct.api.cql.ca/v1`, self-serve fail-closed BC hardware pinning at `app.cql.ca/account/keys#bc-pinning`, direct two-party Law 25 / LRSSS PDF DPA via `privacy@cql.ca`) or runs **100% local offline AI** (Ollama / LM Studio) — zero intermediary transit through `api.pharmasoins.ca`.
   - **CQL independence (`cql.ca`):** Pharmasoins has **zero commercial affiliation, partnership, sponsorship, or commission** with Canada Quant Labs Inc. (`cql.ca`). CQL is suggested solely as a practical, very cost-efficient sovereign Canadian AI provider (about $0.002 per consultation, pay-as-you-go; current rates and offers on `https://cql.ca`), with British Columbia hardware pinning, ZDR, and a direct Law 25 / LRSSS art. 77 DPA workflow suitable for healthcare settings. Local offline AI (Ollama, LM Studio) or no external AI remains always available.
3. **Tier 3 — Full Self-Hosting (LAN / Docker / Private VPS):** Run the full stack, optional encrypted sync, and private SMS/email relay (`SELF_HOSTED_MODE=true`) on pharmacy-controlled infrastructure. See [`SELF-HOSTING.md`](SELF-HOSTING.md).

> **Regulatory Notice:** Pharmasoins is **not** PST/TGV certified by Santé Québec (`realPatientReady: false`). Public demo mode on `pharmasoins.ca` is strictly for de-identified reference queries with a client-side PII firewall.

---

## 📁 Structure du dépôt / Repository Layout

| Dossier / Folder | Rôle / Purpose |
| :--- | :--- |
| `site/` | Pages publiques, formulaire patient (`intake.js`), remise QR (`remise.js`), dossier chiffré (`pharmacy-vault.js`), tableau de bord (`tableau.html`, `tableau.js`, `tableau.css`, `clinical-docs-view.js`) |
| `clinical/shared/` | Chiffrement WebCrypto (`vault-crypto.mjs`), protocoles PL 67, règles AQPP/RAMQ, documents cliniques (`clinical-docs.mjs`), client BYOK CQL/local (`byok-client.mjs`), assistant IA dépersonnalisé |
| `protocols/` | Protocoles cliniques québécois, codes RAMQ, données vaccinales PIQ, fiches médicaments et registre de sources ouvertes |
| `deploy/oracle-vps/` | Serveur souverain Montréal (`web-server.mjs`, SQLite WAL, WebSocket in-process) et unités systemd durcies |
| `proxy/` & `functions/` | Proxy IA dépersonnalisé Montréal (`ca-montreal-1`) et points d’accès serveur optionnels (`/api/ai/*`, `/api/remote-vault/*`, `/mcp`, `/api/donate/*`) |
| `scripts/` | Build statique (`build-pages.mjs`), serveur LAN (`pharmacy-vault-server.mjs`), vérifications (`check.mjs`), santé VPS (`oracle-healthcheck.mjs`) et synchronisation des notes de version |
| `docs/` | Guides Loi 25 / EFVP, gouvernance RPRP, sécurité et architecture |
| `test/` | Tests unitaires Node (`node --test`) et suites E2E navigateur Playwright (accessibilité WCAG 2.1 AA clair/sombre) |

---

## 🛠️ Développement et vérification / Local Development & Verification

Prérequis / Prerequisite: **Node.js 22+**.

```sh
# 1. Installer les dépendances / Install dependencies
npm install

# 2. Vérifier la syntaxe, les notes de version et générer dist/
npm run check

# 3. Lancer la suite de tests CI / Run CI test suite
npm run test:ci

# 4. Vérifier la qualité UI / Run deterministic UI lint
npm run lint:ui

# 5. Aperçu local du site / Local preview server
node scripts/local-preview.mjs
```

Suites navigateur Playwright / Playwright E2E suites:

```sh
node test/browser-check.mjs
node test/redesign-browser.mjs
node test/ai-intake-browser.mjs
node test/vault-sync-browser.mjs
node test/consultation-handoff-browser.mjs
node test/consultation-s5a-browser.mjs
```

---

## 🔐 Variables d’environnement & Sécurité / Environment & Security

- Configuration : consultez [`.env.example`](.env.example) (aucun secret n’est jamais versionné).
- Sécurité & divulgation responsable : [`SECURITY.md`](SECURITY.md) · [`PRIVACY.md`](PRIVACY.md) · [`CONTRIBUTING.md`](CONTRIBUTING.md).
- Licence : **GNU GPLv3** (`GPL-3.0-or-later`) — Copyright © 2026 Pharmasoins / brxtrac et contributeurs. Les extraits et références de tiers conservent leurs propres licences et droits d’auteur.
