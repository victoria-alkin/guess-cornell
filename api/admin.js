// Private admin API, used by /admin. Everything needs the admin password,
// which lives only in the ADMIN_PASSWORD environment variable (set in Vercel).
//
//   POST { action: 'login', password }         -> sets a 12-hour session cookie
//   POST { action: 'logout' }
//   GET  ?view=board&date=YYYY-MM-DD            -> that day's full leaderboard, with player ids
//   GET  ?view=puzzles                          -> every spot (with answers) and the stored days around today
//   GET  ?view=promo                            -> giveaways: numbers, plays so far, winners and claim codes
//   GET  ?view=promoPreview&stage=...&n=...     -> data for previewing a giveaway screen in the game
//                                                 (stage=showcase: the automatic player's winner screen)
//   GET  ?view=newyear                          -> the New Year's edition rounds, answers included (its preview)
//   POST { action: 'removeScore', date, player }
//   POST { action: 'rename', player, name }
//   POST { action: 'clearName', player }
//   POST { action: 'setDay', date, ids: [5 location ids], starts? }
//                                                  starts: { [id]: { mode: 'random' | 'fixed' | 'half', yaw } },
//                                                  that day's start directions (default: each spot's own)
//   POST { action: 'hide' | 'unhide', date, player }  -> off that day's leaderboard for everyone but them
//   POST { action: 'setPublicName', date, player, name } / { action: 'clearPublicName', date, player }
//                                                      -> the name everyone but them sees that day
//   POST { action: 'rescore', date, apply }     -> re-score that day's games against the current pins
//                                                  (after a pin moves); apply: false only previews
//
// Adding spots (they live in Redis, next to the spreadsheet's data/locations.json):
//   GET  ?view=added                            -> spots added here, and whether photo uploads work
//   POST ?upload=photo  (body: the JPEG)        -> saves a 360° photo, returns { image }
//   POST { action: 'saveSpot', id?, image, name, funFact, difficulty, indoor, lat, lng, start }
//                                                  -> adds a spot, or edits one added here (with id)
//   POST { action: 'deleteSpot', id }           -> removes a spot added here

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { distanceMeters, scoreForDistance } from '../public/js/scoring.js';
import {
  ADDED_SPOTS_KEY, addDays, addedLocations, allLocations, buildingKey, dailyLocations, isDate, locationSets,
  puzzleNumber, ROUNDS_PER_DAY, startsKey, todayDate,
} from './_lib/daily.js';
import { jpegSize, photoStorage, savePhoto } from './_lib/photos.js';
import { cleanName, error, isPlayerId, json, readJson, route } from './_lib/http.js';
import { pipeline, redis } from './_lib/store.js';
import { promoStatus, resultFor } from './_lib/promo.js';
import { newYearDay } from './_lib/newyear.js';

const COOKIE = 'gc_admin';
const SESSION_SECONDS = 60 * 60 * 12;
const MAX_FAILED_LOGINS = 10; // per IP address, per 15 minutes
const FAILED_WINDOW_SECONDS = 60 * 15;
const DAY_KEY_TTL = 60 * 60 * 24 * 30;
const DAYS_BACK = 30;
const DAYS_AHEAD = 14;

const password = () => process.env.ADMIN_PASSWORD || '';

// The session cookie is "<expiry>.<signature>", signed with the password itself,
// so changing the password signs everyone out.
const sign = (exp) => createHmac('sha256', password()).update(`guess-cornell-admin:${exp}`).digest('base64url');
const sameText = (a, b) => timingSafeEqual(
  createHash('sha256').update(String(a)).digest(),
  createHash('sha256').update(String(b)).digest(),
);

