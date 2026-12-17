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

### 2.1 Fournisseur géré unique : AWS Bedrock Canada (Montréal et Calgary au Canada)

Lorsque l'assistance IA est utilisée, l'inférence gérée demeure **au Canada** exclusivement sur **AWS Bedrock Canada** (sans aucun repli infonuagique tiers) :

- **Fournisseur géré : AWS Bedrock Canada**, ancré dans `ca-central-1` (**Montréal, Québec**), avec deux modes configurables :
  - **Profils d'inférence géographique Canada (`ca.*`, actifs par défaut sur `pharmasoins.ca` avec `BEDROCK_STRICT_MONTREAL=false` et `ca.amazon.nova-lite-v1:0`)** : AWS Bedrock `ca-central-1` exige les profils géographiques `ca.*` pour les appels à la demande des modèles Nova Lite et Claude, ce qui achemine les requêtes exclusivement au Canada entre **`ca-central-1` (Montréal, Québec)** et **`ca-west-1` (Calgary, Alberta)** selon la charge (`ca.amazon.nova-lite-v1:0`, `ca.anthropic.claude-haiku-5-5`, `ca.anthropic.claude-sonnet-5-5`). Comme Calgary est située **hors Québec**, le recours aux profils `ca.*` constitue une communication hors Québec exigeant une évaluation des facteurs relatifs à la vie privée (EFVP) et un encadrement contractuel conformes à **l'article 17 de la Loi 25** et à **l'article 78 de la LRSSS** avant utilisation avec de vrais patients ;
  - **Mode strict Montréal optionnel (`BEDROCK_STRICT_MONTREAL=true` sur déploiement auto-hébergé)** : bloque tout profil `ca.*` et n'accepte qu'un identifiant de modèle régional unique à Montréal (`ca-central-1`), **sans routage vers Calgary ni repli externe**, lorsque le modèle choisi prend en charge l'inférence directe à la demande dans `ca-central-1` ;
  - appels **sans état** via l'API Bedrock Converse, rétention zéro au niveau du compte (**Zero Data Retention, `mode = none`**) vérifiée, journalisation des invocations désactivée, entente **AWS HIPAA BAA** acceptée et aucun cache ni entraînement ;
  - identifiants IAM (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) détenus exclusivement comme **secrets Worker/Pages** et jamais exposés au navigateur ni dans `dist/`.
- **Aucun repli infonuagique tiers :** en cas d'indisponibilité AWS Bedrock, le système se replie uniquement sur les **protocoles cliniques locaux hors ligne** (ou sur le serveur local auto-hébergé choisi par la pharmacie). Google Cloud Vertex AI a été entièrement retiré afin d'éliminer toute rétention résiduelle pouvant atteindre 30 jours sans approbation ZDR entreprise.
- Variables de routage non secrètes documentées dans `.env.example` et `cloudflare/wrangler*.toml` : `AI_DEFAULT_PROVIDER=bedrock-canada`, `BEDROCK_STRICT_MONTREAL=false`, `BEDROCK_REGION=ca-central-1`, `BEDROCK_MODEL_ID=ca.amazon.nova-lite-v1:0`.

Une pharmacie qui utilise les profils `ca.*` (routage potentiel vers `ca-west-1` Calgary) ou configure son propre point de terminaison hors Québec doit réaliser son EFVP (art. 17 Loi 25 / art. 78 LRSSS), documenter le transfert et mettre en place un contrat conforme (voir [`docs/efvp-art106-art78-modele.md`](docs/efvp-art106-art78-modele.md)). Une pharmacie qui sélectionne l'hébergement local (`Ollama`/`vLLM`/`llama.cpp`), active un modèle direct avec `BEDROCK_STRICT_MONTREAL=true` lorsque disponible sur `ca-central-1`, ou désactive l'IA externe évite tout débordement hors Québec.

### 2.2 Retrait des fournisseurs antérieurs non évalués

Les fournisseurs d'IA clinique antérieurs, non évalués ou hors Canada, ont été **retirés** du code
et de la configuration :

- OpenCode Go ;
- points de terminaison grand public DeepSeek (y compris les routes « Zen ») ;
- Groq (et son indicateur `GROQ_ZDR_ENABLED`) ;
- Z.ai ;
- OpenRouter ;
- Google Cloud Vertex AI (retiré — les conditions standards Google Cloud sans ZDR entreprise autorisaient jusqu'à 30 jours de conservation des requêtes signalées) ;
- Gemini, OpenAI et Anthropic grand public, y compris le mode « Bring Your Own Key » (BYOK).

Aucune clé API infonuagique n'est fournie par la pharmacie ni stockée dans le navigateur. Les
fonctions cliniques de base demeurent disponibles **sans IA**.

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
- **AWS Bedrock Canada** : fournisseur unique d'inférence clinique gérée au Canada (`ca.amazon.nova-lite-v1:0` via profil géographique `ca-central-1` Montréal / `ca-west-1` Calgary, ou mode opt-in `BEDROCK_STRICT_MONTREAL=true`), sans état, ZDR `mode = none`, BAA HIPAA, sans repli infonuagique tiers.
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
database. When AI assistance is enabled, inference remains **inside Canada**: **AWS Bedrock
Canada** runs by default using Canadian geographic **`ca.*` profiles** (`ca.amazon.nova-lite-v1:0`, routing inside Canada between `ca-central-1` Montréal and `ca-west-1` Calgary — required by AWS Bedrock for on-demand Nova Lite in `ca-central-1`) or in opt-in **strict Montreal-only mode** (`BEDROCK_STRICT_MONTREAL=true` when direct `ca-central-1` on-demand models are used), with account-level Zero Data Retention
`mode = none`, invocation logging OFF, HIPAA BAA, and zero secondary cloud fallback (Google Cloud
Vertex AI was removed so no 30-day safety-flag retention applies; on Bedrock outage the app falls
back strictly to deterministic offline local Quebec protocols). **Because `ca.*` profiles
can route to `ca-west-1` Calgary outside Québec, they require an outside-Québec PIA/EFVP
and written agreement under Law 25 s. 17 and LRSSS s. 78** unless browser-only self-hosted inference, offline mode, or a direct single-region model with `BEDROCK_STRICT_MONTREAL=true` is used. Legacy unvetted providers, browser voice dictation (`SpeechRecognition`), automated clinical triage,
AI treatment plans (`planRapide`), and dosing calculators have been removed so AI features stay
strictly limited to documentation support (always keeping **911** / **Info-Santé 811** notices). Client-side scrubbing before `/api/ai/questions` and two technical minimization
layers (local identifier separation with 5-year age bands plus an outbound regex/literal/contextual
firewall) reduce direct identifiers before inference, which is **technical minimization rather than
legal anonymization under Law 25 or LRSSS**; clinicians must still review free text before sending.
Pharmacies may optionally use a browser-only self-hosted OpenAI-compatible endpoint (Ollama / vLLM /
llama.cpp with `OLLAMA_ORIGINS=https://pharmasoins.ca`), keeping requests on their own
infrastructure under their own Law 25 / LRSSS duties. First-party aggregate zero-PHI technical
counters (`/api/usage/beacon`) may run with zero third-party ad trackers and can be opted out in
Settings or via strict offline mode. Pharmasoins does not claim Law 25, LRSSS, PIPEDA, HIPAA or
GDPR certification.
