/**
 * Die Leitung vom Browser zum Raum.
 *
 * Passt hinter dieselbe schmale Schnittstelle wie die übrigen Transporte
 * (siehe `transport.js`); Gastgeber und Geräte merken vom Wechsel nichts.
 *
 * **Abreißen ist der Normalfall.** Ein Handy sperrt sich zwischen zwei
 * Zügen, ein Tab geht in den Hintergrund, das WLAN stockt. Die Leitung baut
 * sich deshalb von selbst wieder auf, und zwar ohne dass jemand etwas
 * antippt. Verloren gehen darf dabei nichts Wichtiges: Der Gastgeber hält
 * die Partie, und wer zurückkommt, holt sich den aktuellen Stand.
 *
 * **Eine tote Leitung meldet sich nicht.** Verschwindet das Netz einfach,
 * halten Browser und Raum die Verbindung noch minutenlang für offen. Darum
 * regelmäßig ein Lebenszeichen, das beiden Seiten etwas sagt: Dem Gerät, ob
 * es noch gehört wird, und dem Raum, ob noch jemand zuhört. Und eines
 * sofort, wenn das Handy aufwacht (`wake()`).
 *
 * **Was unterwegs verloren geht, wird nicht nachgereicht.** Eine Aktion von
 * vor zehn Sekunden bezieht sich auf einen alten Stand, und eine alte Sicht
 * ist wertlos. Beides nachzuliefern würde nur verwirren.
 */

import { Listeners } from './transport.js';
import { BEAT, FINAL, PING, PONG } from './room-protocol.js';

/** Zustand der Leitung. */
export const LINE = {
  OPENING: 'opening', // erster Versuch
  OPEN: 'open',
  LOST: 'lost', // war da, wird gerade wieder aufgebaut
  OVER: 'over', // endgültig, `reason` sagt warum
};

const TIME = {
  open: 10000, // so lange darf der Aufbau dauern
  deaf: 8000, // so lange darf die Antwort auf sich warten lassen
  wakeDeaf: 2500, // nach dem Aufwachen ungeduldiger: Da schaut jemand zu
};
const RETRY = [300, 1000, 2000, 4000, 8000];

/** Lebenszeichen des Tisches. Es fragt gleich nach, wer noch da ist. */
const WHO = JSON.stringify({ ask: 'who' });

export class RoomTransport {
  /**
   * @param {object} options
   * @param {string} options.service  Adresse des Dienstes, z. B. https://cabo.example
   * @param {string} options.code     Raum-Code
   * @param {{hello:'host', key:string} | {hello:'device', id:string}} options.hello
   * @param {typeof WebSocket} [options.WebSocket]
   */
  constructor({ service, code, hello, WebSocket: Socket = globalThis.WebSocket }) {
    this.id = hello.hello === 'host' ? 'host' : hello.id;
    this.hello = hello;
    this.address = `${service.replace(/^http/, 'ws')}/raum/${code}`;
    this.Socket = Socket;

    this.listeners = new Listeners();
    this.watchers = new Set();
    this.state = LINE.OPENING;
    this.reason = null;
    this.hostHere = false; // nur beim Gerät: Ist der Tisch gerade da?
    this.present = new Set(); // nur beim Tisch: Welche Geräte sind da?
    this.attempt = 0;
    this.timer = null; // die eine Frist, die gerade läuft
    this.beat = null; // wann das nächste Lebenszeichen fällig ist
    this._dial();
  }

  // -------------------------------------------------------- Schnittstelle

  send(to, message) {
    if (this.state !== LINE.OPEN) return false;
    this.ws.send(JSON.stringify(this.id === 'host' ? { to, m: message } : { m: message }));
    return true;
  }

  onMessage(fn) {
    return this.listeners.onMessage(fn);
  }
  onJoin(fn) {
    return this.listeners.onJoin(fn);
  }
  onLeave(fn) {
    return this.listeners.onLeave(fn);
  }

  /** Meldet jede Änderung an Leitung oder Tisch – und sofort den Stand. */
  onStatus(fn) {
    this.watchers.add(fn);
    fn(this.status());
    return () => this.watchers.delete(fn);
  }

  status() {
    return { state: this.state, reason: this.reason, hostHere: this.hostHere };
  }

  /**
   * Das Gerät ist aufgewacht oder das Netz ist zurück: nicht auf die nächste
   * Frist warten, sondern gleich nachsehen, ob die Leitung noch trägt.
   */
  wake() {
    if (this.state === LINE.OPEN) this._ping(TIME.wakeDeaf);
    else if (this.state === LINE.LOST) {
      this.attempt = 0;
      this._dial();
    }
  }

  close() {
    clearTimeout(this.timer);
    clearTimeout(this.beat);
    this._hangUp();
    this.state = LINE.OVER;
    this.watchers.clear();
  }

  // ----------------------------------------------------------- Verbinden

