// Il mondo marziano: terreno continuo (dune, crateri, canyon, montagne, vulcano), base a cupole,
// cupola del consiglio, stazioni OpenCode e Antigravity, razzo, rover, cielo e lune.
import { CSS2DObject } from '../vendor/addons/renderers/CSS2DRenderer.js';
import {
  THREE, polar, deg, mat, glow, box, cyl, sphere, blob, cone, torus, prism,
  at, rng, lerp, clamp, smooth, el, esc, reducedMotion, hashStr,
} from './kit.js';
import { now, sunElevation } from './clock.js';

export const MAIN_R = 60;     // raggio della base (terreno piatto e lavorato)
export const PLAZA_R = 11;    // piazzola di atterraggio centrale
const APRON_R = PLAZA_R + 3.4; // piazzale di raccordo attorno, dove sfociano le strade
export const RING_R = 8;      // anello pedonale attorno al faro
const FLAT_R = 100;           // fin qui il terreno è piatto; oltre cominciano dune e rilievi

// Quartiere dei progetti: sei viali che partono dalla piazza negli spazi tra le cupole; lungo ogni viale
// i lotti per le bolle dei progetti, alternati a destra e a sinistra. Il server assegna a ogni progetto un numero di lotto.
export const AVENUES = [28, 332, 60, 300, 127.5, 232.5];
const LOT_R0 = 46, LOT_STEP = 12, LOT_SIDE = 9.5;
export const BUBBLE_R = 4.6;
export function lotInfo(i) {
  const av = AVENUES[i % AVENUES.length];
  const k = Math.floor(i / AVENUES.length);
  const ring = Math.floor(k / 2), side = k % 2 ? -1 : 1;
  const r = LOT_R0 + ring * LOT_STEP;
  const a = (av * Math.PI) / 180;
  const foot = new THREE.Vector3(Math.sin(a) * r, 0, Math.cos(a) * r);
  const perp = new THREE.Vector3(Math.cos(a), 0, -Math.sin(a)).multiplyScalar(side);
  return { avenue: av, foot, center: foot.clone().addScaledVector(perp, LOT_SIDE), side, ring, r };
}

const C = {
  ground: '#d9825a', groundBase: '#e69a72', dune: '#c76a43', dark: '#8f3d22', canyon: '#6e2f1d', peak: '#e8b08e',
  rock: '#7e3720', rockLight: '#c0673e',
  pad: '#d7d0c8', hazard: '#f2b632', hazardDark: '#3b3b44',
  path: '#a9a39d', metal: '#9aa0a8', metalDark: '#5d6470', panel: '#f2efe9', floor: '#d6d2cc',
  solar: '#2f4f9a', glass: '#bfe6ff', white: '#fbfaf7', screenOff: '#33415c', claude: '#e0875a',
};

// ───────────────────────── etichette ─────────────────────────

export function label(html, cls = 'sign', color) {
  const node = el('div', `lbl ${cls}`, html);
  if (color) node.style.setProperty('--c', String(color).replace(/[^#0-9a-zA-Z(),.% ]/g, ''));
  const obj = new CSS2DObject(node);
  obj.center.set(0.5, 1);
  return obj;
}

// ───────────────────────── terreno ─────────────────────────

// rumore a valori, ripetibile
function makeNoise(seed) {
  const r = rng(seed);
  const perm = new Uint8Array(512);
  const vals = new Float32Array(256);
  for (let i = 0; i < 256; i++) { perm[i] = i; vals[i] = r(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const v = (x, z) => vals[perm[(x & 255) + perm[z & 255]]];
  const n2 = (x, z) => {
    const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
    const u = xf * xf * (3 - 2 * xf), w = zf * zf * (3 - 2 * zf);
    return lerp(lerp(v(xi, zi), v(xi + 1, zi), u), lerp(v(xi, zi + 1), v(xi + 1, zi + 1), u), w);
  };
  return (x, z, oct = 4) => {
    let a = 1, f = 1, s = 0, t = 0;
    for (let i = 0; i < oct; i++) { s += a * n2(x * f, z * f); t += a; a *= 0.5; f *= 2.03; }
    return s / t;
  };
}

const NOISE = makeNoise(11);
const CRATERS = (() => {
  const r = rng(77);
  const list = [
    { x: 95, z: 40, R: 16, d: 5 }, { x: -80, z: 85, R: 11, d: 4 }, { x: 40, z: -105, R: 9, d: 3 },
    { x: -120, z: -40, R: 22, d: 7 }, { x: 150, z: -90, R: 13, d: 4 }, { x: 10, z: 130, R: 14, d: 4 },
  ];
  for (let i = 0; i < 26; i++) {
    const a = r() * Math.PI * 2, d = 80 + r() * 230;
    list.push({ x: Math.cos(a) * d, z: Math.sin(a) * d, R: 3 + r() * 7, d: 1 + r() * 2.5 });
  }
  return list;
})();
const OLYMPUS = { x: -210, z: -250, R: 120, h: 62 };

// altezza del terreno in (x, z): piatto nella base, poi dune, crateri, canyon, montagne e vulcano
export function heightAt(x, z) {
  const r = Math.hypot(x, z);
  const k = smooth(clamp((r - FLAT_R) / 40, 0, 1));
  if (k <= 0) return 0;
  let h = (NOISE(x * 0.018, z * 0.018) - 0.45) * 7 + (NOISE(x * 0.07 + 40, z * 0.07) - 0.5) * 1.6;
  // dune allungate
  h += Math.sin(x * 0.05 + NOISE(x * 0.01, z * 0.01) * 6) * 0.9;
  // crateri: conca e bordo rialzato
  for (const c of CRATERS) {
    const d = Math.hypot(x - c.x, z - c.z);
    if (d < c.R * 1.6) {
      const q = d / c.R;
      h += q < 1 ? -c.d * (1 - q * q) : 0;
      h += c.d * 0.55 * Math.exp(-((q - 1) * (q - 1)) / 0.04);
    }
  }
  // canyon tipo Valles Marineris, a nord oltre la base
  const cz = -128 + Math.sin(x * 0.012) * 22;
  const cw = Math.exp(-((z - cz) * (z - cz)) / 260) * smooth(clamp(1 - Math.abs(x) / 260, 0, 1));
  h -= cw * 16;
  // catene montuose all'orizzonte
  const m = smooth(clamp((r - 170) / 110, 0, 1));
  h += m * (16 + NOISE(x * 0.012 + 9, z * 0.012) * 46);
  // il vulcano (Olympus Mons) con la caldera
  const dv = Math.hypot(x - OLYMPUS.x, z - OLYMPUS.z) / OLYMPUS.R;
  if (dv < 1.6) h += OLYMPUS.h * Math.exp(-dv * dv * 2.2) - 14 * Math.exp(-(dv * dv) / 0.012);
  return h * k;
}

function makeTerrain() {
  const size = 980, seg = 230;
  const geo = new THREE.PlaneGeometry(size, size, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cBase = new THREE.Color(C.groundBase), cGround = new THREE.Color(C.ground), cDune = new THREE.Color(C.dune);
  const cDark = new THREE.Color(C.dark), cCanyon = new THREE.Color(C.canyon), cPeak = new THREE.Color(C.peak);
  const col = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const h = heightAt(x, z);
    pos.setY(i, h);
    const r = Math.hypot(x, z);
    const n = NOISE(x * 0.05 + 100, z * 0.05);
    col.copy(cGround).lerp(cDune, smooth(clamp(n * 1.4 - 0.3, 0, 1)));
    if (r < FLAT_R + 6) col.lerp(cBase, smooth(clamp((FLAT_R + 6 - r) / 22, 0, 1)) * 0.8);
    if (h < -2) col.lerp(cCanyon, clamp((-h - 2) / 9, 0, 1));
    if (h > 14) col.lerp(cPeak, clamp((h - 14) / 40, 0, 1));
    if (h > 3 && n < 0.35) col.lerp(cDark, 0.35);
    colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, new THREE.MeshToonMaterial({ vertexColors: true, flatShading: true }));
  m.receiveShadow = true;
  return m;
}

// ───────────────────────── cielo ─────────────────────────

function makeSky(scene) {
  const uniforms = { top: { value: new THREE.Color('#e7a77c') }, bottom: { value: new THREE.Color('#f8dcc0') } };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 16),
    new THREE.ShaderMaterial({
      uniforms, side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vP,1.); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = clamp(normalize(vP).y*1.5+0.1,0.,1.); gl_FragColor = vec4(mix(bottom, top, pow(h,0.75)),1.); }',
    }),
  );
  scene.add(sky);
  const r = rng(99);
  const pos = [];
  for (let i = 0; i < 700; i++) {
    const th = r() * Math.PI * 2, ph = Math.acos(r() * 0.9 + 0.1);
    pos.push(Math.sin(ph) * Math.cos(th) * 620, Math.cos(ph) * 620, Math.sin(ph) * Math.sin(th) * 620);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#ffffff', size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false }));
  scene.add(stars);
  // Phobos, Deimos e la Terra (un puntino azzurro)
  const moonMat = new THREE.MeshToonMaterial({ color: '#b9a99a', fog: false });
  const phobos = new THREE.Mesh(new THREE.IcosahedronGeometry(10, 1), moonMat);
  phobos.scale.set(1.3, 1, 1);
  phobos.position.set(-300, 250, -380);
  const deimos = new THREE.Mesh(new THREE.IcosahedronGeometry(5.5, 1), moonMat);
  deimos.position.set(260, 300, -420);
  const earth = new THREE.Mesh(new THREE.SphereGeometry(3.5, 16, 12), new THREE.MeshBasicMaterial({ color: '#7fc4ff', fog: false, transparent: true, opacity: 0 }));
  earth.position.set(140, 210, -500);
  scene.add(phobos, deimos, earth);
  return { uniforms, stars, earth, phobos, deimos };
}

// ───────────────────────── arredi ─────────────────────────

function instancedRocks(parent, r, count, place, colors = [C.rock, C.rockLight]) {
  const geo = new THREE.IcosahedronGeometry(1, 0);
  const per = Math.ceil(count / colors.length);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3();
  for (const col of colors) {
    const inst = new THREE.InstancedMesh(geo, mat(col), per);
    inst.castShadow = true;
    inst.receiveShadow = true;
    let n = 0;
    for (let i = 0; i < per * 6 && n < per; i++) {
      const p = place();
      if (!p) continue;
      q.setFromEuler(e.set(r() * 3, r() * 3, r() * 3));
      s.set(p.size * (0.8 + r() * 0.5), p.size * (0.5 + r() * 0.4), p.size * (0.8 + r() * 0.5));
      m4.compose(p.pos, q, s);
      inst.setMatrixAt(n++, m4);
    }
    inst.count = n;
    parent.add(inst);
  }
}

// collinetta a strati (butte) per il paesaggio
function makeButte(r, radius, height) {
  const g = new THREE.Group();
  const cols = ['#c46a3f', '#a24a2a', '#b95a33', '#8f3f24'];
  let y = 0, rad = radius;
  for (let i = 0; i < 4; i++) {
    const h = height / 4;
    const s = cyl(rad * (0.9 - i * 0.04), rad, h, mat(cols[i % 4]), 9);
    s.position.y = y + h / 2;
    s.rotation.y = r() * 3;
    g.add(s);
    y += h;
    rad *= 0.86;
  }
  return g;
}

// La "B" di Blanco Studio come solido: asta e due pance (quella in basso più larga), con i due occhielli vuoti.
// Alta ~1.7, spessa 0.16 per faccia, centrata sull'origine con la faccia davanti verso +z.
function makeBGeometry() {
  const S = 1.1;
  const outer = new THREE.Shape();
  outer.moveTo(0, 0);
  outer.lineTo(0.62, 0);
  outer.absarc(0.62, 0.42, 0.42, -Math.PI / 2, Math.PI / 2, false);
  outer.lineTo(0.56, 0.84);
  outer.absarc(0.56, 1.18, 0.36, -Math.PI / 2, Math.PI / 2, false);
  outer.lineTo(0, 1.54);
  outer.lineTo(0, 0);
  const low = new THREE.Path();
  low.moveTo(0.3, 0.2);
  low.lineTo(0.62, 0.2);
  low.absarc(0.62, 0.42, 0.22, -Math.PI / 2, Math.PI / 2, false);
  low.lineTo(0.3, 0.64);
  low.lineTo(0.3, 0.2);
  const high = new THREE.Path();
  high.moveTo(0.3, 0.99);
  high.lineTo(0.56, 0.99);
  high.absarc(0.56, 1.18, 0.19, -Math.PI / 2, Math.PI / 2, false);
  high.lineTo(0.3, 1.37);
  high.lineTo(0.3, 0.99);
  outer.holes.push(low, high);
  const geo = new THREE.ExtrudeGeometry(outer, { depth: 0.16, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.035, bevelSegments: 2, curveSegments: 18 });
  geo.translate(-0.52, -0.77, 0.02);   // centro della lettera sull'asse, faccia davanti verso +z
  geo.scale(S, S, 1);
  return geo;
}

function makeBeacon() {
  const g = new THREE.Group();
  g.add(at(cyl(2.4, 2.7, 0.6, mat(C.metal), 8), 0, 0.3, 0));
  g.add(at(cyl(2.0, 2.0, 0.08, mat(C.claude), 8), 0, 0.64, 0));
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2 + Math.PI / 4;
    const leg = cyl(0.09, 0.12, 5.2, mat(C.metalDark), 6);
    leg.position.set(Math.cos(a) * 0.9, 3.1, Math.sin(a) * 0.9);
    leg.rotation.set(Math.sin(a) * 0.12, 0, -Math.cos(a) * 0.12);
    g.add(leg);
  }
  for (const y of [2, 3.6]) {
    const ring = torus(0.85 - (y - 2) * 0.12, 0.05, mat(C.metalDark));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    g.add(ring);
  }
  g.add(at(cyl(0.9, 0.9, 0.2, mat(C.metal), 10), 0, 5.6, 0));
  const dishPivot = new THREE.Group();
  dishPivot.position.y = 6.2;
  const dish = sphere(0.9, mat(C.white), 16, 6);
  dish.scale.set(1, 0.32, 1);
  dish.rotation.x = deg(-55);
  dishPivot.add(dish);
  g.add(dishPivot);
  const light = sphere(0.18, glow('#ff5a4f', 1.2));
  light.position.y = 6.9;
  g.add(light);
  // in cima, il simbolo di Tommaso: la B di Blanco Studio (il suo marchio), in rilievo, che brilla e gira piano.
  // Due B schiena contro schiena, quella dietro specchiata: si legge giusta da ogni lato.
  const star = new THREE.Group();
  const bGeo = makeBGeometry();
  const bMat = glow('#f4f1ea', 0.55);
  for (const side of [1, -1]) {
    const m = new THREE.Mesh(bGeo, bMat);
    m.castShadow = true;
    if (side < 0) { m.rotation.y = Math.PI; }
    star.add(m);
  }
  star.position.y = 8.1;
  g.add(star);
  g.userData = { dishPivot, light, star };
  return g;
}

function makeLightPost() {
  const g = new THREE.Group();
  g.add(at(cyl(0.3, 0.36, 0.2, mat(C.metalDark), 6), 0, 0.1, 0));
  g.add(at(cyl(0.08, 0.08, 2.2, mat(C.metal), 6), 0, 1.2, 0));
  const bulb = box(0.42, 0.3, 0.42, new THREE.MeshToonMaterial({ color: '#ffd9a0', emissive: '#ffb347', emissiveIntensity: 0.2 }), 0.06);
  bulb.position.y = 2.4;
  bulb.castShadow = false;
  g.add(bulb);
  g.add(at(box(0.55, 0.08, 0.55, mat(C.metalDark), 0.03), 0, 2.6, 0));
  g.userData.bulb = bulb;
  return g;
}

function makeCrate(r) {
  const g = new THREE.Group();
  const col = ['#e0875a', '#5b8def', '#f2b632', '#7cc576'][Math.floor(r() * 4)];
  g.add(at(box(1, 0.8, 0.8, mat(C.panel), 0.06), 0, 0.4, 0));
  g.add(at(box(1.02, 0.18, 0.82, mat(col), 0.02), 0, 0.45, 0));
  if (r() > 0.5) { const c2 = box(0.7, 0.6, 0.6, mat(C.panel), 0.05); c2.position.set(0.1, 1.1, 0); c2.rotation.y = 0.4; g.add(c2); }
  return g;
}

function makeSolarArray(r) {
  const g = new THREE.Group();
  const n = 2 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const x = i * 1.9 - (n - 1) * 0.95;
    g.add(at(cyl(0.06, 0.06, 0.9, mat(C.metalDark), 6), x, 0.45, 0));
    const p = box(1.7, 0.06, 1.1, mat(C.solar), 0.02);
    p.position.set(x, 0.95, 0);
    p.rotation.x = deg(-25);
    g.add(p);
    for (let k = -1; k <= 1; k++) {
      const line = box(1.72, 0.07, 0.03, mat('#9fb5e6'));
      line.position.set(x, 0.96 - k * 0.14, k * 0.3);
      line.rotation.x = deg(-25);
      line.castShadow = false;
      g.add(line);
    }
  }
  return g;
}

