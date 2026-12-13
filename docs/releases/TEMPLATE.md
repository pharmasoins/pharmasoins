# Release note template / Modèle de note de version

Copy this file to `docs/releases/YYYY-MM-DD.md` (or `YYYY-MM-DD-N.md` when publishing multiple releases
on the same calendar date — always use the actual Quebec calendar date, never a future date),
fill **both** `## Français` and `## English` sections, link it from [`docs/README.md`](../README.md),
and publish the same text as a GitHub Release (`vYYYY.MM.DD` or `vYYYY.MM.DD.N`) on the deployed commit.

---

# Release YYYY-MM-DD — <Short bilingual or FR/EN title>

> **Langue / Language :** [Français](#français) · [English](#english)

- **Release date / Date :** YYYY-MM-DD
- **Release tag / Étiquette :** `vYYYY.MM.DD`
- **Branch / Branche :** `main`
- **Previous release / Version précédente :**
- **Deployed code / Code déployé :**
- **Live URL / Site en direct :** https://pharmasoins.ca

## Français

### Résumé

Ce qui a été mis en production, en langage clair, et pourquoi.

### Changements visibles et opérationnels

- **Portail patient / Formulaire :**
- **Tableau de bord pharmacie :**
- **Exploitation et sécurité :**

### Notes d’exploitation et limites connues

- Variables d’environnement, migrations D1, limites connues et suivi prévu. Ne jamais copier de secrets.

## English

### Summary

What shipped, in plain language, and why.

### User-facing & operational changes

- **Patient portal / Form:**
- **Pharmacy dashboard:**
- **Operations & security:**

### Operational notes & known limitations

- Environment variables, D1 migrations, known limitations, and follow-up ownership. Never paste secret values.

<details>
<summary>Détails techniques, commits, vérifications et retour arrière / Technical details, commits, verification &amp; rollback</summary>

### Included commits

| Commit | Type | Summary |
| --- | --- | --- |
|  |  |  |

### Verification &amp; post-deploy checks

- `npm run check`, unit suites, Playwright E2E suites, and live `https://pharmasoins.ca` verification results.

### Rollback

The previous live commit and revert procedure.

</details>
