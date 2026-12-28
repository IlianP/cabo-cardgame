/**
 * Eine echte Partie mit Tablet und Handys – im Browser, über den Raum-Dienst.
 *
 *   node tools/room-check.mjs                 startet den Dienst selbst (wrangler)
 *   node tools/room-check.mjs --shots ordner  legt Bilder der wichtigsten Momente ab
 *   node tools/room-check.mjs --url https://… prüft eine laufende Fassung
 *
 * Gespielt wird ausschließlich über die Oberfläche: Hier wird getippt und
 * gehalten, nie ein Spielzustand angefasst. Dabei passiert alles, was am
 * Tisch auch passiert – ein Handy schläft ein, das Tablet lädt neu, jemand
 * nimmt ein anderes Handy.
 *
 * Warum nicht unter `npm test`: Es braucht wrangler und einen Browser, und
 * das Projekt soll ohne Abhängigkeiten auskommen.
 */

import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { loadPlaywright } from './playwright.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const option = (name) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? null : process.argv[at + 1];
};
const shots = option('shots');
const NAMES = ['Anna', 'Bea', 'Cem'];

// ----------------------------------------------------------------- Dienst

async function freePort() {
  const probe = createServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const { port } = probe.address();
  await new Promise((done) => probe.close(done));
  return port;
}

/** Den Dienst lokal starten. WRANGLER erlaubt einen eigenen Pfad. */
async function startService() {
  const port = await freePort();
  const [command, ...first] = (process.env.WRANGLER ?? 'npx --yes wrangler@4').split(' ');
  const args = [...first, 'dev', '--port', String(port), '--ip', '127.0.0.1'];
  const child = spawn(command, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const url = `http://127.0.0.1:${port}`;
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGTERM'); // samt workerd, das wrangler startet
    } catch {
      /* schon weg */
    }
  };
  for (let i = 0; i < 120; i++) {
    if (child.exitCode != null) break;
    const up = await fetch(`${url}/raum/status`).then((r) => r.ok, () => false);
    if (up) return { url, stop };
    await new Promise((done) => setTimeout(done, 500));
  }
  stop();
  throw new Error(`Der Raum-Dienst startet nicht:\n${output.slice(-2000)}`);
}

// ----------------------------------------------------------------- Geräte

const { chromium } = loadPlaywright();
const service = option('url') ? { url: option('url'), stop: () => {} } : await startService();
const browser = await chromium.launch(
  process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {},
);
const problems = [];

/** Ein eigenes Gerät: eigener Speicher, eigene Bildschirmgröße. */
async function device(name, options) {
  const context = await browser.newContext({ locale: 'de-DE', ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`${name}: ${e.message}`));
  page.on('console', (m) => {
    // Abgerissene Leitungen meldet der Browser selbst – die sind Absicht.
    if (m.type() === 'error' && !/WebSocket|ERR_INTERNET|Failed to load/.test(m.text())) {
      problems.push(`${name}: ${m.text()}`);
    }
  });
  return { name, context, page };
}

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const TABLET = { viewport: { width: 1180, height: 820 }, hasTouch: true };

