/**
 * Raum-Logik – wer mit wem reden darf.
 *
 * Ein Raum ist ein Briefkasten, kein Mitspieler: Er reicht Nachrichten
 * zwischen dem Tisch und den Handys weiter und schaut nicht hinein. Regeln,
 * Karten und Sichten bleiben auf dem Tablet (`js/host.js`).
 *
 * Diese Datei kennt Cloudflare nicht. Sie bekommt Leitungen gereicht, die
 * sich wie ein WebSocket am Durable Object verhalten, und lässt sich deshalb
 * ohne Netz prüfen (`test/relay.test.mjs`). Die Anbindung steht in `room.js`.
 *
 * Auf der Leitung ist alles JSON:
 *
 *   Gerät → Raum    {hello:'device', id}          sich vorstellen
 *   Tisch → Raum    {hello:'host', key}           sich als Gastgeber ausweisen
 *   Raum  → Gerät   {sys:'welcome', host}         angekommen; ist der Tisch da?
 *   Raum  → Tisch   {sys:'welcome', devices}      angekommen; wer ist schon da?
 *   Gerät → Tisch   {m}                           kommt an als {from, m}
 *   Tisch → Gerät   {to, m}                       kommt an als {m}
 *   Raum  → Tisch   {sys:'join'|'leave', id}
 *   Raum  → Gerät   {sys:'host', here}
 *   Tisch → Raum    {ask:'who'}                   Lebenszeichen: Wer ist da?
 *   Raum  → Tisch   {sys:'who', devices}
 *
 * Zwei Dinge entscheidet allein der Raum: *Von wem* eine Nachricht stammt,
 * trägt er selbst ein – ein Gerät kann sich nicht für ein anderes ausgeben.
 * Und Geräte erreichen immer nur den Tisch, nie einander.
 *
 * **Wer nichts mehr von sich hören lässt, ist weg.** Ein Handy im Flugmodus
 * verabschiedet sich nicht. Bei jeder Gelegenheit – ein Zug, eine neue
 * Leitung, die regelmäßige Frage des Tisches – beendet der Raum deshalb
 * Leitungen, auf denen es zu lange still war. Eine eigene Uhr dafür hat er
 * nicht: Sie würde ihn die ganze Partie über wach halten.
 */

import { CLOSE, DEVICE_ID, LIMITS, SILENCE } from '../js/room-protocol.js';

const OPEN = 1; // WebSocket.OPEN – als Zahl, damit die Datei überall läuft

/**
 * Wie viel eine Leitung reden darf: ein Vorrat, der sich nachfüllt. Der
 * Tisch braucht mehr, er schickt nach jedem Zug jedem Gerät eine Sicht.
 */
const BUDGET = {
  host: { store: 240, perSecond: 60 },
  device: { store: 30, perSecond: 8 },
};

/**
 * Was der Raum sich zu einer Leitung merkt: `{role, id?, at}`. Übersteht auch
 * den Ruhezustand. Rollen: `new` (noch nicht vorgestellt), `host`, `device`
 * und `gone` (verabschiedet, aber noch in der Liste).
 */
const noteOf = (ws) => ws.deserializeAttachment() ?? null;

export class Relay {
  /**
   * @param {object} options
   * @param {() => object[]} options.sockets  alle Leitungen dieses Raums
   * @param {(key: string) => boolean} options.isHostKey
   * @param {(ws) => number} [options.pinged]
   *   wann zuletzt ein `PING` kam – das beantwortet Cloudflare selbst, der
   *   Raum bekommt davon nichts mit
   * @param {() => number} [options.now]
   */
  constructor({ sockets, isHostKey, pinged = () => 0, now = Date.now }) {
    this.sockets = sockets;
    this.isHostKey = isHostKey;
    this.pinged = pinged;
    this.now = now;
    this.budgets = new Map(); // Leitung -> {left, at}
  }

  // ------------------------------------------------------------ Wer ist da

  _open(role) {
    return this.sockets().filter((ws) => ws.readyState === OPEN && noteOf(ws)?.role === role);
  }

  host() {
    return this._open('host')[0] ?? null;
  }

  devices() {
    return this._open('device');
  }

  device(id) {
    return this.devices().find((ws) => noteOf(ws).id === id) ?? null;
  }

  _ids() {
    return this.devices().map((ws) => noteOf(ws).id);
  }

  // ----------------------------------------------------------- Nachrichten

  /** Eine neue Leitung, bevor sie etwas gesagt hat. */
  arrive(ws) {
    ws.serializeAttachment({ role: 'new', at: this.now() });
  }

