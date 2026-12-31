// Pure-DOM rich-text formatting, WYSIWYG editor serialization/deserialization, textarea toolbar
// helpers, and bilingual (FR/EN) searchable emoji catalog for Pharmasoins Clavardage.
// Zero innerHTML, zero inline styles, Trusted Types safe.

export const QUICK_REACTIONS = Object.freeze(['👍', '✅', '👀', '❤️']);

export const CHAT_FONT_SIZE_OPTIONS = Object.freeze([
  { value: 'sm', fr: 'Petit', en: 'Small' },
  { value: 'md', fr: 'Normal', en: 'Normal' },
  { value: 'lg', fr: 'Grand', en: 'Large' },
]);

export const CHAT_FONT_FAMILY_OPTIONS = Object.freeze([
  { value: 'sans', fr: 'Sans-serif', en: 'Sans-serif' },
  { value: 'serif', fr: 'Serif', en: 'Serif' },
  { value: 'mono', fr: 'Monospace', en: 'Monospace' },
]);

export const CHAT_TONE_OPTIONS = Object.freeze([
  { value: '', fr: 'Couleur par défaut', en: 'Default color' },
  { value: 'blue', fr: 'Bleu clinique', en: 'Clinical blue' },
  { value: 'amber', fr: 'Ambre (attention)', en: 'Amber (caution)' },
  { value: 'emerald', fr: 'Émeraude (ok)', en: 'Emerald (ok)' },
  { value: 'rose', fr: 'Rouge (alerte)', en: 'Red (alert)' },
  { value: 'highlight-amber', fr: 'Surligné jaune', en: 'Yellow highlight' },
  { value: 'highlight-blue', fr: 'Surligné bleu', en: 'Blue highlight' },
]);

const VALID_SIZES = new Set(['sm', 'md', 'lg']);
const VALID_FONTS = new Set(['sans', 'serif', 'mono']);
const VALID_TONES = new Set(['', 'blue', 'amber', 'emerald', 'rose', 'highlight-amber', 'highlight-blue']);

export const EMOJI_CATEGORIES = Object.freeze([
  { id: 'recent', icon: '🕒', fr: 'Récents', en: 'Recent' },
  { id: 'pharmacy', icon: '💊', fr: 'Pharmacie', en: 'Pharmacy' },
  { id: 'smileys', icon: '😊', fr: 'Visages', en: 'Smileys' },
  { id: 'gestures', icon: '👍', fr: 'Gestes', en: 'Gestures' },
  { id: 'status', icon: '✅', fr: 'Statuts', en: 'Status' },
  { id: 'objects', icon: '📋', fr: 'Objets', en: 'Objects' },
]);

