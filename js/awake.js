/**
 * Bildschirm wach halten.
 *
 * Der Browser gibt die Sperre von selbst wieder frei, sobald die Seite in den
 * Hintergrund geht. Beim Zurückkommen wird sie deshalb neu angefordert, wenn
 * sie noch gewünscht ist.
 */

let wanted = false;
let lock = null;

export async function keepAwake(on) {
  wanted = on;
  if (!on) {
    const held = lock;
    lock = null;
    await held?.release().catch(() => {});
    return;
  }
  if (lock || document.visibilityState !== 'visible') return;
  try {
    const got = await navigator.wakeLock?.request('screen');
    if (!got) return;
    if (!wanted || lock) return void got.release().catch(() => {}); // inzwischen anders entschieden
    lock = got;
    got.addEventListener('release', () => {
      if (lock === got) lock = null;
    });
  } catch {
    /* nicht überall verfügbar, oder der Akku ist fast leer */
  }
}

document.addEventListener('visibilitychange', () => {
  if (wanted) keepAwake(true);
});
