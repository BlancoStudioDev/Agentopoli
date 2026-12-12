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

// Il simbolo di ChatGPT / OpenAI (il "nodo"), dal tracciato del logo (LobeHub icons, viewBox 24x24):
// solo il nodo, bianco caldo e appena luminoso (niente fondo né alone, come chiesto da Tommaso), estruso e centrato. size = altezza in unità del mondo.
const OPENAI_PATH = 'M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z';
let openaiGeo = null;
function openaiGeometry() {
  if (openaiGeo) return openaiGeo;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill-rule="evenodd" d="${OPENAI_PATH}"/></svg>`;
  const shapes = new SVGLoader().parse(svg).paths.flatMap((p) => SVGLoader.createShapes(p));
  // y dell'SVG verso il basso: si ribaltano y e z insieme (così le facce restano girate verso fuori),
  // poi il retro del rilievo va a z = 0
  const fix = (geo) => {
    geo.translate(-12, -12, 0); geo.scale(1 / 24, -1 / 24, -1 / 24);
    geo.computeBoundingBox(); geo.translate(0, 0, -geo.boundingBox.min.z); geo.computeVertexNormals();
    return geo;
  };
  const face = fix(new THREE.ExtrudeGeometry(shapes, { depth: 1.6, bevelEnabled: true, bevelThickness: 0.3, bevelSize: 0.15, bevelSegments: 2, curveSegments: 12 }));
  face.computeBoundingBox();
  face.translate(0, 0, -(face.boundingBox.min.z + face.boundingBox.max.z) / 2);   // spessore centrato sull'asse
  openaiGeo = { face };
  return openaiGeo;
}
export function openaiMark(size = 1, { color = '#fff6e8', intensity = 0.45 } = {}) {
  const m = new THREE.Mesh(openaiGeometry().face, new THREE.MeshToonMaterial({ color, emissive: color, emissiveIntensity: intensity }));
  m.castShadow = true;
  const g = new THREE.Group();
  g.add(m);
  g.scale.setScalar(size);
  return g;
}