function makeGreenhouse(r) {
  const g = new THREE.Group();
  g.add(at(cyl(2.2, 2.3, 0.3, mat(C.metal), 16), 0, 0.15, 0));
  for (let i = 0; i < 7; i++) {
    const a = r() * Math.PI * 2, d = r() * 1.4;
    g.add(at(blob(0.3 + r() * 0.25, mat(['#6cc36a', '#58b55e', '#86d07a'][i % 3]), 0), Math.cos(a) * d, 0.55, Math.sin(a) * d));
  }
  const geo = new THREE.SphereGeometry(2.1, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2);
  const dome = new THREE.Mesh(geo, new THREE.MeshToonMaterial({ color: '#d8f1ff', transparent: true, opacity: 0.35, depthWrite: false, flatShading: true }));
  dome.position.y = 0.3;
  g.add(dome);
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7 }));
  frame.position.y = 0.3;
  g.add(frame);
  return g;
}

function makeTank() {
  const g = new THREE.Group();
  g.add(at(cyl(0.8, 0.8, 2.2, mat(C.white), 16), 0, 1.3, 0));
  g.add(at(sphere(0.8, mat(C.white), 16, 8), 0, 2.4, 0));
  g.add(at(cyl(0.82, 0.82, 0.25, mat(C.claude), 16), 0, 1.4, 0));
  for (const x of [-0.5, 0.5]) g.add(at(cyl(0.08, 0.08, 0.5, mat(C.metalDark), 6), x, 0.2, 0));
  return g;
}

function makeAntenna() {
  const g = new THREE.Group();
  g.add(at(cyl(0.06, 0.1, 4, mat(C.metal), 6), 0, 2, 0));
  for (const y of [1.2, 2.2, 3.1]) g.add(at(box(0.8 - y * 0.12, 0.05, 0.05, mat(C.metalDark)), 0, y, 0));
  const tip = sphere(0.12, glow('#ff5a4f', 1));
  tip.position.y = 4.1;
  g.add(tip);
  g.userData.blink = tip;
  return g;
}

function makeRadioTelescope() {
  const g = new THREE.Group();
  g.add(at(cyl(1.2, 1.6, 1.2, mat(C.metal), 10), 0, 0.6, 0));
  g.add(at(box(0.6, 3, 0.6, mat(C.metalDark), 0.05), 0, 2.4, 0));
  const dish = new THREE.Mesh(new THREE.SphereGeometry(4.2, 20, 8, 0, Math.PI * 2, 0, Math.PI / 3.4), mat(C.white));
  dish.material.side = THREE.DoubleSide;
  dish.rotation.x = deg(150);
  dish.position.set(0, 6.6, 1.2);
  dish.castShadow = true;
  g.add(dish);
  g.add(at(cyl(0.08, 0.08, 3, mat(C.metalDark), 6), 0, 6.3, 0.6).rotateX(deg(-30)));
  return g;
}

// sagoma di rotazione (profilo r,y) con il materiale cartoon del mondo
function lathe(points, material, seg = 28) {
  const m = new THREE.Mesh(new THREE.LatheGeometry(points.map(([r, y]) => new THREE.Vector2(r, y)), seg), material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}
function ogive(r0, h, y0, steps = 12) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([Math.max(0.001, r0 * Math.pow(1 - Math.pow(t, 1.7), 0.62)), y0 + h * t]);
  }
  return pts;
}
// aletta a freccia, estrusa e smussata
function finMesh(material, w = 0.95, h = 1.9) {
  const sh = new THREE.Shape();
  sh.moveTo(0, 0);
  sh.lineTo(w, -0.45);
  sh.lineTo(w, 0.35);
  sh.lineTo(0, h);
  sh.closePath();
  const geo = new THREE.ExtrudeGeometry(sh, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1 });
  geo.translate(0, 0, -0.06);
  const m = new THREE.Mesh(geo, material);
  m.castShadow = true;
  return m;
}

function makeRocket() {
  const g = new THREE.Group();
  const RED = '#e35d5b', ORANGE = C.claude;
  // rampa: basamento a gradoni, fossa per la fiamma e anello a strisce
  g.add(at(cyl(4.2, 4.5, 0.35, mat(C.metalDark), 32), 0, 0.17, 0));
  g.add(at(cyl(3.5, 3.7, 0.3, mat(C.metal), 32), 0, 0.5, 0));
  const trench = box(1.6, 0.06, 6.6, mat('#2b2f38'));
  trench.position.set(0, 0.66, 0);
  g.add(trench);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const s = box(1.2, 0.06, 0.32, mat(i % 2 ? C.hazard : C.hazardDark));
    s.position.set(Math.cos(a) * 3.25, 0.67, Math.sin(a) * 3.25);
    s.rotation.y = -a + Math.PI / 2;
    g.add(s);
  }
  // morsetti che tengono il razzo, si aprono al decollo
  const clamps = [];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const c = new THREE.Group();
    c.add(at(box(0.3, 1.0, 0.3, mat(C.metalDark), 0.05), 0, 0.5, 0));
    c.add(at(box(0.5, 0.18, 0.3, mat(C.hazard), 0.03), -0.2, 0.95, 0));
    c.position.set(Math.cos(a) * 1.55, 0.66, Math.sin(a) * 1.55);
    c.rotation.y = -a;
    g.add(c);
    clamps.push(c);
  }

  // ── il razzo (decolla) ──
  const ship = new THREE.Group();
  g.add(ship);
  const Y = 0.7;   // base dell'ugello
  const white = mat(C.white), red = mat(RED), orange = mat(ORANGE), dark = mat('#3a3f4b'), steel = mat(C.metal);
  // ugello principale svasato
  ship.add(at(lathe([[0.78, 0], [0.7, 0.18], [0.52, 0.45], [0.42, 0.7], [0.5, 0.78]], dark), 0, Y, 0));
  // primo stadio
  ship.add(at(cyl(1.0, 1.0, 3.6, white, 32), 0, Y + 0.78 + 1.8, 0));
  ship.add(at(cyl(1.02, 1.02, 0.55, orange, 32), 0, Y + 1.35, 0));
  ship.add(at(cyl(1.02, 1.02, 0.1, dark, 32), 0, Y + 1.72, 0));
  // anello tra gli stadi
  ship.add(at(lathe([[1.0, 0], [1.02, 0.08], [0.94, 0.38], [0.92, 0.42]], dark), 0, Y + 4.38, 0));
  // secondo stadio
  ship.add(at(cyl(0.92, 0.92, 3.0, white, 32), 0, Y + 4.8 + 1.5, 0));
  ship.add(at(cyl(0.94, 0.94, 0.12, red, 32), 0, Y + 5.2, 0));
  ship.add(at(cyl(0.94, 0.94, 0.12, red, 32), 0, Y + 7.55, 0));
  // oblò con la cornice
  for (const [y, r] of [[Y + 6.0, 0.28], [Y + 6.75, 0.2]]) {
    const w = cyl(r, r, 0.1, glow('#9fe6ff', 0.6), 18);
    w.rotation.x = Math.PI / 2;
    w.position.set(0, y, 0.9);
    ship.add(w);
    const rim = torus(r + 0.03, 0.05, steel);
    rim.position.set(0, y, 0.93);
    ship.add(rim);
  }
  // ogiva curva e antenna
  ship.add(at(lathe(ogive(0.92, 2.6, 0), red), 0, Y + 7.8, 0));
  ship.add(at(cyl(0.025, 0.025, 0.6, steel, 6), 0, Y + 10.6, 0));
  ship.add(at(sphere(0.07, glow('#ff6b5e', 1.2), 8, 6), 0, Y + 10.92, 0));
  // quattro alette a freccia
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;   // in diagonale, lontane dai razzi laterali
    const f = finMesh(red);
    f.position.set(Math.sin(a) * 0.95, Y + 0.85, Math.cos(a) * 0.95);
    f.rotation.y = a - Math.PI / 2;
    ship.add(f);
  }
  // due razzi laterali
  for (const sx of [-1, 1]) {
    const b = new THREE.Group();
    b.add(at(lathe([[0.4, 0], [0.34, 0.2], [0.26, 0.42], [0.3, 0.5]], dark, 18), 0, 0, 0));
    b.add(at(cyl(0.42, 0.42, 3.6, white, 20), 0, 0.5 + 1.8, 0));
    b.add(at(cyl(0.44, 0.44, 0.35, orange, 20), 0, 0.95, 0));
    b.add(at(lathe(ogive(0.42, 1.1, 0), red, 18), 0, 4.1, 0));
    for (const y of [1.4, 3.4]) b.add(at(box(0.5, 0.1, 0.16, steel, 0.02), -sx * 0.45, y, 0));
    b.position.set(sx * 1.45, Y + 0.1, 0);
    ship.add(b);
  }
  // fiamma a strati (nascosta finché non si accende)
  const flame = new THREE.Group();
  const outer = cone(0.75, 3.4, glow('#ff8a3d', 1.3), 16);
  outer.rotation.x = Math.PI;
  outer.position.y = -1.7;
  const inner = cone(0.42, 2.2, glow('#fff1b8', 1.8), 14);
  inner.rotation.x = Math.PI;
  inner.position.y = -1.1;
  flame.add(outer, inner);
  for (const sx of [-1, 1]) {
    const bf = cone(0.34, 1.8, glow('#ffb347', 1.4), 12);
    bf.rotation.x = Math.PI;
    bf.position.set(sx * 1.45, -0.6, 0);
    flame.add(bf);
  }
  flame.position.y = Y;
  flame.visible = false;
  ship.add(flame);

  // ── torre di lancio a traliccio con braccio di servizio ──
  const tower = new THREE.Group();
  const TW = 1.3, TH = 12.5;
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) tower.add(at(box(0.16, TH, 0.16, mat(C.metalDark)), x * TW / 2, TH / 2, z * TW / 2));
  for (let y = 1.2; y < TH; y += 1.5) {
    for (const [dx, dz, ry] of [[0, -1, 0], [0, 1, 0], [-1, 0, Math.PI / 2], [1, 0, Math.PI / 2]]) {
      const brace = box(0.07, 1.95, 0.07, mat(ORANGE));
      brace.position.set(dx * TW / 2, y + 0.75, dz * TW / 2);
      if (ry) brace.rotation.set(0.72, 0, 0);   // lati: diagonale nel piano y-z
      else brace.rotation.set(0, 0, 0.72);      // fronte e retro: diagonale nel piano x-y
      tower.add(brace);
    }
    tower.add(at(box(TW + 0.1, 0.08, TW + 0.1, mat(C.metalDark)), 0, y, 0));
  }
  tower.add(at(box(TW + 0.4, 0.12, TW + 0.4, mat(C.metalDark)), 0, TH, 0));
  const beacon = sphere(0.16, glow('#ff4d4d', 1.4), 10, 8);
  beacon.position.set(0, TH + 0.25, 0);
  tower.add(beacon);
  tower.position.set(-3.3, 0.66, 0);
  g.add(tower);
  // braccio: ruota attorno alla torre e si allontana dal razzo prima del decollo
  const arm = new THREE.Group();
  arm.add(at(box(2.0, 0.22, 0.55, mat(C.metalDark), 0.04), 1.0, 0, 0));
  arm.add(at(box(2.0, 0.06, 0.06, mat(C.hazard)), 1.0, 0.45, 0.25));
  arm.add(at(box(0.5, 0.8, 0.7, mat(C.panel), 0.06), 2.05, 0.3, 0));
  arm.position.set(-3.3 + TW / 2, Y + 7.0, 0);
  g.add(arm);
  g.userData = { ship, flame, arm, beacon, clamps };
  return g;
}

function makeRover() {
  const g = new THREE.Group();
  const wheels = [];
  for (const x of [-1.1, 0, 1.1]) for (const z of [-0.85, 0.85]) {
    const w = cyl(0.36, 0.36, 0.3, mat('#3b3f4b'), 12);
    w.rotation.x = Math.PI / 2;
    w.position.set(x, 0.36, z);
    g.add(w);
    wheels.push(w);
  }
  g.add(at(box(2.8, 0.5, 1.4, mat(C.white), 0.1), 0, 0.85, 0));
  g.add(at(box(2.9, 0.08, 1.5, mat(C.solar), 0.02), 0, 1.14, 0));
  g.add(at(box(0.6, 0.12, 1.42, mat(C.claude)), -0.9, 0.85, 0));
  g.add(at(cyl(0.06, 0.06, 1.2, mat(C.metalDark), 6), 1.05, 1.7, 0.4));
  g.add(at(box(0.45, 0.3, 0.3, mat(C.white), 0.05), 1.05, 2.35, 0.4));
  for (const z of [0.3, 0.5]) g.add(at(sphere(0.06, mat('#1d2438'), 8, 6), 1.29, 2.37, z));
  g.userData.wheels = wheels;
  return g;
}

// ───────────────────────── vapore e polvere ─────────────────────────

