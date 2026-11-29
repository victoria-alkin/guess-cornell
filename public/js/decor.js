// Cartoon turkeys pinned into some photos, on one puzzle day only (the welcome-back day).
// They're drawings placed in the 360° view (the photos themselves are untouched), and they
// show only when the puzzle date is DECOR_DATE: if these photos come up on another day,
// they're plain. Decoration only: they can't be clicked and never cover a clue.
//
// Each placement: yaw/pitch (degrees, as in the viewer) of the point under the turkey's feet,
// size in pixels at the starting zoom, and what it's wearing or holding.

import { WELCOME } from './config.js';

export const DECOR_DATE = WELCOME.date;

export const DECOR = {
  // The Swinging Bench: one on the seat next to the pumpkins, one on the path under the lamp
  '0f2a2d033a42d948.jpg': [
    { yaw: 108, pitch: -11, size: 70, hat: true },
    { yaw: 17, pitch: -15, size: 62, scarf: true, flip: true },
  ],
  // Liberty Hyde Bailey Conservatory Greenhouse: on both paths, one with a pumpkin
  '6271730adce6743a.jpg': [
    { yaw: 40, pitch: -21, size: 95, pie: true },
    { yaw: 47, pitch: -21, size: 50, pumpkin: true },
    { yaw: -127, pitch: -19, size: 80, scarf: true, flip: true },
  ],
  // Founders Room, Anabel Taylor Hall: on the round table, and on the piano between the busts
  '576509cf8df133af.jpg': [
    { yaw: 30, pitch: -10.5, size: 58, pie: true },
    { yaw: 120, pitch: -0.5, size: 48, hat: true, flip: true },
  ],
  // Willard Straight Rock Garden: on the steps, and on the stone wall
  'f569d6cfdbba9270.jpg': [
    { yaw: 12, pitch: -15, size: 78, scarf: true },
    { yaw: -92, pitch: -17, size: 72, hat: true, flip: true },
  ],
  // Atkinson Hall: a pair strolling up the path, and one on the far path
  'c6c347f0dac8c67d.jpg': [
    { yaw: 20, pitch: -7, size: 60, hat: true },
    { yaw: 28, pitch: -6, size: 52, scarf: true, flip: true },
    { yaw: -167, pitch: -8, size: 62, pie: true },
  ],
};

const FEATHERS = [-66, -44, -22, 0, 22, 44, 66];
const FEATHER_COLORS = ['#b31b1b', '#e5b04a', '#d9822b', '#b31b1b', '#d9822b', '#e5b04a', '#b31b1b'];

