/**
 * Die Hand: ein Handy je Spieler.
 *
 * Zeigt die eigenen Karten verdeckt, die Plätze der anderen und was gerade
 * zu tun ist. Fremde Karten *kann* dieses Gerät nicht anzeigen, weil es sie
 * nie bekommen hat (`view.js`). Sichtschutz ist hier keine Frage der
 * Bedienung, sondern eine Eigenschaft der Verbindung.
 *
 * Was antippbar ist, entscheidet nicht das Handy: `view.you.can` und
 * `view.you.selectable` kommen vom Gastgeber, und der prüft jeden Tipp noch
 * einmal.
 */

import { PHASE, landingSlot } from './engine.js';
import { CaboClient } from './client.js';
import { POWER } from './deck.js';
import { HIDDEN, cardMarkup, esc, holdToShow } from './cards.js';
import { closeModal, isPinned, showModal, toast } from './dialog.js';
import { gameEndHTML, roundResultHTML } from './result.js';
import { lastEntry, movesSince, pilesHTML, seatCardsHTML } from './board.js';
import { LINE } from './room.js';
import { CLOSE } from './room-protocol.js';
import { keepAwake } from './awake.js';

const $ = (id) => document.getElementById(id);

const STORE = 'cabo.hand.v1';
const SHOW_MOVE = 2600;

let client = null;
let line = null;
let hooks = {};
let where = ''; // Raum-Code, für „merken, wo ich saß“
let seat = null; // mein Platz, sobald gewählt
let wantSeat = null; // Platz aus einem früheren Besuch, noch nicht bestätigt
let detachers = []; // Halten-zum-Ansehen auf dem Tisch …
let revealDetachers = []; // … und im Aufdeck-Fenster
let revealSeen = false;
let revealKey = '';
let seen = null;
let move = null;
let moveTimer = 0;
let wasMine = false;
let endKey = '';
let drawn = null; // {version, round} der zuletzt gezeichneten Sicht

// ------------------------------------------------------------- Merken

/**
 * Wer sein Handy sperrt und die Seite neu lädt, soll nicht noch einmal
 * gefragt werden, wer er ist. Gemerkt wird je Raum, auf diesem Gerät.
 */
function remember() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ code: where, seat, id: line.id }));
  } catch {
    /* privater Modus: dann fragt die Seite eben noch einmal */
  }
}

export function rememberedHand(code) {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
    return saved?.code === code ? saved : null;
  } catch {
    return null;
  }
}

function forget() {
  try {
    localStorage.removeItem(STORE);
  } catch {
    /* nicht schlimm */
  }
}

// ------------------------------------------------------------- Verbinden

/**
 * @param {object} options
 * @param {object} options.line   Transport zum Tisch
 * @param {string} options.code   Raum-Code
 * @param {number|null} [options.seat]  Platz vom letzten Mal
 * @param {(screen: string) => void} options.show
 * @param {() => void} options.onExit
 */
export function openHand({ line: transport, code, seat: before = null, show, onExit }) {
  line = transport;
  where = code;
  hooks = { show, onExit };
  seat = null;
  wantSeat = before;
  seen = null;
  move = null;
  wasMine = false;
  endKey = '';
  drawn = null;

  client = new CaboClient(line, {
    onView: (view) => {
      if (client.audience == null) return;
      hooks.show('screen-hand');
      render(view);
    },
    onLobby: chooseSeat,
    onError: toast,
    onGone: leaveSeat,
  });

  show('screen-seat');
  $('seat-list').innerHTML = '';
  $('seat-hint').textContent = 'Suche den Tisch …';

  if (line.onStatus) line.onStatus(onLine);
  else checkIn(); // Fenster im selben Browser: keine Leitung, die abreißen könnte
}

export function closeHand() {
  clearTimeout(moveTimer);
  putAway();
  client?.close();
  client = null;
  line = null;
  keepAwake(false);
  closeModal();
  $('line').classList.add('hidden');
}