export const EMOJI_CATALOG = Object.freeze([
  // Pharmacy & Clinical
  { emoji: '💊', cat: 'pharmacy', fr: 'pilule médicament capsule', en: 'pill medicine capsule rx' },
  { emoji: '💉', cat: 'pharmacy', fr: 'vaccin seringue injection', en: 'vaccine syringe shot injection' },
  { emoji: '🩹', cat: 'pharmacy', fr: 'pansement blessure soin', en: 'bandage plaster care' },
  { emoji: '🩺', cat: 'pharmacy', fr: 'stéthoscope médecin examen', en: 'stethoscope doctor exam' },
  { emoji: '🧪', cat: 'pharmacy', fr: 'labo laboratoire analyse sang', en: 'lab laboratory test blood' },
  { emoji: '🧫', cat: 'pharmacy', fr: 'culture bactérie strep', en: 'petri culture strep test' },
  { emoji: '🧬', cat: 'pharmacy', fr: 'adn biologie', en: 'dna biology' },
  { emoji: '🌡️', cat: 'pharmacy', fr: 'température fièvre frigo thermomètre', en: 'temperature fever fridge thermometer' },
  { emoji: '❄️', cat: 'pharmacy', fr: 'frigo froid réfrigérateur chaîne froid', en: 'fridge cold chain ice' },
  { emoji: '🧴', cat: 'pharmacy', fr: 'crème lotion onguent gel', en: 'cream lotion ointment gel' },
  { emoji: '🩼', cat: 'pharmacy', fr: 'béquille mobilité', en: 'crutch mobility' },
  { emoji: '🩸', cat: 'pharmacy', fr: 'sang glycémie rni inr', en: 'blood glucose inr' },
  { emoji: '🫁', cat: 'pharmacy', fr: 'poumons asthme inhalateur pompe', en: 'lungs asthma inhaler' },
  { emoji: '🫀', cat: 'pharmacy', fr: 'coeur cardiaque tension hta', en: 'heart cardiac blood pressure' },
  { emoji: '🧠', cat: 'pharmacy', fr: 'cerveau santé mentale', en: 'brain mental health' },
  { emoji: '👶', cat: 'pharmacy', fr: 'bébé pédiatrie enfant', en: 'baby pediatrics child' },
  { emoji: '🤰', cat: 'pharmacy', fr: 'grossesse allaitement', en: 'pregnancy maternity' },
  { emoji: '✈️', cat: 'pharmacy', fr: 'voyage santé voyage avion', en: 'travel health flight' },
  { emoji: '🏥', cat: 'pharmacy', fr: 'hôpital clinique urgence', en: 'hospital clinic emergency' },
  { emoji: '🚑', cat: 'pharmacy', fr: 'ambulance 911 urgence', en: 'ambulance 911 emergency' },

  // Smileys
  { emoji: '😊', cat: 'smileys', fr: 'sourire content merci gentil', en: 'smile happy warm thanks' },
  { emoji: '😀', cat: 'smileys', fr: 'heureux grand sourire', en: 'grin happy' },
  { emoji: '😁', cat: 'smileys', fr: 'sourire dents joie', en: 'beam smile joy' },
  { emoji: '😂', cat: 'smileys', fr: 'rire larmes drôle', en: 'laugh tears funny lol' },
  { emoji: '🤣', cat: 'smileys', fr: 'mort de rire drôle', en: 'rofl laugh funny' },
  { emoji: '😉', cat: 'smileys', fr: 'clin d oeil', en: 'wink' },
  { emoji: '😌', cat: 'smileys', fr: 'soulagé calme zen', en: 'relieved calm' },
  { emoji: '😍', cat: 'smileys', fr: 'adorer amour coeurs', en: 'love heart eyes' },
  { emoji: '🥰', cat: 'smileys', fr: 'affectueux merci coeur', en: 'smiling hearts thanks' },
  { emoji: '😎', cat: 'smileys', fr: 'cool lunettes super', en: 'cool sunglasses awesome' },
  { emoji: '🤔', cat: 'smileys', fr: 'réfléchir question doute vérifier', en: 'thinking question check' },
  { emoji: '🧐', cat: 'smileys', fr: 'examiner vérifier monocle', en: 'inspect verify monocle' },
  { emoji: '😮', cat: 'smileys', fr: 'surpris oh', en: 'surprised oh' },
  { emoji: '😅', cat: 'smileys', fr: 'ouf sueur soulagé', en: 'phew sweat nervous' },
  { emoji: '😬', cat: 'smileys', fr: 'grimace délicat', en: 'grimace awkward' },
  { emoji: '😕', cat: 'smileys', fr: 'confus incertain', en: 'confused unsure' },
  { emoji: '😢', cat: 'smileys', fr: 'triste larme', en: 'sad tear' },
  { emoji: '😤', cat: 'smileys', fr: 'frustré soupir', en: 'frustrated huff' },
  { emoji: '🤯', cat: 'smileys', fr: 'tête qui explose incroyable', en: 'mind blown busy' },
  { emoji: '😴', cat: 'smileys', fr: 'fatigué sommeil garde', en: 'tired sleepy shift' },
  { emoji: '🥳', cat: 'smileys', fr: 'fête bravo célébrer', en: 'party celebrate congrats' },
  { emoji: '🤩', cat: 'smileys', fr: 'étoiles génial wow', en: 'star struck amazing' },
  { emoji: '🤗', cat: 'smileys', fr: 'câlin soutien', en: 'hug support' },
  { emoji: '😇', cat: 'smileys', fr: 'ange innocent', en: 'angel halo' },

  // Gestures & People
  { emoji: '👍', cat: 'gestures', fr: 'pouce ok oui approuvé bon', en: 'thumbs up ok yes approved good' },
  { emoji: '👎', cat: 'gestures', fr: 'pouce bas non refusé', en: 'thumbs down no' },
  { emoji: '👌', cat: 'gestures', fr: 'parfait ok nickel', en: 'ok perfect' },
  { emoji: '🙏', cat: 'gestures', fr: 'merci svp s il vous plaît', en: 'thanks please pray' },
  { emoji: '👏', cat: 'gestures', fr: 'bravo applaudir félicitations', en: 'clap bravo congrats' },
  { emoji: '🙌', cat: 'gestures', fr: 'super hourra bravo', en: 'hooray hands up' },
  { emoji: '🤝', cat: 'gestures', fr: 'accord poignée main équipe', en: 'handshake deal team' },
  { emoji: '👋', cat: 'gestures', fr: 'bonjour salut allô bye', en: 'wave hello hi bye' },
  { emoji: '💪', cat: 'gestures', fr: 'force courage équipe', en: 'strong muscle team' },
  { emoji: '👀', cat: 'gestures', fr: 'yeux regarder vérifier voir', en: 'eyes look check watching' },
  { emoji: '☝️', cat: 'gestures', fr: 'attention important remarque', en: 'point note important' },
  { emoji: '👉', cat: 'gestures', fr: 'flèche droite ici', en: 'point right here' },
  { emoji: '🫶', cat: 'gestures', fr: 'coeur mains merci équipe', en: 'heart hands thanks' },
  { emoji: '🫡', cat: 'gestures', fr: 'compris reçu chef', en: 'salute roger copy' },
  { emoji: '🤦', cat: 'gestures', fr: 'oups erreur', en: 'facepalm oops' },
  { emoji: '🤷', cat: 'gestures', fr: 'sais pas incertain', en: 'shrug unsure' },

  // Status & Symbols
  { emoji: '✅', cat: 'status', fr: 'fait complété validé ok coche', en: 'check done complete verified ok' },
  { emoji: '❌', cat: 'status', fr: 'annulé non erreur rupture', en: 'cross no cancel error' },
  { emoji: '⚠️', cat: 'status', fr: 'attention avertissement prudence alerte', en: 'warning caution alert' },
  { emoji: '🚨', cat: 'status', fr: 'urgent sirène alerte critique', en: 'urgent siren critical alert' },
  { emoji: '🔴', cat: 'status', fr: 'rouge urgent arrêt rupture', en: 'red urgent stop backorder' },
  { emoji: '🟠', cat: 'status', fr: 'orange attente priorité', en: 'orange pending priority' },
  { emoji: '🟡', cat: 'status', fr: 'jaune en cours vérifier', en: 'yellow in progress check' },
  { emoji: '🟢', cat: 'status', fr: 'vert prêt disponible ok', en: 'green ready available ok' },
  { emoji: '🔵', cat: 'status', fr: 'bleu info note', en: 'blue info note' },
  { emoji: '⭐', cat: 'status', fr: 'étoile favori important', en: 'star favorite important' },
  { emoji: '🔥', cat: 'status', fr: 'feu rapide chaud top', en: 'fire hot fast awesome' },
  { emoji: '❤️', cat: 'status', fr: 'coeur amour merci', en: 'red heart love thanks' },
  { emoji: '💙', cat: 'status', fr: 'coeur bleu pharmasoins', en: 'blue heart' },
  { emoji: '💚', cat: 'status', fr: 'coeur vert santé', en: 'green heart health' },
  { emoji: '💯', cat: 'status', fr: '100 parfait exact', en: '100 perfect exact' },
  { emoji: '❓', cat: 'status', fr: 'question interrogation', en: 'question mark' },
  { emoji: '❗', cat: 'status', fr: 'exclamation important', en: 'exclamation important' },
  { emoji: '📌', cat: 'status', fr: 'épingle épingler note', en: 'pin sticky note' },
  { emoji: '🔔', cat: 'status', fr: 'cloche rappel alerte', en: 'bell reminder alert' },
  { emoji: '⏰', cat: 'status', fr: 'heure rappel délai urgent', en: 'alarm clock deadline' },
  { emoji: '⏳', cat: 'status', fr: 'sablier en attente', en: 'hourglass waiting pending' },
  { emoji: '🔄', cat: 'status', fr: 'renouvellement transfert sync', en: 'refresh renewal transfer sync' },
  { emoji: '🎉', cat: 'status', fr: 'confettis bravo fête', en: 'party popper celebrate' },
  { emoji: '✨', cat: 'status', fr: 'étincelles nouveau propre', en: 'sparkles clean new' },

  // Objects & Pharmacy Workflow
  { emoji: '📋', cat: 'objects', fr: 'dossier presse-papiers liste suivi', en: 'clipboard chart list followup' },
  { emoji: '📄', cat: 'objects', fr: 'document ordonnance prescription fax', en: 'document prescription fax' },
  { emoji: '🖨️', cat: 'objects', fr: 'imprimante imprimer étiquette', en: 'printer print label' },
  { emoji: '📠', cat: 'objects', fr: 'fax télécopieur médecin', en: 'fax doctor' },
  { emoji: '📞', cat: 'objects', fr: 'téléphone appel rappeler patient', en: 'phone call callback patient' },
  { emoji: '📱', cat: 'objects', fr: 'cellulaire sms texto message', en: 'mobile sms text message' },
  { emoji: '📧', cat: 'objects', fr: 'courriel email message', en: 'email mail' },
  { emoji: '📦', cat: 'objects', fr: 'commande boîte livraison rupture stock', en: 'package order delivery stock' },
  { emoji: '🚚', cat: 'objects', fr: 'livraison livreur camion', en: 'delivery truck courier' },
  { emoji: '📅', cat: 'objects', fr: 'calendrier agenda rendez-vous date', en: 'calendar schedule appointment date' },
  { emoji: '📝', cat: 'objects', fr: 'note écrire modifier mémo', en: 'memo note write edit' },
  { emoji: '🔒', cat: 'objects', fr: 'cadenas sécurité stupéfiant coffre', en: 'lock security narcotic safe' },
  { emoji: '🔑', cat: 'objects', fr: 'clé accès', en: 'key access' },
  { emoji: '🏷️', cat: 'objects', fr: 'étiquette prix', en: 'tag label price' },
  { emoji: '☕', cat: 'objects', fr: 'café pause matin', en: 'coffee break morning' },
  { emoji: '🍵', cat: 'objects', fr: 'thé pause', en: 'tea break' },
  { emoji: '🥐', cat: 'objects', fr: 'croissant déjeuner collation', en: 'croissant breakfast snack' },
  { emoji: '🍕', cat: 'objects', fr: 'pizza dîner lunch équipe', en: 'pizza lunch team' },
  { emoji: '🎂', cat: 'objects', fr: 'gâteau fête anniversaire', en: 'cake birthday' },
  { emoji: '🌞', cat: 'objects', fr: 'soleil matin journée', en: 'sun morning day' },
  { emoji: '🌙', cat: 'objects', fr: 'lune soir quart de soir', en: 'moon evening shift' },
]);

