# Release note template

Copy this file to `docs/releases/YYYY-MM-DD.md` (or `YYYY-MM-DD-N.md` when publishing multiple releases
on the same calendar date — always use the actual Quebec calendar date, never a future date),
fill every section, link it from [`docs/README.md`](../README.md), and publish the same text as
a GitHub Release (`vYYYY.MM.DD` or `vYYYY.MM.DD.N`) on the deployed commit.

- **Release date:**
- **Branch:** `release/next` → `main`
- **Previous live commit:**
- **Deployed code:**
- **Live URL:** https://pharmasoins.ca
- **Scope:**

## Summary

What shipped, in plain language, and why.

## Included commits

| Commit | Type | Summary |
| --- | --- | --- |
|  |  |  |

## User-facing changes

Group by area (patient intake, pharmacy dashboard, toolbox, clinical knowledge, operations). Name the
French UI labels where relevant.

## Operational notes

Environment variables, migrations, rate-limit backend, feature flags, and anything the operator must
do before or after deploying. Never paste secret values.

## Verification

Local checks, unit suites, Playwright suites, and the post-deploy live checks with their results.

## Known limitations

What is deliberately not covered, and the follow-up that owns it.

## Rollback

The previous live commit and the revert procedure.
