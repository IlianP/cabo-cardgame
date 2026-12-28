/**
 * Der Tisch: das Gerät in der Mitte.
 *
 * Er hält die Partie (`host.js`) und zeigt sie zugleich. Gezeichnet wird
 * trotzdem nur aus der Sicht, die jeder im Raum haben darf: Der Bildschirm
 * hängt über eine Direktverbindung am Gastgeber wie jedes Handy auch und
 * greift nie in den Spielzustand.
 *
 * Damit eine Partie das Neuladen übersteht, liegt sie nach jedem Zug im
 * Browser dieses Geräts – samt Raum-Code und Schlüssel, damit die Handys am
 * selben Raum bleiben können.
 */

import { CaboGame, PHASE } from './engine.js';
import { CaboHost } from './host.js';
import { CaboClient } from './client.js';
import { loopback } from './transport.js';
import { TABLE } from './view.js';
import { HIDDEN, cardMarkup, esc } from './cards.js';
import { closeModal, isPinned, showModal, toast } from './dialog.js';
import { gameEndHTML, roundResultHTML } from './result.js';
import { lastEntry, movesSince, pilesHTML, seatCardsHTML } from './board.js';
import { LINE } from './room.js';
import { formatCode } from './room-protocol.js';
import { qrSvg } from './qr.js';
import { keepAwake } from './awake.js';

const $ = (id) => document.getElementById(id);

const STORE = 'cabo.table.v1';
const KEEP_FOR = 24 * 60 * 60 * 1000; // so lange lebt auch ein Raum höchstens
const SHOW_MOVE = 2600; // so lange bleiben die Plätze des letzten Zugs markiert

let host = null;
let client = null;
let room = null; // {code, key, link, line} – ohne Dienst nur {link: null}
let hooks = {};
let started = false; // Warteraum verlassen? Danach kommt er nie von selbst zurück.
let seen = null; // letzter gezeigter Verlaufseintrag
let move = null; // der letzte Zug, solange er markiert ist
let moveTimer = 0;
let endKey = ''; // welcher Abschluss gerade als Dialog offen liegt

// -------------------------------------------------------------- Aufbewahren

function save() {
  try {
    const state = host.game.state;
    if (state.phase === PHASE.GAME_END) return localStorage.removeItem(STORE);
    const { code = null, key = null } = room;
    localStorage.setItem(STORE, JSON.stringify({ code, key, started, at: Date.now(), state }));
  } catch {
    /* privater Modus oder voll – dann übersteht die Partie kein Neuladen */
  }
}

/** Eine angefangene Partie auf diesem Gerät, oder null. */
export function savedTable() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (!saved?.state?.players || Date.now() - saved.at > KEEP_FOR) return null;
    return saved;
  } catch {
    return null;
  }
}

export function forgetTable() {
  try {
    localStorage.removeItem(STORE);
  } catch {
    /* nicht schlimm */
  }
}

// ----------------------------------------------------------------- Aufbau

/**
 * @param {object} options
 * @param {CaboGame} options.game
 * @param {{code:string, key:string, link:string, line:object}|{line:object, link:null}} options.room
 *   `line` ist der Transport zu den Handys, `link` die Adresse zum Beitreten.
 * @param {boolean} [options.resumed]  ging schon los, kein Warteraum mehr
 * @param {() => void} options.onExit
 */
export function openTable({ game, room: where, resumed = false, onExit }) {
  room = where;
  hooks = { onExit };
  started = resumed;
  seen = null;
  move = null;
  endKey = '';

  const local = loopback('tisch-gerät');
  host = new CaboHost(game, {
    transports: [room.line, local.host],
    ownDevices: true,
    onChange: save,
  });
  client = new CaboClient(local.device, { onView: render, onError: toast });
  client.join(TABLE);
  save();

  room.line.onStatus?.(renderLine);
  renderCode();
  keepAwake(true);
}

export function closeTable() {
  clearTimeout(moveTimer);
  client?.close();
  host?.close();
  host = null;
  client = null;
  room = null;
  keepAwake(false);
  closeModal();
  $('reveal').classList.add('hidden');
  $('line').classList.add('hidden');
}

/** Aufgewacht oder wieder online – siehe `RoomTransport.wake()`. */
export function wakeTable() {
  room?.line.wake?.();
}

// ---------------------------------------------------------------- Zeichnen

function render(view) {
  const fresh = movesSince(view, seen);
  seen = lastEntry(view);
  if (fresh.length) showMove(fresh.at(-1));

  if (!started && !view.waitingFor?.length) {
    started = true; // alle da: los geht's, und dabei bleibt es
    save();
  }
  renderHead(view);
  $('t-lobby').classList.toggle('hidden', started);
  $('t-board').classList.toggle('hidden', !started);
  $('btn-code').classList.toggle('hidden', !started || !room.link); // im Warteraum steht er ja da
  if (started) renderBoard(view, fresh);
  else renderLobby(view);
  renderReveal(view);
  renderEnd(view);
}

