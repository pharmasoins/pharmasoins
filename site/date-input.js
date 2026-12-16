import { formatSmartDateInput, isValidIsoDate } from '/relay/v1/clinical-metrics.js';

function smartFormat(raw) {
  if (typeof formatSmartDateInput === 'function') return formatSmartDateInput(raw);
  const digits = String(raw ?? '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 4) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
}

function validIso(value) {
  if (typeof isValidIsoDate === 'function') return isValidIsoDate(value);
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function makeCalendarIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '3');
  rect.setAttribute('y', '4');
  rect.setAttribute('width', '18');
  rect.setAttribute('height', '18');
  rect.setAttribute('rx', '2');
  const line1 = document.createElementNS(ns, 'line');
  line1.setAttribute('x1', '16');
  line1.setAttribute('y1', '2');
  line1.setAttribute('x2', '16');
  line1.setAttribute('y2', '6');
  const line2 = document.createElementNS(ns, 'line');
  line2.setAttribute('x1', '8');
  line2.setAttribute('y1', '2');
  line2.setAttribute('x2', '8');
  line2.setAttribute('y2', '6');
  const line3 = document.createElementNS(ns, 'line');
  line3.setAttribute('x1', '3');
  line3.setAttribute('y1', '10');
  line3.setAttribute('x2', '21');
  line3.setAttribute('y2', '10');
  svg.append(rect, line1, line2, line3);
  return svg;
}

/**
 * Turn an input into a smart date field accepting quick `YYYYMMDD` typing (auto-formatted to
 * `YYYY-MM-DD`) plus an optional inline calendar button. Safe in fake-DOM test harnesses.
 */
