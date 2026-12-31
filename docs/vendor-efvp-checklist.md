# Liste de vérification fournisseur et EFVP — Gabarit prêt à signer (Loi 25 / LRSSS)

**Version : 2026-12-28** · **Version web imprimable :** [`pharmasoins.ca/conformite-efvp`](https://pharmasoins.ca/conformite-efvp) · **Centre de conformité :** [`pharmasoins.ca/conformite`](https://pharmasoins.ca/conformite)

> **État :** gabarit pratique destiné au responsable de la protection des renseignements personnels (RPRP) de la pharmacie et à son conseiller juridique. Les cases vides signifient **non résolu**. Une case cochée ne constitue ni une approbation juridique ni la preuve de l’existence d’un contrat ou d’une évaluation. Remplir un exemplaire par pharmacie, le conserver dans le cartable de gouvernance privé de la pharmacie (hors GitHub) et le réviser au moins une fois par année ou lors de tout changement d’intégration, de région ou de fournisseur.

Ce gabarit reflète le code au **2026-12-28** : serveur web souverain à Montréal (`deploy/oracle-vps/web-server.mjs`, `deploy/oracle-vps/Caddyfile.full`), proxy Montréal (`proxy/server.mjs`), modules partagés (`clinical/shared/*`), application locale dans `site/` et code hérité facultatif pour auto-hébergement (`functions/api/*`, `cloudflare/worker/*`, non déployé sur `pharmasoins.ca`). Si une nouvelle intégration est ajoutée, mettre à jour la section 2 **avant** toute activation avec de vrais patients.

---

## 1. Architecture et contrôle d’accès

### 1.1 Conception en mode local d’abord (*local-first*)

- [ ] Les notes de consultation, brouillons SOAP et la documentation du **projet de loi 67 (PL 67)** sont créés et enregistrés dans le dossier local chiffré de la pharmacie. Il n’y a **aucune base de données centrale de patients** : la plateforme ne conserve aucun dossier clinique et aucun dossier n’est téléversé vers une base centrale.
- [ ] Le relais facultatif se ferme de manière sécuritaire en cas d’erreur (*fail-closed*). Sur l’instance publique `pharmasoins.ca`, `SELF_HOSTED_MODE=false` et le relais hérité `functions/relay/v1/[[path]].js` retourne `404 { ok: false, code: 'handoff-disabled', localFirst: true }` tant qu’un exploitant n’active pas explicitement `CONSULTATION_CLOUD_ENABLED=true` sur son propre déploiement privé.
- [ ] L’application demeure utilisable hors ligne ; l’intelligence artificielle (IA) externe est facultative et peut être désactivée complètement.

### 1.2 Contrôle d’accès : aucun compte de personnel central ou infonuagique (registre nominatif local facultatif)

- [ ] Confirmer qu’il n’existe **aucun compte de connexion central ou infonuagique pour le personnel** dans l’application locale : aucun annuaire central du personnel sur `pharmasoins.ca`, aucun mot de passe ni aucune session clinique stockés sur serveur central, et aucune identité infonuagique exposée à l’hameçonnage. L’accès exige la possession du poste de la pharmacie et du secret du coffre local.
- [ ] Activer le **registre nominatif local du personnel** dans **Paramètres → Dossier & sauvegardes** (stocké exclusivement dans le dossier local chiffré de la pharmacie, avec rôle, initiales, numéro de permis de l’Ordre des pharmaciens du Québec [OPQ] s’il y a lieu, et NIP local PBKDF2-SHA-256, en cohérence avec [`docs/adoption-loi25-pharmacie.md`](adoption-loi25-pharmacie.md) et [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md)) afin que chaque lecture et écriture de dossier soit attribuée dans le journal d’audit local non tronqué.
- [ ] Chaque membre du personnel utilise son propre compte du système d’exploitation (Windows/macOS). Aucune session partagée n’est utilisée pour le travail clinique.
- [ ] Le poste de travail se verrouille automatiquement (cible : **5 minutes ou moins**) et manuellement dès que le pharmacien quitte le poste. Un économiseur d’écran ne remplace pas un verrouillage.
- [ ] Le chiffrement complet du disque est activé sur le poste de travail (par exemple BitLocker) et la clé de récupération est conservée par la pharmacie, jamais par la plateforme.
- [ ] Les permissions du dossier local (listes de contrôle d’accès [ACL] NTFS) sont restreintes au groupe du personnel clinique de la pharmacie. Les autres utilisateurs locaux, invités, stagiaires non autorisés et outils de soutien à distance n’ont pas accès en lecture.

### 1.3 Chiffrement du coffre et mot de passe par défaut

- [ ] Le coffre local est protégé par un **mot de passe d’équipe par défaut** (l’option `vault-create-mode-password` est présélectionnée dans `site/tableau.html`).
- [ ] Les dossiers et les sauvegardes sont chiffrés en **AES-256-GCM**. La clé maîtresse du coffre est enveloppée par une clé dérivée du mot de passe d’équipe avec **PBKDF2-SHA-256 à 600 000 itérations** (`clinical/shared/vault-crypto.mjs`) ; une clé de récupération distincte enveloppe la même clé maîtresse.
- [ ] Le mot de passe d’équipe n’est jamais enregistré dans le coffre, dans le dépôt, dans un billet ni dans une note partagée. La clé de récupération est imprimée et conservée hors ligne dans une enveloppe scellée ou un coffre-fort.
- [ ] Les sauvegardes chiffrées (`.psbackup.enc`) sont testées par restauration sur un poste propre ; la phrase secrète de sauvegarde n’est pas rangée à côté de la sauvegarde.
- [ ] Si l’**ouverture directe sans mot de passe** est utilisée, la pharmacie a signé une justification écrite (voir section 4) reconnaissant que les dossiers ne sont alors protégés que par les permissions du système d’exploitation, et le dossier n’est **jamais** placé dans OneDrive, Dropbox, Google Drive ou tout autre service de synchronisation infonuagique.

### 1.4 Mesures d’appui

- [ ] Aucun script publicitaire, traceur commercial ou outil de relecture de session (*session replay*) ne s’exécute dans l’application clinique.
- [ ] Le personnel est formé pour ne pas saisir d’identifiants de patients dans les champs de texte libre transmis à l’IA, et pour vérifier l’aperçu assaini issu de la réduction locale en deux couches (voir section 2).
- [ ] L’accès aux boîtes de courriel `confidentialite@pharmasoins.ca` et `contact@pharmasoins.ca` est limité aux personnes désignées ; aucune de ces boîtes ne doit recevoir de contenu clinique ni de renseignements de santé personnels.

---

## 2. Matrice complète des fournisseurs et des flux de données

Les trois modes d’utilisation sont alignés sur [`docs/adoption-loi25-pharmacie.md`](adoption-loi25-pharmacie.md) et [`PRIVACY.md`](../PRIVACY.md) :
- **Mode 1 — Référence publique dénominalisée (`pharmasoins.ca`, zéro vrai patient)** : essais et démos uniquement, avec pare-feu client PII obligatoire.
- **Mode 2 — Pharmacie directe (BYOK, vrais patients)** : dossiers 100 % locaux chiffrés ; si l’IA ou un service SMS est activé, le navigateur parle **directement** au compte propre de la pharmacie (aucun transit par `api.pharmasoins.ca`).
- **Mode 3 — Auto-hébergement complet (`SELF_HOSTED_MODE=true`)** : la pharmacie déploie la pile GNU GPLv3 sur son réseau local (LAN) ou son serveur privé.

Toutes les intégrations présentes dans la pile active (`deploy/oracle-vps/*`, `proxy/server.mjs`, `site/*`, `clinical/shared/*`) ainsi que les modules hérités facultatifs pour auto-hébergement (`functions/api/*`, `cloudflare/worker/*`, **non déployés sur `pharmasoins.ca`**) sont recensés ci-dessous.

| Intégration (référence au code) | Rôle | Juridiction / lieu de traitement | Renseignements personnels visés | Protection et conservation | Contrat / diligence raisonnable |
| --- | --- | --- | --- | --- | --- |
| **Dossier local de la pharmacie** (`site/tableau.html`, `site/pharmacy-vault.js`, `clinical/shared/vault-crypto.mjs`) | Consultation en mode local d’abord, notes SOAP et documentation du projet de loi 67 (PL 67) | Québec — poste de travail, NAS ou serveur LAN sur place de la pharmacie | Dossiers cliniques complets, identifiants de patients, notes, suivis, vaccination | AES-256-GCM sous clé contrôlée par la pharmacie ; mot de passe d’équipe (PBKDF2-SHA-256 à 600 000 itérations) ; sauvegardes chiffrées. **Jamais versé à une base de données centrale.** Conservation selon le calendrier de la pharmacie et les règles de l’OPQ. | Aucun fournisseur tiers. La pharmacie possède l’appareil, le dossier et les clés. |
| **CQL Canada — Mode 1 (public dénominalisé) et Mode 2 (BYOK direct)** (`proxy/server.mjs`, `clinical/shared/cql-provider.mjs`, `clinical/shared/byok-client.mjs`) | **Mode 1 :** référence publique dénominalisée via proxy Montréal (`ca-montreal-1`, `api.pharmasoins.ca`) avec bloqueur PII client + rejet serveur `400 pii-detected`. **Mode 2 (BYOK) :** navigateur → `https://direct.api.cql.ca/v1` directement avec la clé propre à la pharmacie (aucun transit par `api.pharmasoins.ca`). | Montréal, QC (Mode 1 seulement) → CQL direct non-Cloudflare (`direct.api.cql.ca/v1`, Colombie-Britannique, Canada) | Mode 1 : requêtes cliniques strictement dénominalisées (bloqueur client + rejet serveur + réduction en 2 couches). Mode 2 : contrat direct à 2 parties `Pharmacie ↔ CQL`. | Modèles souverains épinglés uniquement : `Digby-Dart-1` et `DeepSeek-V4.1-Flash-1214`. Politique de conservation zéro (*zero data retention*, ZDR), zéro entraînement, épinglage C.-B. en libre-service (`https://app.cql.ca/account/keys#bc-pinning`), vérification `GET /v1/auth/key` (`sovereign_models`) + en-têtes `X-CQL-Serving-Region: CA-BC` et `X-CQL-Capacity-Class: cql-hardware`, fermeture sécuritaire HTTP `503` (*fail-closed*), `prompt_cache_key` aléatoire de 128 bits par clinique. | En Mode 2, la pharmacie active `#bc-pinning`, désactive les outils Web côté serveur sur sa clé et demande son entente de traitement des renseignements personnels (DPA) Loi 25 / LRSSS art. 77 directement à `privacy@cql.ca` (PDF prêt à signer en 1 retour). |
| **Fournisseur IA auto-hébergé compatible OpenAI** (`clinical/shared/self-hosted-openai-provider.mjs`) | IA locale facultative pour les pharmacies exigeant zéro sortie infonuagique (Mode 2 local ou Mode 3) | Infrastructure de la pharmacie (Ollama, LM Studio, vLLM ou llama.cpp) ; le navigateur appelle directement le point d’accès local | Texte clinique dénominalisé seulement, même réduction locale en 2 couches | Aucun tiers ne reçoit l’invite. La sécurité, la journalisation, les sauvegardes et le choix du modèle relèvent de la pharmacie. | Aucun transfert vers un fournisseur externe ni vers Pharmasoins. L’évaluation Loi 25 / LRSSS propre à la pharmacie s’applique. |
| **Oracle Cloud Infrastructure — Montréal (`ca-montreal-1`)** (`deploy/oracle-vps/web-server.mjs`, `deploy/oracle-vps/Caddyfile.full`, `proxy/server.mjs`) | Hôte souverain actif de `pharmasoins.ca`, `api.pharmasoins.ca` et `mcp.pharmasoins.ca` : site statique, Caddy en TLS 1.3 (aucun journal d’accès HTTP), boîte de dépôt QR éphémère SQLite WAL (`public_inbox`), miroir de coffre chiffré à connaissance nulle facultatif (`/api/remote-vault/*`, désactivé par défaut), compteurs agrégés de première partie (`/api/usage/beacon`) et proxy d’IA de démonstration du Mode 1 | **Montréal, Québec, Canada (`ca-montreal-1`)** — DNS seulement (*DNS-Only*), sans proxy Cloudflare. *(Note transparente : Oracle Corporation a une société mère américaine ; le risque lié au CLOUD Act américain est consigné à la section 3c.)* | Métadonnées d’inscription et de contact, compteurs de limitation de débit avec adresse IP hachée, paquets QR chiffrés et blocs de coffre distant facultatifs (**texte chiffré seulement** : P-256 + HKDF-SHA-256 + AES-256-GCM / PBKDF2, illisible par le serveur). **Aucun dossier clinique en clair et aucune base centrale de dossiers patients.** | Les blocs QR de `public_inbox` sont supprimés immédiatement après récupération ou purgés dans un délai maximal de **24 heures**. Aucun corps de requête, invite, jeton ni adresse IP en clair n’est écrit dans les journaux sur disque. | Examiner la DPA d’Oracle Cloud et les clauses de résidence au Québec ; les pharmacies exigeant zéro point de contact infonuagique à société mère américaine utilisent le Mode 3 hors ligne / serveur LAN (`offline=1`, `scripts/pharmacy-vault-server.mjs`). |
| **Cloudflare** (DNS seulement, routage courriel, et code hérité facultatif `cloudflare/worker/*`) | **Non utilisé comme proxy web ni comme relais de données sur `pharmasoins.ca`** (`cf-ray` absent). Assure uniquement la résolution DNS et le routage de courriels non cliniques (`confidentialite@pharmasoins.ca`, `contact@pharmasoins.ca`). Le code hérité Workers/D1 demeure au dépôt pour auto-hébergement facultatif seulement (**non déployé** sur `pharmasoins.ca`). | DNS mondial et routage de courriels | Requêtes DNS et courriels non cliniques de soutien ou de confidentialité (jamais de contenu clinique). | Aucune donnée clinique ni aucun paquet QR ne transite par Cloudflare sur `pharmasoins.ca`. | DPA client Cloudflare : https://www.cloudflare.com/cloudflare-customer-dpa/. Confirmer la portée DNS/courriel si auto-hébergé sur Cloudflare. |
| **Telnyx et fournisseurs SMS BYOK** (`functions/api/direct-link.js`, `functions/api/telnyx/fax-webhook.js`, `clinical/shared/byok-client.mjs`, `docs/telnyx-byok-relay/`) | **Désactivé pour de vrais patients sur le mode public hébergé** (`SELF_HOSTED_MODE=false`). Un envoi d’essai limité en **Mode 1 démo** (`DEMO_DIRECT_LINK_ENABLED=true`, quotas stricts, lien générique sans renseignement de santé) peut permettre à un évaluateur de s’envoyer le lien sur son propre téléphone. **Mode 2 (BYOK) :** envoi direct navigateur → fournisseur SMS choisi par la pharmacie (Pingram Canada, ClickSend, VoIP.ms Canada ou `api.telnyx.com/v2/messages` / relais privé `telnyxRelayUrl`) avec la clé propre de la pharmacie. | Canada (Pingram / VoIP.ms) ou États-Unis / réseau d’opérateurs mondial (localisation des données au Canada recommandée au repos pour les registres d’appels [CDR] et de messagerie [MDR]) | Numéro de téléphone et métadonnées de livraison. **Garde-fou zéro renseignement de santé obligatoire :** lien générique seulement (aucun médicament, diagnostic, numéro d’assurance maladie [NAM] ni nom). | Le webhook de télécopie demeure fermé par défaut (`reason: 'self-hosted-only'`) tant que `SELF_HOSTED_MODE` ≠ `true` ; l’envoi d’essai démo applique des plafonds stricts (2 SMS/24 h par numéro, 5/h par IP, 25/h global). Repli local sans serveur : copier le SMS, afficher le code QR ou ouvrir un lien `sms:`. | Contrat direct à 2 parties `Pharmacie ↔ fournisseur SMS`. DPA Telnyx : https://telnyx.com/legal/data-processing-addendum. *(Recommandation : séparer la clé API / le profil de messagerie Telnyx du mode démo public de celui d’une pharmacie réelle.)* |
| **Resend** (`deploy/oracle-vps/web-server.mjs`, `functions/api/email-receipt.js`, `functions/api/feedback.js`, `functions/api/direct-link.js` ; modules hérités `cloudflare/worker/*` non déployés) | Courriel opérationnel transactionnel, codes de vérification du coffre distant facultatif, commentaires non cliniques (`/commentaires`) et envoi d’essai limité de lien générique en Mode 1 démo (`DEMO_DIRECT_LINK_ENABLED=true`) | États-Unis / mondial | Adresse de courriel du destinataire, lien opaque ou générique, code de vérification du coffre distant, métadonnées de reçu ou commentaires non cliniques sur le produit (`pharmasoins.feedback.v1` avec bloqueur PII client et serveur). **Aucun contenu clinique.** | Utilisé uniquement pour des messages opérationnels, de vérification, de démonstration sans PHI (max 3/24 h par adresse, 10/h par IP, 60/h global) et de commentaires non cliniques. **Resend n’est pas conforme à la HIPAA (norme américaine) et ne doit jamais transporter de notes SOAP, de diagnostics, de valeurs de laboratoire ni aucune donnée clinique.** | DPA Resend : https://resend.com/legal/dpa · Sécurité / RGPD : https://resend.com/security/gdpr. Confirmer la liste à jour des sous-traitants. |
| **Google Places** (`functions/api/places/search.js`, `functions/api/places/detail.js` ; module hérité `cloudflare/worker/consultation-places.mjs` non déployé) | Recherche dans l’annuaire public des pharmacies (configuration de la pharmacie seulement ; désactivé pour les adresses personnelles des patients) | Mondial (Google) | **Zéro donnée patient.** Noms et adresses de commerces publics seulement. | Clé d’API côté serveur ; aucune charge clinique ni patient. | Conditions de Google Cloud et Google Maps ; confirmer les restrictions de clé et le quota. |
| **Stripe** (`functions/api/donate/checkout.js`) | Paiements de soutien volontaires (dons sur `/don`) | Mondial (Stripe) | **Zéro donnée patient.** Les données de paiement des donateurs sont traitées par Stripe. | Paiement hébergé (*Hosted Checkout*) / liens de paiement ; aucune donnée de carte ne touche les serveurs de Pharmasoins. | Entente de services et DPA de Stripe. Les dons n’ont aucun effet clinique et ne confèrent aucun accès. |

Infrastructure d’appui ne recevant aucune donnée patient à l’exécution : **GitHub** (hébergement du code source et intégration continue ; aucune donnée patient dans les compilations ni les journaux) et le routage courriel pour `confidentialite@pharmasoins.ca` / `contact@pharmasoins.ca`. Tous deux demeurent soumis à une revue périodique des accès.

### 2.1 Cartable de conformité propre à la pharmacie (modèle sans intermédiaire)

- [ ] Pharmasoins est un logiciel libre (**GNU GPLv3**, fourni **tel quel, sans garantie** [*AS-IS, NO WARRANTY*]) et `pharmasoins.ca` n’agit **pas** à titre de conservateur de données cliniques ni d’intermédiaire contractuel au sens de l’article 77 de la Loi sur les renseignements de santé et de services sociaux (LRSSS) ou de l’article 18.3 de la Loi 25.
- [ ] **Indépendance (CQL Canada) :** Pharmasoins n’a **aucune affiliation commerciale, aucun partenariat, aucun parrainage et aucune commission** avec Canada Quant Labs Inc. (`cql.ca`). CQL est suggéré uniquement pour son infrastructure canadienne souveraine épinglée en Colombie-Britannique, sa conservation zéro (ZDR), sa démarche directe de DPA adaptée aux milieux de santé et son coût très bas d’environ 0,002 $ par consultation (paiement à l’usage ; tarifs et offres en vigueur sur `https://cql.ca`). L’IA locale (Ollama / LM Studio) ou le mode hors ligne sans IA externe demeurent toujours disponibles.
- [ ] Chaque pharmacie obtient et archive ses propres ententes de traitement des renseignements personnels (DPA) directes à deux parties et ses dossiers de diligence raisonnable directement auprès des fournisseurs qu’elle active (par exemple CQL Canada `privacy@cql.ca` pour le Mode 2 BYOK, fournisseur SMS choisi tel que Pingram Canada, ClickSend, VoIP.ms ou Telnyx, ou hébergeur local) dans un **cartable de conformité privé** hors GitHub.
- [ ] L’adresse `confidentialite@pharmasoins.ca` concerne strictement les demandes relatives à la vie privée sur le site public — ne jamais y transmettre de dossiers cliniques ni les contrats fournisseurs propres à une pharmacie.
- [ ] Ne pas inventer, reformuler ni « renouveler » une certification de fournisseur. Demander le rapport ou l’attestation en vigueur directement au fournisseur et consigner sa date et sa portée.

---

## 3. Registre des risques et des mesures d’atténuation

| # | Risque | Mesure technique concrète | Mesure procédurale | Risque résiduel / responsable |
| --- | --- | --- | --- | --- |
| a | **Renseignements personnels indirects dans un texte libre avant un appel à l’IA.** Un pharmacien saisit un nom, un numéro RAMQ ou un détail unique dans un champ narratif que le pare-feu par expressions régulières ne reconnaît pas. | Réduction locale en deux couches : séparation des identifiants connus (nom, RAMQ, date de naissance, coordonnées et adresse restent sur l’appareil ; âge ramené à une bande de 5 ans) suivie d’un pare-feu de sortie par expressions régulières, correspondance littérale et analyse contextuelle (`clinical/shared/privacy-pipeline.mjs`). Aperçu assaini affiché avant l’envoi. Vision désactivée ; pièces jointes bloquées par défaut ; dictée vocale navigateur retirée. | Former le personnel à utiliser les champs structurés d’identité et à réviser l’aperçu avant tout envoi. Auditer les invites par sondage. Signaler tout manque pour enrichir les motifs. Ne jamais coller un dossier complet ni une lettre de consultation dans un champ de texte libre. | Des noms insérés dans une prose inhabituelle peuvent encore échapper au filtrage (minimisation technique ≠ anonymisation juridique). Responsable : pharmacien de quart / RPRP. |
| b | **Poste de travail déverrouillé ou synchronisation infonuagique d’un coffre sans mot de passe.** Un poste partagé reste ouvert, ou un dossier en « ouverture directe » est synchronisé vers OneDrive/Dropbox/Google Drive, exposant des copies lisibles et l’historique de versions. | Mot de passe d’équipe par défaut (AES-256-GCM + PBKDF2-SHA-256 à 600 000 itérations). Verrouillage automatique en 5 minutes ou moins, BitLocker, comptes Windows individuels, listes de contrôle d’accès (ACL) NTFS restreintes. L’application avise lors de la création sans mot de passe et exige une confirmation explicite. | Justification écrite et signée obligatoire pour tout coffre sans mot de passe. Interdire l’installation d’outils de synchronisation sur les postes cliniques ou la bloquer par politique ou gestion des appareils (MDM). Vérification trimestrielle que le dossier demeure strictement local. | Un administrateur local malveillant ou un appareil volé et déverrouillé peut encore lire un coffre ouvert. Responsable : propriétaire / TI de la pharmacie. |
| c | **Accès juridique étranger (p. ex. CLOUD Act américain) aux données détenues par des fournisseurs à société mère américaine.** Oracle Corporation, Cloudflare, Telnyx ou Resend pourraient recevoir une ordonnance étrangère visant des données qu’ils détiennent, même hébergées au Canada. | Minimisation des données et architecture locale d’abord : les dossiers cliniques ne quittent jamais la pharmacie. La file QR sur Oracle Montréal (`ca-montreal-1`) ne conserve que du texte chiffré pendant **24 heures au maximum** (sans clé côté serveur). L’IA gérée du Mode 1 et l’IA directe du Mode 2 ciblent **CQL Canada** (`direct.api.cql.ca/v1`, société canadienne souveraine en C.-B., ZDR, zéro entraînement, aucun outil web externe). L’IA auto-hébergée ou le mode hors ligne garde tout sur l’infrastructure de la pharmacie. | Examiner la DPA, les clauses de demandes gouvernementales et les rapports de transparence de chaque fournisseur ; consigner l’entité juridique et la juridiction. Privilégier le mode local / LAN (Mode 3) si le seuil de tolérance au risque de la pharmacie exige zéro point de contact à société mère américaine. Obtenir l’avis d’un conseiller juridique avant l’activation avec de vrais patients. | Une divulgation forcée de métadonnées techniques ou de texte chiffré demeure possible ; le texte chiffré est illisible sans les clés de la pharmacie. Responsable : RPRP + conseiller juridique. |
| d | **Inférence hors Québec en Colombie-Britannique (`direct.api.cql.ca`).** | Le proxy du Mode 1 fonctionne à Montréal (`ca-montreal-1`, DNS seulement, sans proxy Cloudflare, aucune persistance des contenus sur disque) ; en Mode 2, le navigateur appelle directement `direct.api.cql.ca` (serveur souverain canadien ZDR hors Cloudflare, sans outil web externe, épinglage `CA-BC` et `cql-hardware`, refus sécuritaire HTTP `503`). | Compléter et signer une évaluation des facteurs relatifs à la vie privée (EFVP) couvrant la communication hors Québec (art. 17 Loi 25 / art. 78 LRSSS) et archiver la DPA directe obtenue auprès de `privacy@cql.ca` avant tout usage clinique réel, ou utiliser l’IA locale (`self-hosted-openai`) / le mode hors ligne. | Un traitement hors Québec en Colombie-Britannique a lieu tant que l’IA infonuagique CQL est activée ; éliminé en mode local ou hors ligne. Responsable : RPRP. |

---

## 4. Approbation du RPRP

Remplir un tableau par pharmacie. La signature confirme que l’évaluation a réellement été effectuée et que les risques résiduels sont acceptés pour ce déploiement ; elle ne **certifie** aucun fournisseur.

| Champ | Réponse |
| --- | --- |
| Nom légal de la pharmacie | |
| Adresse / site d’installation | |
| Nom du RPRP | |
| Titre du RPRP | |
| Courriel du RPRP | |
| Date de l’évaluation | |
| État de la revue juridique au Québec (terminée / en cours / non requise — justifier) | |
| Conseiller juridique (s’il y a lieu) | |
| Justification de l’ouverture directe sans mot de passe jointe (oui / non / non utilisée) | |
| Mode d’IA choisi (CQL Canada BYOK direct `navigateur → direct.api.cql.ca` / IA locale auto-hébergée / désactivée — jamais le proxy public de démonstration pour de vrais patients) | |
| Intégration de télécopie facultative activée (oui / non — EFVP distincte jointe) | |
| Risques résiduels acceptés (section 3) | |
| Prochaine date de révision annuelle | |
| Signature du RPRP | |
| Signature du propriétaire / directeur de la pharmacie | |

En signant, la pharmacie confirme avoir lu les sections 1 à 3, avoir conclu et archivé les ententes fournisseurs applicables de la section 2, et avoir formé son personnel sur les mesures ci-dessus.

---

## 5. Inventaire des traitements et calendrier de conservation

- [ ] Confirmer l’exploitant juridique (responsable du traitement) et le RPRP de la pharmacie (nom, titre, coordonnées).
- [ ] Confirmer les finalités : annuaire public, inscription et révision des pharmacies (déploiement privé seulement), dépôt QR chiffré éphémère, protection contre les abus, audit opérationnel, aide documentaire au pharmacien.
- [ ] Confirmer les catégories de renseignements personnels : coordonnées d’inscription et preuve de qualité, géolocalisation grossière facultative, preuve d’acceptation des conditions, métadonnées d’acheminement, journaux techniques.
- [ ] Confirmer l’absence de base centrale de dossiers cliniques, de clé privée, de mot de passe du personnel ou de session clinique sur `pharmasoins.ca` (en notant la file QR chiffrée éphémère à connaissance nulle dans SQLite WAL à Montréal, table `remote_vault_blobs`, `kind='public_inbox'`, supprimée dès la récupération authentifiée ECDH-PoP par la pharmacie ou purgée après **24 heures au maximum**).
- [ ] Confirmer et documenter les durées de conservation par catégorie :
  - **Dossier local chiffré de la pharmacie (`PharmacyVault`) et sauvegardes `.psbackup.enc` :** selon le calendrier de conservation de la pharmacie et les règles de l’OPQ.
  - **File QR éphémère (`public_inbox` à Montréal `ca-montreal-1`) :** suppression immédiate à la lecture ou purge automatique au bout de **24 heures au maximum**.
  - **Journaux Caddy / serveur web (`ca-montreal-1`) :** journalisation d’accès HTTP désactivée ; aucun corps de requête, invite IA, jeton ni IP en clair sur disque ; journaux d’erreurs système limités et purgés par rotation (`journald`).
  - **Registre des incidents de confidentialité (privé, hors Git) :** conservation minimale de **5 ans** après prise de connaissance de l’incident (Loi 25 / LRSSS).
  - **Artefacts d’intégration continue (GitHub Actions) :** aucune donnée patient ni secret ; expiration automatique des artefacts de compilation.
- [ ] Confirmer le fournisseur de messagerie, la liste d’accès et la durée de conservation pour `confidentialite@pharmasoins.ca` et `contact@pharmasoins.ca` ; aucun de ces canaux n’est un canal clinique.

---

## 6. Loi 25 art. 17 et LRSSS art. 78 — EFVP : transferts hors Québec des fournisseurs d’IA

L’article 17 de la Loi 25 (et l’article 78 de la LRSSS dans le secteur de la santé) exige que toute communication de renseignements personnels hors Québec soit évaluée avant la communication, documentée par écrit, et que la sensibilité des données, la finalité, les mesures de protection et le risque résiduel soient appréciés. Les cases vides demeurent **non résolues** ; ce tableau ne constitue ni une autorisation ni une certification.

Architecture sans intermédiaire :
- **Mode 1 — Référence publique dénominalisée uniquement (`pharmasoins.ca`, zéro vrai patient) :** requêtes dénominalisées filtrées par pare-feu client PII via le proxy à **Montréal, QC (`ca-montreal-1`, `api.pharmasoins.ca` DNS seulement, zéro journalisation des contenus sur disque)** vers **CQL Canada (`https://direct.api.cql.ca/v1`, Colombie-Britannique, `Digby-Dart-1` / `DeepSeek-V4.1-Flash-1214`, ZDR)**. Ce mode ne doit **jamais** servir à des dossiers patients réels.
- **Mode 2 — Pharmacie directe (BYOK, pour dossiers patients réels) :** le navigateur appelle **directement** `https://direct.api.cql.ca/v1` avec la clé propre à la pharmacie (aucun transit par `api.pharmasoins.ca`), sous contrat direct à 2 parties `Pharmacie ↔ CQL` (`privacy@cql.ca`, épinglage `CA-BC` + `cql-hardware`, fermeture sécuritaire HTTP `503`).
- **Mode 3 — Auto-hébergement complet / IA locale :** aucun transfert hors Québec.

Deux couches de minimisation technique précèdent toute inférence (plus filtrage côté navigateur avant `/api/ai/questions` via `/relay/v1/privacy-pipeline.js` ; dictée vocale par navigateur désactivée) : séparation locale des identifiants (nom, RAMQ, date de naissance, coordonnées et adresse restent sur l’appareil ; l’âge est réduit à une bande de 5 ans) puis pare-feu de sortie par expressions régulières, correspondance littérale et heuristique contextuelle. Cette minimisation technique ne constitue pas une anonymisation juridique au sens de la Loi 25 ou de la LRSSS. L’analyse **vision (captures d’écran) demeure désactivée** : les images ne sont pas nettoyées au-delà des métadonnées EXIF.

**Important (art. 17 Loi 25 / art. 78 LRSSS) :** comme l’inférence CQL s’exécute en **Colombie-Britannique (hors Québec)**, la pharmacie complète sa propre EFVP et signe directement sa DPA auprès de `privacy@cql.ca` avant toute utilisation avec de vrais patients (voir [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md)). Le recours à un serveur local **auto-hébergé** (`self-hosted-openai` : Ollama, LM Studio, vLLM ou llama.cpp, appel direct avec `OLLAMA_ORIGINS=https://pharmasoins.ca`) ou la désactivation de l’IA externe évite tout traitement hors Québec ; en mode local ou auto-hébergé, la pharmacie assume ses propres obligations Loi 25 / LRSSS (EFVP), y compris son registre local du personnel (NIP PBKDF2), son journal d’audit non tronqué et son registre art. 265 LRSSS.

Modèles et guides complémentaires :
- [`docs/contrat-art77-modele.md`](contrat-art77-modele.md) (guide RPRP sans intermédiaire — aucun mandat art. 77 signé avec `pharmasoins.ca`)
- [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md) (EFVP art. 106 et transfert hors Québec art. 78 LRSSS)
- [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md) (registre PST art. 107 et journal art. 265 LRSSS)

| Fournisseur (`provider`) | Juridiction / traitement | Garantie ZDR (conservation zéro) | Usage prévu | Vision | Risque résiduel documenté |
| --- | --- | --- | --- | --- | --- |
| `cql` Mode 2 BYOK (Navigateur → CQL Canada direct) | Canada — appel **direct du navigateur** vers la **Colombie-Britannique (`direct.api.cql.ca/v1`)**, **zéro transit `api.pharmasoins.ca`** *(Mode 1 démo publique uniquement via proxy Montréal `ca-montreal-1`)* | Politique **ZDR** CQL, zéro entraînement, aucun outil web externe, en-têtes `X-CQL-Serving-Region: CA-BC` et `X-CQL-Capacity-Class: cql-hardware` vérifiés | Texte pré-filtré (`Digby-Dart-1`, mode *Approfondi* `DeepSeek-V4.1-Flash-1214`) sous compte propre à la pharmacie | Désactivée par défaut | Noms non détectés en texte libre ; dépendance au maintien de la DPA directe `Pharmacie ↔ CQL` (`privacy@cql.ca`) et du garde-fou `direct.api.cql.ca` ; EFVP hors Québec requise pour la Colombie-Britannique |
| `self-hosted-openai` (facultatif) | Infrastructure de la pharmacie, aucun transfert à Pharmasoins | Sans objet : aucun tiers ne conserve les requêtes | Texte pré-filtré, appel direct du navigateur (Ollama / LM Studio / vLLM / llama.cpp) | Selon le modèle local ; sous responsabilité de la pharmacie | Sécurité, journalisation et sauvegardes locales ; obligations Loi 25 / LRSSS de la pharmacie |

Points à consigner pour chaque fournisseur avant activation :

- [ ] Base légale et finalité de la communication (assistance documentaire au pharmacien, jamais décision automatisée).
- [ ] Catégories transmises : uniquement du texte filtré par les deux couches de minimisation ; aucune image par défaut.
- [ ] Sensibilité, volume, fréquence et durée de conservation chez le fournisseur (ZDR et absence de journalisation des contenus sur le proxy `ca-montreal-1` + CQL ; local pour l’auto-hébergement).
- [ ] Mesures : minimisation, séparation locale des identifiants et bandes d’âge de 5 ans, pare-feu de sortie, TLS 1.3, garde-fou d’hôte `direct.api.cql.ca`, blocage des outils web externes, coupe-circuit budgétaire et secret serveur `CQL_API_KEY` (`/etc/pharmasoins/proxy.env`, permissions `0640`).
- [ ] Risque résiduel : noms de personnes non détectés dans le texte libre ; métadonnées EXIF seules retirées des images.
- [ ] Mention explicite dans la politique de confidentialité (`PRIVACY.md` et `site/documents.html#confidentialite`, section 10).
- [ ] Décision, date, responsable et date de révision.

---

## 7. Éléments pour la revue de sécurité

- [ ] Faire la modélisation des menaces du serveur web public (`deploy/oracle-vps/web-server.mjs`), du proxy Montréal (`proxy/server.mjs`), de Caddy TLS 1.3, de SQLite WAL, des GitHub Actions et des jetons d’opérateur (`/etc/pharmasoins/web.env`, `/etc/pharmasoins/proxy.env`).
- [ ] Vérifier que les limites de débit utilisent uniquement une identité client authentifiée par la plateforme (en-têtes Caddy de confiance, sans usurpation client).
- [ ] Vérifier l’absence de secret ou de renseignement protégé dans les journaux, les URL, les aperçus de compilation, les compilations de demandes de tirage (*pull requests*) ou de fourches (*forks*) et les réponses d’erreur.
- [ ] Vérifier les conditions de concurrence lors de la révocation ou du remplacement d’un jeton, ainsi que la séparation des privilèges entre `pharmasoins-web`, `pharmasoins-proxy` et `pharmasoins-mcp`.
- [ ] Vérifier l’expiration avant lecture (`24 heures` max) et la suppression immédiate après consommation des paquets QR de `public_inbox`.
- [ ] Vérifier que les limites de sauvegarde, de restauration et de suppression sont documentées honnêtement, sans exagération.
- [ ] Revue indépendante de sécurité, de confidentialité et clinique approuvée par signature.

---

## 8. Questions contractuelles et professionnelles

- [ ] Confirmer que le logiciel constitue un outil technique de soutien documentaire seulement et ne le présenter jamais comme un service clinique ni comme un dispositif médical.
- [ ] Confirmer les obligations professionnelles de la pharmacie, la tenue de dossier dans le logiciel de gestion de pharmacie (LGP/SIP-C) certifié, la vérification d’identité et l’aiguillage d’urgence (**911** / **Info-Santé 811**).
- [ ] Confirmer le régime juridique applicable (Loi 25, LRSSS, règlements de l’OPQ) et obtenir l’avis d’un conseiller juridique au besoin.
- [ ] Confirmer les dérogations d’ordre public (articles 1437 et 1474–1476 du Code civil du Québec) et le caractère exécutoire des conditions de participation.
- [ ] Confirmer l’assurance professionnelle, le partage de responsabilité et le statut juridique de l’exploitant (ne jamais les inventer).

---

## 9. Conditions préalables au lancement avec de vrais patients

Tout ce qui suit doit être vrai et consigné par le pharmacien propriétaire / RPRP — et non par un simple drapeau booléen de configuration :

1. Exploitant juridique et RPRP de la pharmacie identifiés et consignés.
2. EFVP complétée et signée, y compris pour tout traitement hors Québec en Colombie-Britannique (`direct.api.cql.ca`) et la vérification ZDR / absence de journalisation du proxy.
3. Contrats directs avec les fournisseurs et lieux de traitement consignés ; ententes DPA archivées dans le cartable privé de la pharmacie.
4. Avis professionnel / LRSSS obtenu au besoin.
5. Calendrier de conservation, de sauvegarde et de suppression approuvé et testé.
6. Procédure de demandes d’accès, de correction et de portabilité et responsable désigné en place ([`docs/privacy-rights-procedure.md`](privacy-rights-procedure.md)).
7. Plan d’intervention et registre privé des incidents en place ([`docs/incident-response.md`](incident-response.md)).
8. Revue indépendante de sécurité, de confidentialité et clinique terminée.
9. Conditions de participation examinées par la pharmacie et versionnées.
10. Autorisation écrite explicite du propriétaire avant toute utilisation avec de vrais patients.

D’ici là sur l’instance publique de démonstration : données synthétiques uniquement (`realPatientReady:false`). **Ce gabarit est une aide pratique à la conformité et ne constitue pas un avis juridique.**

---

## English summary

This ready-to-sign Law 25 / LRSSS vendor and PIA (EFVP) checklist covers Pharmasoins’ local-first, zero-intermediary architecture (as of `2026-12-28`, hosted in Montréal `ca-montreal-1` on Oracle VPS with Caddy TLS 1.3 and SQLite WAL, zero Cloudflare data proxy). Clinical dossiers remain encrypted (`AES-256-GCM`, `PBKDF2-SHA-256` 600,000 iterations) in each pharmacy’s local folder with an optional **local nominative staff registry** (PBKDF2 local PIN + non-truncated local audit log) and zero central patient database or cloud staff accounts. Real-patient deployments use **Mode 2 (Direct Pharmacy BYOK)** directly from the browser to CQL Canada (`direct.api.cql.ca`, BC, ZDR, direct 2-party DPA via `privacy@cql.ca`) or **Mode 3 (Self-Hosted / Local AI)** with Ollama/LM Studio/vLLM or strict offline mode. This template is a practical compliance aid, not legal advice.
