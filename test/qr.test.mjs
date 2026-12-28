/**
 * Tests des QR-Code-Erzeugers: node --test test/*.test.mjs
 *
 * Ein Dekoder wäre ein Fremdpaket, deshalb wird zweierlei geprüft: die
 * festen Muster, die jede Kamera zum Finden und Ausrichten braucht, und
 * einige vollständig festgehaltene Codes. Diese wurden beim Festhalten mit
 * fremden Dekodern (zxing-cpp, zbar, jsQR, OpenCV) gelesen – ändert sich
 * eine Matrix, muss sie erneut mit einem Dekoder geprüft werden.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { qrMatrix, qrSvg } from '../js/qr.js';

/** Höchste Bytezahl je Version 1 bis 10 laut Tabelle des Standards. */
const CAPACITY = {
  L: [17, 32, 53, 78, 106, 134, 154, 192, 230, 271],
  M: [14, 26, 42, 62, 84, 106, 122, 152, 180, 213],
};
const sizeOf = (version) => 17 + 4 * version;

/** Alle Versionen in beiden Stufen, jeweils randvoll. */
const everyVersion = Object.entries(CAPACITY).flatMap(([ecc, list]) => list.map((bytes, i) => ({
  ecc,
  version: i + 1,
  matrix: qrMatrix('a'.repeat(bytes), { ecc }),
})));

/** Matrix als Hex-Zeilen, höchstwertiges Bit = linke Spalte. */
const toHex = (matrix) => matrix.map((row) => BigInt(`0b${row.map(Number).join('')}`)
  .toString(16)
  .padStart(Math.ceil(row.length / 4), '0'));

/** Rest der BCH-Division – 0 heißt: ein gültiges Codewort. */
function remainder(bits, poly) {
  let rest = bits;
  while (rest.toString(2).length >= poly.toString(2).length) {
    rest ^= poly << (rest.toString(2).length - poly.toString(2).length);
  }
  return rest;
}

test('die Größe folgt der kleinsten Version, in die der Text passt', () => {
  for (const [ecc, list] of Object.entries(CAPACITY)) {
    list.forEach((bytes, i) => {
      const version = i + 1;
      assert.equal(qrMatrix('a'.repeat(bytes), { ecc }).length, sizeOf(version), `${version}-${ecc} randvoll`);
      if (version < 10) {
        assert.equal(qrMatrix('a'.repeat(bytes + 1), { ecc }).length, sizeOf(version + 1), `${version}-${ecc} + 1`);
      }
    });
  }
  assert.equal(qrMatrix('').length, sizeOf(1));
  for (const { matrix } of everyVersion) {
    assert.ok(matrix.every((row) => row.length === matrix.length && row.every((m) => typeof m === 'boolean')));
  }
});

test('gezählt werden UTF-8-Bytes, nicht Zeichen; ohne Angabe gilt Stufe M', () => {
  assert.equal(qrMatrix('ä'.repeat(7)).length, sizeOf(1)); // 14 Bytes
  assert.equal(qrMatrix(`${'ä'.repeat(7)}a`).length, sizeOf(2)); // 15 Bytes
  assert.deepEqual(qrMatrix('CABO'), qrMatrix('CABO', { ecc: 'M' }));
});

test('drei Suchmuster samt hellem Rand', () => {
  const finder = ['11111110', '10000010', '10111010', '10111010', '10111010', '10000010', '11111110', '00000000'];
  for (const { matrix, version, ecc } of everyVersion) {
    const n = matrix.length;
    finder.forEach((line, r) => {
      [...line].forEach((bit, c) => {
        const want = bit === '1';
        const where = `${version}-${ecc} bei ${r}/${c}`;
        assert.equal(matrix[r][c], want, `oben links ${where}`);
        assert.equal(matrix[r][n - 1 - c], want, `oben rechts ${where}`);
        assert.equal(matrix[n - 1 - r][c], want, `unten links ${where}`);
      });
    });
  }
});

test('Zeitlinien wechseln Modul für Modul, das feste dunkle Modul sitzt', () => {
  for (const { matrix, version, ecc } of everyVersion) {
    const n = matrix.length;
    for (let i = 8; i < n - 8; i += 1) {
      assert.equal(matrix[6][i], i % 2 === 0, `${version}-${ecc} waagerecht ${i}`);
      assert.equal(matrix[i][6], i % 2 === 0, `${version}-${ecc} senkrecht ${i}`);
    }
    assert.equal(matrix[n - 8][8], true);
  }
});

