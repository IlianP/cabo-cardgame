/**
 * Der Tisch in Einzelteilen: Plätze, Stapel, letzter Zug.
 *
 * Gezeichnet wird für die getrennten Bildschirme (`table.js`, `hand.js`)
 * immer aus einer **Sicht** (`view.js`), nie aus dem Spielzustand – was in der
 * Sicht nicht steht, kann hier auch nicht versehentlich sichtbar werden.
 *
 * `isChosen` und `isLanding` fragen nur nach Feldern, die in Sicht und
 * Zustand gleich heißen. Deshalb benutzt sie auch der Ein-Gerät-Modus.
 */

import { PHASE, landingSlot } from './engine.js';
import { HIDDEN, cardMarkup } from './cards.js';

/** Ist diese Karte für den laufenden Zug schon ausgewählt? */
export function isChosen(s, owner, slot) {
  if (s.phase === PHASE.MULTI) {
    return owner === s.current && s.multi.slots.includes(slot);
  }
  const p = s.power;
  if (!p) return false;
  for (const key of ['own', 'target']) {
    if (p[key] && p[key].owner === owner && p[key].slot === slot) return true;
  }
  return false;
}

/** Landet hier gleich die gezogene Karte, falls die Ansage stimmt? */
export function isLanding(s, owner, slot) {
  if (s.phase !== PHASE.MULTI || owner !== s.current) return false;
  return s.multi.slots.length >= 2 && landingSlot(s.multi.slots) === slot;
}

// ------------------------------------------------------------ Aus der Sicht

/**
 * Die Kartenreihe eines Platzes.
 *
 * Offen liegt nur, was der ganze Tisch kennt. Karten, die der Zuschauer sich
 * dank Merkhilfe gemerkt hat, bekommen einen Punkt und bleiben verdeckt – das
 * Handy liegt auf dem Tisch, nicht im Safe.
 *
 * @param {object} view
 * @param {object} seat   ein Eintrag aus `view.players`
 * @param {{owner:number, slot:number, kind:string}[]} [marks]  gerade passiert
 */
export function seatCardsHTML(view, seat, marks = []) {
  const at = (list, slot) => list?.find((x) => x.owner === seat.id && x.slot === slot);

  return seat.slots
    .map((slot, i) => {
      const classes = [];
      let extra = `data-owner="${seat.id}" data-slot="${i}"`;
      const mark = at(marks, i);
      if (mark) {
        classes.push('card--mark', `card--mark-${mark.kind}`);
        if (seat.mine) classes.push('card--mark-mine');
      }
      const target = Boolean(at(view.you?.selectable, i));
      if (target) classes.push('card--target');
      if (isLanding(view, seat.id, i)) classes.push('card--landing');
      if (isChosen(view, seat.id, i)) classes.push('card--chosen');
      if (slot.open) classes.push('card--open');
      if (slot.known && !slot.open) {
        classes.push('card--known');
        // Antippbar und haltbar zugleich geht nicht: Dann zählt der Zug.
        if (!target) {
          classes.push('card--peekable');
          extra += ` data-peek="${slot.cardId}"`;
        }
      }
      return cardMarkup(slot.filled ? (view.cards[slot.cardId] ?? HIDDEN) : null, {
        faceUp: slot.open,
        extra,
        classes,
        slotNo: i + 1,
      });
    })
    .join('');
}

/**
 * Nachziehstapel und Ablage.
 *
 * @param {object} view
 * @param {{can?: string[], fresh?: boolean}} [options]
 *   `can`: was der Zuschauer darf – ohne diese Liste sind die Stapel nur Bild.
 *   `fresh`: die oberste Ablagekarte ist eben erst dort gelandet.
 */
export function pilesHTML(view, { can = null, fresh = false } = {}) {
  const top = view.discardTop ? view.cards[view.discardTop] : null;
  const pile = (action, picture, label) => {
    const ready = can?.includes(action);
    const tag = can ? 'button' : 'div';
    const attrs = can ? `type="button" data-action="${action}" ${ready ? '' : 'disabled'}` : '';
    return `<${tag} class="pile${ready ? ' is-active' : ''}" ${attrs}>
        ${picture}
        <span class="pile-label">${label}</span>
      </${tag}>`;
  };
  return (
    pile(
      'drawFromDeck',
      '<span class="pile-card pile-card--back"></span>',
      `Nachziehen <b>${view.deckLeft}</b>`,
    ) +
    pile(
      'takeDiscard',
      cardMarkup(top, { faceUp: true, classes: ['pile-card', ...(fresh ? ['card--fresh'] : [])] }),
      'Ablage',
    )
  );
}

// ------------------------------------------------------------ Letzter Zug

/** Einträge, die sagen, *dass* es weitergeht, aber nicht, was passiert ist. */
const SILENT = new Set(['turnEnd', 'multiSelect', 'multiStart', 'multiCancel', 'roundEnd']);

/** Nummer des neuesten Verlaufseintrags. */
export function lastEntry(view) {
  return view.log.at(-1)?.n ?? 0;
}

/**
 * Was seit Eintrag `seen` passiert ist, so wie man es am Tisch gesehen hätte.
 *
 * Beim ersten Mal (`seen` ist null) nichts: Wer neu dazukommt oder sein Handy
 * entsperrt, soll nicht die halbe Runde nachgespielt bekommen.
 *
 * @returns {{text:string, marks:object[], actor:number|null}[]}
 */
export function movesSince(view, seen) {
  if (seen == null) return [];
  return view.log.filter((e) => e.n > seen && !SILENT.has(e.type));
}
