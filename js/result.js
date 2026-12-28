/**
 * Abrechnung und Endstand als HTML.
 *
 * Wer die 0 bekommt und warum, ist die Stelle, an der am Tisch diskutiert
 * wird. Die Begründung steht deshalb nur hier, und beide Oberflächen zeigen
 * dieselbe. Rein: Daten rein, Text raus.
 *
 * @typedef {{id:number, name:string, score:number}} Player
 */

import { cardMarkup, esc } from './cards.js';

function handMarkup(hand, card) {
  return `<div class="result-hand">${hand
    .map((id) => cardMarkup(id == null ? null : card(id), { faceUp: true }))
    .join('')}</div>`;
}

/**
 * @param {object} options
 * @param {Player[]} options.players
 * @param {object} options.result  `roundResult` aus Zustand oder Sicht
 * @param {{caboPenalty:number}} options.rules
 * @param {(id:string) => object} options.card  Karte zu einer ID
 */
export function roundResultHTML({ players, result: r, rules, card }) {
  const zeroed = players.filter((p) => r.points[p.id] === 0).map((p) => p.name);

  let banner = '';
  if (r.moon != null) {
    banner = `<div class="banner">Shoot the Moon! <b>${esc(
      players[r.moon].name,
    )}</b> hatte zwei Zwölfen und beide Dreizehnen – 0 Punkte, alle anderen bekommen 50.</div>`;
  } else if (r.caller == null) {
    banner = `<div class="banner">${
      r.reason === 'deckEmpty' ? 'Der Nachziehstapel war leer. ' : ''
    }Ohne Cabo-Ruf bekommt die niedrigste Summe 0 Punkte: <b>${esc(zeroed.join(', '))}</b>.</div>`;
  } else if (r.callerOk && r.winners.length > 1) {
    const caller = esc(players[r.caller].name);
    const others = r.winners.filter((id) => id !== r.caller).map((id) => players[id].name);
    banner = `<div class="banner">Gleichstand: <b>${caller}</b> und <b>${esc(
      others.join(', '),
    )}</b> haben je ${r.sums[r.caller]}. Dann gewinnt, wer Cabo gerufen hat – 0 Punkte für <b>${caller}</b>, alle anderen zählen ihre Summe.</div>`;
  } else if (r.callerOk) {
    banner = `<div class="banner"><b>${esc(
      players[r.caller].name,
    )}</b> lag am niedrigsten – der Ruf sitzt, 0 Punkte.</div>`;
  } else {
    banner = `<div class="banner is-bad"><b>${esc(players[r.caller].name)}</b> hat sich verrufen: ${
      r.sums[r.caller]
    } + ${rules.caboPenalty} Strafpunkte. Die 0 geht an <b>${esc(zeroed.join(', '))}</b>.</div>`;
  }

  const rows = players
    .map((p) => {
      const cls = r.points[p.id] === 0 ? ' class="is-winner"' : '';
      const notes = [
        r.caller === p.id ? 'Cabo' : '',
        r.resets.includes(p.id) ? 'Punktlandung, halbiert' : '',
      ];
      return `<tr${cls}>
        <td>${esc(p.name)}${notes.map((n) => n && ` <span class="muted">· ${n}</span>`).join('')}</td>
        <td>${handMarkup(r.hands[p.id], card)}</td>
        <td>${r.sums[p.id]}</td>
        <td>+${r.points[p.id]}</td>
        <td><b>${r.after[p.id]}</b></td>
      </tr>`;
    })
    .join('');

  return `${banner}
    <table class="result-table">
      <thead><tr><th>Spieler</th><th>Blatt</th><th>Summe</th><th>Punkte</th><th>Gesamt</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/** Endstand – niedrigste Punktzahl gewinnt. */
export function gameEndHTML(players) {
  const standings = [...players].sort((a, b) => a.score - b.score);
  const best = standings[0].score;
  const rows = standings
    .map(
      (p, i) =>
        `<tr${p.score === best ? ' class="is-winner"' : ''}><td>${i + 1}.</td><td>${esc(
          p.name,
        )}</td><td><b>${p.score}</b></td></tr>`,
    )
    .join('');
  const champions = standings.filter((p) => p.score === best).map((p) => p.name);
  return `<div class="banner">${
    champions.length > 1 ? 'Gleichstand an der Spitze: ' : 'Gewonnen hat '
  }<b>${esc(champions.join(', '))}</b> mit ${best} Punkten.</div>
    <table class="result-table result-table--standings"><tbody>${rows}</tbody></table>`;
}
