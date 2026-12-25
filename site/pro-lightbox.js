// Expandable full-size screenshots for the pharmacy dashboard preview.
// CSP-safe DOM updates via textContent and setAttribute only.
const section = document.getElementById('apercu-tableau');
const dialog = document.getElementById('pro-shot-lightbox');

if (section && dialog) {
  const triggers = Array.from(section.querySelectorAll('.pro-shot-trigger'));
  const image = document.getElementById('pro-lightbox-img');
  const title = document.getElementById('pro-lightbox-title');
  const counter = document.getElementById('pro-lightbox-counter');
  const caption = document.getElementById('pro-lightbox-caption');
  const closeButton = document.getElementById('pro-lightbox-close');
  const prevButton = document.getElementById('pro-lightbox-prev');
  const nextButton = document.getElementById('pro-lightbox-next');
  let current = 0;
  let lastFocus = null;

  const isOpen = () => Boolean(dialog.open) || dialog.hasAttribute('open');

  function shotAt(index) {
    const trigger = triggers[index];
    if (!trigger) return null;
    const figure = trigger.closest('.pro-shot');
    const source = figure ? figure.querySelector('img') : null;
    const figureCaption = figure ? figure.querySelector('figcaption') : null;
    const strong = figureCaption ? figureCaption.querySelector('strong') : null;
    const alt = source ? source.getAttribute('alt') || '' : '';
    return {
      src: source ? source.getAttribute('src') || '' : '',
      alt,
      title: strong && strong.textContent ? strong.textContent.trim() : alt,
      caption: figureCaption && figureCaption.textContent ? figureCaption.textContent.trim() : alt,
    };
  }

  function show(index) {
    if (!triggers.length) return;
    current = ((index % triggers.length) + triggers.length) % triggers.length;
    const shot = shotAt(current);
    if (!shot) return;
    if (image) {
      image.setAttribute('src', shot.src);
      image.setAttribute('alt', shot.alt);
    }
    if (title) title.textContent = shot.title;
    if (counter) counter.textContent = `${current + 1} / ${triggers.length}`;
    if (caption) caption.textContent = shot.caption;
  }

  function open(index, trigger) {
    lastFocus = trigger || document.activeElement;
    show(index);
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    if (closeButton) closeButton.focus();
  }

  function close() {
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
      restoreFocus();
    }
  }

  function restoreFocus() {
    if (image) {
      image.removeAttribute('src');
      image.setAttribute('alt', '');
    }
    const target = lastFocus;
    lastFocus = null;
    if (target && typeof target.focus === 'function') target.focus();
  }

  triggers.forEach((trigger, index) => {
    trigger.addEventListener('click', () => open(index, trigger));
  });

  if (closeButton) closeButton.addEventListener('click', close);
  if (prevButton) {
    prevButton.addEventListener('click', () => show(current - 1));
  }
  if (nextButton) {
    nextButton.addEventListener('click', () => show(current + 1));
  }

  document.addEventListener('keydown', (event) => {
    if (!isOpen()) return;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      show(current - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      show(current + 1);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
  });

  // The native Escape path fires cancel; intercept it so focus is always restored.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });

  // Backdrop click: the backdrop is part of the dialog box, so check the pointer
  // against the dialog rectangle instead of trusting event.target alone.
  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog || !isOpen()) return;
    const rect = dialog.getBoundingClientRect();
    const inside = event.clientX >= rect.left
      && event.clientX <= rect.right
      && event.clientY >= rect.top
      && event.clientY <= rect.bottom;
    if (!inside) close();
  });

  dialog.addEventListener('close', restoreFocus);
}
