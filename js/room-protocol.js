/**
 * Was Raum-Dienst und Geräte gleich wissen müssen.
 *
 * Der Dienst (`worker/`) und der Browser (`js/room.js`) lesen beide diese
 * Datei. Stünden die Zahlen auf jeder Seite für sich, würde ein Gerät
 * irgendwann einen Schlussgrund falsch deuten und sich endlos neu verbinden.
 */

/** Zeichen für Raum-Codes: ohne 0/O und 1/I, ohne Vokale – so entsteht kein Wort. */
export const CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ23456789';
export const CODE_LENGTH = 6;

const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

/** „k7p m4x“ -> „K7PM4X“, Unsinn -> null. */
export function normalizeCode(text) {
  const code = String(text ?? '').toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

/** Zum Vorlesen in zwei Hälften: „K7P M4X“. */
export function formatCode(code) {
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}

/** Kennung eines Geräts: zufällig, vom Gerät selbst gewählt. */
export const DEVICE_ID = /^[a-z0-9-]{8,40}$/;

export const LIMITS = {
  devices: 12, // sechs Spieler, dazu Luft für Wechsel
  hostMessage: 96 * 1024, // die größte Sicht (Rundenende) wiegt rund 20 kB
  deviceMessage: 4 * 1024, // eine Absicht ist ein paar Dutzend Zeichen
};

/** Warum der Dienst eine Leitung beendet (WebSocket-Schlussgründe ab 4000). */
export const CLOSE = {
  PROTOCOL: 4000, // unverständliche Nachricht
  REPLACED: 4001, // dieselbe Kennung hat sich neu verbunden
  FULL: 4003, // kein Platz mehr im Raum
  UNKNOWN: 4004, // diesen Raum gibt es nicht (mehr)
  NOT_HOST: 4005, // falscher Gastgeber-Schlüssel
  TOO_MUCH: 4008, // zu groß oder zu schnell
  SILENT: 4009, // zu lange kein Lebenszeichen
  ENDED: 4010, // Zeit abgelaufen, der Raum ist geschlossen
};

/**
 * Bei diesen Gründen hat ein neuer Versuch keinen Sinn. Alles andere –
 * auch ein Abbruch ohne Grund – ist ein Wackler, und das Gerät versucht es
 * weiter.
 */
export const FINAL = new Set([
  CLOSE.PROTOCOL,
  CLOSE.REPLACED,
  CLOSE.FULL,
  CLOSE.UNKNOWN,
  CLOSE.NOT_HOST,
  CLOSE.ENDED,
]);

/**
 * Lebenszeichen.
 *
 * Ein Handy im Flugmodus verabschiedet sich nicht, und seine Leitung sieht
 * noch lange offen aus – von beiden Seiten. Darum meldet sich jedes Gerät
 * regelmäßig, und zwar auch dann, wenn gerade viel bei ihm ankommt: Dass
 * etwas abgeschickt wurde, heißt nicht, dass jemand es liest. Bleibt es
 * länger als `SILENCE` still, gilt es als weg. Zwei Lebenszeichen dürfen
 * dabei verloren gehen, eins ist unterwegs.
 */
export const BEAT = 15 * 1000;
export const SILENCE = 40 * 1000;

/** Vom Handy. Der Dienst antwortet, ohne dafür aufzuwachen. */
export const PING = 'ping';
export const PONG = 'pong';
