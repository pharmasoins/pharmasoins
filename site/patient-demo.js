export const NOTICE = 'Exemple de parcours — aucune demande envoyée, aucun rendez-vous réel.';
export const NARRATIVE_LIMIT = 1500;
const missing = [['unknown', 'Ne sait pas'], ['refused', 'Préfère ne pas répondre']];
export const CHANGE_CHOICES = [['demo-change', 'Changement d’il y a deux jours · détails à vérifier'], ...missing];
export const STEPS = [
  { id: 'narrative', label: 'Votre récit d’exemple', question: 'Qu’aimeriez-vous expliquer au pharmacien?', help: 'Inventez une situation : symptômes, effets ressentis, préoccupations et contexte. Aucun nom réel, NAM, téléphone, courriel ni renseignement de santé réel. Ce texte est facultatif et ne sera pas analysé par une IA.', options: [['written', 'Ajouter un récit d’exemple'], ['omitted', 'Continuer sans récit'], ...missing] },
  { id: 'onset', label: 'Début et évolution', question: 'Quand la situation a-t-elle commencé? Comment évolue-t-elle?', options: [['yesterday', 'Depuis hier'], ['days', 'Depuis quelques jours'], ['longer', 'Depuis plus longtemps'], ...missing], followup: { id: 'course', label: 'Évolution', question: 'Depuis le début, comment cela évolue-t-il?', options: [['stable', 'Plutôt stable'], ['worse', 'S’aggrave selon le scénario'], ['better', 'S’améliore'], ['variable', 'Varie au fil du temps'], ...missing] } },
  { id: 'symptoms', label: 'Symptômes rapportés', question: 'Quel symptôme souhaitez-vous surtout décrire?', help: 'Le récit libre peut préciser la localisation, la fréquence, les autres symptômes ou les effets ressentis. Aucun de ces choix ne permet d’écarter une urgence.', options: [['itch', 'Démangeaisons localisées'], ['redness', 'Rougeur localisée'], ['other', 'Autre symptôme décrit dans le récit'], ['none-reported', 'Aucun symptôme rapporté : question sur un traitement'], ...missing] },
  { id: 'severity', label: 'Intensité et retentissement', question: 'Comment la situation est-elle ressentie?', options: [['mild', 'Gêne légère rapportée'], ['moderate', 'Gêne modérée rapportée'], ['strong', 'Gêne importante rapportée'], ...missing], followup: { id: 'impact', label: 'Retentissement', question: 'Quelles conséquences sur le quotidien?', options: [['none-reported', 'Pas de retentissement rapporté'], ['sleep', 'Sommeil perturbé'], ['activities', 'Activités habituelles perturbées'], ['both', 'Sommeil et activités perturbés'], ...missing] } },
  { id: 'treatments', label: 'Médicaments et changements', question: 'Que faut-il savoir des médicaments dans ce scénario?', options: [['none-reported', 'Aucun médicament rapporté — à vérifier'], ['stable', 'Traitement d’exemple sans changement rapporté'], ['change', 'Changement de traitement d’exemple récent'], ...missing], followup: { id: 'change', label: 'Changement récent', question: 'Que sait-on du changement?', when: 'change', options: CHANGE_CHOICES } },
  { id: 'allergies', label: 'Allergies et réactions', question: 'Une allergie ou une réaction antérieure est-elle rapportée?', help: 'Les allergies sont distinctes des médicaments et des effets ressentis. Tout détail doit être vérifié par le pharmacien.', options: [['none-reported', 'Aucune allergie rapportée — à vérifier'], ['reported', 'Allergie ou réaction d’exemple rapportée, détails à clarifier'], ...missing] },
  { id: 'otc', label: 'Autres produits et prises', question: 'Et les autres produits ou les difficultés de prise?', help: 'Inclure, si pertinent dans le récit d’exemple, les produits sans ordonnance, suppléments et doses oubliées. Aucun conseil de modification de dose n’est donné ici.', options: [['none-reported', 'Aucun autre produit ni difficulté rapportés — à vérifier'], ['products', 'Produit sans ordonnance ou supplément d’exemple à préciser'], ['adherence', 'Difficulté de prise ou oubli d’exemple à préciser'], ['both', 'Produits et difficultés de prise à préciser'], ...missing] },
  { id: 'actions', label: 'Mesures déjà essayées', question: 'Qu’a-t-on déjà essayé, et avec quel résultat?', options: [['nothing', 'Rien essayé selon le scénario'], ['helped', 'Une mesure d’exemple a aidé, détails à vérifier'], ['not-helped', 'Une mesure d’exemple n’a pas aidé, détails à vérifier'], ['other', 'Mesure et résultat décrits dans le récit'], ...missing] },
  { id: 'expectations', label: 'Préoccupations et attentes', question: 'Qu’aimeriez-vous obtenir de cet échange?', options: [['effects', 'Mieux comprendre les effets ressentis'], ['concern', 'Discuter d’une inquiétude'], ['options', 'Comprendre les possibilités et les prochaines étapes'], ['other', 'Autre attente décrite dans le récit'], ...missing] },
  { id: 'orientation', label: 'Pertinence et orientation', question: 'Avant tout envoi : la pertinence reste à déterminer.', help: 'Ce prototype ne vérifie ni l’urgence, ni le champ d’exercice actuel (Lois 31, 41 et 67), ni les qualifications ou services offerts. Les réponses ne donnent aucune autorisation clinique. Un pharmacien doit évaluer la situation à partir de sources applicables validées.', options: [['understood', 'Compris : aucune consultation ni orientation n’est approuvée ici'], ...missing] },
  { id: 'slot', label: 'Relais d’exemple', question: 'Souhaitez-vous simuler un envoi, sans réserver?', help: 'Contact fixe : Patient Exemple · téléphone absent. Aucun agenda consulté. Même un créneau d’exemple ne signifie pas qu’une consultation est indiquée.', options: [['no-slot', 'Aucun créneau : illustrer seulement le résumé'], ['demo-am', 'EXEMPLE · Jour A · 10 h à 10 h 30'], ['demo-pm', 'EXEMPLE · Jour B · 14 h à 14 h 30']] }
];

