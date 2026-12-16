import test from 'node:test';
import assert from 'node:assert/strict';

import {
  formatLiveRamq,
  formatLivePhone,
  attachLiveFormatter
} from '../clinical/shared/input-format.mjs';

// Minimal DOM-like input: value, listener registry, event dispatch and selection range.
function createMockInput(initialValue = '', { activeElement } = {}) {
  const listeners = new Map();

  const input = {
    value: initialValue,
    selectionStart: initialValue.length,
    selectionEnd: initialValue.length,
    setSelectionRangeCalls: 0,
    events: [],
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      const set = listeners.get(type);
      if (set) set.delete(listener);
    },
    listenerCount(type) {
      const set = listeners.get(type);
      return set ? set.size : 0;
    },
    dispatchEvent(event) {
      const type = typeof event === 'string' ? event : event.type;
      input.events.push(type);
      const set = listeners.get(type);
      if (!set) return true;
      for (const listener of [...set]) {
        listener(typeof event === 'string' ? { type, target: input } : event);
      }
      return true;
    },
    setSelectionRange(start, end = start) {
      input.setSelectionRangeCalls += 1;
      input.selectionStart = start;
      input.selectionEnd = end;
    }
  };

  if (activeElement !== undefined) {
    input.ownerDocument = { activeElement };
  }

  return input;
}

// --- formatLiveRamq ----------------------------------------------------------------------------

test('formatLiveRamq formats a complete identifier', () => {
  assert.equal(formatLiveRamq('ABVD-1234-2345'), 'ABVD 1234 2345');
  assert.equal(formatLiveRamq('ABVD12342345'), 'ABVD 1234 2345');
});

test('formatLiveRamq uppercases lowercase input', () => {
  assert.equal(formatLiveRamq('abvd12342345'), 'ABVD 1234 2345');
  assert.equal(formatLiveRamq('abcd9503'), 'ABCD 9503');
});

test('formatLiveRamq formats partial input without a trailing space', () => {
  assert.equal(formatLiveRamq('A'), 'A');
  assert.equal(formatLiveRamq('ABVD'), 'ABVD');
  assert.equal(formatLiveRamq('ABVD1'), 'ABVD 1');
  assert.equal(formatLiveRamq('ABVD1234'), 'ABVD 1234');
  assert.equal(formatLiveRamq('abcd95031'), 'ABCD 9503 1');
});

test('formatLiveRamq strips non-alphanumeric characters', () => {
  assert.equal(formatLiveRamq('ab vd!@# 1234'), 'ABVD 1234');
  assert.equal(formatLiveRamq('  ---  '), '');
});

test('formatLiveRamq returns an empty string for empty or nullish input', () => {
  assert.equal(formatLiveRamq(''), '');
  assert.equal(formatLiveRamq(null), '');
  assert.equal(formatLiveRamq(undefined), '');
});

test('formatLiveRamq truncates to 12 alphanumeric characters', () => {
  assert.equal(formatLiveRamq('ABCD123456789012'), 'ABCD 1234 5678');
  assert.equal(formatLiveRamq('ABCD-1234-5678-9'), 'ABCD 1234 5678');
  assert.equal(formatLiveRamq('ABCD123456789012345'), 'ABCD 1234 5678');
});

// --- formatLivePhone ---------------------------------------------------------------------------

test('formatLivePhone formats a full 10-digit number', () => {
  assert.equal(formatLivePhone('5145550199'), '(514) 555-0199');
  assert.equal(formatLivePhone('514-555-0199'), '(514) 555-0199');
});

test('formatLivePhone strips a single leading country code 1', () => {
  assert.equal(formatLivePhone('15145550199'), '(514) 555-0199');
  assert.equal(formatLivePhone('+1 (514) 555 0199'), '(514) 555-0199');
  assert.equal(formatLivePhone('1 514 555 0199'), '(514) 555-0199');
});

test('formatLivePhone grows through partial lengths', () => {
  assert.equal(formatLivePhone('5'), '5');
  assert.equal(formatLivePhone('514'), '514');
  assert.equal(formatLivePhone('5145'), '(514) 5');
  assert.equal(formatLivePhone('514555'), '(514) 555');
  assert.equal(formatLivePhone('5145550'), '(514) 555-0');
  assert.equal(formatLivePhone('51455501'), '(514) 555-01');
});

test('formatLivePhone returns empty for empty or letter-only input', () => {
  assert.equal(formatLivePhone(''), '');
  assert.equal(formatLivePhone(null), '');
  assert.equal(formatLivePhone(undefined), '');
  assert.equal(formatLivePhone('abcdef'), '');
  assert.equal(formatLivePhone('() - .'), '');
});

test('formatLivePhone truncates to 10 digits', () => {
  assert.equal(formatLivePhone('5145550199555'), '(514) 555-0199');
  assert.equal(formatLivePhone('51455501991'), '(514) 555-0199');
});

