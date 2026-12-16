// Live, dependency-free formatters for the public intake forms.
//
// These helpers are pure ESM with no imports and no Node APIs so the same code runs in the browser,
// in a worker, and under node:test. attachLiveFormatter only relies on the small DOM surface
// (value, addEventListener, removeEventListener, selectionStart/selectionEnd, setSelectionRange),
// which keeps it testable with a tiny mock element instead of a full DOM implementation.

const RAMQ_MAX_LENGTH = 12;
const RAMQ_BLOCK_SIZE = 4;
const PHONE_MAX_DIGITS = 10;
const FORMAT_CHAR_PATTERN = /[a-z0-9]/i;

/**
 * Format a RAMQ health-insurance number while it is being typed.
 * Everything that is not a letter or digit is dropped, letters are uppercased, the value is capped
 * at 12 characters, and the result is grouped in blocks of four separated by a single space.
 */
export function formatLiveRamq(value) {
  const text = value == null ? '' : String(value);
  const cleaned = text.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, RAMQ_MAX_LENGTH);
  let formatted = '';
  for (let index = 0; index < cleaned.length; index += RAMQ_BLOCK_SIZE) {
    if (index > 0) formatted += ' ';
    formatted += cleaned.slice(index, index + RAMQ_BLOCK_SIZE);
  }
  return formatted;
}

/**
 * Format a North American phone number while it is being typed.
 * Digits are extracted, a single leading country code 1 is removed, and the value is capped at
 * 10 digits. The shape grows with the input: 514 -> "514", 5145 -> "(514) 5",
 * 5145550199 -> "(514) 555-0199".
 */
export function formatLivePhone(value) {
  const text = value == null ? '' : String(value);
  let digits = text.replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  digits = digits.slice(0, PHONE_MAX_DIGITS);
  if (digits.length === 0) return '';
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function isFormatCharacter(character) {
  return FORMAT_CHAR_PATTERN.test(character);
}

function countFormatCharacters(text) {
  let count = 0;
  for (const character of text) {
    if (isFormatCharacter(character)) count += 1;
  }
  return count;
}

function caretAfterFormatCharacters(formatted, count) {
  if (count <= 0) return 0;
  let seen = 0;
  for (let index = 0; index < formatted.length; index += 1) {
    if (!isFormatCharacter(formatted[index])) continue;
    seen += 1;
    if (seen >= count) return index + 1;
  }
  return formatted.length;
}

/**
 * Wire a live formatter to an input element.
 *
 * The formatter runs on both 'input' and 'blur'. Re-entrancy is blocked with a flag so a formatter
 * or onFormatted callback that sets the value or dispatches another event cannot start a loop.
 * Caret restoration via setSelectionRange only runs during active 'input' events when the value
 * changed and the input holds focus, never on 'blur', unchanged values, or unfocused inputs
 * (calling setSelectionRange on blur re-focuses the input in iOS WebKit and traps the user).
 *
 * Returns a cleanup function that removes the listeners. It is safe to call on a null input or on
 * an object that is not a DOM element.
 */
export function attachLiveFormatter(input, formatter, { onFormatted } = {}) {
  const noop = () => {};
  if (!input || typeof input.addEventListener !== 'function' || typeof formatter !== 'function') {
    return noop;
  }

  let handling = false;

  const handleEvent = (event) => {
    if (handling) return;
    handling = true;
    try {
      const isBlur = event?.type === 'blur';
      const current = input.value == null ? '' : String(input.value);
      const formatted = String(formatter(current));
      const valueChanged = input.value !== formatted;
      const doc = input.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
      const isFocused = !doc?.activeElement || doc.activeElement === input;
      const shouldRestoreCaret = !isBlur && valueChanged && isFocused;
      const caret = shouldRestoreCaret && typeof input.selectionStart === 'number'
        ? input.selectionStart
        : null;
      const significantBeforeCaret =
        caret === null ? null : countFormatCharacters(current.slice(0, caret));

      if (valueChanged) input.value = formatted;

      if (shouldRestoreCaret && significantBeforeCaret !== null && typeof input.setSelectionRange === 'function') {
        const nextCaret = caretAfterFormatCharacters(formatted, significantBeforeCaret);
        try {
          input.setSelectionRange(nextCaret, nextCaret);
        } catch {
          // Some input types refuse selection APIs; the formatted value still stands.
        }
      }

      if (typeof onFormatted === 'function') onFormatted(input.value);
    } finally {
      handling = false;
    }
  };

  input.addEventListener('input', handleEvent);
  input.addEventListener('blur', handleEvent);

  return function detachLiveFormatter() {
    if (typeof input.removeEventListener !== 'function') return;
    input.removeEventListener('input', handleEvent);
    input.removeEventListener('blur', handleEvent);
  };
}