class Puffs {
  constructor(scene, color = '#ffffff', max = 90) {
    this.items = [];
    this.material = new THREE.MeshToonMaterial({ color, transparent: true, opacity: 0.85 });
    this.geo = new THREE.IcosahedronGeometry(0.35, 0);
    this.scene = scene;
    this.max = max;
  }
  emit(pos, opts = {}) {
    if (this.items.length >= this.max) return;
    const m = new THREE.Mesh(this.geo, opts.material || this.material);
    m.position.copy(pos);
    m.scale.setScalar(opts.size || 0.6);
    this.scene.add(m);
    this.items.push({
      m, life: 0, ttl: opts.ttl || 2.4,
      v: opts.v ? opts.v.clone() : new THREE.Vector3((Math.random() - 0.5) * 0.3, 1.1, (Math.random() - 0.5) * 0.3),
      grow: opts.grow ?? 0.7, gravity: opts.gravity || 0, spin: Math.random() * 2,
    });
  }
  tick(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.life += dt;
      p.v.y -= p.gravity * dt;
      p.m.position.addScaledVector(p.v, dt);
      p.m.rotation.y += p.spin * dt;
      const k = p.life / p.ttl;
      p.m.scale.setScalar(Math.max(0.01, (p.m.scale.x + p.grow * dt) * (k > 0.7 ? 0.97 : 1)));
      if (k >= 1) { this.scene.remove(p.m); this.items.splice(i, 1); }
    }
  }
}

// ───────────────────────── cupole ─────────────────────────

// Cupola abitativa a spicchi: gli spicchi rivolti verso la camera si aprono per mostrare l'interno.
// Davanti (verso +z locale) c'è la camera stagna, un tunnel da cui entrano gli astronauti.
function makeDomeShell(R, color, opts = {}) {
  const g = new THREE.Group();
  const walls = [];
  const sy = opts.squash ?? 0.82;
  const segs = 10;
  const step = (Math.PI * 2) / segs;
  // base, pavimento e anello colorato
  g.add(at(cyl(R + 0.35, R + 0.55, 0.35, mat(C.metal), 40), 0, 0.175, 0));
  const fl = cyl(R - 0.05, R - 0.05, 0.06, mat(C.floor), 40);
  fl.position.y = 0.37;
  fl.castShadow = false;
  g.add(fl);
  for (let k = 1; k <= 2; k++) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(k * R / 3 - 0.04, k * R / 3 + 0.04, 40), mat('#c4bfb8'));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.41;
    g.add(ring);
  }
  const base = torus(R + 0.02, 0.18, mat(color));
  base.rotation.x = Math.PI / 2;
  base.position.y = 0.4;
  g.add(base);
  // spicchi
  for (let i = 0; i < segs; i++) {
    const phi = i * step;
    const mid = phi + step / 2;
    const dir = new THREE.Vector3(-Math.cos(mid), 0, Math.sin(mid));
    if (dir.z > 0.92) continue; // apertura per la camera stagna
    const m = mat(C.panel, { unique: true, transparent: true, flatShading: true });
    m.side = THREE.DoubleSide;
    const wedge = new THREE.Mesh(new THREE.SphereGeometry(R, 3, 7, phi, step, 0, Math.PI / 2), m);
    wedge.scale.y = sy;
    wedge.position.y = 0.38;
    wedge.castShadow = true;
    wedge.receiveShadow = true;
    // nervatura colorata sul bordo dello spicchio
    const ribM = mat(color, { unique: true, transparent: true });
    const rib = new THREE.Mesh(new THREE.TorusGeometry(R + 0.03, 0.09, 5, 14, Math.PI / 2), ribM);
    rib.rotation.y = Math.PI + phi;
    wedge.add(rib);
    // fascia orizzontale colorata a un terzo dell'altezza
    const bh = R * 0.34;
    const bandGeo = new THREE.TorusGeometry(Math.sqrt(R * R - bh * bh) + 0.03, 0.12, 5, 4, step);
    bandGeo.rotateX(-Math.PI / 2);
    const band = new THREE.Mesh(bandGeo, mat(color, { unique: true, transparent: true }));
    band.rotation.y = Math.PI - phi - step;
    band.position.y = bh;
    wedge.add(band);
    // oblò su alcuni spicchi
    if (opts.windows !== false && i % 2 === 0) {
      const el2 = 0.42;
      const wpos = new THREE.Vector3(-Math.cos(mid) * Math.cos(el2) * R, Math.sin(el2) * R, Math.sin(mid) * Math.cos(el2) * R);
      const wm = new THREE.MeshToonMaterial({ color: C.glass, emissive: '#ffd27a', emissiveIntensity: 0, transparent: true });
      const win = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.16, 16), wm);
      win.position.copy(wpos);
      win.lookAt(wpos.clone().multiplyScalar(2));
      win.rotateX(Math.PI / 2);
      wedge.add(win);
      (g.userData.windows ||= []).push(win);
    }
    g.add(wedge);
    walls.push({ mesh: wedge, normal: dir, opacity: 1 });
  }
  // camera stagna (tunnel) davanti
  const tunnelLen = 2.6;
  const tm = mat(C.panel, { unique: true, transparent: true });
  tm.side = THREE.DoubleSide;
  const tunnel = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 1.7, tunnelLen, 16, 1, true, -Math.PI / 2, Math.PI), tm);
  tunnel.rotation.x = -Math.PI / 2;
  tunnel.position.set(0, 0.38, R - 0.3 + tunnelLen / 2);
  tunnel.castShadow = true;
  for (const zz of [-tunnelLen / 2 + 0.2, tunnelLen / 2 - 0.1]) {
    const rr = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.12, 6, 16, Math.PI), mat(color, { unique: true, transparent: true }));
    rr.rotation.x = Math.PI / 2;
    rr.position.y = zz;
    tunnel.add(rr);
  }
  g.add(tunnel);
  walls.push({ mesh: tunnel, normal: new THREE.Vector3(0, 0, 1), opacity: 1, front: true });
  g.add(at(box(3.3, 0.1, tunnelLen + 0.4, mat(C.floor), 0.03), 0, 0.33, R - 0.3 + tunnelLen / 2));
  // rampa dal pavimento del tunnel alla strada: niente più gradino né vuoto davanti alla porta
  const rampZ0 = R - 0.1 + tunnelLen, rampLen = 1.0, rampRise = 0.32;
  const ramp = box(2.6, 0.1, Math.hypot(rampLen, rampRise), mat(C.floor), 0.02);
  ramp.position.set(0, 0.38 - rampRise / 2 - 0.05, rampZ0 + rampLen / 2);
  ramp.rotation.x = Math.atan2(rampRise, rampLen);
  ramp.castShadow = false;
  g.add(ramp);
  // luce in cima: si accende quando qualcuno lavora
  const beacon = sphere(0.28, new THREE.MeshToonMaterial({ color, emissive: color, emissiveIntensity: 0.15 }));
  beacon.position.y = 0.38 + R * sy + 0.15;
  g.add(beacon);
  // sfiato esterno (vapore quando c'è lavoro)
  const vent = new THREE.Group();
  vent.add(at(cyl(0.3, 0.34, 2.2, mat(C.metal), 10), 0, 1.1, 0));
  vent.add(at(cyl(0.4, 0.4, 0.14, mat(color), 10), 0, 2.25, 0));
  vent.position.set(R * 0.72, 0, -R * 0.72);
  g.add(vent);
  g.userData.beacon = beacon;
  g.userData.vent = vent;
  g.userData.top = 0.38 + R * sy;
  return { group: g, walls, doorZ: R + tunnelLen + 0.6 };
}

function desk(color = '#c8ccd2', screenColor = '#8fd3ff') {
  const g = new THREE.Group();
  g.add(at(box(1.6, 0.1, 0.8, mat(color), 0.03), 0, 0.8, 0));
  for (const [x, z] of [[-0.7, -0.32], [0.7, -0.32], [-0.7, 0.32], [0.7, 0.32]]) g.add(at(box(0.08, 0.8, 0.08, mat(C.metalDark)), x, 0.4, z));
  g.add(at(box(0.85, 0.55, 0.08, mat('#2b3245'), 0.03), 0, 1.2, 0.15));
  g.add(at(box(0.1, 0.3, 0.1, mat('#2b3245')), 0, 0.95, 0.15));
  g.add(at(box(0.3, 0.03, 0.2, mat('#2b3245')), 0, 0.86, 0.15));
  // lo schermo guarda chi è seduto (verso -z); sul retro una lucina dello stesso colore si vede da fuori
  const screenMat = new THREE.MeshBasicMaterial({ color: C.screenOff });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.74, 0.44), screenMat);
  screen.position.set(0, 1.2, 0.105);
  screen.rotation.y = Math.PI;
  g.add(screen);
  const logo = new THREE.Mesh(new THREE.CircleGeometry(0.07, 12), screenMat);
  logo.position.set(0, 1.22, 0.195);
  g.add(logo);
  g.userData.screen = screen;
  g.userData.screenColor = new THREE.Color(screenColor);
  g.add(at(box(0.6, 0.04, 0.22, mat('#e9eef7'), 0.01), 0, 0.87, -0.2));
  g.add(chair());
  return g;
}

// sedia con seduta a 0.55, gamba e piede a stella; dietro la scrivania (z -0.85)
function chair(z = -0.85, back = true) {
  const ch = new THREE.Group();
  ch.add(at(box(0.62, 0.1, 0.62, mat('#46516b'), 0.05), 0, 0.5, 0));
  if (back) ch.add(at(box(0.62, 0.7, 0.1, mat('#46516b'), 0.05), 0, 0.88, -0.3));
  ch.add(at(cyl(0.05, 0.05, 0.45, mat('#2b3245'), 6), 0, 0.25, 0));
  for (let i = 0; i < 4; i++) {
    const leg = box(0.42, 0.05, 0.06, mat('#2b3245'));
    leg.position.y = 0.03;
    leg.rotation.y = i * Math.PI / 4 * 2 + Math.PI / 4;
    ch.add(leg);
  }
  ch.position.set(0, 0, z);
  return ch;
}

// Simbolo in cima a ogni cupola.
const PROPS = {
  legale() {
    const g = new THREE.Group();
    g.add(at(cyl(0.08, 0.08, 1.6, mat('#d4a73c'), 8), 0, 0.8, 0));
    const beam = box(2, 0.1, 0.1, mat('#d4a73c'));
    beam.position.y = 1.6;
    g.add(beam);
    for (const x of [-0.9, 0.9]) {
      g.add(at(cyl(0.01, 0.01, 0.6, mat('#d4a73c'), 4), x, 1.3, 0));
      g.add(at(cyl(0.4, 0.2, 0.12, mat('#f0c95a'), 14), x, 1.0, 0));
    }
    g.userData.beam = beam;
    return g;
  },
  seo() {
    const g = new THREE.Group();
    g.add(at(cone(0.5, 2.6, mat(C.metal), 4), 0, 1.3, 0));
    g.add(at(sphere(0.16, glow('#4fb3a9', 1)), 0, 2.7, 0));
    const waves = [];
    for (let i = 0; i < 3; i++) {
      const w = torus(0.5, 0.05, new THREE.MeshToonMaterial({ color: '#7ee0c3', emissive: '#7ee0c3', emissiveIntensity: 0.5, transparent: true, opacity: 0.8 }));
      w.rotation.x = Math.PI / 2;
      w.position.y = 2.7;
      w.castShadow = false;
      g.add(w);
      waves.push(w);
    }
    g.userData.waves = waves;
    return g;
  },
  ingegneria() {
    const g = new THREE.Group();
    const gear = new THREE.Group();
    gear.add(cyl(0.7, 0.7, 0.3, mat('#9aa3b5'), 20));
    for (let i = 0; i < 8; i++) gear.add(at(box(0.3, 0.3, 0.3, mat('#9aa3b5')), Math.cos(i * Math.PI / 4) * 0.85, 0, Math.sin(i * Math.PI / 4) * 0.85));
    gear.add(cyl(0.25, 0.25, 0.35, mat('#f0a04b'), 12));
    gear.rotation.x = Math.PI / 2;
    gear.position.y = 1.4;
    g.add(gear);
    g.userData.spin = gear;
    return g;
  },
  informatica() {
    const g = new THREE.Group();
    g.add(at(cyl(0.1, 0.1, 1, mat('#9aa3b5'), 8), 0, 0.5, 0));
    const dish = sphere(1, mat(C.white), 18, 8);
    dish.scale.set(1, 0.32, 1);
    dish.rotation.x = deg(-40);
    dish.position.y = 1.3;
    g.add(dish);
    const tip = sphere(0.12, glow('#ff6b6b', 1));
    tip.position.set(0, 1.75, 0.35);
    g.add(tip);
    g.userData.blink = tip;
    g.userData.spin = dish;
    return g;
  },
  ricerca() {
    const g = new THREE.Group();
    g.add(at(cyl(0.5, 0.6, 0.3, mat(C.metalDark), 12), 0, 0.15, 0));
    g.add(at(cyl(0.08, 0.08, 1.1, mat(C.metal), 6), 0, 0.8, 0));
    const tube = cyl(0.22, 0.3, 1.8, mat(C.white), 14);
    tube.rotation.z = deg(-55);
    tube.position.set(0.3, 1.5, 0);
    g.add(tube);
    const cap = cyl(0.31, 0.31, 0.2, mat('#e07a7a'), 14);
    cap.rotation.z = deg(-55);
    cap.position.set(0.95, 1.95, 0);
    g.add(cap);
    g.userData.spin = g;
    return g;
  },
  design() {
    const g = new THREE.Group();
    const pal = cyl(0.9, 0.9, 0.12, mat('#e9c99b'), 20);
    pal.rotation.x = Math.PI / 2.4;
    pal.position.y = 1.2;
    g.add(pal);
    ['#e35d5b', '#5b8def', '#f5c542', '#7cc576', '#c3a6ff'].forEach((col, i) => {
      const a = i * 1.1;
      g.add(at(sphere(0.14, mat(col), 10, 8), Math.cos(a) * 0.5, 1.2 + Math.sin(a) * 0.19, 0.1 + Math.sin(a) * 0.46));
    });
    g.userData.spin = g;
    return g;
  },
  finanza() {
    const g = new THREE.Group();
    const coin = cyl(0.75, 0.75, 0.18, mat('#f0c95a'), 24);
    coin.rotation.x = Math.PI / 2;
    coin.position.y = 1.4;
    g.add(coin);
    g.add(at(box(0.25, 0.7, 0.05, mat('#d4a73c')), 0, 1.4, 0.1));
    g.userData.spin = coin;
    return g;
  },
  salute() {
    const g = new THREE.Group();
    const cross = new THREE.Group();
    cross.add(box(1.2, 0.38, 0.25, mat('#e35d5b'), 0.06));
    cross.add(box(0.38, 1.2, 0.25, mat('#e35d5b'), 0.06));
    cross.position.y = 1.3;
    g.add(cross);
    g.userData.spin = cross;
    return g;
  },
  ettore() {
    const g = new THREE.Group();
    const db = new THREE.Group();
    const bar = cyl(0.07, 0.07, 1.3, mat('#5b6273'), 8);
    bar.rotation.z = Math.PI / 2;
    db.add(bar);
    for (const x of [-0.55, 0.55]) {
      const plate = cyl(0.32, 0.32, 0.18, mat('#2b3245'), 16);
      plate.rotation.z = Math.PI / 2;
      plate.position.x = x;
      db.add(plate);
    }
    db.position.y = 1.2;
    g.add(db);
    g.userData.spin = db;
    return g;
  },
};

