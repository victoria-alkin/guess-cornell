// New Year's edition preview: old photos, guess the place and the year.
// For now the rounds (answers included) come from the admin API, so only a
// signed-in admin can play it (/admin > New Year's). Running locally without an
// admin password, the dev server's /dev/newyear.json is used instead. The real
// version will score on the server like the daily game.

import { createMap, pinIcon } from './map.js';
import { distanceMeters, formatDistance } from './scoring.js';
import { createDepthView } from './depthview.js';

const MAX = 5000;
// Old photos: the exact camera spot is a best estimate, so the place is a
// little more forgiving than the daily game (full points within 40 m).
const PLACE = { perfect: 40, half: 300 };
// Year: full points within 1 year of the answer (or inside its range), half at 8 years off.
const YEAR = { perfect: 1, half: 8 };
const YEAR_MIN = 1865, YEAR_MAX = 2026;

const placePoints = (m) => (m <= PLACE.perfect ? MAX
  : Math.round(MAX * Math.exp(-(m - PLACE.perfect) * Math.LN2 / (PLACE.half - PLACE.perfect))));
const yearsOff = (g, r) => Math.max(0, r.yearFrom - g, g - r.yearTo);
const yearPoints = (off) => (off <= YEAR.perfect ? MAX
  : Math.round(MAX * Math.pow(0.5, (off - YEAR.perfect) / (YEAR.half - YEAR.perfect))));
const fmt = (n) => n.toLocaleString('en-US');
const whenText = (r) => (r.yearFrom === r.yearTo ? `${r.yearFrom}` : `${r.yearFrom}–${r.yearTo}`);
const $ = (id) => document.getElementById(id);

let rounds = [], i = 0, results = [], guess = null, yearTouched = false;
let viewer = null, depthView = null, guessMap = null, guessMarker = null, resultMap = null, resultLayer = null;

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
}

// ---------- Intro: fireworks and a year counting backwards ----------

function fireworks(canvas) {
  const ctx = canvas.getContext('2d');
  let parts = [], raf = 0, next = 0;
  const fit = () => { canvas.width = canvas.clientWidth * devicePixelRatio; canvas.height = canvas.clientHeight * devicePixelRatio; };
  fit(); addEventListener('resize', fit);
  const colors = ['#e8c46a', '#f6ecd6', '#ff8a7a', '#9fd3ff', '#ffffff'];
  function burst() {
    const x = canvas.width * (0.15 + Math.random() * 0.7), y = canvas.height * (0.12 + Math.random() * 0.35);
    const c = colors[Math.floor(Math.random() * colors.length)];
    for (let k = 0; k < 60; k++) {
      const a = (k / 60) * Math.PI * 2, s = (1.5 + Math.random() * 2.5) * devicePixelRatio;
      parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, c });
    }
  }
  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (!canvas.isConnected || canvas.offsetParent === null && !canvas.closest('.active')) return;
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
  raf = requestAnimationFrame(frame);
}

function countBack() {
  const el = $('count-year');
  const oldest = Math.min(...rounds.map((r) => r.yearFrom));
  let y = 2026;
  const tick = () => {
    y = Math.max(oldest, y - Math.max(1, Math.ceil((y - oldest) / 8)));
    el.textContent = y;
    if (y > oldest) setTimeout(tick, 60);
  };
  setTimeout(tick, 600);
}

// ---------- Rounds ----------

let panoFit = null; // the current panorama's widest zoom, for window resizes
addEventListener('resize', () => {
  if (!viewer || !panoFit) return;
  const w = panoFit();
  viewer.setHfovBounds([Math.min(30, w), w]);
  if (viewer.getHfov() > w) viewer.setHfov(w, false);
});

function hint(text) { $('hint').innerHTML = text; $('hint').style.opacity = 1; }

