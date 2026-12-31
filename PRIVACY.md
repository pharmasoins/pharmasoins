# Politique de confidentialité — Pharmasoins

_Dernière mise à jour : décembre 2026._

Pharmasoins est une plateforme gratuite et open source (licence **GNU GPLv3**, `GPL-3.0-or-later`)
conçue au Québec pour préparer des consultations en pharmacie communautaire, la vaccination et les
suivis cliniques. Ce document décrit les pratiques de confidentialité du **site public et du
logiciel**. Il ne remplace ni les obligations propres à chaque pharmacie, ni une évaluation des
facteurs relatifs à la vie privée (EFVP), ni un avis juridique.

> **Portée.** Pharmasoins n'est pas un dossier patient central. Les dossiers cliniques demeurent
> dans le dossier local chiffré de chaque pharmacie. Pharmasoins ne se déclare **pas** certifié
> Loi 25, LRSSS, PIPEDA, HIPAA ou RGPD, et ne prétend pas être hébergé entièrement au Québec.

## 1. Architecture locale par défaut (local-first)

- Le patient remplit le formulaire dans son navigateur ; ses réponses restent sur son appareil
  jusqu'à la remise au comptoir.
- La pharmacie conserve ses dossiers, suivis et dossiers de vaccination dans **son propre dossier
  chiffré** (AES-256-GCM, PBKDF2-SHA256 à 600 000 itérations), sur un dossier partagé, un NAS ou un
  serveur LAN, sous ses propres clés.
- Aucune base centrale de dossiers patients ni copie en clair n'est conservée sur les serveurs de
  Pharmasoins.
- Le miroir distant chiffré (`/api/remote-vault/*`, hébergé directement à **Montréal, Québec — `ca-montreal-1`**, SQLite WAL + stockage local chiffré, sans proxy Cloudflare) est
  **désactivé par défaut** et ne reçoit que des paquets chiffrés par le client, sans clé de
  déchiffrement.
- L'affiche QR de salle d'attente n'utilise qu'une **file éphémère à connaissance nulle**
  (ECDH P-256 + HKDF-SHA256 + AES-256-GCM, TTL maximale de 24 h), effacée dès la récupération par
  le tableau de bord de la pharmacie, avec repli hors ligne `PSV1:`/`PSQ1:`.

## 2. Assistance par intelligence artificielle

### 2.1 Mode 1 (Référence publique) et Mode 2 (Pharmacie directe BYOK)

Pharmasoins fonctionne selon une **architecture sans intermédiaire à deux modes** (voir [`SELF-HOSTING.md`](SELF-HOSTING.md)) :

