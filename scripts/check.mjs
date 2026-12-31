import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FILES = [
  'server.mjs',
  'mcp-auth-store.mjs',
  'mcp-submissions.mjs',
  'mcp-oauth.mjs',
  'scripts/mcp-keys.mjs',
  'scripts/stage.mjs',
  'scripts/curate.mjs',
  'scripts/publish-eligible.mjs',
  'scripts/resolve-opq-source.mjs',
  'scripts/dkg.mjs',
  'scripts/hermes-run.mjs',
  'scripts/hermes-bundles.mjs',
  'scripts/hermes-collect.mjs',
  'scripts/hermes-guard.mjs',
  'scripts/hermes-convert.mjs',
  'scripts/foundation-cycle.mjs',
  'scripts/hermes-ingest.mjs',
  'scripts/hermes-budget.mjs',
  'scripts/robots.mjs',
  'scripts/intake.mjs',
  'scripts/html-text.mjs',
  'scripts/readiness.mjs',
  'scripts/opq-excerpts.mjs',
  'scripts/billing-evidence.mjs',
  'writer.mjs',
  'evidence.mjs',
  'catalog.mjs',
  'status.mjs',
  'scripts/collect.mjs',
  'scripts/vault.mjs',
  'scripts/review-queue.mjs',
  'scripts/curator-backend-hermes.mjs',
  'scripts/source-integrity.mjs',
  'scripts/checkpoint-integrity.mjs',
  'scripts/source-evidence.mjs',
  'scripts/prepare-review.mjs',
  'scripts/coverage.mjs',
  'scripts/discovery-feedback.mjs',
  'scripts/owner-lock.mjs',
  'scripts/loop-lock.mjs',
  'scripts/foundation-loop.mjs',
  'scripts/curator-loop.mjs',
  'scripts/scheduled-session.mjs',
  'scripts/curation-backlog.mjs',
  'scripts/reconcile-wm.mjs',
  'scripts/resolve-source-reuse.mjs',
  'scripts/privacy-exceptions.mjs',
  'scripts/privacy-screening.mjs',
  'scripts/promote-approved.mjs',
  'scripts/contribution.mjs',
  'scripts/aqpp-agreement.mjs',
  'query-guard.mjs',
  'scripts/reclamacie-sources.mjs',
  'scripts/clinical-cases.mjs',
  'scripts/seed-pl67.mjs',
  'scripts/extract-pl67.mjs',
  'scripts/quarantine.mjs',
  'scripts/migrate-legacy-accounting.mjs',
  'site/site.js',
  'site/patient-demo.js',
  'site/theme.js',
  'site/site-lang.js',
  'site/date-input.js',
  'site/don.js',
  'site/commentaires.js',
  'clinical/shared/feedback-schema.mjs',
  'functions/api/donate/checkout.js',
  'functions/api/email-receipt.js',
  'functions/api/feedback.js',
  'clinical/workflow.mjs',
  'clinical/invitation.mjs',
  'clinical/invitation-api.mjs',
  'clinical/consultation/staff-accounts.mjs',
  'clinical/consultation/staff-pl67.mjs',
  'clinical/consultation/pl67.mjs',
  'clinical/consultation/staff-auth.mjs',
  'clinical/consultation/staff-cli.mjs',
  'clinical/consultation/dkg-compat.mjs',
  'clinical/consultation/backup.mjs',
  'clinical/collecte-server.mjs',
  'clinical/public/consultation/staff.js',
  'clinical/public/consultation/print.js',
  'clinical/public/consultation/theme-boot.js',
  'scripts/import-staff-accounts.mjs',
  'relay/config.mjs',
  'relay/registration.mjs',
  'relay/store.mjs',
  'relay/server.mjs',
  'relay/cli.mjs',
  'connector/config.mjs',
  'connector/win-security.mjs',
  'connector/server.mjs',
  'connector/snapshot.mjs',
  'connector/snapshot-cli.mjs',
  'connector/identity.mjs',
  'connector/enrollment.mjs',
  'connector/relay-client.mjs',
  'connector/operations.mjs',
  'connector/intake-store.mjs',
  'connector/intake-service.mjs',
  'connector/restore.mjs',
  'connector/analytics.mjs',
  'connector/cli.mjs',
  'clinical/shared/envelope.mjs',
  'clinical/shared/vault-crypto.mjs',
  'clinical/qr.mjs',
  'site/vault-adapters.js',
  'site/pharmacy-vault.js',
  'scripts/pharmacy-vault-server.mjs',
  'clinical/shared/phone.mjs',
  'clinical/shared/ics.mjs',
  'clinical/consultation/intake-copy.mjs',
  'site/intake.js',
  'site/consultation-handoff.js',
  'site/consultation-handoff-copy.js',
  'site/remise.js',
  'clinical/consultation/handoff-definition.mjs',
  'cloudflare/worker/consultation.mjs',
  'cloudflare/worker/consultation-handoff.mjs',
  'cloudflare/worker/consultation-places.mjs',
  'scripts/aggregate-report.mjs',
  'scripts/build-central-pages.mjs',
  'connector/relay-invite.mjs',
  'clinical/shared/relay-browser.mjs',
  'clinical/shared/submission-id.mjs',
  'clinical/shared/ramq.mjs',
  'connector/backup-sync.mjs',
  'site/staff-discovery.js',
  'site/invite-central.js',
  'site/register.js',
  'site/tableau.js',
  'site/tableau-constants.js',
  'site/tableau-schedule-utils.js',
  'site/tableau-donate-modal.js',
  'scripts/build-pages.mjs',
  'scripts/generate-seo-pages.mjs',
  'scripts/local-preview.mjs',
  'relay/static-modules.mjs',
  'functions/mcp.js',
  'functions/status.js',
  'functions/relay/v1/[[path]].js',
  'functions/.well-known/oauth-protected-resource.js',
  'functions/.well-known/oauth-protected-resource/mcp.js',
  'functions/.well-known/oauth-authorization-server.js',
  'functions/.well-known/openid-configuration.js',
  'functions/oauth/[[path]].js',
  'cloudflare/worker/mcp-oauth-proxy.mjs',
  'relay/registration-core.mjs',
  'cloudflare/worker/util.mjs',
  'cloudflare/worker/terms.mjs',
  'cloudflare/worker/readiness.mjs',
  'cloudflare/worker/authority.mjs',
  'cloudflare/worker/pharmacy.mjs',
  'cloudflare/worker/index.mjs',
  'relay/cloudflare-cli.mjs',
  'scripts/cloudflare-benchmark.mjs',
  'scripts/document-partitions.mjs',
  'scripts/rights-manifest.mjs',
  'scripts/health-canada-dpd.mjs',
  'scripts/product-metadata-contract.mjs',
  'scripts/entitlement-report.mjs',
  'scripts/test-ci.mjs',
  'clinical/shared/clinical-metrics.mjs',
  'cloudflare/worker/consultation-email.mjs',
  'cloudflare/worker/consultation-sms.mjs',
  'functions/p/[id].js',
  'scripts/pharmacy-graph.mjs',
  'scripts/pharmacy-mcp.mjs',
  'scripts/swm-publish.mjs',
  'scripts/ingest-health-canada-dpd.mjs',
  'scripts/scrape-health-canada-recalls.mjs',
  'scripts/scrape-topics.mjs',
  'clinical/shared/vaccination-domain.mjs',
  'cloudflare/worker/consultation-vaccination.mjs',
  'site/vaccination-view.js',
  'site/extra-tools-view.js',
  'site/lab-chat-agenda-utils.js',
  'site/lab-chat-rich.js',
  'site/lab-chat-view.js',
  'site/ai-assistant-privacy.js',
  'site/ai-assistant-rag.js',
  'site/ai-assistant-tools.js',
  'site/ai-assistant-usage.js',
  'site/ai-assistant-view.js',
  'clinical/shared/ai-chat.mjs',
  'functions/api/ai/chat.js',
  'clinical/shared/references-catalog-data.mjs',
  'clinical/shared/references-catalog.mjs',
  'clinical/shared/protocols.mjs',
  'clinical/shared/guidelines.mjs',
  'clinical/shared/billing.mjs',
  'clinical/shared/activities.mjs',
  'clinical/shared/clinical-evidence.mjs',
  'clinical/shared/drug-references.mjs',
  'clinical/shared/drug-interactions.mjs',
  'clinical/shared/lactation-pregnancy.mjs',
  'clinical/shared/pediatric-dosing.mjs',
  'clinical/shared/renal-hepatic-dosing.mjs',
  'clinical/shared/counter-matrices.mjs',
  'clinical/shared/travel-destinations.mjs',
  'clinical/shared/piq-vaccines.mjs',
  'clinical/shared/practice-notes.mjs',
  'clinical/shared/practice-notes-data.mjs',
  'scripts/add-practice-note.mjs',
  'scripts/sync-practice-notes-data.mjs',
  'scripts/validate-protocols.mjs',
  'scripts/audit-billing.mjs',
  'scripts/audit-activities.mjs',
  'scripts/audit-clinical-evidence.mjs',
  'scripts/clinical-audit-prepare.mjs',
  'scripts/audit-protocols.mjs',
  'scripts/audit-guidelines.mjs',
  'scripts/audit-swm-parity.mjs',
  'scripts/compile-protocols-to-dkg.mjs',
  'scripts/build-dpd-for-protocols.mjs',
  'scripts/signoff-protocol.mjs',
  'scripts/verify-citation-urls.mjs',
  'clinical/shared/ai-clinical.mjs',
  'clinical/shared/privacy-pipeline.mjs',
  'clinical/shared/privacy-governance.mjs',
  'clinical/shared/self-hosted-openai-provider.mjs',
  'clinical/shared/cql-provider.mjs',
  'clinical/shared/ai-endpoint.mjs',
  'proxy/server.mjs',
  'scripts/verify-cql-migration.mjs',
  'functions/api/ai/questions.js',
  'functions/api/ai/analyze.js',
  'clinical/shared/pl67-decision-trees.mjs',
  'clinical/shared/aqpp-claimability-data.mjs',
  'clinical/shared/ai-workflow-assist.mjs',
  'clinical/shared/input-format.mjs',
  'functions/api/ai/assist.js',
  'functions/api/ai/translate.js',
  'clinical/shared/cou-questions-i18n.mjs',
  'cloudflare/worker/consultation-verify.mjs',
  'functions/api/telnyx/fax-webhook.js',
  'clinical/shared/ai-provider.mjs',
  'clinical/shared/dkg-rag.mjs',
  'pharmasoins-graph.mjs',
  'functions/api/ai/status.js',
  'functions/api/ai/test.js',
  'functions/api/places/search.js',
  'functions/api/places/detail.js',
  'functions/api/direct-link.js',
  'functions/api/chat/gif.js',
  'site/central-invite.js',
  'site/connexion.js',
  'site/consultation-display.js',
  'site/consultation-followup-copy.js',
  'site/consultation-local.js',
  'site/demandes.js',
  'site/handoff-copy.js',
  'site/pharmacy-access.js',
  'site/places-autocomplete.js',
  'site/pro-lightbox.js',
  'site/suivi.js',
  'cloudflare/worker/consultation-cases.mjs',
  'cloudflare/worker/consultation-phone-source.mjs',
  'cloudflare/worker/consultation-phone.mjs',
  'cloudflare/worker/pages-guard.mjs',
  'cloudflare/worker/ai-route-guard.mjs',
  'cloudflare/worker/remote-vault-core.mjs',
  'cloudflare/worker/usage-metrics.mjs',
  'cloudflare/worker/git-activity-snapshot.mjs',
  'cloudflare/worker/stripe-donations.mjs',
  'cloudflare/worker/transparency-economics.mjs',
  'functions/api/remote-vault/[[path]].js',
  'functions/api/usage/beacon.js',
  'functions/api/usage/public.js',
  'site/statistiques.js',
  'site/usage-beacon.js',
  'scripts/public-stats-config.mjs',
  'scripts/refresh-git-activity.mjs',
  'scripts/setup-remote-vault-cloudflare.mjs',
  'scripts/sync-releases.mjs',
  'scripts/usage-report.mjs',
  'scripts/check.mjs',
  'clinical/shared/source-registry.mjs',
  'scripts/enrich/fetch.mjs',
  'scripts/refresh-sources.mjs',
  'clinical/shared/lab-intervals.mjs',
  'clinical/shared/lab-requisitions.mjs',
  'clinical/shared/safety-alerts.mjs',
  'clinical/shared/hybrid-search-index.mjs',
  'clinical/shared/full-dpd-index.mjs',
  'scripts/build-health-canada-recalls.mjs',
  'scripts/build-hybrid-search-index.mjs',
  'scripts/build-full-dpd-index.mjs',
  'scripts/build-swm-snapshot.mjs',
  'scripts/oracle-auto-refresh.mjs',
  'scripts/oracle-backup.mjs',
  'scripts/oracle-healthcheck.mjs',
  'scripts/oracle-weekly-qa-audit.mjs',
  'scripts/prune-legacy-swm-duplicates.mjs',
  'deploy/oracle-vps/web-server.mjs',
  'deploy/oracle-vps/sqlite-d1-adapter.mjs',
  'deploy/oracle-vps/ws-inbox-hub.mjs',
];