const RECENT_EMOJIS_KEY = 'pharmasoins.chat.recent_emojis.v1';

export function loadRecentEmojis() {
  try {
    const raw = globalThis.localStorage?.getItem(RECENT_EMOJIS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [...QUICK_REACTIONS];
    const clean = parsed.filter((e) => typeof e === 'string' && e.length > 0 && e.length <= 16);
    return clean.length ? clean.slice(0, 16) : [...QUICK_REACTIONS];
  } catch {
    return [...QUICK_REACTIONS];
  }
}

export function rememberRecentEmoji(emoji) {
  const clean = String(emoji || '').trim();
  if (!clean || clean.length > 16) return loadRecentEmojis();
  const prev = loadRecentEmojis().filter((e) => e !== clean);
  const next = [clean, ...prev].slice(0, 16);
  try {
    globalThis.localStorage?.setItem(RECENT_EMOJIS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota / private mode errors
  }
  return next;
}

export function searchEmojis(query, category = 'all') {
  const term = String(query || '').trim().toLowerCase();
  if (term) {
    return EMOJI_CATALOG.filter((item) => (
      item.emoji.includes(term)
      || item.fr.toLowerCase().includes(term)
      || item.en.toLowerCase().includes(term)
    ));
  }
  if (category === 'recent') {
    const recents = loadRecentEmojis();
    return recents.map((e) => {
      const found = EMOJI_CATALOG.find((item) => item.emoji === e);
      return found || { emoji: e, cat: 'recent', fr: e, en: e };
    });
  }
  if (category && category !== 'all') {
    return EMOJI_CATALOG.filter((item) => item.cat === category);
  }
  return [...EMOJI_CATALOG];
}

export function normalizeFormatClient(format) {
  if (!format || typeof format !== 'object') return { fontSize: 'md', fontFamily: 'sans', tone: '' };
  const fontSize = VALID_SIZES.has(format.fontSize) ? format.fontSize : 'md';
  const fontFamily = VALID_FONTS.has(format.fontFamily) ? format.fontFamily : 'sans';
  const tone = VALID_TONES.has(format.tone) ? format.tone : '';
  return { fontSize, fontFamily, tone };
}

export function formatClasses(format) {
  const f = normalizeFormatClient(format);
  const out = [];
  if (f.fontSize !== 'md') out.push(`chat-fmt-size-${f.fontSize}`);
  if (f.fontFamily !== 'sans') out.push(`chat-fmt-font-${f.fontFamily}`);
  if (f.tone) out.push(`chat-fmt-tone-${f.tone}`);
  return out;
}

// Inline token rules ordered longest/most-specific delimiter first.
const INLINE_RULES = [
  { open: '***', close: '***', tag: 'strong', nestedTag: 'em' },
  { open: '**', close: '**', tag: 'strong' },
  { open: '__', close: '__', tag: 'u' },
  { open: '~~', close: '~~', tag: 's' },
  { open: '`', close: '`', tag: 'code', literal: true },
  { open: '*', close: '*', tag: 'em', strictWord: true },
];

function findClosingIndex(str, from, close, strictWord) {
  let idx = str.indexOf(close, from);
  while (idx !== -1) {
    if (idx > from) {
      if (strictWord) {
        // Avoid matching lone `*` surrounded by spaces like `2 * 3 * 4`
        const charBefore = str[idx - 1];
        if (charBefore !== ' ' && charBefore !== '\t') return idx;
      } else {
        return idx;
      }
    }
    idx = str.indexOf(close, idx + 1);
  }
  return -1;
}

/**
 * Pure-DOM inline parser: converts safe inline markup into DOM nodes (Text, strong, em, u, s, code).
 * Never uses innerHTML or HTML parsing — any `<script>` or HTML tags stay harmless literal text.
 */
export function appendFormattedInline(doc, parent, text, depth = 0) {
  const str = String(text ?? '');
  if (!str) return;
  if (depth >= 3) {
    parent.append(doc.createTextNode(str));
    return;
  }

  let i = 0;
  let buf = '';
  const flush = () => {
    if (buf) {
      parent.append(doc.createTextNode(buf));
      buf = '';
    }
  };

  while (i < str.length) {
    let matched = false;
    for (const rule of INLINE_RULES) {
      if (!str.startsWith(rule.open, i)) continue;
      const contentStart = i + rule.open.length;
      if (rule.strictWord) {
        // Don't open `*italic*` if immediately followed by whitespace or another `*`
        const nextCh = str[contentStart];
        if (!nextCh || nextCh === ' ' || nextCh === '\t' || nextCh === '*') continue;
      }
      const closeIdx = findClosingIndex(str, contentStart, rule.close, Boolean(rule.strictWord));
      if (closeIdx === -1) continue;
      const inner = str.slice(contentStart, closeIdx);
      if (!inner) continue;
      flush();
      let node = doc.createElement(rule.tag);
      if (rule.tag === 'code') node.className = 'chat-inline-code';
      if (rule.nestedTag) {
        const nested = doc.createElement(rule.nestedTag);
        appendFormattedInline(doc, nested, inner, depth + 1);
        node.append(nested);
      } else if (rule.literal) {
        node.textContent = inner;
      } else {
        appendFormattedInline(doc, node, inner, depth + 1);
      }
      parent.append(node);
      i = closeIdx + rule.close.length;
      matched = true;
      break;
    }
    if (!matched) {
      buf += str[i];
      i += 1;
    }
  }
  flush();
}

const BULLET_LINE_RE = /^\s*(?:[-*•])\s+(.+)$/;
const ORDERED_LINE_RE = /^\s*\d+[.)]\s+(.+)$/;

/**
 * Pure-DOM block & inline renderer for Clavardage messages.
 * Preserves backward compatibility with plain-text messages and task completion strikethrough.
 */
export function buildFormattedMessageNode(doc, text, format = null) {
  const classes = ['chat-message-text', ...formatClasses(format)];
  const wrapper = doc.createElement('div');
  wrapper.className = classes.join(' ');

  const lines = String(text ?? '').split(/\r?\n/);
  let i = 0;

  while (i < lines.length) {
    const bulletMatch = BULLET_LINE_RE.exec(lines[i]);
    if (bulletMatch) {
      const ul = doc.createElement('ul');
      ul.className = 'chat-rich-list';
      while (i < lines.length) {
        const m = BULLET_LINE_RE.exec(lines[i]);
        if (!m) break;
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, m[1], 0);
        ul.append(li);
        i += 1;
      }
      wrapper.append(ul);
      continue;
    }

    const orderedMatch = ORDERED_LINE_RE.exec(lines[i]);
    if (orderedMatch) {
      const ol = doc.createElement('ol');
      ol.className = 'chat-rich-list';
      while (i < lines.length) {
        const m = ORDERED_LINE_RE.exec(lines[i]);
        if (!m) break;
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, m[1], 0);
        ol.append(li);
        i += 1;
      }
      wrapper.append(ol);
      continue;
    }

    // Group contiguous non-list lines into a paragraph (preserving explicit line breaks)
    const p = doc.createElement('p');
    p.className = 'chat-rich-para';
    let first = true;
    while (i < lines.length && !BULLET_LINE_RE.test(lines[i]) && !ORDERED_LINE_RE.test(lines[i])) {
      if (!first) p.append(doc.createElement('br'));
      appendFormattedInline(doc, p, lines[i], 0);
      first = false;
      i += 1;
    }
    wrapper.append(p);
  }

  return wrapper;
}