- **Mode 1 — Référence publique (`pharmasoins.ca`, par défaut) :** strictement réservé aux requêtes cliniques dénominalisées et aux essais synthétiques. Un pare-feu client synchrone (`/relay/v1/pii-guard.js`) bloque les identifiants directs (NAM/RAMQ, téléphone, courriel, code postal, nom, date complète) avant tout appel vers le proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only sans proxy Cloudflare) et **CQL Canada (`https://direct.api.cql.ca/v1`, Colombie-Britannique, `Digby-Dart-1` / *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR 0 jour, aucun outil web externe, aucun entraînement)**. Les SMS hébergés partagés (Telnyx) sont **désactivés** sur l'instance publique (`SELF_HOSTED_MODE=false`).
- **Mode 2 — Pharmacie directe (BYOK, pour les dossiers réels) :** la pharmacie contracte directement avec **Canada Quant Labs Inc.** (épinglage matériel C.-B. libre-service sur `https://app.cql.ca/account/keys#bc-pinning` + entente PDF directe via `privacy@cql.ca`, et optionnellement un fournisseur SMS direct tel que Pingram Canada, ClickSend, VoIP.ms ou Telnyx pour un lien générique sans PHI) et saisit ses propres clés localement dans **Paramètres → IA clinique / SMS**. Les requêtes partent **directement du navigateur** vers `https://direct.api.cql.ca/v1` (vérification préalable sans jeton `GET /v1/auth/key`, sel aléatoire de 128 bits `prompt_cache_key`, en-têtes `X-CQL-Serving-Region: CA-BC` / `X-CQL-Capacity-Class: cql-hardware`), **sans jamais transiter par `api.pharmasoins.ca`**.
- **Continuité hors ligne :** lorsque l'IA externe est désactivée, indisponible (ex. fail-closed HTTP `503`) ou atteint le plafond budgétaire (`503 ai-budget-exceeded`), les **protocoles cliniques locaux** demeurent disponibles hors ligne sans transmission externe.
- **Variables de configuration serveur** (jamais exposées au navigateur ni dans `dist/`) : `AI_PROVIDER=cql`, `CQL_BASE_URL=https://direct.api.cql.ca/v1`, `CQL_API_KEY`, `CQL_COMPLEX_MODEL=Digby-Dart-1`, `CQL_LIGHT_MODEL=Digby-Dart-1`, `CQL_DEEP_MODEL=DeepSeek-V4.1-Flash-1214`, `CQL_COMPLEX_REASONING_EFFORT=low`, `CQL_LIGHT_REASONING_EFFORT=off`, `CQL_MAX_TOKENS_COMPLEX=8192`, `CQL_REQUIRE_PROVENANCE_HEADERS=true`, `SELF_HOSTED_MODE=false`.

Le mainteneur de `pharmasoins.ca` n'agit pas comme intermédiaire LRSSS art. 77 pour les dossiers patients de pharmacies partenaires (voir [`docs/contrat-art77-modele.md`](docs/contrat-art77-modele.md)). Comme l'inférence CQL s'exécute en **Colombie-Britannique (hors Québec)**, chaque pharmacie conclut directement son EFVP (art. 17 Loi 25 / art. 78 LRSSS) et son DPA auprès de `privacy@cql.ca` (voir [`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md) et [`docs/oracle-vps-cql-runbook.md`](docs/oracle-vps-cql-runbook.md)). Une pharmacie qui choisit l'hébergement local (`Ollama`/`vLLM`/`llama.cpp`) ou désactive l'IA externe évite tout traitement hors Québec.

**Indépendance et absence d’affiliation (CQL Canada) :** Pharmasoins n’a **aucune affiliation commerciale, aucun partenariat, aucun parrainage et aucune commission** avec Canada Quant Labs Inc. (`cql.ca`). CQL est suggéré uniquement pour son infrastructure canadienne souveraine épinglée en Colombie-Britannique, sa conservation zéro (ZDR), sa démarche directe de DPA Loi 25 / LRSSS art. 77 adaptée aux milieux de santé et son coût très bas d’environ 0,002 $ par consultation (paiement à l’usage ; tarifs et offres en vigueur sur `https://cql.ca`). L’IA locale (Ollama / LM Studio) ou le mode hors ligne sans IA externe demeurent toujours disponibles.

### 2.2 Clés BYOK strictement locales et fonctionnement sans IA

En **Mode 2 (BYOK)**, les clés API de la pharmacie (`cqlApiKey`, `telnyxApiKey`) sont stockées exclusivement côté client (chiffrées dans `PharmacyVault` en AES-256-GCM ou en session navigateur) et **ne sont jamais envoyées vers `api.pharmasoins.ca`** ni acceptées par `/api/ai/*`. Un bouton **Effacer les clés locales** réinitialise immédiatement le poste. Toutes les fonctions cliniques de base, la saisie structurée, les suivis, la vaccination et les protocoles locaux demeurent pleinement utilisables **sans IA**.

### 2.3 Minimisation technique avant l'inférence (et retrait de la dictée vocale)

Aucun texte n'est envoyé tel quel sans filtrage préalable. Plusieurs couches de **minimisation
technique** s'appliquent avant tout appel au modèle :

