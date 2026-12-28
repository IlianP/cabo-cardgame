/**
 * Tests der gemeinsamen Zeichen-Bausteine: node --test test/*.test.mjs
 *
 * Tisch und Handy malen aus einer Sicht. Geprüft wird, was dabei schiefgehen
 * darf und was nicht: Offen liegt nur, was in der Sicht offen ist, antippbar
 * nur, was der Gastgeber dafür freigegeben hat.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { CaboGame, PHASE } from '../js/engine.js';
import { mulberry32 } from '../js/deck.js';
import { playerView, tableView } from '../js/view.js';
import { lastEntry, movesSince, pilesHTML, seatCardsHTML } from '../js/board.js';
import { gameEndHTML, roundResultHTML } from '../js/result.js';
import { cardMarkup, esc } from '../js/cards.js';

// Die einzige Stelle, an der die Bausteine den Browser brauchen: Bildpfade
// werden gegen die Adresse der Seite aufgelöst.
globalThis.document = { baseURI: 'https://cabo.test/' };

function newGame(rules = {}, seed = 7) {
  const players = [{ name: 'Anna' }, { name: 'Bea' }, { name: 'Cem' }];
  return new CaboGame({ players, rules, rng: mulberry32(seed) });
}

/** Startkarten ansehen lassen, bis der erste Zug beginnt. */
function toFirstTurn(game) {
  const s = game.state;
  while (s.phase !== PHASE.TURN) {
    if (s.phase === PHASE.HANDOFF) game.confirmHandoff();
    else if (s.phase === PHASE.REVEAL) game.ackReveal();
    else game.selectCard(s.peek.player ?? s.peek.order[s.peek.index], s.peek.taken.length);
  }
}

function stackDeck(game, id) {
  const s = game.state;
  for (const pile of [s.deck, s.discard, ...s.players.map((p) => p.hand)]) {
    const at = pile.indexOf(id);
    if (at < 0) continue;
    if (pile === s.deck || pile === s.discard) pile.splice(at, 1);
    else pile[at] = s.deck.shift();
  }
  s.deck.push(id);
}

/** Wie oft kommt eine Klasse vor? */
const count = (html, cls) => (html.match(new RegExp(`[" ]${cls}[" ]`, 'g')) ?? []).length;

// ---------------------------------------------------------------- Plätze

test('Eine verdeckte Karte verrät im HTML nichts, auch nicht dem Nachbarn', () => {
  const game = newGame();
  toFirstTurn(game);
  for (const view of [tableView(game.state), playerView(game.state, 0)]) {
    for (const seat of view.players) {
      const html = seatCardsHTML(view, seat);
      assert.equal(count(html, 'card--down'), 4);
      assert.doesNotMatch(html, /card-num|--hue|v\d+-\d+/);
    }
  }
});

test('Antippbar ist genau, was die Sicht freigibt', () => {
  const game = newGame();
  toFirstTurn(game);
  const me = game.state.current;
  stackDeck(game, 'v9-0'); // Spy
  game.drawFromDeck();
  game.discardDrawn();

  const spy = playerView(game.state, me);
  for (const seat of spy.players) {
    assert.equal(count(seatCardsHTML(spy, seat), 'card--target'), seat.mine ? 0 : 4);
  }
  const other = playerView(game.state, (me + 1) % 3);
  for (const seat of other.players) {
    assert.equal(count(seatCardsHTML(other, seat), 'card--target'), 0, 'nur der Spion wählt');
  }
});

