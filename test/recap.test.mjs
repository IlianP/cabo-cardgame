/**
 * Tests des Rückblicks: node --test test/*.test.mjs
 *
 * Zwei Zusagen zählen:
 *
 *   1. Er verrät nichts. Der Rückblick darf nur enthalten, was am echten
 *      Tisch jeder gesehen hätte.
 *   2. Er stimmt. Nach dem letzten Schritt muss der nachgestellte Tisch
 *      genau der sein, auf dem der Spieler gleich seinen Zug macht.
 *
 * Beide werden an vielen zufällig gespielten Runden geprüft, nicht nur an
 * ausgesuchten Zügen: Ein Leck säße am ehesten in der Kombination, an die
 * niemand gedacht hat.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { CaboGame, PHASE, legalActions, canSelectCard } from '../js/engine.js';
import { mulberry32 } from '../js/deck.js';
import { recapFor, RECAP, MARK } from '../js/recap.js';
import { ANCHOR } from '../js/scenes.js';
import { lookSpot } from '../js/anchors.js';

// ------------------------------------------------------------- Hilfsmittel

function newGame(names = ['Anna', 'Bea', 'Cem'], seed = 7) {
  return new CaboGame({ players: names.map((name) => ({ name })), rng: mulberry32(seed) });
}

/** Bringt die Partie bis zum nächsten eigenen Zug, ohne selbst zu ziehen. */
function untilTurn(game) {
  for (let i = 0; i < 200; i += 1) {
    const s = game.state;
    if (s.phase === PHASE.TURN) return;
    if (s.phase === PHASE.HANDOFF) game.confirmHandoff();
    else if (s.phase === PHASE.PEEK) {
      const me = s.peek.order[s.peek.index];
      game.selectCard(me, [0, 1, 2, 3].find((x) => !s.peek.taken.includes(x)));
    } else if (s.phase === PHASE.REVEAL) game.ackReveal();
    else throw new Error(`unerwartete Phase: ${s.phase}`);
  }
  throw new Error('kein Zug erreicht');
}

/** Legt eine Karte mit diesem Wert oben auf den Nachziehstapel. */
function stack(game, value) {
  const s = game.state;
  const at = s.deck.findIndex((id) => s.cards[id].value === value);
  assert.ok(at >= 0, `keine ${value} im Stapel`);
  s.deck.push(...s.deck.splice(at, 1));
}

const recap = (game, mode) => recapFor(game.state, game.state.current, mode);
const texts = (steps) => steps.map((s) => s.text);

// ------------------------------------------------------------- Einzelfälle

test('zeigt alle Züge der anderen seit dem eigenen, in Reihenfolge', () => {
  const game = newGame();
  untilTurn(game);
  const me = game.state.current;
  for (let i = 0; i < 3; i += 1) {
    stack(game, 3 + i);
    game.drawFromDeck();
    game.discardDrawn();
    untilTurn(game);
  }
  assert.equal(game.state.current, me);

  const steps = recap(game);
  assert.deepEqual(steps.map((s) => s.actor), [(me + 1) % 3, (me + 2) % 3]);
  assert.deepEqual(texts(steps), [
    'zieht vom Stapel und wirft die 4 ab.',
    'zieht vom Stapel und wirft die 5 ab.',
  ]);
});

test('„Letzter“ zeigt nur den Zug direkt davor, „Aus“ gar nichts', () => {
  const game = newGame();
  untilTurn(game);
  for (let i = 0; i < 3; i += 1) {
    stack(game, 3 + i);
    game.drawFromDeck();
    game.discardDrawn();
    untilTurn(game);
  }
  assert.deepEqual(texts(recap(game, RECAP.LAST)), ['zieht vom Stapel und wirft die 5 ab.']);
  assert.deepEqual(recap(game, RECAP.OFF), []);
});

