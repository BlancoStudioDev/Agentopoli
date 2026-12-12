// Gli abitanti: omini giocattolo che camminano, si siedono, scrivono, festeggiano.
import { CSS2DObject } from '../vendor/addons/renderers/CSS2DRenderer.js';
import { THREE, mat, glow, box, cyl, sphere, capsule, torus, cone, at, deg, clamp, el, esc, reducedMotion, openaiMark } from './kit.js';

const _fp = new THREE.Vector3(), _pq = new THREE.Quaternion(), _up = new THREE.Vector3(0, 1, 0);

export const ACTIVITY = {
  terminal: ['💻', 'alla console di bordo'],
  tool: ['🧰', 'usa uno strumento'],
  delegate: ['👥', 'chiama un collega'],
  memory: ['🧠', "consulta l'archivio di bordo"],
  design: ['🎨', 'disegna'],
  edit: ['✏️', 'modifica un file'],
  search: ['🔍', 'cerca nei file'],
  web: ['🛰️', 'interroga la Terra (web)'],
  think: ['💭', 'sta pensando'],
  write: ['✍️', 'scrive la risposta'],
  ask: ['✋', 'chiama la base: ti aspetta'],
  read: ['📖', 'legge la richiesta'],
  error: ['⚠️', 'ha un problema'],
};

function accessory(kind, color) {
  const g = new THREE.Group();
  switch (kind) {
    case 'briefcase': {
      const b = box(0.36, 0.26, 0.12, mat('#6b3f2a'), 0.03);
      b.position.set(0, -0.32, 0.02);
      g.add(b);
      g.add(at(torus(0.07, 0.02, mat('#3b2318'), Math.PI), 0, -0.17, 0.02));
      g.userData.hand = 'right';
      break;
    }
    case 'magnifier': {
      const r = torus(0.13, 0.03, mat('#2d7f77'));
      r.position.set(0, -0.28, 0.1);
      g.add(r);
      g.userData.hand = 'right';
      break;
    }
    case 'book': {
      g.add(at(box(0.3, 0.38, 0.08, mat('#e07a7a'), 0.02), 0, -0.3, 0.08));
      g.userData.hand = 'left';
      break;
    }
    default:
      break;
  }
  return g;
}

