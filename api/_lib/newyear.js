// The New Year's edition: five days of old campus photos (data/newyear.json,
// built by scripts/build_newyear.py), five a day. On those days it replaces
// the regular daily puzzle: the same /api/daily, /api/guess and leaderboard,
// with a year to guess as well as the place.

import { readFileSync } from 'node:fs';
import path from 'node:path';

export const NEW_YEAR = { start: '2026-12-28', days: 5 }; // Dec 28 - Jan 1 (Ithaca dates)

/** 1-5 on a New Year's edition day, else null. */
export function newYearDay(date) {
  if (typeof date !== 'string') return null;
  const n = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${NEW_YEAR.start}T12:00:00Z`)) / 86400000) + 1;
  return n >= 1 && n <= NEW_YEAR.days ? n : null;
}

let cache = null;

/** Every round, answers included. Server-only. */
export function newYearRounds() {
  if (!cache) cache = JSON.parse(readFileSync(path.join(process.cwd(), 'data', 'newyear.json'), 'utf8'));
  return cache;
}

/** One day's five rounds, answers included. Server-only. */
export const newYearDayRounds = (day) => newYearRounds().filter((r) => r.day === day);

/** What a browser may see before guessing: the photo and how to show it, no answers. */
export function publicRound(r) {
  const out = { image: r.image, kind: r.kind };
  for (const k of ['haov', 'vaov', 'px', 'startYaw', 'depth', 'strength', 'focus']) if (r[k] != null) out[k] = r[k];
  return out;
}

/** The answer, revealed once a round is guessed. */
export const newYearAnswer = (r) => ({
  name: r.name, lat: r.lat, lng: r.lng, funFact: r.funFact ?? null,
  yearFrom: r.yearFrom, yearTo: r.yearTo, credit: r.credit, source: r.source, image: r.image,
});
