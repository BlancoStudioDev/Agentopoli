// Il villaggio: isole, piazza, uffici, consiglio, laboratori, cielo e luci.
import { CSS2DObject } from '../vendor/addons/renderers/CSS2DRenderer.js';
import {
  THREE, polar, deg, mat, glow, box, cyl, sphere, blob, cone, torus, prism, capsule,
  at, rng, lerp, clamp, smooth, el, esc, reducedMotion,
} from './kit.js';

export const MAIN_R = 36;     // raggio dell'isola principale
export const PLAZA_R = 11;    // piazza centrale
export const RING_R = 8;      // anello pedonale attorno alla fontana
const WATER_Y = -1.1;

const C = {
  grass: '#8fd17a', grassDark: '#6fbf63', dirt: '#b98a5e', dirtDark: '#8e6644', sand: '#f3dfac',
  stone: '#efe4cf', stoneDark: '#d9c9a8', path: '#ecdcb9', wood: '#c99566', woodDark: '#9b6b45',
  water: '#7fcbe8', white: '#fffaf0', screenOff: '#33415c', glass: '#bfe6ff',
};

// ───────────────────────── etichette ─────────────────────────

export function label(html, cls = 'sign', color) {
  const node = el('div', `lbl ${cls}`, html);
  if (color) node.style.setProperty('--c', color);
  const obj = new CSS2DObject(node);
  obj.center.set(0.5, 1);
  return obj;
}

// ───────────────────────── cielo ─────────────────────────

function makeSky(scene) {
  const uniforms = {
    top: { value: new THREE.Color('#7cc4f0') },
    bottom: { value: new THREE.Color('#e9f6ff') },
  };
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(600, 32, 16),
    new THREE.ShaderMaterial({
      uniforms, side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = (modelMatrix*vec4(position,1.)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vP,1.); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vP; void main(){ float h = clamp(normalize(vP).y*1.6+0.12,0.,1.); gl_FragColor = vec4(mix(bottom, top, pow(h,0.8)),1.); }',
    }),
  );
  scene.add(sky);

  // stelle
  const r = rng(99);
  const pos = [];
  for (let i = 0; i < 500; i++) {
    const th = r() * Math.PI * 2, ph = Math.acos(r() * 0.9 + 0.1);
    pos.push(Math.sin(ph) * Math.cos(th) * 520, Math.cos(ph) * 520, Math.sin(ph) * Math.sin(th) * 520);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: '#ffffff', size: 2.2, sizeAttenuation: false, transparent: true, opacity: 0, fog: false }));
  scene.add(stars);
  return { uniforms, stars };
}

// ───────────────────────── isole e decorazioni ─────────────────────────

function makeIsland(radius, withBeach = true) {
  const g = new THREE.Group();
  const top = cyl(radius, radius - 0.3, 0.6, mat(C.grass), 48);
  top.position.y = -0.3;
  const body = cyl(radius - 0.3, radius * 0.72, 5, mat(C.dirt), 48);
  body.position.y = -3.1;
  body.castShadow = false;
  g.add(top, body);
  if (withBeach) {
    const beach = cyl(radius + 1.6, radius + 2.2, 0.5, mat(C.sand), 48);
    beach.position.y = WATER_Y + 0.05;
    beach.castShadow = false;
    g.add(beach);
  }
  return g;
}

function makeTree(r, kind) {
  const t = new THREE.Group();
  const trunk = cyl(0.16, 0.22, 1.2, mat(C.woodDark), 8);
  trunk.position.y = 0.6;
  t.add(trunk);
  const greens = ['#6cc36a', '#58b55e', '#86d07a', '#4fa863'];
  const col = greens[Math.floor(r() * greens.length)];
  if (kind === 'pine') {
    for (let i = 0; i < 3; i++) {
      const c = cone(1.2 - i * 0.3, 1.3, mat(col), 7);
      c.position.y = 1.5 + i * 0.75;
      t.add(c);
    }
  } else {
    const b = blob(1.05 + r() * 0.35, mat(col), 0);
    b.position.y = 2.0;
    b.rotation.set(r() * 3, r() * 3, 0);
    t.add(b);
    if (r() > 0.5) {
      const b2 = blob(0.7, mat(col), 0);
      b2.position.set(0.6, 2.5, 0.2);
      t.add(b2);
    }
  }
  const s = 0.8 + r() * 0.5;
  t.scale.setScalar(s);
  return t;
}

function makeLamp() {
  const g = new THREE.Group();
  g.add(at(cyl(0.08, 0.1, 2.6, mat('#46516b'), 8), 0, 1.3, 0));
  g.add(at(cyl(0.25, 0.3, 0.12, mat('#46516b'), 8), 0, 0.06, 0));
  const bulb = sphere(0.24, new THREE.MeshToonMaterial({ color: '#fff3c4', emissive: '#ffd98a', emissiveIntensity: 0.2 }));
  bulb.position.y = 2.75;
  bulb.castShadow = false;
  g.add(bulb);
  g.add(at(cone(0.32, 0.3, mat('#46516b'), 8), 0, 3.05, 0));
  g.userData.bulb = bulb;
  return g;
}

function makeBench() {
  const g = new THREE.Group();
  g.add(at(box(2, 0.12, 0.6, mat(C.wood), 0.04), 0, 0.5, 0));
  g.add(at(box(2, 0.5, 0.1, mat(C.wood), 0.04), 0, 0.85, -0.28));
  for (const x of [-0.8, 0.8]) g.add(at(box(0.1, 0.5, 0.5, mat('#46516b')), x, 0.25, 0));
  return g;
}

function makeFlowers(group, r, center, radius, count, avoid) {
  const cols = ['#ff8fa3', '#ffd166', '#ffffff', '#c3a6ff', '#ff9f68'];
  const geo = new THREE.SphereGeometry(0.13, 6, 5);
  for (const col of cols) {
    const inst = new THREE.InstancedMesh(geo, mat(col), Math.ceil(count / cols.length));
    const m = new THREE.Matrix4();
    let n = 0;
    for (let i = 0; i < inst.count * 4 && n < inst.count; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * radius;
      const p = new THREE.Vector3(center.x + Math.cos(a) * d, 0.12, center.z + Math.sin(a) * d);
      if (avoid(p)) continue;
      m.makeTranslation(p.x, p.y, p.z);
      inst.setMatrixAt(n++, m);
    }
    inst.count = n;
    group.add(inst);
  }
}

function makeCloud(r) {
  const g = new THREE.Group();
  const m = mat('#ffffff');
  const n = 3 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const s = blob(1.6 + r() * 1.6, m, 1);
    s.position.set(i * 2.2 - n, r() * 0.8, r() * 1.5);
    s.castShadow = false;
    s.receiveShadow = false;
    g.add(s);
  }
  return g;
}

function makeBoat() {
  const g = new THREE.Group();
  const hull = box(3.2, 0.7, 1.4, mat('#e35d5b'), 0.25);
  hull.position.y = 0.2;
  g.add(hull);
  g.add(at(box(3.0, 0.12, 1.2, mat(C.wood)), 0, 0.58, 0));
  g.add(at(cyl(0.06, 0.06, 3, mat(C.woodDark), 6), 0.2, 2, 0));
  const sail = prism(1.6, 2.4, 0.05, mat(C.white));
  sail.rotation.y = Math.PI / 2;
  sail.position.set(0.25, 0.8, 0);
  g.add(sail);
  return g;
}

