/**
 * Ein Raum als Durable Object.
 *
 * Cloudflare hält je Raum-Code genau ein solches Objekt. Es besitzt die
 * Leitungen aller Geräte dieses Raums, und die Logik dazu steht in
 * `relay.js`. Hier bleibt nur, was ohne Cloudflare nicht geht: Leitungen
 * annehmen, den Schlüssel aufbewahren und sich selbst wegräumen.
 *
 * **Schlafen, ohne aufzulegen.** Zwischen zwei Zügen passiert oft eine
 * Minute lang nichts. Die Leitungen sind deshalb so angenommen
 * (`acceptWebSocket`), dass das Objekt so lange aus dem Speicher fällt und
 * die Verbindungen trotzdem stehen bleiben. Was es sich zu einer Leitung
 * merken muss, hängt darum an der Leitung selbst und nicht in einer
 * Variablen.
 *
 * **Gespeichert wird fast nichts:** der Schlüssel des Gastgebers und zwei
 * Zeitpunkte. Keine Namen, keine Karten.
 */

import { DurableObject } from 'cloudflare:workers';
import { CLOSE, LIMITS, PING, PONG } from '../js/room-protocol.js';
import { Relay } from './relay.js';

const HOUR = 60 * 60 * 1000;
const CHECK_EVERY = HOUR;
const IDLE_FOR = 6 * HOUR; // so lange wartet ein leerer Raum – Abendessen inklusive
const OPEN_FOR = 24 * HOUR; // länger spielt niemand am Stück

/** Alle Leitungen, auch solche, die sich noch nicht vorgestellt haben. */
const MAX_SOCKETS = LIMITS.devices * 2;

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.key = null;
    this.relay = new Relay({
      sockets: () => this.ctx.getWebSockets(),
      isHostKey: (key) => sameSecret(key, this.key),
      pinged: (ws) => this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0,
    });
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    ctx.blockConcurrencyWhile(async () => {
      this.key = (await ctx.storage.get('key')) ?? null;
    });
  }

  /**
   * Den Raum eröffnen. Gibt den Gastgeber-Schlüssel zurück – oder null,
   * wenn unter diesem Code schon jemand spielt.
   */
  async open() {
    if (this.key) return null;
    const key = randomSecret();
    const now = Date.now();
    this.key = key; // vor dem ersten `await`: zwei Anfragen, ein Gewinner
    await this.ctx.storage.put({ key, openedAt: now, seenAt: now });
    await this.ctx.storage.setAlarm(now + CHECK_EVERY);
    return key;
  }

  async fetch() {
    this.relay.sweep();
    if (this.ctx.getWebSockets().filter((ws) => ws.readyState === 1).length >= MAX_SOCKETS) {
      return new Response('Der Raum ist voll.', { status: 503 });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    this.relay.arrive(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, data) {
    // Ob es den Raum gibt, sagt er erst auf die Begrüßung hin. Beim Annehmen
    // wäre es zu früh: Der Schlussgrund käme beim Browser nicht an, und ein
    // vertippter Code sähe dort aus wie ein Netzausfall.
    if (!this.key) return this.relay.drop(ws, CLOSE.UNKNOWN, 'Diesen Raum gibt es nicht');
    this.relay.message(ws, data);
  }

  webSocketClose(ws) {
    this.relay.close(ws);
  }

  webSocketError(ws) {
    this.relay.close(ws);
  }

  /** Stündlich nachsehen, ob hier noch jemand ist. */
  async alarm() {
    const now = Date.now();
    this.relay.sweep();
    const openedAt = (await this.ctx.storage.get('openedAt')) ?? 0;
    const seenAt = (await this.ctx.storage.get('seenAt')) ?? 0;
    const busy = Boolean(this.relay.host()) || this.relay.devices().length > 0;

    if (now - openedAt >= OPEN_FOR || (!busy && now - seenAt >= IDLE_FOR)) {
      for (const ws of this.ctx.getWebSockets()) {
        this.relay.drop(ws, CLOSE.ENDED, 'Der Raum ist geschlossen');
      }
      this.key = null;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return;
    }

    if (busy) await this.ctx.storage.put('seenAt', now);
    await this.ctx.storage.setAlarm(now + CHECK_EVERY);
  }
}

function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Vergleich ohne verräterische Laufzeit. */
function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