/** Alle Karten zudecken und die Flächen loslassen. */
function putAway() {
  for (const d of [...detachers, ...revealDetachers]) d();
  detachers = [];
  revealDetachers = [];
  revealKey = '';
  drawn = null;
  $('reveal').classList.add('hidden');
}

export function wakeHand() {
  if (line?.wake) line.wake();
  else client?.resync();
}

/** Beim Tisch melden: am eigenen Platz, sonst nach den Plätzen fragen. */
function checkIn() {
  if (seat != null) client.join(seat);
  else client.lobby();
}

function onLine({ state, reason, hostHere }) {
  // Auch nach einem Neuladen des Tisches: Er kennt uns dann nicht mehr.
  if (state === LINE.OPEN && hostHere) checkIn();
  if (state === LINE.OVER) return lineOver(reason);

  const node = $('line');
  const text =
    state === LINE.OPENING
      ? ''
      : state === LINE.LOST
        ? 'Verbindung unterbrochen – neuer Versuch läuft …'
        : hostHere
          ? ''
          : 'Der Tisch ist gerade nicht erreichbar. Ist das Tablet wach?';
  node.textContent = text;
  node.classList.toggle('hidden', !text);
}

const OVER_TEXT = {
  [CLOSE.UNKNOWN]: 'Diesen Raum gibt es nicht mehr. Scanne den Code auf dem Tablet noch einmal.',
  [CLOSE.ENDED]: 'Der Raum ist geschlossen. Scanne den Code auf dem Tablet noch einmal.',
  [CLOSE.FULL]: 'Der Raum ist voll.',
  [CLOSE.REPLACED]: 'Dieses Handy ist in einem anderen Tab verbunden. Spiel dort weiter.',
};

function lineOver(reason) {
  if (reason !== CLOSE.REPLACED) forget();
  leaveFor(OVER_TEXT[reason] ?? 'Die Verbindung zum Tisch ist beendet.');
}

/** Vom Tisch aus abgemeldet. */
function leaveSeat(why) {
  if (why === 'ended') {
    forget();
    leaveFor('Der Tisch hat die Partie beendet. Danke fürs Mitspielen!');
    return;
  }
  seat = null;
  wantSeat = null;
  forget();
  putAway();
  keepAwake(false);
  closeModal();
  hooks.show('screen-seat');
  toast('Dein Platz wurde an einem anderen Handy übernommen.');
  client.lobby();
}

function leaveFor(message) {
  const { onExit } = hooks;
  closeHand();
  onExit?.(message);
}

// -------------------------------------------------------------- Platzwahl

function chooseSeat(players) {
  // Beim letzten Mal schon hier gesessen und der Platz ist frei: weiter geht's.
  const before = players.find((p) => p.id === wantSeat);
  wantSeat = null;
  if (before && (!before.taken || before.yours)) return sit(before.id);

  $('seat-list').innerHTML = players
    .map(
      (p) => `<button type="button" class="btn btn--big seat-choice" data-seat="${p.id}" ${
        p.taken ? 'data-taken="1"' : ''
      }>${esc(p.name)}${p.taken ? ' <span class="muted small">(schon da)</span>' : ''}</button>`,
    )
    .join('');
  $('seat-hint').textContent = players.some((p) => p.taken)
    ? 'Neues Handy? Tippe deinen Namen an, auch wenn „schon da“ dabeisteht.'
    : 'Tippe deinen Namen an.';
}

export function sit(id) {
  seat = id;
  client.join(id);
  remember();
}

// --------------------------------------------------------------- Zeichnen

function render(view) {
  renderOthers(view);
  // Derselbe Stand noch einmal: Jemand hat nur sein Handy entsperrt oder
  // weggelegt. Neu zu zeichnen würde eine Karte zudecken, die gerade unter
  // dem Finger liegt.
  if (drawn?.version === view.version && drawn.round === view.round) return;
  drawn = { version: view.version, round: view.round };

  const fresh = movesSince(view, seen);
  seen = lastEntry(view);
  if (fresh.length) showMove(fresh.at(-1));

  for (const d of detachers) d();
  detachers = [];

  renderHead(view);
  if (fresh.length) renderOthers(view); // jetzt mit den Markierungen des Zugs
  $('h-piles').innerHTML = pilesHTML(view, { can: view.you.can });
  renderOwn(view);
  renderActions(view);
  renderReveal(view);
  renderEnd(view);
  announceTurn(view);
}

