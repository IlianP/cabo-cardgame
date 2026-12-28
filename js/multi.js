/**
 * Einstieg in das Spiel mit mehreren Geräten.
 *
 *   multi.html              am Tablet: Tisch eröffnen oder fortsetzen
 *   multi.html#r=K7PM4X     am Handy: gleich in diesen Raum – das steht im QR-Code
 *
 * Diese Datei entscheidet nur, welche Rolle das Gerät bekommt und woran es
 * hängt. Was dann auf dem Bildschirm steht, machen `table.js` und `hand.js`.
 */

import { CaboGame } from './engine.js';
import { DEFAULT_RULES } from './rules.js';
import { BroadcastChannelTransport } from './transport.js';
import { LINE, RoomTransport, findService, openRoom } from './room.js';
import { formatCode, normalizeCode } from './room-protocol.js';
import { esc } from './cards.js';
import { closeModal, showModal, toast } from './dialog.js';
import {
  ackTable,
  closeTable,
  forgetTable,
  openTable,
  savedTable,
  showCode,
  showTableMenu,
  startAnyway,
  wakeTable,
} from './table.js';
import { ackHand, closeHand, openHand, rememberedHand, wakeHand, wireHand } from './hand.js';

const $ = (id) => document.getElementById(id);

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 6;
const STORE = 'cabo.multi.v1';
const STORE_SETTINGS = 'cabo.settings.v2'; // Regeln und Namen aus dem Ein-Gerät-Modus

/**
 * Wo es einen Raum-Dienst gibt. Kommt die Seite von Cloudflare, steckt er
 * unter derselben Adresse; die zweite braucht nur, wer sie von GitHub Pages
 * lädt. Zieht der Dienst um, ist das die eine Stelle dafür.
 */
const SERVICES = [location.origin, 'https://cabo.ilianos1.workers.dev'];

/** Ohne Dienst: alle Fenster dieses Browsers treffen sich unter diesem Namen. */
const LOCAL_ROOM = 'tisch';

let seats = [{ name: '' }, { name: '' }, { name: '' }];
let rules = { ...DEFAULT_RULES };
let role = null; // 'table' | 'hand' | null
let service = findService(SERVICES);

function show(screen) {
  for (const id of ['screen-role', 'screen-seat', 'screen-table', 'screen-hand']) {
    $(id).classList.toggle('hidden', id !== screen);
  }
}

// ----------------------------------------------------------- Einrichtung

function read(key) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null; // kaputt oder gesperrt: dann eben Voreinstellungen
  }
}

/** Namen von hier, sonst aus dem Ein-Gerät-Modus. Regeln immer von dort. */
function loadSetup() {
  const single = read(STORE_SETTINGS);
  const names = [read(STORE)?.seats, single?.seats].find((s) => s?.length >= MIN_PLAYERS);
  if (names) seats = names.slice(0, MAX_PLAYERS).map(({ name }) => ({ name: String(name ?? '') }));
  // Eine PIN sichert die Übergabe – und die gibt es hier nicht.
  rules = { ...DEFAULT_RULES, ...single?.rules, usePins: false };
}

function saveSeats() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ seats }));
  } catch {
    /* privater Modus */
  }
}

function renderPlayerList() {
  $('player-list').innerHTML = seats
    .map(
      (seat, i) => `<div class="player-row">
        <span class="seat-no">${i + 1}</span>
        <input type="text" data-name="${i}" value="${esc(seat.name)}" aria-label="Name von Spieler ${i + 1}"
               placeholder="Spieler ${i + 1}" maxlength="14" autocomplete="off">
      </div>`,
    )
    .join('');
  $('btn-add-player').disabled = seats.length >= MAX_PLAYERS;
  $('btn-remove-player').disabled = seats.length <= MIN_PLAYERS;
}

function renderRole() {
  renderPlayerList();
  $('rules-line').textContent =
    `Regeln wie im Spiel auf einem Gerät: Mehrfach-Ablage ${rules.multiDiscard ? 'an' : 'aus'}, ` +
    `${rules.caboPenalty} Strafpunkte, Ende über ${rules.targetScore}.`;

  const saved = savedTable();
  $('resume-box').classList.toggle('hidden', !saved);
  if (saved) {
    $('resume-info').textContent = `Runde ${saved.state.round} · ${saved.state.players
      .map((p) => `${p.name} ${p.score}`)
      .join(' · ')}`;
  }
}

