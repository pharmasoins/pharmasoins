// Shared print/PDF body renderer. The server print route and the browser guest view both call this
// one function, so the escaping and the "patient-authored content only" rule exist once.
// No imports: the file is also served verbatim to the browser at /consultation/print-document.js.
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

// A callback window is formatted from the epoch values in the display locale. Timezone is fixed: a
// window is Montreal wall-clock, not the reader's device timezone.
export function formatWindow(locale, block) {
  const tag = typeof locale === 'string' && locale ? locale : 'fr';
  const zone = 'America/Toronto';
  const date = new Intl.DateTimeFormat(tag, { timeZone: zone, dateStyle: 'medium' }).format(new Date(block.startsAt));
  const time = (ms) => new Intl.DateTimeFormat(tag, { timeZone: zone, timeStyle: 'short' }).format(new Date(ms));
  return `${date} ${time(block.startsAt)}–${time(block.endsAt)}`;
}

export function renderPrintBody({
  c, questions, publicAnswers = {}, summary = {}, submittedAt = '', pharmacyName = '', locale = 'fr', booking = null,
  finalComment = '', assisted = false,
}) {
  const questionLabel = (id) => c.questions?.[id]?.q ?? c.newRxQuestions?.[id] ?? id;
  const answerLabel = (question, value) => {
    const options = c.enum?.[question.id] ?? c.newRxEnum?.[question.id];
    if (options && typeof value === 'string' && options[value]) return options[value];
    return String(value);
  };
  const answered = questions.filter((question) => publicAnswers[question.id] !== undefined);
  const rows = answered.map((question) => (
    `<dt>${escapeHtml(questionLabel(question.id))}</dt><dd>${escapeHtml(answerLabel(question, publicAnswers[question.id]))}</dd>`
  )).join('');
  const redFlags = (summary.redFlags ?? []).map((code) => `<li>${escapeHtml(c.redFlagLabels[code] ?? code)}</li>`).join('');
  const missing = (summary.missing ?? []).map((id) => `<li>${escapeHtml(questionLabel(id))}</li>`).join('');
  return `<header><h1>${escapeHtml(c.print.title)}</h1><p class="banner">${escapeHtml(c.banner)}</p></header>
<main>
<p><strong>${escapeHtml(c.print.pharmacy)}:</strong> ${escapeHtml(pharmacyName)}</p>
<p><strong>${escapeHtml(c.print.date)}:</strong> ${escapeHtml(submittedAt)}</p>
${booking ? `<p><strong>${escapeHtml(c.calendar.bookingWindow)}:</strong> ${escapeHtml(formatWindow(locale, booking))}</p>${c.calendar.note ? `\n<p class="notice">${escapeHtml(c.calendar.note)}</p>` : ''}` : ''}
<p class="notice">${escapeHtml(c.print.unverified)}</p>
${assisted ? `<p class="notice">${escapeHtml(c.print.assistNote)}</p>` : ''}
${redFlags ? `<section class="red-flags"><h2>${escapeHtml(c.print.redFlags)}</h2><ul>${redFlags}</ul></section>` : ''}
<h2>${escapeHtml(c.draft.consultTitle)}</h2><dl class="summary-list">${rows}</dl>
${finalComment ? `<section><h2>${escapeHtml(c.print.patientComment)}</h2><p>${escapeHtml(finalComment)}</p></section>` : ''}
${missing ? `<section><h2>${escapeHtml(c.print.missing)}</h2><ul>${missing}</ul></section>` : ''}
<p class="muted">${escapeHtml(c.print.privateOmitted)}</p>
</main>
<footer><p class="muted">${escapeHtml(c.print.footer)}</p></footer>`;
}

/**
 * Pure DOM counterpart to renderPrintBody for browser print views (zero innerHTML / HTML sinks).
 */
export function renderPrintDom(doc, {
  c, questions, publicAnswers = {}, summary = {}, submittedAt = '', pharmacyName = '', locale = 'fr', booking = null,
  finalComment = '', assisted = false,
}) {
  const questionLabel = (id) => c.questions?.[id]?.q ?? c.newRxQuestions?.[id] ?? id;
  const answerLabel = (question, value) => {
    const options = c.enum?.[question.id] ?? c.newRxEnum?.[question.id];
    if (options && typeof value === 'string' && options[value]) return options[value];
    return String(value);
  };
  const node = (tag, className, textContent) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (textContent !== undefined && textContent !== null && textContent !== '') el.textContent = String(textContent);
    return el;
  };
  const labelParagraph = (label, value) => {
    const p = node('p');
    p.append(node('strong', '', `${label}:`), doc.createTextNode(` ${String(value ?? '')}`));
    return p;
  };

  const header = node('header');
  header.append(node('h1', '', c.print.title), node('p', 'banner', c.banner));

  const main = node('main');
  main.append(labelParagraph(c.print.pharmacy, pharmacyName));
  main.append(labelParagraph(c.print.date, submittedAt));
  if (booking) {
    main.append(labelParagraph(c.calendar.bookingWindow, formatWindow(locale, booking)));
    if (c.calendar.note) main.append(node('p', 'notice', c.calendar.note));
  }
  main.append(node('p', 'notice', c.print.unverified));
  if (assisted) main.append(node('p', 'notice', c.print.assistNote));

  const redFlagCodes = Array.isArray(summary.redFlags) ? summary.redFlags : [];
  if (redFlagCodes.length) {
    const sec = node('section', 'red-flags');
    const ul = node('ul');
    for (const code of redFlagCodes) ul.append(node('li', '', c.redFlagLabels[code] ?? code));
    sec.append(node('h2', '', c.print.redFlags), ul);
    main.append(sec);
  }

  main.append(node('h2', '', c.draft.consultTitle));
  const dl = node('dl', 'summary-list');
  for (const question of questions.filter((q) => publicAnswers[q.id] !== undefined)) {
    dl.append(node('dt', '', questionLabel(question.id)), node('dd', '', answerLabel(question, publicAnswers[question.id])));
  }
  main.append(dl);

  if (finalComment) {
    const sec = node('section');
    sec.append(node('h2', '', c.print.patientComment), node('p', '', finalComment));
    main.append(sec);
  }

  const missingIds = Array.isArray(summary.missing) ? summary.missing : [];
  if (missingIds.length) {
    const sec = node('section');
    const ul = node('ul');
    for (const id of missingIds) ul.append(node('li', '', questionLabel(id)));
    sec.append(node('h2', '', c.print.missing), ul);
    main.append(sec);
  }

  main.append(node('p', 'muted', c.print.privateOmitted));
  const footer = node('footer');
  footer.append(node('p', 'muted', c.print.footer));
  return [header, main, footer];
}