function interiorProps(id, g) {
  const back = -3.2;
  const add = (m, x, y, z) => { m.position.set(x, y, z); g.add(m); return m; };
  switch (id) {
    case 'legale': {
      for (const x of [-2.2, 2.2]) {
        const shelf = add(box(1.5, 2.2, 0.5, mat(C.metalDark), 0.04), x, 1.5, back);
        shelf.lookAt(0, 1.5, 0);
        for (let r = 0; r < 3; r++) for (let i = 0; i < 4; i++) {
          const b = box(0.22, 0.48, 0.35, mat(['#e07a7a', '#5b8def', '#f5c542', '#8e7cc3'][(i + r) % 4]));
          b.position.set(-0.5 + i * 0.33, -0.7 + r * 0.7, 0.1);
          shelf.add(b);
        }
      }
      break;
    }
    case 'ricerca': {
      const jarMat = new THREE.MeshToonMaterial({ color: '#d8f1ff', transparent: true, opacity: 0.35 });
      for (const x of [-2.2, 2.2]) {
        const shelf = add(box(1.5, 2.2, 0.6, mat(C.white), 0.04), x, 1.5, back);
        shelf.lookAt(0, 1.5, 0);
        for (let r = 0; r < 3; r++) for (let i = 0; i < 3; i++) {
          const rock = blob(0.16, mat([C.rock, C.rockLight, '#d9a066'][(i + r) % 3]), 0);
          rock.position.set(-0.45 + i * 0.45, -0.65 + r * 0.65, 0.18);
          shelf.add(rock);
          const jar = cyl(0.2, 0.2, 0.42, jarMat, 10);
          jar.position.copy(rock.position);
          jar.castShadow = false;
          shelf.add(jar);
        }
      }
      break;
    }
    case 'seo': {
      const scr = add(box(3, 1.5, 0.12, mat('#2b3245'), 0.05), 0, 2.2, back - 0.2);
      [0.4, 0.7, 0.5, 1.0, 1.2].forEach((h, i) => scr.add(at(box(0.3, h, 0.05, glow('#7ee0c3', 0.6)), -1.1 + i * 0.55, -0.6 + h / 2, 0.08)));
      break;
    }
    case 'ingegneria': {
      const wheel = add(cyl(0.7, 0.7, 0.4, mat('#3b3f4b'), 14), 2.4, 1.05, back + 0.3);
      wheel.rotation.x = Math.PI / 2;
      const arm = new THREE.Group();
      arm.add(at(cyl(0.3, 0.35, 0.3, mat('#f0a04b'), 10), 0, 0.15, 0));
      const s1 = box(0.22, 1.4, 0.22, mat('#f0a04b'), 0.05); s1.position.set(0, 0.9, 0); s1.rotation.z = 0.3; arm.add(s1);
      const s2 = box(0.18, 1.0, 0.18, mat(C.white), 0.05); s2.position.set(-0.45, 1.7, 0); s2.rotation.z = 1.2; arm.add(s2);
      add(arm, -2.4, 0.38, back + 0.3);
      g.userData.arm = arm;
      break;
    }
    case 'informatica': {
      for (const x of [-2.2, 2.2]) {
        const rack = add(box(1, 2.4, 0.8, mat('#2b3245'), 0.04), x, 1.6, back);
        rack.lookAt(0, 1.6, 0);
        for (let i = 0; i < 6; i++) {
          const led = box(0.08, 0.08, 0.02, glow(i % 3 ? '#6bff9a' : '#5bc0ff', 1));
          led.position.set(-0.3 + (i % 2) * 0.2, -0.9 + i * 0.33, 0.41);
          rack.add(led);
          (g.userData.leds ||= []).push(led);
        }
      }
      break;
    }
    case 'design': {
      const easel = new THREE.Group();
      easel.add(at(box(1.4, 1.1, 0.06, mat('#ffffff'), 0.02), 0, 1.8, 0));
      easel.add(at(box(1.2, 0.9, 0.02, mat('#f28cb1')), 0, 1.8, 0.04));
      easel.add(at(box(0.08, 2.4, 0.08, mat(C.metalDark)), -0.5, 1.2, -0.2));
      easel.add(at(box(0.08, 2.4, 0.08, mat(C.metalDark)), 0.5, 1.2, -0.2));
      add(easel, 2.3, 0.38, back + 0.5).lookAt(0, 0.38, 0);
      break;
    }
    case 'finanza': {
      for (let i = 0; i < 3; i++) for (let j = 0; j < 2 - (i % 2); j++) {
        const cr = makeCrate(rng(i * 7 + j + 1));
        cr.scale.setScalar(0.8);
        add(cr, 2.3 - i * 0.2, 0.38 + j * 0.65, back + 0.5 - i * 0.1);
      }
      for (let i = 0; i < 4; i++) add(cyl(0.25, 0.25, 0.1 + i * 0.05, mat('#f0c95a'), 14), -2.6 + i * 0.3, 0.43 + i * 0.03, back + 0.6);
      break;
    }
    case 'ettore': {
      // rack con bilanciere e panca piana
      for (const x of [-1.1, 1.1]) add(box(0.12, 1.8, 0.12, mat(C.metalDark), 0.02), x, 1.3, back + 0.6);
      const bar = add(cyl(0.04, 0.04, 2.6, mat('#9aa3b5'), 8), 0, 1.75, back + 0.6);
      bar.rotation.z = Math.PI / 2;
      for (const x of [-1.05, 1.05]) {
        const plate = add(cyl(0.3, 0.3, 0.1, mat('#2b3245'), 16), x * 1.08, 1.75, back + 0.6);
        plate.rotation.z = Math.PI / 2;
      }
      add(box(0.5, 0.12, 1.4, mat('#e8833a'), 0.04), 0, 0.85, back + 1.6);
      add(box(0.12, 0.45, 0.12, mat(C.metalDark), 0.02), 0, 0.6, back + 1.6);
      break;
    }
    case 'salute': {
      const bike = new THREE.Group();
      bike.add(at(box(0.2, 0.15, 1.4, mat('#e35d5b'), 0.05), 0, 0.7, 0));
      const wh = torus(0.35, 0.05, mat('#2b3245'));
      wh.rotation.y = Math.PI / 2;
      wh.position.set(0, 0.4, 0.55);
      bike.add(wh);
      bike.add(at(box(0.5, 0.1, 0.3, mat('#2b3245')), 0, 1.0, -0.45));
      add(bike, 2.5, 0.38, back + 0.8);
      const bed = add(box(1.8, 0.5, 0.9, mat(C.white), 0.1), -2.3, 0.63, back + 0.6);
      bed.rotation.y = 0.5;
      bed.add(at(box(0.5, 0.15, 0.7, mat('#bfe6ff'), 0.05), -0.6, 0.3, 0));
      break;
    }
    default:
      break;
  }
}

const DOME_R = 5.6;

// ── Alloggi: il dormitorio della base, un letto a capsula per ogni astronauta ──
const DORM_R = 10;
function makeBed(color) {
  const g = new THREE.Group();   // testa verso -z, piedi verso +z
  g.add(at(box(0.9, 0.3, 2.1, mat(C.metal), 0.05), 0, 0.15, 0));
  g.add(at(box(0.8, 0.14, 1.94, mat('#eeeae2'), 0.05), 0, 0.37, 0));
  g.add(at(box(0.84, 0.07, 1.15, mat(color), 0.03), 0, 0.47, 0.38));
  g.add(at(box(0.56, 0.12, 0.34, mat('#ffffff'), 0.06), 0, 0.5, -0.72));
  g.add(at(box(0.9, 0.95, 0.14, mat(color), 0.05), 0, 0.47, -1.05));
  g.add(at(sphere(0.07, glow('#ffd27a', 0.8), 8, 6), 0.28, 0.86, -0.96));
  return g;
}
function makeDorm(place, beds) {
  const root = new THREE.Group();
  const color = place.color;
  const { group, walls, doorZ } = makeDomeShell(DORM_R, color);
  root.add(group);
  const rug = cyl(2.8, 2.8, 0.03, mat('#d9d3f0'), 32);
  rug.position.set(0, 0.42, 0);
  rug.castShadow = false;
  group.add(rug);
  // letti in cerchio lungo la parete, testa verso il muro; lo spazio davanti alla porta resta libero
  const slots = [];
  const a0 = deg(22), a1 = deg(338);
  const pt = (a, r, y) => new THREE.Vector3(Math.sin(a) * r, y, Math.cos(a) * r);
  for (let i = 0; i < beds; i++) {
    const a = a0 + ((a1 - a0) * i) / (beds - 1);
    const b = makeBed(BED_COLORS[i % BED_COLORS.length]);
    b.position.copy(pt(a, 7.0, 0.4));
    b.rotation.y = a + Math.PI;
    group.add(b);
    slots.push({ local: pt(a, 6.15, 1.02), facing: a + Math.PI, sit: false, bed: true, via: [pt(a, 4.4, 0.4), pt(a, 5.45, 0.4)] });
  }
  const sign = label(`<span>${esc(place.icon)}</span><span class="nm">${esc(place.name)}</span><span class="n" hidden></span>`, 'sign', color);
  sign.position.set(0, group.userData.top + 3.4, 0);
  root.add(sign);
  Object.assign(place, {
    D: DORM_R * 2, root, walls, roof: null, slots, sign, dome: true, door: new THREE.Vector3(0, 0, doorZ),
    beacon: group.userData.beacon, vent: group.userData.vent, windows: group.userData.windows || [],
    leds: group.userData.leds || [], prop: null,
  });
  return root;
}
const BED_COLORS = ['#5b8def', '#e0875a', '#2bb3a3', '#a55eea', '#f2a600', '#e35d8f', '#4caf50', '#7a8cff'];

function makeOffice(o, place) {
  const root = new THREE.Group();
  const { group, walls, doorZ } = makeDomeShell(DOME_R, o.color);
  root.add(group);
  const prop = (PROPS[o.id] || (() => new THREE.Group()))();
  prop.position.y = group.userData.top + 0.25;
  root.add(prop);
  interiorProps(o.id, group);
  const rug = cyl(2.2, 2.2, 0.03, mat('#' + new THREE.Color(o.color).lerp(new THREE.Color('#ffffff'), 0.45).getHexString()), 28);
  rug.position.set(0, 0.42, 1.4);
  rug.castShadow = false;
  group.add(rug);
  const slots = [];
  for (const [x, z, ry] of [[-2.3, -1.0, 0.35], [0, -1.35, 0], [2.3, -1.0, -0.35]]) {
    const d = desk('#c8ccd2', o.color);
    d.position.set(x, 0.38, z);
    d.rotation.y = ry;
    group.add(d);
    const seat = new THREE.Vector3(0, 0, -0.85).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry).add(new THREE.Vector3(x, 0.38, z));
    slots.push({ local: seat, facing: ry, desk: d, sit: true });
  }
  for (const [x, z] of [[-2.6, 1.6], [2.6, 1.6], [-1.1, 2.6], [1.1, 2.6]]) slots.push({ local: new THREE.Vector3(x, 0.38, z), facing: 0, sit: false });
  const sign = label(`<span>${esc(o.icon)}</span><span class="nm">${esc(o.name)}</span><span class="n" hidden></span>`, 'sign', o.color);
  sign.position.set(0, group.userData.top + 3.6, 0);
  root.add(sign);
  Object.assign(place, {
    D: DOME_R * 2, root, walls, roof: null, prop, slots, sign, dome: true,
    door: new THREE.Vector3(0, 0, doorZ), beacon: group.userData.beacon, vent: group.userData.vent,
    windows: group.userData.windows || [], leds: group.userData.leds || [], arm: group.userData.arm,
  });
  return root;
}

function makeCoworking(o, place) {
  const root = new THREE.Group();
  const slots = [];
  root.add(at(cyl(7.2, 7.5, 0.25, mat(C.metal), 40), 0, 0.12, 0.5));
  root.add(at(cyl(7.0, 7.0, 0.05, mat(C.floor), 40), 0, 0.27, 0.5));
  const geo = cutDoorways(new THREE.SphereGeometry(7.4, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2), [
    { az: Math.PI, half: deg(18), maxY: 4.6 }, { az: 0, half: deg(18), maxY: 4.6 },
  ]);
  const glass = new THREE.Mesh(geo, new THREE.MeshToonMaterial({ color: '#ffe9cf', transparent: true, opacity: 0.18, depthWrite: false, flatShading: true, side: THREE.DoubleSide }));
  glass.scale.y = 0.6;
  glass.position.set(0, 0.28, 0.5);
  root.add(glass);
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.6 }));
  frame.scale.y = 0.6;
  frame.position.copy(glass.position);
  root.add(frame);
  // archi sulle due porte: verso la piazza e verso il razzo
  for (const dir of [-1, 1]) {
    const a = doorArch(2.2, 0.7, '#d9a441');
    a.position.set(0, 0.28, 0.5 + dir * 7.0);
    a.rotation.set(-dir * 0.42, dir < 0 ? Math.PI : 0, 0);
    root.add(a);
  }
  const tableCols = ['#e35d5b', '#5b8def', '#f5c542', '#7cc576'];
  [[-3.4, -1.2], [3.4, -1.2], [-3.4, 2.2], [3.4, 2.2]].forEach(([x, z], i) => {
    const t = new THREE.Group();
    t.add(at(cyl(0.7, 0.7, 0.08, mat(C.white), 20), 0, 0.8, 0));
    t.add(at(cyl(0.72, 0.72, 0.05, mat(tableCols[i]), 20), 0, 0.85, 0));
    t.add(at(cyl(0.06, 0.06, 0.8, mat(C.metalDark), 6), 0, 0.4, 0));
    t.add(at(box(0.5, 0.03, 0.34, mat('#9aa3b5'), 0.01), 0, 0.89, -0.15));
    const lid = new THREE.Group();
    lid.position.set(0, 0.9, 0.02);
    lid.rotation.x = deg(14);
    lid.add(at(box(0.5, 0.34, 0.025, mat('#9aa3b5'), 0.01), 0, 0.17, 0));
    const scrMat = new THREE.MeshBasicMaterial({ color: C.screenOff });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.28), scrMat);
    scr.position.set(0, 0.17, -0.014);
    scr.rotation.y = Math.PI;
    lid.add(scr);
    lid.add(at(new THREE.Mesh(new THREE.CircleGeometry(0.05, 12), scrMat), 0, 0.17, 0.014));
    t.add(lid);
    t.userData.screen = scr;
    t.userData.screenColor = new THREE.Color(C.claude);
    t.add(chair(-0.75, false));
    t.position.set(x, 0.28, z);
    root.add(t);
    slots.push({ local: new THREE.Vector3(x, 0.28, z - 0.75), facing: 0, desk: t, sit: true });
  });
  for (const [x, z] of [[-1.8, 4.2], [1.8, 4.2], [-5.3, 0.6], [5.3, 0.6]]) slots.push({ local: new THREE.Vector3(x, 0.28, z), facing: 0, sit: false });
  const kiosk = new THREE.Group();
  kiosk.add(at(box(1.6, 2.0, 1, mat(C.white), 0.12), 0, 1.0, 0));
  kiosk.add(at(box(1.62, 0.4, 1.02, mat(C.claude), 0.05), 0, 1.6, 0));
  kiosk.add(at(box(0.8, 0.5, 0.05, glow('#ffd9a0', 0.6), 0.03), 0, 1.0, 0.52));
  kiosk.position.set(-5.4, 0.28, -2.2);
  kiosk.rotation.y = deg(35);
  root.add(kiosk);
  const sign = label(`<span>${esc(o.icon)}</span><span class="nm">${esc(o.name)}</span><span class="n" hidden></span>`, 'sign small', '#d9a441');
  sign.position.set(0, 5.6, 0.5);
  root.add(sign);
  Object.assign(place, { root, walls: [], slots, sign, door: new THREE.Vector3(0, 0, -3.2), windows: [], leds: [] });
  return root;
}