function renderHead(view) {
  $('t-round').textContent = `Runde ${view.round}`;
}

const isOver = (view) => view.phase === PHASE.ROUND_END || view.phase === PHASE.GAME_END;

/** Warteraum: zeigt, auf wen noch gewartet wird, statt so zu tun, als liefe es. */
function renderLobby(view) {
  $('t-lobby-seats').innerHTML = view.players
    .map(
      (p) => `<div class="lobby-seat ${p.connected ? 'is-here' : ''}">
        <span class="lobby-dot" aria-hidden="true"></span>
        <span>${esc(p.name)}</span>
        <span class="muted">${p.connected ? 'bereit' : 'fehlt noch'}</span>
      </div>`,
    )
    .join('');
  // Anfangen darf man auch unvollständig – wer fehlt, kommt einfach dazu.
  $('btn-lobby-go').classList.toggle('hidden', !view.players.some((p) => p.connected));
}

function renderBoard(view, fresh) {
  const seats = $('t-seats');
  // Aus Zahl der Plätze und Karten rechnet das Stylesheet aus, wie groß eine
  // Karte werden darf, ohne dass etwas aus dem Bild rutscht.
  seats.dataset.players = view.players.length;
  seats.style.setProperty('--slots', Math.max(...view.players.map((p) => p.slots.length)));
  seats.innerHTML = view.players
    .map((p) => {
      const cls = ['seat'];
      const active = !isOver(view) && p.id === actor(view);
      if (active) cls.push('is-turn');
      if (p.id === view.cabo?.caller) cls.push('is-cabo');
      const tags = [
        p.id === view.cabo?.caller ? '<span class="tag">Cabo</span>' : '',
        p.connected === false ? '<span class="tag tag--quiet">schläft</span>' : '',
      ].join('');
      return `<div class="${cls.join(' ')}">
          <div class="seat-name"><span class="who">${esc(p.name)}</span> <span class="seat-score">${p.score}</span> ${tags}</div>
          <div class="seat-hand">${seatCardsHTML(view, p, move?.marks)}</div>
        </div>`;
    })
    .join('');
  const landed = fresh.some((e) => LANDS.has(e.type));
  $('t-piles').innerHTML = pilesHTML(view, { fresh: landed });
  $('t-prompt').innerHTML = prompt(view);
  $('t-last').textContent = move?.text ?? view.log.at(-1)?.text ?? '';
}

/** Bei diesen Zügen kommt eine Karte offen auf die Ablage. */
const LANDS = new Set(['swapDrawn', 'discardDrawn', 'multiResolve']);

/** Wer gerade etwas zu tun hat – beim Ansehen der Startkarten nicht `current`. */
function actor(view) {
  if (view.phase === PHASE.PEEK) return view.peek.player;
  if (view.phase === PHASE.REVEAL && view.peek) return view.peek.player;
  return view.current;
}

function prompt(view) {
  const who = view.players[actor(view)];
  const name = `<b>${esc(who?.name)}</b>`;
  if (!isOver(view) && who?.connected === false) {
    return `${name} ist dran – das Handy schläft. Bitte entsperren.`;
  }
  switch (view.phase) {
    case PHASE.PEEK:
      return `${name} sieht sich die Startkarten an.`;
    case PHASE.REVEAL:
      return view.reveal.isPublic ? esc(view.reveal.title) : `${name} sieht sich eine Karte an.`;
    case PHASE.DRAWN:
      return view.turn.drawnFrom === 'discard'
        ? `${name} nimmt die Ablage und wählt, was dafür geht.`
        : `${name} hat gezogen und überlegt.`;
    case PHASE.MULTI:
      return `${name} will mehrere gleiche Karten ablegen.`;
    case PHASE.POWER:
      return `${name} nutzt <b>${esc(view.power.name)}</b>.`;
    case PHASE.ROUND_END:
      return 'Runde vorbei.';
    case PHASE.GAME_END:
      return 'Spiel vorbei.';
    default:
      return view.cabo ? `${name} hat den letzten Zug vor der Abrechnung.` : `${name} ist am Zug.`;
  }
}

/** Den letzten Zug einen Moment lang an den Plätzen zeigen. */
function showMove(entry) {
  move = entry;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    move = null;
    if (client?.view && started) renderBoard(client.view, []);
  }, SHOW_MOVE);
}

// ------------------------------------------------- Aufdecken und Abrechnen