async function showPhoto(r) {
  if (viewer) { viewer.destroy(); viewer = null; }
  if (depthView) { depthView.destroy(); depthView = null; }
  panoFit = null;
  $('view').innerHTML = '';
  const src = `/photos/${r.image}`;
  if (r.kind === 'pano') {
    // These panoramas are short (about 40° tall), so the widest zoom is the one
    // whose height just fits the photo. Pitch and yaw stop at its edges.
    const fit = () => {
      const el = $('view'), aspect = el.clientWidth / Math.max(1, el.clientHeight);
      const rad = Math.PI / 180;
      return Math.min(110, 2 * Math.atan(Math.tan((r.vaov / 2) * rad) * aspect) / rad);
    };
    const widest = fit();
    viewer = pannellum.viewer('view', {
      type: 'equirectangular', panorama: src, autoLoad: true, showControls: false,
      haov: r.haov, vaov: r.vaov, vOffset: 0,
      hfov: widest, minHfov: Math.min(30, widest), maxHfov: widest,
      minPitch: -r.vaov / 2, maxPitch: r.vaov / 2,
      ...(r.haov < 360 ? { minYaw: -r.haov / 2, maxYaw: r.haov / 2 } : {}),
      yaw: r.startYaw ?? 0, pitch: 0,
    });
    panoFit = fit;
    hint(r.haov >= 360 ? 'Drag to look all the way around: it\'s a full circle' : `Drag to look around (${Math.round(r.haov)}° wide panorama)`);
  } else {
    depthView = await createDepthView($('view'), {
      image: src, depth: `/photos/${r.depth}`, strength: r.strength ?? 0.045, focus: r.focus ?? 0.35,
    });
    const tiltable = 'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches;
    hint(`Drag to look into the photo${tiltable ? ' <button id="tilt">or tilt your phone</button>' : ''}`);
    $('tilt')?.addEventListener('click', async () => { if (await depthView.enableTilt()) hint('Tilt your phone to look around'); });
  }
}

function startRound() {
  const r = rounds[i];
  guess = null; yearTouched = false;
  $('year').value = 1945; $('year-out').textContent = '????'; $('year-out').classList.add('unset');
  $('hud-round').textContent = `${i + 1} / ${rounds.length}`;
  $('hud-score').textContent = fmt(results.reduce((a, x) => a + x.total, 0));
  updateGuess();
  show('round');
  if (!guessMap) {
    guessMap = createMap('guess-map', { zoomControl: false, attributionControl: false });
    guessMap.on('click', (e) => {
      guess = e.latlng;
      if (!guessMarker) guessMarker = L.marker(e.latlng, { icon: pinIcon('guess') }).addTo(guessMap);
      else guessMarker.setLatLng(e.latlng);
      updateGuess();
    });
  } else {
    if (guessMarker) { guessMarker.remove(); guessMarker = null; }
    guessMap.invalidateSize();
  }
  showPhoto(r).catch((err) => hint(`Couldn't show this photo: ${err.message}`));
}

function updateGuess() {
  const ok = guess && yearTouched;
  $('guess').disabled = !ok;
  $('need').textContent = ok ? '' : !guess && !yearTouched ? 'Drop a pin on the map and pick a year'
    : !guess ? 'Now drop a pin on the map' : 'Now pick a year';
}

$('year').addEventListener('input', () => {
  yearTouched = true;
  $('year-out').textContent = $('year').value;
  $('year-out').classList.remove('unset');
  updateGuess();
});
// Arrow keys nudge the year when the slider isn't focused.
addEventListener('keydown', (e) => {
  if (!$('round').classList.contains('active') || document.activeElement === $('year')) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    $('year').value = Number($('year').value) + (e.key === 'ArrowRight' ? 1 : -1);
    $('year').dispatchEvent(new Event('input'));
  }
});

$('guess').addEventListener('click', () => {
  const r = rounds[i];
  const year = Number($('year').value);
  const meters = distanceMeters({ lat: guess.lat, lng: guess.lng }, r);
  const off = yearsOff(year, r);
  const res = { meters, year, off, place: placePoints(meters), when: yearPoints(off) };
  res.total = res.place + res.when;
  results.push(res);
  showResult(r, res);
});