  message(ws, data) {
    const note = noteOf(ws) ?? { role: 'new' };
    if (note.role === 'gone') return; // schon verabschiedet, redet nur noch nach
    ws.serializeAttachment({ ...note, at: this.now() });
    this.sweep();

    const limit = note.role === 'host' ? LIMITS.hostMessage : LIMITS.deviceMessage;
    if (typeof data !== 'string' || data.length > limit) {
      return this.drop(ws, CLOSE.TOO_MUCH, 'Nachricht zu groß');
    }
    if (!this._spend(ws, note.role)) return this.drop(ws, CLOSE.TOO_MUCH, 'Zu viele Nachrichten');

    let letter;
    try {
      letter = JSON.parse(data);
    } catch {
      return this.drop(ws, CLOSE.PROTOCOL, 'Unverständliche Nachricht');
    }
    if (letter == null || typeof letter !== 'object') {
      return this.drop(ws, CLOSE.PROTOCOL, 'Unverständliche Nachricht');
    }

    if (note.role === 'new') return this._greet(ws, letter);
    if (note.role === 'host') {
      if (letter.ask === 'who') return this._send(ws, { sys: 'who', devices: this._ids() });
      // Ein Gerät, das gerade weg ist, bekommt nichts – und auch später
      // nicht: Es holt sich beim Zurückkommen ohnehin den aktuellen Stand.
      const target = this.device(letter.to);
      if (target) this._send(target, { m: letter.m });
      return;
    }
    const host = this.host();
    if (host) this._send(host, { from: note.id, m: letter.m });
  }

  /** Die erste Nachricht einer Leitung sagt, wer da spricht. */
  _greet(ws, letter) {
    if (letter.hello === 'host') {
      if (!this.isHostKey(letter.key)) {
        return this.drop(ws, CLOSE.NOT_HOST, 'Falscher Schlüssel');
      }
      const before = this.host();
      ws.serializeAttachment({ role: 'host', at: this.now() });
      // Das Tablet wurde neu geladen, die alte Leitung weiß es noch nicht.
      if (before) this.drop(before, CLOSE.REPLACED, 'Tisch neu verbunden');
      this._send(ws, { sys: 'welcome', devices: this._ids() });
      for (const d of this.devices()) this._send(d, { sys: 'host', here: true });
      return;
    }

    if (letter.hello === 'device' && DEVICE_ID.test(letter.id ?? '')) {
      const before = this.device(letter.id);
      if (!before && this.devices().length >= LIMITS.devices) {
        return this.drop(ws, CLOSE.FULL, 'Der Raum ist voll');
      }
      ws.serializeAttachment({ role: 'device', id: letter.id, at: this.now() });
      if (before) this.drop(before, CLOSE.REPLACED, 'Gerät neu verbunden');
      const host = this.host();
      this._send(ws, { sys: 'welcome', host: Boolean(host) });
      if (host) this._send(host, { sys: 'join', id: letter.id });
      return;
    }

    this.drop(ws, CLOSE.PROTOCOL, 'Unverständliche Begrüßung');
  }

  // ------------------------------------------------------------- Abschied

  /**
   * Eine Leitung ist zu – von selbst oder weil das Gerät weg ist.
   *
   * Höchstens einmal melden: Bricht eine alte Leitung erst weg, nachdem das
   * Gerät längst neu verbunden ist, darf das nicht als Abschied des neuen
   * gelten. Darum bekommt jede verabschiedete Leitung die Rolle `gone`.
   */
  close(ws) {
    const note = noteOf(ws);
    this._forget(ws);
    this._farewell(note);
  }

  /**
   * Eine Leitung von hier aus beenden, mit Grund.
   *
   * Wer hinausfliegt, ist für die anderen weg. Wer nur durch die eigene neue
   * Leitung ersetzt wird, nicht – für den Tisch hat sich dann nichts geändert.
   */
  drop(ws, code, reason) {
    const note = noteOf(ws);
    this._forget(ws);
    try {
      ws.close(code, reason);
    } catch {
      /* war schon zu */
    }
    if (code !== CLOSE.REPLACED) this._farewell(note);
  }

  /** Leitungen beenden, auf denen es zu lange still ist. */
  sweep() {
    const limit = this.now() - SILENCE;
    for (const ws of this.sockets()) {
      const note = noteOf(ws);
      if (!note || note.role === 'gone' || ws.readyState !== OPEN) continue;
      if (Math.max(note.at ?? 0, this.pinged(ws)) < limit) {
        this.drop(ws, CLOSE.SILENT, 'Kein Lebenszeichen');
      }
    }
  }

  _farewell(note) {
    if (note?.role === 'host') {
      for (const d of this.devices()) this._send(d, { sys: 'host', here: false });
    } else if (note?.role === 'device') {
      const host = this.host();
      if (host) this._send(host, { sys: 'leave', id: note.id });
    }
  }

  _forget(ws) {
    this.budgets.delete(ws);
    ws.serializeAttachment({ role: 'gone' });
  }

  // ------------------------------------------------------------- Werkzeug

  _send(ws, letter) {
    try {
      ws.send(JSON.stringify(letter));
    } catch {
      /* zwischen Nachsehen und Senden weggebrochen – close() meldet es */
    }
  }

  _spend(ws, role = 'device') {
    const { store, perSecond } = BUDGET[role] ?? BUDGET.device;
    const now = this.now();
    const last = this.budgets.get(ws) ?? { left: store, at: now };
    const left = Math.min(store, last.left + ((now - last.at) / 1000) * perSecond) - 1;
    this.budgets.set(ws, { left, at: now });
    return left >= 0;
  }
}