export function createState() {
  return { step: 0, answers: {}, reviewed: false, callback: false, complete: false, editing: false };
}
export function validateNarrative(value) {
  return typeof value === 'string' && value.length <= NARRATIVE_LIMIT && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);
}
function activeFollowup(step, answers) {
  return step.followup && (!step.followup.when || answers[step.id] === step.followup.when) ? step.followup : null;
}
export function answerLabel(id, value) {
  const step = STEPS.find(step => step.id === id) ?? STEPS.map(step => step.followup).find(step => step?.id === id);
  return step?.options.find(option => option[0] === value)?.[1] ?? 'Non renseigné';
}
function validAnswer(state, step) {
  if (!step.options.some(([value]) => value === state.answers[step.id])) return false;
  if (step.id === 'slot' && state.answers.orientation !== 'understood' && state.answers.slot !== 'no-slot') return false;
  if (step.id === 'narrative' && state.answers.narrative === 'written' && (!validateNarrative(state.answers.narrativeText) || !state.answers.narrativeText.trim())) return false;
  const followup = activeFollowup(step, state.answers);
  return !followup || followup.options.some(([value]) => value === state.answers[followup.id]);
}
export function patientSummary(state) {
  return STEPS.map(step => {
    const followup = activeFollowup(step, state.answers);
    let value = answerLabel(step.id, state.answers[step.id]);
    if (step.id === 'narrative' && state.answers.narrative === 'written') value = state.answers.narrativeText ?? 'Non renseigné';
    if (followup) value += ` · ${followup.label} : ${answerLabel(followup.id, state.answers[followup.id])}`;
    return { id: step.id, label: step.label, value };
  });
}
export function followupQuestions(state) {
  const questions = [];
  for (const step of STEPS) {
    const value = state.answers[step.id];
    if (!value) questions.push(`${step.label} : non renseigné; demander si la personne souhaite préciser.`);
    else if (value === 'unknown') questions.push(`${step.label} : inconnu; vérifier sans supposer une absence.`);
    else if (value === 'refused') questions.push(`${step.label} : réponse refusée; respecter ce choix et expliquer les limites.`);
    const detail = activeFollowup(step, state.answers);
    if (detail && (!state.answers[detail.id] || ['unknown', 'refused'].includes(state.answers[detail.id]))) questions.push(`${detail.label} : ${answerLabel(detail.id, state.answers[detail.id])}; à clarifier avec accord.`);
  }
  questions.push('Non recueillis dans cet exemple : groupe d’âge et antécédents médicaux pertinents; grossesse ou allaitement, s’il y a lieu. À demander avec accord; aucune réponse négative ne peut être présumée.');
  questions.push('Liste non exhaustive : préciser les symptômes associés, médicaments/doses, réactions, produits et mesures rapportés, selon leur pertinence.');
  return questions;
}
export function canConfirm(state) {
  return state.step === STEPS.length && !state.complete && state.reviewed === true && state.callback === true && STEPS.every(step => validAnswer(state, step));
}
export function transition(state, action) {
  if (action.type === 'reset') return createState();
  if (state.complete) return state;
  const step = STEPS[state.step];
  const cleared = { reviewed: false, callback: false };
  if (action.type === 'select') {
    if (!step?.options.some(([value]) => value === action.value)) return state;
    if (step.id === 'slot' && state.answers.orientation !== 'understood' && action.value !== 'no-slot') return state;
    const answers = { ...state.answers, [step.id]: action.value };
    if (step.id === 'orientation' && action.value !== 'understood') answers.slot = 'no-slot';
    if (step.followup?.when && action.value !== step.followup.when) delete answers[step.followup.id];
    if (step.id === 'narrative' && action.value !== 'written') delete answers.narrativeText;
    return { ...state, answers, ...cleared };
  }
  if (action.type === 'narrative' && step?.id === 'narrative' && state.answers.narrative === 'written' && validateNarrative(action.value)) return { ...state, answers: { ...state.answers, narrativeText: action.value }, ...cleared };
  if (action.type === 'detail') {
    const detail = step && activeFollowup(step, state.answers);
    if (detail?.options.some(([value]) => value === action.value)) return { ...state, answers: { ...state.answers, [detail.id]: action.value }, ...cleared };
  }
  if (action.type === 'next') {
    if (!step || !validAnswer(state, step)) return state;
    return { ...state, step: state.editing ? STEPS.length : state.step + 1, editing: false };
  }
  if (action.type === 'back') return { ...state, step: Math.max(0, state.step - 1), ...cleared };
  if (action.type === 'edit' && state.step === STEPS.length && Number.isInteger(action.index) && action.index >= 0 && action.index < STEPS.length) return { ...state, step: action.index, editing: true, ...cleared };
  if (action.type === 'consent' && state.step === STEPS.length && ['reviewed', 'callback'].includes(action.key) && typeof action.value === 'boolean') return { ...state, [action.key]: action.value };
  if (action.type === 'confirm' && canConfirm(state)) return { ...state, complete: true };
  return state;
}