function makeCouncil(c, place) {
  const root = new THREE.Group();
  [[10, 0.4, C.metalDark], [9.2, 0.8, C.metal], [8.4, 1.2, C.pad]].forEach(([r, y, col]) => root.add(at(cyl(r, r + 0.1, 0.4, mat(col), 40), 0, y - 0.2, 0)));
  const top = 1.2;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const l = box(0.5, 0.08, 0.2, glow('#ffd27a', 0.6));
    l.position.set(Math.sin(a) * 9.6, 0.42, Math.cos(a) * 9.6);
    l.rotation.y = a;
    l.castShadow = false;
    root.add(l);
  }
  const domeGeo = cutDoorways(new THREE.SphereGeometry(8, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), [{ az: 0, half: deg(13), maxY: 3.0 }]);
  // portale dorato sull'apertura e scalinata dalla strada alla pedana
  const portal = doorArch(1.72, 1.6, '#d4a73c');
  portal.position.set(0, top, 7.8);
  portal.rotation.x = -Math.atan2(7.8 - 7.03, 3.47);
  root.add(portal);
  for (let i = 0; i < 6; i++) {
    const h = 0.2 * (i + 1);
    const st = box(3.4, h, 0.46, mat(i % 2 ? C.metal : C.metalDark), 0.02);
    st.position.set(0, h / 2, 11.05 - i * 0.45);
    st.castShadow = false;
    root.add(st);
  }
  const domeMat = new THREE.MeshToonMaterial({ color: '#cfeaff', transparent: true, opacity: 0.28, depthWrite: false, flatShading: true });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.position.y = top;
  root.add(dome);
  const ringMat = new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.85 });
  const frame = new THREE.LineSegments(new THREE.EdgesGeometry(domeGeo), ringMat);
  frame.position.y = top;
  root.add(frame);
  root.add(at(torus(8.02, 0.2, mat('#d4a73c')), 0, top + 0.1, 0).rotateX(Math.PI / 2));
  root.add(at(cyl(0.07, 0.07, 3, mat(C.metalDark), 6), 0, top + 9.4, 0));
  const flag = box(1.6, 0.9, 0.05, mat(C.claude), 0.02);
  flag.position.set(0.85, top + 10.4, 0);
  root.add(flag);
  root.add(at(cyl(2.6, 2.6, 0.18, mat(C.white), 40), 0, top + 0.95, 0));
  root.add(at(cyl(2.62, 2.62, 0.06, mat('#d4a73c'), 40), 0, top + 1.02, 0));
  root.add(at(cyl(0.5, 0.8, 0.9, mat(C.metalDark), 16), 0, top + 0.45, 0));
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), new THREE.MeshToonMaterial({ color: '#bfe6ff', emissive: '#7ec8ff', emissiveIntensity: 0.2, transparent: true, opacity: 0.9 }));
  crystal.position.y = top + 2.4;
  root.add(crystal);
  const holo = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 1.4, 1.2, 16, 1, true), new THREE.MeshBasicMaterial({ color: '#7ec8ff', transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  holo.position.y = top + 1.7;
  root.add(holo);
  const members = c.members || [];
  const slots = [];
  const n = Math.max(5, members.length + 2);
  for (let i = 0; i < n; i++) {
    const a = Math.PI + (i - (n - 1) / 2) * (Math.PI * 1.25 / (n - 1));
    const p = new THREE.Vector3(Math.sin(a) * 3.6, top, Math.cos(a) * 3.6);
    const seat = new THREE.Group();
    seat.add(at(box(0.8, 0.12, 0.8, mat('#8e2f3a'), 0.05), 0, 0.5, 0));
    seat.add(at(box(0.8, 1.5, 0.12, mat('#8e2f3a'), 0.05), 0, 1.25, -0.4));
    seat.add(at(box(0.8, 0.5, 0.8, mat(C.metal), 0.05), 0, 0.25, 0));
    seat.position.copy(p);
    seat.lookAt(0, top, 0);
    root.add(seat);
    const member = members[i - Math.floor((n - members.length) / 2)];
    slots.push({ local: p.clone(), facing: Math.atan2(-p.x, -p.z), sit: true, desk: null, seat: member ? member.id : null, chamber: 'gran', ang: Math.atan2(p.x, p.z) });
  }
  // emiciclo dei consigli minori: banchi più bassi verso l'ingresso, rivolti alla tavola del Gran Consiglio.
  // Prima commissione a sinistra, seconda a destra, la terza continua a sinistra dopo uno spazio.
  const chambers = [];
  const cursor = { '-1': 24, '1': 24 };
  (c.minor || []).slice(0, 4).forEach((ch, k) => {
    const side = k % 2 === 0 ? -1 : 1;
    const ids = (ch.members || []).slice(0, 6);
    const step = 12.5;
    const start = cursor[side];
    cursor[side] = start + ids.length * step + 8;
    ids.forEach((id, i) => {
      const a = deg(start + i * step) * side;
      const p = new THREE.Vector3(Math.sin(a) * 6.4, top, Math.cos(a) * 6.4);
      const stool = chair(0, true);
      stool.position.copy(p);
      stool.lookAt(0, top, 0);
      root.add(stool);
      // leggio con il suo schermo, rivolto a chi siede
      const lec = new THREE.Group();
      lec.add(at(box(0.8, 0.08, 0.5, mat(C.white), 0.03), 0, 0.84, 0).rotateX(deg(-12)));
      lec.add(at(box(0.7, 0.8, 0.12, mat(C.metal), 0.03), 0, 0.4, 0.12));
      lec.add(at(box(0.72, 0.06, 0.14, mat(ch.color || '#d4a73c')), 0, 0.62, 0.12));
      const screenMat = new THREE.MeshBasicMaterial({ color: C.screenOff });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.26), screenMat);
      screen.position.set(0, 0.9, -0.02);
      screen.rotation.set(deg(-78), Math.PI, 0, 'YXZ');
      lec.add(screen);
      lec.userData.screen = screen;
      lec.userData.screenColor = new THREE.Color(ch.color || '#8fd3ff');
      lec.position.set(Math.sin(a) * 5.7, top, Math.cos(a) * 5.7);
      lec.lookAt(0, top, 0);
      root.add(lec);
      slots.push({ local: p.clone(), facing: Math.atan2(-p.x, -p.z), sit: true, desk: lec, seat: id, chamber: ch.id, ang: a });
    });
    const mid = deg(start + ((ids.length - 1) * step) / 2) * side;
    const tag = label(`${esc(ch.icon || '')} ${esc(ch.name)}`, 'tag far', null);
    tag.position.set(Math.sin(mid) * 6.7, top + 2.3, Math.cos(mid) * 6.7);
    root.add(tag);
    chambers.push({ id: ch.id, tag });
  });
  const granTag = label(`👑 ${esc(c.chamberName || 'Gran Consiglio')}`, 'tag far', null);
  granTag.position.set(0, top + 3.8, -1.2);
  root.add(granTag);
  const sign = label(`<span>${esc(c.icon)}</span><span class="nm">${esc(c.name)}</span><span class="n" hidden></span>`, 'sign', '#d4a73c');
  sign.position.set(0, top + 12.6, 0);
  root.add(sign);
  const status = label('', 'tag', null);
  status.position.set(0, top + 11.5, 0);
  root.add(status);
  Object.assign(place, {
    root, walls: [], slots, sign, status, crystal, holo, domeMat, ringMat, chambers,
    door: new THREE.Vector3(0, 0, 11), floorY: top, windows: [], leds: [], flag,
    // corridoio interno lungo il bordo della cupola: si gira qui invece di tagliare tra banchi e tavolo
    ringLocal: (a) => new THREE.Vector3(Math.sin(a) * 7.6, top, Math.cos(a) * 7.6),
  });
  return root;
}

const LAB_R = 6.6;

function makeLab(isl, place, crew = null) {
  const root = new THREE.Group();
  const isAnti = isl.id === 'antigravity';
  const { group, walls, doorZ } = makeDomeShell(LAB_R, isl.color, { squash: 0.78 });
  root.add(group);
  const slots = [];
  const xs = [[-3.3, -0.6, 0.45], [-1.15, -1.3, 0.12], [1.15, -1.3, -0.12], [3.3, -0.6, -0.45]].slice(0, isl.labs || 4);
  for (const [x, z, ry] of xs) {
    const d = desk('#dfe6f5', isl.color);
    d.position.set(x, 0.38, z);
    d.rotation.y = ry;
    group.add(d);
    for (let k = 0; k < 3; k++) {
      const col = ['#6bff9a', '#ff8fa3', '#5bc0ff'][k];
      const fl = cyl(0.08, 0.1, 0.35, new THREE.MeshToonMaterial({ color: col, emissive: col, emissiveIntensity: 0.3, transparent: true, opacity: 0.85 }), 8);
      fl.position.set(-0.6 + k * 0.18, 1.02, -0.25);
      d.add(fl);
    }
    const seat = new THREE.Vector3(0, 0, -0.85).applyAxisAngle(new THREE.Vector3(0, 1, 0), ry).add(new THREE.Vector3(x, 0.38, z));
    slots.push({ local: seat, facing: ry, desk: d, sit: true });
  }
  for (const [x, z] of [[-3, 2.6], [3, 2.6], [-1.2, 3.4], [1.2, 3.4]]) slots.push({ local: new THREE.Vector3(x, 0.38, z), facing: 0, sit: false });
  const big = box(3.4, 1.5, 0.1, mat('#1d2438'), 0.05);
  big.position.set(0, 2.2, -4.4);
  group.add(big);
  const isOpenAI = isl.id === 'openai';
  const txt = label(isAnti ? '✨ gemini' : isOpenAI ? '☀️ codex' : '&gt;_ opencode', 'tag far', null);
  txt.position.set(0, 3.1, -4.3);
  root.add(txt);
  const prop = new THREE.Group();
  if (isAnti) {
    const star = new THREE.Mesh(new THREE.OctahedronGeometry(1.1, 0), glow('#cbbcff', 0.7));
    star.scale.set(0.6, 1.4, 0.6);
    star.position.y = 3.2;
    prop.add(star);
    for (let i = 0; i < 3; i++) {
      const ring = torus(1.8 + i * 0.6, 0.08, glow(['#8a7cf0', '#6fd0ff', '#ff9ad5'][i], 0.5));
      ring.position.y = 3.2;
      ring.rotation.set(deg(70 + i * 20), deg(i * 40), 0);
      prop.add(ring);
    }
    prop.userData.rings = prop.children.slice(1);
    prop.userData.star = star;
    // motori sotto la cupola che la tengono sospesa
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      group.add(at(cyl(0.45, 0.25, 0.5, glow('#b9a8ff', 0.9), 12), Math.cos(a) * (LAB_R - 0.6), -0.2, Math.sin(a) * (LAB_R - 0.6)));
    }
  } else if (isOpenAI) {
    // un sole (GPT-6.2 Sol) con la corona di raggi e un anello verde che gli gira attorno
    const star = new THREE.Group();
    star.add(sphere(1.0, glow('#ffd166', 0.85), 20, 14));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const ray = cone(0.22, 0.7, glow('#ffb703', 0.7), 4);
      ray.position.set(Math.cos(a) * 1.35, Math.sin(a) * 1.35, 0);
      ray.rotation.z = a - Math.PI / 2;
      star.add(ray);
    }
    star.position.y = 3.4;
    prop.add(star);
    const ring = torus(2.2, 0.09, glow('#10a37f', 0.6));
    ring.position.y = 3.4;
    ring.rotation.x = deg(75);
    prop.add(ring);
    prop.add(at(cyl(0.05, 0.05, 2.6, mat(C.metalDark), 4), 0, 1.3, 0));
    prop.userData.rings = [ring];
    prop.userData.star = star;
    prop.userData.starY = 3.4;
  } else {
    const whale = new THREE.Group();
    const body = sphere(1.3, mat('#4d7cf3'), 20, 14);
    body.scale.set(1.6, 0.9, 1);
    whale.add(body);
    const belly = sphere(1.15, mat('#dfe9ff'), 18, 12);
    belly.scale.set(1.45, 0.6, 0.95);
    belly.position.y = -0.35;
    whale.add(belly);
    const tail = cone(0.7, 1.2, mat('#4d7cf3'), 4);
    tail.rotation.z = deg(90);
    tail.scale.set(1, 1, 0.3);
    tail.position.set(-2.2, 0.4, 0);
    whale.add(tail);
    for (const z of [-0.6, 0.6]) whale.add(at(sphere(0.12, mat('#1d2438'), 8, 6), 1.4, 0.25, z * 0.95));
    whale.add(at(box(1.2, 0.4, 0.6, mat(C.white), 0.1), 0, -1.3, 0));
    const propeller = new THREE.Group();
    propeller.add(box(0.08, 0.9, 0.12, mat(C.metalDark)));
    propeller.position.set(-0.75, -1.3, 0);
    whale.add(propeller);
    whale.position.y = 4.2;
    prop.add(whale);
    prop.add(at(cyl(0.03, 0.03, 2.6, mat(C.metalDark), 4), 0, 1.3, 0));
    prop.userData.whale = whale;
    prop.userData.propeller = propeller;
  }
  prop.position.y = group.userData.top + 0.2;
  root.add(prop);
  const sign = label(`<span>${esc(isl.icon)}</span><span class="nm">${esc(isl.name)}</span><span class="n" hidden></span>`, 'sign', isl.color);
  sign.position.set(0, group.userData.top + 8.4, 0);
  root.add(sign);
  const sub = label(esc(isl.model || ''), 'tag', null);
  sub.position.set(0, group.userData.top + 7.5, 0);
  root.add(sub);
  const bench = crew ? [...makeOnCallBenches(root, crew, isl.color), ...makeWorkshop(root, crew)] : [];
  Object.assign(place, {
    D: LAB_R * 2, root, walls, roof: null, prop, slots, sign, stairs: null, levitate: false, dome: true, bench,
    door: new THREE.Vector3(0, 0, doorZ), beacon: group.userData.beacon, vent: group.userData.vent,
    windows: group.userData.windows || [], leds: [],
  });
  return root;
}