/**
 * Toggle-aware inline markdown wrapper for a textarea selection.
 */
export function applyInlineWrap(textarea, marker) {
  if (!textarea) return;
  const val = String(textarea.value ?? '');
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : val.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : val.length;
  const len = marker.length;
  const selected = val.slice(start, end);

  // Case 1: surrounding text already has the marker -> unwrap
  if (
    start >= len
    && val.slice(start - len, start) === marker
    && val.slice(end, end + len) === marker
  ) {
    textarea.value = val.slice(0, start - len) + selected + val.slice(end + len);
    textarea.focus?.();
    textarea.setSelectionRange?.(start - len, end - len);
    return;
  }

  // Case 2: selection itself starts & ends with the marker -> unwrap
  if (selected.length >= len * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(len, -len);
    textarea.value = val.slice(0, start) + inner + val.slice(end);
    textarea.focus?.();
    textarea.setSelectionRange?.(start, start + inner.length);
    return;
  }

  // Case 3: wrap selection (or insert pair with cursor between)
  const replacement = `${marker}${selected}${marker}`;
  textarea.value = val.slice(0, start) + replacement + val.slice(end);
  textarea.focus?.();
  if (selected.length > 0) {
    textarea.setSelectionRange?.(start + len, end + len);
  } else {
    textarea.setSelectionRange?.(start + len, start + len);
  }
}