function signedIn(request) {
  if (!password()) return false;
  const cookie = (request.headers.get('cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!cookie) return false;
  const [exp, sig] = cookie.slice(COOKIE.length + 1).split('.');
  return Number(exp) > Date.now() / 1000 && Boolean(sig) && sameText(sig, sign(exp));
}

function sessionCookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/api/admin; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

const clientIp = (request) =>
  (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';

const NOT_SET_UP = 'The admin page is not set up yet: add an ADMIN_PASSWORD environment variable in Vercel and redeploy.';
const SIGN_IN = 'Please sign in.';

export const GET = route(async (request) => {
  if (!password()) return error(NOT_SET_UP, 503);
  if (!signedIn(request)) return error(SIGN_IN, 401);
  const params = new URL(request.url).searchParams;
  const view = params.get('view');
  if (view === 'board') return board(params.get('date'));
  if (view === 'puzzles') return puzzles();
  if (view === 'promo') return json({ today: todayDate(), promos: (await promoStatus()).map(withExtra) });
  if (view === 'promoPreview') return promoPreview(params);
  if (view === 'added') return addedView();
  if (view === 'newyear') return newYear();
  return error('Unknown view.');
});

export const POST = route(async (request) => {
  if (!password()) return error(NOT_SET_UP, 503);
  if (new URL(request.url).searchParams.get('upload') === 'photo') {
    if (!signedIn(request)) return error(SIGN_IN, 401);
    return uploadPhoto(request);
  }
  if (!(request.headers.get('content-type') || '').includes('application/json')) return error('Expected JSON.');
  const body = await readJson(request);
  if (!body) return error('Invalid request body.');

  if (body.action === 'login') return login(request, body.password);
  if (body.action === 'logout') {
    const res = json({ ok: true });
    res.headers.set('Set-Cookie', sessionCookie(request, '', 0));
    return res;
  }
  if (!signedIn(request)) return error(SIGN_IN, 401);

  switch (body.action) {
    case 'removeScore': {
      if (!isDate(body.date) || !isPlayerId(body.player)) return error('Missing date or player.');
      return json({ removed: await redis('ZREM', `lb:${body.date}`, body.player) });
    }
    case 'rename': {
      const name = cleanName(body.name);
      if (!isPlayerId(body.player) || !name) return error('Missing player or name.');
      await redis('HSET', 'names', body.player, name);
      return json({ name });
    }
    case 'clearName': {
      if (!isPlayerId(body.player)) return error('Missing player.');
      return json({ cleared: await redis('HDEL', 'names', body.player) });
    }
    case 'hide': case 'unhide': {
      if (!isDate(body.date) || !isPlayerId(body.player)) return error('Missing date or player.');
      const key = `hidden:${body.date}`;
      await redis(...(body.action === 'hide' ? ['HSET', key, body.player, '1'] : ['HDEL', key, body.player]));
      return json({ ok: true });
    }
    case 'setPublicName': {
      const name = cleanName(body.name);
      if (!isDate(body.date) || !isPlayerId(body.player) || !name) return error('Missing date, player or name.');
      await redis('HSET', `publicnames:${body.date}`, body.player, name);
      return json({ name });
    }
    case 'clearPublicName': {
      if (!isDate(body.date) || !isPlayerId(body.player)) return error('Missing date or player.');
      await redis('HDEL', `publicnames:${body.date}`, body.player);
      return json({ ok: true });
    }
    case 'setDay': return setDay(body.date, body.ids, body.starts);
    case 'rescore': return rescore(body.date, body.apply === true);
    case 'saveSpot': return saveSpot(body);
    case 'deleteSpot': return deleteSpot(body.id);
    default: return error('Unknown action.');
  }
});

async function login(request, given) {
  const failKey = `adminfail:${clientIp(request)}`;
  const failures = Number(await redis('GET', failKey)) || 0;
  if (failures >= MAX_FAILED_LOGINS) return error('Too many wrong passwords. Try again in 15 minutes.', 429);
  if (typeof given !== 'string' || !sameText(given, password())) {
    await pipeline([['INCR', failKey], ['EXPIRE', failKey, FAILED_WINDOW_SECONDS]]);
    return error('Wrong password.', 401);
  }
  await redis('DEL', failKey);
  const exp = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  const res = json({ ok: true });
  res.headers.set('Set-Cookie', sessionCookie(request, `${exp}.${sign(exp)}`, SESSION_SECONDS));
  return res;
}

async function board(date) {
  if (!isDate(date)) date = todayDate();
  const [flat, hiddenIds, publicFlat] = await pipeline([
    ['ZRANGE', `lb:${date}`, 0, -1, 'REV', 'WITHSCORES'],
    ['HKEYS', `hidden:${date}`],
    ['HGETALL', `publicnames:${date}`],
  ]);
  const ids = [];
  const scores = [];
  for (let i = 0; i < flat.length; i += 2) { ids.push(flat[i]); scores.push(Number(flat[i + 1])); }
  const hidden = new Set(hiddenIds || []);
  const publicNames = new Map();
  for (let i = 0; i < (publicFlat || []).length; i += 2) publicNames.set(publicFlat[i], publicFlat[i + 1]);
  const extra = (id) => ({ hidden: hidden.has(id), publicName: publicNames.get(id) ?? null });

  const names = ids.length ? await redis('HMGET', 'names', ...ids) : [];
  const players = ids.map((id, i) => ({ player: id, name: names[i] || null, score: scores[i], ...extra(id) }));
  return json({ date, number: puzzleNumber(date), today: todayDate(), players });
}

async function puzzles() {
  const today = todayDate();
  const dates = [];
  for (let i = -DAYS_BACK; i <= DAYS_AHEAD; i++) dates.push(addDays(today, i));
  const stored = await pipeline(dates.map((d) => ['GET', `day:${d}`]));
  const counts = await pipeline(dates.map((d) => ['ZCARD', `lb:${d}`]));
  const starts = await pipeline(dates.map((d) => ['GET', startsKey(d)]));
  const days = dates.map((date, i) => ({
    date,
    number: puzzleNumber(date),
    ids: stored[i] ? JSON.parse(stored[i]) : null,
    starts: starts[i] ? JSON.parse(starts[i]) : {},
    players: Number(counts[i]) || 0,
    newYearDay: newYearDay(date), // a New Year's edition day: its photos are fixed
  }));
  // Admin copies the spreadsheet has replaced are listed too (so past days still
  // show their names), marked so they can't be picked again.
  const { file, active, replaced } = await locationSets();
  const spots = [...file, ...active, ...replaced].map((l) => ({
    id: l.id, name: l.name, image: l.image, lat: l.lat, lng: l.lng,
    indoor: l.indoor ?? null, difficulty: l.difficulty ?? null, funFact: l.funFact ?? null,
    startYaw: l.startYaw ?? null, startYawRange: l.startYawRange ?? null,
    building: buildingKey(l), added: Boolean(l.addedAt), replaced: Boolean(l.replacedBy),
  }));
  return json({ today, rounds: ROUNDS_PER_DAY, days, spots });
}

async function setDay(date, ids, starts = {}) {
  if (!isDate(date)) return error('Missing or invalid date.');
  if (newYearDay(date)) return error("That's a New Year's edition day: its photos are set in scripts/newyear_sources.json.");
  if (date < todayDate()) return error("That day has already passed.");
  const known = new Set((await allLocations()).map((l) => l.id));
  if (!Array.isArray(ids) || ids.length !== ROUNDS_PER_DAY || new Set(ids).size !== ids.length
    || !ids.every((id) => known.has(id))) {
    return error(`Pick ${ROUNDS_PER_DAY} different spots.`);
  }
  // Start directions for this day, for spots in it (dropped spots lose theirs).
  if (starts === null || typeof starts !== 'object' || Array.isArray(starts)) return error('Invalid start directions.');
  const dayStarts = {};
  for (const [id, start] of Object.entries(starts)) {
    if (!ids.includes(id)) continue;
    const mode = start?.mode;
    if (mode === 'random') { dayStarts[id] = { mode }; continue; }
    const yaw = Number(start?.yaw);
    if ((mode !== 'fixed' && mode !== 'half') || start.yaw == null || !Number.isFinite(yaw)) {
      return error('Invalid start direction.');
    }
    dayStarts[id] = { mode, yaw: normalYaw(yaw) };
  }
  await redis('SET', `day:${date}`, JSON.stringify(ids), 'EX', DAY_KEY_TTL);
  if (Object.keys(dayStarts).length) await redis('SET', startsKey(date), JSON.stringify(dayStarts), 'EX', DAY_KEY_TTL);
  else await redis('DEL', startsKey(date));
  return json({ date, ids, starts: dayStarts });
}

// Games keep the pin they were scored against, so after a pin moves in
// locations.json, recompute any round whose stored answer is off the current
// pin, and update the leaderboard for finished games.
async function rescore(date, apply) {
  if (!isDate(date)) return error('Missing or invalid date.');
  if (newYearDay(date)) return error("New Year's edition days can't be re-scored here.");
  if (date < addDays(todayDate(), -2)) return error('Games older than 3 days are no longer stored.');
  const locations = await dailyLocations(date);
  const keys = [];
  let cursor = '0';
  do {
    const [next, found] = await redis('SCAN', cursor, 'MATCH', `game:${date}:*`, 'COUNT', 1000);
    cursor = String(next);
    keys.push(...found);
  } while (cursor !== '0');
  const raws = keys.length ? await pipeline(keys.map((k) => ['GET', k])) : [];

  const writes = [];
  const changed = [];
  keys.forEach((key, i) => {
    if (!raws[i]) return;
    const game = JSON.parse(raws[i]);
    const before = game.results.reduce((s, r) => s + r.points, 0);
    let touched = false;
    game.results.forEach((r, round) => {
      const loc = locations[round];
      if (!loc || !r.answer || (r.answer.lat === loc.lat && r.answer.lng === loc.lng)) return;
      r.answer = { ...r.answer, lat: loc.lat, lng: loc.lng };
      r.distance = r.guess ? distanceMeters(r.guess, loc) : null;
      r.points = r.guess ? scoreForDistance(r.distance) : 0;
      touched = true;
    });
    if (!touched) return;
    const after = game.results.reduce((s, r) => s + r.points, 0);
    const player = key.slice(`game:${date}:`.length);
    const finished = game.results.length >= locations.length;
    changed.push({ player, before, after });
    writes.push(['SET', key, JSON.stringify(game), 'KEEPTTL']);
    if (finished) writes.push(['ZADD', `lb:${date}`, 'XX', after, player]);
  });
  if (apply) for (let i = 0; i < writes.length; i += 200) await pipeline(writes.slice(i, i + 200));
  return json({
    date,
    applied: apply,
    games: keys.length,
    changed: changed.length,
    up: changed.filter((c) => c.after > c.before).length,
    down: changed.filter((c) => c.after < c.before).length,
  });
}

// ---------- Adding spots ----------

const MAX_PHOTO_BYTES = 4_300_000; // Vercel accepts request bodies up to 4.5 MB
const PHOTO_NAME = /^[0-9a-f]{16}\.jpg$/;
const MAX_SPOT_NAME = 80;
const MAX_FUN_FACT = 1000;
const CAMPUS = { south: 42.430, north: 42.465, west: -76.505, east: -76.455 }; // the game map's bounds

// The browser shrinks the photo first (like the build script does), so this
// only has to check it and store it under a name that doesn't give the spot away.
async function uploadPhoto(request) {
  if (!photoStorage()) {
    return error('Photo uploads are not set up yet: the R2 keys are missing from Vercel (see the Spots tab).', 503);
  }
  const tooBig = 'That photo is too big to upload, even after shrinking.';
  if ((Number(request.headers.get('content-length')) || 0) > MAX_PHOTO_BYTES) return error(tooBig, 413);
  const data = Buffer.from(await request.arrayBuffer());
  if (data.length > MAX_PHOTO_BYTES) return error(tooBig, 413);
  const size = jpegSize(data);
  if (!size) return error('That is not a JPEG photo.');
  if (Math.abs(size.width / size.height - 2) > 0.05 || size.width < 2000) {
    return error(`That photo is ${size.width}×${size.height}. A 360° photo is twice as wide as it is tall, and at least 2000 wide.`);
  }
  const image = `${createHash('sha256').update(data).digest('hex').slice(0, 16)}.jpg`;
  await savePhoto(image, data);
  return json({ image, width: size.width, height: size.height });
}

/** Tidy free text: no control or invisible characters, single spaces; keeps line breaks if asked. */
function cleanText(value, max, keepLines = false) {
  if (typeof value !== 'string') return '';
  const lines = value.normalize('NFC').split(/\r?\n/).map((line) => line
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/\s+/g, ' ').trim());
  const text = keepLines ? lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() : lines.join(' ').trim();
  return text.slice(0, max).trim();
}

const NEAR_METERS = 20; // pins this close may be the same place under another name

/** Other spots in play whose pins are within NEAR_METERS of this one, closest first. */
function nearby(spot, inPlay) {
  return inPlay
    .filter((l) => l.id !== spot.id && l.id !== spot.replacedBy)
    .map((l) => ({ name: l.name, meters: Math.round(distanceMeters(spot, l)) }))
    .filter((n) => n.meters <= NEAR_METERS)
    .sort((a, b) => a.meters - b.meters);
}

// Spots added here, newest first, each marked if the spreadsheet has taken it
// over (same name) or if its pin is close to another spot's.
// The New Year's edition (built by scripts/build_newyear.py). It holds the
// answers, so for now only signed-in admins can load it.
function newYear() {
  try {
    return json(JSON.parse(readFileSync(path.join(process.cwd(), 'data', 'newyear.json'), 'utf8')));
  } catch {
    return error("The New Year's edition isn't built yet (data/newyear.json).", 404);
  }
}

async function addedView() {
  const { file, active, replaced } = await locationSets();
  const inPlay = [...file, ...active];
  const fileName = new Map(file.map((l) => [l.id, l.name]));
  const spots = [...active, ...replaced]
    .sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''))
    .map((l) => ({
      ...l,
      inSpreadsheet: l.replacedBy ? fileName.get(l.replacedBy) : null,
      near: l.replacedBy ? [] : nearby(l, inPlay),
    }));
  return json({ spots, uploads: photoStorage() });
}

