// The New Year's edition: old campus photos, guess the place and the year.
// Same screens as the daily game (start postcard, map panel, result card, final
// score postcard), in New Year's colours.
//
// Live (Dec 28 - Jan 1): it replaces the daily puzzle. Rounds come from
// /api/daily without answers, and /api/guess scores each one on the server, so
// progress, no-replay and the leaderboard work like the daily game.
// Preview (/newyear?preview=1&day=N, from /admin > Special Editions): any day's
// rounds, answers included, from the signed-in admin API, scored here and never
// saved. Running locally without an admin password, /dev/newyear.json is used.

import { getDaily, getLeaderboard, savedName, saveName, sendGuess } from './api.js';
import { createMap, pinIcon, resetView } from './map.js';
import { distanceMeters, formatDistance } from './scoring.js';
import { createDepthView } from './depthview.js';
import {
  NY_MAX as MAX, NY_YEAR as YEAR, NY_YEAR_MAX as YEAR_MAX, NY_YEAR_MIN as YEAR_MIN,
  nyPlacePoints, nyYearPoints, nyYearsOff,
} from './newyear-scoring.js';

const YEAR_START = 1945;
const fmt = (n) => Math.round(n).toLocaleString('en-US');
const whenText = (a) => (a.yearFrom === a.yearTo ? `${a.yearFrom}` : `${a.yearFrom}–${a.yearTo}`);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let mode = 'preview'; // 'live' | 'preview'
let daily = null; // live: today's /api/daily
let rounds = [], index = 0, results = [], guess = null, yearTouched = false, submitting = false;
let viewer = null, depthView = null, guessMap = null, guessMarker = null, resultMap = null, resultLayer = null;
let roundToken = 0;
const total = () => results.reduce((a, x) => a + (x?.points || 0), 0);

function showScreen(name) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === `screen-${name}`));
}

// ---------- Fireworks ----------

function fireworks(canvas) {
  const ctx = canvas.getContext('2d');
  let parts = [], next = 0;
  const fit = () => {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
  };
  fit();
  addEventListener('resize', fit);
  const colors = ['#f1d48a', '#f6ecd6', '#ff9a8a', '#a9c8ff', '#ffffff'];
  function burst() {
    const x = canvas.width * (0.08 + Math.random() * 0.84), y = canvas.height * (0.1 + Math.random() * 0.3);
    const c = colors[Math.floor(Math.random() * colors.length)];
    for (let k = 0; k < 60; k++) {
      const a = (k / 60) * Math.PI * 2, s = (1.5 + Math.random() * 2.5) * devicePixelRatio;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, c });
    }
  }
  function frame(t) {
    requestAnimationFrame(frame);
    if (canvas.hidden || !canvas.closest('.screen.active')) return;
    if (canvas.width !== canvas.clientWidth * devicePixelRatio) fit();
    if (t > next) { burst(); next = t + 900 + Math.random() * 900; }
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.globalCompositeOperation = 'lighter';
    parts = parts.filter((p) => p.life > 0);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.035 * devicePixelRatio; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.012;
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.c;
      ctx.fillRect(p.x, p.y, 2 * devicePixelRatio, 2 * devicePixelRatio);
    }
    ctx.globalAlpha = 1;
  }
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) requestAnimationFrame(frame);
}