/**
 * Toggle bullet (`- `) or ordered (`1. `) prefixes across selected lines in a textarea.
 */
export function applyListFormat(textarea, kind = 'bullet') {
  if (!textarea) return;
  const val = String(textarea.value ?? '');
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : val.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : val.length;

  const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const nextNl = val.indexOf('\n', end);
  const lineEnd = nextNl === -1 ? val.length : nextNl;

  const block = val.slice(lineStart, lineEnd);
  const lines = block.split('\n');
  const isOrdered = kind === 'ordered';
  const targetRe = isOrdered ? /^\d+\.\s+/ : /^[-*•]\s+/;
  const otherRe = isOrdered ? /^[-*•]\s+/ : /^\d+\.\s+/;
  const allMatch = lines.every((l) => targetRe.test(l));

  const transformed = lines.map((line, idx) => {
    if (allMatch) return line.replace(targetRe, '');
    const stripped = line.replace(otherRe, '');
    if (targetRe.test(stripped)) return stripped;
    return isOrdered ? `${idx + 1}. ${stripped}` : `- ${stripped}`;
  }).join('\n');

  textarea.value = val.slice(0, lineStart) + transformed + val.slice(lineEnd);
  textarea.focus?.();
  textarea.setSelectionRange?.(lineStart, lineStart + transformed.length);
}

