# À remplir avant d’utiliser Pharmasoins — Liste de vérification Loi 25 / LRSSS

**Pharmacy pre-deployment checklist (Québec)** · Version 2026-12-16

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
- [ ] **Registre nominatif du personnel (NIP PBKDF2), journal d’audit intégral et registre art. 265 LRSSS**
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

| Service | Utilisation prévue | Statut |
| --- | --- | --- |
| **IA — AWS Bedrock Canada (fournisseur géré unique)** (`ca.amazon.nova-lite-v1:0` entre `ca-central-1` Montréal et `ca-west-1` Calgary par défaut, ou mode opt-in `BEDROCK_STRICT_MONTREAL=true`) | Rédaction documentaire assistée (SOAP), questions d’accueil, traduction | ☐ Activé ☐ Désactivé (mode local) |
| **IA — auto-hébergée** (Ollama / vLLM / llama.cpp sur l’infrastructure de la pharmacie) | Aucune sortie infonuagique | ☐ Activé ☐ Désactivé |
| **IA — désactivée** (mode local seulement dans **Paramètres → IA clinique**) | Protocoles cliniques locaux hors ligne seulement, zéro sortie réseau | ☐ Activé ☐ Désactivé |
| **Relais QR chiffré de bout en bout** (Cloudflare) | Collecte d’accueil; blobs chiffrés AES-256-GCM supprimés en **24 h maximum** | ☐ Compris ☐ Non utilisé |
| **SMS (Telnyx)** | OTP ou lien générique seulement, **aucun contenu clinique** | ☐ Activé ☐ Désactivé |
| **Courriel (Resend)** | Messages opérationnels ou de vérification seulement, **aucun contenu clinique** (Resend n’est pas conforme HIPAA) | ☐ Activé ☐ Désactivé |
| **Télécopie (Telnyx, facultatif)** | Désactivé par défaut; si activé pour des télécopies cliniques, une EFVP distincte est requise | ☐ Désactivé ☐ Activé — EFVP jointe |

- [ ] Aucun renseignement clinique n’est envoyé par SMS ou par courriel.
- [ ] Les identifiants patients ne sont pas saisis dans les champs de texte libre envoyés à l’IA; l’aperçu
      filtré est vérifié avant l’envoi.
- [ ] Si l’IA infonuagique est utilisée, la pharmacie accepte la divulgation suivante : la dictée vocale par
      navigateur est désactivée, le filtrage côté client précède `/api/ai/questions` (minimisation technique,
      non une anonymisation juridique au sens de la Loi 25 / LRSSS), et le moteur principal **AWS Bedrock
      Canada** fonctionne via profils géographiques **`ca.*`** (`ca.amazon.nova-lite-v1:0` entre `ca-central-1` Montréal et `ca-west-1` Calgary par défaut sur `pharmasoins.ca`, ou en mode opt-in `BEDROCK_STRICT_MONTREAL=true` sur modèle régional direct lorsque supporté) avec **Zero Data Retention**
      vérifié (`mode=none`), journalisation désactivée et **BAA HIPAA** ; aucun repli infonuagique tiers n’est actif (Google Cloud Vertex AI a été retiré). Le routage vers `ca-west-1` Calgary
      constitue une communication **hors Québec** exigeant une EFVP (art. 17 Loi 25 / art. 78 LRSSS).
      Une pharmacie exigeant zéro sortie infonuagique peut choisir le serveur auto-hébergé ou **désactiver l’IA
      externe** dans **Paramètres → IA clinique** (l’IA demeure strictement documentaire — aucun triage automatisé ni plan de traitement).

## 4. Validation des documents et des contrats — *Documents & agreements*

- [ ] **DPA des fournisseurs** obtenus et archivés : AWS (HIPAA BAA / DPA), Cloudflare, Telnyx, Resend
      (et Stripe / Google Places si utilisés pour l’inscription pharmacie).
- [ ] **Contrat / mandat fournisseur (art. 77 LRSSS)** : [`docs/contrat-art77-modele.md`](contrat-art77-modele.md).
- [ ] **EFVP et transfert hors Québec (art. 106 / 78 LRSSS)** : [`docs/efvp-art106-art78-modele.md`](efvp-art106-art78-modele.md).
- [ ] **Registre PST / gouvernance (art. 107 LRSSS)** : [`docs/registre-pst-art107-modele.md`](registre-pst-art107-modele.md).
- [ ] **EFVP fournisseurs complétée et signée** : [`docs/vendor-efvp-checklist.md`](vendor-efvp-checklist.md), y compris
      la section 3 (risques) et la section 4 (signature du RPRP).
- [ ] **Registre des incidents** en place : [`docs/incident-response.md`](incident-response.md), avec la
      procédure de notification à la CAI et la conservation minimale de 5 ans.
- [ ] **Avis de confidentialité patients** remis ou affiché, incluant les coordonnées du RPRP et les
      modalités d’accès, de correction et de retrait.
- [ ] **Procédure de droits** en place : [`docs/privacy-rights-procedure.md`](privacy-rights-procedure.md),
      avec le canal **confidentialite@pharmasoins.ca**.
- [ ] **Formation du personnel** complétée : verrouillage du poste, mots de passe, absence de données
      cliniques par courriel/SMS, vérification de l’aperçu avant l’envoi à l’IA.
- [ ] **Sauvegarde et restauration** testées; la durée de conservation des dossiers est approuvée.
- [ ] **Vérification AWS Bedrock** archivée privément : région `ca-central-1` / `ca-west-1` (ZDR `mode=none`, journalisation des invocations désactivée dans les deux régions) et AWS HIPAA BAA confirmés. Ces documents ne sont pas publiés sur GitHub pour des raisons de confidentialité ; ils sont disponibles aux pharmacies partenaires sur
      demande à **confidentialite@pharmasoins.ca**.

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