// --- attachLiveFormatter -----------------------------------------------------------------------

test('attachLiveFormatter formats the value on an input event', () => {
  const input = createMockInput('5145550199');
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  input.dispatchEvent({ type: 'input' });

  assert.equal(input.value, '(514) 555-0199');
  cleanup();
});

test('attachLiveFormatter formats the value on a blur event', () => {
  const input = createMockInput('abcd9503');
  const cleanup = attachLiveFormatter(input, formatLiveRamq);

  input.dispatchEvent({ type: 'blur' });

  assert.equal(input.value, 'ABCD 9503');
  cleanup();
});

test('attachLiveFormatter invokes onFormatted with the formatted value', () => {
  const input = createMockInput('5145');
  const seen = [];
  const cleanup = attachLiveFormatter(input, formatLivePhone, {
    onFormatted: (value) => seen.push(value)
  });

  input.dispatchEvent({ type: 'input' });

  assert.deepEqual(seen, ['(514) 5']);
  cleanup();
});

test('attachLiveFormatter keeps the caret near the same significant characters on focused input', () => {
  const input = createMockInput('5145');
  input.ownerDocument = { activeElement: input };
  input.setSelectionRange(2, 2);
  input.setSelectionRangeCalls = 0;
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  input.dispatchEvent({ type: 'input' });

  assert.equal(input.value, '(514) 5');
  assert.equal(input.selectionStart, 3);
  assert.equal(input.selectionEnd, 3);
  assert.equal(input.setSelectionRangeCalls, 1);
  cleanup();
});

test('attachLiveFormatter formats unformatted value on blur without calling setSelectionRange', () => {
  const input = createMockInput('5145550199');
  input.ownerDocument = { activeElement: input };
  const seen = [];
  const cleanup = attachLiveFormatter(input, formatLivePhone, {
    onFormatted: (value) => seen.push(value)
  });

  input.dispatchEvent({ type: 'blur' });

  assert.equal(input.value, '(514) 555-0199');
  assert.deepEqual(seen, ['(514) 555-0199']);
  assert.equal(input.setSelectionRangeCalls, 0);
  cleanup();
});

test('attachLiveFormatter never calls setSelectionRange on blur when value is already formatted', () => {
  const input = createMockInput('(514) 555-0199');
  input.ownerDocument = { activeElement: input };
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  input.dispatchEvent({ type: 'blur' });

  assert.equal(input.value, '(514) 555-0199');
  assert.equal(input.setSelectionRangeCalls, 0);
  cleanup();
});

test('attachLiveFormatter never calls setSelectionRange on input when formatted value is unchanged', () => {
  const input = createMockInput('(514) 555-0199');
  input.ownerDocument = { activeElement: input };
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  input.dispatchEvent({ type: 'input' });

  assert.equal(input.value, '(514) 555-0199');
  assert.equal(input.setSelectionRangeCalls, 0);
  cleanup();
});

test('attachLiveFormatter never calls setSelectionRange on input when input is not focused', () => {
  const otherElement = { id: 'private-ramq' };
  const input = createMockInput('5145550199', { activeElement: otherElement });
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  input.dispatchEvent({ type: 'input' });

  assert.equal(input.value, '(514) 555-0199');
  assert.equal(input.setSelectionRangeCalls, 0);
  cleanup();
});

test('attachLiveFormatter does not loop when onFormatted dispatches another event', () => {
  const input = createMockInput('5145550199');
  let calls = 0;
  const cleanup = attachLiveFormatter(input, formatLivePhone, {
    onFormatted: () => {
      calls += 1;
      input.dispatchEvent({ type: 'input' });
    }
  });

  input.dispatchEvent({ type: 'input' });

  assert.equal(calls, 1);
  assert.equal(input.value, '(514) 555-0199');
  cleanup();
});

test('attachLiveFormatter cleanup removes both listeners', () => {
  const input = createMockInput('5145550199');
  const cleanup = attachLiveFormatter(input, formatLivePhone);

  assert.equal(input.listenerCount('input'), 1);
  assert.equal(input.listenerCount('blur'), 1);

  cleanup();

  assert.equal(input.listenerCount('input'), 0);
  assert.equal(input.listenerCount('blur'), 0);

  input.dispatchEvent({ type: 'input' });
  assert.equal(input.value, '5145550199');
});

test('attachLiveFormatter is safe for null and non-element inputs', () => {
  assert.equal(typeof attachLiveFormatter(null, formatLivePhone), 'function');
  assert.doesNotThrow(() => attachLiveFormatter(null, formatLivePhone)());
  assert.doesNotThrow(() => attachLiveFormatter(undefined, formatLiveRamq)());
  assert.doesNotThrow(() => attachLiveFormatter({ value: '' }, formatLivePhone)());
  assert.doesNotThrow(() =>
    attachLiveFormatter({ value: '', addEventListener: 5 }, formatLiveRamq)()
  );
});
