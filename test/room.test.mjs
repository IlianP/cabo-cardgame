/**
 * Tests der Leitung zum Raum: node --test test/*.test.mjs
 *
 * Statt eines Netzes gibt es eine Attrappe von `WebSocket`, und die Uhr wird
 * von Hand gestellt. So lässt sich nachstellen, was am Küchentisch dauernd
 * passiert: Handy gesperrt, WLAN weg, Tablet neu geladen.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { RoomTransport, LINE, findService, openRoom } from '../js/room.js';
import { BEAT, CLOSE, PING, PONG, SILENCE } from '../js/room-protocol.js';
import { Relay } from '../worker/relay.js';
import { CaboGame, PHASE } from '../js/engine.js';
import { CaboHost } from '../js/host.js';
import { CaboClient } from '../js/client.js';
import { TABLE } from '../js/view.js';
import { mulberry32 } from '../js/deck.js';

// -------------------------------------------------------------- Attrappen

/** Merkt sich jede gewählte Verbindung; die Gegenseite spielt der Test. */
function fakeSockets() {
  const made = [];
  class FakeSocket {
    constructor(address) {
      this.address = address;
      this.sent = [];
      this.closed = false;
      made.push(this);
    }
    send(text) {
      if (this.broken) throw new Error('zu');
      this.sent.push(text);
    }
    close() {
      this.closed = true;
    }
    // --- Gegenseite
    open() {
      this.onopen?.();
    }
    say(letter) {
      this.onmessage?.({ data: typeof letter === 'string' ? letter : JSON.stringify(letter) });
    }
    drop(code = 1006) {
      this.onclose?.({ code });
    }
  }
  return { FakeSocket, made, last: () => made.at(-1) };
}

function device(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const net = fakeSockets();
  const line = new RoomTransport({
    service: 'https://cabo.example',
    code: 'K7PM4X',
    hello: { hello: 'device', id: 'handy-aaaa' },
    WebSocket: net.FakeSocket,
  });
  const states = [];
  line.onStatus((s) => states.push(s.state));
  return { line, net, states, tick: (ms) => t.mock.timers.tick(ms) };
}

const join = (net, welcome = { sys: 'welcome', host: true }) => {
  net.last().open();
  net.last().say(welcome);
};

// --------------------------------------------------------------- Verbinden

test('Das Gerät wählt den Raum an und stellt sich vor', (t) => {
  const { line, net, states } = device(t);
  assert.equal(net.last().address, 'wss://cabo.example/raum/K7PM4X');
  assert.equal(line.send('host', { type: 'lobby' }), false, 'vor der Begrüßung geht nichts hinaus');

  join(net);
  assert.deepEqual(JSON.parse(net.last().sent[0]), { hello: 'device', id: 'handy-aaaa' });
  assert.deepEqual(states, [LINE.OPENING, LINE.OPEN]);
  assert.equal(line.send('host', { type: 'lobby' }), true);
  assert.deepEqual(JSON.parse(net.last().sent[1]), { m: { type: 'lobby' } });
});

test('Der Tisch adressiert, das Gerät nicht', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const net = fakeSockets();
  const line = new RoomTransport({
    service: 'http://localhost:8787',
    code: 'K7PM4X',
    hello: { hello: 'host', key: 'k' },
    WebSocket: net.FakeSocket,
  });
  const got = [];
  line.onMessage((e) => got.push(e));
  assert.equal(net.last().address, 'ws://localhost:8787/raum/K7PM4X');

  join(net, { sys: 'welcome', devices: [] });
  line.send('handy-aaaa', { type: 'view' });
  assert.deepEqual(JSON.parse(net.last().sent[1]), { to: 'handy-aaaa', m: { type: 'view' } });

  net.last().say({ from: 'handy-aaaa', m: { type: 'lobby' } });
  assert.deepEqual(got, [{ from: 'handy-aaaa', message: { type: 'lobby' } }]);
});

// ------------------------------------------------------ Weg und wieder da

test('Reißt die Leitung, wählt das Gerät von selbst neu – immer geduldiger', (t) => {
  const { line, net, states, tick } = device(t);
  join(net);

  net.last().drop();
  assert.equal(line.state, LINE.LOST);
  tick(400);
  assert.equal(net.made.length, 2, 'erster Versuch fast sofort');

  net.last().drop();
  tick(400);
  assert.equal(net.made.length, 2, 'der zweite lässt sich mehr Zeit');
  tick(900);
  assert.equal(net.made.length, 3);

  join(net);
  assert.equal(line.state, LINE.OPEN);
  assert.deepEqual(states, [LINE.OPENING, LINE.OPEN, LINE.LOST, LINE.LOST, LINE.OPEN]);

  // Nach einem Erfolg beginnt die Geduld von vorn.
  net.last().drop();
  tick(400);
  assert.equal(net.made.length, 4);
});