const isOver = (view) => view.phase === PHASE.ROUND_END || view.phase === PHASE.GAME_END;
const settings = () => client.view.rules;

function renderHead(view) {
  const me = view.players[view.you.id];
  const called = me.id === view.cabo?.caller ? '<span class="tag">Cabo</span> ' : '';
  $('h-who').textContent = me.name;
  $('h-scores').innerHTML = `${called}Runde ${view.round} · <b>${me.score}</b> Punkte`;
}

/** Die anderen: klein, aber antippbar, wenn Spy oder Swap es verlangt. */
function renderOthers(view) {
  $('h-others').innerHTML = view.players
    .filter((p) => !p.mine)
    .map((p) => {
      const cls = ['mini-seat'];
      if (!isOver(view) && p.id === view.current && view.phase !== PHASE.PEEK) cls.push('is-turn');
      const tag =
        p.id === view.cabo?.caller
          ? '<span class="tag">Cabo</span>'
          : p.connected === false
            ? '<span class="tag tag--quiet">schläft</span>'
            : '';
      return `<div class="${cls.join(' ')}">
          <span class="mini-name"><span class="who">${esc(p.name)}</span> <span class="seat-score">${p.score}</span> ${tag}</span>
          <span class="seat-hand">${seatCardsHTML(view, p, move?.marks)}</span>
        </div>`;
    })
    .join('');
}

function renderOwn(view) {
  const me = view.players[view.you.id];
  $('h-cards').innerHTML = seatCardsHTML(view, me, move?.marks);
  for (const node of $('h-cards').querySelectorAll('[data-peek]')) {
    detachers.push(holdToShow(node, view.cards[node.dataset.peek], { settings }));
  }

  // Die gezogene Karte: aus der Ablage liegt sie offen, vom Stapel verdeckt.
  const box = $('h-drawn');
  const id = view.turn.mine ? view.turn.drawn : null;
  box.classList.toggle('hidden', id == null);
  box.innerHTML = '';
  if (id == null) return;
  const card = view.cards[id];
  const open = view.turn.drawnFrom === 'discard';
  const wrap = document.createElement('div');
  wrap.className = 'hold-wrap';
  wrap.innerHTML = cardMarkup(card, { faceUp: open, classes: open ? [] : ['card--peekable'] });
  const caption = document.createElement('p');
  caption.className = 'drawn-caption';
  caption.textContent = open
    ? 'Aus der Ablage'
    : settings().holdToReveal
      ? 'Gezogen – halten zum Ansehen'
      : 'Gezogen – antippen zum Ansehen';
  box.append(wrap, caption);
  if (!open) {
    detachers.push(holdToShow(wrap.firstElementChild, card, { settings, ringHost: wrap }));
  }
}

