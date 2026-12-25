# À remplir avant d’utiliser Pharmasoins — Liste de vérification Loi 25 / LRSSS

**Pharmacy pre-deployment checklist (Québec)** · Version 2026-12-24

Cette liste doit être remplie, datée et signée par le responsable de la protection des renseignements
personnels (RPRP) de la pharmacie **avant** d’utiliser Pharmasoins avec de vrais patients. Une copie par
pharmacie; conserver avec les dossiers de gouvernance de la pharmacie.

## 1. Identification de la pharmacie et du RPRP — *Pharmacy & privacy officer*

| Champ / Field | Réponse / Entry |
| --- | --- |
| Nom légal de la pharmacie | |
| Adresse du site d’installation | |
| Nom du RPRP | |
| Titre du RPRP | |
| Courriel du RPRP | |
| Téléphone du RPRP | |
| Date de la vérification | |
| Version des conditions d’utilisation acceptée | |

- [ ] Le RPRP est nommé et ses coordonnées sont publiées à l’interne.
- [ ] Le personnel sait à qui signaler une atteinte ou un incident : le RPRP de la pharmacie.

## 2. Sécurité du poste de travail et du coffre local — *Workstation & local vault*

- [ ] **Mot de passe d’équipe activé par défaut** : le coffre local est créé avec un mot de passe
      d’équipe (chiffrement AES-256-GCM, dérivation PBKDF2-SHA-256, 600 000 itérations).
- [ ] **Ouverture directe sans mot de passe** : non utilisée ☐ / utilisée ☐ — si utilisée, une
      justification écrite et signée est jointe (les dossiers ne sont alors protégés que par les
      permissions du système d’exploitation).
- [ ] **Registre nominatif du personnel (NIP PBKDF2), journal d’audit intégral et registre de l’art. 265 LRSSS**
      activés dans **Paramètres → Dossier & sauvegardes** : chaque membre s’identifie avant d’ouvrir un
      dossier, les consultations et écritures sont journalisées sans troncature et les communications externes
      sont consignées pour export CSV/JSON.
- [ ] **Verrouillage automatique** du poste activé (5 minutes ou moins) et verrouillage manuel chaque
      fois que le pharmacien quitte le poste.
- [ ] Chaque membre du personnel utilise son **propre compte Windows**. Aucun compte partagé.
- [ ] Chiffrement du disque activé (p. ex. BitLocker); la clé de récupération est détenue par la pharmacie.
- [ ] Les permissions du dossier clinique (ACL NTFS) sont limitées au personnel clinique autorisé.
- [ ] **Aucun dossier de coffre non protégé n’est synchronisé** vers OneDrive, Dropbox, Google Drive ou un
      autre service infonuagique. Un coffre sans mot de passe ne doit jamais se trouver dans un dossier
      synchronisé.
- [ ] Les sauvegardes sont chiffrées (`.psbackup.enc`) et une restauration a été testée sur un poste propre.
- [ ] La clé de récupération et le mot de passe d’équipe sont conservés hors du poste, dans un endroit
      scellé ou un coffre-fort, et ne sont jamais transmis par courriel.

## 3. Inventaire des services externes — *External services*

> **Modèle sans intermédiaire (`pharmasoins.ca`) :** Pharmasoins est un logiciel libre (**GNU GPLv3**)
> fourni « tel quel » (*AS-IS*), sans garantie et non certifié par Santé Québec. Le mainteneur bénévole
> de `pharmasoins.ca` n’héberge aucune base centrale de dossiers patients et ne signe aucun mandat de
> fournisseur (art. 77 LRSSS / art. 18.3 Loi 25). Pour les vrais dossiers patients, la pharmacie connecte
> directement ses propres fournisseurs (Mode 2 BYOK) ou s’auto-héberge (Mode 3) — **zéro transit de
> dossiers patients vers `api.pharmasoins.ca`**. Le mode public démo (`api.pharmasoins.ca` / `ca-montreal-1`)
> est strictement réservé aux essais dénominalisés (zéro nom, NAM, DDN ou téléphone).

| Service | Utilisation prévue | Statut |
| --- | --- | --- |
| **IA directe BYOK — CQL Canada (`https://direct.api.cql.ca/v1`)** (`Digby-Dart-1`, mode *Approfondi* `DeepSeek-V4.1-Flash-1214`, Colombie-Britannique, **ZDR**, appel direct du navigateur) | Rédaction documentaire assistée (SOAP), questions d’accueil, traduction — contrat direct entre 2 parties `Pharmacie ↔ CQL` (aucun transit par `api.pharmasoins.ca`) | ☐ Activé (clé propre + DPA CQL signée) ☐ Désactivé |
| **IA — auto-hébergée** (Ollama / LM Studio / vLLM / llama.cpp sur l’infrastructure de la pharmacie) | Aucune sortie infonuagique (100 % local) | ☐ Activé ☐ Désactivé |
| **IA — désactivée** (mode hors ligne dans **Paramètres → IA clinique**) | Protocoles cliniques locaux hors ligne seulement, zéro sortie réseau | ☐ Activé ☐ Désactivé |
| **Boîte QR éphémère chiffrée dans le navigateur** (Cloudflare, facultative — désactivable en mode hors ligne strict ou via serveur LAN local) | Collecte d’accueil ; paquets chiffrés AES-256-GCM pour la clé de la pharmacie supprimés dès récupération (max **24 h**) | ☐ Compris ☐ Mode hors ligne / LAN utilisé |
| **Partage SMS / courriel** (`SELF_HOSTED_MODE=false` sur `pharmasoins.ca` : envoi hébergé **désactivé**) | Copier-coller PMS, messagerie propre à la pharmacie, ou compte SMS direct côté navigateur (Pingram Canada, ClickSend, VoIP.ms, Telnyx — lien générique sans PHI uniquement) | ☐ Copier-coller / courriel propre ☐ Compte SMS direct (DPA archivée) |
| **Télécopie / relais privé auto-hébergé** (`SELF_HOSTED_MODE=true` sur serveur de la pharmacie seulement) | Désactivé sur `pharmasoins.ca` ; si activé en auto-hébergement, une EFVP distincte est requise | ☐ Non utilisé ☐ Auto-hébergé — EFVP jointe |