export function mount(root) {
  let state = createState();
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function dispatch(action, focus = true) { state = transition(state, action); render(focus); }
  function button(text, action, className = '') {
    const node = el('button', text, className);
    node.type = 'button';
    node.addEventListener('click', () => dispatch(action, !['select', 'detail'].includes(action.type)));
    return node;
  }
  function summary(editable) {
    const list = el('dl', '', 'summary-list');
    for (const [index, row] of patientSummary(state).entries()) {
      const group = el('div');
      group.append(el('dt', row.label), el('dd', row.value));
      if (editable) {
        const edit = button('Modifier', { type: 'edit', index }, 'text-button');
        edit.setAttribute('aria-label', `Modifier : ${row.label}`);
        group.append(edit);
      }
      list.append(group);
    }
    return list;
  }
  function pharmacistPreview() {
    const details = el('details', '', 'pharmacist');
    details.append(el('summary', 'Vue pharmacien · préparer l’évaluation'));
    details.append(el('p', 'Résumé déterministe des réponses sélectionnées, pas une synthèse générée par IA. Déclarations d’exemple, non vérifiées; aucune transmission. Le récit est reproduit tel quel, sans interprétation.'));
    details.append(summary(false));
    details.append(el('h3', 'Informations manquantes et questions de suivi'));
    const questions = el('ul');
    for (const question of followupQuestions(state)) questions.append(el('li', question));
    details.append(questions, el('h3', 'Pertinence : non déterminée'), el('p', 'À évaluer par le pharmacien : champ d’exercice et restrictions applicables, date d’entrée en vigueur, qualifications, services offerts et orientation appropriée. Aucun triage automatisé.'));
    details.append(el('h3', 'Aide clinique et choix de traitement'), el('p', 'Indisponibles — aucune preuve applicable approuvée dans le graphe partagé. Aucune recommandation, aucun traitement ni ajustement proposé. L’objectif futur d’assistance par IA exige un environnement clinique autorisé et des sources validées.'));
    details.append(el('h3', 'Facturation : vérifications distinctes, en attente'), el('p', 'Vérifier les sources primaires validées : service et date, qualifications, admissibilité du patient et du payeur, fréquence et exclusions, documentation et justificatifs. Aucun code, montant ou paiement présumé. Autorisation de pratiquer, remboursement et soumission réelle restent distincts.'));
    return details;
  }
  function choices(group, actionType, selected) {
    const container = el('div', '', 'choices');
    container.setAttribute('role', 'group');
    container.setAttribute('aria-label', group.question);
    group.options.forEach(([value, text], index) => {
      const choice = button(text, { type: actionType, value }, 'choice');
      choice.setAttribute('aria-pressed', String(selected === value));
      choice.addEventListener('click', () => root.querySelectorAll(actionType === 'detail' ? '.followup .choice' : '.main-choices .choice')[index]?.focus());
      container.append(choice);
    });
    return container;
  }
  function render(focus) {
    root.replaceChildren();
    let heading;
    if (state.complete) {
      root.append(el('p', 'Simulation terminée', 'eyebrow'));
      heading = el('h2', 'L’envoi est simulé. Rien n’a été envoyé.');
      root.append(heading, el('p', NOTICE, 'simulation'));
      const receipt = el('div', '', 'receipt');
      receipt.append(el('p', 'Aperçu local · EXEMPLE-0001', 'eyebrow'), el('h3', 'Aucune demande de rappel créée'), el('p', answerLabel('slot', state.answers.slot)), el('p', 'Patient Exemple · téléphone absent. Aucune réservation réelle. Aucun pharmacien n’a reçu ce résumé. Pertinence de la consultation non déterminée.'));
      root.append(receipt, el('h3', 'Réponses d’exemple relues, évaluation clinique non réalisée'), summary(false), pharmacistPreview(), button('Recommencer l’exemple', { type: 'reset' }, 'primary'));
    } else if (state.step === STEPS.length) {
      root.append(el('p', `Étape ${STEPS.length + 1} sur ${STEPS.length + 1} · Relecture`, 'eyebrow'));
      heading = el('h2', 'Relire et préparer les questions restantes');
      root.append(heading, el('p', 'Ce recueil illustratif n’est pas une collecte clinique complète. Inconnu, refusé et non renseigné ne signifient jamais « absent ». Vous pouvez corriger chaque réponse.'), summary(true), pharmacistPreview());
      for (const [key, text] of [['reviewed', 'J’ai relu les réponses d’exemple; ce résumé ne valide pas leur exactitude clinique.'], ['callback', 'Je comprends que cet envoi est uniquement simulé : ni envoi, ni rappel, ni réservation réelle.']]) {
        const label = el('label', '', 'consent');
        const input = el('input');
        input.type = 'checkbox';
        input.checked = state[key];
        input.addEventListener('change', () => {
          state = transition(state, { type: 'consent', key, value: input.checked });
          root.querySelector('[data-confirm]').disabled = !canConfirm(state);
        });
        label.append(input, el('span', text));
        root.append(label);
      }
      root.append(el('p', 'Les deux confirmations sont nécessaires pour terminer la simulation.', 'muted'));
      const controls = el('div', '', 'controls');
      const confirm = button('Terminer la simulation', { type: 'confirm' }, 'primary');
      confirm.dataset.confirm = '';
      confirm.disabled = !canConfirm(state);
      controls.append(button('Précédent', { type: 'back' }), confirm);
      root.append(controls);
    } else {
      const step = STEPS[state.step];
      root.append(el('p', `Étape ${state.step + 1} sur ${STEPS.length + 1} · ${step.label}`, 'eyebrow'));
      const progress = el('progress');
      progress.max = STEPS.length + 1;
      progress.value = state.step + 1;
      progress.setAttribute('aria-label', 'Progression du parcours d’exemple');
      root.append(progress, el('p', 'Assistant d’exemple · scénario d’exemple', 'assistant-label'));
      heading = el('h2', step.question);
      root.append(heading);
      if (step.help) root.append(el('p', step.help, 'muted'));
      const visibleStep = step.id === 'slot' && state.answers.orientation !== 'understood' ? { ...step, options: step.options.filter(([value]) => value === 'no-slot') } : step;
      const mainChoices = choices(visibleStep, 'select', state.answers[step.id]);
      mainChoices.classList.add('main-choices');
      root.append(mainChoices);
      if (step.id === 'narrative' && state.answers.narrative === 'written') {
        const label = el('label', 'Récit inventé uniquement · facultatif', 'narrative-label');
        label.htmlFor = 'fictional-narrative';
        const textarea = el('textarea');
        textarea.id = 'fictional-narrative';
        textarea.maxLength = NARRATIVE_LIMIT;
        textarea.rows = 6;
        textarea.autocomplete = 'off';
        textarea.setAttribute('autocomplete', 'off');
        textarea.spellcheck = false;
        textarea.setAttribute('spellcheck', 'false');
        textarea.setAttribute('aria-describedby', 'narrative-help narrative-error');
        textarea.value = state.answers.narrativeText ?? '';
        const help = el('p', `${textarea.value.length}/${NARRATIVE_LIMIT} caractères. Texte d’exemple uniquement; pas de nom, NAM ou coordonnées réels.`, 'muted');
        help.id = 'narrative-help';
        const error = el('p', '', 'input-error');
        error.id = 'narrative-error';
        error.setAttribute('aria-live', 'polite');
        function narrativeError() {
          const structural = validateNarrative(textarea.value);
          const message = !structural ? 'Maximum 1 500 caractères; les caractères de contrôle et de direction masquée sont interdits.' : !textarea.value.trim() ? 'Écrivez un récit d’exemple ou choisissez « Continuer sans récit ».' : '';
          textarea.setAttribute('aria-invalid', String(Boolean(message)));
          error.textContent = message;
          return message;
        }
        narrativeError();
        textarea.addEventListener('input', () => {
          const message = narrativeError();
          if (validateNarrative(textarea.value)) state = transition(state, { type: 'narrative', value: textarea.value });
          help.textContent = `${textarea.value.length}/${NARRATIVE_LIMIT} caractères. Texte d’exemple uniquement; pas de nom, NAM ou coordonnées réels.`;
          root.querySelector('[data-next]').disabled = Boolean(message) || !validAnswer(state, step);
        });
        root.append(label, textarea, help, error);
      }
      const followup = activeFollowup(step, state.answers);
      if (followup) {
        const detail = el('div', '', 'followup');
        detail.append(el('h3', followup.question), choices(followup, 'detail', state.answers[followup.id]));
        root.append(detail);
      }
      const controls = el('div', '', 'controls');
      if (state.step > 0) controls.append(button('Précédent', { type: 'back' }));
      const next = button(state.editing ? 'Revenir à la relecture' : 'Continuer', { type: 'next' }, 'primary');
      next.dataset.next = '';
      next.disabled = !validAnswer(state, step);
      controls.append(next);
      root.append(controls);
    }
    heading.tabIndex = -1;
    if (focus) heading.focus();
  }
  render(false);
}

if (typeof document !== 'undefined') {
  const root = document.getElementById('exemple');
  if (root) mount(root);
}
