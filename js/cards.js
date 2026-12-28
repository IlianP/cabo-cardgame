/**
 * Wie eine Karte aussieht.
 *
 * Eine Stelle für beide Oberflächen, den Ein-Gerät-Modus (`ui.js`) und die
 * getrennten Bildschirme (`table.js`, `hand.js`). Die Datei weiß nichts über
 * Regeln und entscheidet nie, ob eine Karte offen liegen darf – das sagt ihr,
 * wer sie aufruft.
 */

import { POWER_NAME, MAX_VALUE } from './deck.js';
import { artFor, CARD_BACK } from './art.js';
import { attachReveal, makeTimerRing } from './privacy.js';

/** Eine Karte, von der nur feststeht, dass sie da liegt. */
export const HIDDEN = Object.freeze({});

export function esc(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/**
 * Farbton nach Kartenwert: niedrige Karten grün, hohe rot. Das ist kein
 * Schmuck, sondern eine Lesehilfe – in Cabo ist niedrig gut.
 */
export function hueFor(value) {
  return Math.round((170 - (value / MAX_VALUE) * 175 + 360) % 360);
}

/**
 * Vorderseite: die Zahl steht wie bei einer Spielkarte zweimal über Eck,
 * damit sie das Motiv nicht verdeckt und aus jeder Blickrichtung lesbar
 * ist. Der Name der Kartenkraft liegt als Band im unteren Drittel.
 */
export function cardFaceHTML(card) {
  const power = card.power ? `<span class="card-power">${POWER_NAME[card.power]}</span>` : '';
  return (
    `<span class="card-num card-num--tl">${card.value}</span>` +
    `<span class="card-num card-num--br">${card.value}</span>${power}`
  );
}

/** Ohne Karte ein leerer Platz, mit `HIDDEN` eine unbekannte Rückseite. */
export function cardMarkup(card, { faceUp, extra = '', classes = [], slotNo = null } = {}) {
  if (!card) {
    return `<div class="card card--empty ${classes.join(' ')}" ${extra}></div>`;
  }
  const cls = ['card', faceUp ? 'card--up' : 'card--down', ...classes];
  // Die Wertfarbe nur an offene Karten: An einer verdeckten hat sie nichts
  // verloren, und im Rückblick kennt die Oberfläche den Wert gar nicht.
  const styles = faceUp ? [`--hue:${hueFor(card.value)}`] : [];

  const art = faceUp ? artFor(card.value) : CARD_BACK;
  if (art) {
    cls.push('card--art');
    styles.push(`--art:url('${art}')`);
  }

  const label = slotNo != null ? `<span class="card-slot">${slotNo}</span>` : '';
  return `<div class="${cls.join(' ')}" style="${styles.join(';')}" ${extra}>${
    faceUp ? cardFaceHTML(card) : ''
  }${label}</div>`;
}

/**
 * Macht eine verdeckt gezeichnete Karte per Halten sichtbar, mit Ring für die
 * Restzeit. Gibt die Aufräumfunktion zurück.
 *
 * @param {HTMLElement} node      die Karte
 * @param {{value:number}} card   was darauf zu sehen sein soll
 * @param {{settings: () => object, ringHost?: HTMLElement}} options
 */
export function holdToShow(node, card, { settings, ringHost = node }) {
  const ring = makeTimerRing();
  ringHost.append(ring.el);
  const art = artFor(card.value);
  return attachReveal(node, {
    settings,
    onShow: () => {
      node.classList.remove('card--down');
      node.classList.add('card--up');
      node.style.setProperty('--hue', hueFor(card.value));
      if (art) {
        node.classList.add('card--art');
        node.style.setProperty('--art', `url('${art}')`);
      }
      node.insertAdjacentHTML('afterbegin', cardFaceHTML(card));
    },
    onHide: () => {
      node.classList.add('card--down');
      node.classList.remove('card--up');
      if (art) node.classList.remove('card--art');
      node.querySelectorAll('.card-num, .card-power').forEach((n) => n.remove());
    },
    onProgress: (f) => ring.set(f),
  });
}
