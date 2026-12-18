// "3D photo" viewer for flat old photos: a WebGL shader shifts each pixel by its
// depth (from a depth map made offline, white = near) as the view moves, so near
// things slide more than far ones. Drag (or tilt a phone) to look around a little.
//
//   const v = createDepthView(el, { image: 'x.jpg', depth: 'x.depth.png' });
//   v.destroy();

const VERT = `
attribute vec2 pos;
varying vec2 uv;
void main() { uv = pos * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(pos, 0.0, 1.0); }`;

// Each screen pixel looks back along the view offset for the photo pixel that
// lands on it (a few fixed-point steps), so near parts cover far ones.
const FRAG = `
precision highp float;
varying vec2 uv;
uniform sampler2D photo;
uniform sampler2D depth;
uniform vec2 view;      // -1..1 look direction
uniform vec2 scale;     // part of the photo shown (cover fit + zoom), 0..1
uniform vec2 center;    // centre of the shown part, in photo uv
uniform float strength; // max parallax shift, in photo uv
uniform float focus;    // depth that stays still (0 far .. 1 near)
void main() {
  vec2 base = center + (uv - 0.5) * scale;
  vec2 p = base;
  for (int i = 0; i < 8; i++) {
    float d = texture2D(depth, p).r;
    p = base + view * strength * (d - focus);
  }
  p = clamp(p, vec2(0.001), vec2(0.999));
  vec3 c = texture2D(photo, p).rgb;
  // A soft vignette, like an old print.
  vec2 v = uv - 0.5;
  c *= 1.0 - 0.35 * dot(v, v) * 2.0;
  gl_FragColor = vec4(c, 1.0);
}`;

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Couldn't load ${src}`));
    img.src = src;
  });
}

export async function createDepthView(el, opts) {
  const { image, depth, strength = 0.045, focus = 0.35, zoom = 1.12 } = opts;
  const canvas = document.createElement('canvas');
  canvas.className = 'depthview';
  canvas.style.cssText = 'width:100%;height:100%;display:block;touch-action:none;cursor:grab';
  el.appendChild(canvas);
  const gl = canvas.getContext('webgl', { antialias: false, premultipliedAlpha: false });
  if (!gl) throw new Error('WebGL is not available');

  const [photoImg, depthImg] = await Promise.all([loadImage(image), loadImage(depth)]);

  const shader = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'pos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const texture = (img, unit) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
    // No mipmaps (photos aren't powers of two), so clamp and filter linearly.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  };
  texture(photoImg, 0);
  texture(depthImg, 1);
  const u = (n) => gl.getUniformLocation(prog, n);
  gl.uniform1i(u('photo'), 0);
  gl.uniform1i(u('depth'), 1);
  gl.uniform1f(u('strength'), strength);
  gl.uniform1f(u('focus'), focus);

  // View state: target follows the pointer/tilt; view eases towards it.
  // Photos wider or taller than the screen can also be panned (panX, panY),
  // within what's off-screen.
  const target = { x: 0, y: 0 }, view = { x: 0, y: 0 };
  let panX = 0.5, panTarget = 0.5, panY = 0.4, panTargetY = 0.4, // tall photos start a little above the middle
    idle = 0, raf = 0, dragging = null;
  let scale = [1, 1];

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(el.clientWidth * dpr)), h = Math.max(1, Math.round(el.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    // Cover fit: the shown part of the photo has the canvas's aspect ratio.
    const photoAspect = photoImg.width / photoImg.height, canvasAspect = w / h;
    scale = canvasAspect > photoAspect ? [1, photoAspect / canvasAspect] : [canvasAspect / photoAspect, 1];
    scale = [scale[0] / zoom, scale[1] / zoom];
  }

  function frame(t) {
    raf = requestAnimationFrame(frame);
    if (!dragging && !tilt) { // drift gently when left alone, so the depth shows
      idle += 1 / 60;
      if (idle > 1) { target.x = Math.sin(t / 2400) * 0.55; target.y = Math.cos(t / 3100) * 0.25; }
    }
    view.x += (target.x - view.x) * 0.08;
    view.y += (target.y - view.y) * 0.08;
    panX += (panTarget - panX) * 0.12;
    panY += (panTargetY - panY) * 0.12;
    resize();
    const half = scale[0] / 2, halfY = scale[1] / 2;
    const cx = half + (1 - 2 * half) * panX;
    const cy = halfY + (1 - 2 * halfY) * panY;
    gl.uniform2f(u('view'), view.x, view.y);
    gl.uniform2f(u('scale'), scale[0], scale[1]);
    gl.uniform2f(u('center'), cx, cy);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  const clamp = (v, a = -1, b = 1) => Math.max(a, Math.min(b, v));
  canvas.addEventListener('pointerdown', (e) => {
    dragging = { x: e.clientX, y: e.clientY, tx: target.x, ty: target.y, pan: panTarget, panY: panTargetY };
    canvas.setPointerCapture(e.pointerId); canvas.style.cursor = 'grabbing'; idle = 0;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const r = canvas.getBoundingClientRect();
    const dx = (e.clientX - dragging.x) / r.width, dy = (e.clientY - dragging.y) / r.height;
    // Dragging moves the view the way the hand goes; past the edge of the
    // parallax it starts panning across a photo bigger than the screen.
    const tx = dragging.tx - dx * 2.4, ty = dragging.ty - dy * 2.4;
    target.x = clamp(tx);
    target.y = clamp(ty);
    if (scale[0] < 1) panTarget = clamp(dragging.pan + (tx - target.x) * 0.6, 0, 1);
    if (scale[1] < 1) panTargetY = clamp(dragging.panY + (ty - target.y) * 0.6, 0, 1);
  });
  const end = () => { dragging = null; canvas.style.cursor = 'grab'; idle = 0; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  // Phone tilt (on iPhone this needs permission: call enableTilt() from a tap).
  let tilt = null;
  const onTilt = (e) => {
    if (e.gamma == null) return;
    if (!tilt) tilt = { g: e.gamma, b: e.beta };
    target.x = clamp((e.gamma - tilt.g) / 20);
    target.y = clamp((e.beta - tilt.b) / 20);
  };
  async function enableTilt() {
    const D = window.DeviceOrientationEvent;
    if (!D) return false;
    if (typeof D.requestPermission === 'function') {
      try { if ((await D.requestPermission()) !== 'granted') return false; } catch { return false; }
    }
    window.addEventListener('deviceorientation', onTilt);
    return true;
  }

  raf = requestAnimationFrame(frame);
  return {
    canvas, enableTilt,
    destroy() {
      cancelAnimationFrame(raf);
      window.removeEventListener('deviceorientation', onTilt);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
    },
  };
}