1. **Filtrage côté client avant `/api/ai/questions`** — le texte libre saisi dans le motif du
   formulaire patient ou de la saisie assistée est d'abord nettoyé localement dans le navigateur par
   `stripIdentifiersForInference` / `scrubOutboundText` (`/relay/v1/privacy-pipeline.js`) pour retirer
   les identifiants saisis avant l'envoi.
2. **Séparation locale des identifiants** — le nom, le numéro d'assurance maladie (RAMQ), la date
   de naissance, les coordonnées (téléphone, courriel) et l'adresse **ne quittent jamais
   l'appareil**. L'âge est remplacé par une **bande de 5 ans** ; les identifiants structurés sont
   conservés localement pour le pharmacien et recomposés localement après l'inférence.
3. **Pare-feu de sortie (PII firewall)** — avant chaque inférence clinique, un filtre par
   **expressions régulières**, **correspondance littérale** et **heuristique contextuelle de noms**
   retire les identifiants structurés et motifs connus du texte sortant.

**Distinction juridique explicite et limites :** cette minimisation technique réduit les
identifiants directs, mais ne constitue **pas** une anonymisation juridique irréversible au sens de
la Loi 25 ni de la LRSSS (un récit clinique détaillé ou un nom de tiers non reconnu peut demeurer
identifiant). Le pharmacien doit vérifier les champs de texte libre avant l'envoi. Les captures
d'écran ne sont pas nettoyées automatiquement au-delà des métadonnées EXIF (retirées sur
l'appareil par réencodage canvas) : **l'analyse d'images par vision demeure désactivée** pour les
appels infonuagiques. La **dictée vocale par navigateur (`SpeechRecognition`) a été entièrement
retirée** afin d'éviter toute transmission audio vers des serveurs tiers de navigateur.

### 2.4 Adresse auto-hébergée optionnelle (navigateur uniquement)

Une pharmacie peut plutôt activer, **en option**, un point de terminaison **auto-hébergé compatible
OpenAI** exécuté **uniquement dans son navigateur** :

- Ollama, vLLM ou llama.cpp, appelé par `fetch` direct depuis le navigateur du poste de travail ;
- pour Ollama, l'origine du site doit être autorisée côté serveur local avec
  `OLLAMA_ORIGINS=https://pharmasoins.ca` ;
- dans ce mode, les requêtes **restent sur l'infrastructure de la pharmacie** et ne transitent pas
  par Pharmasoins.

Cette option ne constitue pas une certification. La pharmacie demeure responsable de ses propres
obligations **Loi 25** et **LRSSS**, y compris son **EFVP**, la sécurité de son réseau local, ses
journaux, ses sauvegardes et la configuration de son modèle.

## 3. Fournisseurs techniques et hébergement

