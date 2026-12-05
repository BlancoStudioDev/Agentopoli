// Mattoncini condivisi: materiali toon, geometrie e piccole utilità.
import * as THREE from '../vendor/three.module.min.js';
import { RoundedBoxGeometry } from '../vendor/addons/geometries/RoundedBoxGeometry.js';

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