function headwear(kind, color, hair) {
  const g = new THREE.Group();
  switch (kind) {
    case 'hardhat': {
      const h = sphere(0.34, mat('#f5c542'), 16, 8);
      h.scale.y = 0.7;
      h.position.y = 0.14;
      g.add(h);
      g.add(at(cyl(0.42, 0.42, 0.05, mat('#f5c542'), 18), 0, 0.12, 0.04));
      break;
    }
    case 'headset': {
      const band = torus(0.38, 0.035, mat('#2b3245'), Math.PI);
      band.position.y = 0.02;
      g.add(band);
      for (const x of [-0.38, 0.38]) g.add(at(sphere(0.1, mat('#2b3245'), 10, 8), x, -0.1, 0));
      const mic = cyl(0.015, 0.015, 0.28, mat('#2b3245'), 4);
      mic.rotation.x = deg(80);
      mic.position.set(-0.26, -0.12, 0.16);
      g.add(mic);
      break;
    }
    case 'beret': {
      const b = cyl(0.3, 0.33, 0.1, mat('#e35d5b'), 18);
      b.position.set(0.05, 0.27, 0);
      b.rotation.z = deg(-12);
      g.add(b);
      g.add(at(sphere(0.04, mat('#e35d5b'), 6, 4), 0.05, 0.34, 0));
      break;
    }
    case 'cap': {
      const c = sphere(0.32, mat(color), 16, 8);
      c.scale.y = 0.6;
      c.position.y = 0.14;
      g.add(c);
      const v = box(0.34, 0.03, 0.26, mat(color), 0.01);
      v.position.set(0, 0.12, 0.3);
      g.add(v);
      break;
    }
    case 'headband': {
      const b = torus(0.305, 0.045, mat(color));
      b.rotation.x = deg(90);
      b.position.y = 0.1;
      g.add(b);
      break;
    }
    case 'glasses': {
      for (const x of [-0.095, 0.095]) {
        const r = torus(0.062, 0.015, mat('#2b3245'));
        r.position.set(x, 0.0, 0.255);
        g.add(r);
      }
      g.add(at(box(0.07, 0.015, 0.015, mat('#2b3245')), 0, 0.0, 0.265));
      break;
    }
    case 'crown': {
      const c = cyl(0.22, 0.24, 0.14, mat('#f0c95a'), 8);
      c.position.y = 0.33;
      g.add(c);
      for (let i = 0; i < 5; i++) {
        const s = cone(0.05, 0.14, mat('#f0c95a'), 4);
        s.position.set(Math.cos(i * 1.256) * 0.2, 0.46, Math.sin(i * 1.256) * 0.2);
        g.add(s);
      }
      break;
    }
    case 'sparkle': {
      const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.13, 0), glow('#cbbcff', 0.9));
      s.scale.y = 1.6;
      s.position.y = 0.62;
      g.add(s);
      g.userData.float = s;
      break;
    }
    case 'openai': {   // agenti OpenAI (Codex, GPT-6.2 Sol): il simbolo di ChatGPT che fluttua sopra la testa
      const s = openaiMark(0.3);   // ~45% del diametro del casco
      s.position.y = 0.86;
      g.add(s);
      g.userData.float = s;
      g.userData.floatY = 0.86;   // più in alto degli altri: il nodo è largo e non deve coprire la testa
      g.userData.floatFace = true;  // guarda la camera (vedi update)
      break;
    }
    case 'whale': {
      const w = sphere(0.2, mat('#4d7cf3'), 12, 8);
      w.scale.set(1.5, 0.8, 1);
      w.position.y = 0.36;
      g.add(w);
      const t = cone(0.1, 0.18, mat('#4d7cf3'), 4);
      t.rotation.z = deg(90);
      t.position.set(-0.34, 0.42, 0);
      g.add(t);
      break;
    }
    case 'antenna': {
      g.add(at(cyl(0.015, 0.015, 0.3, mat('#5d6470'), 4), 0.16, 0.42, 0));
      g.add(at(sphere(0.05, glow(color, 0.8), 8, 6), 0.16, 0.58, 0));
      break;
    }
    case 'goggles': {
      const band = torus(0.31, 0.03, mat('#46516b'));
      band.rotation.x = Math.PI / 2;
      band.position.y = 0.12;
      g.add(band);
      for (const x of [-0.11, 0.11]) g.add(at(cyl(0.08, 0.08, 0.06, glow('#9fe6ff', 0.4), 12), x, 0.14, 0.27).rotateX(Math.PI / 2));
      break;
    }
    default:
      break;
  }
  return g;
}

let PID = 0;

