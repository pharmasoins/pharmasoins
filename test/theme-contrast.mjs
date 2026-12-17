// Rendered-colour contrast audit shared by the browser suites. It reads computed styles in the page,
// composites translucent backgrounds over their ancestors, and applies WCAG ratios: 4.5:1 for text,
// 3:1 for interactive borders and focus rings. Colours are never parsed from the stylesheet source.

const IN_PAGE = ({ textMin, uiMin, uiSelectors }) => {
  const parse = (value) => {
    const match = String(value).match(/rgba?\(([^)]+)\)/);
    if (!match) return null;
    const parts = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((part) => !Number.isFinite(part))) return null;
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  };
  const channel = (value) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (color) => (0.2126 * channel(color.r)) + (0.7152 * channel(color.g)) + (0.0722 * channel(color.b));
  const ratio = (a, b) => {
    const first = luminance(a);
    const second = luminance(b);
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  };
  const over = (top, bottom) => ({
    r: (top.r * top.a) + (bottom.r * (1 - top.a)),
    g: (top.g * top.a) + (bottom.g * (1 - top.a)),
    b: (top.b * top.a) + (bottom.b * (1 - top.a)),
    a: 1,
  });
  const background = (element) => {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0) layers.push(color);
    }
    let result = { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) result = over(layers[index], result);
    return result;
  };
  const visible = (element) => {
    const closedDetails = element.closest('details:not([open])');
    if (closedDetails && !closedDetails.querySelector(':scope > summary')?.contains(element)) return false;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none') return false;
    if (Number(style.opacity) < 0.95) return false;
    if (element.closest('[aria-hidden="true"]')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  };

  const failures = [];
  let textChecks = 0;
  for (const element of document.querySelectorAll('body *')) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'OPTION', 'OPTGROUP', 'TITLE'].includes(element.tagName)) continue;
    if (element.closest(':disabled')) continue;
    const hasOwnText = Array.from(element.childNodes)
      .some((node) => node.nodeType === 3 && node.textContent.trim().length > 0);
    if (!hasOwnText || !visible(element)) continue;
    const style = getComputedStyle(element);
    const foreground = parse(style.color);
    if (!foreground || foreground.a < 1) continue;
    const against = background(element);
    const measured = ratio(foreground, against);
    textChecks += 1;
    if (measured < textMin) {
      failures.push({
        kind: 'text', selector: element.id ? `#${element.id}` : element.className || element.tagName,
        text: element.textContent.trim().slice(0, 40), ratio: Number(measured.toFixed(2)),
        fg: style.color, bg: `rgb(${Math.round(against.r)}, ${Math.round(against.g)}, ${Math.round(against.b)})`,
        color: style.color, background: style.backgroundColor, opacity: style.opacity,
        html: element.outerHTML.slice(0, 160),
        disabled: element.matches(':disabled'), ariaDisabled: element.getAttribute('aria-disabled'),
      });
    }
  }

  let uiChecks = 0;
  for (const selector of uiSelectors) {
    for (const element of document.querySelectorAll(selector)) {
      if (!visible(element)) continue;
      const style = getComputedStyle(element);
      const width = parseFloat(style.borderTopWidth || '0');
      const border = parse(style.borderTopColor);
      const elementBackground = background(element);
      const parentBackground = background(element.parentElement ?? element);
      const controlColor = parse(style.color);
      const nativeChoice = element.matches('input[type="checkbox"], input[type="radio"]');
      const accent = nativeChoice ? parse(style.accentColor) : null;
      let componentContrast = Math.max(
        width > 0 && border && border.a > 0 ? ratio(border, elementBackground) : 0,
        ratio(elementBackground, parentBackground),
      );
      // A borderless icon control is identified by its glyph, not a box: the glyph colour is the
      // non-text contrast the user sees.
      const iconLike = (!border || border.a === 0 || width === 0)
        && ratio(elementBackground, parentBackground) < 1.1;
      if (iconLike && controlColor) componentContrast = Math.max(componentContrast, ratio(controlColor, elementBackground));
      // A badge is text on a tinted surface: its own label carries the contrast, not a boundary.
      const badgeLike = element.matches('.sync-status, .slot-state, .channel-badge, .state-badge, .tag');
      if (badgeLike && controlColor) componentContrast = Math.max(componentContrast, ratio(controlColor, elementBackground));
      // Native checkbox/radio: a checked control is identified by its accent fill; an unchecked one
      // by its own border.
      if (nativeChoice) {
        if (element.checked && accent) componentContrast = Math.max(componentContrast, ratio(accent, parentBackground));
        else if (border && border.a > 0) componentContrast = Math.max(componentContrast, ratio(border, parentBackground));
      }
      uiChecks += 1;
      if (componentContrast < uiMin) {
        failures.push({
          kind: 'ui', selector: element.id ? `#${element.id}` : selector,
          ratio: Number(componentContrast.toFixed(2)),
        });
      }
      // A filled field also needs readable text: input values and native select labels are not DOM
      // text nodes, so the loop above cannot see them.
      const controlText = parse(style.color);
      const hasValue = element.tagName === 'SELECT' || element.tagName === 'TEXTAREA'
        || (typeof element.value === 'string' && element.value.trim().length > 0);
      if (hasValue && controlText) {
        const measured = ratio(controlText, elementBackground);
        if (measured < textMin) {
          failures.push({
            kind: 'control-text', selector: element.id ? `#${element.id}` : selector,
            ratio: Number(measured.toFixed(2)), fg: style.color, bg: style.backgroundColor,
          });
        }
      }
    }
  }
  return { textChecks, uiChecks, failures };
};

