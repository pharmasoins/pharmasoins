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
- Le miroir distant chiffré (`/api/remote-vault/*`, Cloudflare D1 + R2 optionnel) est
  **désactivé par défaut** et ne reçoit que des paquets chiffrés par le client, sans clé de
  déchiffrement.
- L'affiche QR de salle d'attente n'utilise qu'une **file éphémère à connaissance nulle**
  (ECDH P-256 + HKDF-SHA256 + AES-256-GCM, TTL maximale de 24 h), effacée dès la récupération par
  le tableau de bord de la pharmacie, avec repli hors ligne `PSV1:`/`PSQ1:`.

## 2. Assistance par intelligence artificielle

### 2.1 Mode 1 (Référence publique) et Mode 2 (Pharmacie directe BYOK)

Pharmasoins fonctionne selon une **architecture sans intermédiaire à deux modes** (voir [`SELF-HOSTING.md`](SELF-HOSTING.md)) :

- **Mode 1 — Référence publique (`pharmasoins.ca`, par défaut) :** strictement réservé aux requêtes cliniques dénominalisées et aux essais synthétiques. Un pare-feu client synchrone (`/relay/v1/pii-guard.js`) bloque les identifiants directs (NAM/RAMQ, téléphone, courriel, code postal, nom, date complète) avant tout appel vers le proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only sans proxy Cloudflare) et **CQL Canada (`https://direct.api.cql.ca/v1`, Colombie-Britannique, `Digby-Dart-1` / *Approfondi* `DeepSeek-V4.1-Flash-1214`, ZDR 0 jour, aucun outil web externe, aucun entraînement)**. Les SMS hébergés partagés (Telnyx) sont **désactivés** sur l'instance publique (`SELF_HOSTED_MODE=false`).
- **Mode 2 — Pharmacie directe (BYOK, pour les dossiers réels) :** la pharmacie contracte directement avec **Canada Quant Labs Inc.** (et optionnellement **Telnyx LLC** pour les SMS génériques sans PHI) et saisit ses propres clés localement dans **Paramètres → Connexions Pharmacie (BYOK)**. Les requêtes partent **directement du navigateur** vers `https://direct.api.cql.ca/v1` (avec sel aléatoire de 128 bits `prompt_cache_key` et vérification des en-têtes `X-CQL-Serving-Region: CA-BC` / `X-CQL-Capacity-Class: cql-hardware`) et vers `https://api.telnyx.com/v2/messages` (ou un relais personnel de la pharmacie), **sans jamais transiter par `api.pharmasoins.ca`**.
- **Continuité hors ligne :** lorsque l'IA externe est désactivée, indisponible (ex. fail-closed HTTP `503`) ou atteint le plafond budgétaire (`503 ai-budget-exceeded`), les **protocoles cliniques locaux** demeurent disponibles hors ligne sans transmission externe.
- **Variables de configuration serveur** (jamais exposées au navigateur ni dans `dist/`) : `AI_PROVIDER=cql`, `CQL_BASE_URL=https://direct.api.cql.ca/v1`, `CQL_API_KEY`, `CQL_COMPLEX_MODEL=Digby-Dart-1`, `CQL_LIGHT_MODEL=Digby-Dart-1`, `CQL_DEEP_MODEL=DeepSeek-V4.1-Flash-1214`, `CQL_COMPLEX_REASONING_EFFORT=low`, `CQL_LIGHT_REASONING_EFFORT=off`, `CQL_MAX_TOKENS_COMPLEX=8192`, `CQL_REQUIRE_PROVENANCE_HEADERS=true`, `SELF_HOSTED_MODE=false`.

Le mainteneur de `pharmasoins.ca` n'agit pas comme intermédiaire LRSSS art. 77 pour les dossiers patients de pharmacies partenaires (voir [`docs/contrat-art77-modele.md`](docs/contrat-art77-modele.md)). Comme l'inférence CQL s'exécute en **Colombie-Britannique (hors Québec)**, chaque pharmacie conclut directement son EFVP (art. 17 Loi 25 / art. 78 LRSSS) et son DPA auprès de `privacy@cql.ca` (voir [`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md) et [`docs/oracle-vps-cql-runbook.md`](docs/oracle-vps-cql-runbook.md)). Une pharmacie qui choisit l'hébergement local (`Ollama`/`vLLM`/`llama.cpp`) ou désactive l'IA externe évite tout traitement hors Québec.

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

