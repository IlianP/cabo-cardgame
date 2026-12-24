/**
 * Rückblick – was ist passiert, seit ich zuletzt dran war?
 *
 * Wer das Gerät bekommt, hat die Züge der anderen nicht unbedingt gesehen:
 * Das Tablet lag bei jemand anderem, dazwischen war der Sperrbildschirm.
 * Diese Datei baut aus dem Verlauf eine Folge von Schritten, die die
 * Oberfläche vor dem eigenen Zug noch einmal abspielt.
 *
 * Wie scenes.js ist sie rein: Zustand rein, Beschreibung raus. Kein DOM,
 * keine Uhr. Gespielt wird auf einem *nachgestellten* Tisch, nicht auf dem
 * aktuellen – sonst läge bei drei Mitspielern schon beim ersten Schritt
 * die Ablage des dritten oben.
 *
 * ## Was darin steht, und was nicht
 *
 * Der Rückblick zeigt genau das, was am echten Tisch jeder gesehen hätte:
 * welcher Platz getauscht wurde, was offen auf die Ablage kam, wessen
 * Karte jemand angesehen hat – aber nie, *was* dort zu sehen war. Karten,
 * die verdeckt reisen, stehen ohne ID in den Flugbahnen, und die Hände auf
 * dem nachgestellten Tisch kennen nur „liegt etwas“ oder „liegt nichts“.
 * Damit kann die Oberfläche nichts verraten, auch nicht aus Versehen.
 * Geprüft wird das in test/recap.test.mjs.
 */

import { POWER_NAME } from './deck.js';
import { ANCHOR, scenesFor, lookScenes } from './scenes.js';

/** Einstellung „Rückblick vor dem Zug“. */
export const RECAP = { ALL: 'all', LAST: 'last', OFF: 'off' };

/** Wie eine Markierung an einer Karte gemeint ist. */
export const MARK = { LOOK: 'look', SWAP: 'swap', PLACE: 'place' };

/**
 * Tempo in Millisekunden. Bewusst ruhiger als die Animationen im laufenden
 * Zug: Dort weiß man, was man gerade getippt hat, hier erfährt man es erst.
 */
const PACE = {
  travel: 520, // Dauer eines Fluges
  intro: 500, // Tisch zeigen, bevor sich etwas bewegt
  between: 260, // Pause zwischen zwei Bewegungen desselben Schritts
  read: 1250, // stehen lassen, bis man den Satz gelesen hat
  look: 1700, // braucht länger als ein Abwurf: mehrere Plätze oder Karten
  after: 900, // Karte liegt wieder, Markierung noch einen Moment zeigen
};

/**
 * Ein Standbild mit den Bewegungen, die dorthin führen.
 *
 * @typedef {object} Beat
 * @property {object} board  der Tisch *nach* der Bewegung
 * @property {object[]} scenes  Flugbahnen wie aus scenes.js
 * @property {{owner:number, slot:number, kind:string, away?:boolean}[]} marks
 *   `away`: die Karte ist gerade hochgenommen, ihr Platz leer
 * @property {number} ms  Dauer samt Lesepause
 *
 * @typedef {object} Step
 * @property {number} key  Nummer des Verlaufseintrags
 * @property {number|null} actor
 * @property {string} text  ohne den Namen des Handelnden
 * @property {boolean} concernsYou  betrifft Karten des Zuschauers
 * @property {Beat[]} beats
 */

/**
 * @param {object} state Spielzustand zu Beginn des Zuges von `viewer`
 * @param {number} viewer
 * @param {string} mode siehe RECAP
 * @returns {Step[]} leer, wenn es nichts zu zeigen gibt
 */
export function recapFor(state, viewer, mode = RECAP.ALL) {
  if (mode === RECAP.OFF || viewer == null) return [];

  const log = (state.log ?? []).filter((e) => e.round === state.round);
  let from = log.length - 1;
  while (from >= 0 && !startsWindow(log[from], viewer)) from -= 1;
  if (from < 0) return [];

  const board = boardAt(log[from], state);
  // Spielstände von vor dieser Funktion kennen die Ablage am Zugende
  // nicht. Lieber kein Rückblick als einer auf einem falschen Tisch.
  if (!board) return [];

  const steps = buildSteps(log.slice(from + 1), board, state, viewer);
  if (mode !== RECAP.LAST) return steps;

  const last = steps.at(-1)?.actor;
  return steps.filter((step) => step.actor === last);
}

