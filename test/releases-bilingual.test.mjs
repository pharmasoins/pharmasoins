import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  checkAllReleases,
  tagFromFilename,
  validateReleaseMarkdown,
} from '../scripts/sync-releases.mjs';

test('all existing release notes and TEMPLATE.md provide both Français and English sections cleanly', async () => {
  const report = checkAllReleases();
  assert.equal(report.ok, true, `Release validation issues:\n${report.issues.join('\n')}`);
  assert.ok(report.files.length >= 17, `expected at least 17 release files, got ${report.files.length}`);

  assert.equal(tagFromFilename('2026-12-08-1.md'), 'v2026.12.08.1');
  assert.equal(tagFromFilename('2026-12-10.md'), 'v2026.12.10');
  assert.equal(tagFromFilename('2026-12-12.md'), 'v2026.12.12');

  const release114 = await fs.readFile(new URL('../docs/releases/2026-12-11-4.md', import.meta.url), 'utf8');
  assert.match(release114, /^# Release 2026-12-11 \(4\)/);
  assert.doesNotMatch(release114, /2026-12-14/);

  const template = await fs.readFile(new URL('../docs/releases/TEMPLATE.md', import.meta.url), 'utf8');
  assert.match(template, /^## Français$/m);
  assert.match(template, /^## English$/m);
});

test('validateReleaseMarkdown catches missing French/English sections and date mismatches', () => {
  const missingFr = '# Release 2026-12-15\n\n## English\n\n### Summary\n\nSome English text long enough to pass.\n';
  assert.ok(validateReleaseMarkdown('2026-12-15.md', missingFr).some((msg) => msg.includes('Français')));

  const missingEn = '# Release 2026-12-15\n\n## Français\n\n### Résumé\n\nDu texte en français suffisamment long.\n';
  assert.ok(validateReleaseMarkdown('2026-12-15.md', missingEn).some((msg) => msg.includes('English')));

  const wrongDate = '# Release 2026-12-99\n\n## Français\n\nTexte suffisamment long pour le test français.\n\n## English\n\nLong enough English text for validation check.\n';
  assert.ok(validateReleaseMarkdown('2026-12-15.md', wrongDate).some((msg) => msg.includes('2026-12-15')));
});