export class Person {
  static helmetGeo = new THREE.SphereGeometry(0.4, 20, 16);
  static helmetMat = new THREE.MeshToonMaterial({ color: '#d9efff', transparent: true, opacity: 0.3, depthWrite: false });
  static shineGeo = new THREE.SphereGeometry(0.06, 8, 6);
  static shineMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.4, depthWrite: false });

  constructor(opts) {
    this.id = opts.id || `p${++PID}`;
    this.name = opts.name || '';
    this.role = opts.role || '';
    this.home = opts.home || null;      // id del luogo di casa
    this.kind = opts.kind || 'resident'; // resident | worker | helper | member
    this.speed = opts.speed || 3.0;
    this.scale = opts.scale || 1;
    this.task = null;
    this.state = 'idle';
    this.path = [];
    this.pause = Math.random() * 2;
    this.slot = null;
    this.mode = 'stand'; // stand | walk | sit | lie
    this.t0 = Math.random() * 10;
    this.anim = 'idle';
    this.facing = 0;

    const g = new THREE.Group();
    this.group = g;
    const shirt = opts.shirt || '#5b8def';   // colore del reparto
    const skin = opts.skin || '#f2c9a0';
    const hair = opts.hair || '#3b2a20';
    // tuta: bianca per la base Claude, tinta chiara del colore per le stazioni (coat)
    const suitCol = opts.coat ? '#' + new THREE.Color(shirt).lerp(new THREE.Color('#ffffff'), 0.72).getHexString() : '#f4f3ef';
    const suit = mat(suitCol);
    const trim = mat(shirt);
    const dark = mat('#3a3f4b');

    // gambe con stivali
    // gambe con il ginocchio: da seduti la coscia va avanti e lo stinco scende
    this.legs = [];
    this.knees = [];
    for (const x of [-0.12, 0.12]) {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.48, 0);
      const thigh = capsule(0.105, 0.1, suit);
      thigh.position.y = -0.11;
      pivot.add(thigh);
      const knee = new THREE.Group();
      knee.position.y = -0.24;
      pivot.add(knee);
      knee.add(sphere(0.112, trim, 10, 8));
      const shin = capsule(0.1, 0.1, suit);
      shin.position.y = -0.1;
      knee.add(shin);
      const boot = box(0.2, 0.14, 0.28, dark, 0.05);
      boot.position.set(0, -0.2, 0.04);
      knee.add(boot);
      g.add(pivot);
      this.legs.push(pivot);
      this.knees.push(knee);
    }
    // busto
    this.torso = new THREE.Group();
    this.torso.position.y = 0.48;
    g.add(this.torso);
    const body = capsule(0.28, 0.3, suit);
    body.position.y = 0.32;
    this.torso.add(body);
    this.torso.add(at(box(0.6, 0.08, 0.5, dark, 0.03), 0, 0.12, 0));            // cintura
    const chest = box(0.26, 0.18, 0.06, trim, 0.03);                            // pannello sul petto
    chest.position.set(0, 0.42, 0.27);
    this.torso.add(chest);
    this.chestLight = sphere(0.035, glow('#6bff9a', 1.2), 8, 6);
    this.chestLight.position.set(0.07, 0.44, 0.31);
    this.torso.add(this.chestLight);
    if (opts.tie) this.torso.add(at(box(0.06, 0.16, 0.03, mat(opts.tie)), -0.06, 0.42, 0.31));
    // zaino del supporto vitale
    const pack = box(0.46, 0.52, 0.22, suit, 0.07);
    pack.position.set(0, 0.42, -0.31);
    this.torso.add(pack);
    this.torso.add(at(box(0.48, 0.1, 0.23, trim, 0.02), 0, 0.5, -0.31));
    for (const x of [-0.12, 0.12]) this.torso.add(at(cyl(0.05, 0.05, 0.12, dark, 6), x, 0.73, -0.33));
    // braccia con guanti colorati
    this.arms = [];
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.35, 0.55, 0);
      const arm = capsule(0.085, 0.24, suit);
      arm.position.y = -0.19;
      pivot.add(arm);
      const hand = sphere(0.095, trim, 8, 6);
      hand.position.y = -0.39;
      pivot.add(hand);
      this.torso.add(pivot);
      this.arms.push(pivot);
    }
    // testa dentro il casco
    this.head = new THREE.Group();
    this.head.position.y = 0.98;
    this.torso.add(this.head);
    this.head.add(sphere(0.27, mat(skin), 18, 14));
    const hairCap = this.hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.285, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.52), mat(hair));
    hairCap.rotation.x = deg(-18);
    this.head.add(hairCap);
    for (const x of [-0.09, 0.09]) {
      this.head.add(at(sphere(0.034, mat('#1d2438'), 8, 6), x, 0.0, 0.25));
      this.head.add(at(sphere(0.045, mat('#ffb3b3'), 8, 6), x * 1.8, -0.07, 0.21));
    }
    this.mouth = box(0.07, 0.02, 0.02, mat('#7a3b3b'));
    this.mouth.position.set(0, -0.09, 0.26);
    this.head.add(this.mouth);
    if (opts.accessory === 'glasses' || opts.glasses) this.head.add(headwear('glasses'));
    const collar = torus(0.25, 0.06, trim);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = -0.3;
    this.head.add(collar);
    const helmet = new THREE.Mesh(this.constructor.helmetGeo, this.constructor.helmetMat);
    helmet.position.y = 0.02;
    helmet.renderOrder = 2;
    this.head.add(helmet);
    const shine = new THREE.Mesh(this.constructor.shineGeo, this.constructor.shineMat);
    shine.position.set(-0.19, 0.22, 0.29);
    shine.scale.set(0.7, 1.3, 0.3);
    shine.rotation.z = 0.5;
    shine.renderOrder = 3;
    this.head.add(shine);
    // segni del mestiere sopra il casco
    const hw = headwear(opts.accessory === 'glasses' ? 'none' : opts.accessory, opts.accent || shirt, hair);
    hw.position.y = 0.12;
    hw.scale.setScalar(1.12);
    this.head.add(hw);
    this.float = hw.userData.float;
    this.floatY = hw.userData.floatY ?? 0.62;
    this.floatSpin = hw.userData.floatSpin ?? 2;
    this.floatFace = !!hw.userData.floatFace;
    const acc = accessory(opts.accessory, opts.accent);
    if (acc.children.length) (acc.userData.hand === 'left' ? this.arms[0] : this.arms[1]).add(acc);

    // anello di selezione
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.6, 24), new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9 }));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.04;
    this.ring.visible = false;
    g.add(this.ring);
    // area di tocco più grande dell'omino
    const hit = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.65, 2.1, 8), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.y = 0.95;
    hit.userData.pick = { type: 'person', id: this.id };
    g.add(hit);
    this.hit = hit;

    // etichette
    this.tagEl = el('div', 'lbl tag far', '');
    this.tagEl.dataset.person = '1';
    this.tag = new CSS2DObject(this.tagEl);
    this.tag.center.set(0.5, 1);
    this.tag.position.y = 2.2;
    g.add(this.tag);
    this.bubbleEl = el('div', 'lbl bubble', '');
    this.bubbleEl.dataset.person = '1';
    this.bubble = new CSS2DObject(this.bubbleEl);
    this.bubble.center.set(0.5, 1);
    this.bubble.position.y = 2.62;
    this.bubble.visible = false;
    g.add(this.bubble);
    this.setTag(opts.tag ?? esc(this.name));

    g.scale.setScalar(this.scale);
    this.groundY = 0;
  }

  setTag(html) {
    if (this._tag === html) return;
    this._tag = html;
    this.tagEl.innerHTML = html;
    this.tag.visible = !!html;
  }

  say(html, cls = '') {
    const key = html + '|' + cls;
    if (this._say === key) return;
    this._say = key;
    if (!html) { this.bubble.visible = false; return; }
    this.bubbleEl.className = 'lbl bubble ' + cls;
    this.bubbleEl.innerHTML = html;
    this.bubble.visible = true;
  }

  select(on) {
    this.ring.visible = on;
    this.tagEl.dataset.sel = on ? '1' : '';
    this.bubbleEl.dataset.sel = on ? '1' : '';
  }

  get position() { return this.group.position; }

  walkTo(points, then) {
    this.standUp();
    this.path = points.map((p) => p.clone());
    this.onArrive = then || null;
    this.mode = 'walk';
    this.anim = 'walk';
  }

  // a letto: il gruppo si sdraia sulla schiena (prima si gira verso il cuscino, poi si stende), nome e fumetto sopra la pancia
  lieAt(slot) {
    this.path = [];
    this.onArrive = null;
    this.mode = 'lie';
    this.anim = 'sleep';
    this.group.position.copy(slot.world);
    this.facing = slot.facingW;
    this.group.rotation.order = 'YXZ';
    this.group.rotation.set(-Math.PI / 2, this.facing, 0);
    this.tag.position.set(0, 0.75, 1.0);
    this.bubble.position.set(0, 0.95, 1.35);
  }

  standUp() {
    if (this.mode !== 'lie') return;
    this.mode = 'stand';
    this.anim = 'idle';
    this.group.rotation.set(0, this.facing, 0);
    this.tag.position.set(0, 2.2, 0);
    this.bubble.position.set(0, 2.62, 0);
  }

  sitAt(slot) {
    this.standUp();
    this.mode = slot.sit ? 'sit' : 'stand';
    this.group.position.copy(slot.world);
    this.facing = slot.facingW;
    this.group.rotation.y = this.facing;
  }

  update(dt, t, camera = null) {
    const g = this.group;
    // movimento
    if (this.mode === 'walk' && this.path.length) {
      const target = this.path[0];
      const d = new THREE.Vector3(target.x - g.position.x, 0, target.z - g.position.z);
      const dist = d.length();
      const dy = target.y - g.position.y;
      const step = this.speed * dt * (this.hurry ? 1.8 : 1);
      if (dist < Math.max(0.05, step)) {
        g.position.copy(target);
        this.path.shift();
        if (!this.path.length) {
          this.mode = 'stand';
          this.anim = 'idle';
          const cb = this.onArrive;
          this.onArrive = null;
          if (cb) cb();
        }
      } else {
        d.normalize();
        g.position.x += d.x * step;
        g.position.z += d.z * step;
        g.position.y += dy * Math.min(1, step / Math.max(dist, 0.001));
        const want = Math.atan2(d.x, d.z);
        let diff = want - this.facing;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.facing += diff * Math.min(1, dt * 10);
        g.rotation.y = this.facing;
      }
    }

    // pose
    const tt = t + this.t0;
    const [la, ra] = this.arms;
    const [ll, rl] = this.legs;
    const [lk, rk] = this.knees;
    let bob = 0;
    const swing = reducedMotion ? 0 : 1;
    ll.position.y = 0.48; rl.position.y = 0.48;
    lk.rotation.x = 0; rk.rotation.x = 0;
    if (this.mode === 'walk') {
      // bassa gravità: passi lenti e saltellanti
      const s = Math.sin(tt * 6.5) * 0.5 * swing;
      ll.rotation.x = s; rl.rotation.x = -s;
      lk.rotation.x = Math.max(0, s) * 0.9 + 0.1; rk.rotation.x = Math.max(0, -s) * 0.9 + 0.1;
      la.rotation.set(-s * 0.7, 0, -0.25); ra.rotation.set(s * 0.7, 0, 0.25);
      bob = Math.abs(Math.sin(tt * 6.5)) * 0.2 * swing;
      this.torso.position.y = 0.48 + bob;
      ll.position.y = 0.48 + bob; rl.position.y = 0.48 + bob;
      this.head.rotation.set(0, 0, 0);
    } else if (this.mode === 'sit') {
      // bacino appoggiato sulla seduta (alta 0.55 nel posto), cosce avanti, stinchi giù
      ll.rotation.x = -1.5; rl.rotation.x = -1.5;
      lk.rotation.x = 1.45 + Math.sin(tt * 1.3) * 0.08 * swing; rk.rotation.x = 1.45 - Math.sin(tt * 1.3) * 0.08 * swing;
      this.torso.position.y = 0.6;
      ll.position.y = 0.6; rl.position.y = 0.6;
      this.poseWork(tt, swing);
    } else {
      ll.rotation.x = 0; rl.rotation.x = 0;
      this.torso.position.y = 0.48;
      this.poseStand(tt, swing);
    }
    if (this.chestLight) this.chestLight.visible = this.anim === 'idle' || Math.sin(tt * 8) > -0.2;
    if (this.float) {
      this.float.position.y = this.floatY + Math.sin(tt * 3) * 0.06 * swing;
      if (this.floatFace && camera) {
        // il nodo di ChatGPT guarda la camera e oscilla di ±22° ogni 7 s: non finisce mai di taglio
        this.float.getWorldPosition(_fp);
        const yaw = Math.atan2(camera.position.x - _fp.x, camera.position.z - _fp.z) + deg(22) * Math.sin(t * (Math.PI * 2 / 7));
        this.float.parent.getWorldQuaternion(_pq);
        this.float.quaternion.setFromAxisAngle(_up, yaw).premultiply(_pq.invert());
      } else {
        this.float.rotation.y = tt * this.floatSpin;
      }
    }
    if (this.levitating) this.torso.position.y += 0.05 * Math.sin(tt * 4);
  }

  poseWork(tt, swing) {
    const [la, ra] = this.arms;
    const a = this.anim;
    this.head.rotation.set(0, 0, 0);
    if (a === 'type') {
      la.rotation.set(-1.2 + Math.sin(tt * 18) * 0.12 * swing, 0, 0.1);
      ra.rotation.set(-1.2 + Math.cos(tt * 16) * 0.12 * swing, 0, -0.1);
      this.head.rotation.x = 0.12 + Math.sin(tt * 2) * 0.03 * swing;
    } else if (a === 'think') {
      la.rotation.set(-0.3, 0, 0.1);
      ra.rotation.set(-2.3, 0, 0.55);
      this.head.rotation.set(-0.15, Math.sin(tt * 0.7) * 0.25 * swing, 0.12);
    } else if (a === 'ask') {
      la.rotation.set(-0.2, 0, 0.1);
      ra.rotation.set(-2.9, 0, -0.3 + Math.sin(tt * 8) * 0.35 * swing);
      this.head.rotation.set(-0.1, 0, Math.sin(tt * 4) * 0.1 * swing);
    } else if (a === 'chat') {
      la.rotation.set(-0.5 + Math.sin(tt * 3) * 0.3 * swing, 0, 0.2);
      ra.rotation.set(-0.4, 0, -0.1);
      this.head.rotation.y = Math.sin(tt * 1.3) * 0.4 * swing;
    } else {
      la.rotation.set(-0.3, 0, 0.1);
      ra.rotation.set(-0.3, 0, -0.1);
    }
  }

  poseStand(tt, swing) {
    const [la, ra] = this.arms;
    const a = this.anim;
    this.head.rotation.set(0, 0, 0);
    if (a === 'celebrate') {
      const j = Math.abs(Math.sin(tt * 7)) * 0.45 * swing;
      this.torso.position.y = 0.48 + j;
      this.legs.forEach((l) => { l.position.y = 0.48 + j; });
      this.knees.forEach((k) => { k.rotation.x = j * 0.9; });
      la.rotation.set(0, 0, -2.6 - Math.sin(tt * 14) * 0.2 * swing);
      ra.rotation.set(0, 0, 2.6 + Math.sin(tt * 14) * 0.2 * swing);
      return;
    }
    if (a === 'ask') {
      la.rotation.set(0, 0, -0.1);
      ra.rotation.set(0, 0, 2.7 + Math.sin(tt * 8) * 0.3 * swing);
      this.head.rotation.z = Math.sin(tt * 4) * 0.08 * swing;
      return;
    }
    if (a === 'sad') {
      la.rotation.set(0, 0, -0.08);
      ra.rotation.set(0, 0, 0.08);
      this.head.rotation.x = 0.35;
      return;
    }
    if (a === 'type') {
      // al bancone in piedi
      la.rotation.set(-1.1 + Math.sin(tt * 18) * 0.12 * swing, 0, 0.1);
      ra.rotation.set(-1.1 + Math.cos(tt * 16) * 0.12 * swing, 0, -0.1);
      this.head.rotation.x = 0.15;
      return;
    }
    if (a === 'think') {
      la.rotation.set(-0.2, 0, 0.1);
      ra.rotation.set(-2.3, 0, 0.55);
      this.head.rotation.set(-0.15, Math.sin(tt * 0.7) * 0.3 * swing, 0.1);
      return;
    }
    if (a === 'sleep') {
      // dorme: braccia lungo il corpo, respiro lento, testa un po' di lato
      const sl = Math.sin(tt * 0.9) * 0.03 * swing;
      this.torso.position.y = 0.48 + sl;
      la.rotation.set(0, 0, -0.12);
      ra.rotation.set(0, 0, 0.12);
      this.head.rotation.set(0, 0, 0.3);
      return;
    }
    // respiro tranquillo, ogni tanto si guarda intorno
    const br = Math.sin(tt * 2) * 0.02 * swing;
    this.torso.position.y = 0.48 + br;
    la.rotation.set(0, 0, -0.08 - br);
    ra.rotation.set(0, 0, 0.08 + br);
    this.head.rotation.y = Math.sin(tt * 0.5) * 0.5 * swing;
  }

  dispose() {
    this.tag.element.remove();
    this.bubble.element.remove();
    this.group.removeFromParent();
    // geometrie e materiali creati solo per questo omino (le altre sono condivise in cache)
    for (const m of [this.ring, this.hit, this.hairCap]) { m.geometry.dispose(); if (m !== this.hairCap) m.material.dispose(); }
  }
}

