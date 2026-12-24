/**
 * Anker auflösen – die Entscheidung, *welche* Stelle eine Flugbahn meint.
 *
 * Getrennt von flight.js, weil genau diese Entscheidung ohne DOM prüfbar
 * sein muss: Ob ein Anker ins Leere läuft, zeigt sich im Browser nicht
 * als Fehler, sondern nur als Animation, die stillschweigend ausfällt.
 * Hier steht deshalb nur die Reihenfolge der Ersatzanker; das Messen
 * übernimmt eine Funktion, die flight.js hereinreicht (im Test eine
 * Tabelle).
 *
 * Wie scenes.js kennt diese Datei keine Spielregeln und keinen Zustand.
 */

import { ANCHOR } from './scenes.js';

/** Schlüssel eines Ankers – derselbe, unter dem maskiert wird. */
export function keyOf(anchor) {
  if (!anchor) return '';
  if (anchor.kind === ANCHOR.HAND) return `hand:${anchor.owner}:${anchor.slot}`;
  if (anchor.kind === ANCHOR.SEAT) return `seat:${anchor.owner}`;
  return anchor.kind;
}

/**
 * Wo liegt ein Anker auf dem Bildschirm?
 *
 * Reihenfolge: das Element selbst, dann der Ersatzanker aus der Flugbahn,
 * und für eine Hand zuletzt die Tischkante in Richtung dieses Spielers.
 *
 * @param {object} anchor Anker aus scenes.js
 * @param {(key: string) => ?{left:number, top:number, width:number, height:number}} measure
 *   Misst den Anker mit diesem Schlüssel; `null`, wenn es ihn nicht gibt.
 * @param {(owner: number) => ?object} [edge] Ersatz für eine Hand, die
 *   nicht auf diesem Bildschirm liegt.
 */
export function resolveAnchor(anchor, measure, edge) {
  if (!anchor) return null;
  const rect = measure(keyOf(anchor));
  if (usable(rect)) return rect;
  if (anchor.fallback) return resolveAnchor(anchor.fallback, measure, edge);
  if (anchor.kind === ANCHOR.HAND) return edge?.(anchor.owner) ?? null;
  return null;
}

/**
 * Ein Kartenformat mittig in einem Bereich.
 *
 * Für den Platz des Ablagebereichs: Ist er leer, schrumpft er auf null
 * Breite – seine Mitte bleibt aber genau dort, wo die Karte eben noch lag.
 */
export function centeredCard(box, size) {
  if (!box || !size) return null;
  return {
    left: box.left + box.width / 2 - size.width / 2,
    top: box.top + box.height / 2 - size.height / 2,
    width: size.width,
    height: size.height,
  };
}

/**
 * Wohin eine Karte gehoben wird, während jemand sie ansieht.
 *
 * Eine fremde Karte wandert zu dem, der schaut, und bleibt an der Kante
 * seiner Reihe stehen, die ihr am nächsten ist. Die eigene hebt er nur an,
 * zur Tischmitte hin, damit sie nicht über den Bildschirmrand gerät.
 *
 * @param {object} card Rechteck der Karte an ihrem Platz
 * @param {object} seat Rechteck der Reihe dessen, der schaut
 * @param {{width:number, height:number}} screen
 * @param {boolean} own sieht er eine eigene Karte an
 */
export function lookSpot(card, seat, screen, own) {
  const mid = { x: card.left + card.width / 2, y: card.top + card.height / 2 };
  let x = mid.x;
  let y = mid.y;
  if (own) {
    y += (mid.y < screen.height / 2 ? 1 : -1) * card.height * 0.95;
  } else {
    x = clamp(mid.x, seat.left + card.width / 2, seat.left + seat.width - card.width / 2);
    y = clamp(mid.y, seat.top, seat.top + seat.height);
  }
  // Etwas Rand: Die Karte ist beim Ansehen größer als an ihrem Platz.
  const pad = { x: card.width * 0.7, y: card.height * 0.7 };
  return {
    x: clamp(x, pad.x, screen.width - pad.x),
    y: clamp(y, pad.y, screen.height - pad.y),
  };
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function usable(rect) {
  return Boolean(rect) && rect.width > 0 && rect.height > 0;
}
