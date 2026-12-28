/**
 * QR-Code – damit ein Handy dem Tisch beitreten kann, ohne zu tippen.
 *
 * Das Tablet zeigt den Beitritts-Link als Code, die Handy-Kamera liest ihn.
 * Umgesetzt ist nur der Ausschnitt von ISO/IEC 18004, den ein Link braucht:
 * Byte-Modus (UTF-8), Versionen 1 bis 10, Fehlerkorrektur L und M.
 * Die Datei ist rein – Text rein, Matrix oder SVG-Text raus – und kennt kein
 * DOM. Ein Feld ("Modul") ist `true`, wenn dunkel; adressiert als [Zeile][Spalte].
 */

// Aufteilung je Version (Index 0 = Version 1) aus der Tabelle des Standards:
// [Prüfbytes je Block, Anzahl der Blöcke].
const BLOCKS = {
  L: [[7, 1], [10, 1], [15, 1], [20, 1], [26, 1], [18, 2], [20, 2], [24, 2], [30, 2], [18, 4]],
  M: [[10, 1], [16, 1], [26, 1], [18, 2], [24, 2], [16, 4], [18, 4], [22, 4], [22, 5], [26, 5]],
};
/** Alle Codewörter (Daten und Prüfbytes) je Version. */
const TOTAL = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
/** Mittelpunkte der Ausrichtungsmuster je Version, für Zeilen wie Spalten. */
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
/** Kennung der Fehlerkorrektur-Stufe in der Formatinformation. */
const ECC_BITS = { L: 0b01, M: 0b00 };

/** Die acht Masken (Zeile r, Spalte c): `true` heißt, das Datenmodul wird umgedreht. */
const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0,
  (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

// Rechnen im Körper GF(256) mit dem Polynom x^8+x^4+x^3+x^2+1: über
// Logarithmentafeln wird aus dem Multiplizieren ein Addieren.
const EXP = new Uint8Array(255);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i += 1) {
  EXP[i] = x;
  LOG[x] = i;
  x = x & 0x80 ? (x << 1) ^ 0x11d : x << 1;
}
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

/** Prüfbytes eines Blocks: Rest der Division durch das Generatorpolynom. */
function eccBytes(data, count) {
  // Generator (x - a^0)(x - a^1)…; höchste Potenz zuerst.
  let gen = [1];
  for (let i = 0; i < count; i += 1) {
    const next = [...gen, 0];
    gen.forEach((g, j) => { next[j + 1] ^= mul(g, EXP[i]); });
    gen = next;
  }
  const rest = new Array(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift();
    rest.push(0);
    for (let j = 0; j < count; j += 1) rest[j] ^= mul(gen[j + 1], factor);
  }
  return rest;
}

/** Datenbytes: alle Codewörter ohne die Prüfbytes. */
const dataLength = (version, ecc) => {
  const [perBlock, blocks] = BLOCKS[ecc][version - 1];
  return TOTAL[version - 1] - perBlock * blocks;
};
/** Bits für die Längenangabe im Byte-Modus. */
const lengthBits = (version) => (version < 10 ? 8 : 16);
/** So viele Bytes Nutzlast passen hinein (Modus und Länge abgezogen). */
const capacity = (version, ecc) => Math.floor((dataLength(version, ecc) * 8 - 4 - lengthBits(version)) / 8);

/** Verpackt die Nutzlast in genau so viele Codewörter, wie die Version fasst. */
function dataCodewords(bytes, version, ecc) {
  const size = dataLength(version, ecc);
  const bits = [];
  const put = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
  put(0b0100, 4); // Byte-Modus
  put(bytes.length, lengthBits(version));
  for (const b of bytes) put(b, 8);
  // Endekennung (höchstens vier Nullen), dann auf ganze Bytes auffüllen.
  put(0, Math.min(4, size * 8 - bits.length));
  put(0, (8 - (bits.length % 8)) % 8);

  const words = [];
  for (let i = 0; i < bits.length; i += 8) words.push(Number.parseInt(bits.slice(i, i + 8).join(''), 2));
  // Der Standard schreibt für den freien Platz zwei Füllbytes im Wechsel vor.
  for (let pad = 0xec; words.length < size; pad ^= 0xec ^ 0x11) words.push(pad);
  return words;
}

/**
 * Teilt in Blöcke, rechnet die Prüfbytes und verschränkt alles spaltenweise –
 * ein Fleck auf dem Code trifft so jeden Block nur ein wenig.
 */