test('Eine stumme Leitung fällt durch das Lebenszeichen auf', (t) => {
  const { line, net, tick } = device(t);
  join(net);
  const first = net.last();

  tick(BEAT);
  assert.equal(first.sent.at(-1), PING);
  first.say(PONG);
  tick(BEAT - 1000);
  assert.equal(line.state, LINE.OPEN, 'beantwortet – alles gut');

  tick(1000);
  assert.equal(first.sent.filter((x) => x === PING).length, 2);
  tick(8000);
  assert.equal(line.state, LINE.LOST, 'keine Antwort – die Leitung ist tot');
  assert.equal(first.closed, true, 'und wird wirklich geschlossen');
});

test('Auch wer viel hört, gibt regelmäßig ein Lebenszeichen', (t) => {
  const { net, tick } = device(t);
  join(net);
  // Eine lebhafte Runde: alle zwei Sekunden eine neue Sicht.
  for (let past = 0; past < SILENCE; past += 2000) {
    tick(2000);
    net.last().say({ m: { type: 'view' } });
  }
  const beats = net.last().sent.filter((x) => x === PING).length;
  assert.ok(beats >= 2, `sonst hielte der Raum das Handy für verschwunden (${beats})`);
});

test('Nach dem Aufwachen wird sofort nachgesehen', (t) => {
  const { line, net, tick } = device(t);
  join(net);
  const first = net.last();

  line.wake();
  assert.equal(first.sent.at(-1), PING);
  tick(2500);
  assert.equal(line.state, LINE.LOST);

  // Wach und offline: nicht auf die nächste Frist warten.
  net.last().drop();
  net.last().drop();
  const before = net.made.length;
  line.wake();
  assert.equal(net.made.length, before + 1);
});

test('Eine Leitung, die gar nicht zustande kommt, wird aufgegeben und neu versucht', (t) => {
  const { line, net, tick } = device(t);
  tick(10000);
  assert.equal(line.state, LINE.LOST);
  assert.equal(net.made[0].closed, true);
  tick(400);
  assert.equal(net.made.length, 2);
});

test('Was die alte Leitung noch sagt, zählt nicht mehr', (t) => {
  const { line, net, tick } = device(t);
  join(net);
  const old = net.last();
  const got = [];
  line.onMessage((e) => got.push(e));

  old.drop();
  tick(400);
  join(net);
  old.say({ m: 'gespenst' });
  old.drop();
  assert.deepEqual(got, []);
  assert.equal(line.state, LINE.OPEN);
});

test('Bei einem unbekannten Raum gibt das Gerät auf und sagt, warum', (t) => {
  const { line, net, tick } = device(t);
  net.last().open();
  net.last().drop(CLOSE.UNKNOWN);
  assert.deepEqual(line.status(), { state: LINE.OVER, reason: CLOSE.UNKNOWN, hostHere: false });
  tick(60000);
  assert.equal(net.made.length, 1, 'kein neuer Versuch');
});

test('Das Gerät weiß, ob der Tisch gerade da ist', (t) => {
  const { line, net } = device(t);
  join(net, { sys: 'welcome', host: false });
  assert.equal(line.hostHere, false);

  const seen = [];
  line.onJoin((id) => seen.push(`+${id}`));
  line.onLeave((id) => seen.push(`-${id}`));
  net.last().say({ sys: 'host', here: true });
  assert.equal(line.status().hostHere, true);
  net.last().say({ sys: 'host', here: false });
  assert.deepEqual(seen, ['+host', '-host']);
});

/** Der Tisch an seiner Leitung; `seen` notiert, wer kommt und geht. */
function hostSide(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const net = fakeSockets();
  const line = new RoomTransport({
    service: 'https://cabo.example',
    code: 'K7PM4X',
    hello: { hello: 'host', key: 'k' },
    WebSocket: net.FakeSocket,
  });
  const seen = [];
  line.onJoin((id) => seen.push(`+${id}`));
  line.onLeave((id) => seen.push(`-${id}`));
  return { line, net, seen };
}

test('Das Lebenszeichen des Tisches fragt gleich, wer noch da ist', (t) => {
  const { line, net, seen } = hostSide(t);
  join(net, { sys: 'welcome', devices: ['handy-aaaa', 'handy-bbbb'] });
  t.mock.timers.tick(BEAT);
  assert.deepEqual(JSON.parse(net.last().sent.at(-1)), { ask: 'who' });

  net.last().say({ sys: 'who', devices: ['handy-aaaa'] });
  assert.deepEqual(seen, ['+handy-aaaa', '+handy-bbbb', '-handy-bbbb']);
  t.mock.timers.tick(BEAT - 1);
  assert.equal(line.state, LINE.OPEN, 'die Antwort zählt als Lebenszeichen des Raums');
});

test('Wer während einer Störung des Tisches geht, wird danach abgemeldet', (t) => {
  const { net, seen } = hostSide(t);

  join(net, { sys: 'welcome', devices: ['handy-aaaa', 'handy-bbbb'] });
  net.last().drop();
  t.mock.timers.tick(400);
  join(net, { sys: 'welcome', devices: ['handy-bbbb', 'handy-cccc'] });

  assert.deepEqual(seen, [
    '+handy-aaaa',
    '+handy-bbbb',
    '-handy-aaaa',
    '+handy-cccc',
  ]);
});