import { checkAllReleases } from './sync-releases.mjs';
import { checkPracticeNotesDataFresh } from './sync-practice-notes-data.mjs';

/**
 * Guard against duplicate ES module instantiation (/relay/v1/*.js) and stale CSS ?v= drift across site/*.
 */
function checkAssetVersionConsistency() {
  const siteDir = path.join(ROOT, 'site');
  const relayModules = ['vault-crypto.js', 'privacy-pipeline.js'];
  for (const mod of relayModules) {
    const urls = new Map();
    const re = new RegExp(`/relay/v1/${mod.replace('.', '\\.')}(?:\\?[^'"\\s)]+)?`, 'g');
    for (const file of fs.readdirSync(siteDir).filter((f) => f.endsWith('.js'))) {
      const text = fs.readFileSync(path.join(siteDir, file), 'utf8');
      for (const m of text.matchAll(re)) {
        const u = m[0];
        if (!urls.has(u)) urls.set(u, []);
        urls.get(u).push(file);
      }
    }
    if (urls.size > 1) {
      const detail = [...urls.entries()].map(([u, files]) => `${u} (${[...new Set(files)].join(', ')})`).join(' vs ');
      console.error(`asset-check: split ES module URL for ${mod}: ${detail}`);
      process.exit(1);
    }
  }
  const cssSheets = ['styles.css', 'tokens.css', 'intake.css', 'tableau.css'];
  const styleTargets = [
    ...fs.readdirSync(siteDir).filter((f) => f.endsWith('.html')).map((f) => path.join(siteDir, f)),
    path.join(ROOT, 'scripts', 'generate-seo-pages.mjs'),
  ];
  for (const sheet of cssSheets) {
    const sheetUrls = new Map();
    const sheetRe = new RegExp(`/${sheet.replace('.', '\\.')}(?:\\?[^'"\\s>]+)?`, 'g');
    for (const full of styleTargets) {
      const text = fs.readFileSync(full, 'utf8');
      for (const m of text.matchAll(sheetRe)) {
        const u = m[0];
        if (!sheetUrls.has(u)) sheetUrls.set(u, []);
        sheetUrls.get(u).push(path.relative(ROOT, full));
      }
    }
    if (sheetUrls.size > 1) {
      const detail = [...sheetUrls.entries()].map(([u, files]) => `${u} (${[...new Set(files)].join(', ')})`).join(' vs ');
      console.error(`asset-check: inconsistent ${sheet} ?v= query across pages: ${detail}`);
      process.exit(1);
    }
  }
}

/**
 * Run `node --check` on every repository JS/MJS entry point without exceeding
 * Windows cmd.exe command-line length limits, then verify bilingual release notes.
 */
function runSyntaxChecks() {
  for (const file of FILES) {
    execFileSync(process.execPath, ['--check', path.join(ROOT, file)], { stdio: 'inherit' });
  }
  checkAssetVersionConsistency();
  const practiceNotesData = checkPracticeNotesDataFresh();
  if (!practiceNotesData.ok) {
    for (const issue of practiceNotesData.errors) console.error(`practice-notes-data-check: ${issue}`);
    process.exit(1);
  }
  const releases = checkAllReleases();
  if (!releases.ok) {
    for (const issue of releases.issues) console.error(`release-check: ${issue}`);
    process.exit(1);
  }
  console.log(`check: ${FILES.length} files OK (${releases.files.length} bilingual release notes OK; practice-notes-data fresh)`);
}

runSyntaxChecks();