function countUp(el, to) {
  const start = performance.now(), ms = 700;
  const step = (t) => {
    const k = Math.min(1, (t - start) / ms);
    el.textContent = fmt(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- Loading card and "drag to look around" ----------

const LOADING_LINES = [
  'Dusting off the archives…',
  'Winding back the clock…',
  'Developing the film…',
  'Finding the old postcards…',
  'Polishing the chimes…',
];
let loaderTimer = null;
function showLoader() {
  const line = $('pano-loading').querySelector('.loader-line');
  let k = Math.floor(Math.random() * LOADING_LINES.length);
  line.textContent = LOADING_LINES[k];
  clearInterval(loaderTimer);
  loaderTimer = setInterval(() => { k = (k + 1) % LOADING_LINES.length; line.textContent = LOADING_LINES[k]; }, 2200);
  $('pano-loading').hidden = false;
}
function hideLoader() { clearInterval(loaderTimer); $('pano-loading').hidden = true; }

let hintTimer = null;
function showLookHint(sub) {
  const touch = matchMedia('(hover: none)').matches;
  $('look-hint').querySelector('.look-text').textContent = touch ? 'Swipe to look around' : 'Drag to look around';
  $('look-sub').textContent = sub;
  $('look-hint').classList.remove('fading');
  $('look-hint').hidden = false;
  clearTimeout(hintTimer);
  hintTimer = setTimeout(hideLookHint, 4500);
}
function hideLookHint() {
  clearTimeout(hintTimer);
  if ($('look-hint').hidden) return;
  $('look-hint').classList.add('fading');
  hintTimer = setTimeout(() => { $('look-hint').hidden = true; }, 400);
}
$('pano').addEventListener('pointerdown', hideLookHint);

// ---------- The photo: a panorama, or a flat photo to drag around (or, rarely, a 3D one) ----------

let panoFit = null; // the current panorama's widest zoom, for window resizes
let panoFlat = false; // a flat photo shown as a panorama (it zooms in further)
const START_SHOW = 2 / 3; // how much of a photo a closer first view shows, each way
const PLENTY_SHOWN = 0.5; // a first view showing at most this much of the photo one way has room enough
const MAX_STRETCH = 1.25; // how far the first view may enlarge the photo's pixels
// The closest zoom allowed, given the widest: flat photos zoom in further.
const closestHfov = (widest) => Math.min(panoFlat ? widest / 3 : 30, widest / 2);
addEventListener('resize', () => {
  if (!viewer || !panoFit) return;
  const w = panoFit();
  viewer.setHfovBounds([closestHfov(w), w]);
  if (viewer.getHfov() > w) viewer.setHfov(w, false);
});

function clearPhoto() {
  if (viewer) { viewer.destroy(); viewer = null; }
  if (depthView) { depthView.destroy(); depthView = null; }
  panoFit = null;
  $('pano').innerHTML = '';
  $('pano').className = '';
  $('tilt-btn').hidden = true;
}

function showPhoto(r, token) {
  clearPhoto();
  showLoader();
  const src = `/photos/${r.image}`;
  const ready = (sub) => { if (token !== roundToken) return; hideLoader(); showLookHint(sub); };
  if (r.haov) {
    // Panoramas, and flat photos shown the same way. The widest zoom is the one
    // that fills the screen with no empty edges (so the photo's height fits a
    // short panorama, and the screen never sees past a flat photo's sides).
    // Pitch and yaw stop at its edges. Panoramas start at the widest zoom and
    // flat photos a bit closer. If that leaves little to drag either way, the
    // view starts closer still, showing about two thirds of the photo each way,
    // but never so close that the photo goes soft. Photos that already have a
    // long way to drag in one direction (like the full circle) keep their start.
    const flat = r.kind !== 'pano';
    panoFlat = flat;
    const rad = Math.PI / 180;
    const el = $('pano');
    const aspect = () => el.clientWidth / Math.max(1, el.clientHeight);
    const hfovForVfov = (v) => 2 * Math.atan(Math.tan((v / 2) * rad) * aspect()) / rad;
    const vfovForHfov = (h) => 2 * Math.atan(Math.tan((h / 2) * rad) / aspect()) / rad;
    const fit = () => Math.min(110, r.haov, hfovForVfov(r.vaov));
    const widest = fit();
    let start = flat ? widest * 0.8 : widest;
    const shown = Math.min(start / r.haov, vfovForHfov(start) / r.vaov); // of the photo, on the roomier axis
    if (shown > PLENTY_SHOWN) {
      start = Math.min(widest, r.haov * START_SHOW, hfovForVfov(r.vaov * START_SHOW));
      // One photo pixel may cover at most MAX_STRETCH screen pixels.
      if (r.px) start = Math.max(start, (el.clientWidth * r.haov) / (r.px * MAX_STRETCH));
      start = Math.min(start, widest);
    }
    viewer = pannellum.viewer('pano', {
      type: 'equirectangular', panorama: src, autoLoad: true, showControls: false,
      haov: r.haov, vaov: r.vaov, vOffset: 0,
      hfov: start, minHfov: Math.min(closestHfov(widest), start), maxHfov: widest,
      minPitch: -r.vaov / 2, maxPitch: r.vaov / 2,
      ...(r.haov < 360 ? { minYaw: -r.haov / 2, maxYaw: r.haov / 2 } : {}),
      yaw: r.startYaw ?? 0, pitch: 0,
    });
    panoFit = fit;
    viewer.on('load', () => ready(flat ? 'the photo is bigger than your screen'
      : r.haov >= 360 ? "it's a full-circle panorama" : `it's a ${Math.round(r.haov)}° panorama`));
    viewer.on('error', () => { hideLoader(); });
  } else {
    createDepthView($('pano'), {
      image: src, depth: `/photos/${r.depth}`, strength: r.strength ?? 0.045, focus: r.focus ?? 0.35,
    }).then((dv) => {
      if (token !== roundToken) { dv.destroy(); return; }
      depthView = dv;
      ready("it's a 3D photo: look into it");
      const tiltable = 'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches;
      $('tilt-btn').hidden = !tiltable;
    }).catch(() => hideLoader());
  }
}

$('tilt-btn').addEventListener('click', async () => {
  if (depthView && await depthView.enableTilt()) $('tilt-btn').hidden = true;
});

// ---------- Map panel (same as the daily game; sizes remembered per browser) ----------

const MAP_SIZES = 2;
const PREFS_KEY = 'guesscornell.map';
const mapPrefs = (() => {
  const prefs = { size: 0, pinned: false };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREFS_KEY)) || {}); } catch {}
  return prefs;
})();
const saveMapPrefs = () => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(mapPrefs)); } catch {} };
const panel = $('guess-panel');