- [ ] Aucun renseignement clinique n’est envoyé par SMS ou par courriel.
- [ ] Le **Mode démo public** (`api.pharmasoins.ca`) n’est jamais utilisé avec de vrais patients ; le
      mode pharmacie (Sans IA, IA locale ou compte CQL direct BYOK) est activé avant tout dossier réel.
- [ ] Les identifiants patients ne sont pas saisis dans les champs de texte libre envoyés à l’IA ; l’aperçu
      filtré est vérifié avant l’envoi (minimisation technique ≠ anonymisation juridique Loi 25 / LRSSS).
- [ ] Si la pharmacie active son propre compte **CQL Canada (`https://direct.api.cql.ca/v1`)**, elle
      confirme que la dictée vocale par navigateur est désactivée, que les en-têtes `X-CQL-Serving-Region: CA-BC`
      et `X-CQL-Capacity-Class: cql-hardware` sont vérifiés côté navigateur, et que comme l’inférence CQL
      s’exécute en **Colombie-Britannique (hors Québec)**, une EFVP documentée (art. 17 Loi 25 / art. 78
      LRSSS) ainsi que l’entente directe DPA obtenue auprès de `privacy@cql.ca` sont signées et archivées
      par la pharmacie avant tout usage avec de vrais patients. Une pharmacie exigeant zéro traitement hors
      Québec choisit **IA sur cet ordinateur** (Ollama / LM Studio) ou **Sans IA externe** (urgence : 911 ·
      Info-Santé : 811).

## 4. Validation des documents et des contrats — *Documents & agreements*

- [ ] **Ententes DPA directes (entre 2 parties)** obtenues et archivées directement par la pharmacie auprès de
      ses fournisseurs choisis : **CQL Canada** (`privacy@cql.ca`, si IA CQL activée), fournisseur SMS choisi
      (Pingram Canada, ClickSend, VoIP.ms ou Telnyx, si SMS direct activé) et son propre hébergeur local/infonuagique
      le cas échéant. *(Aucun contrat fournisseur art. 77 n’est signé avec `pharmasoins.ca`.)*
- [ ] **Guide sans intermédiaire (art. 77 LRSSS / art. 18.3 Loi 25)** consulté et consigné : [`docs/contrat-art77-modele.md`](contrat-art77-modele.md).
- [ ] **EFVP et transfert hors Québec (art. 106 / 78 LRSSS)** : [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md).
- [ ] **Registre PST / gouvernance (art. 107 LRSSS)** : [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md).
- [ ] **EFVP fournisseurs complétée et signée** : [`docs/vendor-efvp-checklist.md`](vendor-efvp-checklist.md), y compris
      la section 3 (risques) et la section 4 (signature du RPRP).
- [ ] **Registre des incidents** en place : [`docs/incident-response.md`](incident-response.md), avec la
      procédure de notification à la CAI et la conservation minimale de 5 ans.
- [ ] **Avis de confidentialité patients** remis ou affiché, incluant les coordonnées du RPRP de la pharmacie et les
      modalités d’accès, de correction et de retrait.
- [ ] **Procédure de droits** en place : [`docs/privacy-rights-procedure.md`](privacy-rights-procedure.md)
      (le canal **confidentialite@pharmasoins.ca** concerne uniquement le site public, jamais les dossiers patients).
- [ ] **Formation du personnel** complétée : verrouillage du poste, mots de passe, absence de données
      cliniques par courriel/SMS, vérification de l’aperçu avant l’envoi à l’IA.
- [ ] **Sauvegarde et restauration** testées ; la durée de conservation des dossiers est approuvée.
- [ ] **Preuves directes CQL archivées dans le dossier de gouvernance de la pharmacie** (si CQL BYOK activé) :
      DPA signée directement entre la pharmacie et CQL (`privacy@cql.ca`), politique ZDR et épinglage C.-B.
      (`sovereign_models`) confirmés. Ces ententes privées relèvent exclusivement de la pharmacie et ne sont
      jamais publiées sur GitHub.

## 5. Signatures — *Sign-off*

| Champ | Entrée |
| --- | --- |
| Nom du RPRP | |
| Signature du RPRP | |
| Date | |
| Nom du propriétaire / directeur de la pharmacie | |
| Signature du propriétaire / directeur | |
| Date | |
| Prochaine révision annuelle | |

---

> **Ce document est un outil pratique d’aide à la conformité et ne constitue pas un avis juridique.
> Chaque pharmacie doit valider sa conformité auprès de son RPRP ou d’un conseiller juridique.**
