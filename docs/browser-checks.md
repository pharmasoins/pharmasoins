# Local synthetic browser checks

`test/browser-check.mjs` is a synthetic-only harness. It serves the checked-in `site/` files from a temporary local server, mocks `/status` and `/writer-api/intake` in-process, and makes no external request, production write, model call or real booking. It is not part of `npm test` and adds no production dependency.

Use an existing Playwright installation and Chromium binary. On the host used for the 2026-11-15 checks:

```bash
PLAYWRIGHT_CORE=<path-to-playwright-core>/index.mjs \
CHROME_PATH=<path-to-chromium> \
node test/browser-check.mjs
```

The harness checks 1440/390/320 px layout on `/`, `/patient.html`, `/professionnel.html`, `/agent.html`, `/comment.html`, `/writer` and `/patient-demo.html`: no horizontal overflow, one `h1`, a skip link, no runtime error and same-origin requests only. The status inventory is asserted on `/professionnel.html`, the copy/consent controls on `/agent.html`, and the landing page is asserted to show exactly three audience choices, no status inventory and a header nav reaching the three audience pages plus `/comment.html`. The patient page is asserted to carry the eight-locale switch, a primary `/consultation/` request link and no « conseil ». Keyboard coverage: skip link first, skip link moves focus to `main`, then Tab order visits `/patient.html`, `/professionnel.html`, `/agent.html` in that order with a visible focus outline. Clipboard denial opens and focuses the selectable prompt. The remaining checks cover status unavailable/malformed states, the failed/degraded pipeline aggregates and labels, writer text/file/URL/contribution success, 401/400, client URL rejection without an API call, a destroyed-socket network failure that is ignored only for the mocked writer intake while an unrelated socket failure is still reported, no browser storage, synthetic demo completion/edit-confirmation reset/reload reset, and no external requests.

The 2026-11-15 re-run produced **166 checks, 0 failed**. Set `PLAYWRIGHT_CORE` to an installed `playwright-core` module if the package is not resolvable from the project, and point `CHROME_PATH` at an installed Chromium build (the `chromium-*` directory number changes with Playwright upgrades). A non-zero exit or listed failure is a real test failure; mocked responses do not validate the live backend, Cloudflare edge or production writer. The harness serves `/patient.html`, `/professionnel.html` and `/agent.html`; it cannot test the deployed nginx routing of `/patient`, `/professionnel` or `/agent`, and `/consultation/` is out of scope until that route ships.