export async function auditRenderedContrast(page, {
  textMin = 4.5, uiMin = 3,
  uiSelectors = [
    'input:not([type="hidden"]):not([type="file"]):not(:disabled)',
    'select:not(:disabled)', 'textarea:not(:disabled)', 'button:not(:disabled)',
    '.chip', '.month-day', '#queue-list li button', '.appointment',
    '.channel-badge', '.state-badge', '.sync-status', '.slot-state', '.tag', '#theme-select', '#theme-toggle',
  ],
} = {}) {
  await page.evaluate(async () => {
    const settling = (document.getAnimations?.() ?? []).filter((anim) => {
      const timing = anim.effect?.getComputedTiming?.();
      return anim.playState === 'running' && timing && Number.isFinite(timing.endTime);
    });
    if (settling.length > 0) {
      await Promise.race([
        Promise.allSettled(settling.map((anim) => anim.finished)),
        new Promise((resolve) => setTimeout(resolve, 600)),
      ]);
    }
  });
  return page.evaluate(IN_PAGE, { textMin, uiMin, uiSelectors });
}

// Disabled controls must stay distinguishable without relying on colour alone: reduced opacity plus
// a dashed border, and an accessible name that still says what the control is.
export async function auditDisabledStates(page) {
  return page.evaluate(() => {
    const failures = [];
    const sampled = [];
    let checks = 0;
    for (const element of document.querySelectorAll('button:disabled, input:disabled, select:disabled, textarea:disabled')) {
      if (element.type === 'hidden') continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const style = getComputedStyle(element);
      const opacity = Number(style.opacity);
      const name = (element.getAttribute('aria-label') || element.textContent
        || element.getAttribute('placeholder') || '').trim();
      checks += 1;
      sampled.push(element.id || element.tagName.toLowerCase());
      if (opacity >= 0.85 || style.borderTopStyle !== 'dashed' || !name) {
        failures.push({
          id: element.id, opacity, border: style.borderTopStyle, name: name.slice(0, 30),
        });
      }
    }
    return { checks, sampled, failures };
  });
}

// The focus ring is checked separately because it only exists while the element has focus.
export async function focusRingContrast(page, selector, { min = 3 } = {}) {
  await page.focus(selector);
  return page.evaluate(({ target, threshold }) => {
    const element = document.querySelector(target);
    if (!element) return { ok: false, reason: 'missing' };
    const style = getComputedStyle(element);
    const width = parseFloat(style.outlineWidth || '0');
    const parse = (value) => {
      const match = String(value).match(/rgba?\(([^)]+)\)/);
      if (!match) return null;
      const parts = match[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    };
    const channel = (value) => {
      const scaled = value / 255;
      return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
    };
    const luminance = (color) => (0.2126 * channel(color.r)) + (0.7152 * channel(color.g)) + (0.0722 * channel(color.b));
    const outline = parse(style.outlineColor);
    const layers = [];
    for (let node = element.parentElement; node; node = node.parentElement) {
      const color = parse(getComputedStyle(node).backgroundColor);
      if (color && color.a > 0) layers.push(color);
    }
    let backdrop = { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      backdrop = {
        r: (layers[index].r * layers[index].a) + (backdrop.r * (1 - layers[index].a)),
        g: (layers[index].g * layers[index].a) + (backdrop.g * (1 - layers[index].a)),
        b: (layers[index].b * layers[index].a) + (backdrop.b * (1 - layers[index].a)),
        a: 1,
      };
    }
    if (!outline || width < 2) return { ok: false, reason: 'no-ring', width };
    const first = luminance(outline);
    const second = luminance(backdrop);
    const measured = (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
    return { ok: measured >= threshold, ratio: Number(measured.toFixed(2)), width };
  }, { target: selector, threshold: min });
}