function interleave(words, version, ecc) {
  const [perBlock, count] = BLOCKS[ecc][version - 1];
  const short = Math.floor(words.length / count);
  const firstLong = count - (words.length % count); // die hinteren sind 1 länger
  const data = [];
  for (let i = 0, start = 0; i < count; i += 1) {
    const length = short + (i < firstLong ? 0 : 1);
    data.push(words.slice(start, start + length));
    start += length;
  }
  const checks = data.map((block) => eccBytes(block, perBlock));

  const out = [];
  for (const blocks of [data, checks]) {
    const longest = blocks[blocks.length - 1].length;
    for (let i = 0; i < longest; i += 1) {
      for (const block of blocks) if (i < block.length) out.push(block[i]);
    }
  }
  return out;
}

/** Hängt an `value` die BCH-Prüfbits zum Generator `poly` an. */
function bch(value, poly) {
  const degree = 31 - Math.clz32(poly);
  let rest = value << degree;
  while (rest >>> degree) rest ^= poly << (31 - Math.clz32(rest) - degree);
  return (value << degree) | rest;
}

/** Schreibt Stufe und Maske in beide Kopien der Formatinformation. */
function drawFormat(modules, ecc, mask) {
  const n = modules.length;
  const bits = bch((ECC_BITS[ecc] << 3) | mask, 0x537) ^ 0x5412;
  for (let i = 0; i < 15; i += 1) {
    const dark = ((bits >>> i) & 1) === 1;
    // Erste Kopie: um das Suchmuster oben links, die Zeitlinien ausgelassen.
    if (i < 8) modules[i < 6 ? i : i + 1][8] = dark;
    else modules[8][i === 8 ? 7 : 14 - i] = dark;
    // Zweite Kopie: verteilt auf oben rechts und unten links.
    if (i < 8) modules[8][n - 1 - i] = dark;
    else modules[n - 15 + i][8] = dark;
  }
  modules[n - 8][8] = true; // das immer dunkle Modul
}

/** Leere Matrix mit allen festen Mustern; `fixed` merkt, was keine Daten sind. */
function skeleton(version) {
  const n = 17 + 4 * version;
  const modules = Array.from({ length: n }, () => new Array(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, dark) => { modules[r][c] = dark; fixed[r][c] = true; };
  /** Konzentrische Quadrate um (r, c); `light` nennt die hellen Ringe. */
  const rings = (r, c, radius, light) => {
    for (let y = -radius; y <= radius; y += 1) {
      for (let x = -radius; x <= radius; x += 1) {
        if (r + y < 0 || r + y >= n || c + x < 0 || c + x >= n) continue;
        set(r + y, c + x, !light.includes(Math.max(Math.abs(x), Math.abs(y))));
      }
    }
  };

  // Zeitlinien zuerst – die Suchmuster überschreiben ihre Enden.
  for (let i = 0; i < n; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  // Drei Suchmuster samt hellem Trennrand (Ring 4).
  rings(3, 3, 4, [2, 4]);
  rings(3, n - 4, 4, [2, 4]);
  rings(n - 4, 3, 4, [2, 4]);

  const centers = ALIGN[version - 1];
  const last = centers.length - 1;
  centers.forEach((r, i) => centers.forEach((c, j) => {
    // Die drei Ecken mit Suchmuster bleiben frei.
    if ((i === 0 && (j === 0 || j === last)) || (i === last && j === 0)) return;
    rings(r, c, 2, [1]);
  }));

  // Plätze der Formatinformation reservieren; der Inhalt folgt mit der Maske.
  for (let i = 0; i < 9; i += 1) if (i !== 6) { set(8, i, false); set(i, 8, false); }
  for (let i = 0; i < 8; i += 1) { set(8, n - 1 - i, false); set(n - 1 - i, 8, false); }

  // Ab Version 7 steht die Versionsnummer zweimal im Code (6 x 3 Module).
  const info = version >= 7 ? bch(version, 0x1f25) : 0;
  for (let i = 0; version >= 7 && i < 18; i += 1) {
    const dark = ((info >>> i) & 1) === 1;
    const [a, b] = [Math.floor(i / 3), n - 11 + (i % 3)];
    set(a, b, dark);
    set(b, a, dark);
  }
  return { modules, fixed };
}

/**
 * Legt die Bits in Doppelspalten von rechts nach links, abwechselnd hinauf
 * und hinunter. Übrige Restmodule bleiben hell.
 */
function placeData(modules, fixed, words) {
  const n = modules.length;
  let bit = 0;
  let upward = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right = 5; // die senkrechte Zeitlinie zählt nicht mit
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (const c of [right, right - 1]) {
        if (fixed[r][c]) continue;
        modules[r][c] = bit < words.length * 8 && ((words[bit >>> 3] >>> (7 - (bit % 8))) & 1) === 1;
        bit += 1;
      }
    }
    upward = !upward;
  }
}