### 2.4 Point de terminaison auto-hébergé optionnel (navigateur uniquement)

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

- **Cloudflare** : distribution du site statique (TLS), Workers/Pages, D1 et Durable Objects pour
  la file éphémère et le miroir chiffré optionnel. Les paquets sont chiffrés par le client.
- **Proxy Montréal (`ca-montreal-1`) + CQL Canada (`direct.api.cql.ca`)** : inférence clinique souveraine directe non-Cloudflare (`Digby-Dart-1`, option *Approfondi* `DeepSeek-V4.1-Flash-1214`, Colombie-Britannique, **ZDR**, zéro journalisation des contenus sur le proxy, aucun outil web externe, aucun entraînement).
- **Service d'envoi de courriel transactionnel** : utilisé uniquement pour un lien de reprise
  opaque (`#case=`/`#r=`), sans donnée clinique ni code d'accès.
- **Google Places API** : restreint à la recherche d'adresses publiques de pharmacies lors de l'inscription pharmacie (désactivé pour les adresses personnelles des patients sur `/formulaire`), clé strictement côté serveur.
- **Fournisseur de messages textes (SMS)** : utilisé uniquement lorsque la pharmacie déclenche l'envoi facultatif d'un lien direct vers le formulaire (affiche QR générique de la pharmacie) ; seuls le numéro de téléphone du destinataire, le nom de la pharmacie et l'URL publique générique du formulaire sont transmis (zéro donnée clinique, aucun motif ni code d'accès personnel).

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
la pharmacie, son dossier local chiffré (plus, uniquement en cas d'hébergement relais privé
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

Pharmasoins is a free, open-source (GPL-3.0-or-later) local-first platform built in Quebec.
Pharmacy records stay in each pharmacy's own encrypted local folder; there is no central patient
database. When AI assistance is enabled, inference routes directly from the pharmacy browser to a
**Montréal, QC proxy (`ca-montreal-1`, `api.pharmasoins.ca`, DNS-Only)** and onward to **CQL Canada's
direct non-Cloudflare ZDR endpoint (`https://direct.api.cql.ca/v1`, British Columbia, `Digby-Dart-1`,
optional *Approfondi* `DeepSeek-V4.1-Flash-1214`)** with zero prompt/output logging on disk, no
external web tools, and zero training; when external AI is disabled or unavailable, local Quebec
clinical protocols remain available offline. **Because CQL inference executes in British Columbia
outside Québec, a documented Law 25 s. 17 / LRSSS s. 78 PIA/EFVP and vendor DPA (`privacy@cql.ca`)
apply** unless browser-only self-hosted inference or offline mode is used. Browser voice dictation
(`SpeechRecognition`), automated clinical triage, AI treatment plans (`planRapide`), and dosing
calculators are disabled so AI features stay strictly limited to documentation support (always
keeping **911** / **Info-Santé 811** notices). Client-side scrubbing before `/api/ai/questions` and
two technical minimization layers (local identifier separation with 5-year age bands plus an
outbound regex/literal/contextual firewall) reduce direct identifiers before inference, which is
**technical minimization rather than legal anonymization under Law 25 or LRSSS**; clinicians must
still review free text before sending.
Pharmacies may optionally use a browser-only self-hosted OpenAI-compatible endpoint (Ollama / vLLM /
llama.cpp with `OLLAMA_ORIGINS=https://pharmasoins.ca`), keeping requests on their own
infrastructure under their own Law 25 / LRSSS duties. First-party aggregate zero-PHI technical
counters (`/api/usage/beacon`) may run with zero third-party ad trackers and can be opted out in
Settings or via strict offline mode. Pharmasoins does not claim Law 25, LRSSS, PIPEDA, HIPAA or
GDPR certification.