function showResult(r, res) {
  show('result');
  if (!resultMap) resultMap = createMap('result-map', { zoomControl: false });
  resultMap.invalidateSize();
  if (resultLayer) resultLayer.remove();
  const g = [guess.lat, guess.lng], a = [r.lat, r.lng];
  resultLayer = L.layerGroup([
    L.polyline([g, a], { color: '#b31b1b', weight: 3, dashArray: '6 8' }),
    L.marker(g, { icon: pinIcon('guess') }),
    L.marker(a, { icon: pinIcon('actual') }),
  ]).addTo(resultMap);
  // Keep both pins clear of the result card (left side on wide screens, bottom on phones).
  const wide = innerWidth >= 900;
  resultMap.fitBounds(L.latLngBounds([g, a]), {
    maxZoom: 18,
    paddingTopLeft: wide ? [480, 60] : [40, 60],
    paddingBottomRight: wide ? [60, 60] : [40, Math.min(innerHeight * 0.6, 420)],
  });

  $('r-thumb').src = `/photos/${r.image}`;
  $('r-name').textContent = r.name;
  $('r-when').textContent = r.yearFrom === r.yearTo ? `Taken in ${r.yearFrom}` : `Taken between ${whenText(r)}`;
  $('r-loc-pts').textContent = fmt(res.place);
  $('r-dist').textContent = `${formatDistance(res.meters)} away`;
  $('r-loc-bar').style.width = `${(res.place / MAX) * 100}%`;
  $('r-year-pts').textContent = fmt(res.when);
  $('r-year').textContent = res.off === 0 ? `You said ${res.year}: spot on!` : `You said ${res.year}: ${res.off} year${res.off === 1 ? '' : 's'} off`;
  $('r-year-bar').style.width = `${(res.when / MAX) * 100}%`;
  $('r-fact').innerHTML = r.funFact ? `<b>Fun fact:</b> ${escapeHtml(r.funFact)}` : '';
  $('r-credit').innerHTML = `Photo: ${escapeHtml(r.credit)} <a href="${r.source}" target="_blank" rel="noopener">Source</a>`;
  $('next').textContent = i + 1 < rounds.length ? 'Next photo' : 'See your score';
}

$('next').addEventListener('click', () => {
  i += 1;
  if (i < rounds.length) startRound();
  else showSummary();
});

function showSummary() {
  if (viewer) { viewer.destroy(); viewer = null; }
  if (depthView) { depthView.destroy(); depthView = null; }
  const total = results.reduce((a, x) => a + x.total, 0);
  $('s-total').textContent = fmt(total);
  $('s-out-of').textContent = `out of ${fmt(rounds.length * MAX * 2)}`;
  $('s-list').innerHTML = rounds.map((r, k) => {
    const x = results[k];
    return `<li><span>${escapeHtml(r.name)}</span><span class="pts">${fmt(x.total)}</span>
      <span class="meta">${whenText(r)} · you said ${x.year} · ${formatDistance(x.meters)} away</span></li>`;
  }).join('');
  show('summary');
  if (!showSummary.fw) { fireworks($('sky2')); showSummary.fw = true; }
}

$('again').addEventListener('click', () => { i = 0; results = []; startRound(); });

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- Start ----------

async function loadRounds() {
  const res = await fetch('/api/admin?view=newyear');
  if (res.ok) return res.json();
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (res.status === 503 && local) return (await fetch('/dev/newyear.json')).json();
  if (res.status === 401) throw new Error('Sign in on /admin first');
  let msg = '';
  try { msg = (await res.json()).error; } catch {}
  throw new Error(msg || `Couldn't load the rounds (${res.status})`);
}

(async () => {
  try { rounds = await loadRounds(); } catch (err) {
    $('start').disabled = true;
    $('start').textContent = err.message;
    return;
  }
  const q = new URLSearchParams(location.search);
  if (q.get('round')) i = Math.max(0, Math.min(rounds.length - 1, Number(q.get('round')) - 1)); // jump to a round
  $('rule-rounds').textContent = rounds.length;
  fireworks($('sky'));
  countBack();
  $('start').addEventListener('click', startRound);
  if (q.get('round')) startRound();
})();
