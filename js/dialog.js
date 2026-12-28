/**
 * Dialoge und kurze Hinweise – für beide Oberflächen dieselben.
 *
 * Das Gerüst dazu (`#modal`, `#toast`) steht in jeder HTML-Seite.
 */

const $ = (id) => document.getElementById(id);

let toastTimer = 0;

export function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add('hidden'), 2600);
}

export function showModal({ title, body, actions = [], closable = true }) {
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = body;
  const box = $('modal-actions');
  box.innerHTML = '';
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (a.kind ? ` btn--${a.kind}` : '');
    btn.textContent = a.label;
    btn.addEventListener('click', () => {
      if (a.close !== false) closeModal();
      a.run?.();
    });
    box.append(btn);
  }
  $('modal-close').classList.toggle('hidden', !closable);
  $('modal').classList.remove('hidden');
}

export function closeModal() {
  $('modal').classList.add('hidden');
}

/** Liegt gerade ein Dialog oben, den man nicht wegtippen kann? */
export function isPinned() {
  return !$('modal').classList.contains('hidden') && $('modal-close').classList.contains('hidden');
}
