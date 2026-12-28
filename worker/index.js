/**
 * Cabo auf Cloudflare: die Seiten und der Raum-Dienst unter einer Adresse.
 *
 *   GET  /raum/status    gibt es hier einen Raum-Dienst?
 *   POST /raum           neuen Raum eröffnen -> {code, key}
 *   GET  /raum/<CODE>    WebSocket in diesen Raum
 *   alles andere         die Dateien des Spiels
 *
 * Das Spiel selbst läuft weiterhin im Browser. Ohne diesen Dienst – etwa auf
 * GitHub Pages – fehlt nur das Verbinden mehrerer Geräte.
 */

import { CODE_ALPHABET, CODE_LENGTH, normalizeCode } from '../js/room-protocol.js';

export { Room } from './room.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/raum' || url.pathname.startsWith('/raum/')) {
      return rooms(request, env, url);
    }
    // Die Dateien liefert Cloudflare aus, ohne hierher zu kommen. Übrig
    // bleiben die Startseite und Adressen, die es nicht gibt.
    if (url.pathname === '/') return env.ASSETS.fetch(new URL('/index.html', url));
    return env.ASSETS.fetch(request);
  },
};

async function rooms(request, env, url) {
  const origin = request.headers.get('Origin');
  if (origin && !isAllowed(origin, url, env)) {
    return new Response('Von dieser Seite aus nicht erlaubt.', { status: 403 });
  }
  const headers = origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : {};
  const json = (body, status = 200) => Response.json(body, { status, headers });

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });

  if (url.pathname === '/raum/status' && request.method === 'GET') {
    return json({ cabo: 1 });
  }

  const who = request.headers.get('CF-Connecting-IP') ?? 'unbekannt';

  if (url.pathname === '/raum' && request.method === 'POST') {
    if (!(await env.NEW_ROOMS.limit({ key: who })).success) {
      return json({ error: 'Zu viele neue Räume. Warte eine Minute.' }, 429);
    }
    // Dass ein Code schon vergeben ist, kommt praktisch nicht vor – aber zwei
    // Partien im selben Raum wären schlimm genug, um nachzusehen.
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = randomCode();
      const key = await env.ROOMS.getByName(code).open();
      if (key) return json({ code, key });
    }
    return json({ error: 'Gerade ist kein Raum frei.' }, 503);
  }

  const code = normalizeCode(url.pathname.slice('/raum/'.length));
  if (code && request.method === 'GET') {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return json({ error: 'Hier geht es nur per WebSocket weiter.' }, 426);
    }
    if (!(await env.CONNECTS.limit({ key: who })).success) {
      return json({ error: 'Zu viele Verbindungen. Warte eine Minute.' }, 429);
    }
    return env.ROOMS.getByName(code).fetch(request);
  }

  return json({ error: 'Das gibt es hier nicht.' }, 404);
}

/** Die eigene Seite immer, fremde nur aus der Liste in wrangler.jsonc. */
function isAllowed(origin, url, env) {
  if (origin === url.origin) return true;
  return String(env.ALLOWED_ORIGINS ?? '').split(/[\s,]+/).includes(origin);
}

function randomCode() {
  // 252 ist das größte Vielfache von 28 unter 256: Wer darüber liegt, wird
  // neu gewürfelt, sonst kämen die ersten Zeichen öfter vor.
  const fair = 256 - (256 % CODE_ALPHABET.length);
  let code = '';
  while (code.length < CODE_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      if (byte < fair && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
    }
  }
  return code;
}