- **Hébergement principal à Montréal, Québec (`ca-montreal-1`, Oracle Cloud Infrastructure, Caddy TLS 1.3 + SQLite WAL, zéro proxy Cloudflare)** : distribution du site statique, file QR éphémère à connaissance nulle (`public_inbox`, effacée dès récupération ou après 24 h max) et miroir distant chiffré optionnel (`/api/remote-vault/*`, désactivé par défaut). Les paquets sont chiffrés dans le navigateur avant envoi ; le serveur ne détient aucune clé de déchiffrement et aucune base centrale de dossiers patients n'existe sur `pharmasoins.ca`. *(Note transparente : la société mère Oracle Corporation étant américaine, le risque résiduel lié aux lois étrangères comme le US CLOUD Act est documenté dans [`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md) ; le mode hors ligne strict ou l'auto-hébergement LAN élimine tout transit externe. Cloudflare n'assure que le DNS non proxifié et le routage courriel non clinique.)*
- **Mode 1 uniquement — Proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca`) + CQL Canada (`direct.api.cql.ca`)** : réservé aux requêtes publiques dénominalisées et essais sans identifiants (`Digby-Dart-1`, option *Approfondi* `DeepSeek-V4.1-Flash-1214`, Colombie-Britannique, **ZDR**, zéro journalisation des contenus sur le proxy, aucun outil web externe, aucun entraînement). En **Mode 2 (vrais patients)**, le navigateur appelle directement `https://direct.api.cql.ca/v1` avec la clé propre à la pharmacie (ou une IA locale hors ligne), sans jamais passer par `api.pharmasoins.ca`.
- **Courriel et SMS hébergés partagés — désactivés sur `pharmasoins.ca` (`SELF_HOSTED_MODE=false`)** : sur l'instance publique, `/api/direct-link` (SMS et courriel), `/api/email-receipt` et `/api/telnyx/fax-webhook` répondent fail-closed (`HTTP 503`). Les pharmacies utilisent leur propre messagerie courriel, le copier-coller vers leur logiciel de pharmacie, leur propre compte SMS direct côté navigateur (Pingram Canada, ClickSend, VoIP.ms, Telnyx — lien générique sans PHI uniquement), ou déploient leur propre serveur privé (`SELF_HOSTED_MODE=true`). Le formulaire public `/commentaires` utilise Resend uniquement pour des commentaires produits non cliniques filtrés contre les renseignements personnels (PII).
- **Google Places API** : restreint à la recherche d'adresses publiques de pharmacies lors de la configuration pharmacie (désactivé pour les adresses personnelles des patients sur `/formulaire`), clé strictement côté serveur.

L'inventaire détaillé, les questions de contrat/DPA et les cases à cocher avant activation avec de
vrais patients figurent dans [`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md).

## 4. Témoins, stockage local et compteurs techniques

Aucun témoin publicitaire ni traceur tiers commercial n'est utilisé ; aucune bannière de témoins
publicitaires n'est affichée. Des **compteurs techniques agrégés de première partie sans donnée
patient** (`site/usage-beacon.js` → `/api/usage/beacon`, marqueurs hachés à sens unique sans IP ni
identifiant clinique) peuvent comptabiliser l'usage technique global (ex. dossiers créés, suivis),
sauf si la pharmacie active le mode hors ligne strict ou désactive l'option dans **Paramètres →
Statistiques d’usage anonymes** (`ps_usage_telemetry_opt_out_v1`). Le navigateur enregistre uniquement
ce qui est strictement nécessaire : langue, thème, préférence de compteurs techniques, brouillon
temporaire sans RAMQ (`ps_consultation_draft_v1`), reçus locaux (`pharmasoins.handoffs.v1`) et, pour
la pharmacie, son dossier local chiffré (ainsi que, uniquement en cas d'hébergement relais privé
optionnel ou d'accès à distance facultatif, les témoins techniques `HttpOnly; Secure; SameSite=Strict`).
Ces données peuvent être effacées en tout temps.

## 5. Vos droits et recours

Vous pouvez exercer vos droits d'**accès**, de **rectification** et de **suppression** :

- directement dans votre navigateur (patient) ;
- auprès de la pharmacie qui détient votre dossier local ;
- ou en écrivant au responsable de la protection des renseignements personnels (RPRP) du projet
  pour toute question sur le site public.

Vous pouvez demander une évaluation des facteurs relatifs à la vie privée (EFVP) et porter plainte
à la **Commission d'accès à l'information du Québec**. Chaque pharmacie agit de façon indépendante
pour ses dossiers patients. L'applicabilité de la **Loi sur les renseignements de santé et de
services sociaux (LRSSS)** relève de l'organisation de santé utilisatrice.

Contact : **Responsable de la protection des renseignements personnels — Projet Pharmasoins**,
[confidentialite@pharmasoins.ca](mailto:confidentialite@pharmasoins.ca) ou
[contact@pharmasoins.ca](mailto:contact@pharmasoins.ca). N'envoyez jamais de renseignements de santé
ni de pièce jointe clinique par courriel.

## 6. Sécurité, incidents et limites

Le chiffrement du transport (TLS) et le chiffrement au repos ne remplacent pas la sécurité physique
et informatique des appareils. En cas d'incident de confidentialité affectant des renseignements
détenus par une pharmacie, celle-ci demeure responsable de ses dossiers locaux et de ses
obligations de signalement ; tout incident concernant l'infrastructure publique serait évalué et
communiqué promptement.

## 7. Avertissement clinique

Pharmasoins organise les renseignements fournis par le patient et facilite l'accès aux sources
officielles uniquement à titre d'aide documentaire. Il n'effectue aucun triage d'urgence automatisé,
ne produit aucun plan de traitement ni calculateur posologique, ne pose aucun diagnostic, ne constitue
pas un avis médical et ne transmet aucune réclamation à la RAMQ. Le pharmacien demeure seul
responsable de l'évaluation clinique au comptoir. En cas d'urgence : **911**. Situations non
urgentes : **Info-Santé 811**.

---

## English summary

Pharmasoins is a free, open-source (`GPL-3.0-or-later`, provided **AS-IS, NO WARRANTY**) local-first
platform built in Quebec under a **Zero-Intermediary Architecture**. Pharmacy records stay in each
pharmacy's own encrypted local folder; there is no central patient database on `pharmasoins.ca`, and
the volunteer maintainer never holds patient files or signs LRSSS s. 77 / Law 25 s. 18.3 processor
mandates.
- **Mode 1 (Public Reference / Demo on `pharmasoins.ca`):** strictly de-identified clinical queries
  only (synchronous client-side PII blocker). Routes via the Montréal, QC proxy (`ca-montreal-1`,
  `api.pharmasoins.ca`, DNS-Only, zero disk content logging) to CQL Canada (`https://direct.api.cql.ca/v1`,
  British Columbia, ZDR, zero training, zero external web tools). Shared hosted SMS, receipt email,
  and fax webhooks are **disabled** on `pharmasoins.ca` (`SELF_HOSTED_MODE=false`, HTTP `503`).