/**
 * Insert a string (e.g. an emoji) cleanly at the current cursor/selection in a textarea.
 */
export function insertAtCursor(textarea, snippet) {
  if (!textarea) return;
  const text = String(snippet ?? '');
  const val = String(textarea.value ?? '');
  const start = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : val.length;
  const end = Number.isInteger(textarea.selectionEnd) ? textarea.selectionEnd : val.length;
  textarea.value = val.slice(0, start) + text + val.slice(end);
  const nextPos = start + text.length;
  textarea.focus?.();
  textarea.setSelectionRange?.(nextPos, nextPos);
}

// ---- WYSIWYG contenteditable editor helpers (pure DOM, zero HTML sinks) ----

function childNodesOf(node) {
  const list = node?.childNodes;
  if (list && typeof list.length === 'number') return Array.from(list);
  if (Array.isArray(node?.children)) return node.children;
  return [];
}

function tagNameOf(node) {
  if (!node || Number(node.nodeType) !== 1) return '';
  return String(node.tagName || '').toUpperCase();
}

function isBlockTag(tag) {
  return tag === 'DIV' || tag === 'P' || tag === 'UL' || tag === 'OL';
}

/** Serialize an inline DOM subtree into the safe legacy markup tokens. */
function serializeInlineNode(node) {
  if (!node) return '';
  const type = Number(node.nodeType);
  if (type === 3) return String(node.nodeValue ?? node.textContent ?? '');
  if (type !== 1) return '';
  const tag = tagNameOf(node);
  if (tag === 'BR') return '\n';
  if (tag === 'SCRIPT' || tag === 'STYLE') return '';
  const childNodes = childNodesOf(node);
  const inner = childNodes.length > 0
    ? childNodes.map(serializeInlineNode).join('')
    : String(node.textContent ?? '');
  if (!inner) return '';
  if (tag === 'STRONG' || tag === 'B') return `**${inner}**`;
  if (tag === 'EM' || tag === 'I') return `*${inner}*`;
  if (tag === 'U') return `__${inner}__`;
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') return `~~${inner}~~`;
  if (tag === 'CODE') return `\`${inner}\``;
  return inner;
}

