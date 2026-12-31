# À remplir avant d’utiliser Pharmasoins — Liste de vérification Loi 25 / LRSSS

**Liste de vérification avant déploiement en pharmacie (Québec)** · Version **2026-12-28**

**Version web imprimable :** [`pharmasoins.ca/conformite-loi25`](https://pharmasoins.ca/conformite-loi25) · **Centre de conformité :** [`pharmasoins.ca/conformite`](https://pharmasoins.ca/conformite)

Cette liste doit être remplie, datée et signée par le responsable de la protection des renseignements
personnels (RPRP) de la pharmacie **avant** d’utiliser Pharmasoins avec de vrais patients. Remplir un
exemplaire par pharmacie et le conserver dans le cartable de gouvernance privé de la pharmacie (hors GitHub).

## 1. Identification de la pharmacie et du RPRP

| Champ | Réponse |
| --- | --- |
| Nom légal de la pharmacie (tel qu’inscrit au Registre des entreprises du Québec [REQ]) | |
| Adresse du site d’installation | |
| Nom du RPRP | |
| Titre du RPRP | |
| Courriel du RPRP | |
| Téléphone du RPRP | |
| Date de la vérification | |
| Version des conditions d’utilisation examinée | |

- [ ] Le RPRP est nommé et ses coordonnées sont publiées à l’interne.
- [ ] Le personnel sait à qui signaler une atteinte ou un incident : le RPRP de la pharmacie.

## 2. Sécurité du poste de travail et du coffre local

- [ ] **Mot de passe d’équipe activé par défaut** : le coffre local est créé avec un mot de passe
      d’équipe (chiffrement AES-256-GCM, dérivation PBKDF2-SHA-256 à 600 000 itérations).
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
- [ ] Chiffrement complet du disque activé (p. ex. BitLocker) ; la clé de récupération est détenue par la pharmacie.
- [ ] Les permissions du dossier clinique (listes de contrôle d’accès [ACL] NTFS) sont limitées au personnel clinique autorisé.
- [ ] **Aucun dossier de coffre non protégé n’est synchronisé** vers OneDrive, Dropbox, Google Drive ou un
      autre service infonuagique. Un coffre sans mot de passe ne doit jamais se trouver dans un dossier
      synchronisé.
- [ ] Les sauvegardes sont chiffrées (`.psbackup.enc`) et une restauration a été testée sur un poste propre.
- [ ] La clé de récupération et le mot de passe d’équipe sont conservés hors du poste, dans un endroit
      scellé ou un coffre-fort, et ne sont jamais transmis par courriel.

## 3. Inventaire des services externes et choix du mode

> **Modèle sans intermédiaire (`pharmasoins.ca`) :** Pharmasoins est un logiciel libre (**GNU GPLv3**)
> fourni « tel quel » (*AS-IS*), sans garantie et non certifié par Santé Québec. Le mainteneur bénévole
> de `pharmasoins.ca` n’héberge aucune base centrale de dossiers patients et ne signe aucun mandat de
> fournisseur (art. 77 de la Loi sur les renseignements de santé et de services sociaux [LRSSS] / art. 18.3 de la Loi 25). Pour les vrais dossiers patients, la pharmacie utilise le dossier local sans IA externe, connecte
> directement ses propres fournisseurs (**Mode 2 BYOK**) ou s’auto-héberge (**Mode 3**) — **zéro transit de
> dossiers patients vers `api.pharmasoins.ca`**. Le **Mode 1** public de démonstration (`api.pharmasoins.ca` / `ca-montreal-1`)
> est strictement réservé aux essais dénominalisés (zéro nom, numéro d’assurance maladie [NAM], date de naissance [DDN] ou téléphone).

| Service | Utilisation prévue | Statut |
| --- | --- | --- |
| **IA directe BYOK — CQL Canada (`https://direct.api.cql.ca/v1`)** (`Digby-Dart-1`, mode *Approfondi* `DeepSeek-V4.1-Flash-1214`, Colombie-Britannique, **conservation zéro [ZDR]**, appel direct du navigateur) | Rédaction documentaire assistée (SOAP), questions d’accueil, traduction — contrat direct entre 2 parties `Pharmacie ↔ CQL` (aucun transit par `api.pharmasoins.ca`) | ☐ Activé (clé propre + DPA CQL signée) ☐ Désactivé |
| **IA locale auto-hébergée** (Ollama / LM Studio / vLLM / llama.cpp sur l’infrastructure de la pharmacie) | Aucune sortie infonuagique (100 % local) | ☐ Activé ☐ Désactivé |
| **IA désactivée** (mode hors ligne dans **Paramètres → IA clinique**) | Protocoles cliniques locaux hors ligne seulement, zéro sortie réseau | ☐ Activé ☐ Désactivé |
| **Boîte QR éphémère chiffrée dans le navigateur** (serveur souverain Montréal `ca-montreal-1`, zéro proxy Cloudflare, facultative — désactivable en mode hors ligne strict ou via serveur LAN local) | Collecte d’accueil ; paquets chiffrés AES-256-GCM pour la clé de la pharmacie supprimés dès récupération (**24 heures au maximum**) | ☐ Compris ☐ Mode hors ligne / LAN utilisé |
| **Partage SMS / courriel** (`SELF_HOSTED_MODE=false` sur `pharmasoins.ca` : envoi hébergé pour vrais patients **désactivé** ; envoi d’essai démo limité optionnel pour tester sur son propre appareil seulement) | Copier-coller dans le logiciel de gestion de pharmacie (LGP / PMS), messagerie propre à la pharmacie, ou compte SMS direct côté navigateur (Pingram Canada, ClickSend, VoIP.ms, Telnyx — lien générique sans renseignement de santé uniquement) | ☐ Copier-coller / courriel propre ☐ Compte SMS direct (DPA archivée) |
| **Télécopie / relais privé auto-hébergé** (`SELF_HOSTED_MODE=true` sur serveur de la pharmacie seulement — Mode 3) | Désactivé sur `pharmasoins.ca` ; si activé en auto-hébergement, une évaluation des facteurs relatifs à la vie privée (EFVP) distincte est requise | ☐ Non utilisé ☐ Auto-hébergé — EFVP jointe |

- [ ] Aucun renseignement clinique n’est envoyé par SMS ou par courriel.
- [ ] Le **Mode 1 (démo publique)** (`api.pharmasoins.ca`) n’est jamais utilisé avec de vrais patients ; le
      mode pharmacie (Sans IA, IA locale ou compte CQL direct BYOK) est activé avant tout dossier réel.
- [ ] Les identifiants patients ne sont pas saisis dans les champs de texte libre envoyés à l’IA ; l’aperçu
      filtré est vérifié avant l’envoi (minimisation technique ≠ anonymisation juridique Loi 25 / LRSSS).
- [ ] Si la pharmacie active son propre compte **CQL Canada (`https://direct.api.cql.ca/v1`)**, elle
      confirme que la dictée vocale par navigateur est désactivée, que les en-têtes `X-CQL-Serving-Region: CA-BC`
      et `X-CQL-Capacity-Class: cql-hardware` sont vérifiés côté navigateur, et que comme l’inférence CQL
      s’exécute en **Colombie-Britannique (hors Québec)**, une EFVP documentée (art. 17 Loi 25 / art. 78
      LRSSS) ainsi que l’entente directe de traitement des données (DPA) obtenue auprès de `privacy@cql.ca` sont signées et archivées
      par la pharmacie avant tout usage avec de vrais patients. Une pharmacie exigeant zéro traitement hors
      Québec choisit **IA sur cet ordinateur** (Ollama / LM Studio) ou **Sans IA externe** (urgence : **911** ·
      Info-Santé : **811**).

> **Indépendance — CQL Canada (`cql.ca`) :** Pharmasoins n’a **aucune affiliation commerciale, aucun
> partenariat, aucun parrainage et aucune commission** avec Canada Quant Labs Inc. (`cql.ca`). CQL est
> suggéré uniquement pour son épinglage matériel souverain en Colombie-Britannique, sa conservation zéro
> (ZDR), sa démarche directe de DPA adaptée aux milieux de santé et son coût très bas d’environ 0,002 $ par
> consultation (paiement à l’usage ; tarifs et offres en vigueur sur `https://cql.ca`). L’IA locale
> (Ollama / LM Studio) ou le mode hors ligne sans IA externe demeurent toujours disponibles.

## 4. Validation des documents et des ententes

- [ ] **Ententes DPA directes (entre 2 parties)** obtenues et archivées directement par la pharmacie auprès de
      ses fournisseurs choisis : **CQL Canada** (`privacy@cql.ca`, si IA CQL activée), fournisseur SMS choisi
      (Pingram Canada, ClickSend, VoIP.ms ou Telnyx, si SMS direct activé) et son propre hébergeur local ou infonuagique
      le cas échéant. *(Aucun contrat fournisseur art. 77 n’est signé avec `pharmasoins.ca`.)*
- [ ] **Guide sans intermédiaire (art. 77 LRSSS / art. 18.3 Loi 25)** consulté et consigné : [`docs/contrat-art77-modele.md`](contrat-art77-modele.md) (version web : `/contrat-art77`).
- [ ] **EFVP et transfert hors Québec (art. 106 / 78 LRSSS)** : [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md).
- [ ] **Registre PST / gouvernance (art. 107 LRSSS)** : [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md).
- [ ] **EFVP fournisseurs complétée et signée** : [`docs/vendor-efvp-checklist.md`](vendor-efvp-checklist.md) (version web : `/conformite-efvp`), y compris
      la section 3 (risques) et la section 4 (signature du RPRP).
- [ ] **Registre des incidents** en place : [`docs/incident-response.md`](incident-response.md) (version web : `/conformite-incidents`), avec la
      procédure de notification à la Commission d’accès à l’information du Québec (CAI) et la conservation minimale de 5 ans.
- [ ] **Avis de confidentialité patients** remis ou affiché, incluant les coordonnées du RPRP de la pharmacie et les
      modalités d’accès, de rectification et de retrait.
- [ ] **Procédure de droits (30 jours)** en place : [`docs/privacy-rights-procedure.md`](privacy-rights-procedure.md)
      (le canal **confidentialite@pharmasoins.ca** concerne uniquement le site public, jamais les dossiers patients).
- [ ] **Formation du personnel** complétée : verrouillage du poste, mots de passe, absence de données
      cliniques par courriel/SMS, vérification de l’aperçu avant l’envoi à l’IA.
- [ ] **Sauvegarde et restauration** testées ; la durée de conservation des dossiers (selon les règles de l’Ordre des pharmaciens du Québec [OPQ] et de la Régie de l’assurance maladie du Québec [RAMQ]) est approuvée.
- [ ] **Preuves directes CQL archivées dans le dossier de gouvernance de la pharmacie** (si CQL BYOK activé) :
      DPA signée directement entre la pharmacie et CQL (`privacy@cql.ca`), politique ZDR et épinglage C.-B.
      (`sovereign_models`) confirmés. Ces ententes privées relèvent exclusivement de la pharmacie et ne sont
      jamais publiées sur GitHub.

### Parcours direct confirmé avec Canada Quant Labs (CQL) en 4 étapes

1. **Ouvrir le compte et activer l’épinglage C.-B. en libre-service** sur `https://app.cql.ca/account/keys#bc-pinning` :
   - activer en un clic **Pin all models to CQL-owned BC hardware (fail-closed)** ;
   - désactiver les outils Web côté serveur (`web_search`, `web_fetch`, `web_research`) sur la clé API de la pharmacie.
2. **Écrire à `privacy@cql.ca`** avec l’objet exact :
   `Law 25 / LRSSS art. 77 DPA — [Nom légal de la pharmacie]`
   *(ou utiliser l’assistant local dans **Paramètres → IA clinique** pour générer ce courriel sans envoyer vos informations à Pharmasoins).*
3. **Transmettre les 4 informations de la section 04** de l’entente ainsi que le courriel du compte CQL :
   - Nom légal exact de la pharmacie (tel qu’inscrit au REQ) ;
   - Adresse officielle enregistrée de la pharmacie ;
   - Signataire autorisé(e) (nom complet et titre) ;
   - Responsable de la protection des renseignements personnels / RPRP (nom complet et courriel) ;
   - Courriel du compte CQL de la pharmacie (pour obtenir en un seul retour le PDF pré-rempli prêt à signer et faire confirmer l’épinglage matériel exclusif en Colombie-Britannique `sovereign_models`, refus sécuritaire HTTP 503 sans débordement hors Canada).
4. **Signer en 1 retour PDF et archiver localement :** l’entente directe à deux parties entre la pharmacie et Canada Quant Labs Inc. (contrat autonome régi par le droit de la Colombie-Britannique avec réserve impérative préservant la Loi 25, la LRSSS et la signature électronique en vertu de la Loi concernant le cadre juridique des technologies de l’information [LCCJTI], sans aucune implication de Pharmasoins) est transmise en PDF prêt à signer (sans portail tiers). Signer la page 5, retourner le PDF par courriel à `privacy@cql.ca` pour contresignature, archiver la copie contresignée et la trousse EFVP dans le cartable RPRP privé de la pharmacie (avec l’EFVP écrite du RPRP couvrant le traitement hors Québec en C.-B.), puis cliquer sur **Vérifier la connexion** dans **Paramètres → IA clinique** pour confirmer `GET /v1/auth/key` (`sovereign_models`) ainsi que `X-CQL-Serving-Region: CA-BC` et `X-CQL-Capacity-Class: cql-hardware`.

> Pour remettre un résumé simple en 1 page au pharmacien propriétaire, imprimer la page [`/fiche-proprietaire`](https://pharmasoins.ca/fiche-proprietaire).

## 5. Signatures

| Champ | Réponse |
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