// ───────────────────────── fumo e scintille ─────────────────────────

class Puffs {
  constructor(scene, color = '#ffffff', max = 80) {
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

// ───────────────────────── costruzione degli edifici ─────────────────────────

// Guscio "casa delle bambole": pavimento, tre pareti che si dissolvono quando coprono la vista.
function shell(W, D, H, color, floorColor = '#f3e7d3', opts = {}) {
  const g = new THREE.Group();
  const walls = [];
  const floor = box(W, 0.35, D, mat(floorColor), 0.08);
  floor.position.y = 0.175;
  g.add(floor);
  const mk = (w, h, d, x, y, z, nx, nz) => {
    const m = box(w, h, d, mat(color, { unique: true, transparent: true }), 0.06);
    m.position.set(x, y, z);
    g.add(m);
    walls.push({ mesh: m, normal: new THREE.Vector3(nx, 0, nz), opacity: 1 });
    return m;
  };
  const t = 0.35;
  mk(W, H, t, 0, H / 2 + 0.35, -D / 2 + t / 2, 0, -1);                 // fondo
  const sideD = opts.sideGapBack ? D - opts.sideGapBack : D;
  const sideZ = opts.sideGapBack ? opts.sideGapBack / 2 : 0;
  mk(t, H, D, -W / 2 + t / 2, H / 2 + 0.35, 0, -1, 0);                  // sinistra
  mk(t, H, sideD, W / 2 - t / 2, H / 2 + 0.35, sideZ, 1, 0);            // destra
  // finestre sui lati
  for (const sx of [-1, 1]) {
    for (const z of [-D / 4, D / 4]) {
      const w = box(0.08, 1.0, 1.3, new THREE.MeshToonMaterial({ color: C.glass, emissive: '#ffd27a', emissiveIntensity: 0 }), 0.03);
      w.position.set(sx * (W / 2 + 0.01), H * 0.6, z);
      w.castShadow = false;
      g.add(w);
      (g.userData.windows ||= []).push(w);
    }
  }
  // stipiti davanti
  for (const sx of [-1, 1]) g.add(at(box(0.5, H, 0.5, mat(color)), sx * (W / 2 - 0.25), H / 2 + 0.35, D / 2 - 0.25));
  return { group: g, walls };
}

function desk(color = C.wood, screenColor = '#8fd3ff') {
  const g = new THREE.Group();
  g.add(at(box(1.7, 0.1, 0.85, mat(color), 0.03), 0, 0.8, 0));
  for (const [x, z] of [[-0.75, -0.35], [0.75, -0.35], [-0.75, 0.35], [0.75, 0.35]]) g.add(at(box(0.08, 0.8, 0.08, mat(C.woodDark)), x, 0.4, z));
  const mon = box(0.9, 0.58, 0.08, mat('#2b3245'), 0.03);
  mon.position.set(0, 1.25, 0.15);
  g.add(mon);
  g.add(at(box(0.1, 0.3, 0.1, mat('#2b3245')), 0, 0.95, 0.15));
  // il retro dello schermo (verso la camera) si accende col colore dell'ufficio quando si lavora
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.78, 0.46), new THREE.MeshBasicMaterial({ color: C.screenOff }));
  screen.position.set(0, 1.25, 0.195);
  g.add(screen);
  g.userData.screen = screen;
  g.userData.screenColor = new THREE.Color(screenColor);
  g.add(at(box(0.6, 0.04, 0.22, mat('#e9eef7'), 0.01), 0, 0.87, -0.2)); // tastiera
  // sedia dietro la scrivania
  const ch = new THREE.Group();
  ch.add(at(box(0.6, 0.1, 0.6, mat('#46516b'), 0.05), 0, 0.5, 0));
  ch.add(at(box(0.6, 0.7, 0.1, mat('#46516b'), 0.05), 0, 0.85, -0.3));
  ch.add(at(cyl(0.05, 0.05, 0.45, mat('#2b3245'), 6), 0, 0.25, 0));
  ch.position.set(0, 0, -0.85);
  g.add(ch);
  return g;
}

