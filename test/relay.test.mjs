/**
 * Tests der Raum-Logik: node --test test/*.test.mjs
 *
 * Der Raum läuft später bei Cloudflare. Hier bekommt er Attrappen von
 * Leitungen, die sich verhalten wie dort: Eine geschlossene Leitung steht
 * noch eine Weile in der Liste, und was der Raum sich merkt, hängt an ihr.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { Relay } from '../worker/relay.js';
import { BEAT, CLOSE, FINAL, LIMITS, SILENCE, formatCode, normalizeCode } from '../js/room-protocol.js';

const KEY = 'geheim';

/** Ein Raum mit Uhr zum Vorstellen und Leitungen zum Anfassen. */
function newRoom() {
  const lines = [];
  const clock = { t: 1000 };
  const relay = new Relay({
    sockets: () => lines,
    isHostKey: (key) => key === KEY,
    pinged: (ws) => ws.pingedAt,
    now: () => clock.t,
  });

  /** Neue Leitung. `say` spricht, `inbox` ist, was ankam. */
  const connect = (hello) => {
    const ws = {
      readyState: 1,
      note: null,
      pingedAt: 0,
      inbox: [],
      closed: null,
      send: (text) => ws.inbox.push(JSON.parse(text)),
      close: (code) => {
        ws.readyState = 2;
        ws.closed = code;
      },
      serializeAttachment: (note) => (ws.note = structuredClone(note)),
      deserializeAttachment: () => structuredClone(ws.note),
    };
    lines.push(ws);
    relay.arrive(ws);
    ws.say = (letter) => relay.message(ws, JSON.stringify(letter));
    ws.ping = () => (ws.pingedAt = clock.t); // beantwortet Cloudflare, der Raum schläft weiter
    ws.vanish = () => {
      ws.readyState = 3;
      relay.close(ws);
    };
    ws.take = () => ws.inbox.splice(0);
    if (hello) ws.say(hello);
    return ws;
  };
  const table = () => connect({ hello: 'host', key: KEY });
  const phone = (id) => connect({ hello: 'device', id });
  return { relay, clock, connect, table, phone };
}

// --------------------------------------------------------------- Ankommen

test('Tisch und Handy finden sich, egal wer zuerst da ist', () => {
  const room = newRoom();
  const early = room.phone('handy-aaaa');
  assert.deepEqual(early.take(), [{ sys: 'welcome', host: false }]);

  const table = room.table();
  assert.deepEqual(table.take(), [{ sys: 'welcome', devices: ['handy-aaaa'] }]);
  assert.deepEqual(early.take(), [{ sys: 'host', here: true }]);

  const late = room.phone('handy-bbbb');
  assert.deepEqual(late.take(), [{ sys: 'welcome', host: true }]);
  assert.deepEqual(table.take(), [{ sys: 'join', id: 'handy-bbbb' }]);
});

test('Ohne den richtigen Schlüssel wird niemand Gastgeber', () => {
  const room = newRoom();
  const table = room.table();
  const intruder = room.connect({ hello: 'host', key: 'geraten' });

  assert.equal(intruder.closed, CLOSE.NOT_HOST);
  assert.equal(table.closed, null, 'der echte Tisch bleibt');
  assert.equal(room.relay.host(), table);
});

test('Wer sich nicht ordentlich vorstellt, fliegt raus', () => {
  const room = newRoom();
  for (const hello of [{ hello: 'zuschauer' }, { hello: 'device', id: 'A B' }, { m: 'hallo' }, 7, null]) {
    const guest = room.connect();
    guest.say(hello);
    assert.equal(guest.closed, CLOSE.PROTOCOL, `${JSON.stringify(hello)} ist keine Begrüßung`);
  }
  const garbled = room.connect();
  room.relay.message(garbled, 'kein json');
  assert.equal(garbled.closed, CLOSE.PROTOCOL);
});

// ------------------------------------------------------------- Weiterleiten

test('Der Raum trägt den Absender ein – ein Gerät kann ihn nicht fälschen', () => {
  const room = newRoom();
  const table = room.table();
  const phone = room.phone('handy-aaaa');
  table.take();

  phone.say({ m: { type: 'action' }, from: 'handy-bbbb' });
  assert.deepEqual(table.take(), [{ from: 'handy-aaaa', m: { type: 'action' } }]);
});