// Panchine dell'equipaggio su chiamata, ai lati dell'ingresso e rivolte verso la base:
// i modelli di OmniRoute aspettano qui finché qualcuno non li chiama per nome.
function makeOnCallBenches(root, crew, color) {
  // chi può lavorare di sua iniziativa (Qwen 3.8 Max) non aspetta in panchina
  const ids = (crew.members || []).filter((m) => !m.autonomous).map((m) => m.id);
  const per = Math.max(4, Math.ceil(ids.length / 2));
  const seats = [];
  const zb = 10.3;
  for (const side of [1, -1]) {
    const row = side === 1 ? ids.slice(0, per) : ids.slice(per, per * 2);
    const n = per;
    // posti più stretti se l'equipaggio è numeroso: le panchine restano dentro l'isola
    const gap = n > 6 ? 0.74 : 0.86;
    const xs = Array.from({ length: n }, (_, i) => side * (2.35 + i * gap));
    const g = new THREE.Group();
    const cx = (xs[0] + xs[n - 1]) / 2;
    const len = Math.abs(xs[n - 1] - xs[0]) + 0.9;
    g.add(at(box(len, 0.1, 0.56, mat('#46516b'), 0.04), cx, 0.5, zb));
    g.add(at(box(len, 0.5, 0.08, mat('#46516b'), 0.03), cx, 0.85, zb - 0.3));
    g.add(at(box(len, 0.05, 0.1, mat(color)), cx, 1.12, zb - 0.3));
    for (const x of [xs[0] - side * 0.3, cx, xs[n - 1] + side * 0.3]) g.add(at(box(0.08, 0.46, 0.46, mat(C.metalDark)), x, 0.23, zb));
    // insegna su un paletto alla fine della panchina
    const px = xs[n - 1] + side * 0.75;
    g.add(at(cyl(0.04, 0.04, 1.7, mat(C.metalDark), 6), px, 0.85, zb - 0.2));
    g.add(at(box(0.5, 0.32, 0.05, mat(color), 0.02), px, 1.72, zb - 0.2));
    g.add(at(box(0.3, 0.12, 0.06, glow('#ffd27a', 0.8)), px, 1.72, zb - 0.17));
    root.add(g);
    if (side === 1) {
      const tag = label(`${esc(crew.icon || '📟')} ${esc(crew.name || 'Su chiamata')}`, 'tag far', null);
      tag.position.set(0, 2.6, zb + 0.2);
      root.add(tag);
    }
    xs.forEach((x, i) => {
      const id = row[i];
      if (!id) return;
      seats.push({
        crew: id, local: new THREE.Vector3(x, 0, zb + 0.05), facing: 0, sit: true,
        // per alzarsi si va avanti di un passo e poi verso la strada
        exit: [new THREE.Vector3(x, 0, zb + 0.95), new THREE.Vector3(side * 1.0, 0, zb + 0.95)],
      });
    });
  }
  return seats;
}

// Bottega degli apprendisti: due scrivanie all'aperto sul lato sud della stazione. I Nemotron ci lavorano
// alle bozze (poi riviste da qualcuno più forte) e ci restano anche quando non hanno niente da fare.
function makeWorkshop(root, crew) {
  const ids = (crew.members || []).filter((m) => m.tier === 'apprendista').map((m) => m.id);
  if (!ids.length) return [];
  const seats = [];
  const g = new THREE.Group();
  // pedana e tettoia leggera
  g.add(at(box(2.6, 0.08, 2.4 * ids.length + 0.6, mat('#d8d2c4'), 0.03), -9.0, 0.05, 0));
  for (const z of [-(1.2 * ids.length + 0.1), 1.2 * ids.length + 0.1]) {
    g.add(at(cyl(0.05, 0.05, 2.6, mat(C.metalDark), 6), -10.1, 1.3, z));
    g.add(at(cyl(0.05, 0.05, 2.6, mat(C.metalDark), 6), -7.9, 1.3, z));
  }
  // solo travi, niente tetto pieno: dall'alto si devono vedere gli apprendisti al lavoro
  for (const x of [-10.1, -7.9]) g.add(at(box(0.1, 0.1, 2.4 * ids.length + 0.3, mat('#76b900'), 0.02), x, 2.6, 0));
  g.add(at(box(1.6, 0.36, 0.06, mat('#76b900'), 0.02), -9.0, 2.75, 1.2 * ids.length + 0.1));
  const sign = label(`🔧 ${esc(crew.apprentices?.name || 'Bottega degli apprendisti')}`, 'tag far', null);
  sign.position.set(-9.0, 3.4, 0);
  g.add(sign);
  ids.forEach((id, i) => {
    const z = (i - (ids.length - 1) / 2) * 2.2;
    const d = desk('#e4e0d6', '#9be15d');
    d.position.set(-9.35, 0.09, z);
    d.rotation.y = -Math.PI / 2;
    g.add(d);
    seats.push({
      crew: id, workshop: true, local: new THREE.Vector3(-8.5, 0.09, z), facing: -Math.PI / 2, sit: true, desk: d,
      exit: [new THREE.Vector3(-7.5, 0, z), new THREE.Vector3(-7.2, 0, 6.5), new THREE.Vector3(-1.2, 0, 9.2)],
    });
  });
  root.add(g);
  return seats;
}

// Arco dorato (o del colore dato) attorno a una porta: due montanti e mezzo anello in cima.
function doorArch(halfW, postH, color) {
  const g = new THREE.Group();
  for (const sx of [-1, 1]) g.add(at(box(0.2, postH, 0.22, mat(color), 0.04), sx * halfW, postH / 2, 0));
  const arch = new THREE.Mesh(new THREE.TorusGeometry(halfW, 0.11, 8, 20, Math.PI), mat(color));
  arch.position.y = postH;
  g.add(arch);
  g.add(at(sphere(0.13, glow('#ffd27a', 0.9), 10, 8), 0, postH + halfW, 0.05));
  return g;
}

// Toglie dalla cupola di vetro i triangoli di una porta (per azimut attorno a +z e altezza), così si entra davvero.
function cutDoorways(geo, doors) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const pos = g.attributes.position;
  const keep = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    v.set(0, 0, 0);
    for (let k = 0; k < 3; k++) v.add(new THREE.Vector3().fromBufferAttribute(pos, i + k));
    v.multiplyScalar(1 / 3);
    const az = Math.atan2(v.x, v.z);
    const cut = doors.some((d) => {
      let da = az - d.az;
      while (da > Math.PI) da -= Math.PI * 2;
      while (da < -Math.PI) da += Math.PI * 2;
      return Math.abs(da) < d.half && v.y < d.maxY;
    });
    if (!cut) for (let k = 0; k < 3; k++) keep.push(pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k));
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(keep, 3));
  out.computeVertexNormals();
  return out;
}

// Bolla di un progetto: cupola piccola con un tavolo rotondo da team e un portatile per posto.
const BUBBLE_ICONS = ['🧪', '🛰️', '📦', '🧭', '🧬', '📡', '🌱', '📚', '🎛️', '🛸', '🪐', '🔭'];
const BUBBLE_COLORS = ['#5b8def', '#e0875a', '#2bb3a3', '#a55eea', '#f2a600', '#e35d8f', '#4caf50', '#7a8cff', '#ff8a5b', '#26a6d1'];
export function bubbleLook(id) {
  const h = hashStr(id);
  return { color: BUBBLE_COLORS[h % BUBBLE_COLORS.length], icon: BUBBLE_ICONS[(h >> 4) % BUBBLE_ICONS.length] };
}

function makeBubble(b, place) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const { group, walls, doorZ } = makeDomeShell(BUBBLE_R, place.color);
  body.add(group);
  const floorY = 0.38;
  // tavolo del team
  const top = 0.8 + floorY;
  group.add(at(cyl(1.35, 1.35, 0.1, mat(C.white), 28), 0, top, -0.2));
  group.add(at(cyl(1.38, 1.38, 0.04, mat(place.color), 28), 0, top - 0.06, -0.2));
  group.add(at(cyl(0.18, 0.3, 0.8, mat(C.metalDark), 10), 0, floorY + 0.4, -0.2));
  const slots = [];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const th = Math.PI + ((i - (n - 1) / 2) * (Math.PI * 1.55)) / (n - 1);
    const sx = Math.sin(th) * 2.05, sz = Math.cos(th) * 2.05 - 0.2;
    const ch = chair(0, true);
    ch.position.set(sx, floorY, sz);
    ch.lookAt(0, floorY, -0.2);
    group.add(ch);
    // portatile sul bordo del tavolo, schermo verso chi siede
    const lap = new THREE.Group();
    lap.add(at(box(0.42, 0.03, 0.3, mat('#2b3245'), 0.01), 0, 0, 0.08));
    const lid = new THREE.Group();
    lid.position.set(0, 0.015, -0.07);
    lid.rotation.x = deg(-14);
    lid.add(at(box(0.42, 0.28, 0.02, mat('#2b3245'), 0.01), 0, 0.14, 0));
    const screenMat = new THREE.MeshBasicMaterial({ color: C.screenOff });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.22), screenMat);
    screen.position.set(0, 0.14, 0.012);
    lid.add(screen);
    const logo = new THREE.Mesh(new THREE.CircleGeometry(0.04, 10), screenMat);
    logo.position.set(0, 0.15, -0.012);
    logo.rotation.y = Math.PI;
    lid.add(logo);
    lap.add(lid);
    lap.position.set(Math.sin(th) * 0.95, top + 0.06, Math.cos(th) * 0.95 - 0.2);
    lap.rotation.y = th;
    lap.userData.screen = screen;
    lap.userData.screenColor = new THREE.Color(place.color);
    group.add(lap);
    slots.push({ local: new THREE.Vector3(sx, floorY, sz), facing: Math.atan2(-sx, -0.2 - sz), sit: true, desk: lap });
  }
  for (const [x, z] of [[-1.4, 2.6], [1.4, 2.6], [0, 3.1]]) slots.push({ local: new THREE.Vector3(x, floorY, z), facing: Math.PI, sit: false });
  // lavagna con il nome del progetto
  group.add(at(box(2.2, 1.1, 0.08, mat('#f4f3ef'), 0.03), 0, 2.0, -3.4));
  const sign = label(`<span>${esc(place.icon)}</span><span class="nm">${esc(place.name)}</span><span class="n" hidden></span>`, 'sign', place.color);
  sign.position.set(0, group.userData.top + 3.0, 0);
  root.add(sign);
  // impalcature per il cantiere (visibili solo mentre la bolla viene costruita)
  const scaffold = new THREE.Group();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    scaffold.add(at(cyl(0.06, 0.06, 6, mat('#e8a33d'), 5), Math.sin(a) * (BUBBLE_R + 0.5), 3, Math.cos(a) * (BUBBLE_R + 0.5)));
  }
  for (const y of [1.5, 3, 4.5]) scaffold.add(at(torus(BUBBLE_R + 0.5, 0.04, mat('#e8a33d')), 0, y, 0).rotateX(Math.PI / 2));
  scaffold.visible = false;
  root.add(scaffold);
  Object.assign(place, {
    D: BUBBLE_R * 2, root, body, scaffold, walls, roof: null, prop: null, slots, sign, dome: true,
    door: new THREE.Vector3(0, 0, doorZ), beacon: group.userData.beacon, vent: group.userData.vent,
    windows: group.userData.windows || [], leds: [],
  });
  return root;
}

// ───────────────────────── mondo ─────────────────────────