// Oggetti di scena sul tetto e all'interno, diversi per ogni mestiere.
const PROPS = {
  legale(c) {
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
    const ring = torus(0.65, 0.13, mat('#2d7f77'));
    ring.position.y = 1.6;
    g.add(ring);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.6, 24), new THREE.MeshToonMaterial({ color: '#c9f3ff', transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
    lens.position.y = 1.6;
    g.add(lens);
    const handle = cyl(0.1, 0.12, 0.9, mat('#5a3d2b'), 8);
    handle.position.set(0.6, 0.85, 0);
    handle.rotation.z = deg(40);
    g.add(handle);
    return g;
  },
  ingegneria() {
    const g = new THREE.Group();
    const gear = new THREE.Group();
    gear.add(cyl(0.7, 0.7, 0.3, mat('#9aa3b5'), 20));
    for (let i = 0; i < 8; i++) {
      const t = box(0.3, 0.3, 0.3, mat('#9aa3b5'));
      t.position.set(Math.cos(i * Math.PI / 4) * 0.85, 0, Math.sin(i * Math.PI / 4) * 0.85);
      gear.add(t);
    }
    gear.add(at(cyl(0.25, 0.25, 0.35, mat('#5b6478'), 12), 0, 0, 0));
    gear.rotation.x = Math.PI / 2;
    gear.position.y = 1.4;
    g.add(gear);
    g.userData.spin = gear;
    return g;
  },
  informatica() {
    const g = new THREE.Group();
    g.add(at(cyl(0.1, 0.1, 1, mat('#9aa3b5'), 8), 0, 0.5, 0));
    const dish = sphere(0.8, mat('#e9eef7'), 18, 8);
    dish.scale.set(1, 0.35, 1);
    dish.rotation.x = deg(-35);
    dish.position.y = 1.2;
    g.add(dish);
    const tip = sphere(0.12, glow('#ff6b6b', 1));
    tip.position.set(0, 1.55, 0.25);
    g.add(tip);
    g.userData.blink = tip;
    g.userData.spin = dish;
    return g;
  },
  ricerca() {
    const g = new THREE.Group();
    const cols = ['#e07a7a', '#5b8def', '#f5c542', '#7cc576'];
    cols.forEach((col, i) => {
      const b = box(1.2, 0.28, 0.85, mat(col), 0.04);
      b.position.y = 0.3 + i * 0.3;
      b.rotation.y = (i % 2 ? 0.25 : -0.15);
      g.add(b);
    });
    return g;
  },
  design() {
    const g = new THREE.Group();
    const pal = cyl(0.9, 0.9, 0.12, mat('#e9c99b'), 20);
    pal.rotation.x = Math.PI / 2.4;
    pal.position.y = 1.2;
    g.add(pal);
    ['#e35d5b', '#5b8def', '#f5c542', '#7cc576', '#c3a6ff'].forEach((col, i) => {
      const d = sphere(0.14, mat(col), 10, 8);
      const a = i * 1.1;
      d.position.set(Math.cos(a) * 0.5, 1.2 + Math.sin(a) * 0.5 * 0.38, 0.1 + Math.sin(a) * 0.5 * 0.92);
      g.add(d);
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
    const wheel = torus(0.75, 0.1, mat('#2b3245'));
    wheel.position.y = 1.3;
    g.add(wheel);
    for (let i = 0; i < 6; i++) {
      const s = box(0.04, 1.4, 0.04, mat('#c4ccd9'));
      s.rotation.z = i * Math.PI / 6;
      wheel.add(s);
    }
    g.userData.spin = wheel;
    g.userData.spinAxis = 'z';
    return g;
  },
};

function roof(style, W, D, color, roofColor) {
  const g = new THREE.Group();
  const rm = mat(roofColor, { unique: true, transparent: true });
  const add = (m) => { m.material = rm; g.add(m); return m; };
  switch (style) {
    case 'classico':
    case 'banca': {
      add(at(box(W + 0.8, 0.4, D + 0.8, rm, 0.08), 0, 0.2, 0));
      const p = add(prism(W + 0.8, 1.6, D + 0.8, rm));
      p.position.y = 0.4;
      break;
    }
    case 'moderno':
    case 'server':
      add(at(box(W + 0.6, 0.45, D + 0.6, rm, 0.12), 0, 0.22, 0));
      add(at(box(W - 1, 0.25, D - 1, rm, 0.1), 0, 0.55, 0));
      break;
    case 'officina':
      add(at(box(W + 0.6, 0.35, D + 0.6, rm, 0.08), 0, 0.17, 0));
      for (let i = -1; i <= 1; i++) {
        const p = add(prism(D + 0.4, 1.2, W / 3, rm));
        p.rotation.y = Math.PI / 2;
        p.position.set(i * W / 3, 0.35, 0);
      }
      break;
    case 'biblioteca': {
      add(at(box(W + 0.6, 0.4, D + 0.6, rm, 0.1), 0, 0.2, 0));
      const d = add(sphere(Math.min(W, D) * 0.42, rm, 24, 12));
      d.scale.y = 0.6;
      d.position.y = 0.4;
      break;
    }
    case 'atelier': {
      const s = add(box(W + 0.8, 0.35, D + 1, rm, 0.08));
      s.rotation.x = deg(-12);
      s.position.y = 0.7;
      break;
    }
    case 'palestra': {
      const a = add(new THREE.Mesh(new THREE.CylinderGeometry(D / 2 + 0.4, D / 2 + 0.4, W + 0.6, 24, 1, false, 0, Math.PI), rm));
      a.castShadow = true;
      a.rotation.z = Math.PI / 2;
      a.scale.set(0.55, 1, 1);
      a.position.y = 0.1;
      break;
    }
    default:
      add(at(box(W + 0.6, 0.4, D + 0.6, rm, 0.1), 0, 0.2, 0));
  }
  // camino: fuma quando qualcuno lavora
  const ch = box(0.6, 1.2, 0.6, mat('#a35a4a'), 0.05);
  ch.position.set(W / 2 - 1.2, 1.2, -D / 2 + 1.2);
  g.add(ch);
  g.userData.chimney = ch;
  g.userData.material = rm;
  return g;
}

function interiorProps(id, g, W, D, color) {
  const back = -D / 2 + 0.7;
  const add = (m, x, y, z) => { m.position.set(x, y, z); g.add(m); return m; };
  switch (id) {
    case 'legale':
    case 'ricerca': {
      for (const x of [-W / 2 + 1.3, W / 2 - 1.3]) {
        const shelf = add(box(1.6, 2.4, 0.5, mat(C.woodDark), 0.04), x, 1.55, back);
        for (let r = 0; r < 3; r++) for (let i = 0; i < 4; i++) {
          const b = box(0.22, 0.5, 0.35, mat(['#e07a7a', '#5b8def', '#f5c542', '#8e7cc3'][(i + r) % 4]));
          b.position.set(-0.5 + i * 0.33, -0.75 + r * 0.75, 0.1);
          shelf.add(b);
        }
      }
      break;
    }
    case 'seo': {
      const scr = add(box(3.2, 1.6, 0.12, mat('#2b3245'), 0.05), 0, 2.4, back);
      [0.4, 0.7, 0.5, 1.0, 1.2].forEach((h, i) => {
        const b = box(0.3, h, 0.05, glow('#7ee0c3', 0.6));
        b.position.set(-1.1 + i * 0.55, -0.6 + h / 2, 0.08);
        scr.add(b);
      });
      break;
    }
    case 'ingegneria': {
      const wb = add(box(3, 1.6, 0.08, mat('#ffffff'), 0.04), 0, 2.3, back);
      const gear = torus(0.35, 0.08, mat('#5b8def'));
      gear.position.set(-0.8, 0.1, 0.06);
      wb.add(gear);
      const ln = box(1.2, 0.06, 0.02, mat('#e35d5b'));
      ln.position.set(0.5, 0.3, 0.06);
      wb.add(ln);
      break;
    }
    case 'informatica': {
      for (const x of [-W / 2 + 1, W / 2 - 1]) {
        const rack = add(box(1, 2.6, 0.8, mat('#2b3245'), 0.04), x, 1.65, back);
        for (let i = 0; i < 6; i++) {
          const led = box(0.08, 0.08, 0.02, glow(i % 3 ? '#6bff9a' : '#5bc0ff', 1));
          led.position.set(-0.3 + (i % 2) * 0.2, -0.9 + i * 0.35, 0.41);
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
      easel.add(at(box(0.08, 2.4, 0.08, mat(C.woodDark)), -0.5, 1.2, -0.2));
      easel.add(at(box(0.08, 2.4, 0.08, mat(C.woodDark)), 0.5, 1.2, -0.2));
      add(easel, W / 2 - 1.4, 0.35, back + 0.4);
      break;
    }
    case 'finanza': {
      const safe = add(box(1.2, 1.4, 1, mat('#5b6478'), 0.1), W / 2 - 1.2, 1.05, back + 0.2);
      safe.add(at(torus(0.25, 0.05, mat('#d4a73c')), 0, 0, 0.52));
      for (let i = 0; i < 4; i++) add(cyl(0.25, 0.25, 0.1 + i * 0.05, mat('#f0c95a'), 14), -W / 2 + 1.2 + i * 0.3, 0.4 + i * 0.03, back + 0.3);
      break;
    }
    case 'salute': {
      const bike = new THREE.Group();
      bike.add(at(box(0.2, 0.15, 1.4, mat('#e35d5b'), 0.05), 0, 0.7, 0));
      bike.add(at(torus(0.35, 0.05, mat('#2b3245')), 0, 0.4, 0.55));
      bike.add(at(box(0.5, 0.1, 0.3, mat('#2b3245')), 0, 1.0, -0.45));
      bike.children[1].rotation.y = Math.PI / 2;
      add(bike, W / 2 - 1.2, 0.35, back + 0.6);
      break;
    }
    default:
      break;
  }
}

function makeOffice(o, place) {
  const W = 9, D = 7, H = 3;
  const root = new THREE.Group();
  const { group, walls } = shell(W, D, H, o.color);
  root.add(group);
  const r = roof(o.style, W, D, o.color, o.roof);
  r.position.y = H + 0.35 + 0.6;
  root.add(r);
  // oggetto simbolo sul tetto
  const prop = (PROPS[o.id] || (() => new THREE.Group()))(o.color);
  prop.position.set(0, H + 0.35 + 0.6 + (o.style === 'classico' || o.style === 'banca' ? 1.9 : o.style === 'biblioteca' ? 2.1 : 0.9), 0);
  root.add(prop);
  interiorProps(o.id, group, W, D, o.color);
  // tappeto
  const rug = box(4.5, 0.04, 2.2, mat('#' + new THREE.Color(o.color).lerp(new THREE.Color('#ffffff'), 0.45).getHexString()), 0.02);
  rug.position.set(0, 0.37, 1.6);
  group.add(rug);
  // scrivanie (tre posti) — chi lavora siede dietro, rivolto verso la piazza
  const slots = [];
  for (const x of [-2.7, 0, 2.7]) {
    const d = desk(C.wood, o.color);
    d.position.set(x, 0.35, -0.6);
    group.add(d);
    slots.push({ local: new THREE.Vector3(x, 0.35, -1.45), facing: 0, desk: d, sit: true });
  }
  // posti in piedi in più
  for (const [x, z] of [[-3, 1.9], [3, 1.9], [-1.2, 2.3], [1.2, 2.3]]) slots.push({ local: new THREE.Vector3(x, 0.35, z), facing: 0, sit: false });
  // insegna
  const sign = label(`<span>${o.icon}</span><span class="nm">${esc(o.name)}</span><span class="n" hidden></span>`, 'sign', o.color);
  sign.position.set(0, H + 3.9, 0);
  root.add(sign);
  Object.assign(place, {
    W, D, root, walls, roof: r, prop, slots, sign, chimneyTop: new THREE.Vector3(),
    door: new THREE.Vector3(0, 0, D / 2 + 1.6),
    windows: group.userData.windows || [], leds: group.userData.leds || [],
  });
  return root;
}

function makeCoworking(o, place) {
  const root = new THREE.Group();
  const slots = [];
  const umbrellas = ['#e35d5b', '#5b8def', '#f5c542', '#7cc576'];
  [[-3.6, -1.2], [3.6, -1.2], [-3.6, 2.2], [3.6, 2.2]].forEach(([x, z], i) => {
    const t = new THREE.Group();
    t.add(at(cyl(0.7, 0.7, 0.08, mat(C.white), 20), 0, 0.8, 0));
    t.add(at(cyl(0.06, 0.06, 0.8, mat('#46516b'), 6), 0, 0.4, 0));
    t.add(at(cyl(0.04, 0.04, 2.2, mat('#46516b'), 6), 0, 1.6, 0));
    const u = cone(1.5, 0.6, mat(umbrellas[i]), 8);
    u.position.y = 2.7;
    t.add(u);
    const lap = box(0.5, 0.03, 0.35, mat('#9aa3b5'));
    lap.position.set(0, 0.86, 0.1);
    t.add(lap);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.46, 0.3), new THREE.MeshBasicMaterial({ color: C.screenOff, side: THREE.DoubleSide }));
    scr.position.set(0, 1.02, -0.06);
    scr.rotation.x = deg(-10);
    t.add(scr);
    t.userData.screen = scr;
    t.userData.screenColor = new THREE.Color('#e0875a');
    // sgabello
    t.add(at(cyl(0.3, 0.3, 0.1, mat(C.wood), 12), 0, 0.5, -0.75));
    t.position.set(x, 0, z);
    root.add(t);
    slots.push({ local: new THREE.Vector3(x, 0, z - 0.75), facing: 0, desk: t, sit: true });
  });
  for (const [x, z] of [[-1.8, 4.2], [1.8, 4.2], [-5.5, 0.6], [5.5, 0.6]]) slots.push({ local: new THREE.Vector3(x, 0, z), facing: 0, sit: false });
  // chiosco del caffè
  const kiosk = new THREE.Group();
  kiosk.add(at(box(2.4, 1.1, 1.2, mat('#f4e3c1'), 0.08), 0, 0.55, 0));
  kiosk.add(at(box(2.8, 0.15, 1.6, mat('#d9a441'), 0.05), 0, 2.3, 0));
  for (const x of [-1.1, 1.1]) kiosk.add(at(cyl(0.05, 0.05, 1.2, mat('#46516b'), 6), x, 1.7, 0.6));
  kiosk.add(at(cyl(0.18, 0.15, 0.3, mat('#ffffff'), 10), 0.6, 1.25, 0));
  kiosk.position.set(-6.4, 0, -1.8);
  kiosk.rotation.y = deg(25);
  root.add(kiosk);
  const sign = label(`<span>${o.icon}</span><span class="nm">${esc(o.name)}</span><span class="n" hidden></span>`, 'sign small', '#d9a441');
  sign.position.set(-6.4, 3.4, -1.8);
  root.add(sign);
  Object.assign(place, { root, walls: [], slots, sign, door: new THREE.Vector3(0, 0, -3.2), windows: [], leds: [] });
  return root;
}

function makeCouncil(c, place) {
  const root = new THREE.Group();
  const steps = [[10, 0.4], [9.2, 0.8], [8.4, 1.2]];
  steps.forEach(([r, y]) => root.add(at(cyl(r, r + 0.1, 0.4, mat(y === 1.2 ? '#fbf6ec' : C.stoneDark), 48), 0, y - 0.2, 0)));
  const top = 1.2;
  // colonne
  const cols = 12;
  const colMats = [];
  for (let i = 0; i < cols; i++) {
    const a = (i / cols) * Math.PI * 2 + Math.PI / cols;
    if (Math.abs(Math.sin(a)) < 0.2 && Math.cos(a) > 0) continue; // ingresso libero davanti
    const m = mat('#fbf6ec', { unique: true, transparent: true });
    colMats.push(m);
    const col = cyl(0.42, 0.5, 5.2, m, 14);
    col.position.set(Math.sin(a) * 7.2, top + 2.6, Math.cos(a) * 7.2);
    root.add(col);
    const cap = box(1.1, 0.3, 1.1, m, 0.05);
    cap.position.set(Math.sin(a) * 7.2, top + 5.3, Math.cos(a) * 7.2);
    root.add(cap);
  }
  // trabeazione e cupola (si dissolvono quando ti avvicini)
  const domeMat = mat(c.roof, { unique: true, transparent: true });
  const ringMat = mat('#fbf6ec', { unique: true, transparent: true });
  const ring = cyl(8, 8, 0.7, ringMat, 48);
  ring.position.y = top + 5.8;
  root.add(ring);
  const dome = sphere(7.6, domeMat, 32, 14);
  dome.scale.y = 0.55;
  dome.position.y = top + 6.1;
  root.add(dome);
  const flagPole = cyl(0.07, 0.07, 3, mat('#46516b'), 6);
  flagPole.position.y = top + 11.2;
  root.add(flagPole);
  const flag = box(1.6, 0.9, 0.05, mat('#e0875a'), 0.02);
  flag.position.set(0.85, top + 12.2, 0);
  root.add(flag);
  // tavola rotonda
  root.add(at(cyl(2.6, 2.6, 0.18, mat(C.wood), 40), 0, top + 0.95, 0));
  root.add(at(cyl(0.5, 0.8, 0.9, mat(C.woodDark), 16), 0, top + 0.45, 0));
  const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), new THREE.MeshToonMaterial({ color: '#bfe6ff', emissive: '#7ec8ff', emissiveIntensity: 0.2, transparent: true, opacity: 0.9 }));
  crystal.position.y = top + 2.4;
  root.add(crystal);
  // seggi: presidente al centro dietro, revisori ai lati
  const members = c.members || [];
  const slots = [];
  const n = Math.max(5, members.length + 2);
  for (let i = 0; i < n; i++) {
    const a = Math.PI + (i - (n - 1) / 2) * (Math.PI * 1.25 / (n - 1)); // arco dietro al tavolo, rivolto verso l'ingresso
    const p = new THREE.Vector3(Math.sin(a) * 3.6, top, Math.cos(a) * 3.6);
    const seat = new THREE.Group();
    seat.add(at(box(0.8, 0.12, 0.8, mat('#8e2f3a'), 0.05), 0, 0.5, 0));
    seat.add(at(box(0.8, 1.4, 0.12, mat('#8e2f3a'), 0.05), 0, 1.2, -0.4));
    seat.add(at(box(0.8, 0.5, 0.8, mat('#d4a73c'), 0.05), 0, 0.25, 0));
    seat.position.copy(p);
    seat.lookAt(0, top, 0);
    root.add(seat);
    const member = members[i - Math.floor((n - members.length) / 2)];
    slots.push({ local: p.clone(), facing: Math.atan2(-p.x, -p.z), sit: true, desk: null, seat: member ? member.id : null });
  }
  const sign = label(`<span>${c.icon}</span><span class="nm">${esc(c.name)}</span><span class="n" hidden></span>`, 'sign', c.roof);
  sign.position.set(0, top + 14.5, 0);
  root.add(sign);
  const status = label('', 'tag', null);
  status.position.set(0, top + 13.4, 0);
  root.add(status);
  Object.assign(place, {
    root, walls: [], slots, sign, status, crystal, dome, domeMat, ringMat, colMats,
    door: new THREE.Vector3(0, 0, 11), floorY: top, windows: [], leds: [], flag,
  });
  return root;
}

function makeLab(isl, place) {
  const W = 10, D = 8, H = 3, FH = 3.6;
  const root = new THREE.Group();
  const walls = [];
  const slots = [];
  const floors = isl.floors || 2;
  const perFloor = Math.ceil((isl.labs || 4) / floors);
  const isAnti = isl.id === 'antigravity';
  for (let f = 0; f < floors; f++) {
    const s = shell(W, D, H, isl.color, '#eef2fb', { sideGapBack: !isAnti && f > 0 ? 1.8 : 0 });
    s.group.position.y = f * FH;
    root.add(s.group);
    walls.push(...s.walls.map((w) => ({ ...w })));
    const xs = perFloor === 1 ? [0] : perFloor === 2 ? [-2.3, 2.3] : [-3, 0, 3];
    for (const x of xs) {
      const d = desk('#dfe6f5', isl.color);
      d.position.set(x, 0.35, -0.6);
      s.group.add(d);
      // provette sulla scrivania
      for (let k = 0; k < 3; k++) {
        const fl = cyl(0.08, 0.1, 0.35, new THREE.MeshToonMaterial({ color: ['#6bff9a', '#ff8fa3', '#5bc0ff'][k], emissive: ['#6bff9a', '#ff8fa3', '#5bc0ff'][k], emissiveIntensity: 0.25, transparent: true, opacity: 0.85 }), 8);
        fl.position.set(-0.6 + k * 0.18, 1.02, -0.25);
        d.add(fl);
      }
      slots.push({ local: new THREE.Vector3(x, f * FH + 0.35, -1.45), facing: 0, desk: d, sit: true, floor: f });
    }
    slots.push({ local: new THREE.Vector3(-3.4, f * FH + 0.35, 2.2), facing: 0, sit: false, floor: f });
    slots.push({ local: new THREE.Vector3(3.4, f * FH + 0.35, 2.2), facing: 0, sit: false, floor: f });
    // schermo grande sul fondo
    const big = box(3.4, 1.5, 0.1, mat('#1d2438'), 0.05);
    big.position.set(0, f * FH + 2.4, -D / 2 + 0.55);
    root.add(big);
    const txt = label(isAnti ? '✨ gemini' : '&gt;_ opencode', 'tag far', null);
    txt.position.set(0, f * FH + 2.9, -D / 2 + 0.7);
    root.add(txt);
    if (f > 0) {
      // balconcino del piano di sopra
      const bal = box(W, 0.3, 1.2, mat('#eef2fb'), 0.06);
      bal.position.set(0, f * FH + 0.15, D / 2 + 0.6);
      root.add(bal);
    }
  }
  // prima le scrivanie del piano più alto: da sopra sono quelle che si vedono
  slots.sort((a, b) => (b.sit - a.sit) || (b.floor - a.floor));
  const topY = floors * FH;
  const r = roof('moderno', W, D, isl.color, isl.roof);
  r.position.y = topY + 0.35;
  root.add(r);
  let stairs = null;
  if (!isAnti) {
    // scala esterna sul lato destro
    const steps = 10;
    for (let i = 0; i < steps; i++) {
      const st = box(1.4, 0.25, 0.6, mat('#9aa3b5'), 0.04);
      st.position.set(W / 2 + 0.9, (i + 1) * (FH / steps) - 0.1, D / 2 + 1.3 - i * ((D + 0.6) / steps));
      root.add(st);
    }
    stairs = { bottom: new THREE.Vector3(W / 2 + 0.9, 0, D / 2 + 1.8), top: new THREE.Vector3(W / 2 + 0.9, FH + 0.35, -D / 2 + 1), inside: new THREE.Vector3(W / 2 - 0.9, FH + 0.35, -D / 2 + 1) };
  } else {
    // pedana luminosa per la levitazione
    const pad = cyl(1.3, 1.3, 0.12, glow('#b9a8ff', 0.6), 24);
    pad.position.set(0, 0.06, D / 2 + 1.6);
    root.add(pad);
  }
  // simbolo sul tetto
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
    whale.position.y = 2.1;
    prop.add(whale);
    prop.userData.whale = whale;
  }
  prop.position.y = topY + 0.9;
  root.add(prop);
  const sign = label(`<span>${isl.icon}</span><span class="nm">${esc(isl.name)}</span><span class="n" hidden></span>`, 'sign', isl.color);
  sign.position.set(0, topY + (isAnti ? 7.5 : 6.4), 0);
  root.add(sign);
  const sub = label(esc(isl.model || ''), 'tag', null);
  sub.position.set(0, topY + (isAnti ? 6.6 : 5.5), 0);
  root.add(sub);
  Object.assign(place, {
    W, D, root, walls, roof: r, prop, slots, sign, stairs, levitate: isAnti, FH,
    door: new THREE.Vector3(0, 0, D / 2 + 1.8), windows: [], leds: [],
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
  const sparkles = new Puffs(scene, '#ffe066', 120);

  scene.fog = new THREE.Fog('#d7eefa', 140, 420);
  const sky = makeSky(scene);

  // luci
  const hemi = new THREE.HemisphereLight('#ffffff', '#8fb08a', 1.1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff4e0', 1.6);
  sun.position.set(40, 70, 35);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality.shadow, quality.shadow);
  Object.assign(sun.shadow.camera, { left: -80, right: 80, top: 80, bottom: -80, near: 10, far: 220 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);

  // acqua
  const water = new THREE.Mesh(new THREE.CircleGeometry(700, 64), new THREE.MeshToonMaterial({ color: C.water }));
  water.rotation.x = -Math.PI / 2;
  water.position.y = WATER_Y;
  water.receiveShadow = true;
  scene.add(water);
  const foam = [];

  // isola principale
  const main = makeIsland(MAIN_R);
  scene.add(main);
  const mkFoam = (x, z, rad) => {
    const f = new THREE.Mesh(new THREE.RingGeometry(rad + 2.3, rad + 3.1, 64), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.55 }));
    f.rotation.x = -Math.PI / 2;
    f.position.set(x, WATER_Y + 0.04, z);
    scene.add(f);
    foam.push({ f, base: rad });
  };
  mkFoam(0, 0, MAIN_R);

  // piazza
  const plaza = cyl(PLAZA_R, PLAZA_R, 0.14, mat(C.stone), 56);
  plaza.position.y = 0.07;
  scene.add(plaza);
  const inner = new THREE.Mesh(new THREE.RingGeometry(6.4, 7.2, 56), mat(C.stoneDark));
  inner.rotation.x = -Math.PI / 2;
  inner.position.y = 0.15;
  scene.add(inner);
  // fontana
  const fountain = new THREE.Group();
  fountain.add(at(cyl(3.2, 3.4, 0.7, mat('#e2d6bd'), 32), 0, 0.35, 0));
  const fw = new THREE.Mesh(new THREE.CircleGeometry(2.8, 32), new THREE.MeshToonMaterial({ color: '#8fd8f5' }));
  fw.rotation.x = -Math.PI / 2;
  fw.position.y = 0.66;
  fountain.add(fw);
  fountain.add(at(cyl(0.4, 0.55, 1.6, mat('#e2d6bd'), 16), 0, 1.3, 0));
  fountain.add(at(cyl(1.3, 0.6, 0.35, mat('#e2d6bd'), 24), 0, 2.1, 0));
  // stella arancione: il simbolo dell'isola Claude
  const star = new THREE.Group();
  for (let i = 0; i < 4; i++) {
    const s = box(0.22, 1.7, 0.22, glow('#e0875a', 0.35), 0.08);
    s.rotation.z = (i * Math.PI) / 4;
    star.add(s);
  }
  star.position.y = 3.6;
  fountain.add(star);
  scene.add(fountain);
  animated.push((t) => { star.rotation.y = t * 0.6; star.position.y = 3.6 + Math.sin(t * 1.4) * 0.15; });
  const fountainDrops = () => {
    const a = Math.random() * Math.PI * 2;
    sparkles.emit(new THREE.Vector3(0, 2.3, 0), {
      material: dropMat, size: 0.28, ttl: 1.1, grow: -0.1, gravity: 7,
      v: new THREE.Vector3(Math.cos(a) * 1.6, 3.2, Math.sin(a) * 1.6),
    });
  };
  const dropMat = new THREE.MeshToonMaterial({ color: '#bfeaff', transparent: true, opacity: 0.9 });

  // lampioni e panchine
  const lamps = [];
  for (let i = 0; i < 10; i++) {
    const a = i * 36 + 18;
    const l = makeLamp();
    l.position.copy(polar(a, PLAZA_R + 0.6));
    scene.add(l);
    lamps.push(l.userData.bulb);
  }
  for (const a of [30, 150, 210, 330]) {
    const b = makeBench();
    b.position.copy(polar(a, PLAZA_R - 1.2));
    b.rotation.y = deg(a);
    scene.add(b);
  }

  // ── luoghi ──
  const pathSeg = (from, to, w = 2.2) => {
    const len = from.distanceTo(to);
    const m = box(w, 0.1, len, mat(C.path));
    m.position.copy(from).add(to).multiplyScalar(0.5);
    m.position.y = 0.05;
    m.lookAt(to.x, 0.05, to.z);
    m.castShadow = false;
    scene.add(m);
    return m;
  };
  const pathLines = [];
  const addPath = (a, b, w) => { pathSeg(a, b, w); pathLines.push([a.clone(), b.clone()]); };

  const placeWorld = (place, angle, radius) => {
    const root = place.root;
    root.position.copy(polar(angle, radius));
    root.rotation.y = deg(angle) + Math.PI;
    root.updateMatrixWorld(true);
    place.center = root.position.clone();
    place.angle = angle;
    place.radius = radius;
    place.toWorld = (v) => v.clone().applyMatrix4(root.matrixWorld);
    place.doorW = place.toWorld(place.door);
    place.ringPt = polar(angle, RING_R);
    for (const s of place.slots) { s.world = place.toWorld(s.local); s.facingW = s.facing + root.rotation.y; }
  };

  for (const o of cfg.offices) {
    const p = { id: o.id, kind: 'office', cfg: o, name: o.name, color: o.color, icon: o.icon };
    scene.add(makeOffice(o, p));
    placeWorld(p, o.angle, o.radius);
    p.roofBase = p.roof.position.y;
    addPath(polar(o.angle, PLAZA_R - 0.2), p.doorW);
    places.set(o.id, p);
  }

  {
    const o = cfg.coworking;
    const p = { id: 'coworking', kind: 'coworking', cfg: o, name: o.name, color: '#d9a441', icon: o.icon };
    scene.add(makeCoworking(o, p));
    placeWorld(p, 0, o.radius);
    p.root.rotation.y = 0; // rivolto verso la camera
    p.root.updateMatrixWorld(true);
    p.doorW = p.toWorld(p.door);
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = 0; }
    places.set('coworking', p);
  }

  {
    const c = cfg.council;
    const p = { id: 'consiglio', kind: 'council', cfg: c, name: c.name, color: c.roof, icon: c.icon };
    scene.add(makeCouncil(c, p));
    placeWorld(p, c.angle, c.radius);
    for (const s of p.slots) s.facingW = s.facing + p.root.rotation.y;
    addPath(polar(c.angle, PLAZA_R - 0.2), p.doorW, 3);
    places.set('consiglio', p);
  }

  // isole dei laboratori
  for (const isl of cfg.islands.filter((i) => !i.main)) {
    const center = polar(isl.angle, isl.distance);
    const islandG = makeIsland(isl.radius);
    islandG.position.copy(center);
    scene.add(islandG);
    mkFoam(center.x, center.z, isl.radius);
    const p = { id: isl.id, kind: 'lab', cfg: isl, name: isl.name, color: isl.color, icon: isl.icon };
    scene.add(makeLab(isl, p));
    // il palazzo guarda verso l'isola principale
    p.root.position.copy(center).add(polar(isl.angle, 1.5));
    p.root.rotation.y = deg(isl.angle) + Math.PI;
    p.root.updateMatrixWorld(true);
    p.center = p.root.position.clone();
    p.angle = isl.angle;
    p.toWorld = (v) => v.clone().applyMatrix4(p.root.matrixWorld);
    p.doorW = p.toWorld(p.door);
    p.ringPt = polar(isl.angle, RING_R);
    p.island = { center, radius: isl.radius };
    p.bridgeIn = polar(isl.angle, MAIN_R - 1.5);
    p.bridgeOut = polar(isl.angle, isl.distance - isl.radius + 1.5);
    if (p.stairs) p.stairsW = { bottom: p.toWorld(p.stairs.bottom), top: p.toWorld(p.stairs.top), inside: p.toWorld(p.stairs.inside) };
    for (const s of p.slots) { s.world = p.toWorld(s.local); s.facingW = s.facing + p.root.rotation.y; }
    places.set(isl.id, p);

    // ponte
    const a = polar(isl.angle, MAIN_R - 1), b = polar(isl.angle, isl.distance - isl.radius + 1);
    const len = a.distanceTo(b);
    const n = Math.ceil(len / 0.7);
    const bridge = new THREE.Group();
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      const pos = a.clone().lerp(b, k);
      const y = 0.1 + Math.sin(k * Math.PI) * 0.8;
      const plank = box(2.6, 0.18, 0.55, mat(i % 2 ? C.wood : '#d6a473'), 0.04);
      plank.position.set(pos.x, y, pos.z);
      plank.lookAt(b.x, y, b.z);
      bridge.add(plank);
      if (i % 3 === 0) {
        for (const side of [-1, 1]) {
          const post = cyl(0.08, 0.08, 1.1, mat(C.woodDark), 6);
          const off = new THREE.Vector3(Math.cos(deg(isl.angle)) * 1.3 * side, 0, -Math.sin(deg(isl.angle)) * 1.3 * side);
          post.position.set(pos.x + off.x, y + 0.55, pos.z + off.z);
          bridge.add(post);
        }
      }
    }
    scene.add(bridge);
    p.bridgeArc = (k) => 0.1 + Math.sin(clamp(k, 0, 1) * Math.PI) * 0.8;
    addPath(polar(isl.angle, PLAZA_R - 0.2), polar(isl.angle, MAIN_R - 0.5));
    addPath(p.bridgeOut, p.doorW, 2.2);

    // alberi e fiori dell'isola
    for (let i = 0; i < 9; i++) {
      const a2 = r() * Math.PI * 2, d = isl.radius * (0.62 + r() * 0.3);
      const pos = new THREE.Vector3(center.x + Math.cos(a2) * d, 0, center.z + Math.sin(a2) * d);
      if (pos.distanceTo(p.center) < 7.5 || pos.distanceTo(p.bridgeOut) < 4 || pos.distanceTo(p.doorW) < 4) continue;
      const tr = makeTree(r, r() > 0.6 ? 'pine' : 'round');
      tr.position.copy(pos);
      scene.add(tr);
    }
    if (isl.id === 'antigravity') {
      // rocce che fluttuano
      for (let i = 0; i < 6; i++) {
        const rock = blob(0.6 + r() * 0.8, mat('#b6a6e9'), 0);
        const a3 = r() * Math.PI * 2;
        rock.position.set(center.x + Math.cos(a3) * (isl.radius + 3), 4 + r() * 6, center.z + Math.sin(a3) * (isl.radius + 3));
        scene.add(rock);
        const base = rock.position.y, ph = r() * 6;
        animated.push((t) => { rock.position.y = base + Math.sin(t * 0.8 + ph) * 0.6; rock.rotation.y = t * 0.2 + ph; });
      }
    }
  }

  // sentiero verso il pontile (sud)
  addPath(polar(0, PLAZA_R - 0.2), polar(0, MAIN_R + 0.5), 2.4);
  const pier = new THREE.Group();
  for (let i = 0; i < 9; i++) {
    const pl = box(3, 0.2, 0.7, mat(i % 2 ? C.wood : '#d6a473'), 0.03);
    pl.position.set(0, 0.0, MAIN_R + 0.6 + i * 0.75);
    pier.add(pl);
  }
  for (const x of [-1.4, 1.4]) for (const z of [MAIN_R + 2, MAIN_R + 6.5]) pier.add(at(cyl(0.15, 0.15, 2.4, mat(C.woodDark), 8), x, -0.8, z));
  scene.add(pier);

  // alberi sull'isola principale (lontani da edifici e sentieri)
  const bodies = [...places.values()].filter((p) => p.kind !== 'lab').map((p) => ({ c: p.center, r: p.kind === 'council' ? 11.5 : p.kind === 'coworking' ? 8 : 7.2 }));
  const nearPath = (p, m) => pathLines.some(([a, b]) => {
    const ab = b.clone().sub(a), ap = p.clone().sub(a);
    const k = clamp(ap.dot(ab) / ab.lengthSq(), 0, 1);
    return a.clone().addScaledVector(ab, k).distanceTo(p) < m;
  });
  const blocked = (p, margin = 0) => p.length() < PLAZA_R + 2.5 || bodies.some((b) => p.distanceTo(b.c) < b.r + margin) || nearPath(p, 2.4 + margin);
  let placed = 0;
  for (let i = 0; i < 400 && placed < 70; i++) {
    const a = r() * Math.PI * 2, d = PLAZA_R + 3 + Math.sqrt(r()) * (MAIN_R - PLAZA_R - 4.5);
    const pos = new THREE.Vector3(Math.cos(a) * d, 0, Math.sin(a) * d);
    if (blocked(pos)) continue;
    const tr = makeTree(r, r() > 0.7 ? 'pine' : 'round');
    tr.position.copy(pos);
    scene.add(tr);
    placed++;
  }
  makeFlowers(scene, r, new THREE.Vector3(0, 0, 0), MAIN_R - 2, 260, (p) => blocked(p, -0.8));

  // nuvole, barca
  const clouds = [];
  for (let i = 0; i < 12; i++) {
    const c = makeCloud(r);
    c.position.set((r() - 0.5) * 260, 34 + r() * 18, (r() - 0.5) * 220);
    c.scale.setScalar(0.8 + r() * 0.8);
    scene.add(c);
    clouds.push({ c, v: 0.6 + r() * 0.8 });
  }
  const boat = makeBoat();
  scene.add(boat);
  animated.push((t) => {
    const a = t * 0.025;
    boat.position.set(Math.sin(a) * 80, WATER_Y + 0.15 + Math.sin(t * 1.3) * 0.12, Math.cos(a) * 80);
    boat.rotation.y = a + Math.PI / 2 + Math.PI;
    boat.rotation.z = Math.sin(t * 1.1) * 0.05;
  });

  // pick: ogni luogo ha una scatola invisibile per il tocco/clic
  for (const p of places.values()) {
    const size = p.kind === 'council' ? [20, 14, 20] : p.kind === 'lab' ? [12, 10, 10] : p.kind === 'coworking' ? [14, 4, 10] : [10, 8, 8];
    const hit = new THREE.Mesh(new THREE.BoxGeometry(...size), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = size[1] / 2;
    hit.userData.pick = { type: 'place', id: p.id };
    p.root.add(hit);
    pickables.push(hit);
  }

  // ───── cielo, ora del giorno ─────
  const SKY = {
    day: { top: '#6fbdf0', bottom: '#e6f6ff', fog: '#d7eefa', hemi: 1.25, sun: 1.8, sunC: '#fff4e0', water: '#7fcbe8', stars: 0, lamps: 0.15, win: 0 },
    dusk: { top: '#6a73c9', bottom: '#ffc39b', fog: '#f3c9b0', hemi: 1.0, sun: 1.3, sunC: '#ffb07a', water: '#7fa6d8', stars: 0.3, lamps: 1.2, win: 0.7 },
    night: { top: '#0d1633', bottom: '#2b3a6b', fog: '#1e2a4d', hemi: 0.6, sun: 0.7, sunC: '#9bb4ff', water: '#2f4f86', stars: 1, lamps: 2.2, win: 1.4 },
  };
  let skyMode = 'auto';
  let skyMix = null;
  const tmpA = new THREE.Color(), tmpB = new THREE.Color();
  function currentSky() {
    if (skyMode !== 'auto') return SKY[skyMode];
    const h = Number(new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: 'numeric', hour12: false }).format(new Date())) +
      new Date().getMinutes() / 60;
    const blend = (a, b, k) => {
      const o = {};
      for (const key of Object.keys(a)) {
        if (typeof a[key] === 'number') o[key] = lerp(a[key], b[key], k);
        else o[key] = '#' + tmpA.set(a[key]).lerp(tmpB.set(b[key]), k).getHexString();
      }
      return o;
    };
    if (h < 6) return SKY.night;
    if (h < 7.5) return blend(SKY.night, SKY.dusk, smooth((h - 6) / 1.5));
    if (h < 9) return blend(SKY.dusk, SKY.day, smooth((h - 7.5) / 1.5));
    if (h < 17) return SKY.day;
    if (h < 18.5) return blend(SKY.day, SKY.dusk, smooth((h - 17) / 1.5));
    if (h < 20) return blend(SKY.dusk, SKY.night, smooth((h - 18.5) / 1.5));
    return SKY.night;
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
    water.material.color.set(s.water);
    sky.stars.material.opacity = s.stars;
    for (const b of lamps) b.material.emissiveIntensity = s.lamps;
    for (const p of places.values()) for (const w of p.windows || []) w.material.emissiveIntensity = s.win;
    const night = s.stars > 0.5;
    document.documentElement.dataset.sky = night ? 'night' : 'day';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', night ? '#16203a' : '#bfe3f2');
  }
  applySky();
  setInterval(applySky, 60_000);

  // ───── animazione per frame ─────
  const camPos = new THREE.Vector3();
  const wPos = new THREE.Vector3();
  const wN = new THREE.Vector3();
  let dropT = 0;
  function tick(dt, t, camera) {
    camera.getWorldPosition(camPos);
    const elev = camPos.y / Math.max(1, Math.hypot(camPos.x, camPos.z));
    for (const p of places.values()) {
      // pareti che coprono l'interno: diventano trasparenti
      for (const w of p.walls) {
        w.mesh.getWorldPosition(wPos);
        wN.copy(w.normal).applyQuaternion(p.root.quaternion);
        const facing = wN.dot(camPos.clone().sub(wPos)) > 0;
        const target = facing ? 0.12 : 1;
        w.opacity += (target - w.opacity) * Math.min(1, dt * 6);
        w.mesh.material.opacity = w.opacity;
        w.mesh.material.depthWrite = w.opacity > 0.9;
        w.mesh.castShadow = w.opacity > 0.5;
      }
      const dist = camPos.distanceTo(p.center);
      if (p.roof) {
        // il tetto si solleva quando c'è lavoro e sparisce se guardi da vicino
        const busy = p.busy > 0;
        const targetY = (p.roofBase ?? p.roof.position.y) + (busy && p.kind === 'office' ? 0.9 : 0);
        if (p.roofBase == null) p.roofBase = p.roof.position.y;
        p.roof.position.y += (targetY - p.roof.position.y) * Math.min(1, dt * 3);
        const fade = dist < (p.kind === 'lab' ? 36 : 26) || elev > 1.4 ? 0 : 1;
        const m = p.roof.userData.material;
        m.opacity += (fade - m.opacity) * Math.min(1, dt * 5);
        m.depthWrite = m.opacity > 0.9;
        p.roof.visible = m.opacity > 0.04;
        p.roof.traverse((o) => { if (o.isMesh) o.castShadow = m.opacity > 0.5; });
        p.roof.userData.chimney.visible = m.opacity > 0.5;
        if (busy && m.opacity > 0.5 && Math.random() < dt * 2.2 && !reducedMotion) {
          p.roof.userData.chimney.getWorldPosition(wPos);
          puffs.emit(wPos.clone().add(new THREE.Vector3(0, 0.8, 0)));
        }
      }
      if (p.kind === 'council') {
        const fade = dist < 34 || elev > 1.4 ? 0.1 : 1;
        for (const m of [p.domeMat, p.ringMat]) { m.opacity += (fade - m.opacity) * Math.min(1, dt * 5); m.depthWrite = m.opacity > 0.9; }
        p.dome.castShadow = p.domeMat.opacity > 0.5;
        const on = p.inSession;
        p.crystal.rotation.y += dt * (on ? 2.5 : 0.4);
        p.crystal.material.emissiveIntensity += ((on ? 1.4 : 0.15) - p.crystal.material.emissiveIntensity) * Math.min(1, dt * 3);
        p.crystal.position.y = p.floorY + 2.4 + Math.sin(t * 1.5) * 0.15;
        p.flag.rotation.y = Math.sin(t * 2) * 0.15;
      }
      // simboli sui tetti
      const pr = p.prop;
      if (pr) {
        const speed = p.busy > 0 ? 1.6 : 0.4;
        if (pr.userData.spin) pr.userData.spin.rotation[pr.userData.spinAxis || 'y'] += dt * speed;
        if (pr.userData.beam) pr.userData.beam.rotation.z = Math.sin(t * speed * 1.5) * 0.12;
        if (pr.userData.blink) pr.userData.blink.visible = Math.sin(t * 5) > 0;
        if (pr.userData.whale) {
          pr.userData.whale.position.y = 2.1 + Math.sin(t * 1.2) * 0.25;
          pr.userData.whale.rotation.y = Math.sin(t * 0.4) * 0.4;
          if (p.busy > 0 && Math.random() < dt * 6 && !reducedMotion) {
            pr.userData.whale.getWorldPosition(wPos);
            sparkles.emit(wPos.clone().add(new THREE.Vector3(0, 1.2, 0)), { material: dropMat, size: 0.3, ttl: 1.2, grow: 0, gravity: 6, v: new THREE.Vector3((Math.random() - 0.5) * 1.5, 4.5, (Math.random() - 0.5) * 1.5) });
          }
        }
        if (pr.userData.rings) {
          pr.userData.rings.forEach((rg, i) => { rg.rotation.z += dt * (0.3 + i * 0.25) * (p.busy > 0 ? 3 : 1); });
          pr.userData.star.rotation.y += dt * (p.busy > 0 ? 2 : 0.5);
          pr.userData.star.position.y = 3.2 + Math.sin(t * 1.5) * 0.3;
        }
        if (pr.position && p.kind === 'office') pr.position.y += Math.sin(t * 2 + p.angle) * 0.002;
      }
      for (const led of p.leds) led.visible = Math.sin(t * 7 + led.id * 1.7) > -0.3;
    }
    for (const fm of foam) fm.f.material.opacity = 0.35 + Math.sin(t * 1.2 + fm.base) * 0.15;
    for (const c of clouds) {
      c.c.position.x += c.v * dt;
      if (c.c.position.x > 150) c.c.position.x = -150;
    }
    dropT += dt;
    if (!reducedMotion) while (dropT > 0.06) { dropT -= 0.06; fountainDrops(); }
    for (const f of animated) f(t, dt);
    puffs.tick(dt);
    sparkles.tick(dt);
  }

  function setSky(mode) {
    skyMode = mode;
    applySky();
  }

  return { places, pickables, tick, setSky, puffs, sparkles, getSky: () => skyMix };
}
