import test from 'node:test';
import assert from 'node:assert/strict';
import { clearDkgRagCache, fetchClinicalKnowledgeContext } from '../clinical/shared/dkg-rag.mjs';

test('compactPracticeNoteForPrompt preserves quarantined intakeQuestionsToEnsure and documentationChecklist within prompt budget', async () => {
  clearDkgRagCache();
  const longList = (prefix) => Array.from({ length: 6 }, (_, i) => `${prefix} ${i + 1} — vérifier le critère clinique ${i + 1}`);
  const mockFetch = async () => new Response(JSON.stringify({
    contextGraphId: '0xE1c9E8C85fBA8FE36cb448dD94662e338D4E7155/pharmasoins-curated',
    matchedPracticeNotes: [{
      id: 'mal-de-gorge-centor-r30-benzydamine-naproxen-atb',
      title: 'Mal de gorge aigu : Centor modifié',
      consensusLevel: 'consensus',
      claimabilitySignal: 'context-dependent',
      officialRuleAlignment: 'nuanced-verify',
      practicalTakeaway: 'Évaluer et documenter le score de Centor modifié et les options d’annexe I.',
      officialCrossCheck: 'Règle 30 et INESSS PMN #888054.',
      intakeQuestionsToEnsure: [
        { fr: 'Avez-vous eu de la fièvre (≥ 38,0 °C) ?', en: 'Have you had a fever (≥ 38.0 °C)?' },
        ...longList('HINT').map((text) => ({ fr: text, en: text })),
      ],
      documentationChecklist: [
        { fr: 'Consigner le score de Centor modifié / McIsaac.', en: 'Document the Modified Centor / McIsaac score.' },
        ...longList('DOC').map((text) => ({ fr: text, en: text })),
      ],
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });

  const res = await fetchClinicalKnowledgeContext({
    env: { PHARMASOINS_MCP_ORIGIN: 'http://127.0.0.1:27133' },
    scrubbed: { locale: 'fr', category: 'consultation', motif: 'Mal de gorge fébrile' },
    task: 'analyze',
    fetchImpl: mockFetch,
  });
  assert.ok(res);
  assert.match(res.promptBlock.anecdotalPracticeNotesQuarantine, /ANECDOTAL PEER NOTES ONLY/i);
  const pn = res.promptBlock.practiceNotes?.[0];
  assert.ok(pn, 'practice note must be present in promptBlock');
  assert.equal(pn.evidenceTier, 'anecdotal-peer-discussion');
  assert.ok(Array.isArray(pn.intakeQuestionsToEnsure));
  assert.ok(Array.isArray(pn.documentationChecklist));
  assert.ok(pn.intakeQuestionsToEnsure.length >= 1 && pn.intakeQuestionsToEnsure.length <= 4);
  assert.ok(pn.documentationChecklist.length >= 1 && pn.documentationChecklist.length <= 4);
  assert.match(pn.intakeQuestionsToEnsure[0], /fièvre/);
  assert.match(pn.documentationChecklist[0], /Centor/);
  assert.ok(JSON.stringify(res.promptBlock).length <= 4000);
  clearDkgRagCache();
});
