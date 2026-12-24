/**
 * Oberfläche des Spieltisches.
 *
 * Die Datei zeichnet den Zustand der Engine und schickt Eingaben zurück.
 * Sie entscheidet nie selbst über Spielregeln – auch nicht darüber, wer
 * was sehen darf: Was aufgedeckt werden darf, sagt die Engine über die
 * Phase `reveal`.
 */

import { PHASE, legalActions, canSelectCard, viewerOf, landingSlot } from './engine.js';
import { POWER, POWER_NAME, MAX_VALUE } from './deck.js';
import { artFor, CARD_BACK } from './art.js';
import { attachReveal, makeTimerRing } from './privacy.js';
import { copyDebugState } from './debug.js';
import { newEntries, latestSeq, scenesForAll } from './scenes.js';
import { recapFor, MARK, RECAP } from './recap.js';
import * as flight from './flight.js';

const $ = (id) => document.getElementById(id);

const el = {
  screenGame: $('screen-game'),
  hudRound: $('hud-round'),
  hudScores: $('hud-scores'),
  opponents: $('opponents'),
  me: $('me'),
  deckPile: $('pile-deck'),
  deckCount: $('deck-count'),
  discardPile: $('pile-discard'),
  discardCard: $('discard-card'),
  discardUnder: $('discard-under'),
  table: $('table'),
  recapHead: $('recap-head'),
  drawnArea: $('drawn-area'),
  prompt: $('prompt'),
  buttons: $('buttons'),
  gate: $('gate'),
  gateName: $('gate-name'),
  gateTask: $('gate-task'),
  gateOk: $('gate-ok'),
  gatePin: $('gate-pin'),
  pinDots: $('pin-dots'),
  pinPad: $('pin-pad'),
  pinError: $('pin-error'),
  reveal: $('reveal'),
  revealTitle: $('reveal-title'),
  revealNote: $('reveal-note'),
  revealCards: $('reveal-cards'),
  revealHand: $('reveal-hand'),
  revealHint: $('reveal-hint'),
  revealOk: $('reveal-ok'),
  modal: $('modal'),
  modalTitle: $('modal-title'),
  modalBody: $('modal-body'),
  modalActions: $('modal-actions'),
  modalClose: $('modal-close'),
  toast: $('toast'),
  debugBtn: $('btn-debug'),
};

let game = null;
let hooks = {};
let detachers = [];
let pinBuffer = '';
let lastGateKey = '';
let revealSeen = false;
let toastTimer = 0;
let lastSeq = 0;
let lastPhase = null;
/** Laufender Rückblick: {steps, step, beat, timer} – oder null. */
let recap = null;

const settings = () => ({
  holdToReveal: game?.rules.holdToReveal ?? true,
  peekSeconds: game?.rules.peekSeconds ?? 5,
});

// ------------------------------------------------------------- Hilfsmittel

function esc(text) {
  return String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function toast(message) {
  el.toast.textContent = message;
  el.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2600);
}

/** Engine-Aufrufe können Regelverstöße melden – die zeigen wir als Hinweis. */
function guard(fn) {
  try {
    fn();
  } catch (err) {
    toast(err.message || 'Das geht gerade nicht.');
  }
}

/**
 * Farbton nach Kartenwert: niedrige Karten grün, hohe rot. Das ist kein
 * Schmuck, sondern eine Lesehilfe – in Cabo ist niedrig gut.
 */
function hueFor(value) {
  return Math.round((170 - (value / MAX_VALUE) * 175 + 360) % 360);
}

/**
 * Vorderseite: die Zahl steht wie bei einer Spielkarte zweimal über Eck,
 * damit sie das Motiv nicht verdeckt und aus jeder Blickrichtung lesbar
 * ist. Der Name der Kartenkraft liegt als Band im unteren Drittel.
 */
function cardFaceHTML(card) {
  const power = card.power ? `<span class="card-power">${POWER_NAME[card.power]}</span>` : '';
  return (
    `<span class="card-num card-num--tl">${card.value}</span>` +
    `<span class="card-num card-num--br">${card.value}</span>${power}`
  );
}