export function enhanceDateInput(input) {
  if (!input) return input;
  if (!input.dataset) input.dataset = {};
  let lastEmittedValid = validIso(input.value) ? input.value : '';
  let syncing = false;

  const updateValidityState = (val) => {
    if (!val) {
      delete input.dataset.dateInvalid;
      return;
    }
    if (val.length === 10) {
      if (validIso(val)) {
        delete input.dataset.dateInvalid;
        input.removeAttribute?.('aria-invalid');
      } else {
        input.dataset.dateInvalid = 'true';
        input.setAttribute?.('aria-invalid', 'true');
      }
    } else {
      delete input.dataset.dateInvalid;
    }
  };

  if (input.dataset.smartDateListeners !== '1') {
    input.dataset.smartDateListeners = '1';
    input.type = 'text';
    input.inputMode = 'numeric';
    input.maxLength = 10;
    input.autocomplete = 'off';
    if (!input.placeholder) input.placeholder = 'AAAA-MM-JJ';

    input.addEventListener?.('input', (event) => {
      if (syncing) return;
      const raw = String(input.value ?? '');
      const pos = input.selectionStart ?? raw.length;
      const digitsBefore = raw.slice(0, pos).replace(/\D/g, '').length;
      let formatted = smartFormat(raw);
      if (event?.inputType !== 'deleteContentBackward' && raw === `${formatted}-` && (formatted.length === 4 || formatted.length === 7)) {
        formatted = raw;
      }
      if (formatted !== raw) {
        input.value = formatted;
        const doc = input.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
        const isFocused = !doc?.activeElement || doc.activeElement === input;
        if (isFocused && typeof input.setSelectionRange === 'function') {
          let seen = 0;
          let cursor = 0;
          while (cursor < formatted.length && seen < digitsBefore) {
            if (/\d/.test(formatted[cursor])) seen += 1;
            cursor += 1;
          }
          try { input.setSelectionRange(cursor, cursor); } catch { /* ignore */ }
        }
      }
      updateValidityState(formatted);
      if (formatted.length === 10 && validIso(formatted)) {
        if (formatted !== lastEmittedValid) {
          lastEmittedValid = formatted;
          if (typeof Event === 'function') {
            syncing = true;
            try { input.dispatchEvent?.(new Event('change', { bubbles: true })); } finally { syncing = false; }
          }
        }
      } else {
        lastEmittedValid = '';
      }
    });

    input.addEventListener?.('change', () => {
      if (syncing) return;
      const formatted = smartFormat(input.value);
      if (formatted !== input.value && (formatted || !String(input.value ?? '').trim())) {
        input.value = formatted;
      }
      updateValidityState(input.value);
      if (validIso(input.value)) lastEmittedValid = input.value;
      else lastEmittedValid = '';
    });

    input.addEventListener?.('blur', () => {
      const val = String(input.value ?? '').trim();
      if (!val) {
        delete input.dataset.dateInvalid;
        return;
      }
      if (!validIso(val)) {
        input.dataset.dateInvalid = 'true';
        input.setAttribute?.('aria-invalid', 'true');
      } else {
        delete input.dataset.dateInvalid;
      }
    });
  }

  // Wrap with a native calendar button only in a real DOM where parentNode is present.
  const parent = input.parentNode;
  if (input.dataset.smartDateWrapped !== '1' && parent && typeof document !== 'undefined' && typeof document.createElement === 'function' && !input.closest?.('.smart-date-wrap')) {
    input.dataset.smartDateWrapped = '1';
    const isCustomPicker = input.dataset.customPicker === '1';
    const wrap = document.createElement('span');
    wrap.className = 'smart-date-wrap';
    if (input.classList?.contains('date-single')) wrap.classList.add('smart-date-wrap-single');
    if (isCustomPicker) wrap.dataset.customPicker = '1';
    parent.insertBefore(wrap, input);
    wrap.append(input);

    const nativePicker = document.createElement('input');
    nativePicker.type = 'date';
    nativePicker.className = 'smart-date-native';
    nativePicker.tabIndex = -1;
    nativePicker.setAttribute('aria-hidden', 'true');
    if (!isCustomPicker) {
      nativePicker.setAttribute('aria-label', 'Choisir une date');
      nativePicker.title = 'Calendrier';
    }

    const syncNativeValue = () => {
      nativePicker.value = validIso(input.value) ? input.value : '';
    };

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'smart-date-picker-btn';
    btn.tabIndex = -1;
    btn.setAttribute('aria-label', 'Choisir une date');
    btn.title = 'Calendrier';
    btn.append(makeCalendarIcon());

    if (!isCustomPicker) {
      nativePicker.addEventListener('pointerdown', syncNativeValue);
      nativePicker.addEventListener('focus', syncNativeValue);
      nativePicker.addEventListener('click', () => {
        syncNativeValue();
        if (typeof nativePicker.showPicker === 'function') {
          try { nativePicker.showPicker(); } catch { /* native tap handles mobile */ }
        }
      });
    }

    btn.addEventListener('click', () => {
      if (input.dataset.customPicker === '1') {
        input.dispatchEvent(new CustomEvent('pharmasoins:datepicker-open', { bubbles: true }));
        return;
      }
      syncNativeValue();
      if (typeof nativePicker.showPicker === 'function') {
        try {
          nativePicker.showPicker();
          return;
        } catch { /* fall back */ }
      }
      nativePicker.focus?.();
      nativePicker.click?.();
    });

    nativePicker.addEventListener('change', () => {
      if (!nativePicker.value) return;
      input.value = nativePicker.value;
      delete input.dataset.dateInvalid;
      input.removeAttribute('aria-invalid');
      lastEmittedValid = nativePicker.value;
      if (typeof Event === 'function') {
        syncing = true;
        try {
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        } finally {
          syncing = false;
        }
      }
    });

    wrap.append(btn, nativePicker);
  }

  return input;
}

export function enhanceAllDateInputs(root = typeof document !== 'undefined' ? document : null) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  for (const input of root.querySelectorAll('input[data-smart-date]')) {
    enhanceDateInput(input);
  }
}