function setMapSize(size) {
  mapPrefs.size = Math.max(0, Math.min(MAP_SIZES - 1, size));
  for (let k = 0; k < MAP_SIZES; k++) panel.classList.toggle(`size-${k}`, k === mapPrefs.size);
  $('map-bigger').disabled = mapPrefs.size === MAP_SIZES - 1;
  $('map-smaller').disabled = mapPrefs.size === 0;
  saveMapPrefs();
}
function setMapPinned(on) {
  mapPrefs.pinned = on;
  panel.classList.toggle('pinned', on);
  $('map-pin').setAttribute('aria-pressed', String(on));
  $('map-pin').title = on ? 'Let map shrink' : 'Keep map open';
  saveMapPrefs();
}
$('map-cover').addEventListener('click', () => panel.classList.add('expanded'));
$('map-collapse').addEventListener('click', () => panel.classList.remove('expanded'));
$('map-bigger').addEventListener('click', () => setMapSize(mapPrefs.size + 1));
$('map-smaller').addEventListener('click', () => setMapSize(mapPrefs.size - 1));
$('map-pin').addEventListener('click', () => setMapPinned(!mapPrefs.pinned));
panel.addEventListener('transitionend', (e) => { if (e.target === panel) guessMap?.invalidateSize(); });
panel.addEventListener('mouseenter', () => setTimeout(() => guessMap?.invalidateSize(), 220));
setMapSize(mapPrefs.size);
setMapPinned(mapPrefs.pinned);

// ---------- Year picker ----------

