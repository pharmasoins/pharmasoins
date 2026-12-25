async function copy(text, source) {
  const note = document.getElementById('copied');
  try {
    await navigator.clipboard.writeText(text);
    note.textContent = 'Copié. Aucun jeton n’est inclus.';
  } catch {
    if (source) {
      source.closest('details').open = true;
      source.focus();
      source.select();
    }
    note.textContent = 'Copie indisponible. Sélectionnez le texte et copiez-le manuellement.';
  }
  note.hidden = false;
}

const copyButton = document.getElementById('copy');
if (copyButton) copyButton.addEventListener('click', () => {
  const prompt = document.getElementById('prompt');
  copy(prompt.value, prompt);
});
for (const button of document.querySelectorAll('[data-copy]')) {
  button.addEventListener('click', () => copy(button.dataset.copy));
}

async function loadStatus() {
  const message = document.getElementById('status-message');
  const date = document.getElementById('status-date');
  const fields = {
    officialDocuments: 'count-documents',
    sourceSegments: 'count-segments',
    candidateCount: 'count-candidates',
    proposals: 'count-proposals',
  };
  try {
    const response = await fetch('/status', { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000), cache: 'no-store' });
    if (!response.ok) throw new Error('Status unavailable');
    const data = await response.json();
    if (!data || !Object.keys(fields).every((key) => Number.isSafeInteger(data[key]) && data[key] >= 0)) throw new Error('Invalid status');
    for (const [key, id] of Object.entries(fields)) {
      document.getElementById(id).textContent = new Intl.NumberFormat('fr-CA').format(data[key]);
    }
    const number = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000;
    const format = value => new Intl.NumberFormat('fr-CA').format(value);
    const dateText = value => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return 'Non disponible';
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? 'Non disponible' : new Intl.DateTimeFormat('fr-CA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Toronto' }).format(parsed);
    };
    document.getElementById('base-version').textContent = number(data.sourceVersion) ? `Version ${format(data.sourceVersion)}` : 'Non disponible';
    const pipeline = data.pipeline;
    if (['completed', 'degraded', 'failed'].includes(pipeline?.status) && number(pipeline.totalStages)
      && number(pipeline.criticalStages) && number(pipeline.degradedStages)
      && pipeline.criticalStages + pipeline.degradedStages <= pipeline.totalStages) {
      const label = pipeline.status === 'failed' ? 'Cycle en échec' : pipeline.status === 'degraded' ? 'Cycle dégradé' : 'Cycle terminé';
      document.getElementById('pipeline-date').textContent = `${label} · ${dateText(pipeline.lastCompletedAt)} · heure du Québec`;
      const stages = (count) => `${format(count)} étape${count > 1 ? 's' : ''}`;
      document.getElementById('pipeline-stages').textContent = `${stages(pipeline.criticalStages)} en échec sur ${format(pipeline.totalStages)} · ${stages(pipeline.degradedStages)} dégradée${pipeline.degradedStages > 1 ? 's' : ''}`;
    }
    const coverage = data.reviewedCoverage;
    if (coverage?.status === 'reported' && number(coverage.total) && number(coverage.unknown) && coverage.unknown <= coverage.total) {
      document.getElementById('coverage-unknown').textContent = `${format(coverage.unknown)} / ${format(coverage.total)}`;
    }
    document.getElementById('independent-needs').textContent = number(data.independentSourceNeeds) ? format(data.independentSourceNeeds) : 'Non disponible';
    const updated = typeof data.updatedAt === 'string' ? new Date(data.updatedAt) : new Date(NaN);
    date.textContent = Number.isNaN(updated.getTime()) ? 'Date de mise à jour non disponible' : `Mis à jour le ${new Intl.DateTimeFormat('fr-CA', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Toronto' }).format(updated)} · heure du Québec`;
    message.textContent = data.sharedClinicalReady === false
      ? 'La disponibilité documentaire ne démontre pas une préparation à l’usage clinique. Les extraits automatiques ne constituent pas une vérification humaine; le pharmacien doit en évaluer l’applicabilité.'
      : 'Inventaire documentaire disponible. Ces compteurs ne prouvent pas la validité clinique des contenus.';
  } catch {
    date.textContent = 'État temporairement indisponible';
    message.textContent = 'Impossible de charger les statistiques. Aucun total ni niveau de validation n’est présumé. Consultez les sources officielles et réessayez plus tard.';
  }
}

// The status block lives on professionnel.html only; other pages load this script for copy only.
if (document.getElementById('status-message')) loadStatus();