test('Geräte erreichen nur den Tisch, nie einander', () => {
  const room = newRoom();
  const table = room.table();
  const anna = room.phone('handy-anna');
  const bea = room.phone('handy-bea1');
  anna.take();
  bea.take();
  table.take();

  anna.say({ to: 'handy-bea1', m: 'psst' });
  assert.deepEqual(bea.take(), []);
  assert.deepEqual(table.take(), [{ from: 'handy-anna', m: 'psst' }]);
});

test('Eine Sicht vom Tisch kommt genau bei einem Gerät an', () => {
  const room = newRoom();
  const table = room.table();
  const anna = room.phone('handy-anna');
  const bea = room.phone('handy-bea1');
  anna.take();
  bea.take();

  table.say({ to: 'handy-bea1', m: { type: 'view' } });
  assert.deepEqual(bea.take(), [{ m: { type: 'view' } }]);
  assert.deepEqual(anna.take(), []);

  // An ein Gerät, das weg ist: fällt auf den Boden, ohne Folgen.
  table.say({ to: 'handy-weg1', m: { type: 'view' } });
  assert.equal(table.closed, null);
});

test('Ohne Tisch fällt eine Nachricht auf den Boden', () => {
  const room = newRoom();
  const phone = room.phone('handy-aaaa');
  phone.say({ m: 'hallo?' });
  assert.equal(phone.closed, null);
});

// --------------------------------------------------- Weg und wieder da

test('Ein verlorenes Gerät wird dem Tisch gemeldet, einmal', () => {
  const room = newRoom();
  const table = room.table();
  const phone = room.phone('handy-aaaa');
  table.take();

  phone.vanish();
  phone.vanish();
  assert.deepEqual(table.take(), [{ sys: 'leave', id: 'handy-aaaa' }]);
});

test('Verbindet sich ein Gerät neu, bleibt es für den Tisch da', () => {
  const room = newRoom();
  const table = room.table();
  const before = room.phone('handy-aaaa');
  table.take();

  const after = room.phone('handy-aaaa');
  assert.equal(before.closed, CLOSE.REPLACED);
  assert.deepEqual(table.take(), [{ sys: 'join', id: 'handy-aaaa' }]);

  // Die alte Leitung bricht erst jetzt wirklich weg – das ist kein Abschied.
  before.vanish();
  assert.deepEqual(table.take(), []);
  table.say({ to: 'handy-aaaa', m: 'da?' });
  assert.deepEqual(after.take().at(-1), { m: 'da?' });
});

test('Eine ersetzte Leitung hat nichts mehr zu sagen', () => {
  const room = newRoom();
  const table = room.table();
  const before = room.phone('handy-aaaa');
  room.phone('handy-aaaa');
  table.take();

  before.say({ m: 'ich bin noch da' });
  assert.deepEqual(table.take(), []);
});

test('Der Tisch darf neu laden, ohne dass die Handys hinausfliegen', () => {
  const room = newRoom();
  const first = room.table();
  const phone = room.phone('handy-aaaa');
  phone.take();

  const second = room.table();
  assert.equal(first.closed, CLOSE.REPLACED);
  assert.deepEqual(second.take(), [{ sys: 'welcome', devices: ['handy-aaaa'] }]);
  assert.deepEqual(phone.take(), [{ sys: 'host', here: true }]);

  second.vanish();
  assert.deepEqual(phone.take(), [{ sys: 'host', here: false }]);
});

// ------------------------------------------------------- Lautlos verschwunden

test('Ein Handy im Flugmodus gilt nach einer Weile als weg', () => {
  const room = newRoom();
  const table = room.table();
  const anna = room.phone('handy-anna');
  const bea = room.phone('handy-bea1');
  table.take();

  // Anna meldet sich weiter, Bea ist ohne Abschied verschwunden.
  for (let past = 0; past <= SILENCE; past += BEAT) {
    room.clock.t += BEAT;
    anna.ping();
    table.say({ ask: 'who' });
  }
  assert.equal(bea.closed, CLOSE.SILENT);
  assert.equal(anna.closed, null);
  assert.equal(table.closed, null, 'die Frage nach den anderen ist auch ein Lebenszeichen');
  const heard = table.take();
  assert.deepEqual(heard.find((l) => l.sys === 'leave'), { sys: 'leave', id: 'handy-bea1' });
  assert.deepEqual(heard.at(-1), { sys: 'who', devices: ['handy-anna'] });
});