/** Zurück zum Anfang, auf Wunsch mit einer Erklärung, warum. */
function home(message = '') {
  role = null;
  history.replaceState(null, '', location.pathname + location.search);
  $('notice').textContent = message;
  $('notice').classList.toggle('hidden', !message);
  renderRole();
  show('screen-role');
}

// ------------------------------------------------------------------ Tisch

const joinLink = (code) => new URL(`multi.html#r=${code}`, location.href).href;

/** Auf den ersten Bescheid einer Leitung warten: offen, abgerissen oder vorbei. */
function firstNews(line) {
  return new Promise((resolve) => {
    let off = null;
    let done = false;
    off = line.onStatus(({ state }) => {
      if (state === LINE.OPENING || done) return;
      done = true;
      off?.();
      resolve(state);
    });
    if (done) off();
  });
}

const hostLine = (at, { code, key }) =>
  new RoomTransport({ service: at, code, hello: { hello: 'host', key } });

/** Knopf sperren, solange etwas unterwegs ist – sonst entstehen zwei Räume. */
async function busy(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    await work();
  } catch (err) {
    toast(err.message || 'Das hat nicht geklappt.');
  } finally {
    button.disabled = false;
  }
}

async function startTable() {
  const at = await service;
  if (!at) return offerLocal(() => runTable(newGame(), localRoom()));
  const { code, key } = await openRoom(at);
  runTable(newGame(), { code, key, link: joinLink(code), line: hostLine(at, { code, key }) });
}

function newGame() {
  const players = seats.map((s, i) => ({ name: s.name.trim() || `Spieler ${i + 1}` }));
  saveSeats();
  return new CaboGame({ players, rules: { ...rules } });
}

const localRoom = () => ({ link: null, line: new BroadcastChannelTransport(LOCAL_ROOM, 'host') });

function runTable(game, room, resumed = false) {
  role = 'table';
  closeModal();
  show('screen-table');
  openTable({ game, room, resumed, onExit: () => home() });
}

/**
 * Weiterspielen, wo es aufgehört hat – am besten im selben Raum, dann merken
 * die Handys nur eine kurze Pause. Gibt es ihn nicht mehr, kommt ein neuer,
 * und der Warteraum zeigt den neuen Code.
 */
async function resumeTable() {
  const saved = savedTable();
  if (!saved) return renderRole();
  const game = CaboGame.fromJSON(saved.state);
  const at = await service;
  if (!at) return offerLocal(() => runTable(game, localRoom(), saved.started));

  if (saved.code && saved.key) {
    const line = hostLine(at, saved);
    if ((await firstNews(line)) !== LINE.OVER) {
      const { code, key } = saved;
      return runTable(game, { code, key, link: joinLink(code), line }, saved.started);
    }
    line.close();
  }
  const { code, key } = await openRoom(at);
  runTable(game, { code, key, link: joinLink(code), line: hostLine(at, { code, key }) });
  toast('Neuer Raum: Bitte alle noch einmal scannen.');
}

/** Kein Dienst erreichbar. Sagen, was trotzdem geht – und was nicht. */
function offerLocal(run) {
  showModal({
    title: 'Keine Verbindung',
    body: `<p>Der Dienst, der Tablet und Handys verbindet, ist gerade nicht erreichbar. Ohne ihn
      können andere Geräte nicht mitspielen.</p>
      <p>Prüfe das Internet und versuche es noch einmal – oder spiel auf einem Gerät, das geht
      immer ohne Netz.</p>
      <p class="muted">Zum Ausprobieren: Tisch und Hände lassen sich auch in mehreren Fenstern
      dieses Browsers öffnen.</p>`,
    actions: [
      { label: 'Nur dieser Browser', run },
      { label: 'Auf einem Gerät', run: () => location.assign('index.html') },
      { label: 'Nochmal versuchen', kind: 'primary', run: retry },
    ],
  });
}

function retry() {
  service = findService(SERVICES);
  toast('Suche den Raum-Dienst …');
  service.then((at) => toast(at ? 'Gefunden. Jetzt geht es.' : 'Immer noch keine Verbindung.'));
}