function serializeListLines(node, lines) {
  const tag = tagNameOf(node);
  let idx = 0;
  for (const child of childNodesOf(node)) {
    if (tagNameOf(child) !== 'LI') continue;
    idx += 1;
    const parts = [];
    for (const liChild of childNodesOf(child)) {
      const liTag = tagNameOf(liChild);
      if (liTag === 'UL' || liTag === 'OL') continue;
      parts.push(serializeInlineNode(liChild));
    }
    const text = parts.join('').replace(/\n+/g, ' ').trim();
    lines.push(`${tag === 'OL' ? `${idx}.` : '-'} ${text}`);
  }
}

function serializeBlockNode(node, lines) {
  const tag = tagNameOf(node);
  if (tag === 'UL' || tag === 'OL') {
    serializeListLines(node, lines);
    return;
  }
  if (tag === 'DIV' || tag === 'P') {
    const childNodes = childNodesOf(node);
    const hasNestedBlock = childNodes.some((child) => isBlockTag(tagNameOf(child)));
    if (hasNestedBlock) {
      let inlineBuf = '';
      for (const child of childNodes) {
        const childTag = tagNameOf(child);
        if (isBlockTag(childTag)) {
          if (inlineBuf) {
            lines.push(inlineBuf);
            inlineBuf = '';
          }
          serializeBlockNode(child, lines);
        } else {
          inlineBuf += serializeInlineNode(child);
        }
      }
      if (inlineBuf) lines.push(inlineBuf);
      return;
    }
    const text = serializeInlineNode(node).replace(/\n+$/g, '');
    if (childNodes.length === 1 && tagNameOf(childNodes[0]) === 'BR') {
      lines.push('');
    } else {
      lines.push(text);
    }
    return;
  }
  lines.push(serializeInlineNode(node));
}

/**
 * Serialize a contenteditable editor DOM into the existing safe token markup
 * (`**bold**`, `*italic*`, `__underline__`, `~~strike~~`, `` `code` ``, `- ` / `1. ` lists).
 * Pure tree walk — no HTML parsing, no innerHTML.
 */
export function serializeEditorToMarkup(root) {
  if (!root) return '';
  const lines = [];
  let inlineBuf = '';
  const flushInline = () => {
    if (inlineBuf !== '') {
      lines.push(inlineBuf);
      inlineBuf = '';
    }
  };
  for (const child of childNodesOf(root)) {
    const tag = tagNameOf(child);
    if (isBlockTag(tag)) {
      flushInline();
      serializeBlockNode(child, lines);
    } else {
      inlineBuf += serializeInlineNode(child);
    }
  }
  flushInline();
  let out = lines.join('\n').replace(/\r\n?/g, '\n');
  out = out.replace(/^\n+/, '').replace(/\n+$/, '');
  return out;
}

/**
 * Deserialize safe token markup into pure DOM nodes suitable for a contenteditable editor.
 * Uses createElement/textContent only (never innerHTML) so markup stays inert text.
 */