  _dial() {
    clearTimeout(this.timer);
    clearTimeout(this.beat);
    this._hangUp();
    const ws = new this.Socket(this.address);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify(this.hello));
    ws.onmessage = (event) => this._receive(event.data);
    // Kein `onerror`: Danach kommt immer `onclose`, und das weiß mehr.
    ws.onclose = (event) => this._lost(event?.code);
    this.timer = setTimeout(() => this._lost(), TIME.open);
  }

  /** Erst abhängen, dann schließen – sonst meldet sich die alte Leitung noch. */
  _hangUp() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* war noch gar nicht offen */
    }
  }

  _lost(code) {
    clearTimeout(this.timer);
    clearTimeout(this.beat);
    this._hangUp();
    this.hostHere = false;
    if (FINAL.has(code)) {
      this.reason = code;
      return this._set(LINE.OVER);
    }
    const wait = RETRY[Math.min(this.attempt, RETRY.length - 1)];
    this.attempt += 1;
    // Etwas Streuung: Nach einem Aussetzer kommen sonst alle Handys im
    // selben Augenblick zurück.
    this.timer = setTimeout(() => this._dial(), wait * (0.8 + Math.random() * 0.4));
    this._set(LINE.LOST);
  }

  // ------------------------------------------------------------ Empfangen

  _receive(data) {
    // Es kam etwas an, also trägt die Leitung.
    if (this.state === LINE.OPEN) clearTimeout(this.timer);
    if (data === PONG) return;
    let letter;
    try {
      letter = JSON.parse(data);
    } catch {
      return; // Unlesbares fällt auf den Boden, statt alles mitzureißen.
    }
    if (letter.sys) return this._system(letter);
    this.listeners.fire(this.listeners.message, { from: letter.from ?? 'host', message: letter.m });
  }

  _system(letter) {
    const { join, leave } = this.listeners;
    switch (letter.sys) {
      case 'welcome':
        clearTimeout(this.timer);
        this.attempt = 0;
        this.hostHere = Boolean(letter.host);
        this._set(LINE.OPEN);
        this._beatLater();
        // Wer während der eigenen Abwesenheit gegangen oder gekommen ist,
        // steht in der Liste – gemeldet hat es niemand.
        if (letter.devices) this._present(letter.devices);
        break;
      case 'who':
        this._present(letter.devices);
        break;
      case 'join':
        this._here(letter.id);
        break;
      case 'leave':
        this._gone(letter.id);
        break;
      case 'host':
        this.hostHere = letter.here;
        this._tell();
        this.listeners.fire(letter.here ? join : leave, 'host');
        break;
      default:
        break;
    }
  }

  /** Die eigene Liste mit der des Raums abgleichen und Änderungen melden. */
  _present(ids) {
    const now = new Set(ids);
    for (const id of [...this.present]) if (!now.has(id)) this._gone(id);
    for (const id of now) if (!this.present.has(id)) this._here(id);
  }

  _here(id) {
    this.present.add(id);
    this.listeners.fire(this.listeners.join, id);
  }

  _gone(id) {
    if (this.present.delete(id)) this.listeners.fire(this.listeners.leave, id);
  }

  // --------------------------------------------------------- Lebenszeichen

  _beatLater() {
    clearTimeout(this.beat);
    this.beat = setTimeout(() => this._ping(TIME.deaf), BEAT);
  }

  _ping(patience) {
    clearTimeout(this.timer);
    try {
      this.ws.send(this.id === 'host' ? WHO : PING);
    } catch {
      return this._lost();
    }
    this.timer = setTimeout(() => this._lost(), patience);
    this._beatLater();
  }

  // ------------------------------------------------------------- Melden

  _set(state) {
    this.state = state;
    this._tell();
  }

  _tell() {
    for (const fn of [...this.watchers]) fn(this.status());
  }
}

// ----------------------------------------------------------- Dienst finden

/**
 * Unter welcher Adresse gibt es einen Raum-Dienst?
 *
 * Kommt die Seite selbst von Cloudflare, steckt er unter derselben Adresse.
 * Auf GitHub Pages gibt es keinen – dort hilft die zweite in der Liste.
 *
 * @param {string[]} addresses  der Reihe nach probieren
 * @returns {Promise<string|null>}
 */
export async function findService(addresses, { fetch: get = globalThis.fetch, timeout = 4000 } = {}) {
  for (const address of addresses) {
    try {
      const answer = await get(`${address}/raum/status`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(timeout),
      });
      if (answer.ok && (await answer.json()).cabo) return address;
    } catch {
      /* nicht erreichbar oder keine passende Antwort: nächste Adresse */
    }
  }
  return null;
}

/** Einen neuen Raum eröffnen. */
export async function openRoom(service, { fetch: post = globalThis.fetch } = {}) {
  let answer;
  try {
    answer = await post(`${service}/raum`, { method: 'POST' });
  } catch {
    throw new Error('Der Raum-Dienst ist nicht erreichbar. Gibt es Internet?');
  }
  const body = await answer.json().catch(() => ({}));
  if (!answer.ok) throw new Error(body.error ?? 'Es ließ sich kein Raum eröffnen.');
  return { code: body.code, key: body.key };
}
