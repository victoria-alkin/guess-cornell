// GET /api/daily?player=<id>
// Today's puzzle: photos only (no answers), plus this player's progress so a
// reload resumes where they left off and a finished puzzle can't be replayed.

import {
  dailyLocations, dayStarts, loadGame, nextResetAt, puzzleNumber, startFor, todayDate, totalPoints,
} from './_lib/daily.js';
import { isPlayerId, json, route } from './_lib/http.js';
import { publicPromo, refreshResult } from './_lib/promo.js';

export const GET = route(async (request) => {
  const player = new URL(request.url).searchParams.get('player');
  const date = todayDate();
  const locations = await dailyLocations(date);
  const [game, starts] = await Promise.all([
    isPlayerId(player) ? loadGame(date, player) : { results: [] },
    dayStarts(date), // start directions picked on /admin for today
  ]);

  return json({
    date,
    number: puzzleNumber(date),
    nextPuzzleAt: nextResetAt(),
    rounds: locations.map((l) => ({ image: l.image ?? null, ...startFor(l, starts[l.id]) })),
    results: game.results,
    finished: locations.length > 0 && game.results.length >= locations.length,
    total: totalPoints(game),
    promo: publicPromo(date), // a giveaway announced for tomorrow or running today
    promoResult: refreshResult(date, game.promo), // this player's play number, once they've finished
  });
});