export function buildEditorNodesFromMarkup(doc, markup) {
  const nodes = [];
  if (!doc) return nodes;
  const raw = String(markup ?? '').replace(/\r\n?/g, '\n');
  if (!raw.trim()) return nodes;
  const lines = raw.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line === '') {
      const div = doc.createElement('div');
      div.className = 'chat-editor-line';
      div.append(doc.createElement('br'));
      nodes.push(div);
      i += 1;
      continue;
    }
    const bulletMatch = BULLET_LINE_RE.exec(line);
    if (bulletMatch) {
      const ul = doc.createElement('ul');
      ul.className = 'chat-rich-list';
      while (i < lines.length) {
        const m = BULLET_LINE_RE.exec(lines[i]);
        if (!m) break;
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, m[1], 0);
        ul.append(li);
        i += 1;
      }
      nodes.push(ul);
      continue;
    }
    const orderedMatch = ORDERED_LINE_RE.exec(line);
    if (orderedMatch) {
      const ol = doc.createElement('ol');
      ol.className = 'chat-rich-list';
      while (i < lines.length) {
        const m = ORDERED_LINE_RE.exec(lines[i]);
        if (!m) break;
        const li = doc.createElement('li');
        appendFormattedInline(doc, li, m[1], 0);
        ol.append(li);
        i += 1;
      }
      nodes.push(ol);
      continue;
    }
    const div = doc.createElement('div');
    div.className = 'chat-editor-line';
    appendFormattedInline(doc, div, line, 0);
    nodes.push(div);
    i += 1;
  }
  return nodes;
}

export function deserializeMarkupToEditor(editor, markup) {
  if (!editor) return;
  const doc = editor.ownerDocument || globalThis.document;
  if (!doc) return;
  const nodes = buildEditorNodesFromMarkup(doc, markup);
  if (typeof editor.replaceChildren === 'function') {
    editor.replaceChildren(...nodes);
  } else {
    editor.textContent = '';
    if (typeof editor.append === 'function') editor.append(...nodes);
  }
}

export function isEditorEmpty(editor) {
  if (!editor) return true;
  const text = String(editor.textContent ?? '').replace(/\u200B/g, '');
  if (text.trim() !== '') return false;
  return typeof editor.querySelector !== 'function' || !editor.querySelector('li');
}

function editorSelectionRange(editor) {
  const doc = editor?.ownerDocument || globalThis.document;
  const sel = globalThis.getSelection?.() || doc?.getSelection?.();
  if (!sel || !sel.rangeCount) return null;
  try {
    const range = sel.getRangeAt(0);
    if (editor.contains?.(range.commonAncestorContainer) || range.commonAncestorContainer === editor) {
      return { sel, range };
    }
  } catch {
    // ignore invalid ranges
  }
  return null;
}

/** Insert plain text at the current contenteditable caret, preserving line breaks as <br>. */
export function insertPlainTextIntoEditor(editor, text) {
  if (!editor) return;
  const doc = editor.ownerDocument || globalThis.document;
  if (!doc) return;
  const clean = String(text ?? '').replace(/\r\n?/g, '\n');
  if (!clean) return;
  const parts = clean.split('\n');
  editor.focus?.();
  const found = editorSelectionRange(editor);
  if (!found) {
    const nodes = [];
    parts.forEach((part, idx) => {
      if (idx > 0) nodes.push(doc.createElement('br'));
      if (part) nodes.push(doc.createTextNode(part));
    });
    editor.append(...nodes);
    return;
  }
  const { sel, range } = found;
  range.deleteContents();
  const nodes = [];
  parts.forEach((part, idx) => {
    if (idx > 0) nodes.push(doc.createElement('br'));
    if (part) nodes.push(doc.createTextNode(part));
  });
  if (!nodes.length) return;
  const frag = typeof doc.createDocumentFragment === 'function' ? doc.createDocumentFragment() : null;
  if (frag) {
    nodes.forEach((n) => frag.append(n));
    range.insertNode(frag);
  } else {
    for (let i = nodes.length - 1; i >= 0; i -= 1) range.insertNode(nodes[i]);
  }
  const last = nodes[nodes.length - 1];
  if (last && typeof doc.createRange === 'function') {
    const after = doc.createRange();
    after.setStartAfter(last);
    after.collapse(true);
    sel.removeAllRanges?.();
    sel.addRange?.(after);
  }
}

/** Insert a short snippet (e.g. an emoji) at the contenteditable caret, appending as fallback. */
export function insertIntoEditor(editor, snippet) {
  if (!editor) return;
  const text = String(snippet ?? '');
  if (!text) return;
  const doc = editor.ownerDocument || globalThis.document;
  if (!doc) return;
  editor.focus?.();
  const found = editorSelectionRange(editor);
  if (!found) {
    editor.append(doc.createTextNode(text));
    return;
  }
  const { sel, range } = found;
  range.deleteContents();
  const node = doc.createTextNode(text);
  range.insertNode(node);
  if (typeof doc.createRange === 'function') {
    const after = doc.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    sel.removeAllRanges?.();
    sel.addRange?.(after);
  }
}