test('Zwei verlorene Lebenszeichen sind noch kein Abschied', () => {
  const room = newRoom();
  const table = room.table();
  const phone = room.phone('handy-aaaa');
  room.clock.t += 2 * BEAT + 5000;
  table.say({ ask: 'who' });
  assert.equal(phone.closed, null);
});

test('Ist das Tablet verschwunden, erfährt es das Handy beim nächsten Tipp', () => {
  const room = newRoom();
  const table = room.table();
  const phone = room.phone('handy-aaaa');
  phone.take();

  room.clock.t += SILENCE + 1;
  phone.say({ m: { type: 'action' } });
  assert.equal(table.closed, CLOSE.SILENT);
  assert.deepEqual(table.inbox.filter((l) => l.from), [], 'ins Leere geschickt wird nichts');
  assert.deepEqual(phone.take(), [{ sys: 'host', here: false }]);
});

test('Wer sich nie vorstellt, blockiert keinen Platz', () => {
  const room = newRoom();
  const table = room.table();
  const mute = room.connect();
  room.clock.t += SILENCE + 1;
  table.say({ ask: 'who' });
  assert.equal(mute.closed, CLOSE.SILENT);
});

// ---------------------------------------------------------------- Grenzen

test('Mehr Geräte als erlaubt passen nicht hinein – ein Wiederkommen schon', () => {
  const room = newRoom();
  const phones = Array.from({ length: LIMITS.devices }, (_, i) => room.phone(`handy-${1000 + i}`));
  assert.ok(phones.every((p) => p.closed === null));

  assert.equal(room.phone('handy-zuviel').closed, CLOSE.FULL);
  assert.equal(room.phone('handy-1000').closed, null, 'wer schon da war, darf zurück');
});

test('Zu große Nachrichten beenden die Leitung', () => {
  const room = newRoom();
  const table = room.table();
  const phone = room.phone('handy-aaaa');
  table.take();

  phone.say({ m: 'x'.repeat(LIMITS.deviceMessage) });
  assert.equal(phone.closed, CLOSE.TOO_MUCH);
  assert.deepEqual(table.take(), [{ sys: 'leave', id: 'handy-aaaa' }]);

  // Der Tisch darf mehr: Eine Sicht ist viel größer als eine Absicht.
  table.say({ to: 'handy-bbbb', m: 'x'.repeat(LIMITS.deviceMessage) });
  assert.equal(table.closed, null);
});

test('Wer ohne Pause redet, fliegt raus; wer normal spielt, nie', () => {
  const room = newRoom();
  room.table();
  const calm = room.phone('handy-calm');
  for (let i = 0; i < 500; i++) {
    room.clock.t += 400;
    calm.say({ m: i });
  }
  assert.equal(calm.closed, null);

  const hasty = room.phone('handy-hast');
  for (let i = 0; i < 500 && hasty.closed === null; i++) hasty.say({ m: i });
  assert.equal(hasty.closed, CLOSE.TOO_MUCH);
});

test('Der Tisch darf nach jedem Zug alle Geräte versorgen', () => {
  const room = newRoom();
  const table = room.table();
  for (let turn = 0; turn < 300; turn++) {
    room.clock.t += 250;
    for (let i = 0; i < 7; i++) table.say({ to: `handy-${1000 + i}`, m: turn });
  }
  assert.equal(table.closed, null);
});

// ------------------------------------------------------------- Raum-Codes

test('Ein abgetippter Code darf klein und mit Lücke sein', () => {
  assert.equal(normalizeCode('k7p m4x'), 'K7PM4X');
  assert.equal(normalizeCode(' K7PM4X '), 'K7PM4X');
  assert.equal(formatCode('K7PM4X'), 'K7P M4X');
  for (const wrong of ['', null, 'K7PM4', 'K7PM4XX', 'K7PM40', 'KAPM4X', '<b>K7P', 'K7PM4X/..']) {
    assert.equal(normalizeCode(wrong), null, `${wrong} ist kein Code`);
  }
});

test('Ein Wackler ist kein Grund aufzugeben, ein fehlender Raum schon', () => {
  assert.equal(FINAL.has(1006), false, 'Netz weg');
  assert.equal(FINAL.has(1001), false, 'Dienst startet neu');
  assert.equal(FINAL.has(CLOSE.TOO_MUCH), false);
  assert.equal(FINAL.has(CLOSE.SILENT), false, 'wer aufwacht, darf zurück');
  assert.equal(FINAL.has(CLOSE.UNKNOWN), true);
  assert.equal(FINAL.has(CLOSE.REPLACED), true);
});