test('Die Merkhilfe lässt Bekanntes nachsehen, legt es aber nicht offen hin', () => {
  const game = newGame({ memoryAid: true });
  toFirstTurn(game);
  const view = playerView(game.state, 0);
  const own = seatCardsHTML(view, view.players[0]);
  assert.equal(count(own, 'card--known'), 2);
  assert.equal((own.match(/data-peek="/g) ?? []).length, 2);
  assert.doesNotMatch(own, /card-num/);
  const others = view.players.slice(1).map((seat) => seatCardsHTML(view, seat)).join('');
  assert.doesNotMatch(others, /data-peek|card--known/);
});

test('Der letzte Zug wird dort markiert, wo er passiert ist', () => {
  const game = newGame();
  toFirstTurn(game);
  const me = game.state.current;
  const before = lastEntry(tableView(game.state));
  game.drawFromDeck();
  game.selectCard(me, 2);

  const view = tableView(game.state);
  const move = movesSince(view, before).at(-1);
  assert.match(move.text, /Platz 3/);
  const html = view.players.map((seat) => seatCardsHTML(view, seat, move.marks));
  assert.equal(count(html[me], 'card--mark'), 1);
  assert.equal(count(html[(me + 1) % 3], 'card--mark'), 0);
});

test('Wer neu dazukommt, bekommt nicht die halbe Runde nachgespielt', () => {
  const game = newGame();
  toFirstTurn(game);
  assert.deepEqual(movesSince(tableView(game.state), null), []);
});

// ---------------------------------------------------------------- Stapel

test('Am Tisch sind die Stapel ein Bild, am Handy Knöpfe', () => {
  const game = newGame();
  toFirstTurn(game);
  const me = game.state.current;
  assert.doesNotMatch(pilesHTML(tableView(game.state)), /<button/);

  const mine = pilesHTML(playerView(game.state, me), { can: playerView(game.state, me).you.can });
  assert.equal(count(mine, 'is-active'), 2);
  assert.doesNotMatch(mine, /disabled/);
  const other = pilesHTML(playerView(game.state, (me + 1) % 3), { can: [] });
  assert.equal((other.match(/disabled/g) ?? []).length, 2);
});

// ------------------------------------------------------------ Abrechnung

const card = (id) => ({ value: Number(id.slice(1)) });
const result = (extra) => ({
  moon: null,
  caller: 0,
  callerOk: true,
  winners: [0],
  reason: 'cabo',
  sums: [4, 9],
  points: [0, 9],
  after: [0, 9],
  resets: [],
  hands: [['v4'], ['v9', null]],
  ...extra,
});
const two = [
  { id: 0, name: 'Anna', score: 0 },
  { id: 1, name: 'Bea', score: 9 },
];
const rules = { caboPenalty: 5 };

test('Die Abrechnung begründet, wer die 0 bekommt', () => {
  const show = (extra) => roundResultHTML({ players: two, result: result(extra), rules, card });
  assert.match(show(), /<b>Anna<\/b> lag am niedrigsten/);
  assert.match(show({ winners: [0, 1], sums: [9, 9] }), /Gleichstand: <b>Anna<\/b> und <b>Bea<\/b> haben je 9/);
  assert.match(show({ callerOk: false, points: [14, 0] }), /verrufen: 4 \+ 5 Strafpunkte. Die 0 geht an <b>Bea/);
  assert.match(show({ caller: null, reason: 'deckEmpty' }), /Nachziehstapel war leer/);
  assert.match(show({ moon: 1 }), /Shoot the Moon! <b>Bea/);
  assert.match(show({ resets: [1] }), /Punktlandung/);
});

test('Am Ende gewinnt die niedrigste Punktzahl', () => {
  const html = gameEndHTML([two[1], two[0]]);
  assert.match(html, /Gewonnen hat <b>Anna<\/b> mit 0 Punkten/);
  assert.ok(html.indexOf('Anna</td>') < html.indexOf('Bea</td>'), 'Beste zuerst');
  assert.match(gameEndHTML(two.map((p) => ({ ...p, score: 7 }))), /Gleichstand an der Spitze: <b>Anna, Bea/);
});

test('Namen landen als Text auf der Seite, nie als HTML', () => {
  const nasty = '<img src=x onerror=alert(1)>';
  const players = [{ ...two[0], name: nasty }, two[1]];
  for (const html of [
    roundResultHTML({ players, result: result({ winners: [0, 1], sums: [9, 9] }), rules, card }),
    roundResultHTML({ players, result: result({ callerOk: false, points: [0, 9] }), rules, card }),
    gameEndHTML(players),
  ]) {
    assert.doesNotMatch(html, /<img/);
  }
  assert.equal(esc('"\'&<>'), '&#34;&#39;&#38;&#60;&#62;');
  assert.match(cardMarkup(null), /card--empty/);
});