// ------------------------------------------------------------------- Hand

const newDeviceId = () =>
  `handy-${[...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;

async function joinRoom(code) {
  role = 'hand';
  $('notice').classList.add('hidden');
  $('seat-room').textContent = `Raum ${formatCode(code)}`;
  $('seat-list').innerHTML = '';
  $('seat-hint').textContent = 'Verbinde …';
  show('screen-seat');

  const at = await service;
  if (role !== 'hand') return; // inzwischen zurückgegangen
  if (!at) {
    service = findService(SERVICES);
    return home('Keine Verbindung zum Raum-Dienst. Ist das Handy online? Scanne den Code dann noch einmal.');
  }
  const before = rememberedHand(code);
  openHand({
    line: new RoomTransport({
      service: at,
      code,
      hello: { hello: 'device', id: before?.id ?? newDeviceId() },
    }),
    code,
    seat: before?.seat ?? null,
    show,
    onExit: home,
  });
}

/** Hand in einem weiteren Fenster desselben Browsers. */
function joinLocal() {
  role = 'hand';
  $('seat-room').textContent = 'Fenster in diesem Browser';
  openHand({
    line: new BroadcastChannelTransport(LOCAL_ROOM, newDeviceId()),
    code: 'lokal',
    show,
    onExit: home,
  });
  setTimeout(() => {
    if (role === 'hand' && !$('seat-list').children.length && !$('screen-seat').classList.contains('hidden')) {
      closeHand();
      home('Kein Tisch gefunden. Eröffne ihn zuerst in einem anderen Fenster dieses Browsers.');
    }
  }, 1500);
}

// ------------------------------------------------------------------ Start

function init() {
  loadSetup();
  wireHand();

  $('player-list').addEventListener('input', (event) => {
    const { name } = event.target.dataset;
    if (name == null) return;
    seats[Number(name)].name = event.target.value;
    saveSeats();
  });
  $('btn-add-player').addEventListener('click', () => {
    if (seats.length >= MAX_PLAYERS) return;
    seats.push({ name: '' });
    saveSeats();
    renderPlayerList();
  });
  $('btn-remove-player').addEventListener('click', () => {
    if (seats.length <= MIN_PLAYERS) return;
    seats.pop();
    saveSeats();
    renderPlayerList();
  });

  $('btn-be-table').addEventListener('click', (e) => busy(e.currentTarget, startTable));
  $('btn-resume').addEventListener('click', (e) => busy(e.currentTarget, resumeTable));
  $('btn-discard-save').addEventListener('click', () => {
    forgetTable();
    renderRole();
  });
  $('join-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const code = normalizeCode($('code').value);
    if (!code) return toast('Ein Code hat sechs Zeichen, zum Beispiel K7P M4X.');
    location.hash = `r=${code}`; // führt über `hashchange` in den Raum
  });
  $('btn-local-hand').addEventListener('click', joinLocal);
  $('btn-seat-back').addEventListener('click', () => {
    closeHand();
    home();
  });

  $('btn-lobby-go').addEventListener('click', startAnyway);
  $('btn-code').addEventListener('click', showCode);
  $('btn-table-menu').addEventListener('click', showTableMenu);
  $('reveal-ok').addEventListener('click', () => (role === 'table' ? ackTable() : ackHand()));
  $('modal-close').addEventListener('click', closeModal);

  // Ein aufgewachtes Handy soll nicht erst auf eine Frist warten.
  const wake = () => {
    if (document.visibilityState !== 'visible') return;
    if (role === 'table') wakeTable();
    else if (role === 'hand') wakeHand();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', wake);

  // Wer am Handy noch einmal scannt, landet mit neuem Anker auf derselben Seite.
  const follow = () => {
    const code = normalizeCode(new URLSearchParams(location.hash.slice(1)).get('r'));
    if (!code) return false;
    if (role === 'table') closeTable();
    if (role === 'hand') closeHand();
    joinRoom(code);
    return true;
  };
  window.addEventListener('hashchange', follow);

  renderRole();
  if (!follow()) show('screen-role');
  service.then((at) => $('no-service').classList.toggle('hidden', Boolean(at)));
}

init();