test('Formatinformation: zweimal gleich, gültig und mit der richtigen Stufe', () => {
  for (const { matrix, version, ecc } of everyVersion) {
    const n = matrix.length;
    // Plätze von Bit 0 bis Bit 14 als [Zeile, Spalte].
    const first = [
      [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8],
      [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
    ];
    const second = first.map((_, i) => (i < 8 ? [8, n - 1 - i] : [n - 15 + i, 8]));
    const read = (places) => places.reduce((bits, [r, c], i) => bits | (Number(matrix[r][c]) << i), 0);

    assert.equal(read(first), read(second), `${version}-${ecc}: beide Kopien`);
    const bits = read(first) ^ 0x5412;
    assert.equal(remainder(bits, 0x537), 0, `${version}-${ecc}: BCH-Prüfbits`);
    assert.equal(bits >> 13, ecc === 'L' ? 1 : 0, `${version}-${ecc}: Stufe`);
  }
});

test('ab Version 7 steht die Versionsnummer zweimal im Code', () => {
  for (const { matrix, version, ecc } of everyVersion.filter((c) => c.version >= 7)) {
    const n = matrix.length;
    let topRight = 0;
    let bottomLeft = 0;
    for (let i = 0; i < 18; i += 1) {
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      topRight |= Number(matrix[a][b]) << i;
      bottomLeft |= Number(matrix[b][a]) << i;
    }
    assert.equal(topRight, bottomLeft, `${version}-${ecc}`);
    assert.equal(topRight >> 12, version, `${version}-${ecc}`);
    assert.equal(remainder(topRight, 0x1f25), 0, `${version}-${ecc}: BCH-Prüfbits`);
  }
});

const FIXED = [
  {
    name: 'Beitritts-Link, Version 4-M',
    text: 'https://cabo.ilianos1.workers.dev/multi.html#r=K7PM4X',
    ecc: 'M',
    rows: [
      '1fdeed27f 1045d6941 17495895d 175a3905d 17591ef5d 10542b141',
      '1fd55557f 001209b00 11723aff9 07a97938e 1679f5748 012492d81',
      '075b92bd9 081b45ea8 1de3a5bf6 191b3dfd0 036bd8f52 061874a8c',
      '0d76a9aea 171aaf862 135345579 1fb95aaaa 047894e32 06be0cbc2',
      '195f6bdf9 001cf8916 1fdea455a 104953910 1751709f9 17420677c',
      '174461e70 1040fb940 1fd3cbfc1',
    ],
  },
  {
    name: 'Umlaute und Emoji, Version 2-M',
    text: 'Grüße vom Tisch 🃏',
    ecc: 'M',
    rows: [
      '1fcc07f 1042241 175ea5d 175bc5d 175055d 105f341',
      '1fd557f 001f800 17c227c 0901d29 1475f96 0024cac',
      '14d63f5 1929126 145cb8b 17b1ec6 16f51fb 001cb19',
      '1fcbd57 105e51c 175e3f3 1755a57 175cc05 1045861',
      '1fdd46f',
    ],
  },
  {
    name: 'langer Link, Version 7-L (mit Versionsinformation)',
    text: 'https://cabo.ilianos1.workers.dev/multi.html#r=K7PM4X&name=J%C3%BCrgen&tisch=Woh'
      + 'nzimmer&platz=3&runde=12&punkte=100&regeln=haus&sprache=de',
    ecc: 'L',
    rows: [
      '1fd1a8bb717f 1047e3c3d241 175e1870925d 1750b5f8e35d 175d27fd1f5d 104b6f1d6841',
      '1fd55555557f 000d23116c00 1e525bf9499d 042313a8d3bb 1cca9409df0f 17a7e8e2d7aa',
      '18c03cbc2c0a 098d289d0ad8 12d28b0f4bf0 1421a62bf9fc 1f5063f6bfa4 180b16b186b5',
      '027a81342762 178e0f0dca91 0dfd21f1eff4 171bc31ad315 0558b1505757 151edb16b511',
      '0bfbe5f8e3fb 16127aec234e 12ea0a4ef208 12b11f7df66c 1e69c384979c 1b9cf1b18cf7',
      '025939060e92 0cbfcd090c0a 0ad4becb40a4 0722a7005389 01472912dce3 0f3b1d469f7b',
      '1354a5f6c9f1 0014a516bb17 1fcb7155d15c 10454f11b316 174489fa7dfe 1750abd39fce',
      '175f345d3f8d 1052b47b6af1 1fd50261aee4',
    ],
  },
];

for (const { name, text, ecc, rows } of FIXED) {
  test(`festgehaltene Matrix: ${name}`, () => {
    assert.deepEqual(toHex(qrMatrix(text, { ecc })), rows.join(' ').split(' '));
  });
}

// Je Maske ein kleiner Code (Version 1-M), Zeilen zu je sechs Hex-Ziffern
// aneinandergehängt. Der Index in der Liste ist die Nummer der Maske.
const MASKED = [
  ['Cabo 2', // Maske 0
    '1fc77f105e4117455d17465d17575d104e411fd57f000800154d121592ab135'
    + '2ef1f83b1194ee100146a1fc913104873175953174a961752d9104faa1fd6d3'],
  ['Cabo 35', // Maske 1
    '1fd37f104041175d5d174b5d174b5d105b411fd57f000d00146425118ac10f7'
    + '3b50396eb0d63db0010301fdc7910453b174479174efc1753b31042c01fdff9'],
  ['Cabo 9', // Maske 2
    '1fcb7f10494117505d17575d175f5d1055411fd57f001b0017c57c1eb925045'
    + 'a9e09803f094e90001be41fc562105bcd1755321759181752a81040241fd6a2'],
  ['Cabo 1', // Maske 3
    '1fd57f10544117495d175f5d17485d1044411fd57f00180016ec4b01a5250b5'
    + '1f305a5890eee900010891fd8d4105fcd174a4f175cae1756a81047491fdf14'],
  ['Cabo 10', // Maske 4
    '1fd37f10454117435d17585d17555d1052411fd57f001b001176f90eb30617f'
    + 'a721490f30d4dc3001df71fd9be104713175a41174f3b174e741044f81fd1c1'],
  ['Cabo 59', // Maske 5
    '1fc77f105441175e5d17545d17495d104e411fd57f0010001056ce06a394167'
    + 'd6e1b8bef16cfeb0011341fcaa210447e174a821743f81743b31047c41fd922'],
  ['Cabo 3', // Maske 6
    '1fda7f105941175c5d17495d17555d104b411fd57f000b0013f997033954046'
    + '4d702260715404b0017071fd1f0105fac17536b175b20174873104cc71fde30'],
  ['Cabo 24', // Maske 7
    '1fcb7f10424117415d17435d174d5d105b411fd57f00030012d4a014986b1e5'
    + '18d173228104971001a081fc09a1053b1174241175e1f174919104cf81fdb1a'],
];

test('jede der acht Masken: gewählt und angewandt wie festgehalten', () => {
  MASKED.forEach(([text, hex], mask) => {
    const matrix = qrMatrix(text);
    // Die Maskennummer sind die Formatbits 10 bis 12 (Zeile 8, Spalten 4, 3, 2).
    const read = [4, 3, 2].reduce((sum, col, i) => sum | (Number(matrix[8][col]) << i), 0) ^ (0x5412 >> 10 & 7);
    assert.equal(read, mask, text);
    assert.equal(toHex(matrix).join(''), hex, text);
  });
});

test('zu lange Texte und falsche Angaben werden auf Deutsch abgelehnt', () => {
  assert.throws(() => qrMatrix('a'.repeat(214)), /zu lang \(214 Bytes, höchstens 213 bei Stufe M\)/);
  assert.throws(() => qrMatrix('a'.repeat(272), { ecc: 'L' }), /zu lang \(272 Bytes, höchstens 271 bei Stufe L\)/);
  assert.throws(() => qrMatrix('CABO', { ecc: 'H' }), /nur L und M/);
  assert.throws(() => qrMatrix(undefined), /muss ein Text sein/);
  assert.throws(() => qrSvg('CABO', { margin: -1 }), /Rand/);
});

test('das SVG zeichnet genau die Matrix, mit Ruhezone auf weißem Grund', () => {
  const text = 'https://cabo.ilianos1.workers.dev/multi.html#r=K7PM4X';
  const matrix = qrMatrix(text);
  for (const margin of [4, 0]) {
    const svg = qrSvg(text, { margin });
    const size = matrix.length + 2 * margin;
    assert.match(svg, new RegExp(`^<svg [^>]*viewBox="0 0 ${size} ${size}"`));
    assert.match(svg, /shape-rendering="crispEdges" role="img"/);
    assert.match(svg, new RegExp(`<rect width="${size}" height="${size}" fill="#fff"/>`));
    assert.equal(svg.match(/<path /g).length, 1);
    assert.doesNotMatch(svg, /<title>/);

    const drawn = matrix.map((row) => row.map(() => false));
    for (const [, x, y, width] of svg.match(/ d="([^"]*)"/)[1].matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      for (let i = 0; i < Number(width); i += 1) drawn[y - margin][Number(x) - margin + i] = true;
    }
    assert.deepEqual(drawn, matrix);
  }
});

test('der Titel wird maskiert', () => {
  const svg = qrSvg('CABO', { title: 'Tisch </title><script>"Anna" & \'Bea\'\u0000' });
  assert.ok(svg.includes(
    '<title>Tisch &#60;/title&#62;&#60;script&#62;&#34;Anna&#34; &#38; &#39;Bea&#39;</title>',
  ));
  assert.doesNotMatch(svg, /<script/);
});
