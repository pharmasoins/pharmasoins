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

### 2.1 Fournisseur principal AWS Bedrock Canada et repli Google Cloud Vertex AI Montréal

Lorsque l'assistance IA est utilisée, l'inférence demeure **entièrement au Canada** :

- **Fournisseur principal : AWS Bedrock Canada**, épinglé à la région de **Montréal (`ca-central-1`)** (avec profils d'inférence géographiques `ca.*` routés exclusivement entre `ca-central-1` Montréal et `ca-west-1` Calgary) :
  - appels **sans état** via l'API Bedrock Converse ;
  - rétention zéro au niveau du compte (**Zero Data Retention, `mode = none`**) vérifiée dans les deux régions canadiennes, journalisation des invocations désactivée, entente **AWS HIPAA BAA** acceptée et aucun cache ni entraînement ;
  - profils autorisés : `ca.amazon.nova-lite-v1:0` (actif par défaut), `ca.anthropic.claude-haiku-5-5`, `ca.anthropic.claude-sonnet-5-5` ;
  - identifiants IAM (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) détenus exclusivement comme **secrets Worker/Pages** et jamais exposés au navigateur ni dans `dist/`.
- **Repli automatique canadien : Google Cloud Vertex AI à Montréal (`northamerica-northeast1`)**, modèle `gemini-3.8-flash` (appels sans état `generateContent`, sans outils, sans *grounding*, sans cache, BigQuery logging désactivé, CDPA acceptée). Conservé uniquement en repli en cas d'indisponibilité/limitation Bedrock, car les conditions standard Google Cloud en ligne peuvent conserver les invites signalées par les filtres de sécurité jusqu'à 30 jours.
- Variables de routage non secrètes documentées dans `.env.example` et `cloudflare/wrangler*.toml` : `AI_DEFAULT_PROVIDER=bedrock-canada`, `AI_FALLBACK_PROVIDER=vertex-montreal`, `BEDROCK_REGION=ca-central-1`, `BEDROCK_MODEL_ID=ca.amazon.nova-lite-v1:0`.

Le traitement par défaut demeure donc au Canada. Il ne déclenche pas à lui seul une communication
hors Québec au sens de l'art. 17 de la Loi 25 ; une pharmacie qui configure un point de terminaison
situé hors Québec/Canada doit réaliser sa propre analyse et documenter le transfert.

### 2.2 Retrait des fournisseurs antérieurs non évalués

Les fournisseurs d'IA clinique antérieurs, non évalués ou hors Canada, ont été **retirés** du code
et de la configuration :

- OpenCode Go ;
- points de terminaison grand public DeepSeek (y compris les routes « Zen ») ;
- Groq (et son indicateur `GROQ_ZDR_ENABLED`) ;
- Z.ai ;
- OpenRouter ;
- Gemini, OpenAI et Anthropic grand public, y compris le mode « Bring Your Own Key » (BYOK).

Aucune clé API infonuagique n'est fournie par la pharmacie ni stockée dans le navigateur. Les
fonctions cliniques de base demeurent disponibles **sans IA**.

### 2.3 Deux couches de minimisation avant l'inférence

Aucun texte n'est envoyé tel quel au fournisseur. Deux couches s'appliquent, dans cet ordre :

1. **Séparation locale des identifiants** — le nom, le numéro d'assurance maladie (RAMQ), la date
   de naissance, les coordonnées (téléphone, courriel) et l'adresse **ne quittent jamais
   l'appareil**. L'âge est remplacé par une **bande de 5 ans** ; les identifiants structurés sont
   conservés localement pour le pharmacien et recomposés localement après l'inférence.
2. **Pare-feu de sortie (PII firewall)** — avant chaque appel, un filtre par **expressions
   régulières** et **correspondance littérale** retire les identifiants structurés et les motifs
   connus (noms, RAMQ, dates, téléphones, courriels, adresses) du texte sortant.

**Limite explicite :** la détection de noms de personnes en texte libre n'est pas parfaite. Le
pharmacien doit vérifier les champs de texte libre avant l'envoi afin d'y repérer les noms non
détectés. Les captures d'écran ne sont pas nettoyées automatiquement au-delà des métadonnées EXIF
(retirées sur l'appareil par réencodage canvas) : **l'analyse d'images par vision demeure
désactivée** pour les appels infonuagiques.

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
- **AWS Bedrock Canada** : fournisseur principal d'inférence clinique épinglé à `ca-central-1`
  (Montréal / profils `ca.*` `ca-west-1` Calgary), sans état, ZDR `mode = none`, BAA HIPAA.
- **Google Cloud Vertex AI** : repli automatique canadien épinglé à Montréal
  (`northamerica-northeast1`), en mode sans état.
- **Service d'envoi de courriel transactionnel** : utilisé uniquement pour un lien de reprise
  opaque (`#case=`/`#r=`), sans donnée clinique ni code d'accès.
- **Google Places API** : recherche d'adresses et de pharmacies, clé strictement côté serveur.
- Aucun fournisseur de messages textes (SMS) n'est actif actuellement.

L'inventaire détaillé, les questions de contrat/DPA et les cases à cocher avant activation avec de
vrais patients figurent dans [`docs/vendor-efvp-checklist.md`](docs/vendor-efvp-checklist.md).

## 4. Témoins, stockage local et mesure d'audience

Aucun témoin publicitaire, aucun traceur tiers et aucun outil de mesure d'audience ne sont
utilisés ; aucune bannière de consentement n'est donc affichée. Le navigateur enregistre uniquement
ce qui est strictement nécessaire : langue, thème, brouillon temporaire sans RAMQ
(`ps_consultation_draft_v1`), reçus locaux (`pharmasoins.handoffs.v1`) et, pour la pharmacie, son
dossier local chiffré (plus, uniquement en cas d'hébergement relais privé optionnel, les témoins
techniques `__Host-ps_consultation_owner` et `__Host-ps_consultation_staff` en
`HttpOnly; Secure; SameSite=Strict`). Ces données peuvent être effacées en tout temps.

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
[info@pharmasoins.ca](mailto:info@pharmasoins.ca) ou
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
officielles. Il ne pose aucun diagnostic, ne constitue pas un avis médical ni un triage d'urgence,
et ne transmet aucune réclamation à la RAMQ. Le pharmacien demeure seul responsable de l'évaluation
clinique au comptoir. En cas d'urgence : **911**. Situations non urgentes : **Info-Santé 811**.

---

## English summary

Pharmasoins is a free, open-source (GPL-3.0-or-later) local-first platform built in Quebec.
Pharmacy records stay in each pharmacy's own encrypted local folder; there is no central patient
database. When AI assistance is enabled, inference remains **inside Canada**: **AWS Bedrock
Canada** (`ca-central-1` Montréal / `ca-west-1` Calgary via `ca.*` profiles, account-level Zero Data
Retention `mode = none`, invocation logging OFF, HIPAA BAA) serves as the primary provider, with
automatic Canadian fallback to **Google Cloud Vertex AI** pinned to Montréal
(`northamerica-northeast1`, Canada, stateless `generateContent` with no tools, grounding, caching,
storage or training; kept as fallback only because online GCP terms may retain safety-flagged prompts
for up to 30 days). Legacy unvetted providers (OpenCode Go, consumer DeepSeek/Zen endpoints, Groq,
Z.ai, OpenRouter, consumer Gemini/OpenAI/Anthropic and BYOK cloud keys) have been removed. Two minimization layers run before
inference: local identifier separation (with 5-year age bands) and an outbound regex/literal PII
firewall. Pharmacies may optionally use a browser-only self-hosted OpenAI-compatible endpoint
(Ollama / vLLM / llama.cpp with `OLLAMA_ORIGINS=https://pharmasoins.ca`), which keeps requests on
their own infrastructure under their own Law 25 / LRSSS (EFVP) responsibilities. Pharmasoins does
not claim Law 25, LRSSS, PIPEDA, HIPAA or GDPR certification.
