/**
 * Playwright finden, ohne dass es im Projekt liegen muss.
 *
 * Das Projekt hat bewusst keine Abhängigkeiten, Playwright liegt daher oft
 * global oder in einer vorbereiteten Umgebung.
 *
 * Erst `require` statt `import`: ES-Module suchen nur in `node_modules`
 * entlang des Pfads und ignorieren NODE_PATH; `require` folgt NODE_PATH und
 * findet eine Installation im Projekt ebenso. Den globalen Ordner von npm
 * (`npm root -g`) durchsucht aber auch `require` nicht von selbst – ohne
 * NODE_PATH bliebe eine globale Installation unentdeckt. Deshalb als
 * zweiter Versuch dort nachsehen.
 */

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

export function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    try {
      const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
      return require(join(globalRoot, 'playwright'));
    } catch {
      throw new Error(
        'Playwright nicht gefunden – weder im Projekt, noch über NODE_PATH, noch global.\n' +
          'Einmalig installieren: npm install -g playwright && npx playwright install chromium',
      );
    }
  }
}