function setYear(y) {
  $('year').value = Math.max(YEAR_MIN, Math.min(YEAR_MAX, y));
  yearTouched = true;
  $('year-out').textContent = $('year').value;
  $('year-out').classList.remove('unset');
  setGuessButton();
}
$('year').addEventListener('input', () => setYear(Number($('year').value)));
$('year-down').addEventListener('click', () => setYear(Number($('year').value) - 1));
$('year-up').addEventListener('click', () => setYear(Number($('year').value) + 1));
// Arrow keys nudge the year; Enter guesses (like the daily game) once both are set.
addEventListener('keydown', (e) => {
  if (!$('screen-round').classList.contains('active')) {
    if (e.key === 'Enter' && $('screen-result').classList.contains('active') && !$('result-card').hidden) $('btn-next').click();
    return;
  }
  if (document.activeElement === $('year')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') setYear(Number($('year').value) + (e.key === 'ArrowRight' ? 1 : -1));
  if (e.key === 'Enter' && !$('btn-guess').disabled) $('btn-guess').click();
});

function setGuessButton() {
  const ok = guess && yearTouched && !submitting;
  $('btn-guess').disabled = !ok;
  $('btn-guess').textContent = submitting ? 'Checking…' : guess && yearTouched ? 'Guess'
    : !guess && !yearTouched ? 'Place a pin and pick a year'
      : !guess ? 'Now place a pin on the map' : 'Now pick a year';
}

// ---------- Rounds ----------

function startRound() {
  const r = rounds[index];
  roundToken++;
  guess = null; yearTouched = false; submitting = false;
  $('guess-error').hidden = true;
  $('year').value = YEAR_START;
  $('year-out').textContent = '????';
  $('year-out').classList.add('unset');
  $('hud-round').textContent = `${index + 1} / ${rounds.length}`;
  $('hud-score').textContent = fmt(total());
  panel.classList.remove('expanded');
  setGuessButton();
  showScreen('round');
  if (!guessMap) {
    guessMap = createMap('guess-map', { zoomControl: false, attributionControl: false });
    guessMap.on('click', (e) => {
      if (submitting) return;
      guess = e.latlng;
      if (!guessMarker) guessMarker = L.marker(e.latlng, { icon: pinIcon('guess'), interactive: false }).addTo(guessMap);
      else guessMarker.setLatLng(e.latlng);
      setGuessButton();
    });
  } else {
    if (guessMarker) { guessMarker.remove(); guessMarker = null; }
    resetView(guessMap);
  }
  guessMap.invalidateSize();
  showPhoto(r, roundToken);
}

// Preview: scored here, the same way the server does it.
function scoreHere(r, g, year) {
  const distance = distanceMeters(g, r);
  const yearsOff = nyYearsOff(year, r);
  const placePoints = nyPlacePoints(distance), yearPoints = nyYearPoints(yearsOff);
  return {
    guess: g, distance, year, yearsOff, placePoints, yearPoints, points: placePoints + yearPoints,
    answer: { name: r.name, lat: r.lat, lng: r.lng, funFact: r.funFact, yearFrom: r.yearFrom, yearTo: r.yearTo, credit: r.credit, source: r.source, image: r.image },
  };
}

$('btn-guess').addEventListener('click', async () => {
  if (!guess || !yearTouched || submitting) return;
  const g = { lat: guess.lat, lng: guess.lng };
  const year = Number($('year').value);
  if (mode === 'preview') {
    results[index] = scoreHere(rounds[index], g, year);
    return showResult();
  }
  submitting = true;
  setGuessButton();
  const token = roundToken;
  try {
    const res = await sendGuess({ date: daily.date, round: index, guess: g, year, name: savedName() });
    if (token !== roundToken) return;
    results[index] = res.result;
    showResult();
  } catch (err) {
    if (token !== roundToken) return;
    submitting = false;
    $('guess-error').textContent = err.message;
    $('guess-error').hidden = false;
    setGuessButton();
  }
});

// ---------- Results ----------

function ensureResultMap() {
  if (!resultMap) {
    resultMap = createMap('result-map');
    resultLayer = L.layerGroup().addTo(resultMap);
  }
  resultMap.invalidateSize();
  resultLayer.clearLayers();
}

function drawPair(res, label = '') {
  const a = res.answer;
  const actual = [a.lat, a.lng], g = [res.guess.lat, res.guess.lng];
  L.polyline([g, actual], { color: '#1d1d1f', weight: 3, dashArray: '6 8', opacity: 0.8 }).addTo(resultLayer);
  L.marker(actual, { icon: pinIcon('actual', label), title: a.name }).addTo(resultLayer);
  L.marker(g, { icon: pinIcon('guess', label), interactive: false }).addTo(resultLayer);
  return [actual, g];
}

// Fit the pins into the part of the map the card doesn't cover.
function fitAbove(points, card) {
  const onLeft = card.id === 'result-card' && innerWidth >= 900; // see the wide-screen rule in newyear.html
  const pad = onLeft
    ? { paddingTopLeft: [card.offsetWidth + 70, 60], paddingBottomRight: [60, 60] }
    : { paddingTopLeft: [50, 50], paddingBottomRight: [50, Math.min(card.offsetHeight + 40, innerHeight * 0.7)] };
  resultMap.fitBounds(points, { ...pad, maxZoom: 18, animate: false });
}

function showResult() {
  const res = results[index], a = res.answer;
  clearPhoto();
  hideLookHint();
  showScreen('result');
  $('result-card').hidden = false;
  $('summary-card').hidden = true;
  $('summary-sky').hidden = true;

  $('result-thumb').src = `/photos/${a.image || rounds[index].image}`;
  $('result-place').textContent = a.name;
  $('result-when').textContent = a.yearFrom === a.yearTo ? `Taken in ${a.yearFrom}` : `Taken between ${a.yearFrom} and ${a.yearTo}`;
  countUp($('result-points'), res.points);
  $('place-pts').textContent = fmt(res.placePoints);
  $('year-pts').textContent = fmt(res.yearPoints);
  $('place-why').textContent = `Your pin was ${formatDistance(res.distance)} away.`;
  $('year-why').textContent = res.yearsOff === 0 ? `You said ${res.year}. Spot on!`
    : `You said ${res.year}: ${res.yearsOff} year${res.yearsOff === 1 ? '' : 's'} ${res.year < a.yearFrom ? 'too early' : 'too late'}.`;
  $('place-bar').style.width = '0';
  $('year-bar').style.width = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $('place-bar').style.width = `${(res.placePoints / MAX) * 100}%`;
    $('year-bar').style.width = `${(res.yearPoints / MAX) * 100}%`;
  }));
  $('result-fact').hidden = !a.funFact;
  $('result-fact').textContent = a.funFact || '';
  $('result-credit').innerHTML = `Photo: ${esc(a.credit)}${a.source ? ` <a href="${esc(a.source)}" target="_blank" rel="noopener">Source</a>` : ''}`;
  $('btn-next').textContent = index + 1 < rounds.length ? 'Next photo' : 'See final score';

  ensureResultMap();
  fitAbove(drawPair(res), $('result-card'));
}