/** Nur öffentliche Aufdeckungen – die privaten sieht der Tisch gar nicht. */
function renderReveal(view) {
  const r = view.reveal;
  const open = view.phase === PHASE.REVEAL && r?.isPublic;
  $('reveal').classList.toggle('hidden', !open);
  if (!open) return;
  $('reveal-title').textContent = r.title;
  $('reveal-note').textContent = r.note ?? '';
  const box = $('reveal-cards');
  box.classList.toggle('is-many', r.cards.length > 2);
  box.style.setProperty('--n', r.cards.length);
  box.innerHTML = r.cards
    .map((c) => cardMarkup(view.cards[c.cardId] ?? HIDDEN, { faceUp: Boolean(view.cards[c.cardId]) }))
    .join('');
  $('reveal-hint').textContent = 'Offen für alle. Weiter geht es hier oder an jedem Handy.';
  $('reveal-ok').disabled = false;
}

export function ackTable() {
  client?.act('ackReveal');
}

/**
 * Abrechnung als Dialog. Er bleibt stehen, bis jemand weitergeht – am Tisch
 * oder an einem Handy –, und wird nicht bei jeder neuen Sicht neu gebaut:
 * Sonst spränge er zurück nach oben, während alle noch rechnen.
 */
function renderEnd(view) {
  if (!isOver(view)) {
    endKey = '';
    if (isPinned()) closeModal();
    return;
  }
  const key = `${view.round}-${view.phase}`;
  if (key === endKey) return;
  endKey = key;

  if (view.phase === PHASE.ROUND_END) {
    showModal({
      title: `Runde ${view.round} – Abrechnung`,
      body: roundResultHTML({
        players: view.players,
        result: view.roundResult,
        rules: view.rules,
        card: (id) => view.cards[id],
      }),
      closable: false,
      actions: [
        {
          label: view.gameOver ? 'Endstand ansehen' : 'Nächste Runde',
          kind: 'primary',
          close: false, // schließt, sobald die neue Sicht da ist
          run: () => client.act('nextRound'),
        },
      ],
    });
    return;
  }
  showModal({
    title: 'Spielende',
    body: gameEndHTML(view.players),
    closable: false,
    actions: [
      { label: 'Tisch schließen', run: leave },
      { label: 'Nochmal spielen', kind: 'primary', close: false, run: playAgain },
    ],
  });
}

/** Gleiche Runde, neue Partie: Niemand muss noch einmal scannen. */
function playAgain() {
  const { players, rules } = host.game.state;
  seen = null;
  move = null;
  host.restart(new CaboGame({ players: players.map(({ name }) => ({ name })), rules }));
}

// ------------------------------------------------------------- Raum und Menü

function renderCode() {
  const online = Boolean(room.link);
  $('t-code').classList.toggle('hidden', !online);
  $('t-qr').classList.toggle('hidden', !online);
  $('t-offline').classList.toggle('hidden', online);
  if (!online) return;
  $('t-qr').innerHTML = qrSvg(room.link, { title: 'Code zum Mitspielen' });
  $('t-code-text').textContent = formatCode(room.code);
  $('t-code-host').textContent = new URL(room.link).host + new URL(room.link).pathname;
}

/** Den Code noch einmal zeigen, etwa für ein anderes Handy. */
export function showCode() {
  if (!room?.link) return;
  showModal({
    title: 'Mitspielen',
    body: `<div class="qr qr--dialog">${qrSvg(room.link, { title: 'Code zum Mitspielen' })}</div>
      <p class="code-line">Raum <b>${formatCode(room.code)}</b></p>
      <p class="muted">Mit der Handykamera scannen und den eigenen Namen antippen. Wer ein anderes
      Handy nimmt, wählt einfach denselben Namen noch einmal.</p>`,
    actions: [{ label: 'Fertig', kind: 'primary' }],
  });
}

export function showTableMenu() {
  showModal({
    title: 'Menü',
    body: '<p>Die Partie ist auf diesem Gerät gespeichert. Du kannst die Seite schließen und später fortsetzen.</p>',
    actions: [
      { label: 'Partie beenden', kind: 'danger', run: confirmEnd },
      { label: 'Weiterspielen', kind: 'primary' },
    ],
  });
}

function confirmEnd() {
  showModal({
    title: 'Partie beenden?',
    body: '<p>Der Spielstand geht verloren, und alle Handys werden abgemeldet.</p>',
    actions: [
      { label: 'Weiterspielen' },
      { label: 'Beenden', kind: 'danger', run: leave },
    ],
  });
}

function leave() {
  host.tell({ type: 'ended' });
  forgetTable();
  closeTable();
  hooks.onExit?.();
}

/** Warteraum überspringen. */
export function startAnyway() {
  started = true;
  save();
  if (client?.view) render(client.view);
}

/** Streifen am oberen Rand, solange die Handys nicht erreichbar sind. */
function renderLine({ state }) {
  const node = $('line');
  const lost = state === LINE.LOST;
  const over = state === LINE.OVER;
  node.classList.toggle('hidden', !lost && !over);
  if (lost) node.textContent = 'Keine Verbindung zum Raum – die Handys warten. Neuer Versuch läuft …';
  if (over) {
    node.textContent =
      'Dieser Raum ist geschlossen oder an einem anderen Bildschirm offen. Lade die Seite neu, um fortzusetzen.';
  }
}