export function activityBubble(task, authed) {
  const st = task.state;
  const kind = (task.activity && task.activity.kind) || 'think';
  if (st === 'waiting') return { html: `✋ ${authed && task.activity?.text ? esc(task.activity.text) : 'ti sta aspettando'}`, cls: 'ask', icon: '✋' };
  if (st === 'queued') return { html: '⏳ in coda', cls: 'dim', icon: '⏳' };
  if (st === 'done') return { html: '✅ Fatto!', cls: 'done', icon: '✅' };
  if (st === 'failed') return { html: '❌ Qualcosa non va', cls: 'failed', icon: '❌' };
  if (st === 'stopped') return { html: '⏹️ Interrotto', cls: 'failed', icon: '⏹️' };
  const [icon, verb] = ACTIVITY[kind] || ACTIVITY.think;
  const text = authed && task.activity?.text ? task.activity.text : verb;
  return { html: `${icon} ${esc(text)}`, cls: kind === 'think' ? 'dim' : '', icon };
}

export function animFor(task) {
  if (!task) return 'idle';
  if (task.state === 'waiting') return 'ask';
  if (task.state === 'done') return 'celebrate';
  if (task.state === 'failed' || task.state === 'stopped') return 'sad';
  const k = task.activity?.kind;
  if (k === 'think' || k === 'read') return 'think';
  if (k === 'delegate' || k === 'memory') return 'chat';
  return 'type';
}