$('btn-next').addEventListener('click', () => {
  if (index + 1 < rounds.length) { index++; startRound(); } else showSummary();
});

function showSummary() {
  clearPhoto();
  showScreen('result');
  $('result-card').hidden = true;
  $('summary-card').hidden = false;
  $('summary-sky').hidden = false;

  // Rounds played (a preview can start part-way through with ?round=N).
  const played = results.map((x, k) => ({ x, k })).filter((p) => p.x);
  $('summary-max').textContent = fmt(played.length * MAX * 2);
  countUp($('summary-total'), total());
  const avgOff = Math.round(played.reduce((a, p) => a + p.x.yearsOff, 0) / played.length);
  const close = played.filter((p) => p.x.yearsOff <= YEAR.perfect).length;
  $('summary-note').textContent = `${close} of ${played.length} years within a year, ${avgOff < 1 ? 'under a year' : `${avgOff} year${avgOff === 1 ? '' : 's'}`} off on average. Happy New Year!`;
  $('summary-rows').innerHTML = played.map(({ x, k }) =>
    `<tr><td>${k + 1}</td><td>${esc(x.answer.name)}</td><td title="You said ${x.year}">${whenText(x.answer)}</td><td>${fmt(x.points)}</td></tr>`).join('');
  $('btn-again').hidden = mode !== 'preview';
  $('summary-next').hidden = mode !== 'live';
  $('mini-board').hidden = mode !== 'live';
  if (mode === 'live') loadBoard();

  ensureResultMap();
  fitAbove(played.flatMap(({ x, k }) => drawPair(x, String(k + 1))), $('summary-card'));
}

function loadBoard() {
  const list = $('summary-board');
  list.innerHTML = '<li class="board-empty">Loading leaderboard…</li>';
  $('summary-rank').textContent = '';
  getLeaderboard(5).then((b) => {
    list.innerHTML = b.top.length ? b.top.map((t) =>
      `<li class="${t.you ? 'you' : ''}"><span class="rank">#${t.rank}</span><span class="name">${esc(t.name)}</span><span class="score">${fmt(t.score)}</span></li>`).join('')
      : '<li class="board-empty">No scores yet.</li>';
    if (b.you && !b.top.some((t) => t.you)) $('summary-rank').textContent = `You're #${b.you.rank} of ${b.players}.`;
    else if (b.you) $('summary-rank').textContent = `${b.players} player${b.players === 1 ? '' : 's'} so far today.`;
  }).catch(() => { list.innerHTML = '<li class="board-empty">Couldn\'t load the leaderboard.</li>'; });
}