test('wer die Runde eröffnet, bekommt keinen Rückblick', () => {
  const game = newGame();
  untilTurn(game);
  assert.deepEqual(recap(game), []);
});

test('Spy auf die eigene Karte: wer und welcher Platz, aber nicht der Wert', () => {
  const game = newGame(['Anna', 'Bea']);
  untilTurn(game);
  const actor = game.state.current;
  const victim = 1 - actor;
  stack(game, 9);
  game.drawFromDeck();
  game.discardDrawn();
  const spied = game.state.players[victim].hand[2];
  game.selectCard(victim, 2);
  untilTurn(game);

  const step = recap(game).at(-1);
  assert.equal(step.text, 'sieht sich deine Karte auf Platz 3 an.');
  assert.equal(step.concernsYou, true);
  assert.deepEqual(step.beats.at(-1).marks, [{ owner: victim, slot: 2, kind: MARK.LOOK }]);
  assert.ok(!JSON.stringify(step).includes(spied));
});

test('angesehene Karte wandert verdeckt zum Schauenden, ihr Platz ist so lange leer', () => {
  for (const value of [7, 9]) {
    const game = newGame(['Anna', 'Bea']);
    untilTurn(game);
    const actor = game.state.current;
    const owner = value === 7 ? actor : 1 - actor;
    stack(game, value);
    game.drawFromDeck();
    game.discardDrawn();
    game.selectCard(owner, 1);
    untilTurn(game);

    const [away, back] = recap(game).at(-1).beats;
    assert.deepEqual(away.marks, [{ owner, slot: 1, kind: MARK.LOOK, away: true }]);
    assert.deepEqual(back.marks, [{ owner, slot: 1, kind: MARK.LOOK }]);
    assert.equal(away.scenes.length, 1);
    const [scene] = away.scenes;
    assert.deepEqual(scene.from, { kind: ANCHOR.HAND, owner, slot: 1 });
    assert.deepEqual(scene.to, { kind: ANCHOR.SEAT, owner: actor });
    assert.equal(scene.faceUp, false);
    assert.equal(scene.card, null, 'die Karte wird nicht einmal genannt');
    assert.equal(away.ms, scene.duration, 'erst zurücklegen, dann weiter');
    assert.equal(scene.look.own, owner === actor);
  }
});

test('beim Ansehen bleibt die Karte auf dem Bildschirm', () => {
  const screen = { width: 800, height: 600 };
  const card = { left: 700, top: 480, width: 90, height: 130 };
  const seat = { left: 100, top: 0, width: 300, height: 150 };
  // Fremde Karte: an die nächste Kante der Reihe dessen, der schaut.
  assert.deepEqual(lookSpot(card, seat, screen, false), { x: 355, y: 150 });
  // Eigene Karte: von oben nach unten angehoben, von unten nach oben.
  const top = { ...card, left: 100, top: 10 };
  assert.ok(lookSpot(top, seat, screen, true).y > top.top + top.height / 2);
  assert.ok(lookSpot(card, seat, screen, true).y < card.top + card.height / 2);
  for (const [c, own] of [[card, false], [top, true], [card, true]]) {
    const spot = lookSpot(c, seat, screen, own);
    assert.ok(spot.x >= 63 && spot.x <= 737 && spot.y >= 91 && spot.y <= 509);
  }
});

test('Swap lässt beide Karten verdeckt kreuzen und markiert beide Plätze', () => {
  const game = newGame(['Anna', 'Bea']);
  untilTurn(game);
  const actor = game.state.current;
  const victim = 1 - actor;
  stack(game, 11);
  game.drawFromDeck();
  game.discardDrawn();
  game.selectCard(actor, 0);
  game.selectCard(victim, 3);
  untilTurn(game);

  const step = recap(game).at(-1);
  assert.equal(step.text, 'tauscht blind: eigener Platz 1 gegen deinen Platz 4.');
  const beat = step.beats.at(-1);
  assert.equal(beat.marks.length, 2);
  assert.equal(beat.scenes.length, 2);
  for (const scene of beat.scenes) {
    assert.equal(scene.from.kind, ANCHOR.HAND);
    assert.equal(scene.to.kind, ANCHOR.HAND);
    assert.equal(scene.faceUp, false);
    assert.equal(scene.card, null);
  }
});

