// Mattoncini condivisi: materiali toon, geometrie e piccole utilità.
import * as THREE from '../vendor/three.module.min.js';
import { RoundedBoxGeometry } from '../vendor/addons/geometries/RoundedBoxGeometry.js';
import { SVGLoader } from '../vendor/addons/loaders/SVGLoader.js';

export { THREE };

const DEG = Math.PI / 180;
export const deg = (d) => d * DEG;

// Punto sul piano a partire da angolo (0 = sud, verso la camera) e raggio.
export function polar(angleDeg, r, y = 0) {
  const a = angleDeg * DEG;
  return new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);
}

// Toon a tre toni: dà l'aspetto "giocattolo" senza perdere leggibilità.
const gradient = (() => {
  const data = new Uint8Array([150, 205, 255]);
  const t = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

const cache = new Map();
export function mat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!opts.unique && cache.has(key)) return cache.get(key);
  const m = new THREE.MeshToonMaterial({ color, gradientMap: gradient, ...stripUnique(opts) });
  if (!opts.unique) cache.set(key, m);
  return m;
}
function stripUnique(o) { const { unique, ...rest } = o; return rest; }

export function glow(color, intensity = 1) {
  return new THREE.MeshToonMaterial({ color, emissive: color, emissiveIntensity: intensity, gradientMap: gradient });
}

const geoCache = new Map();
function g(key, make) {
  if (!geoCache.has(key)) geoCache.set(key, make());
  return geoCache.get(key);
}

export function box(w, h, d, material, r = 0) {
  const geo = r > 0
    ? g(`rb${w},${h},${d},${r}`, () => new RoundedBoxGeometry(w, h, d, 2, r))
    : g(`b${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d));
  return shadowed(new THREE.Mesh(geo, material));
}

export function cyl(rt, rb, h, material, seg = 20) {
  return shadowed(new THREE.Mesh(g(`c${rt},${rb},${h},${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg)), material));
}

export function sphere(r, material, w = 18, h = 14) {
  return shadowed(new THREE.Mesh(g(`s${r},${w},${h}`, () => new THREE.SphereGeometry(r, w, h)), material));
}

export function blob(r, material, detail = 1) {
  return shadowed(new THREE.Mesh(g(`i${r},${detail}`, () => new THREE.IcosahedronGeometry(r, detail)), material));
}

export function cone(r, h, material, seg = 16) {
  return shadowed(new THREE.Mesh(g(`k${r},${h},${seg}`, () => new THREE.ConeGeometry(r, h, seg)), material));
}

export function torus(r, t, material, arc = Math.PI * 2) {
  return shadowed(new THREE.Mesh(g(`t${r},${t},${arc}`, () => new THREE.TorusGeometry(r, t, 10, 28, arc)), material));
}

// Prisma triangolare (tetto a due falde) lungo z.
export function prism(w, h, d, material) {
  const geo = g(`p${w},${h},${d}`, () => {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); s.lineTo(-w / 2, 0);
    const e = new THREE.ExtrudeGeometry(s, { depth: d, bevelEnabled: false });
    e.translate(0, 0, -d / 2);
    return e;
  });
  return shadowed(new THREE.Mesh(geo, material));
}

export function capsule(r, len, material) {
  return shadowed(new THREE.Mesh(g(`cap${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 6, 12)), material));
}

export function shadowed(m, cast = true, receive = true) {
  m.castShadow = cast;
  m.receiveShadow = receive;
  return m;
}

export function at(obj, x, y, z) { obj.position.set(x, y, z); return obj; }

// Numeri casuali ripetibili: il villaggio è sempre uguale a ogni visita.
export function rng(seed = 7) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export const lerp = (a, b, t) => a + (b - a) * t;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const smooth = (t) => t * t * (3 - 2 * t);

export function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Il simbolo di Codex (OpenAI): la nuvola tonda con ">_" ritagliato. Tracciato del logo monocromatico
// (LobeHub icons, viewBox 24x24). Due facce schiena contro schiena, così ">_" si legge giusto da ogni lato.
// size = altezza in unità del mondo. I colori sono quelli del logo a colori (viola → blu).
const CODEX_PATH = 'M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z';
let codexGeo = null;
function codexGeometry() {
  if (codexGeo) return codexGeo;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill-rule="evenodd" d="${CODEX_PATH}"/></svg>`;
  const data = new SVGLoader().parse(svg);
  const shapes = data.paths.flatMap((p) => SVGLoader.createShapes(p));
  const fix = (geo) => { geo.translate(-12, -12, 0); geo.scale(1 / 24, -1 / 24, 1 / 24); geo.computeVertexNormals(); return geo; };
  // faccia: nuvola con ">_" ritagliato; anima: la nuvola piena (senza buchi), scura, tra le due facce
  const face = fix(new THREE.ExtrudeGeometry(shapes, { depth: 1.0, bevelEnabled: true, bevelThickness: 0.35, bevelSize: 0.3, bevelSegments: 2, curveSegments: 10 }));
  const solid = shapes.map((sh) => { const c = sh.clone(); c.holes = []; return c; });
  const core = fix(new THREE.ExtrudeGeometry(solid, { depth: 0.8, bevelEnabled: false, curveSegments: 10 }));
  core.translate(0, 0, -0.4 / 24);
  codexGeo = { face, core };
  return codexGeo;
}
export function codexMark(size = 1, color = '#7a8dff', intensity = 0.35) {
  const g = new THREE.Group();
  const { face, core } = codexGeometry();
  const m = new THREE.MeshToonMaterial({ color, emissive: color, emissiveIntensity: intensity });
  const dark = new THREE.MeshToonMaterial({ color: '#1c1f3f' });
  g.add(new THREE.Mesh(core, dark));
  for (const back of [false, true]) {
    const mesh = new THREE.Mesh(face, m);
    mesh.castShadow = true;
    mesh.position.z = back ? -0.02 : 0.02;          // le due facce non si toccano: in mezzo c'è l'anima scura
    if (back) mesh.rotation.y = Math.PI;           // dietro è girata: ">_" si legge giusto anche da lì
    g.add(mesh);
  }
  g.scale.setScalar(size);
  return g;
}
