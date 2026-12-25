# Contribuer à Pharmasoins / Contributing to Pharmasoins

Merci de contribuer à **Pharmasoins** — une plateforme québécoise **gratuite à perpétuité, open source (licence GNU GPLv3), sans dépendance imposée et à zéro donnée patient sur nos serveurs**.

Thank you for contributing to **Pharmasoins** — a **free-forever, GNU GPLv3 open-source, zero-vendor-lock-in Québec pharmacy platform where patient data never leaves the pharmacy's local work computer**.

---

## Principes non négociables / Non-negotiable guardrails

1. **Aucune donnée patient sur les serveurs Pharmasoins :** Le site Web et le relais central ne conservent que les renseignements **publics** des pharmacies (nom, téléphone, télécopieur, adresse, heures d’ouverture) et des enveloppes chiffrées temporaires supprimées dès livraison. Ne soumettez **jamais** de données patient réelles, numéros d’assurance maladie (RAMQ), ordonnances réelles ou captures nominatives dans une issue, une PR, un jeu d’essai ou un appel MCP.
2. **Logiciel libre, sans verrouillage :** Toute pharmacie ou personne contributrice doit pouvoir forker le dépôt, auditer chaque ligne de code et exécuter sa propre instance locale (avec son propre coffre chiffré local) sans dépendre de nos serveurs ni d’aucune IA commerciale.
3. **Droits d’auteur des sources tierces :** La licence GNU GPLv3 couvre le code et les schémas originaux de Pharmasoins. Ne copiez jamais intégralement des fiches sous droits d’auteur (ABCPQ, OPQ, INESSS, CPS, etc.) ; appuyez plutôt chaque règle clinique sur des paramètres structurés et des références URL officielles vérifiables.
4. **Dénomination :** Utilisez **Pharmasoins** et **Pharmasoins context graph** dans toute nouvelle documentation visible par l’utilisateur.

---

## Démarrage rapide (Fork & exécution locale)

Prérequis : Node.js 20+ (CI sur Node 22). Pour les outils PDF/OCR du serveur graphe uniquement : `pdftotext`, `pdfinfo`, `pdftoppm` et `tesseract`.

```bash
git clone https://github.com/<votre-compte>/pharmasoins.git
cd pharmasoins
npm ci
npm run check         # vérification syntaxique et build statique dist/
npm run preview:8795  # prévisualisation locale (données synthétiques)
```

### Exécuter les tests localement

- **Suite Web / consultation / relais (compatible Windows, macOS et Linux) :**
  ```bash
  node --test test/site.test.mjs test/pages-build.test.mjs test/public-ux.test.mjs test/clinical-metrics.test.mjs test/consultation-handoff.test.mjs test/consultation-s4.test.mjs test/consultation-s5a.test.mjs test/don-checkout.test.mjs
  ```
- **Suite CI complète (Linux / Ubuntu, requiert `poppler-utils` et `/usr/bin/flock`) :**
  ```bash
  npm run test:ci
  ```

---

## Comment les pharmaciens peuvent contribuer (sans savoir programmer)

1. **Proposer ou corriger une règle clinique (PL 67, PL 41, PL 31) ou un code RAMQ :**
   - Ouvrez un billet (*issue*) avec le modèle **Mise à jour clinique / règle RAMQ** en citant la source officielle (INESSS, OPQ, RAMQ, Santé Canada, LégisQuébec) et sa date d’entrée en vigueur, **ou**
   - Soumettez une demande de fusion (*Pull Request*) modifiant les fichiers JSON sous `protocols/` (lorsqu’activés) sans aucune donnée nominative.
2. **Signaler un bogue d’interface ou d’accessibilité (FR / EN) :**
   - Ouvrez un billet (*issue*) **Bug report** avec étapes de reproduction et données strictement fictives.
3. **Améliorer la documentation ou les guides de déploiement local / MCP :**
   - Modifiez `docs/` et vérifiez avec `git diff --check` et `npm run check`.

---

## Liste de contrôle avant d’ouvrir une demande de fusion (*Pull Request*)

- [ ] Aucun secret, jeton, mot de passe ou donnée patient réelle (utilise uniquement des données synthétiques).
- [ ] Aucune donnée patient persistée en clair côté site Web, Worker ou base D1 centrale.
- [ ] Aucun texte tiers protégé copié sans droit de réutilisation explicite.
- [ ] Fin de ligne LF et absence d’espaces superflus (`git diff --check` vide).
- [ ] `npm run check` et les tests pertinents passent localement.

## Notes de version bilingues FR / EN (obligatoire depuis 2026-12-10)

Toute mise en production sur `main` — version ou correctif — doit inclure une note de version **bilingue (français et anglais)**.

1. Copier [`docs/releases/TEMPLATE.md`](docs/releases/TEMPLATE.md) vers `docs/releases/AAAA-MM-JJ.md`
   (ou `AAAA-MM-JJ-N.md` s’il y a plusieurs déploiements le même jour — toujours selon la date
   civile réelle au Québec, sans jamais incrémenter vers une date future).
2. Remplir **les deux sections `## Français` et `## English`** (résumé, changements visibles,
   notes d’exploitation, limites connues), ainsi que les commits, les vérifications et la procédure de retour arrière (*rollback*).
3. Ajouter le lien dans la section **Releases** de [`docs/README.md`](docs/README.md).
4. Valider le format bilingue avec `node scripts/sync-releases.mjs --check-only` (et `npm run check`).
5. Publier la même note bilingue dans une GitHub Release sur le commit déployé, par exemple
   `gh release create vAAAA.MM.JJ --target <sha> --notes-file docs/releases/AAAA-MM-JJ.md`
   (ou `vAAAA.MM.JJ.N` pour un déploiement supplémentaire le même jour).
6. Vérifier le site en direct après le déploiement et consigner le résultat dans la note.

Ne jamais inclure de secret, de jeton, de donnée patient réelle ou de configuration locale dans une
note de version.