test('eine verfallene Kraft steht beim Abwurf, nicht als eigener Schritt', () => {
  const game = newGame(['Anna', 'Bea']);
  untilTurn(game);
  stack(game, 7);
  game.drawFromDeck();
  game.discardDrawn();
  game.skipPower();
  untilTurn(game);
  assert.deepEqual(texts(recap(game)), ['zieht vom Stapel und wirft die 7 ab. Peek verfällt.']);
});

test('ein Cabo-Ruf erscheint erst in seinem Schritt am Tisch', () => {
  const game = newGame();
  untilTurn(game);
  game.drawFromDeck();
  game.selectCard(game.state.current, 0);
  untilTurn(game);
  const caller = game.state.current;
  game.callCabo();
  untilTurn(game);

  const steps = recap(game);
  assert.equal(steps[0].beats[0].board.cabo, null);
  assert.equal(steps.at(-1).beats.at(-1).board.cabo, caller);
});

test('ein Spielstand ohne die neuen Felder ergibt keinen Rückblick statt eines falschen', () => {
  const game = newGame(['Anna', 'Bea']);
  untilTurn(game);
  for (let i = 0; i < 2; i += 1) {
    game.drawFromDeck();
    game.selectCard(game.state.current, 0);
    untilTurn(game);
  }
  assert.ok(recap(game).length > 0);
  for (const e of game.state.log) if (e.type === 'turnEnd') delete e.discard;
  assert.deepEqual(recap(game), []);
});

// ------------------------------------------------------- Über viele Runden

/**
 * Spielt zufällig, aber regelkonform, und ruft zu Beginn jedes Zuges
 * `onTurn(game, seen)` auf.
 *
 * `seen` sind die Karten, die in dieser Runde irgendwann offen auf dem
 * Tisch lagen – mitgeschrieben vom Zustand, nicht vom Verlauf und nicht
 * von recap.js. Sonst prüfte der Test die Datei an ihr selbst.
 */
function playRandom(seed, players, onTurn, { smallDeck = false } = {}) {
  const rng = mulberry32(seed);
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const game = newGame(['Anna', 'Bea', 'Cem', 'Dana'].slice(0, players), seed);
  if (smallDeck) {
    // Kurzer Stapel, damit auch das Nachmischen vorkommt – der Verlauf hat
    // den Rundenbeginn schon festgehalten und muss dazu passen.
    game.state.deck.splice(0, game.state.deck.length - 6);
    game.state.log.find((e) => e.type === 'roundStart').deckLeft = 6;
  }

  let seen = new Set();
  const watch = (s) => {
    for (const id of s.discard) seen.add(id);
    if (s.reveal?.isPublic) for (const c of s.reveal.cards) seen.add(c.cardId);
  };
  watch(game.state);
  game.on(watch);

  for (let i = 0; i < 700; i += 1) {
    const s = game.state;
    if (s.phase === PHASE.ROUND_END) return;
    if (s.phase === PHASE.HANDOFF) {
      game.confirmHandoff();
      if (game.state.phase === PHASE.TURN) onTurn(game, seen);
      continue;
    }
    if (s.phase === PHASE.REVEAL) {
      game.ackReveal();
      continue;
    }
    const me = s.phase === PHASE.PEEK ? s.peek.order[s.peek.index] : s.current;
    let can = legalActions(s, me);
    // Cabo selten, sonst sind die Runden nach wenigen Zügen vorbei.
    if (rng() > 0.03) can = can.filter((a) => a !== 'callCabo');
    const action = pick(can);
    if (action === 'selectCard') {
      const spots = s.players.flatMap((p) =>
        p.hand.map((_, slot) => [p.id, slot]).filter(([o, x]) => canSelectCard(s, me, o, x)),
      );
      // Ab und zu eine Ansage, die stimmt – zufällig kommt das kaum vor.
      if (s.phase === PHASE.MULTI && s.multi.slots.length === 1 && rng() < 0.5) {
        const hand = s.players[me].hand;
        const want = s.cards[hand[s.multi.slots[0]]].value;
        const twin = hand.findIndex(
          (id, slot) => id != null && slot !== s.multi.slots[0] && s.cards[id].value === want,
        );
        if (twin >= 0) {
          game.selectCard(me, twin);
          continue;
        }
      }
      if (spots.length) game.selectCard(...pick(spots));
    } else {
      game[action]();
    }
  }
}