const normalYaw = (y) => Math.round((((y % 360) + 540) % 360) - 180);

async function saveSpot(body) {
  const all = await allLocations();
  const added = all.filter((l) => l.addedAt);
  const existing = body.id == null ? null : added.find((l) => l.id === body.id);
  if (body.id != null && !existing) {
    if (all.some((l) => l.id === body.id)) return error('That spot comes from the spreadsheet, so change it there.');
    const { replaced } = await locationSets();
    return error(replaced.some((l) => l.id === body.id)
      ? 'The spreadsheet has taken this spot over (same name), so change it there. This copy is safe to delete.'
      : 'That spot no longer exists.');
  }

  const name = cleanText(body.name, MAX_SPOT_NAME);
  if (!name) return error('Give the spot a name.');
  const funFact = cleanText(body.funFact, MAX_FUN_FACT, true).replace(/^fun fact:\s*/i, '');
  const difficulty = Number(body.difficulty);
  if (!Number.isInteger(difficulty) || difficulty < 1 || difficulty > 10) return error('Pick a difficulty from 1 to 10.');
  if (typeof body.indoor !== 'boolean') return error('Pick indoor or outdoor.');
  const lat = Number(body.lat), lng = Number(body.lng);
  if (body.lat == null || body.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return error('Place the pin on the map.');
  }
  if (lat < CAMPUS.south || lat > CAMPUS.north || lng < CAMPUS.west || lng > CAMPUS.east) {
    return error("That pin is off the game's map. Place it on campus.");
  }
  const image = body.image ?? existing?.image;
  if (typeof image !== 'string' || !PHOTO_NAME.test(image)) return error('Add a 360° photo.');

  const others = all.filter((l) => l.id !== existing?.id);
  const sameName = others.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (sameName) return error(`There is already a spot called "${sameName.name}". Pick a different name.`);
  if (others.some((l) => l.image === image)) return error('Another spot already uses that photo.');

  let id = existing?.id ?? image.slice(0, 16);
  if (!existing && all.some((l) => l.id === id)) id = randomBytes(8).toString('hex');
  const spot = { id, name, lat: Math.round(lat * 1e7) / 1e7, lng: Math.round(lng * 1e7) / 1e7, image };
  if (funFact) spot.funFact = funFact;
  const start = body.start || {};
  if (start.mode === 'fixed' || start.mode === 'half') {
    const yaw = Number(start.yaw);
    if (start.yaw == null || !Number.isFinite(yaw)) return error('Pick the direction the photo should open facing.');
    if (start.mode === 'fixed') spot.startYaw = normalYaw(yaw);
    else spot.startYawRange = [normalYaw(yaw) - 90, normalYaw(yaw) + 90];
  }
  spot.difficulty = difficulty;
  spot.indoor = body.indoor;
  spot.addedAt = existing?.addedAt ?? new Date().toISOString();
  if (existing) spot.editedAt = new Date().toISOString();

  await redis('HSET', ADDED_SPOTS_KEY, spot.id, JSON.stringify(spot));
  // Games keep the pin they were scored against: after a pin moves, offer a re-score.
  const pinMoved = existing && (existing.lat !== spot.lat || existing.lng !== spot.lng);
  const today = todayDate();
  const rescoreDays = pinMoved ? (await daysUsing(spot.id, addDays(today, -1))).filter((d) => d <= today) : [];
  return json({ spot, created: !existing, rescoreDays, near: nearby(spot, others) });
}