/** Strafpunkte nach den vier Regeln des Standards – je weniger, desto lesbarer. */
function penalty(modules) {
  const n = modules.length;
  let score = 0;
  let darkCount = 0;
  const columns = modules.map((_, c) => modules.map((row) => row[c]));

  for (const line of [...modules, ...columns]) {
    const text = line.map(Number).join('');
    // Regel 1: fünf oder mehr gleiche Module in Folge.
    for (const [run] of text.matchAll(/0{5,}|1{5,}/g)) score += run.length - 2;
    // Regel 3: sieht aus wie ein Suchmuster. Der Rand außen zählt als hell.
    const padded = `0000${text}0000`;
    for (let i = 4; i <= padded.length - 11; i += 1) {
      if (!padded.startsWith('1011101', i)) continue;
      if (padded.startsWith('0000', i - 4) || padded.startsWith('0000', i + 7)) score += 40;
    }
  }
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const dark = modules[r][c];
      if (dark) darkCount += 1;
      // Regel 2: einfarbige 2x2-Blöcke.
      if (r && c && [modules[r - 1][c], modules[r][c - 1], modules[r - 1][c - 1]].every((m) => m === dark)) score += 3;
    }
  }
  // Regel 4: je volle 5 % Abstand zur Hälfte dunkel.
  return score + 10 * Math.floor(Math.abs((darkCount * 20) / (n * n) - 10));
}

/**
 * Baut den QR-Code in der kleinsten passenden Version.
 *
 * @returns {boolean[][]} Zeilen aus Modulen (true = dunkel), ohne Ruhezone
 */
export function qrMatrix(text, { ecc = 'M' } = {}) {
  if (typeof text !== 'string') throw new TypeError('QR-Code: Der Inhalt muss ein Text sein.');
  if (!Object.hasOwn(BLOCKS, ecc)) throw new RangeError(`QR-Code: Fehlerkorrektur „${ecc}“ gibt es nicht – nur L und M.`);
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && bytes.length > capacity(version, ecc)) version += 1;
  if (version > 10) {
    const max = capacity(10, ecc);
    throw new RangeError(`QR-Code: Der Text ist zu lang (${bytes.length} Bytes, höchstens ${max} bei Stufe ${ecc}).`);
  }

  const { modules, fixed } = skeleton(version);
  placeData(modules, fixed, interleave(dataCodewords(bytes, version, ecc), version, ecc));

  // Alle acht Masken probieren und die mit den wenigsten Strafpunkten nehmen.
  const candidates = MASKS.map((flips, mask) => {
    const masked = modules.map((row, r) => row.map((dark, c) => (fixed[r][c] ? dark : dark !== flips(r, c))));
    drawFormat(masked, ecc, mask);
    return { masked, score: penalty(masked) };
  });
  // Bei Gleichstand bleibt es bei der Maske mit der kleineren Nummer.
  return candidates.reduce((best, next) => (next.score < best.score ? next : best)).masked;
}

/** Text für XML: verbotene Zeichen weg, Sonderzeichen maskiert. */
const escapeXml = (value) => String(value)
  .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
  .replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * Derselbe Code als eigenständiges SVG: schwarzer Pfad auf weißem Grund.
 *
 * `margin` ist die helle Ruhezone in Modulen (der Standard verlangt 4).
 */
export function qrSvg(text, { ecc = 'M', margin = 4, title = '' } = {}) {
  if (!Number.isInteger(margin) || margin < 0) throw new RangeError('QR-Code: Der Rand muss eine ganze Zahl ab 0 sein.');
  const modules = qrMatrix(text, { ecc });
  const size = modules.length + 2 * margin;

  // Nebeneinanderliegende dunkle Module werden zu einem Rechteck.
  let path = '';
  modules.forEach((row, r) => {
    for (let c = 0; c < row.length; c += 1) {
      if (!row[c]) continue;
      let width = 1;
      while (row[c + width]) width += 1;
      path += `M${c + margin} ${r + margin}h${width}v1h-${width}z`;
      c += width;
    }
  });

  const caption = title ? `<title>${escapeXml(title)}</title>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges" role="img">`
    + `${caption}<rect width="${size}" height="${size}" fill="#fff"/><path fill="#000" d="${path}"/></svg>`;
}