export function buildWorld(scene, cfg, quality) {
  const r = rng(42);
  const places = new Map();
  const pickables = [];
  const animated = [];
  const puffs = new Puffs(scene);
  const sparkles = new Puffs(scene, '#ffe066', 140);
  const dust = new Puffs(scene, '#e0a47c', 90);

  scene.fog = new THREE.Fog('#efc6a2', 240, 660);
  const sky = makeSky(scene);

  const hemi = new THREE.HemisphereLight('#ffe7cf', '#a0522d', 1.2);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff1dc', 1.7);
  sun.position.set(45, 80, 40);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality.shadow, quality.shadow);
  Object.assign(sun.shadow.camera, { left: -110, right: 110, top: 110, bottom: -110, near: 10, far: 320 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);

  // terreno continuo
  const terrain = makeTerrain();
  scene.add(terrain);
  const plainMat = terrain.material;

  // rocce sparse su tutto il mondo
  instancedRocks(scene, r, 520, () => {
    const a = r() * Math.PI * 2, d = 80 + Math.pow(r(), 0.8) * 330;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.abs(z) < 14 && Math.abs(x) < 95) return null; // strade verso le stazioni
    return { pos: new THREE.Vector3(x, heightAt(x, z), z), size: 0.4 + r() * (d > 120 ? 2.8 : 1.4) };
  });
  // collinette a strati nel paesaggio
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2, d = 125 + r() * 160;
    const x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (Math.hypot(x - OLYMPUS.x, z - OLYMPUS.z) < OLYMPUS.R) continue;
    const b = makeButte(r, 5 + r() * 9, 6 + r() * 14);
    b.position.set(x, heightAt(x, z) - 1, z);
    scene.add(b);
  }

  // piazzola di atterraggio con il faro
  // tonda (prima era un ottagono: le strisce di pericolo sporgevano dai lati piatti sopra le strade)
  const plaza = cyl(PLAZA_R, PLAZA_R, 0.16, mat(C.pad), 48);
  plaza.position.y = 0.08;
  scene.add(plaza);
  // anello di raccordo: le strade arrivano da angoli vicini e si sovrapponevano, qui sfociano in un piazzale pulito
  const apron = new THREE.Mesh(new THREE.RingGeometry(PLAZA_R - 0.3, APRON_R, 64), mat(C.path));
  apron.rotation.x = -Math.PI / 2;
  apron.position.y = 0.115;
  apron.receiveShadow = true;
  scene.add(apron);
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2;
    // fascia continua a strisce lungo il bordo (prima erano trattini radiali che sembravano assi sparse)
    const s = box(2 * Math.PI * (PLAZA_R - 0.55) / 32 + 0.02, 0.05, 0.5, mat(i % 2 ? C.hazard : C.hazardDark));
    s.position.set(Math.sin(a) * (PLAZA_R - 0.55), 0.17, Math.cos(a) * (PLAZA_R - 0.55));
    s.rotation.y = a;
    s.castShadow = false;
    scene.add(s);
  }
  const inner = new THREE.Mesh(new THREE.RingGeometry(6.4, 7.1, 48), mat(C.claude));
  inner.rotation.x = -Math.PI / 2;
  inner.position.y = 0.17;
  scene.add(inner);
  const beacon = makeBeacon();
  scene.add(beacon);
  animated.push((t) => {
    const u = beacon.userData;
    u.star.rotation.y = t * 0.6;
    u.star.position.y = 8.1 + Math.sin(t * 1.4) * 0.15;
    u.dishPivot.rotation.y = t * 0.5;
    u.light.visible = Math.sin(t * 3) > 0;
  });

  const lamps = [];
  for (const a of [30, 150, 210, 330]) {
    const b = new THREE.Group();
    b.add(at(box(2, 0.12, 0.6, mat(C.metal), 0.04), 0, 0.5, 0));
    b.add(at(box(2, 0.5, 0.1, mat(C.claude), 0.04), 0, 0.85, -0.28));
    for (const x of [-0.8, 0.8]) b.add(at(box(0.1, 0.5, 0.5, mat(C.metalDark)), x, 0.25, 0));
    b.position.copy(polar(a, PLAZA_R - 1.7));
    b.rotation.y = deg(a);
    scene.add(b);
  }

  // ── strade ──
  const ledPos = [];
  const pathLines = [];
  const plazaRoads = [];   // angoli delle strade che partono dalla piazzola (per non metterci sopra i lampioni)
  let pathN = 0;
  const addPath = (from, to, w = 2.2) => {
    if (from.length() < PLAZA_R + 1) plazaRoads.push({ a: Math.atan2(to.x - from.x, to.z - from.z), w });
    const len = from.distanceTo(to);
    const m = box(w, 0.1, len, mat(C.path));
    m.position.copy(from).add(to).multiplyScalar(0.5);
    m.position.y = 0.05 + (pathN++ % 6) * 0.002;   // quote appena diverse: niente sfarfallio dove due strade si incrociano
    m.lookAt(to.x, m.position.y, to.z);
    m.castShadow = false;
    scene.add(m);
    const dir = to.clone().sub(from).normalize();
    const n = Math.floor(len / 2.4);
    for (let i = 1; i < n; i++) for (const s of [-1, 1]) {
      const p = from.clone().lerp(to, i / n);
      if (p.length() < APRON_R + 0.3) continue;   // sotto il piazzale le luci non servono
      ledPos.push(new THREE.Vector3(p.x - dir.z * s * (w / 2 + 0.05), 0.1, p.z + dir.x * s * (w / 2 + 0.05)));
    }
    pathLines.push([from.clone(), to.clone()]);
  };

  const placeWorld = (place, angle, radius) => {
    const root = place.root;
    root.position.copy(polar(angle, radius));
    root.rotation.y = deg(angle) + Math.PI;
    root.updateMatrixWorld(true);
    place.center = root.position.clone().setY(0);
    place.angle = angle;
    place.radius = radius;
    place.toWorld = (v) => v.clone().applyMatrix4(root.matrixWorld);
    place.doorW = place.toWorld(place.door).setY(0);
    place.ringPt = polar(angle, RING_R);
    for (const s of place.slots) {
      s.world = place.toWorld(s.local);
      s.facingW = s.facing + root.rotation.y;
    }
  };

  for (const o of cfg.offices) {
    const p = { id: o.id, kind: 'office', cfg: o, name: o.name, color: o.color, icon: o.icon };
    scene.add(makeOffice(o, p));
    placeWorld(p, o.angle, o.radius);
    addPath(polar(o.angle, PLAZA_R - 0.2), p.doorW);
    places.set(o.id, p);
  }

  {
    const o = cfg.coworking;
    const p = { id: 'coworking', kind: 'coworking', cfg: o, name: o.name, color: '#d9a441', icon: o.icon };
    scene.add(makeCoworking(o, p));
    placeWorld(p, 0, o.radius);
    p.root.rotation.y = 0;
    p.root.updateMatrixWorld(true);
    p.doorW = p.toWorld(p.door);
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = 0; }
    places.set('coworking', p);
  }

  {
    const c = cfg.council;
    const p = { id: 'consiglio', kind: 'council', cfg: c, name: c.name, color: '#d4a73c', icon: c.icon };
    scene.add(makeCouncil(c, p));
    placeWorld(p, c.angle, c.radius);
    for (const s of p.slots) s.facingW = s.facing + p.root.rotation.y;
    addPath(polar(c.angle, PLAZA_R - 0.2), p.doorW, 3);
    places.set('consiglio', p);
  }

  // la strada degli Alloggi parte dal piazzale accanto a quella del Consiglio e passa nel varco tra il Consiglio
  // (base r 10.1) e l'ufficio a 215° (base r 6.15): il varco è largo ~3.2, la strada 2.2. La usa anche la stazione OpenAI.
  const DORM_ROAD = (() => {
    const start = polar(184.4, PLAZA_R - 0.2), gap = new THREE.Vector3(-9.65, 0, -27.35);
    const foot = gap.clone().addScaledVector(gap.clone().sub(start).normalize(), 14);
    return { angle: 184.4, start, gap, foot, apron: start.clone().addScaledVector(gap.clone().sub(start).normalize(), 4) };
  })();

  // stazioni (OpenCode, Antigravity, OpenAI): cupole più grandi lungo le strade est e ovest e dietro gli Alloggi
  for (const isl of cfg.islands.filter((i) => !i.main)) {
    const center = polar(isl.angle, isl.distance);
    const p = { id: isl.id, kind: 'lab', cfg: isl, name: isl.name, color: isl.color, icon: isl.icon };
    scene.add(makeLab(isl, p, cfg.crew?.station === isl.id ? cfg.crew : null));
    const baseY = isl.id === 'antigravity' ? 0.55 : 0;
    p.root.position.copy(center);
    p.root.position.y = baseY;
    p.root.rotation.y = deg(isl.angle) + Math.PI;
    p.root.updateMatrixWorld(true);
    p.center = center.clone();
    // chi ha "via": "alloggi" esce dal piazzale con la strada degli Alloggi e poi piega verso la sua porta
    const viaDorm = isl.via === 'alloggi';
    p.angle = viaDorm ? DORM_ROAD.angle : isl.angle;
    p.toWorld = (v) => v.clone().applyMatrix4(p.root.matrixWorld);
    p.doorW = p.toWorld(p.door).setY(0);
    p.ringPt = polar(p.angle, RING_R);
    p.island = { center, radius: isl.radius };
    p.bridgeIn = viaDorm ? DORM_ROAD.apron.clone() : polar(isl.angle, PLAZA_R + 4);
    p.bridgeVia = viaDorm ? [DORM_ROAD.gap.clone(), DORM_ROAD.foot.clone()] : [];
    p.bridgeOut = p.doorW.clone();
    p.bridgeArc = () => 0;
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = s.facing + p.root.rotation.y; }
    for (const s of p.bench) {
      s.world = p.toWorld(s.local).setY(s.local.y);
      s.facingW = s.facing + p.root.rotation.y;
      s.exitW = s.exit.map((v) => p.toWorld(v).setY(0));
    }
    places.set(isl.id, p);
    if (baseY) animated.push((t) => { p.root.position.y = baseY + Math.sin(t * 1.1) * 0.08; });
    // piazzale e strada
    const yard = cyl(isl.radius, isl.radius + 0.3, 0.12, mat('#cbb8a6'), 32);
    yard.position.copy(center).setY(0.04);
    yard.receiveShadow = true;
    scene.add(yard);
    if (viaDorm) addPath(DORM_ROAD.foot, p.doorW, 2.2);   // il primo tratto è la strada degli Alloggi
    else addPath(polar(isl.angle, PLAZA_R - 0.2), p.doorW, 2.6);
    for (let i = 0; i < 7; i++) {
      const a2 = r() * Math.PI * 2, d = isl.radius * (0.75 + r() * 0.5);
      const pos = new THREE.Vector3(center.x + Math.cos(a2) * d, 0, center.z + Math.sin(a2) * d);
      if (pos.distanceTo(center) < LAB_R + 2 || pos.distanceTo(p.doorW) < 4 || Math.abs(pos.z) < 3) continue;
      if (p.bench.some((b) => b.world.distanceTo(pos) < 2.6)) continue;
      const kind = r();
      const obj = kind < 0.4 ? makeSolarArray(r) : kind < 0.7 ? makeCrate(r) : kind < 0.85 ? makeTank() : makeAntenna();
      obj.position.copy(pos);
      obj.rotation.y = r() * Math.PI;
      scene.add(obj);
      if (obj.userData.blink) animated.push((t) => { obj.userData.blink.visible = Math.sin(t * 2.5 + i) > 0; });
    }
    if (isl.id === 'antigravity') {
      for (let i = 0; i < 7; i++) {
        const rock = blob(0.6 + r() * 0.8, mat(i % 2 ? C.rockLight : '#b6a6e9'), 0);
        const a3 = r() * Math.PI * 2;
        rock.position.set(center.x + Math.cos(a3) * (isl.radius + 2), 5 + r() * 6, center.z + Math.sin(a3) * (isl.radius + 2));
        scene.add(rock);
        const base = rock.position.y, ph = r() * 6;
        animated.push((t) => { rock.position.y = base + Math.sin(t * 0.8 + ph) * 0.6; rock.rotation.y = t * 0.2 + ph; });
      }
    }
  }

  // Alloggi, dietro al Consiglio, con la loro strada che passa tra il Consiglio e l'ufficio a 215°
  {
    const p = { id: 'alloggi', kind: 'dorm', name: 'Alloggi', color: '#8a7fd6', icon: '🛏️', cfg: { description: 'Il dormitorio della base: un letto a capsula per ogni astronauta, con qualche posto libero per chi arriva.' } };
    const root = makeDorm(p, 36);
    scene.add(root);
    const { start, foot } = DORM_ROAD;
    const center = polar(186, 57);
    root.position.copy(center);
    root.rotation.y = Math.atan2(foot.x - center.x, foot.z - center.z);
    root.updateMatrixWorld(true);
    Object.assign(p, { center: center.clone(), angle: 184.4, radius: 57, foot, toWorld: (v) => v.clone().applyMatrix4(root.matrixWorld) });
    p.doorW = p.toWorld(p.door).setY(0);
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = s.facing + root.rotation.y; s.viaW = s.via.map((v) => p.toWorld(v)); }
    addPath(start, foot, 2.2);
    addPath(foot, p.doorW, 2.2);
    places.set(p.id, p);
  }

  // rampa di lancio a sud
  addPath(polar(0, PLAZA_R - 0.2), polar(0, MAIN_R + 2), 2.4);
  const rocket = makeRocket();
  rocket.position.set(0, 0, MAIN_R + 8);
  scene.add(rocket);
  {
    const hit = new THREE.Mesh(new THREE.BoxGeometry(8, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = 6;
    hit.userData.pick = { type: 'rocket' };
    rocket.add(hit);
    pickables.push(hit);
  }
  // decollo: conto alla rovescia, salita accelerata con la fiamma, poi un razzo nuovo sale dall'hangar sotto la rampa
  const flight = { t: -1 };
  animated.push((t, dt) => {
    if (flight.t < 0) return;
    flight.t += dt;
    const k = flight.t, ship = rocket.userData.ship, flame = rocket.userData.flame;
    const base = new THREE.Vector3(0, 0, MAIN_R + 8);
    const { arm, clamps } = rocket.userData;
    arm.rotation.y = -1.3 * smooth(clamp(k / 1.2, 0, 1)) * (k < 15 ? 1 : 1 - smooth(clamp((k - 17) / 2, 0, 1)));
    for (const c of clamps) c.rotation.z = (k < 15 ? 0.6 * smooth(clamp((k - 1) / 0.8, 0, 1)) : 0.6 * (1 - smooth(clamp((k - 17) / 2, 0, 1))));
    if (flame.visible) {
      flame.scale.set(1 + Math.sin(t * 47) * 0.08, 1 + Math.sin(t * 31) * 0.2 + (k > 2.2 ? 0.4 : 0), 1 + Math.cos(t * 43) * 0.08);
    }
    if (k < 2.2) {
      ship.position.set((Math.random() - 0.5) * 0.06, 0, (Math.random() - 0.5) * 0.06);
      flame.visible = k > 1.4;
      if (Math.random() < dt * 25) puffs.emit(base.clone().add(new THREE.Vector3((Math.random() - 0.5) * 5, 0.4, (Math.random() - 0.5) * 5)), { size: 0.9, ttl: 2.5, v: new THREE.Vector3((Math.random() - 0.5) * 4, 0.8, (Math.random() - 0.5) * 4) });
    } else if (k < 10) {
      const u = k - 2.2;
      ship.position.set(0, 1.6 * u * u + 0.6 * u, 0);
      flame.visible = true;
      if (Math.random() < dt * 20) puffs.emit(base.clone().setY(ship.position.y - 0.5), { size: 0.8, ttl: 2.2, v: new THREE.Vector3((Math.random() - 0.5) * 1.2, -1.5, (Math.random() - 0.5) * 1.2) });
    } else if (k < 15) {
      ship.visible = false;
      flame.visible = false;
    } else if (k < 19) {
      ship.visible = true;
      ship.position.set(0, -9.5 + 9.5 * smooth((k - 15) / 4), 0);
    } else {
      ship.position.set(0, 0, 0);
      flight.t = -1;
    }
  });
  animated.push((t) => { rocket.userData.beacon.visible = Math.sin(t * 3.2) > -0.2; });
  const launchRocket = () => {
    if (flight.t >= 0) return false;
    flight.t = reducedMotion ? 14.99 : 0;
    return true;
  };
  animated.push((t, dt) => {
    if (!reducedMotion && flight.t < 0 && Math.random() < dt * 1.5) {
      puffs.emit(new THREE.Vector3((Math.random() - 0.5) * 3, 0.6, MAIN_R + 8 + (Math.random() - 0.5) * 3), { size: 0.5, ttl: 2, v: new THREE.Vector3((Math.random() - 0.5) * 1.5, 0.6, (Math.random() - 0.5) * 1.5) });
    }
  });
  // radiotelescopio in fondo, dietro gli Alloggi, fattoria solare a nord-est
  const tele = makeRadioTelescope();
  tele.position.copy(polar(183, 94));
  tele.rotation.y = deg(183);
  scene.add(tele);
  for (let i = 0; i < 5; i++) for (let j = 0; j < 3; j++) {
    const sa = makeSolarArray(rng(i * 3 + j + 9));
    sa.position.copy(polar(160, 76)).add(new THREE.Vector3(i * 5 - 10, 0, j * 3 - 3));
    scene.add(sa);
  }

  // lampioni sul bordo del piazzale, solo dove non passa una strada
  for (let i = 0; i < 20; i++) {
    const pos = polar(i * 18 + 9, APRON_R + 0.5);
    const onRoad = plazaRoads.some((r) => {
      const along = pos.x * Math.sin(r.a) + pos.z * Math.cos(r.a);
      const side = Math.abs(pos.x * Math.cos(r.a) - pos.z * Math.sin(r.a));
      return along > 0 && side < r.w / 2 + 1.0;
    });
    if (onRoad || i % 2 && plazaRoads.length > 6) continue;
    const l = makeLightPost();
    l.position.copy(pos);
    scene.add(l);
    lamps.push(l.userData.bulb);
  }

  const leds = new THREE.InstancedMesh(new THREE.BoxGeometry(0.16, 0.06, 0.16), new THREE.MeshToonMaterial({ color: '#ffc27a', emissive: '#ffc27a', emissiveIntensity: 0.4 }), ledPos.length);
  ledPos.forEach((p, i) => leds.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, p.y, p.z)));
  scene.add(leds);
  lamps.push(leds);

  // arredi della base, lontani da cupole e strade
  const bodies = [...places.values()].map((p) => ({ c: p.center, r: p.kind === 'council' ? 11.5 : p.kind === 'coworking' ? 8.5 : p.kind === 'lab' ? LAB_R + 5 : p.kind === 'dorm' ? DORM_R + 4 : DOME_R + 4.5 }));
  bodies.push({ c: polar(183, 94), r: 7 }, { c: polar(160, 76), r: 14 }, { c: new THREE.Vector3(0, 0, MAIN_R + 8), r: 6 });
  // il Quartiere dei progetti: viali e lotti restano liberi per le bolle future
  for (const av of AVENUES) pathLines.push([polar(av, PLAZA_R + 1), polar(av, LOT_R0 + LOT_STEP * 4)]);
  for (let i = 0; i < AVENUES.length * 8; i++) bodies.push({ c: lotInfo(i).center, r: BUBBLE_R + 2 });
  const nearPath = (p, m) => pathLines.some(([a, b]) => {
    const ab = b.clone().sub(a), ap = p.clone().sub(a);
    const k = clamp(ap.dot(ab) / ab.lengthSq(), 0, 1);
    return a.clone().addScaledVector(ab, k).distanceTo(p) < m;
  });
  const blocked = (p, margin = 0) => p.length() < PLAZA_R + 2.5 || bodies.some((b) => p.distanceTo(b.c) < b.r + margin) || nearPath(p, 2.4 + margin);
  let greenhouses = 0;
  const spots = [];
  for (let i = 0; i < 1400 && spots.length < 70; i++) {
    const a = r() * Math.PI * 2, d = PLAZA_R + 3 + Math.sqrt(r()) * (FLAT_R - PLAZA_R - 6);
    const pos = new THREE.Vector3(Math.cos(a) * d, 0, Math.sin(a) * d);
    if (blocked(pos, 0.6) || spots.some((q) => q.distanceTo(pos) < 4.5)) continue;
    const k = r();
    let obj;
    if (k < 0.2 && greenhouses < 6 && !blocked(pos, 2)) { obj = makeGreenhouse(r); greenhouses++; }
    else if (k < 0.45) obj = makeSolarArray(r);
    else if (k < 0.65) obj = makeCrate(r);
    else if (k < 0.8) obj = makeTank();
    else if (k < 0.9) obj = makeAntenna();
    else continue;
    obj.position.copy(pos);
    obj.rotation.y = r() * Math.PI * 2;
    scene.add(obj);
    spots.push(pos);
    if (obj.userData.blink) { const ph = r() * 6; animated.push((t) => { obj.userData.blink.visible = Math.sin(t * 2.5 + ph) > 0; }); }
  }
  instancedRocks(scene, r, 320, () => {
    const a = r() * Math.PI * 2, d = PLAZA_R + 2 + Math.sqrt(r()) * (FLAT_R - PLAZA_R);
    const p = new THREE.Vector3(Math.cos(a) * d, 0.05, Math.sin(a) * d);
    if (blocked(p, -1.6)) return null;
    return { pos: p, size: 0.15 + r() * 0.4 };
  }, [C.rock, C.rockLight, '#d9a066']);

  // due rover: uno gira attorno alla base, l'altro esplora lontano
  const rovers = [makeRover(), makeRover()];
  rovers.forEach((rv) => scene.add(rv));
  animated.push((t, dt) => {
    rovers.forEach((rv, i) => {
      const a = t * (i ? -0.018 : 0.04) + i * 2;
      const R = i ? 150 + Math.sin(t * 0.05) * 20 : 92 + Math.sin(t * 0.09) * 3;
      const x = Math.sin(a) * R, z = Math.cos(a) * R;
      rv.position.set(x, heightAt(x, z), z);
      rv.rotation.y = a + (i ? 0 : Math.PI);
      for (const w of rv.userData.wheels) w.rotation.y += dt * 2;
      if (!reducedMotion && Math.random() < dt * 4) dust.emit(rv.position.clone().add(new THREE.Vector3(0, 0.4, 0)), { size: 0.5, ttl: 1.8, grow: 0.9, v: new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.5, (Math.random() - 0.5) * 0.6) });
    });
  });

  // mulinelli di polvere
  const devils = [0, 1, 2].map((i) => ({ a: i * 2.1 + 0.5, R: 130 + i * 30, s: 0.02 + i * 0.01 }));
  animated.push((t, dt) => {
    if (reducedMotion) return;
    for (const d of devils) {
      d.a += d.s * dt;
      const x = Math.sin(d.a) * d.R, z = Math.cos(d.a) * d.R;
      const base = new THREE.Vector3(x, heightAt(x, z), z);
      if (Math.random() < dt * 14) {
        const h = Math.random() * 8;
        const ang = t * 6 + h;
        dust.emit(base.add(new THREE.Vector3(Math.cos(ang) * (0.4 + h * 0.25), h, Math.sin(ang) * (0.4 + h * 0.25))), { size: 0.35 + h * 0.06, ttl: 1.2, grow: 0.3, v: new THREE.Vector3(Math.cos(ang + 1.6) * 2, 1.2, Math.sin(ang + 1.6) * 2) });
      }
    }
  });

  for (const p of places.values()) {
    const size = p.kind === 'council' ? [20, 12, 20] : p.kind === 'lab' ? [14, 9, 14] : p.kind === 'coworking' ? [14, 4, 10] : p.kind === 'dorm' ? [20, 9, 20] : [11.5, 7, 11.5];
    const hit = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = size[1] / 2;
    hit.userData.pick = { type: 'place', id: p.id };
    p.root.add(hit);
    pickables.push(hit);
  }

  // ───── cielo marziano, ora del giorno (di Milano) ─────
  const SKY = {
    day: { top: '#e09a6b', bottom: '#f7d9bd', fog: '#efc6a2', hemi: 1.25, sun: 1.75, sunC: '#fff1dc', tint: '#ffffff', stars: 0, lamps: 0.2, win: 0, earth: 0 },
    dusk: { top: '#34406f', bottom: '#a7c3df', fog: '#b7a3ae', hemi: 1.0, sun: 1.25, sunC: '#d3e4ff', tint: '#d6c6d8', stars: 0.35, lamps: 1.2, win: 0.7, earth: 0.6 },
    night: { top: '#0b0f24', bottom: '#2c2240', fog: '#261d33', hemi: 0.6, sun: 0.65, sunC: '#b9c4ff', tint: '#8f86a8', stars: 1, lamps: 2.2, win: 1.4, earth: 1 },
  };
  let skyMode = 'auto';
  let skyMix = null;
  const tmpA = new THREE.Color(), tmpB = new THREE.Color();
  function currentSky() {
    if (skyMode !== 'auto') return SKY[skyMode];
    // altezza vera del sole su Milano: alba e tramonto arrivano alle ore giuste in ogni stagione
    const e = sunElevation(now());
    const blend = (a, b, k) => {
      const o = {};
      for (const key of Object.keys(a)) {
        if (typeof a[key] === 'number') o[key] = lerp(a[key], b[key], k);
        else o[key] = '#' + tmpA.set(a[key]).lerp(tmpB.set(b[key]), k).getHexString();
      }
      return o;
    };
    if (e <= -10) return SKY.night;                                        // notte fonda
    if (e < -2) return blend(SKY.night, SKY.dusk, smooth((e + 10) / 8));   // crepuscolo
    if (e < 6) return blend(SKY.dusk, SKY.day, smooth((e + 2) / 8));       // alba o tramonto
    return SKY.day;
  }
  function applySky() {
    const s = currentSky();
    skyMix = s;
    sky.uniforms.top.value.set(s.top);
    sky.uniforms.bottom.value.set(s.bottom);
    scene.fog.color.set(s.fog);
    hemi.intensity = s.hemi;
    sun.intensity = s.sun;
    sun.color.set(s.sunC);
    plainMat.color.set(s.tint);
    sky.stars.material.opacity = s.stars;
    sky.earth.material.opacity = s.earth;
    for (const b of lamps) b.material.emissiveIntensity = s.lamps;
    for (const p of places.values()) for (const w of p.windows || []) w.material.emissiveIntensity = s.win;
    const night = s.stars > 0.5;
    document.documentElement.dataset.sky = night ? 'night' : 'day';
  }
  applySky();
  setInterval(applySky, 60_000);

  // ───── animazione per frame ─────
  const camPos = new THREE.Vector3();
  const wPos = new THREE.Vector3();
  const wN = new THREE.Vector3();
  const toCam = new THREE.Vector3();
  const camDir = new THREE.Vector3();
  const setOpacity = (obj, o) => obj.traverse((m) => {
    if (!m.material || !m.material.transparent) return;
    m.material.opacity = o;
    m.material.depthWrite = o > 0.9;
    if (m.isMesh && m === obj) m.castShadow = o > 0.5;
  });
  function tick(dt, t, camera) {
    camera.getWorldPosition(camPos);
    camera.getWorldDirection(camDir);
    const elev = -camDir.y / Math.max(0.001, Math.hypot(camDir.x, camDir.z));   // quanto guardo dall'alto
    for (const p of places.values()) {
      const dist = camPos.distanceTo(p.center);
      // da vicino o dall'alto la cupola si apre tutta; altrimenti solo gli spicchi rivolti alla camera
      const open = dist < 20 || elev > 1.25;
      for (const w of p.walls) {
        w.mesh.getWorldPosition(wPos);
        wN.copy(w.normal).applyQuaternion(p.root.quaternion);
        toCam.copy(camPos).sub(p.center).setY(0).normalize();
        const facing = wN.dot(toCam) > (w.front ? 0.2 : 0.3);
        const target = open ? 0.1 : facing ? (dist < 42 ? 0.1 : 0.45) : 1;
        if (Math.abs(target - w.opacity) < 0.003 && w.settled) continue;
        w.opacity += (target - w.opacity) * Math.min(1, dt * 6);
        w.settled = Math.abs(target - w.opacity) < 0.003;
        if (w.settled) w.opacity = target;
        setOpacity(w.mesh, w.opacity);
        w.mesh.visible = w.opacity > 0.02;
      }
      const busy = p.busy > 0;
      if (p.beacon) {
        const k = busy ? 1.2 + Math.sin(t * 4) * 0.4 : 0.12;
        p.beacon.material.emissiveIntensity += (k - p.beacon.material.emissiveIntensity) * Math.min(1, dt * 4);
      }
      if (p.vent && busy && Math.random() < dt * 2.4 && !reducedMotion) {
        p.vent.getWorldPosition(wPos);
        puffs.emit(wPos.clone().add(new THREE.Vector3(0, 2.6, 0)));
      }
      if (p.kind === 'council') {
        const fade = dist < 30 || elev > 1.4 ? 0.06 : 0.28;
        p.domeMat.opacity += (fade - p.domeMat.opacity) * Math.min(1, dt * 5);
        p.ringMat.opacity = 0.25 + p.domeMat.opacity * 2.2;
        const on = p.inSession;
        p.crystal.rotation.y += dt * (on ? 2.5 : 0.4);
        p.crystal.material.emissiveIntensity += ((on ? 1.4 : 0.15) - p.crystal.material.emissiveIntensity) * Math.min(1, dt * 3);
        p.crystal.position.y = p.floorY + 2.4 + Math.sin(t * 1.5) * 0.15;
        p.holo.material.opacity += ((on ? 0.22 + Math.sin(t * 4) * 0.05 : 0) - p.holo.material.opacity) * Math.min(1, dt * 3);
        p.holo.rotation.y += dt;
        p.flag.rotation.y = Math.sin(t * 2) * 0.15;
      }
      const pr = p.prop;
      if (pr) {
        const speed = busy ? 1.6 : 0.4;
        if (pr.userData.spin) pr.userData.spin.rotation[pr.userData.spinAxis || 'y'] += dt * speed;
        if (pr.userData.beam) pr.userData.beam.rotation.z = Math.sin(t * speed * 1.5) * 0.12;
        if (pr.userData.blink) pr.userData.blink.visible = Math.sin(t * 5) > 0;
        if (pr.userData.waves) pr.userData.waves.forEach((w, i) => {
          const k = (t * (busy ? 0.9 : 0.35) + i / 3) % 1;
          w.scale.setScalar(0.4 + k * 3.2);
          w.material.opacity = (1 - k) * 0.8;
        });
        if (pr.userData.whale) {
          pr.userData.whale.position.y = 4.2 + Math.sin(t * 1.2) * 0.25;
          pr.userData.whale.rotation.y = Math.sin(t * 0.4) * 0.4;
          pr.userData.propeller.rotation.x += dt * (busy ? 18 : 6);
        }
        if (pr.userData.rings) {
          pr.userData.rings.forEach((rg, i) => { rg.rotation.z += dt * (0.3 + i * 0.25) * (busy ? 3 : 1); });
          pr.userData.star.rotation.y += dt * (busy ? 2 : 0.5);
          pr.userData.star.position.y = (pr.userData.starY || 3.2) + Math.sin(t * 1.5) * 0.3;
        }
      }
      if (p.arm) p.arm.rotation.y = Math.sin(t * (busy ? 1.5 : 0.3)) * 0.8;
      for (const led of p.leds) led.visible = Math.sin(t * 7 + led.id * 1.7) > -0.3;
    }
    for (const f of animated) f(t, dt);
    puffs.tick(dt);
    sparkles.tick(dt);
    dust.tick(dt);
  }

  function setSky(mode) {
    skyMode = mode;
    applySky();
  }

  // ───── bolle dei progetti, aggiunte mentre la città cresce ─────
  const avenueLen = new Map();
  const builds = [];
  function addBubble(b, { animate = false } = {}) {
    const id = 'bolla:' + b.id;
    if (places.has(id)) return places.get(id);
    const lot = lotInfo(b.lot);
    const look = bubbleLook(b.id);
    const p = { id, kind: 'bubble', cfg: b, name: b.name, color: look.color, icon: look.icon };
    const root = makeBubble(b, p);
    scene.add(root);
    root.position.copy(lot.center);
    root.rotation.y = Math.atan2(lot.foot.x - lot.center.x, lot.foot.z - lot.center.z);
    root.updateMatrixWorld(true);
    Object.assign(p, {
      center: lot.center.clone(), angle: lot.avenue, foot: lot.foot.clone(), lot,
      toWorld: (v) => v.clone().applyMatrix4(root.matrixWorld),
    });
    p.doorW = p.toWorld(p.door).setY(0);
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = s.facing + root.rotation.y; }
    // viale (allungato fino a questo lotto) e vialetto fino alla porta
    const have = avenueLen.get(lot.avenue) || PLAZA_R - 0.2;
    if (lot.r + 0.6 > have) {
      addPath(polar(lot.avenue, have), polar(lot.avenue, lot.r + 1.4), 2.4);
      avenueLen.set(lot.avenue, lot.r + 1.4);
    }
    addPath(lot.foot, p.doorW, 1.8);
    const hit = new THREE.Mesh(new THREE.BoxGeometry(10, 6, 10), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = 3;
    hit.userData.pick = { type: 'place', id };
    root.add(hit);
    pickables.push(hit);
    places.set(id, p);
    if (animate && !reducedMotion) {
      p.body.scale.set(1, 0.02, 1);
      p.scaffold.visible = true;
      builds.push({ p, t: 0, dur: 4.5 });
    }
    return p;
  }
  function renameBubble(p, name) {
    if (p.name === name) return;
    p.name = name;
    const nm = p.sign.element.querySelector('.nm');
    if (nm) nm.textContent = name;
  }
  animated.push((t, dt) => {
    for (let i = builds.length - 1; i >= 0; i--) {
      const b = builds[i];
      b.t += dt;
      const k = smooth(clamp(b.t / b.dur, 0, 1));
      b.p.body.scale.set(1, Math.max(0.02, k), 1);
      if (Math.random() < dt * 10) puffs.emit(b.p.center.clone().add(new THREE.Vector3((Math.random() - 0.5) * 9, 0.4, (Math.random() - 0.5) * 9)), { size: 0.7, ttl: 1.4, grow: 1 });
      if (b.t >= b.dur) { b.p.scaffold.visible = false; b.p.body.scale.set(1, 1, 1); builds.splice(i, 1); }
    }
  });

  return { places, pickables, tick, setSky, puffs, sparkles, getSky: () => skyMix, addBubble, renameBubble, launchRocket, rocketPos: rocket.position.clone() };
}