/** Dates (from `from` on) whose stored puzzle includes this spot. */
async function daysUsing(id, from) {
  const keys = [];
  let cursor = '0';
  do {
    const [next, found] = await redis('SCAN', cursor, 'MATCH', 'day:*', 'COUNT', 1000);
    cursor = String(next);
    keys.push(...found);
  } while (cursor !== '0');
  const recent = keys.filter((k) => k.slice(4) >= from);
  const stored = recent.length ? await pipeline(recent.map((k) => ['GET', k])) : [];
  return recent.filter((k, i) => stored[i] && JSON.parse(stored[i]).includes(id)).map((k) => k.slice(4)).sort();
}

async function deleteSpot(id) {
  const spot = (await addedLocations()).find((l) => l.id === id);
  if (!spot) return error('Only spots added here can be removed here. Spreadsheet spots are removed from the spreadsheet.');
  // Yesterday's puzzle can still be finished by people who started it before midnight.
  const days = await daysUsing(id, addDays(todayDate(), -1));
  if (days.length) {
    return error(`"${spot.name}" is in the puzzle for ${days.map(fmtDay).join(', ')}. Swap it out of those days first (Daily puzzles), or wait until they've passed.`, 409);
  }
  await redis('HDEL', ADDED_SPOTS_KEY, id);
  return json({ removed: id });
}