async function shot(page, name) {
  if (!shots) return;
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

const visible = (page, selector) => page.locator(selector).isVisible();
const step = (text) => console.log(`✓ ${text}`);

// ------------------------------------------------------------------ Spielen

/**
 * Tut auf einem Handy genau eine Sache, wenn es etwas zu tun gibt.
 * `wish` sagt, was gerade gezeigt werden soll; sonst spielt es einfach weiter.
 */
async function play(page, wish = {}) {
  if (await visible(page, '#reveal')) {
    const card = page.locator('#reveal-cards .card').first();
    if (await page.locator('#reveal-ok').isDisabled()) {
      assert.equal(await card.locator('.card-num').count(), 0, 'verdeckt, bis der Finger daraufliegt');
      const box = await card.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await card.locator('.card-num').first().waitFor();
      await wish.onPeek?.(page);
      await page.mouse.up();
      await page.waitForFunction(() => !document.querySelector('#reveal-cards .card-num'));
    }
    await page.locator('#reveal-ok').click();
    return 'reveal';
  }
  if (await visible(page, '#modal')) return null; // Abrechnung

  const button = (label) => page.locator('#h-buttons .btn', { hasText: label });
  const prompt = await page.locator('#h-prompt').innerText();
  const own = page.locator('#h-cards .card--target');
  const other = page.locator('#h-others .card--target');

  if (/^Sieh dir/.test(prompt)) {
    await own.first().click();
    return 'peek';
  }
  if (/Du bist dran|Dein letzter Zug/.test(prompt)) {
    if (wish.cabo && (await button('Cabo rufen').isEnabled())) {
      await button('Cabo rufen').click();
      await page.locator('#modal-actions .btn--danger').click();
      return 'cabo';
    }
    await (wish.fromPile ? page.locator('#h-piles .pile').first() : button('Karte ziehen')).click();
    return 'draw';
  }
  if (/Tippe auf eine deiner Karten, um zu tauschen/.test(prompt)) {
    if (wish.swap) await own.nth(wish.swap - 1).click();
    else await button('Abwerfen').click();
    return 'drop';
  }
  if (/^Peek/.test(prompt)) {
    await own.first().click();
    return 'power-peek';
  }
  if (/^Spy/.test(prompt)) {
    assert.equal(await own.count(), 0, 'Spy: eigene Karten sind nicht antippbar');
    await wish.onSpy?.(page);
    await other.first().click();
    return 'power-spy';
  }
  if (/^Swap: Wähle zuerst/.test(prompt)) {
    await own.first().click();
    return 'power-swap-own';
  }
  if (/^Swap: Wähle jetzt/.test(prompt)) {
    await wish.onSwap?.(page);
    await other.last().click();
    return 'power-swap';
  }
  return null;
}

/** Reihum spielen, bis `until` zutrifft. Zählt mit, was vorkam. */
async function playUntil(phones, until, wish = {}, limit = 400) {
  const done = {};
  for (let i = 0; i < limit; i++) {
    if (await until(done)) return done;
    let acted = false;
    for (const phone of phones) {
      const what = await play(phone.page, wish);
      if (!what) continue;
      done[what] = (done[what] ?? 0) + 1;
      acted = true;
      break;
    }
    await phones[0].page.waitForTimeout(acted ? 40 : 120);
  }
  throw new Error(`Hängt: ${JSON.stringify(done)}`);
}

async function sitDown(phone, link, name) {
  await phone.page.goto(link);
  await phone.page.locator('#seat-list .seat-choice', { hasText: name }).click();
  await phone.page.locator('#screen-hand').waitFor();
}

// ------------------------------------------------------------------ Ablauf

try {
  const table = await device('Tablet', TABLET);
  await table.page.goto(`${service.url}/multi.html`);
  for (const [i, name] of NAMES.entries()) await table.page.locator(`[data-name="${i}"]`).fill(name);
  await shot(table.page, '01-tablet-start');
  await table.page.locator('#btn-be-table').click();
  await table.page.locator('#t-qr svg').waitFor();
  const code = (await table.page.locator('#t-code-text').innerText()).replace(' ', '');
  const link = `${service.url}/multi.html#r=${code}`;
  step(`Tisch eröffnet, Raum ${code}`);

  const phones = [];
  for (const name of NAMES) phones.push(await device(name, PHONE));
  await sitDown(phones[0], link, 'Anna');
  await shot(table.page, '02-tablet-warteraum');
  await phones[1].page.goto(link);
  await phones[1].page.locator('.seat-choice').first().waitFor();
  await shot(phones[1].page, '03-handy-platzwahl');
  await sitDown(phones[1], link, 'Bea');
  assert.equal(await visible(table.page, '#t-lobby'), true, 'Cem fehlt noch');
  await sitDown(phones[2], link, 'Cem');
  await table.page.locator('#t-board').waitFor();
  step('Drei Handys sitzen, die Partie beginnt von selbst');

  // --- Startkarten und erste Züge, bis Spy und Swap vorkamen
  let peeked = false;
  let spied = false;
  let swapped = false;
  const wish = {
    fromPile: true,
    onPeek: async (page) => {
      if (!peeked) await shot(page, '04-handy-startkarte');
      peeked = true;
    },
    onSpy: async (page) => {
      if (!spied) await shot(page, '06-handy-spy');
      spied = true;
    },
    onSwap: async (page) => {
      if (!swapped) await shot(page, '07-handy-swap');
      swapped = true;
    },
  };
  await playUntil(phones, async (d) => d.draw >= 1 || false, wish);
  await shot(table.page, '05-tablet-zug');
  const seen = await playUntil(phones, async (d) => d['power-spy'] && d['power-swap'], wish);
  step(`Kartenkräfte über die Handys gespielt: ${JSON.stringify(seen)}`);

  // --- Kein Gerät kennt fremde Karten
  for (const { page, name } of phones) {
    const faces = await page.locator('#h-others .card--up:not(.card--open)').count();
    assert.equal(faces, 0, `${name} sieht keine fremde Karte`);
  }

  // --- Ein Handy schläft ein und kommt zurück
  await phones[1].context.setOffline(true);
  await phones[1].page.evaluate(() => window.dispatchEvent(new Event('online'))); // aufwachen, Netz fehlt
  await phones[1].page.locator('#line').waitFor({ timeout: 15000 });
  await shot(phones[1].page, '08-handy-ohne-netz');
  const asleep = Date.now();
  await table.page.locator('.seat', { hasText: 'Bea' }).locator('.tag--quiet').waitFor({ timeout: 90000 });
  const noticed = Math.round((Date.now() - asleep) / 1000);
  assert.equal(await visible(table.page, '#t-lobby'), false, 'die Partie fällt nicht in den Warteraum zurück');
  await phones[1].context.setOffline(false);
  await phones[1].page.evaluate(() => window.dispatchEvent(new Event('online')));
  await phones[1].page.locator('#line').waitFor({ state: 'hidden', timeout: 15000 });
  await table.page.locator('.tag--quiet').waitFor({ state: 'detached' });
  step(`Handy ohne Netz: Streifen, nach ${noticed} s „schläft“ am Tisch, danach von selbst zurück`);

  // --- Handy neu laden: kein zweites „Wer bist du?“
  await phones[2].page.reload();
  await phones[2].page.locator('#screen-hand').waitFor();
  assert.equal(await phones[2].page.locator('#h-who').innerText(), 'Cem');
  step('Handy neu geladen: sitzt sofort wieder am eigenen Platz');

  // --- Tablet neu laden: Partie fortsetzen im selben Raum
  const seats = () => table.page.locator('#t-seats .seat-name').allInnerTexts();
  const before = await seats();
  await table.page.reload();
  await table.page.locator('#btn-resume').waitFor();
  await shot(table.page, '09-tablet-fortsetzen');
  await table.page.locator('#btn-resume').click();
  await table.page.locator('#t-board').waitFor();
  await table.page.waitForFunction(() => !document.querySelector('#t-seats .tag--quiet'), null, {
    timeout: 15000,
  });
  assert.deepEqual(await seats(), before, 'gleiche Runde, gleiche Punkte');
  for (const { page } of phones) assert.equal(await visible(page, '#screen-hand'), true);
  step('Tablet neu geladen: Partie, Raum und Handys sind noch da');

  // --- Anderes Handy übernimmt den Platz
  const spare = await device('Beas Ersatz', PHONE);
  await spare.page.goto(link);
  await spare.page.locator('.seat-choice', { hasText: 'Bea' }).click();
  await spare.page.locator('#screen-hand').waitFor();
  await phones[1].page.locator('#screen-seat').waitFor();
  phones[1] = spare;
  step('Neues Handy übernimmt den Platz, das alte erfährt es');

  // --- Runde zu Ende: Cabo rufen, abrechnen, weiter
  await playUntil(phones, async (d) => d.cabo >= 1, { cabo: true });
  await shot(table.page, '10-tablet-cabo');
  await playUntil(phones, () => visible(table.page, '#modal'), { swap: 1 });
  await shot(table.page, '11-tablet-abrechnung');
  await shot(phones[0].page, '12-handy-abrechnung');
  const totals = await table.page.locator('.result-table tbody tr td:last-child').allInnerTexts();
  assert.equal(totals.length, 3);
  await phones[0].page.locator('#modal-actions .btn--primary').click();
  await table.page.locator('#modal').waitFor({ state: 'hidden' });
  assert.match(await table.page.locator('#t-round').innerText(), /Runde 2/);
  step(`Runde abgerechnet (${totals.join(' · ')}) und vom Handy aus weitergeschaltet`);

  // --- Vertippter Code
  const lost = await device('Verirrt', PHONE);
  await lost.page.goto(`${service.url}/multi.html#r=BBBBBB`);
  await lost.page.locator('#notice').waitFor();
  assert.match(await lost.page.locator('#notice').innerText(), /gibt es nicht/);
  step('Unbekannter Raum: verständliche Erklärung statt endloser Suche');

  // --- Tisch schließt die Partie
  await table.page.locator('#btn-table-menu').click();
  await table.page.locator('#modal-actions .btn--danger').click();
  await table.page.locator('#modal-actions .btn--danger').click();
  await table.page.locator('#screen-role').waitFor();
  for (const { page } of phones) {
    await page.locator('#notice').waitFor();
    assert.match(await page.locator('#notice').innerText(), /beendet/);
  }
  await shot(phones[0].page, '13-handy-ende');
  step('Partie beendet, alle Handys sind abgemeldet');

  assert.deepEqual(problems, [], 'Fehler in der Konsole');
  console.log('\nAlles in Ordnung.');
} catch (error) {
  console.error(`\n✗ ${error.message}`);
  if (problems.length) console.error(problems.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  service.stop();
}