- **Mode 2 (Real Patients — Direct Pharmacy BYOK):** clinical AI requests go **directly from the
  pharmacy browser** to the pharmacy's own **CQL Canada** account (`https://direct.api.cql.ca/v1`,
  requiring a direct 2-party DPA via `privacy@cql.ca` and Law 25 s. 17 / LRSSS s. 78 EFVP), or to a
  **local self-hosted server** (Ollama / LM Studio / vLLM / llama.cpp with
  `OLLAMA_ORIGINS=https://pharmasoins.ca`), or stay **100% offline** with local Quebec clinical
  protocols — **zero real patient payloads transit `api.pharmasoins.ca`**.
- **Mode 3 (Full Self-Hosted):** pharmacies can self-host the entire GNU GPLv3 stack on their own
  LAN/VPS (`scripts/pharmacy-vault-server.mjs`, optional `SELF_HOSTED_MODE=true`).
- **CQL independence (`cql.ca`):** Pharmasoins has **zero commercial affiliation, partnership, sponsorship,
  or commission** with Canada Quant Labs Inc. (`cql.ca`). CQL is suggested solely for its sovereign
  Canadian BC-pinned ZDR infrastructure, direct Law 25 / LRSSS art. 77 DPA workflow suited to healthcare
  settings, and low ~$0.002 per consultation cost (pay-as-you-go; current rates on `https://cql.ca`).
  Local offline AI (Ollama, LM Studio) or no external AI remains always available.

Browser voice dictation (`SpeechRecognition`), automated clinical triage, AI treatment plans
(`planRapide`), and dosing calculators are disabled so AI stays strictly limited to documentation
support (always keeping **911** / **Info-Santé 811** notices). Technical identifier minimization is
**not** legal anonymization under Law 25 or LRSSS; clinicians must review free text before sending.
First-party aggregate zero-PHI technical counters (`/api/usage/beacon`) may run with zero third-party
ad trackers and can be opted out in Settings or via strict offline mode. Pharmasoins does not claim
Law 25, LRSSS, PIPEDA, HIPAA, Santé Québec PST/TGV, or GDPR certification.