const fmtDay = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

// The showcase number's card on /admin. Its wording lives here (behind the sign-in)
// rather than in admin.html, which anyone can download.
function withExtra(p) {
  if (!p.showcase) return p;
  const s = p.showcase, played = p.showcasePlayed;
  const time = (at) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' });
  const status = played
    ? `#${s.n} was played automatically at ${time(played.at)}, scoring ${played.total.toLocaleString('en-US')}. Claim code <strong>${played.code}</strong> (not a real prize). It's on the leaderboard as ${s.name || 'Anonymous Wanderer'}, and its winner screen is exactly what a real winner sees.`
    : `#${s.n} isn't a real prize. No player gets it: right after player #${s.n - 1} finishes, an automatic player takes it. Until then the screen uses a sample claim code.${p.count < s.n ? ` (${s.n - p.count} to go.)` : ''}`;
  return { ...p, extra: { n: s.n, title: `Showcase winner #${s.n}`, status } };
}

// What the game shows for a giveaway screen, so /admin can preview it in the real game.
async function promoPreview(params) {
  const [promo] = await promoStatus();
  if (!promo) return error('No giveaway set up.');
  const stage = params.get('stage');
  const base = { date: promo.date, prize: promo.prize, winners: promo.promised ?? Object.keys(promo.numbers).length, update: promo.update ?? null };
  if (stage === 'announce' || stage === 'live') return json({ promo: { ...base, stage } });
  if (stage === 'winner') {
    // The showcase number's winner screen: the automatic player's real one, or a sample until it has played.
    if (!promo.showcase) return error('No showcase number set up.');
    const played = promo.showcasePlayed;
    return json({ promo: { ...base, stage: 'live' }, promoResult: played ?? resultFor(promo, promo.showcase.n, 'AB12CD'), played: Boolean(played) });
  }
  const n = Number.parseInt(params.get('n'), 10);
  if (!(n > 0)) return error('Pick a play number.');
  return json({ promo: { ...base, stage: 'live' }, promoResult: resultFor(promo, n, 'AB12CD') });
}