function cardMarkup(card, { faceUp, extra = '', classes = [], slotNo = null }) {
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

// --------------------------------------------------------------- Auswahl

/**
 * Anfassbar? Die Antwort gibt die Engine – dort stehen dieselben
 * Bedingungen ohnehin schon als Wächter in `selectCard`. Gefragt wird für
 * den Spieler, der das Gerät gerade hält.
 */
function isSelectable(s, owner, slot) {
  return canSelectCard(s, viewerOf(s), owner, slot);
}

function isChosen(s, owner, slot) {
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
function isLanding(s, owner, slot) {
  if (s.phase !== PHASE.MULTI || owner !== s.current) return false;
  return s.multi.slots.length >= 2 && landingSlot(s.multi.slots) === slot;
}

// -------------------------------------------------------------- Zeichnen

function renderHud() {
  const s = game.state;
  const { turn, cabo } = tableau();
  el.hudRound.textContent = `Runde ${s.round}`;
  el.hudScores.innerHTML = s.players
    .map((p) => {
      const cls = ['score-chip'];
      if (p.id === turn) cls.push('is-current');
      if (p.id === cabo) cls.push('is-cabo');
      return `<span class="${cls.join(' ')}">${esc(p.name)} <b>${p.score}</b></span>`;
    })
    .join('');
}

function seatMarkup(s, player, isViewer) {
  const { hands, turn, cabo, open, marks } = tableau();
  const cls = ['seat'];
  if (player.id === turn) cls.push('is-turn');
  if (player.id === cabo) cls.push('is-cabo');

  const cards = hands[player.id]
    .map((filled, slot) => {
      const classes = [];
      let extra = `data-owner="${player.id}" data-slot="${slot}"`;
      const mark = marks.find((m) => m.owner === player.id && m.slot === slot);
      if (mark) {
        classes.push('card--mark', `card--mark-${mark.kind}`);
        // Die Karte ist gerade beim Ansehen – ihr Platz bleibt so lange leer.
        // Ohne Animationen fliegt nichts, dann bleibt sie liegen.
        if (mark.away && flight.isEnabled()) classes.push('card--away');
        if (isViewer) classes.push('card--mark-mine');
      }
      if (isSelectable(s, player.id, slot)) classes.push('card--target');
      if (isLanding(s, player.id, slot)) classes.push('card--landing');
      if (isChosen(s, player.id, slot)) classes.push('card--chosen');
      if (
        isViewer &&
        !recap &&
        game.rules.memoryAid &&
        s.knowledge?.[player.id]?.[slot] &&
        !classes.includes('card--target')
      ) {
        classes.push('card--known', 'card--peekable');
        extra += ` data-peek="${s.knowledge[player.id][slot]}"`;
      }
      const shown = open[`${player.id}:${slot}`];
      return cardMarkup(filled ? (game.card(shown) ?? HIDDEN) : null, {
        faceUp: shown != null,
        extra,
        classes,
        slotNo: slot + 1,
      });
    })
    .join('');

  const tag = player.id === cabo ? '<span class="tag">Cabo</span>' : '';
  return `<div class="${cls.join(' ')}">
      <div class="seat-name">${esc(player.name)}${tag}</div>
      <div class="seat-hand">${cards}</div>
    </div>`;
}

function renderSeats() {
  const s = game.state;
  const viewer = game.viewer;
  el.opponents.innerHTML = s.players
    .filter((p) => p.id !== viewer)
    .map((p) => seatMarkup(s, p, false))
    .join('');
  el.me.innerHTML = viewer == null ? '' : seatMarkup(s, s.players[viewer], true);
}

/** Zeichnet eine offene Karte – oder den leeren Platz – in ein Stapel-Feld. */
function paintPileCard(node, card, className) {
  node.className = `${className} card ${card ? 'card--up' : 'card--empty'}`;
  node.removeAttribute('style');
  node.innerHTML = card ? cardFaceHTML(card) : '';
  if (!card) return;
  const art = artFor(card.value);
  node.style.setProperty('--hue', hueFor(card.value));
  if (art) {
    node.classList.add('card--art');
    node.style.setProperty('--art', `url('${art}')`);
  }
}

/** Kleinste Kartenbreite für Gegner – darunter trifft man sie nicht mehr. */
const MIN_CARD = 34;

/**
 * Verkleinert die Karten der Gegner, bis alle auf den Bildschirm passen.
 *
 * Ab drei Gegnern bricht die Reihe um, und die letzte Hand läge sonst
 * unterhalb des sichtbaren Bereichs: Man sähe weder ihre Züge noch käme
 * man ohne Scrollen an ihre Karten. Läuft nach dem Zeichnen des ganzen
 * Tisches, weil der Platz auch von der Fußzeile abhängt.
 */
function fitOpponents() {
  const box = el.opponents;
  const tooTall = () => box.scrollHeight > box.clientHeight + 1;
  box.style.removeProperty('--card-w');
  if (!tooTall()) return;
  const card = box.querySelector('.card');
  if (!card) return;
  for (let w = Math.floor(card.offsetWidth) - 3; w >= MIN_CARD; w -= 3) {
    box.style.setProperty('--card-w', `${w}px`);
    if (!tooTall()) return;
  }
  box.style.setProperty('--card-w', `${MIN_CARD}px`);
}

/** Passt trotzdem nicht alles hin, wenigstens den zeigen, um den es geht. */
function scrollToSeat(playerId) {
  const seat = el.opponents.querySelector(`[data-owner="${playerId}"]`)?.closest('.seat');
  if (!seat) return;
  const box = el.opponents.getBoundingClientRect();
  const r = seat.getBoundingClientRect();
  if (r.top < box.top) el.opponents.scrollTop += r.top - box.top;
  else if (r.bottom > box.bottom) el.opponents.scrollTop += r.bottom - box.bottom;
}

function renderCenter() {
  const s = game.state;
  const { pile, deckLeft, drawn } = tableau();
  el.table.classList.toggle('is-recap', Boolean(recap));
  el.table.classList.toggle('is-look', tableau().marks.some((m) => m.kind === MARK.LOOK));
  el.deckCount.textContent = deckLeft;

  paintPileCard(el.discardCard, game.card(pile.at(-1)), 'pile-card');
  // Solange eine Karte zur Ablage fliegt, ist die oberste noch versteckt.
  // Darunter liegt dann die vorige statt eines Lochs.
  paintPileCard(el.discardUnder, game.card(pile.at(-2)), 'pile-card pile-under');

  const canDraw = s.phase === PHASE.TURN && !recap;
  el.deckPile.disabled = !canDraw || s.deck.length === 0;
  el.deckPile.classList.toggle('is-active', canDraw && s.deck.length > 0);
  el.discardPile.disabled = !canDraw || !s.discard.length;
  el.discardPile.classList.toggle('is-active', canDraw && s.discard.length > 0);

  el.drawnArea.innerHTML = '';
  if (recap) {
    if (drawn) {
      el.drawnArea.innerHTML = cardMarkup(game.card(drawn.card) ?? HIDDEN, {
        faceUp: drawn.card != null,
      });
    }
  } else if (s.drawn != null) {
    const card = game.card(s.drawn);
    const fromDeck = s.drawnFrom === 'deck';
    const wrap = document.createElement('div');
    wrap.className = 'hold-wrap';
    wrap.innerHTML = cardMarkup(card, {
      faceUp: !fromDeck,
      classes: fromDeck ? ['card--peekable'] : [],
    });
    const caption = document.createElement('p');
    caption.className = 'drawn-caption';
    caption.textContent = fromDeck
      ? settings().holdToReveal
        ? 'Gezogen – halten zum Ansehen'
        : 'Gezogen – antippen zum Ansehen'
      : 'Aus der Ablage';
    el.drawnArea.append(wrap, caption);

    if (fromDeck) attachCardReveal(wrap.firstElementChild, card, wrap);
  }
}

/** Macht eine verdeckte Karte im Tisch-Bereich per Halten sichtbar. */
function attachCardReveal(node, card, ringHost) {
  const ring = makeTimerRing();
  (ringHost || node).append(ring.el);
  const art = artFor(card.value);
  const detach = attachReveal(node, {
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
  detachers.push(detach);
}

function describe() {
  const s = game.state;
  const name = s.players[s.current]?.name ?? '';
  // Was gerade geht, entscheidet die Engine – nicht die Oberfläche.
  const allowed = legalActions(s, viewerOf(s));

  switch (s.phase) {
    case PHASE.PEEK: {
      const me = s.peek.order[s.peek.index];
      const left = game.rules.initialPeeks - s.peek.taken.length;
      return {
        prompt: `<b>${esc(s.players[me].name)}</b>, sieh dir ${left} deiner Karten an.`,
        buttons: [],
      };
    }
    case PHASE.TURN:
      return {
        prompt: s.cabo
          ? `<b>${esc(name)}</b> – letzter Zug vor der Abrechnung.`
          : `<b>${esc(name)}</b> ist am Zug.`,
        buttons: [
          { label: 'Karte ziehen', kind: 'primary', run: () => game.drawFromDeck() },
          {
            label: 'Ablage nehmen',
            run: () => game.takeDiscard(),
            disabled: !allowed.includes('takeDiscard'),
          },
          {
            label: 'Cabo rufen',
            kind: 'danger',
            run: () => confirmCabo(),
            disabled: !allowed.includes('callCabo'),
          },
        ],
      };
    case PHASE.DRAWN: {
      if (s.drawnFrom !== 'deck') {
        return {
          prompt: 'Tippe auf die Karte, die du dafür abgibst.',
          buttons: allowed.includes('startMultiDiscard')
            ? [{ label: 'Mehrere gleiche ablegen', run: () => game.startMultiDiscard() }]
            : [],
        };
      }
      const buttons = [];
      if (allowed.includes('startMultiDiscard')) {
        buttons.push({ label: 'Mehrere gleiche ablegen', run: () => game.startMultiDiscard() });
      }
      buttons.push({ label: 'Abwerfen', run: () => game.discardDrawn() });
      return {
        prompt: 'Tippe auf eine deiner Karten, um zu tauschen – oder wirf die gezogene Karte ab.',
        buttons,
      };
    }
    case PHASE.MULTI: {
      const n = s.multi.slots.length;
      return {
        prompt:
          n < 2
            ? 'Wähle mindestens zwei eigene Karten, von denen du glaubst, dass sie denselben Wert haben. Aufgedeckt wird erst bei der Ansage – dann für alle.'
            : `<b>${n} Karten</b> gewählt. Sind sie gleich, kommt die ${
                s.drawnFrom === 'discard' ? 'Karte aus der Ablage' : 'gezogene Karte'
              } auf <b>Platz ${
                landingSlot(s.multi.slots) + 1
              }</b>. Wenn nicht, ist der Zug verloren.`,
        buttons: [
          {
            label: 'Ansagen und aufdecken',
            kind: 'primary',
            run: () => game.confirmMultiDiscard(),
            disabled: !allowed.includes('confirmMultiDiscard'),
          },
          { label: 'Abbrechen', run: () => game.cancelMultiDiscard() },
        ],
      };
    }
    case PHASE.POWER: {
      const p = s.power;
      const skip = { label: 'Kraft verfallen lassen', run: () => game.skipPower() };
      if (p.type === POWER.PEEK) {
        return { prompt: 'Peek: Tippe auf eine deiner eigenen Karten.', buttons: [skip] };
      }
      if (p.type === POWER.SPY) {
        return { prompt: 'Spy: Tippe auf die Karte eines Mitspielers.', buttons: [skip] };
      }
      return {
        prompt:
          p.step === 'own'
            ? 'Swap: Wähle zuerst eine deiner eigenen Karten.'
            : 'Swap: Wähle jetzt die Karte eines Mitspielers.',
        buttons: [skip],
      };
    }
    default:
      return { prompt: '', buttons: [] };
  }
}

function renderActions() {
  const { prompt, buttons } = recap ? describeRecap() : describe();
  renderRecapHead();
  el.prompt.innerHTML = prompt;
  el.buttons.innerHTML = '';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (b.kind ? ` btn--${b.kind}` : '');
    btn.textContent = b.label;
    btn.disabled = Boolean(b.disabled);
    btn.addEventListener('click', () => guard(b.run));
    el.buttons.append(btn);
  }
}

// ---------------------------------------------------------- Übergabesperre

function renderGate() {
  const s = game.state;
  const open = s.phase === PHASE.HANDOFF;
  el.gate.classList.toggle('hidden', !open);
  if (!open) {
    lastGateKey = '';
    return;
  }
  const player = s.players[s.handoff.to];
  const key = `${s.round}-${s.handoff.to}-${s.handoff.resume}-${s.current}-${s.peek?.index ?? ''}`;
  if (key !== lastGateKey) {
    lastGateKey = key;
    pinBuffer = '';
    el.pinError.textContent = '';
  }
  el.gateName.textContent = player.name;
  el.gateTask.textContent =
    s.handoff.resume === 'peek'
      ? `Sieh dir ${game.rules.initialPeeks} deiner Karten an.`
      : 'Du bist am Zug.';

  const needsPin = game.rules.usePins && Boolean(player.pin);
  el.gatePin.classList.toggle('hidden', !needsPin);
  el.gateOk.textContent = needsPin ? 'Entsperren' : 'Bereit';
  renderPinDots();
}

function renderPinDots() {
  el.pinDots.innerHTML = Array.from({ length: 4 })
    .map((_, i) => `<span class="pin-dot ${i < pinBuffer.length ? 'is-set' : ''}"></span>`)
    .join('');
}

function buildPinPad() {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  el.pinPad.innerHTML = keys
    .map((k) => (k === '' ? '<span></span>' : `<button type="button" data-key="${k}">${k}</button>`))
    .join('');
}

function onPinKey(key) {
  el.pinError.textContent = '';
  if (key === '⌫') pinBuffer = pinBuffer.slice(0, -1);
  else if (pinBuffer.length < 4) pinBuffer += key;
  renderPinDots();
  if (pinBuffer.length === 4) submitGate();
}

function submitGate() {
  const result = game.confirmHandoff(pinBuffer);
  if (!result.ok) {
    el.pinError.textContent = result.error;
    pinBuffer = '';
    renderPinDots();
  }
}

// -------------------------------------------------------------- Aufdecken

function renderReveal() {
  const s = game.state;
  const open = s.phase === PHASE.REVEAL;
  el.reveal.classList.toggle('hidden', !open);
  if (!open) return;

  const r = s.reveal;
  el.revealTitle.textContent = r.title;
  el.revealNote.textContent = r.note || '';
  el.revealNote.classList.toggle('hidden', !r.note);
  el.revealCards.innerHTML = '';
  el.revealCards.classList.toggle('is-many', r.cards.length > 1);
  el.revealCards.style.setProperty('--n', r.cards.length);
  revealSeen = r.isPublic;

  for (const entry of r.cards) {
    const card = game.card(entry.cardId);
    const wrap = document.createElement('div');
    wrap.className = 'hold-wrap';
    wrap.innerHTML = cardMarkup(card, {
      faceUp: r.isPublic,
      classes: r.isPublic ? [] : ['card--peekable'],
    });
    el.revealCards.append(wrap);
    if (!r.isPublic) {
      attachCardReveal(wrap.firstElementChild, card, wrap);
      wrap.firstElementChild.addEventListener('pointerdown', () => {
        revealSeen = true;
        el.revealOk.disabled = false;
      });
    }
  }

  renderLanding(s);

  el.revealHint.textContent = r.isPublic
    ? 'Offen für alle – zeig das Tablet kurz in die Runde.'
    : settings().holdToReveal
      ? 'Halte den Finger auf die Karte. Loslassen versteckt sie sofort.'
      : 'Tippe auf die Karte. Sie verschwindet automatisch wieder.';
  el.revealOk.disabled = !revealSeen;
}

/**
 * Nach einer richtigen Ansage: die eigene Reihe, wie sie gleich aussieht.
 *
 * Direkt nach „Weiter“ kommt der Sperrbildschirm – wer abgelegt hat, sähe
 * den Tisch also erst eine Runde später wieder. Deshalb steht hier, wo die
 * gezogene Karte landet. Gezeigt werden nur Rückseiten: Auf diesen
 * Bildschirm schauen alle.
 */
function renderLanding(s) {
  const show = Boolean(s.multi?.hit);
  el.revealHand.classList.toggle('hidden', !show);
  el.revealHand.innerHTML = '';
  if (!show) return;

  const target = landingSlot(s.multi.slots);
  el.revealHand.innerHTML = s.players[s.current].hand
    .map((id, slot) => {
      const isNew = slot === target;
      const filled = isNew || (id != null && !s.multi.slots.includes(slot));
      const state = isNew ? 'neu' : filled ? '' : 'leer';
      return `<div class="landing${isNew ? ' is-new' : ''}">
          <div class="card ${filled ? 'card--down' : 'card--empty'}"></div>
          <span>Platz ${slot + 1}${state ? `<b>${state}</b>` : ''}</span>
        </div>`;
    })
    .join('');
}

// ---------------------------------------------------------------- Dialoge

export function showModal({ title, body, actions = [], closable = true }) {
  el.modalTitle.textContent = title;
  el.modalBody.innerHTML = body;
  el.modalActions.innerHTML = '';
  for (const a of actions) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (a.kind ? ` btn--${a.kind}` : '');
    btn.textContent = a.label;
    btn.addEventListener('click', () => {
      if (a.close !== false) closeModal();
      a.run?.();
    });
    el.modalActions.append(btn);
  }
  el.modalClose.classList.toggle('hidden', !closable);
  el.modal.classList.remove('hidden');
}

export function closeModal() {
  el.modal.classList.add('hidden');
}

function confirmCabo() {
  showModal({
    title: 'Cabo rufen?',
    body: '<p>Alle anderen bekommen noch genau einen Zug, danach wird aufgedeckt. Liegst du nicht am niedrigsten, kostet das Strafpunkte. Bei Gleichstand gewinnst du.</p>',
    actions: [
      { label: 'Abbrechen' },
      { label: 'Cabo!', kind: 'danger', run: () => guard(() => game.callCabo()) },
    ],
  });
}

function handMarkup(hand) {
  return `<div class="result-hand">${hand
    .map((id) => cardMarkup(id == null ? null : game.card(id), { faceUp: true }))
    .join('')}</div>`;
}

function roundResultBody() {
  const s = game.state;
  const r = s.roundResult;
  const zeroed = s.players.filter((p) => r.points[p.id] === 0).map((p) => p.name);

  let banner = '';
  if (r.moon != null) {
    banner = `<div class="banner">Shoot the Moon! <b>${esc(
      s.players[r.moon].name,
    )}</b> hatte zwei Zwölfen und beide Dreizehnen – 0 Punkte, alle anderen bekommen 50.</div>`;
  } else if (r.caller == null) {
    banner = `<div class="banner">${
      r.reason === 'deckEmpty' ? 'Der Nachziehstapel war leer. ' : ''
    }Ohne Cabo-Ruf bekommt die niedrigste Summe 0 Punkte: <b>${esc(zeroed.join(', '))}</b>.</div>`;
  } else if (r.callerOk && r.winners.length > 1) {
    const caller = esc(s.players[r.caller].name);
    const others = r.winners.filter((id) => id !== r.caller).map((id) => s.players[id].name);
    banner = `<div class="banner">Gleichstand: <b>${caller}</b> und <b>${esc(
      others.join(', '),
    )}</b> haben je ${r.sums[r.caller]}. Dann gewinnt, wer Cabo gerufen hat – 0 Punkte für <b>${caller}</b>, alle anderen zählen ihre Summe.</div>`;
  } else if (r.callerOk) {
    banner = `<div class="banner"><b>${esc(
      s.players[r.caller].name,
    )}</b> lag am niedrigsten – der Ruf sitzt, 0 Punkte.</div>`;
  } else {
    banner = `<div class="banner is-bad"><b>${esc(s.players[r.caller].name)}</b> hat sich verrufen: ${
      r.sums[r.caller]
    } + ${game.rules.caboPenalty} Strafpunkte. Die 0 geht an <b>${esc(zeroed.join(', '))}</b>.</div>`;
  }

  const rows = s.players
    .map((p) => {
      const cls = r.points[p.id] === 0 ? ' class="is-winner"' : '';
      const reset = r.resets.includes(p.id)
        ? ' <span class="muted">(Punktlandung → halbiert)</span>'
        : '';
      return `<tr${cls}>
        <td>${esc(p.name)}${r.caller === p.id ? ' <span class="muted">· Cabo</span>' : ''}</td>
        <td>${handMarkup(r.hands[p.id])}</td>
        <td>${r.sums[p.id]}</td>
        <td>+${r.points[p.id]}</td>
        <td><b>${r.after[p.id]}</b>${reset}</td>
      </tr>`;
    })
    .join('');

  return `${banner}
    <table class="result-table">
      <thead><tr><th>Spieler</th><th>Blatt</th><th>Summe</th><th>Punkte</th><th>Gesamt</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function gameEndBody() {
  const standings = game.standings();
  const best = standings[0].score;
  const rows = standings
    .map(
      (p, i) =>
        `<tr${p.score === best ? ' class="is-winner"' : ''}><td>${i + 1}.</td><td>${esc(
          p.name,
        )}</td><td><b>${p.score}</b></td></tr>`,
    )
    .join('');
  const champions = standings.filter((p) => p.score === best).map((p) => p.name);
  return `<div class="banner">${
    champions.length > 1 ? 'Gleichstand an der Spitze: ' : 'Gewonnen hat '
  }<b>${esc(champions.join(', '))}</b> mit ${best} Punkten.</div>
    <table class="result-table result-table--standings"><tbody>${rows}</tbody></table>`;
}

function renderEndScreens() {
  const s = game.state;
  if (s.phase === PHASE.ROUND_END) {
    showModal({
      title: `Runde ${s.round} – Abrechnung`,
      body: roundResultBody(),
      closable: false,
      actions: [
        {
          label: s.gameOver ? 'Endstand ansehen' : 'Nächste Runde',
          kind: 'primary',
          run: () => guard(() => game.nextRound()),
        },
      ],
    });
  } else if (s.phase === PHASE.GAME_END) {
    showModal({
      title: 'Spielende',
      body: gameEndBody(),
      closable: false,
      actions: [
        { label: 'Zur Einrichtung', run: () => hooks.onExit?.() },
        { label: 'Nochmal spielen', kind: 'primary', run: () => hooks.onRestart?.() },
      ],
    });
  }
}

// ------------------------------------------------------------ Debug-Knopf

function renderDebugButton() {
  el.debugBtn.classList.toggle('hidden', !game?.rules.debugState);
}

/**
 * Ein Tipp auf den Käfer legt den Zustand in die Zwischenablage. Auf den
 * Bildschirm kommt er nur, wenn das Kopieren scheitert – sonst stünden
 * am Tisch plötzlich alle Karten offen da.
 */
async function onDebugClick() {
  if (!game) return;
  const { ok, text } = await copyDebugState(game);
  if (ok) {
    toast('Debug-Zustand kopiert 🪲');
    return;
  }
  showModal({
    title: 'Debug-Zustand 🪲',
    body:
      '<p class="muted">Das Kopieren hat nicht geklappt. Text markieren und von Hand kopieren – ' +
      'Achtung, alle Karten stehen darin im Klartext.</p>' +
      `<textarea class="debug-text" readonly>${esc(text)}</textarea>`,
    actions: [{ label: 'Schließen', kind: 'primary' }],
  });
  el.modalBody.querySelector('.debug-text')?.select();
}

// ------------------------------------------------------------ Animationen

/**
 * Baut die fliegende Kopie einer Karte.
 *
 * Nur die Oberfläche weiß, wie eine Karte aussieht – die Flugebene bekommt
 * deshalb hier ein fertiges Element und muss nichts über Werte, Farben
 * oder Bilder wissen.
 */
function ghostFor(scene) {
  const card = scene.card == null ? null : game?.card(scene.card);
  const holder = document.createElement('div');
  // Ohne Karte fliegt eine Rückseite: Der Rückblick nennt verdeckt
  // reisende Karten absichtlich nicht.
  holder.innerHTML = cardMarkup(card ?? HIDDEN, {
    faceUp: scene.faceUp && Boolean(card),
    classes: ['card--ghost'],
  });
  return holder.firstElementChild;
}

/** Sitzordnung für Flüge zu einer Hand, die nicht auf diesem Gerät liegt. */
function seatFor() {
  return game ? { state: game.state, viewer: game.viewer } : null;
}

/**
 * Übersetzt die neuen Verlaufseinträge in Bewegungen.
 *
 * Läuft nach dem Zeichnen, weil die Zielkarten erst dann an ihrem Platz
 * stehen und sich messen lassen. Während die Übergabesperre oben liegt,
 * wartet die Warteschlange: Ein Zug soll dem *nächsten* Spieler gezeigt
 * werden – er ist derjenige, der wissen muss, was gerade passiert ist.
 */
function runAnimations() {
  const s = game.state;
  flight.applyMasks();

  const entries = newEntries(s, lastSeq);
  lastSeq = latestSeq(s);
  if (entries.length) flight.enqueue(scenesForAll(entries));

  flight.setPaused(s.phase === PHASE.HANDOFF);
  flight.pump();
}

// -------------------------------------------------------------- Rückblick

/** Eine Karte, von der nur feststeht, dass sie da liegt. */
const HIDDEN = Object.freeze({});

/**
 * Was gerade auf dem Tisch zu zeichnen ist.
 *
 * Normalerweise der Spielzustand; während des Rückblicks der nachgestellte
 * Tisch aus recap.js. Alles, was Hände, Stapel und Ablage zeichnet, fragt
 * hier und nicht den Zustand – sonst stünde im Rückblick schon da, was
 * erst drei Schritte später passiert.
 */
function tableau() {
  const s = game.state;
  if (recap) {
    const step = recap.steps[recap.step];
    const { board, marks } = step.beats[recap.beat];
    return { ...board, marks, turn: step.actor };
  }
  const over = s.phase === PHASE.ROUND_END || s.phase === PHASE.GAME_END;
  return {
    hands: s.players.map((p) => p.hand.map((id) => id != null)),
    pile: s.discard,
    deckLeft: s.deck.length,
    drawn: null,
    open: {},
    marks: [],
    cabo: s.cabo?.caller ?? null,
    turn: over ? null : s.current,
  };
}

/** Schritte des Rückblicks für den, der gerade dran ist. */
function recapSteps() {
  const s = game.state;
  return s.phase === PHASE.TURN ? recapFor(s, s.current, game.rules.recap ?? RECAP.ALL) : [];
}

function startRecap() {
  const steps = recapSteps();
  if (!steps.length) return false;
  clearTimeout(recap?.timer);
  recap = { steps, step: 0, beat: 0, timer: 0 };
  // Der Rückblick zeigt auch den letzten Zug; was die Übergabesperre
  // davon aufgehoben hat, liefe sonst doppelt.
  flight.reset();
  lastSeq = latestSeq(game.state);
  return true;
}

function stopRecap() {
  if (!recap) return;
  clearTimeout(recap.timer);
  recap = null;
  flight.reset();
}

/** Zeigt das aktuelle Standbild und lässt die Karten dorthin fliegen. */
function playBeat() {
  const step = recap.steps[recap.step];
  const beat = step.beats[recap.beat];
  renderTable();
  for (const m of beat.marks) scrollToSeat(m.owner);
  scrollToSeat(step.actor);
  flight.setPaused(false);
  flight.applyMasks();
  flight.enqueue(beat.scenes);
  flight.pump();
  clearTimeout(recap.timer);
  recap.timer = setTimeout(nextBeat, beat.ms);
}

function nextBeat() {
  if (!recap) return;
  if (recap.beat + 1 < recap.steps[recap.step].beats.length) {
    recap.beat += 1;
    playBeat();
  } else {
    nextStep();
  }
}

/** Zum nächsten Schritt – von selbst oder weil jemand auf den Tisch tippt. */
function nextStep() {
  if (!recap) return;
  flight.reset();
  if (recap.step + 1 >= recap.steps.length) {
    stopRecap();
    render();
    return;
  }
  recap.step += 1;
  recap.beat = 0;
  playBeat();
}

function describeRecap() {
  const step = recap.steps[recap.step];
  const who = game.state.players[step.actor]?.name ?? '';
  return {
    prompt: `<b>${esc(who)}</b> ${esc(step.text)}`,
    buttons: [
      {
        label: 'Überspringen',
        run: () => {
          stopRecap();
          render();
        },
      },
    ],
  };
}

/** Kopfzeile: im Rückblick der Fortschritt, danach der Knopf zum Wiederholen. */
function renderRecapHead() {
  el.recapHead.innerHTML = '';
  const steps = recap ? recap.steps : recapSteps();
  el.recapHead.classList.toggle('hidden', !steps.length);
  el.recapHead.classList.toggle('is-you', Boolean(recap?.steps[recap.step].concernsYou));
  if (!steps.length) return;

  if (recap) {
    // Beim ersten Zug der Runde gibt es noch keinen eigenen davor.
    const s = game.state;
    const played = s.log.some(
      (e) => e.round === s.round && e.type === 'turnEnd' && e.actor === s.current,
    );
    const since = played ? 'Seit deinem letzten Zug' : 'Seit Rundenbeginn';
    el.recapHead.textContent = `${since} · ${recap.step + 1} von ${steps.length}`;
    return;
  }
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'recap-again';
  again.textContent = '↺ Rückblick noch einmal zeigen';
  again.addEventListener('click', () => {
    if (startRecap()) playBeat();
  });
  el.recapHead.append(again);
}

// ----------------------------------------------------------------- Gesamt

/** Der Teil des Bildschirms, den auch der Rückblick bespielt. */
function renderTable() {
  for (const d of detachers) d();
  detachers = [];
  renderHud();
  renderSeats();
  renderCenter();
  renderActions();
  fitOpponents();
}

export function render() {
  const s = game.state;

  // Der Rückblick beginnt mit dem Entsperren: Vorher schaut noch der
  // vorige Spieler zu, danach will der neue seinen Zug planen.
  const unlocked = lastPhase === PHASE.HANDOFF && s.phase === PHASE.TURN;
  lastPhase = s.phase;
  if (recap && (s.phase !== PHASE.TURN || game.rules.recap === RECAP.OFF)) stopRecap();
  const starting = unlocked && startRecap();

  renderTable();
  renderGate();
  renderReveal();
  renderDebugButton();

  const modalPhase = s.phase === PHASE.ROUND_END || s.phase === PHASE.GAME_END;
  if (modalPhase) renderEndScreens();
  else if (!el.modal.classList.contains('hidden') && el.modalClose.classList.contains('hidden')) {
    closeModal();
  }

  if (starting) {
    playBeat();
  } else if (recap) {
    // Neu gezeichnet, während er läuft – etwa nach einer Einstellung im Menü.
    flight.applyMasks();
  } else {
    attachMemoryPeeks();
    runAnimations();
  }
  hooks.onChange?.(s);
}

function attachMemoryPeeks() {
  if (game.state.phase !== PHASE.TURN) return;
  for (const node of el.me.querySelectorAll('.card--peekable[data-peek]')) {
    attachCardReveal(node, game.card(node.dataset.peek), node.parentElement);
  }
}

// ------------------------------------------------------------- Verdrahtung

let wired = false;

function wire() {
  if (wired) return;
  wired = true;

  const tableClick = (e) => {
    const target = e.target.closest('.card--target');
    if (!target) return;
    guard(() => game.selectCard(Number(target.dataset.owner), Number(target.dataset.slot)));
  };
  // Im Rückblick heißt Tippen auf den Tisch „weiter“. Auf pointerup, weil
  // die Stapel dann gesperrt sind und gesperrte Knöpfe keinen Klick melden.
  // Endet der Rückblick mit genau diesem Tipp, sind sie wieder frei, bevor
  // der Klick eintrifft – der würde dann ungewollt eine Karte ziehen.
  // Deshalb gehört eine im Rückblick begonnene Berührung ganz ihm.
  let recapTap = false;
  el.table.addEventListener('pointerdown', () => (recapTap = Boolean(recap)), true);
  el.table.addEventListener('pointerup', () => recapTap && nextStep());
  el.table.addEventListener(
    'click',
    (e) => {
      if (!recapTap) return;
      recapTap = false;
      e.stopPropagation();
    },
    true,
  );
  el.opponents.addEventListener('click', tableClick);
  el.me.addEventListener('click', tableClick);

  el.deckPile.addEventListener('click', () => guard(() => game.drawFromDeck()));
  el.discardPile.addEventListener('click', () => guard(() => game.takeDiscard()));

  window.addEventListener('resize', () => game && fitOpponents());

  buildPinPad();
  el.pinPad.addEventListener('click', (e) => {
    const key = e.target.dataset?.key;
    if (key) onPinKey(key);
  });
  el.gateOk.addEventListener('click', () => {
    if (game.rules.usePins && game.state.players[game.state.handoff.to].pin && pinBuffer.length < 4) {
      el.pinError.textContent = 'Bitte PIN eingeben.';
      return;
    }
    submitGate();
  });

  el.revealOk.addEventListener('click', () => guard(() => game.ackReveal()));
  el.modalClose.addEventListener('click', closeModal);
  el.debugBtn.addEventListener('click', onDebugClick);
  $('btn-menu').addEventListener('click', () => hooks.onMenu?.());
}

export function mount(instance, callbacks = {}) {
  game = instance;
  hooks = callbacks;
  wire();
  // Beim Einsteigen in eine laufende Partie steht der bisherige Verlauf
  // schon da – der soll nicht als Animation nachgeholt werden.
  lastSeq = latestSeq(instance.state);
  lastPhase = instance.state.phase;
  flight.configure({ ghostFor, seatFor });
  flight.setPaused(false);
  el.screenGame.classList.remove('hidden');
  game.on(render);
  render();
}

export function unmount() {
  for (const d of detachers) d();
  detachers = [];
  stopRecap();
  flight.reset();
  el.debugBtn.classList.add('hidden');
  el.screenGame.classList.add('hidden');
  el.gate.classList.add('hidden');
  el.reveal.classList.add('hidden');
  closeModal();
  game = null;
}