/** A cartoon turkey (or a pumpkin), feet at the bottom middle of a 100x110 box. */
export function turkeySvg({ hat = false, scarf = false, pie = false, pumpkin = false } = {}) {
  if (pumpkin) {
    return `<svg viewBox="0 0 100 110" aria-hidden="true">
      <ellipse cx="50" cy="107" rx="34" ry="3.5" fill="#000" opacity=".18"/>
      <ellipse cx="32" cy="84" rx="18" ry="22" fill="#d9822b"/>
      <ellipse cx="68" cy="84" rx="18" ry="22" fill="#d9822b"/>
      <ellipse cx="50" cy="84" rx="20" ry="24" fill="#e5953c"/>
      <path d="M50 62 q-3 -10 4 -16" fill="none" stroke="#5d7a4a" stroke-width="5" stroke-linecap="round"/>
      <path d="M54 54 q10 -8 18 -2 q-8 8 -18 2z" fill="#7d9a64"/>
    </svg>`;
  }
  const tail = FEATHERS.map((a, i) =>
    `<ellipse cx="50" cy="38" rx="9.5" ry="28" fill="${FEATHER_COLORS[i]}" transform="rotate(${a} 50 66)"/>`).join('');
  return `<svg viewBox="0 0 100 110" aria-hidden="true">
    <ellipse cx="50" cy="107" rx="26" ry="3.5" fill="#000" opacity=".2"/>
    ${tail}
    <g stroke="#d9822b" stroke-width="3.2" stroke-linecap="round" fill="none">
      <path d="M43 92 V106 M39 107 H47"/><path d="M57 92 V106 M53 107 H61"/>
    </g>
    <ellipse cx="50" cy="72" rx="22" ry="24" fill="#8a5a3c"/>
    <ellipse cx="50" cy="78" rx="13" ry="14" fill="#a8734f"/>
    <ellipse cx="30" cy="74" rx="6" ry="12" fill="#6e4630" transform="rotate(14 30 74)"/>
    <ellipse cx="70" cy="74" rx="6" ry="12" fill="#6e4630" transform="rotate(-14 70 74)"/>
    <circle cx="50" cy="42" r="12.5" fill="#9a6544"/>
    <circle cx="45.5" cy="40" r="2.4" fill="#2b1d14"/><circle cx="54.5" cy="40" r="2.4" fill="#2b1d14"/>
    <circle cx="46.3" cy="39.2" r=".8" fill="#fff"/><circle cx="55.3" cy="39.2" r=".8" fill="#fff"/>
    <circle cx="41.5" cy="46" r="2.6" fill="#e88a7a" opacity=".55"/><circle cx="58.5" cy="46" r="2.6" fill="#e88a7a" opacity=".55"/>
    <polygon points="46.5,44.5 53.5,44.5 50,50.5" fill="#e5b04a"/>
    <path d="M52 47 q5 4 1 11 q-5 -3 -1 -11z" fill="#c8312b"/>
    ${scarf ? `
    <path d="M37 51 Q50 60 63 51 L64 57 Q50 66 36 57 Z" fill="#b31b1b"/>
    <path d="M42 54.5 l1 5 M50 57 v5 M58 54.5 l-1 5" stroke="#fffaf0" stroke-width="2"/>
    <path d="M57 57 L63 72 L57 74 L52 59 Z" fill="#b31b1b"/>
    <path d="M56 64 l6 -2 M58 69 l5 -2" stroke="#fffaf0" stroke-width="2"/>` : ''}
    ${hat ? `
    <ellipse cx="50" cy="31" rx="17" ry="3.8" fill="#2b2420"/>
    <path d="M41 31 L42.5 13 H57.5 L59 31 Z" fill="#2b2420"/>
    <rect x="41.8" y="24" width="16.4" height="4.5" fill="#6e523c"/>
    <rect x="47" y="23.2" width="6" height="6" fill="none" stroke="#e5b04a" stroke-width="1.6"/>` : ''}
    ${pie ? `
    <ellipse cx="50" cy="86" rx="19" ry="5.5" fill="#8a5a2b"/>
    <ellipse cx="50" cy="84" rx="19" ry="5.2" fill="#d39a55"/>
    <ellipse cx="50" cy="83.5" rx="15" ry="3.8" fill="#e0892f"/>
    <circle cx="50" cy="81.5" r="3.2" fill="#fffaf0"/>
    <circle cx="35" cy="83" r="4" fill="#6e4630"/><circle cx="65" cy="83" r="4" fill="#6e4630"/>` : ''}
  </svg>`;
}

/** The viewer's hotSpots for this photo on this puzzle day (none on other days). */
export function decorHotSpots(image, date) {
  if (date !== DECOR_DATE) return [];
  return (DECOR[image] || []).map((d) => ({
    yaw: d.yaw,
    pitch: d.pitch,
    type: 'info',
    cssClass: 'decor',
    scale: true,
    createTooltipFunc: (div) => {
      div.innerHTML = `<div class="decor-art${d.flip ? ' flip' : ''}${d.pumpkin ? ' still' : ''}" style="width:${d.size}px">${turkeySvg(d)}</div>`;
    },
  }));
}

/** The styles for the turkeys (added once to the page). */
export const DECOR_CSS = `
.pnlm-hotspot-base.decor { width: 0; height: 0; pointer-events: none; cursor: inherit; }
.decor-art { position: absolute; bottom: 0; left: 0; translate: -50% 0; pointer-events: none; }
.decor-art svg { display: block; width: 100%; overflow: visible; filter: drop-shadow(0 1px 1px rgba(0,0,0,.35)); }
.decor-art.flip svg { transform: scaleX(-1); }
.decor-art:not(.still) svg { transform-origin: 50% 100%; animation: decor-bob 2.6s ease-in-out infinite alternate; }
.decor-art.flip:not(.still) svg { animation-name: decor-bob-flip; }
@keyframes decor-bob { from { transform: rotate(-3deg); } to { transform: rotate(3deg); } }
@keyframes decor-bob-flip { from { transform: scaleX(-1) rotate(-3deg); } to { transform: scaleX(-1) rotate(3deg); } }
@media (prefers-reduced-motion: reduce) { .decor-art svg { animation: none !important; } }
`;

export function addDecorStyles() {
  if (document.getElementById('decor-css')) return;
  const style = document.createElement('style');
  style.id = 'decor-css';
  style.textContent = DECOR_CSS;
  document.head.appendChild(style);
}