const CARD_ID = /v\d+-\d+/g;

function forManyGames(check) {
  const kinds = new Set();
  let turns = 0;
  for (let seed = 1; seed <= 120; seed += 1) {
    playRandom(
      seed,
      2 + (seed % 3),
      (game, seen) => {
        turns += 1;
        for (const e of game.state.log) {
          kinds.add(e.type === 'multiResolve' ? `multi:${e.hit}:${e.from}` : e.type);
        }
        check(game, seen);
      },
      { smallDeck: seed % 4 === 0 },
    );
  }
  assert.ok(turns > 1000, `zu wenige Züge geprüft: ${turns}`);
  // Ohne diese Fälle wäre der Durchlauf zwar grün, aber wertlos.
  for (const kind of ['powerSpy', 'powerPeek', 'powerSwap', 'multi:true:deck', 'multi:false:deck', 'multi:true:discard', 'multi:false:discard', 'cabo', 'reshuffle']) {
    assert.ok(kinds.has(kind), `${kind} kam nie vor`);
  }
}

test('nach dem letzten Schritt liegt genau der Tisch da, auf dem es weitergeht', () => {
  forManyGames((game) => {
    const s = game.state;
    const board = recap(game).at(-1)?.beats.at(-1).board;
    if (!board) return;
    assert.deepEqual(board.hands, s.players.map((p) => p.hand.map((id) => id != null)));
    assert.equal(board.pile.at(-1), s.discard.at(-1));
    assert.equal(board.deckLeft, s.deck.length);
    assert.equal(board.cabo, s.cabo?.caller ?? null);
    assert.equal(board.drawn, null);
    assert.deepEqual(board.open, {});
  });
});

test('der Rückblick nennt nur Karten, die offen auf dem Tisch lagen', () => {
  forManyGames((game, seen) => {
    for (const id of JSON.stringify(recap(game)).match(CARD_ID) ?? []) {
      assert.ok(seen.has(id), `${id} lag nie offen`);
    }
  });
});

test('der Rückblick bleibt gleich, egal welche Werte verdeckt liegen', () => {
  // Der schärfere Test: Er fände auch einen Wert, der nur im Text steht.
  forManyGames((game, seen) => {
    const s = JSON.parse(game.toJSON());
    for (const card of Object.values(s.cards)) if (!seen.has(card.id)) card.value = 99;
    assert.deepEqual(recapFor(s, s.current), recap(game));
  });
});

test('kein Flug zeigt eine Karte offen, ohne dass sie genannt werden darf', () => {
  forManyGames((game) => {
    for (const scene of recap(game).flatMap((x) => x.beats).flatMap((b) => b.scenes)) {
      assert.equal(scene.faceUp, scene.card != null, scene.key);
    }
  });
});

test('eigene Züge kommen im Rückblick nicht vor', () => {
  forManyGames((game) => {
    const steps = recap(game);
    assert.ok(steps.every((x) => x.actor !== game.state.current));
    assert.ok(steps.every((x) => !/undefined|NaN/.test(x.text)));
  });
});