/** Was gerade zu tun ist – oder auf wen gewartet wird. */
function describe(view) {
  const { can } = view.you;
  const act = (action) => () => client.act(action);
  const current = esc(view.players[view.current]?.name);

  if (view.phase === PHASE.PEEK) {
    if (can.includes('selectCard')) {
      const n = view.peek.remaining;
      return { prompt: `Sieh dir <b>${n === 1 ? 'noch eine Karte' : `${n} deiner Karten`}</b> an.` };
    }
    return { prompt: `<b>${esc(view.players[view.peek.player]?.name)}</b> sieht sich die Startkarten an.` };
  }
  if (isOver(view)) return { prompt: 'Runde vorbei.' };
  if (!view.turn.mine) {
    return {
      prompt: view.cabo ? `<b>${current}</b> hat den letzten Zug.` : `<b>${current}</b> ist am Zug.`,
    };
  }

  switch (view.phase) {
    case PHASE.TURN:
      return {
        prompt: view.cabo ? '<b>Dein letzter Zug</b> vor der Abrechnung.' : '<b>Du bist dran.</b>',
        buttons: [
          { label: 'Karte ziehen', kind: 'primary', run: act('drawFromDeck') },
          { label: 'Ablage nehmen', run: act('takeDiscard'), disabled: !can.includes('takeDiscard') },
          { label: 'Cabo rufen', kind: 'danger', run: confirmCabo, disabled: !can.includes('callCabo') },
        ],
      };
    case PHASE.DRAWN: {
      const several = can.includes('startMultiDiscard')
        ? [{ label: 'Mehrere gleiche ablegen', run: act('startMultiDiscard') }]
        : [];
      if (view.turn.drawnFrom === 'discard') {
        return { prompt: 'Tippe auf die Karte, die du dafür abgibst.', buttons: several };
      }
      return {
        prompt: 'Tippe auf eine deiner Karten, um zu tauschen – oder wirf die gezogene ab.',
        buttons: [...several, { label: 'Abwerfen', run: act('discardDrawn') }],
      };
    }
    case PHASE.MULTI: {
      const { slots } = view.multi;
      return {
        prompt:
          slots.length < 2
            ? 'Wähle mindestens zwei eigene Karten mit demselben Wert. Aufgedeckt wird erst bei der Ansage – dann für alle.'
            : `<b>${slots.length} Karten</b> gewählt. Sind sie gleich, kommt die neue auf <b>Platz ${
                landingSlot(slots) + 1
              }</b>. Wenn nicht, ist der Zug verloren.`,
        buttons: [
          {
            label: 'Ansagen und aufdecken',
            kind: 'primary',
            run: act('confirmMultiDiscard'),
            disabled: !can.includes('confirmMultiDiscard'),
          },
          { label: 'Abbrechen', run: act('cancelMultiDiscard') },
        ],
      };
    }
    case PHASE.POWER: {
      const text = {
        [POWER.PEEK]: 'Peek: Tippe auf eine deiner eigenen Karten.',
        [POWER.SPY]: 'Spy: Tippe auf die Karte eines Mitspielers.',
        [POWER.SWAP]:
          view.power.step === 'own'
            ? 'Swap: Wähle zuerst eine deiner eigenen Karten.'
            : 'Swap: Wähle jetzt die Karte eines Mitspielers.',
      }[view.power.type];
      return { prompt: text, buttons: [{ label: 'Kraft verfallen lassen', run: act('skipPower') }] };
    }
    default:
      return { prompt: '' };
  }
}

function renderActions(view) {
  const { prompt, buttons = [] } = describe(view);
  $('h-last').textContent = move?.text ?? '';
  $('h-prompt').innerHTML = prompt;
  const box = $('h-buttons');
  box.innerHTML = '';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn' + (b.kind ? ` btn--${b.kind}` : '');
    btn.textContent = b.label;
    btn.disabled = Boolean(b.disabled);
    btn.addEventListener('click', b.run);
    box.append(btn);
  }
}

function confirmCabo() {
  showModal({
    title: 'Cabo rufen?',
    body: '<p>Alle anderen bekommen noch genau einen Zug, danach wird aufgedeckt. Liegst du nicht am niedrigsten, kostet das Strafpunkte. Bei Gleichstand gewinnst du.</p>',
    actions: [
      { label: 'Abbrechen' },
      { label: 'Cabo!', kind: 'danger', run: () => client.act('callCabo') },
    ],
  });
}

function showMove(entry) {
  move = entry;
  clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    move = null;
    // Nur die Markierungen wegnehmen. Neu zeichnen würde eine Karte
    // zudecken, die gerade unter dem Finger liegt.
    for (const n of document.querySelectorAll('#screen-hand .card--mark')) {
      n.classList.remove('card--mark', 'card--mark-mine', 'card--mark-look', 'card--mark-swap', 'card--mark-place');
    }
    $('h-last').textContent = '';
  }, SHOW_MOVE);
}