/** Der eigene letzte Zug – oder der Rundenbeginn, wenn es keinen gab. */
function startsWindow(entry, viewer) {
  return entry.type === 'roundStart' || (entry.type === 'turnEnd' && entry.actor === viewer);
}

/** Der nachgestellte Tisch an einem Punkt, an dem der Verlauf ihn festhält. */
function boardAt(entry, state) {
  const pile = entry.type === 'roundStart' ? [entry.discardTop] : entry.discard;
  if (!Array.isArray(pile) || !entry.hands || entry.deckLeft == null) return null;

  // Wer vor diesem Fenster gerufen hat, steht schon als Rufer am Tisch.
  const calledLater = (state.log ?? []).some((e) => e.type === 'cabo' && e.n > entry.n);
  return {
    hands: entry.hands.map((hand) => hand.map((id) => id != null)),
    pile: pile.filter((id) => id != null),
    deckLeft: entry.deckLeft,
    drawn: null,
    open: {},
    cabo: state.cabo && !calledLater ? state.cabo.caller : null,
  };
}

// ------------------------------------------------------------------ Aufbau

function buildSteps(entries, start, state, viewer) {
  const steps = [];
  let board = start;
  // Das Ziehen ist kein eigener Schritt, sondern der Auftakt des nächsten:
  // „zieht und wirft die 7 ab“ liest sich als ein Zug, nicht als zwei.
  let lead = [];

  const value = (id) => state.cards[id]?.value;
  const name = (id) => state.players[id]?.name ?? `Spieler ${id + 1}`;

  const beat = (entry, next, { marks = [], hold = PACE.read, scenes = scenesFor(entry) } = {}) => {
    board = { ...board, open: {}, ...next };
    const flights = scenes.map((scene) => prepare(scene));
    const travel = Math.max(0, ...flights.map((f) => f.delay + f.duration));
    return { board, scenes: flights, marks, ms: travel + hold };
  };

  const push = (entry, text, last, concernsYou = false) => {
    steps.push({
      key: entry.n,
      actor: entry.actor ?? null,
      text,
      concernsYou,
      beats: [...lead, last],
    });
    lead = [];
  };

  /** Hochnehmen und ansehen, dann liegt die Karte wieder an ihrem Platz. */
  const look = (entry) => {
    const mark = { owner: entry.owner, slot: entry.slot, kind: MARK.LOOK };
    const [scene] = lookScenes(entry);
    lead.push({ board, scenes: [scene], marks: [{ ...mark, away: true }], ms: scene.duration });
    return beat(entry, {}, { marks: [mark], hold: PACE.after });
  };

  // Der erste Schritt beginnt mit dem Tisch, wie man ihn verlassen hat.
  lead.push({ board, scenes: [], marks: [], ms: PACE.intro });

  for (const e of entries) {
    switch (e.type) {
      case 'reshuffle':
        // Die oberste Karte bleibt liegen, der Rest wandert in den Stapel.
        // Gleich danach wird gezogen – `deckLeft` zählt noch davor.
        push(
          e,
          'mischt die Ablage neu – der Nachziehstapel war leer.',
          beat(e, { pile: board.pile.slice(-1), deckLeft: e.deckLeft }),
        );
        break;

      case 'draw': {
        const open = e.from === 'discard';
        lead.push(
          beat(
            e,
            {
              pile: open ? board.pile.slice(0, -1) : board.pile,
              deckLeft: open ? board.deckLeft : e.deckLeft,
              drawn: { card: open ? e.card : null },
            },
            { hold: PACE.between },
          ),
        );
        break;
      }

      case 'swapDrawn':
        push(
          e,
          e.from === 'discard'
            ? `nimmt die ${value(e.cardIn)} aus der Ablage auf Platz ${e.slot + 1} und legt die ${value(e.cardOut)} ab.`
            : `zieht vom Stapel, tauscht Platz ${e.slot + 1} und legt die ${value(e.cardOut)} ab.`,
          beat(
            e,
            { pile: onto(board.pile, e.cardOut), drawn: null },
            { marks: [{ owner: e.actor, slot: e.slot, kind: MARK.PLACE }] },
          ),
        );
        break;

      case 'discardDrawn':
        push(
          e,
          `zieht vom Stapel und wirft die ${value(e.card)} ab.`,
          beat(e, { pile: onto(board.pile, e.card), drawn: null }),
        );
        break;

      case 'powerSkip': {
        const previous = steps.at(-1);
        const note = `${POWER_NAME[e.power] ?? 'Die Kartenkraft'} verfällt.`;
        if (previous?.actor === e.actor) previous.text += ` ${note}`;
        break;
      }

      case 'powerPeek':
        push(
          e,
          `sieht sich die eigene Karte auf Platz ${e.slot + 1} an.`,
          look(e),
        );
        break;

      case 'powerSpy': {
        const mine = e.owner === viewer;
        push(
          e,
          mine
            ? `sieht sich deine Karte auf Platz ${e.slot + 1} an.`
            : `sieht sich Platz ${e.slot + 1} von ${name(e.owner)} an.`,
          look(e),
          mine,
        );
        break;
      }

      case 'powerSwap': {
        const mine = e.target.owner === viewer;
        push(
          e,
          `tauscht blind: eigener Platz ${e.own.slot + 1} gegen ${
            mine ? 'deinen Platz' : `${name(e.target.owner)}, Platz`
          } ${e.target.slot + 1}.`,
          beat(
            e,
            {},
            {
              marks: [e.own, e.target].map(({ owner, slot }) => ({ owner, slot, kind: MARK.SWAP })),
              hold: PACE.look,
            },
          ),
          mine,
        );
        break;
      }

      case 'multiClaim': {
        // Angesagt wird offen: Diese Karten hat der ganze Tisch gesehen.
        const open = Object.fromEntries(e.slots.map((slot, i) => [`${e.actor}:${slot}`, e.cards[i]]));
        push(
          e,
          `sagt ${e.slots.length} gleiche an: ${e.values.join(', ')} – ${e.hit ? 'passt!' : 'daneben!'}`,
          beat(e, { open }, { hold: PACE.look }),
        );
        break;
      }

      case 'multiResolve': {
        if (!e.hit) {
          push(
            e,
            e.from === 'discard'
              ? `legt die ${value(e.drawn)} zurück auf die Ablage, der Zug ist verloren.`
              : `muss die gezogene ${value(e.drawn)} abwerfen, der Zug ist verloren.`,
            beat(e, { pile: onto(board.pile, e.drawn), drawn: null }),
          );
          break;
        }
        const gone = new Set(e.dropped.map((d) => d.slot));
        const hands = board.hands.map((hand, owner) =>
          owner === e.actor
            ? hand.map((filled, slot) => slot === e.targetSlot || (filled && !gone.has(slot)))
            : hand,
        );
        push(
          e,
          `legt ${e.dropped.length} Karten ab, die ${
            e.from === 'discard' ? `${value(e.drawn)} aus der Ablage` : 'gezogene'
          } kommt auf Platz ${e.targetSlot + 1}.`,
          beat(
            e,
            { hands, pile: onto(board.pile, ...e.dropped.map((d) => d.card)), drawn: null },
            { marks: [{ owner: e.actor, slot: e.targetSlot, kind: MARK.PLACE }] },
          ),
        );
        break;
      }

      case 'cabo':
        push(e, 'ruft Cabo! Das ist dein letzter Zug.', beat(e, { cabo: e.actor }, { hold: PACE.look }), true);
        break;

      default:
        // turnEnd, Auswahl und Abbruch der Mehrfach-Ablage: am Tisch
        // ändert sich nichts, also gibt es auch nichts zu zeigen.
        break;
    }
  }
  return steps;
}

// ------------------------------------------------------------- Hilfsmittel

function onto(pile, ...ids) {
  return [...pile, ...ids];
}

/**
 * Macht aus einer Flugbahn des laufenden Zuges eine für den Rückblick:
 * ruhiger, und ohne die ID jeder Karte, die verdeckt reist.
 *
 * Der Startpunkt der gezogenen Karte ist hier immer der Ablagebereich. Im
 * laufenden Zug weicht scenes.js auf den Stapel aus, weil dazwischen die
 * Übergabe liegt; der Rückblick hat die Karte gerade erst dort hingelegt.
 */
function prepare(scene) {
  const slow = PACE.travel / scene.duration;
  return {
    ...scene,
    from:
      scene.from.kind === ANCHOR.DRAWN
        ? { kind: ANCHOR.DRAWN, fallback: { kind: ANCHOR.DRAWN_SLOT } }
        : scene.from,
    card: scene.faceUp ? scene.card : null,
    duration: PACE.travel,
    delay: Math.round(scene.delay * slow),
  };
}