test('close() ist endgültig und hinterlässt keine laufende Frist', (t) => {
  const { line, net, tick } = device(t);
  join(net);
  line.close();
  tick(120000);
  assert.equal(net.made.length, 1);
  assert.equal(net.last().closed, true);
  assert.equal(line.send('host', 'x'), false);
});

// ---------------------------------------------------------- Dienst finden

test('findService nimmt die erste Adresse, die sich als Cabo meldet', async () => {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    if (url.startsWith('https://pages')) return new Response('<h1>404</h1>', { status: 404 });
    if (url.startsWith('https://fremd')) return Response.json({ hallo: 1 });
    return Response.json({ cabo: 1 });
  };
  const list = ['https://pages.example', 'https://fremd.example', 'https://cabo.example'];
  assert.equal(await findService(list, { fetch }), 'https://cabo.example');
  assert.equal(asked.length, 3);
  assert.equal(await findService(list.slice(0, 2), { fetch }), null);
});

test('openRoom reicht die Begründung des Dienstes weiter', async () => {
  const ok = async () => Response.json({ code: 'K7PM4X', key: 'k', extra: 1 });
  assert.deepEqual(await openRoom('https://cabo.example', { fetch: ok }), { code: 'K7PM4X', key: 'k' });

  const busy = async () => Response.json({ error: 'Zu viele neue Räume.' }, { status: 429 });
  await assert.rejects(openRoom('https://cabo.example', { fetch: busy }), /Zu viele neue Räume/);

  const offline = async () => {
    throw new TypeError('fetch failed');
  };
  await assert.rejects(openRoom('https://cabo.example', { fetch: offline }), /nicht erreichbar/);
});

// ------------------------------------------ Alles zusammen, ohne Netz

/**
 * Raum-Logik und Leitungen direkt aneinander. Zugestellt wird sofort, aber
 * jede Seite spricht nur über Text – genau wie später.
 */
function liveRoom() {
  const lines = [];
  const relay = new Relay({ sockets: () => lines, isHostKey: (k) => k === 'k' });
  class Socket {
    constructor() {
      const near = this;
      this.far = {
        readyState: 1,
        note: null,
        send: (text) => near.onmessage?.({ data: text }),
        close: (code) => {
          this.far.readyState = 2;
          near.onclose?.({ code });
        },
        serializeAttachment: (n) => (this.far.note = n),
        deserializeAttachment: () => this.far.note,
      };
      lines.push(this.far);
      relay.arrive(this.far);
      queueMicrotask(() => this.onopen?.());
    }
    send(text) {
      if (text === PING) return this.onmessage?.({ data: PONG });
      relay.message(this.far, text);
    }
    close() {
      if (this.far.readyState !== 1) return;
      this.far.readyState = 3;
      relay.close(this.far);
    }
  }
  const dial = (hello) =>
    new RoomTransport({ service: 'http://x', code: 'K7PM4X', hello, WebSocket: Socket });
  return { dial, relay };
}

test('Eine Partie über den Raum: beitreten, ziehen, wegbrechen, weiterspielen', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = liveRoom();
  const game = new CaboGame({ players: [{ name: 'Anna' }, { name: 'Bea' }], rng: mulberry32(3) });
  const hostLine = room.dial({ hello: 'host', key: 'k' });
  await Promise.resolve();
  const host = new CaboHost(game, { transport: hostLine, ownDevices: true });

  const errors = [];
  const phone = async (id, seat) => {
    const line = room.dial({ hello: 'device', id });
    await Promise.resolve();
    const client = new CaboClient(line, { onError: (m) => errors.push(m) });
    client.join(seat);
    return client;
  };
  const anna = await phone('handy-anna', 0);
  const bea = await phone('handy-bea1', 1);
  assert.equal(anna.view.phase, PHASE.PEEK, 'ohne Übergabe gleich zu den Startkarten');
  assert.deepEqual(host.missingSeats(), []);

  for (const client of [anna, bea]) {
    for (let slot = 0; slot < 2; slot++) {
      client.act('selectCard', client.audience, slot);
      client.act('ackReveal');
    }
  }
  assert.equal(anna.view.phase, PHASE.TURN);
  assert.equal(anna.view.turn.mine, true);

  // Beas Handy sperrt sich. Die Partie läuft weiter.
  bea.transport.close();
  assert.deepEqual(host.missingSeats(), [1]);
  anna.act('drawFromDeck');
  anna.act('selectCard', 0, 2);
  assert.equal(game.state.current, 1);

  // Sie entsperrt es und ist sofort im Bild.
  const again = await phone('handy-bea1', 1);
  assert.equal(again.view.turn.mine, true);
  assert.equal(again.view.version, game.state.version);
  assert.deepEqual(errors, []);
  assert.equal(host.devices.get('handy-bea1').audience, 1);
  assert.equal([...host.devices.values()].some((d) => d.audience === TABLE), false);
});