$('btn-again').addEventListener('click', () => { index = 0; results = []; startRound(); });
$('btn-home').addEventListener('click', () => { renderStart(); showScreen('start'); });

// ---------- Start ----------

const DAY_FMT = { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' };
const dayLabel = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', DAY_FMT);

function updateCountdowns() {
  if (!daily) return;
  const ms = Math.max(0, daily.nextPuzzleAt - Date.now());
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
  const text = h > 0 ? `${h}h ${m}m` : `${m}m`;
  const last = daily.specialDay >= 5;
  document.querySelectorAll('.next-label').forEach((el) => {
    el.textContent = last ? 'The regular daily puzzle is back in' : 'Next five photos in';
  });
  document.querySelectorAll('.next-in-value').forEach((el) => { el.textContent = text; });
}

function renderStart() {
  const done = mode === 'live' && results.filter(Boolean).length >= rounds.length;
  const begun = results.filter(Boolean).length > 0;
  $('played-today').hidden = !done;
  if (done) {
    $('played-score').textContent = fmt(total());
    $('played-rank').textContent = '';
    getLeaderboard(1).then((b) => { if (b.you) $('played-rank').textContent = `: #${b.you.rank} of ${b.players}`; }).catch(() => {});
  }
  $('btn-start').disabled = false;
  $('btn-start').textContent = done ? 'See your score' : begun ? 'Keep going' : 'Step back in time';
}

function onStart() {
  if (mode === 'live') {
    const name = $('player-name').value.trim();
    if (name) saveName(name);
    const next = results.filter(Boolean).length;
    if (next >= rounds.length) return showSummary();
    index = next;
  }
  startRound();
}

async function loadPreview() {
  const res = await fetch('/api/admin?view=newyear');
  if (res.ok) return res.json();
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (res.status === 503 && local) return (await fetch('/dev/newyear.json')).json();
  const err = new Error(res.status === 401 ? 'signed out' : `Couldn't load the photos (${res.status}).`);
  err.status = res.status;
  throw err;
}

function notOpen(message) {
  $('btn-start').textContent = 'Back to the daily puzzle';
  $('btn-start').disabled = false;
  $('btn-start').onclick = () => { location.href = '/'; };
  $('start-error').textContent = message;
  $('start-error').hidden = false;
}

fireworks($('sky'));
fireworks($('summary-sky'));
$('btn-start').addEventListener('click', () => { if (!$('btn-start').onclick) onStart(); });
$('player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') onStart(); });

(async () => {
  const q = new URLSearchParams(location.search);
  try {
    if (!q.has('preview')) {
      daily = await getDaily();
      if (daily.special === 'newyear') mode = 'live';
    }
    if (mode === 'live') {
      rounds = daily.rounds;
      results = daily.results;
      $('puzzle-no').textContent = `Day ${daily.specialDay} of 5 · ${dayLabel(daily.date)}`;
      $('name-field').hidden = false;
      $('player-name').value = savedName();
      updateCountdowns();
      setInterval(updateCountdowns, 30_000);
    } else {
      // Preview: one day's rounds (default day 1).
      let all;
      try {
        all = await loadPreview();
      } catch (err) {
        if (err.status === 401) return notOpen("The New Year's edition runs December 28 to January 1. See you then!");
        throw err;
      }
      const day = Math.max(1, Math.min(5, Number(q.get('day')) || 1));
      rounds = all.filter((r) => (r.day ?? 1) === day);
      $('preview-tag').hidden = false;
      $('preview-tag').textContent = `Preview · day ${day} · admins only`;
      $('puzzle-no').textContent = `Day ${day} of 5`;
    }
  } catch (err) {
    $('btn-start').textContent = 'Try again';
    $('btn-start').disabled = false;
    $('btn-start').onclick = () => location.reload();
    $('start-error').textContent = err.message;
    $('start-error').hidden = false;
    return;
  }
  $('rule-rounds').textContent = rounds.length;
  renderStart();
  if (mode === 'preview' && q.get('round')) {
    index = Math.max(0, Math.min(rounds.length - 1, Number(q.get('round')) - 1)); // jump to a round
    startRound();
  }
})();