/** Kurz vibrieren und wach bleiben, wenn man dran ist – sonst Akku schonen. */
function announceTurn(view) {
  const mine = view.you.can.length > 0 && !isOver(view);
  if (mine && !wasMine) navigator.vibrate?.(60);
  wasMine = mine;
  $('screen-hand').classList.toggle('is-mine', mine);
  keepAwake(mine);
}

// ------------------------------------------------- Aufdecken und Abrechnen

function renderReveal(view) {
  const r = view.reveal;
  const open = view.phase === PHASE.REVEAL && r?.forMe;
  $('reveal').classList.toggle('hidden', !open);
  if (!open) {
    for (const d of revealDetachers) d();
    revealDetachers = [];
    revealKey = '';
    return;
  }
  // Dieselbe Aufdeckung noch einmal: stehen lassen, was unter dem Finger liegt.
  const key = `${view.round}-${lastEntry(view)}`;
  if (key === revealKey) return;
  revealKey = key;
  revealSeen = r.isPublic;
  for (const d of revealDetachers) d();
  revealDetachers = [];

  $('reveal-title').textContent = r.title;
  $('reveal-note').textContent = r.note ?? '';
  const box = $('reveal-cards');
  box.classList.toggle('is-many', r.cards.length > 2);
  box.style.setProperty('--n', r.cards.length);
  box.innerHTML = '';
  for (const entry of r.cards) {
    const card = view.cards[entry.cardId] ?? HIDDEN;
    const wrap = document.createElement('div');
    wrap.className = 'hold-wrap';
    wrap.innerHTML = cardMarkup(card, {
      faceUp: r.isPublic,
      classes: r.isPublic ? [] : ['card--peekable'],
    });
    box.append(wrap);
    if (r.isPublic) continue;
    const node = wrap.firstElementChild;
    revealDetachers.push(holdToShow(node, card, { settings, ringHost: wrap }));
    node.addEventListener('pointerdown', () => {
      revealSeen = true;
      $('reveal-ok').disabled = false;
    });
  }
  $('reveal-hint').textContent = r.isPublic
    ? 'Offen für alle.'
    : settings().holdToReveal
      ? 'Halte den Finger auf die Karte. Loslassen versteckt sie sofort.'
      : 'Tippe auf die Karte. Sie verschwindet automatisch wieder.';
  $('reveal-ok').disabled = !revealSeen;
}

export function ackHand() {
  if (revealSeen) client?.act('ackReveal');
}

function renderEnd(view) {
  if (!isOver(view)) {
    endKey = '';
    if (isPinned()) closeModal();
    return;
  }
  const key = `${view.round}-${view.phase}`;
  if (key === endKey) return;
  endKey = key;
  const over = view.phase === PHASE.GAME_END;
  showModal({
    title: over ? 'Spielende' : `Runde ${view.round} – Abrechnung`,
    body: over
      ? `${gameEndHTML(view.players)}<p class="muted">Weiter geht es am Tablet.</p>`
      : roundResultHTML({
          players: view.players,
          result: view.roundResult,
          rules: view.rules,
          card: (id) => view.cards[id],
        }),
    closable: false,
    actions: over
      ? []
      : [
          {
            label: view.gameOver ? 'Endstand ansehen' : 'Nächste Runde',
            kind: 'primary',
            close: false,
            run: () => client.act('nextRound'),
          },
        ],
  });
}

// ---------------------------------------------------------------- Eingaben

/** Tippen auf Karten und Stapel – einmal verdrahtet, die Flächen wechseln. */
export function wireHand() {
  const pick = (event) => {
    const target = event.target.closest('.card--target');
    if (target) client?.act('selectCard', Number(target.dataset.owner), Number(target.dataset.slot));
  };
  $('h-others').addEventListener('click', pick);
  $('h-cards').addEventListener('click', pick);
  $('h-piles').addEventListener('click', (event) => {
    const pile = event.target.closest('[data-action]');
    if (pile && !pile.disabled) client?.act(pile.dataset.action);
  });
  $('seat-list').addEventListener('click', (event) => {
    const choice = event.target.closest('[data-seat]');
    if (choice) sit(Number(choice.dataset.seat));
  });
}
