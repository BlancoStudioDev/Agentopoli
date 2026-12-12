// Agentopoli: regia del villaggio. Riceve lo stato live dal server e muove gli abitanti.
import { OrbitControls } from '../vendor/addons/controls/OrbitControls.js';
import { CSS2DRenderer } from '../vendor/addons/renderers/CSS2DRenderer.js';
import { THREE, polar, deg, hashStr, rng, clamp, lerp, smooth, el, esc, reducedMotion } from './kit.js';
import { buildWorld, PLAZA_R, RING_R, MAIN_R } from './world.js';
import { Person, activityBubble, animFor, ACTIVITY } from './people.js';
import { now, milanHour, sunElevation } from './clock.js';

const $ = (s) => document.querySelector(s);
const NAMES = ['Ada', 'Bea', 'Carlo', 'Dario', 'Elsa', 'Furio', 'Gaia', 'Ivo', 'Luca', 'Mara', 'Nina', 'Olga', 'Pino', 'Rosa', 'Teo', 'Ugo', 'Vera', 'Zeno', 'Irene', 'Sara', 'Leo', 'Marta', 'Enzo', 'Lia'];
const HAIR = ['#3b2a20', '#6b4226', '#1f1f1f', '#c47a2c', '#8a3b2a', '#d8b26e', '#4a4a4a'];
const SKIN = ['#f2c9a0', '#e8b38a', '#d9a27a', '#c88a62', '#f5d0b0', '#a8714e'];
const STATE_LABEL = { working: 'Al lavoro', waiting: 'Ti aspetta', queued: 'In coda', done: 'Finito', failed: 'Errore', stopped: 'Interrotto' };
const ACTIVE = new Set(['working', 'waiting', 'queued']);

const app = {
  cfg: null, state: null, authed: false, world: null, places: null,
  actors: new Map(),   // taskId -> { person, place, slot, helpers, task, phase, until }
  people: new Map(),   // personId -> Person
  residents: new Map(),// placeId -> Person (residente fisso)
  members: new Map(),  // memberId -> Person (Gran Consiglio)
  crew: new Map(),     // crewId -> Person (equipaggio su chiamata, siede anche nei consigli minori)
  selected: null,      // {type:'place'|'person', id}
  first: true,
};

// ───────────────────────── avvio ─────────────────────────

async function boot() {
  const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 760;
  const quality = { shadow: coarse ? 1024 : 2048, dpr: Math.min(devicePixelRatio || 1, coarse ? 1.75 : 2) };
  const [cfg, me] = await Promise.all([
    fetch('api/config').then((r) => r.json()),
    fetch('api/me').then((r) => r.json()).catch(() => ({ authed: false })),
  ]);
  app.cfg = cfg;
  app.authed = !!me.authed;
  setLoginButton();
  if (app.authed) loadLimits();

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(quality.dpr);
  renderer.setSize(innerWidth, innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('#scene').appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  labels.setSize(innerWidth, innerHeight);
  Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
  $('#scene').appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.5, 1500);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 8;
  controls.maxDistance = 330;
  controls.maxPolarAngle = deg(80);
  controls.screenSpacePanning = false;
  controls.autoRotateSpeed = 0.5;

  const world = buildWorld(scene, cfg, quality);
  app.world = world;
  app.places = world.places;
  app.scene = scene;
  app.camera = camera;
  app.controls = controls;
  app.renderer = renderer;

  spawnResidents();
  assignBeds();
  home(false);

  // ── interazione ──
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; stopTour(); });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const targets = [...world.pickables, ...[...app.people.values()].map((p) => p.hit)];
    const hits = ray.intersectObjects(targets, false);
    if (!hits.length) return select(null);
    // le scatole degli edifici contengono chi ci lavora: se il raggio tocca anche un astronauta, vince lui
    const hit = hits.find((h) => h.object.userData.pick?.type === 'person') || hits[0];
    select(hit.object.userData.pick, true);
  });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse') return;
    ndc.set((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const targets = [...world.pickables, ...[...app.people.values()].map((p) => p.hit)];
    renderer.domElement.style.cursor = ray.intersectObjects(targets, false).length ? 'pointer' : 'grab';
  });

  const fit = () => {
    camera.aspect = innerWidth / innerHeight;
    // su schermi larghi il pannello a destra copre una fetta: spostiamo il centro della vista a sinistra
    const panel = innerWidth >= 768 && !$('#panel').classList.contains('collapsed') ? $('#panel').offsetWidth + 16 : 0;
    if (panel) camera.setViewOffset(innerWidth, innerHeight, panel / 2, 0, innerWidth, innerHeight);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
    labels.setSize(innerWidth, innerHeight);
  };
  app.fit = fit;
  addEventListener('resize', fit);
  fit();

  wireUi();
  if (new URLSearchParams(location.search).has('demo')) startDemo(); else connect();
  const fromHash = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    if (app.places.has(id)) select({ type: 'place', id }, true);
  };
  addEventListener('hashchange', fromHash);
  setTimeout(fromHash, 400);

  // ── ciclo ──
  const clock = new THREE.Clock();
  let idle = 0, edgeT = 1;
  controls.addEventListener('start', () => { idle = 0; });
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1);
    const t = clock.elapsedTime;
    idle += dt;
    if (app.fly) stepFly(dt);
    followSelected(dt);
    controls.update();
    world.tick(dt, t, camera);
    for (const p of app.people.values()) p.update(dt, t, camera);
    directorTick(dt, t);
    const far = camera.position.distanceTo(controls.target) > 85;
    app.far = far;
    document.body.classList.toggle('hide-far', far);
    renderer.render(scene, camera);
    labels.render(scene, camera);
    declutter(labels.domElement);
    edgeT += dt;
    if (edgeT > 1.2) { edgeT = 0; sampleEdge(renderer); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  setTimeout(() => {
    const l = $('#loading');
    l.classList.add('gone');
    setTimeout(() => l.remove(), 450);   // via dal DOM: Safari non deve più prenderne il colore per le sue barre
  }, 300);
}

// ── barre del browser (telefono): stesso colore della scena in alto e del foglio in basso ──
// Safari 26 prende il colore delle sue barre dalle strisce .edge, e lo ricontrolla solo quando un elemento
// cambia davvero: per questo, quando il colore cambia, le strisce vengono rimpiazzate con copie nuove.
const touchUi = matchMedia('(hover: none) and (pointer: coarse)');
const edge = { px: null, top: '', sky: '' };
function sampleEdge(renderer) {
  if (!touchUi.matches) return;
  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (!w || !h) return;
  if (!edge.px || edge.px.length !== w * 4) edge.px = new Uint8Array(w * 4);
  gl.readPixels(0, h - 2, w, 1, gl.RGBA, gl.UNSIGNED_BYTE, edge.px);   // seconda riga dall'alto, subito dopo il render
  let r = 0, g = 0, b = 0;
  for (let i = 0; i < w * 4; i += 4) { r += edge.px[i]; g += edge.px[i + 1]; b += edge.px[i + 2]; }
  const hex = '#' + [r, g, b].map((v) => Math.round(v / w).toString(16).padStart(2, '0')).join('');
  const sky = document.documentElement.dataset.sky || '';
  if (sky === edge.sky && edge.top && colorGap(hex, edge.top) < 10) return;
  edge.top = hex;
  edge.sky = sky;
  document.documentElement.style.setProperty('--bar-top', hex);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', hex);
  for (const e of document.querySelectorAll('.edge')) e.replaceWith(e.cloneNode());
}
function colorGap(a, b) {
  let d = 0;
  for (let i = 1; i < 7; i += 2) d = Math.max(d, Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)));
  return d;
}

// ───────────────────────── camera ─────────────────────────

// l'astronauta selezionato resta inquadrato mentre cammina: bersaglio e camera si spostano insieme,
// così la distanza e l'angolo scelti restano quelli (si può sempre ruotare e zoomare)
function followSelected(dt) {
  if (app.fly || app.selected?.type !== 'person') return;
  const p = app.people.get(app.selected.id);
  if (!p) return;
  const want = p.position.clone();
  want.y += p.mode === 'lie' ? 0.6 : 1;
  const d = want.sub(app.controls.target);
  if (d.lengthSq() < 1e-6) return;
  d.multiplyScalar(Math.min(1, dt * 4));
  app.controls.target.add(d);
  app.camera.position.add(d);
}

function overview() {
  const aspect = innerWidth / innerHeight;
  if (aspect < 0.8) return { target: new THREE.Vector3(0, 0, -4), pos: new THREE.Vector3(0, 215, 112) }; // telefono in verticale
  const d = clamp(218 / Math.min(aspect, 1.7), 148, 258);
  return { target: new THREE.Vector3(0, 0, -4), pos: new THREE.Vector3(0, d * 0.52, d * 0.84) };
}

function home(animate = true) {
  const o = overview();
  if (animate) flyTo(o.target, o.pos);
  else { app.camera.position.copy(o.pos); app.controls.target.copy(o.target); }
}

function flyTo(target, pos) {
  app.fly = { t: 0, fromT: app.controls.target.clone(), fromP: app.camera.position.clone(), toT: target.clone(), toP: pos.clone(), dur: reducedMotion ? 0.01 : 1.1 };
}

function stepFly(dt) {
  const f = app.fly;
  f.t += dt / f.dur;
  const k = smooth(clamp(f.t, 0, 1));
  app.controls.target.lerpVectors(f.fromT, f.toT, k);
  app.camera.position.lerpVectors(f.fromP, f.toP, k);
  if (f.t >= 1) app.fly = null;
}

function focusOn(point, dist = 22) {
  const dir = app.camera.position.clone().sub(app.controls.target).setY(0).normalize();
  if (!isFinite(dir.x)) dir.set(0, 0, 1);
  const pos = point.clone().add(dir.multiplyScalar(dist * 0.8)).add(new THREE.Vector3(0, dist * 0.6, 0));
  flyTo(point.clone().setY(point.y + 1), pos);
}

// inquadra un edificio dal davanti (dal lato aperto), leggermente dall'alto
function focusPlace(pl) {
  const dist = pl.kind === 'council' ? 30 : pl.kind === 'lab' ? 28 : pl.kind === 'coworking' ? 20 : pl.kind === 'bubble' ? 17 : pl.kind === 'dorm' ? 30 : 19;
  const front = pl.kind === 'coworking' ? new THREE.Vector3(0, 0, 1)
    : pl.foot ? pl.foot.clone().sub(pl.center).setY(0).normalize()
      : pl.center.clone().setY(0).negate().normalize();
  const target = pl.center.clone().add(new THREE.Vector3(0, pl.kind === 'lab' ? 3 : 1.5, 0));
  const up = pl.kind === 'lab' ? 0.34 : 0.62;
  const pos = target.clone().addScaledVector(front, dist * 0.85).add(new THREE.Vector3(0, dist * up, 0));
  flyTo(target, pos);
}

function stopTour() {
  if (app.controls.autoRotate) {
    app.controls.autoRotate = false;
    $('#btn-tour').setAttribute('aria-pressed', 'false');
  }
}

// ───────────────────────── abitanti ─────────────────────────

function lookFor(office) {
  const a = office.agent || {};
  return { shirt: office.color, accent: office.roof, skin: a.skin, hair: a.hair, accessory: a.accessory };
}

function addPerson(p) {
  app.scene.add(p.group);
  app.people.set(p.id, p);
  return p;
}

function spawnResidents() {
  const r = rng(5);
  for (const o of app.cfg.offices) {
    const place = app.places.get(o.id);
    const p = addPerson(new Person({ id: `res-${o.id}`, name: o.agent.name, role: o.agent.role, home: o.id, kind: 'resident', ...lookFor(o), tie: o.id === 'legale' ? '#5b4a91' : null }));
    p.group.position.copy(place.doorW).add(new THREE.Vector3((r() - 0.5) * 3, 0, (r() - 0.5) * 3));
    app.residents.set(o.id, p);
  }
  const cw = app.places.get('coworking');
  const claudio = addPerson(new Person({ id: 'res-coworking', name: 'Claudio', role: 'Generalista', home: 'coworking', shirt: '#e0875a', accent: '#b8613a', accessory: 'glasses', hair: '#3b2a20' }));
  claudio.group.position.copy(cw.doorW);
  app.residents.set('coworking', claudio);

  const crewIds = new Set((app.cfg.crew?.members || []).map((c) => c.id));
  for (const m of app.cfg.council.members) {
    if (crewIds.has(m.id)) continue;   // siede nel Gran Consiglio ma è anche dell'equipaggio (GLM 5.3): un solo astronauta
    // abita nella stazione del suo provider (Gemini ad Antigravity, GPT a OpenAI); Claude al Consiglio
    const island = app.cfg.providers[m.provider]?.island;
    const homeId = island && island !== 'claude' && app.places.has(island) ? island : 'consiglio';
    const place = app.places.get(homeId);
    const p = addPerson(new Person({
      id: `mem-${m.id}`, name: m.name, role: m.seat, home: homeId, kind: 'member',
      shirt: m.color, accent: m.color, accessory: m.accessory, coat: m.provider !== 'claudeAgent', hair: HAIR[hashStr(m.id) % HAIR.length],
    }));
    p.member = m;
    p.group.position.copy(place.doorW);
    app.members.set(m.id, p);
    if (homeId !== 'consiglio' && !app.residents.has(homeId)) app.residents.set(homeId, p);
  }

  // equipaggio su chiamata: aspetta sulle panchine della sua stazione, non gironzola
  const station = app.places.get(app.cfg.crew?.station);
  for (const m of app.cfg.crew?.members || []) {
    const h = hashStr(m.id);
    const p = addPerson(new Person({
      id: `crew-${m.id}`, name: m.name, role: m.role, home: station?.id || 'opencode', kind: 'crew',
      shirt: m.color, accent: m.color, accessory: m.accessory, coat: true,
      hair: HAIR[h % HAIR.length], skin: SKIN[(h >> 3) % SKIN.length],
    }));
    p.crew = m;
    // panchina per chi è su chiamata, scrivania della bottega per gli apprendisti; Qwen 3.8 Max gira libero
    p.bench = station?.bench?.find((b) => b.crew === m.id) || null;
    if (p.bench) { p.sitAt(p.bench); p.onBench = true; } else if (station) p.group.position.copy(station.doorW);
    p.pause = Math.random() * 8;
    app.crew.set(m.id, p);
    if (app.cfg.council.members.some((x) => x.id === m.id)) { p.member = app.cfg.council.members.find((x) => x.id === m.id); app.members.set(m.id, p); }
  }
}

function crewOf(id) { return (app.cfg.crew?.members || []).find((m) => m.id === id) || null; }
function chamberOf(id) { return (app.cfg.council.minor || []).find((c) => (c.members || []).includes(id)) || null; }

function makeWorker(task, place) {
  const h = hashStr(task.id);
  const r = rng(h);
  const name = NAMES[h % NAMES.length];
  const prov = app.cfg.providers[task.provider] || {};
  const spec = app.cfg.offices.find((o) => o.id === task.specialty);
  let opts;
  const cm = crewOf(task.crew);
  if (cm) {
    opts = { shirt: cm.color, accent: cm.color, coat: true, accessory: cm.accessory };
  } else if (place.kind === 'lab') {
    opts = { shirt: prov.color || place.color, accent: place.color, coat: true, accessory: spec ? spec.agent.accessory : 'goggles' };
  } else if (place.kind === 'council') {
    const m = app.cfg.council.members.find((x) => x.id === task.seat);
    opts = { shirt: m ? m.color : '#e0875a', accessory: m ? m.accessory : 'crown', coat: !!m && m.provider !== 'claudeAgent' };
  } else if (place.kind === 'office') {
    opts = lookFor(place.cfg);
  } else if (place.kind === 'bubble' && app.places.get(task.office)?.kind === 'office') {
    opts = lookFor(app.places.get(task.office).cfg);
  } else {
    opts = { shirt: prov.color || '#e0875a', accessory: spec ? spec.agent.accessory : 'cap', accent: prov.color };
  }
  // gli agenti OpenAI (Codex) portano il simbolo di ChatGPT sopra la testa
  if (String(task.provider || '').startsWith('codex')) opts = { ...opts, accessory: 'openai', coat: true };
  const p = new Person({
    name: cm ? cm.name : name, role: cm ? cm.role : spec ? spec.agent.role : 'Agente', kind: 'worker', ...opts,
    skin: SKIN[Math.floor(r() * SKIN.length)], hair: HAIR[Math.floor(r() * HAIR.length)],
  });
  return addPerson(p);
}

function poof(pos, n = 10) {
  if (reducedMotion) return;
  for (let i = 0; i < n; i++) {
    app.world.puffs.emit(pos.clone().add(new THREE.Vector3(0, 0.8, 0)), {
      size: 0.4, ttl: 0.8, grow: 0.8,
      v: new THREE.Vector3((Math.random() - 0.5) * 3, Math.random() * 2, (Math.random() - 0.5) * 3),
    });
  }
}

const SCREEN_OFF = new THREE.Color('#33415c');
const CONFETTI = ['#ff8fa3', '#ffd166', '#7ee0c3', '#8a7cf0', '#5b8def'].map((c) => new THREE.MeshToonMaterial({ color: c }));
function confetti(pos) {
  if (reducedMotion) return;
  for (let i = 0; i < 26; i++) {
    app.world.sparkles.emit(pos.clone().add(new THREE.Vector3(0, 2, 0)), {
      material: CONFETTI[i % CONFETTI.length], size: 0.18, ttl: 1.6, grow: -0.05, gravity: 6,
      v: new THREE.Vector3((Math.random() - 0.5) * 4, 3 + Math.random() * 3, (Math.random() - 0.5) * 4),
    });
  }
}

// ───────────────────────── percorsi ─────────────────────────

const angleOf = (p) => (Math.atan2(p.x, p.z) * 180) / Math.PI;

function labOf(pos) {
  for (const p of app.places.values()) {
    if (p.kind === 'lab' && Math.hypot(pos.x - p.island.center.x, pos.z - p.island.center.z) < p.island.radius + 1.5) return p;
  }
  return null;
}

function insidePlace(pos) {
  if (Math.hypot(pos.x, pos.z) < PLAZA_R) return null;
  for (const p of app.places.values()) {
    if (p.kind === 'lab') continue;
    const r = p.kind === 'council' ? 10.5 : p.kind === 'coworking' ? 0 : p.kind === 'bubble' ? 5.0 : p.kind === 'dorm' ? 9.6 : 5.2;
    if (pos.distanceTo(p.center) < r) return p;
  }
  return null;
}

function arc(from, to) {
  let d = to - from;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  const n = Math.max(1, Math.ceil(Math.abs(d) / 25));
  const pts = [];
  for (let i = 1; i <= n; i++) pts.push(polar(from + (d * i) / n, RING_R));
  return pts;
}

function bridgePts(lab, outward) {
  // strada a tappe (la stazione OpenAI passa dal varco degli Alloggi): si seguono le tappe
  if (lab.bridgeVia?.length) {
    const pts = [lab.bridgeIn, ...lab.bridgeVia, lab.bridgeOut].map((v) => v.clone().setY(0));
    return outward ? pts : pts.reverse();
  }
  const pts = [];
  for (const k of [0, 0.25, 0.5, 0.75, 1]) {
    const kk = outward ? k : 1 - k;
    const p = lab.bridgeIn.clone().lerp(lab.bridgeOut, kk);
    p.y = k === 0 || k === 1 ? 0 : lab.bridgeArc(kk) + 0.1;
    pts.push(p);
  }
  return pts;
}

function labUp(lab, slot) {
  if (slot.world.y < 1) return [slot.world];
  if (lab.levitate) {
    const up = lab.doorW.clone(); up.y = slot.world.y;
    const front = lab.toWorld(new THREE.Vector3(slot.local.x, slot.local.y, lab.D / 2 + 0.4));
    return [up, front, slot.world];
  }
  return [lab.stairsW.bottom, lab.stairsW.top, lab.stairsW.inside, slot.world];
}

function labDown(lab, pos) {
  if (pos.y < 1) return [lab.doorW];
  if (lab.levitate) {
    const front = pos.clone(); front.copy(lab.toWorld(new THREE.Vector3(0, pos.y, lab.D / 2 + 0.4)));
    const up = lab.doorW.clone(); up.y = pos.y;
    return [front, up, lab.doorW];
  }
  return [lab.stairsW.inside, lab.stairsW.top, lab.stairsW.bottom, lab.doorW];
}

// nel Consiglio si entra dalla porta, si gira lungo il bordo della cupola e poi si va dritti al proprio posto
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function councilRing(pl, a0, a1) {
  const pts = [];
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / deg(15)));
  for (let i = 0; i <= n; i++) pts.push(pl.toWorld(pl.ringLocal(a0 + ((a1 - a0) * i) / n)));
  return pts;
}
function councilAngle(pl, pos) {
  return wrapPi(Math.atan2(pos.x - pl.center.x, pos.z - pl.center.z) - pl.root.rotation.y);
}
function slotPts(pl, s) {
  if (pl.kind !== 'council' || s.ang === undefined) return s.viaW ? [...s.viaW, s.world] : [s.world];   // ai letti si arriva dal corridoio
  return [...councilRing(pl, 0, s.ang), s.world];
}
function councilOut(pl, from) {
  return councilRing(pl, councilAngle(pl, from), 0);
}

// dest: { place, slot } oppure { point }
function route(from, dest) {
  const pts = [];
  const destLab = dest.place?.kind === 'lab' ? dest.place : dest.point ? labOf(dest.point) : null;
  const fromLab = labOf(from);
  if (fromLab && fromLab === destLab) {
    if (dest.slot) {
      if (from.distanceTo(fromLab.center) < 6 && Math.abs(from.y - dest.slot.world.y) < 0.5) return [dest.slot.world];
      pts.push(...labDown(fromLab, from), ...labUp(fromLab, dest.slot));
    } else {
      if (from.distanceTo(fromLab.center) < 6) pts.push(...labDown(fromLab, from));
      pts.push(dest.point);
    }
    return pts;
  }
  // già davanti alla porta giusta: entra e basta
  if (!fromLab && !destLab && dest.place && dest.slot && dest.place.kind !== 'coworking' && from.distanceTo(dest.place.doorW) < 6) {
    return [dest.place.doorW, ...slotPts(dest.place, dest.slot)];
  }
  let ang;
  if (fromLab) {
    if (from.distanceTo(fromLab.center) < 6) pts.push(...labDown(fromLab, from));
    else pts.push(fromLab.bridgeOut);
    pts.push(...bridgePts(fromLab, false));
    ang = fromLab.angle;
    pts.push(polar(ang, PLAZA_R - 1));
  } else {
    const inside = insidePlace(from);
    if (inside && dest.place === inside && dest.slot) {
      return inside.kind === 'council' ? [...councilOut(inside, from), ...slotPts(inside, dest.slot)] : slotPts(inside, dest.slot);
    }
    if (inside?.kind === 'council') pts.push(...councilOut(inside, from));
    if (inside) { pts.push(inside.doorW); if (inside.foot) pts.push(inside.foot); ang = inside.angle; } else ang = angleOf(from);
    if (Math.hypot(from.x, from.z) > PLAZA_R - 1 || inside) pts.push(polar(ang, PLAZA_R - 1));
  }
  const destAng = destLab ? destLab.angle : dest.place ? (dest.place.kind === 'coworking' ? 0 : dest.place.angle) : angleOf(dest.point);
  pts.push(polar(ang, RING_R), ...arc(ang, destAng));
  if (destLab) {
    pts.push(polar(destAng, PLAZA_R - 1), ...bridgePts(destLab, true));
    if (dest.slot) pts.push(destLab.doorW, ...labUp(destLab, dest.slot));
    else pts.push(dest.point);
  } else if (dest.place) {
    if (dest.place.kind !== 'coworking') pts.push(polar(destAng, PLAZA_R - 1));
    if (dest.place.foot) pts.push(dest.place.foot);   // lungo il viale fino alla bolla o agli Alloggi
    pts.push(dest.place.doorW, ...slotPts(dest.place, dest.slot));
  } else {
    pts.push(dest.point);
  }
  return pts;
}

// chi è seduto in panchina prima si alza e fa un passo avanti
function pathFrom(p, dest) {
  if (p.inBed) {
    if (dest.place !== app.dorm && !app.first) toast(`⏰ ${esc(p.name)} si sveglia: c'è lavoro`);
    const ex = leaveBed(p);
    return [...ex, ...route(ex[ex.length - 1].clone(), dest)];
  }
  if (p.onBench && p.bench) {
    p.onBench = false;
    const ex = p.bench.exitW;
    return [...ex, ...route(ex[ex.length - 1].clone(), dest)];
  }
  return route(p.position.clone(), dest);
}

function toBench(p) {
  const b = p.bench;
  if (!b) return;
  const ex = b.exitW;
  const out = leaveBed(p);
  const from = out.length ? out[out.length - 1] : p.position;
  p.walkTo([...out, ...route(from.clone(), { point: ex[ex.length - 1] }), ...ex.slice(0, -1).reverse(), b.world], () => {
    if (!isFree(p)) return;
    p.sitAt(b);
    p.onBench = true;
    p.anim = 'idle';
  });
}

function wanderPoint(p) {
  const home = app.places.get(p.home);
  const r = Math.random();
  if (home?.kind === 'lab') {
    const a = Math.random() * Math.PI * 2;
    const c = home.island.center;
    const pt = new THREE.Vector3(c.x + Math.cos(a) * (home.island.radius - 2.5), 0, c.z + Math.sin(a) * (home.island.radius - 2.5));
    if (pt.distanceTo(home.center) < 7.5) return home.doorW.clone().add(new THREE.Vector3((Math.random() - 0.5) * 4, 0, (Math.random() - 0.5) * 2));
    return r < 0.75 ? pt : polar(Math.random() * 360, 4.5 + Math.random() * 5.5);
  }
  if (home && r < 0.35) {
    const j = new THREE.Vector3((Math.random() - 0.5) * 4, 0, (Math.random() - 0.5) * 4);
    return (home.kind === 'council' ? polar(home.angle, PLAZA_R + 1.5) : home.doorW.clone()).add(j);
  }
  return polar(Math.random() * 360, 4.5 + Math.random() * 5.5);
}

// ───────────────────────── regia ─────────────────────────

function freeSlot(place, task) {
  const taken = new Set([...app.actors.values()].filter((a) => a.place === place && a.slot).map((a) => a.slot));
  if (place.kind === 'council' && task.seat) {
    const s = place.slots.find((x) => x.seat === task.seat && !taken.has(x));
    if (s) return s;
  }
  const free = place.slots.find((s) => !taken.has(s) && s.sit && !s.seat) || place.slots.find((s) => !taken.has(s) && !s.seat);
  if (free) return free;
  // tutti i posti occupati: un posto in piedi in più, poco davanti alla porta
  const n = taken.size;
  const local = new THREE.Vector3(((n % 5) - 2) * 1.1, place.slots[0].local.y, (place.D || 6) / 2 + 0.6 + Math.floor(n / 5) * 0.9);
  return { local, world: place.toWorld ? place.toWorld(local) : place.doorW.clone(), facingW: (place.slots[0].facingW || 0), sit: false, extra: true };
}

function isFree(p) {
  return p && ![...app.actors.values()].some((a) => a.person === p);
}

function personFor(task, place) {
  const crew = task.crew ? app.crew.get(task.crew) : null;
  if (crew && isFree(crew)) return crew;
  if (place.kind === 'council') {
    const m = app.members.get(task.seat) || app.crew.get(task.seat);
    if (m && isFree(m) && !task.crew) return m;
  } else if (!task.crew) {
    const res = app.residents.get(place.kind === 'bubble' ? task.office : place.id);
    if (res && isFree(res)) return res;
  }
  const w = makeWorker(task, place);
  // gli aiutanti nuovi arrivano con uno sbuffo in piazza
  const spawn = place.kind === 'lab' ? place.doorW.clone() : polar(place.kind === 'coworking' ? 0 : place.angle, PLAZA_R - 1.5);
  w.group.position.copy(spawn);
  poof(spawn);
  return w;
}

// ── rampa delle consegne: a ogni push su GitHub fatto dal server parte il razzo ──
const launchQueue = [];
function launchText(e) {
  const what = e.newBranch ? 'nuovo ramo' : `${e.commits} commit`;
  return app.authed && e.repo ? `${esc(e.repo)} · ${esc(what)}${e.branch && e.branch !== 'main' ? ' su ' + esc(e.branch) : ''}` : `un progetto · ${esc(what)}`;
}
function syncLaunches(list) {
  app.launches = list || [];
  if (!app.launchSeen) {   // alla prima apertura le consegne passate non fanno partire niente
    app.launchSeen = new Set(app.launches.map((e) => e.id));
    return;
  }
  for (const e of app.launches) {
    if (app.launchSeen.has(e.id)) continue;
    app.launchSeen.add(e.id);
    if (Date.now() - Date.parse(e.at) < 15 * 60000) launchQueue.push(e);
  }
  pumpLaunch();
}
function pumpLaunch() {
  if (!launchQueue.length) return;
  if (!app.world.launchRocket()) { setTimeout(pumpLaunch, 4000); return; }
  const e = launchQueue.shift();
  toast(`🚀 Consegnato su GitHub: ${launchText(e)}`);
  if (app.selected?.type === 'rocket') renderInspector();
  if (launchQueue.length) setTimeout(pumpLaunch, 20000);
}

// la città cresce: le bolle nuove compaiono (con il cantiere se sono appena nate)
function syncCity(list) {
  for (const b of list || []) {
    let pl = app.places.get('bolla:' + b.id);
    if (!pl) {
      const fresh = !app.first && b.builtAt && Date.now() - Date.parse(b.builtAt) < 180000;
      pl = app.world.addBubble(b, { animate: fresh });
      if (fresh) toast(`🏗️ Nuova bolla nel Quartiere dei progetti: ${esc(b.name)}`);
    }
    pl.cfg = b;
    app.world.renameBubble(pl, b.name);
  }
}

// un task cambia posto (per esempio si forma un team sul progetto): l'astronauta si sposta
function relocate(a, t) {
  const np = app.places.get(t.place);
  if (!np || np === a.place) return;
  const p = a.person;
  const slot = freeSlot(np, t);
  a.place = np;
  a.slot = slot;
  a.phase = 'going';
  p.hurry = true;
  if (p.mode === 'sit') p.mode = 'stand';
  p.walkTo(pathFrom(p, { place: np, slot }), () => { a.phase = 'working'; p.hurry = false; p.sitAt(slot); });
  if (!app.first && np.kind === 'bubble') toast(`🫧 ${esc(p.name)} raggiunge il team in ${esc(np.name)}`);
}

function sync(state) {
  const prev = app.state;
  app.state = state;
  syncCity(state.city);
  syncLaunches(state.launches);
  const tasks = state.tasks || [];
  const seen = new Set();
  for (const t of tasks) {
    seen.add(t.id);
    const place = app.places.get(t.place) || app.places.get('coworking');
    let a = app.actors.get(t.id);
    const was = a?.task?.state;
    if (!a) {
      if (!ACTIVE.has(t.state) && !app.first) continue; // già finito: niente omino, solo in lista
      if (!ACTIVE.has(t.state)) continue;
      const person = personFor(t, place);
      const atDesk = person.bench?.workshop && place.kind !== 'council';
      const slot = atDesk ? person.bench : freeSlot(place, t);
      a = { person, place, slot, helpers: [], task: t, phase: 'going' };
      app.actors.set(t.id, a);
      person.task = t;
      person.hurry = true;
      const called = person.kind === 'crew' && place.kind !== 'council' && !atDesk;
      if (atDesk && person.onBench) {
        a.phase = 'working';
        person.hurry = false;
        person.sitAt(slot);
      } else {
        person.walkTo(pathFrom(person, { place, slot }), () => {
          a.phase = 'working';
          person.hurry = false;
          person.sitAt(slot);
          if (atDesk) person.onBench = true;
        });
      }
      if (!app.first) toast(`${called ? '📟' : '🏃'} ${esc(person.name)} ${called ? 'è stato chiamato' : 'va al lavoro'}${app.authed && t.title ? ': ' + esc(t.title) : ''}`);
    }
    a.task = t;
    a.person.task = t;
    if (ACTIVE.has(t.state) && (a.phase === 'working' || a.phase === 'going') && t.place !== a.place.id && !(a.slot === a.person.bench)) relocate(a, t);
    if (was && was !== t.state) {
      if (t.state === 'waiting') toast(`✋ ${esc(a.person.name)} ti sta aspettando${app.authed && t.title ? ': ' + esc(t.title) : ''}`);
      if (t.state === 'done') toast(`✅ ${esc(a.person.name)} ha finito${app.authed && t.title ? ': ' + esc(t.title) : ''}`);
      if (t.state === 'failed') toast(`❌ ${esc(a.person.name)} si è bloccato`);
    }
    if (!ACTIVE.has(t.state) && a.phase !== 'leaving' && a.phase !== 'ending') {
      a.phase = 'ending';
      a.until = performance.now() + 6000;
      if (t.state === 'done') confetti(a.person.position);
    }
    syncHelpers(a);
  }
  for (const [id, a] of app.actors) {
    if (!seen.has(id) && a.phase !== 'leaving') release(id, a);
  }
  app.first = false;
  renderUi(prev);
}

function syncHelpers(a) {
  const want = ACTIVE.has(a.task.state) && a.phase === 'working' ? (a.task.helpers || []) : [];
  while (a.helpers.length > want.length) {
    const h = a.helpers.pop();
    poof(h.position, 6);
    app.people.delete(h.id);
    h.dispose();
  }
  while (a.helpers.length < want.length) {
    const i = a.helpers.length;
    const spec = app.cfg.offices.find((o) => o.id === want[i].specialty);
    const h = addPerson(new Person({
      kind: 'helper', scale: 0.68, name: '', shirt: spec ? spec.color : '#c3cbe0', accessory: spec ? spec.agent.accessory : 'cap',
      skin: SKIN[i % SKIN.length], hair: HAIR[(i + 2) % HAIR.length], tag: '',
    }));
    const base = a.slot.world;
    const ang = a.slot.facingW + Math.PI + (i - (want.length - 1) / 2) * 0.7;
    h.group.position.set(base.x + Math.sin(ang) * 1.3, base.y, base.z + Math.cos(ang) * 1.3);
    h.facing = Math.atan2(base.x - h.group.position.x, base.z - h.group.position.z);
    h.group.rotation.y = h.facing;
    h.anim = 'type';
    poof(h.position, 6);
    a.helpers.push(h);
  }
  a.helpers.forEach((h, i) => {
    const w = want[i];
    h.say(app.authed && w?.title ? `👥 ${esc(w.title)}` : '👥 aiuta', 'dim');
  });
}

function release(id, a) {
  app.actors.delete(id);
  for (const h of a.helpers) { poof(h.position, 6); app.people.delete(h.id); h.dispose(); }
  a.helpers = [];
  const p = a.person;
  p.task = null;
  p.hurry = false;
  p.say('');
  p.anim = 'idle';
  if (p.kind === 'worker') {
    // esce, torna in piazza e sparisce con uno sbuffo
    const exit = polar(a.place.kind === 'lab' ? a.place.angle : (a.place.kind === 'coworking' ? 0 : a.place.angle), PLAZA_R - 2);
    const pts = a.place.kind === 'lab' ? [...labDown(a.place, p.position), a.place.bridgeOut] : route(p.position.clone(), { point: exit });
    p.walkTo(pts, () => { poof(p.position); app.people.delete(p.id); p.dispose(); if (app.selected?.id === p.id) select(null); });
  } else if (p.kind === 'crew' && p.bench) {
    if (p.onBench) { p.sitAt(p.bench); p.anim = 'idle'; } else toBench(p);
  } else {
    p.walkTo(route(p.position.clone(), { point: wanderPoint(p) }), () => { p.pause = 2 + Math.random() * 3; });
  }
}

function directorTick(dt) {
  const now = performance.now();
  const busy = new Map();
  for (const [id, a] of app.actors) {
    const p = a.person;
    const t = a.task;
    if (a.phase === 'working') {
      p.anim = animFor(t);
      busy.set(a.place.id, (busy.get(a.place.id) || 0) + (ACTIVE.has(t.state) ? 1 : 0));
    } else if (a.phase === 'ending') {
      p.anim = t.state === 'done' ? 'celebrate' : 'sad';
      if (p.mode === 'sit') p.mode = 'stand';
      if (now > a.until) release(id, a);
    }
    const b = activityBubble(t, app.authed);
    // nel Consiglio in seduta parlano in tanti: solo l'icona dell'attività, così si leggono i nomi
    const compact = app.far || (a.place.kind === 'council' && t.state !== 'waiting' && app.selected?.id !== p.id);
    if (compact && a.phase !== 'going') { p.say(b.icon, b.cls + ' icon'); }
    else if (a.phase === 'going') p.say(t.state === 'waiting' ? b.html : '🏃 arrivo!', t.state === 'waiting' ? 'ask' : 'dim');
    else p.say(b.html, b.cls);
    const dev = esc(app.cfg.devices[t.device]?.icon || '');
    p.setTag(`${dev} ${esc(p.name)}`);
    p.tagEl.classList.remove('far');
    // schermo acceso alla scrivania
    const scr = a.slot?.desk?.userData?.screen;
    if (scr) {
      const on = a.phase === 'working' && ACTIVE.has(t.state);
      const flick = on ? 0.75 + Math.sin(now / 90 + p.t0) * 0.25 : 0;
      scr.material.color.copy(on ? a.slot.desk.userData.screenColor : SCREEN_OFF);
      if (on) scr.material.color.multiplyScalar(flick + 0.25);
    }
  }
  // in seduta il presidente va al suo seggio anche senza un compito suo
  const council = app.places.get('consiglio');
  const pres = app.members.get('opus');
  if (council && pres && app.state) {
    const inSession = !!app.state.council?.inSession;
    if (inSession && isFree(pres) && !pres.presiding) {
      pres.presiding = true;
      const seat = council.slots.find((s) => s.seat === 'opus');
      if (seat) pres.walkTo(pathFrom(pres, { place: council, slot: seat }), () => { if (pres.presiding) { pres.sitAt(seat); pres.anim = 'chat'; } });
    } else if ((!inSession || !isFree(pres)) && pres.presiding) {
      pres.presiding = false;
      if (pres.mode === 'sit') pres.mode = 'stand';
    }
    if (pres.presiding) {
      pres.say(app.far ? '🔔' : '🔔 presiede il consiglio', 'dim');
      if (pres.mode === 'sit') pres.anim = 'chat';
    }
  }
  // chi non lavora gironzola
  for (const p of app.people.values()) {
    if (p.kind === 'helper' || p.kind === 'worker') continue;
    if (!isFree(p) || p.presiding) continue;
    p.setTag(esc(p.name));
    p.tagEl.classList.add('far');
    if (p.bed && sleepTick(p)) continue;
    if (p.kind === 'crew' && p.bench) { idleCrew(p, dt); continue; }
    if (p.mode === 'walk') { p.say(''); continue; }
    if (p.mode === 'sit') p.mode = 'stand';
    p.anim = 'idle';
    p.pause -= dt;
    if (p.pause <= 0) {
      p.pause = 3 + Math.random() * 6;
      if (Math.random() < 0.15) p.say(['☕', '🪨', '🛰️', '👋', '🚀', '🌌'][Math.floor(Math.random() * 6)], 'dim');
      else { p.say(''); p.walkTo(route(p.position.clone(), { point: wanderPoint(p) }), () => {}); }
    }
  }
  // contatori sulle insegne
  for (const pl of app.places.values()) {
    const n = busy.get(pl.id) || 0;
    pl.busy = n;
    const badge = pl.sign.element.querySelector('.n');
    if (badge) { badge.hidden = n === 0; badge.textContent = n; }
  }
  if (council && app.state) {
    council.inSession = !!app.state.council?.inSession;
    const active = app.state.council?.active;
    council.status.element.textContent = council.inSession ? '🔔 in seduta' : active ? 'a riposo' : 'non ancora attivo';
  }
}

// ── sonno: ognuno ha il suo letto negli Alloggi. Va a dormire alle 22:30 circa e si alza all'alba vera di Milano
// (non prima delle 6:30); ognuno con il suo ritardo fino a 45 minuti, così non si muovono tutti insieme.
// Se arriva un compito si sveglia e va a lavorare; finito, se è ancora notte, torna a letto.
function assignBeds() {
  const dorm = app.places.get('alloggi');
  if (!dorm) return;
  app.dorm = dorm;
  const sleepers = [...app.people.values()].filter((p) => p.kind !== 'worker' && p.kind !== 'helper');
  sleepers.forEach((p, i) => {
    p.bed = dorm.slots[i] || null;   // se un giorno saranno più dei letti, gli ultimi restano svegli
    if (!p.bed) return;
    p.bed.owner = p;
    // alla prima apertura di notte sono già a letto
    if (wantsSleep(p)) {
      if (p.onBench) p.onBench = false;
      p.lieAt(p.bed);
      p.inBed = true;
    }
  });
}
function wantsSleep(p) {
  const d = new Date(now().getTime() - (hashStr(p.id) % 45) * 60000);
  const h = milanHour(d);
  if (h >= 22.5) return true;
  if (h >= 12) return false;
  return !(h >= 6.5 && sunElevation(d) > -6);   // si alza quando il cielo comincia a schiarire
}
function leaveBed(p) {
  if (!p.inBed) return [];
  p.inBed = false;
  p.standUp();
  const v = p.bed.viaW;
  return [v[v.length - 1], ...v.slice(0, -1).reverse()];
}
function sleepTick(p) {
  const t = performance.now();
  if (!p.sleepAt || t > p.sleepAt) { p.sleepWant = wantsSleep(p); p.sleepAt = t + 8000 + Math.random() * 6000; }
  const goingToBed = p.mode === 'walk' && p.bedCb && p.onArrive === p.bedCb;
  if (p.sleepWant) {
    if (p.inBed) { p.anim = 'sleep'; p.say('💤', 'dim'); return true; }
    if (goingToBed) { p.say(''); return true; }
    p.bedCb = () => { if (!isFree(p) || !p.sleepWant) return; p.lieAt(p.bed); p.inBed = true; };
    p.say(app.far ? '🌙' : '🌙 a dormire', 'dim');
    p.walkTo(pathFrom(p, { place: app.dorm, slot: p.bed }), p.bedCb);
    return true;
  }
  if (p.inBed) {
    // buongiorno: giù dal letto e fuori
    p.say(app.far ? '☀️' : '☀️ buongiorno', 'dim');
    if (p.kind === 'crew' && p.bench) { toBench(p); return true; }
    const ex = leaveBed(p);
    p.walkTo([...ex, ...route(ex[ex.length - 1].clone(), { point: wanderPoint(p) })], () => { p.pause = 2 + Math.random() * 3; });
    return true;
  }
  if (goingToBed) {   // si è fatto giorno mentre andava a letto
    p.walkTo(route(p.position.clone(), { point: wanderPoint(p) }), () => {});
    return true;
  }
  return false;
}

// l'equipaggio su chiamata non si muove da solo: resta in panchina finché non lo chiamano
function idleCrew(p, dt) {
  if (p.mode === 'walk') { p.say(''); return; }
  if (!p.onBench) { toBench(p); return; }
  p.anim = 'idle';
  p.pause -= dt;
  if (p.pause <= 0) {
    p.pause = 7 + Math.random() * 12;
    const r = Math.random();
    if (p.bench.workshop) p.say(r < 0.3 ? (app.far ? '🔧' : '🔧 pronto per una bozza') : r < 0.45 ? '☕' : '', 'dim');
    else p.say(r < 0.3 ? (app.far ? '📟' : '📟 su chiamata') : r < 0.45 ? '💤' : r < 0.55 ? '📖' : '', 'dim');
  }
}

// ───────────────────────── etichette senza sovrapposizioni ─────────────────────────
// Ogni ~150 ms: le scritte più importanti (selezionato, chi ti aspetta, cartelli dei luoghi) restano,
// quelle che finirebbero sopra un'altra già mostrata si nascondono. A parità vince la più vicina.
let declutterAt = 0;
function labelRank(e) {
  const c = e.classList;
  let r = 20;
  if (c.contains('sign')) r = 80;
  else if (c.contains('bubble')) r = c.contains('ask') ? 92 : c.contains('done') || c.contains('failed') ? 70 : c.contains('icon') ? 55 : 62;
  else if (c.contains('tag')) r = e.dataset.person ? 35 : 50;
  if (e.dataset.sel) r += 100;
  return r;
}
function declutter(root) {
  const now = performance.now();
  if (now - declutterAt < 150) return;
  declutterAt = now;
  const items = [];
  for (const e of root.children) {
    if (e.style.display === 'none') continue;
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    items.push({ e, r, rank: labelRank(e), z: Number(e.style.zIndex) || 0 });
  }
  items.sort((a, b) => b.rank - a.rank || b.z - a.z);
  const placed = [];
  const pad = 2;
  for (const it of items) {
    const { r } = it;
    const hit = placed.some((q) => r.left < q.right + pad && r.right > q.left - pad && r.top < q.bottom + pad && r.bottom > q.top - pad);
    const vis = hit ? 'hidden' : '';
    if (it.e.style.visibility !== vis) it.e.style.visibility = vis;
    if (!hit) placed.push(r);
  }
  app.declutterMs = performance.now() - now;
}

// ───────────────────────── dati live ─────────────────────────

let es = null;
let pollTimer = null;
function connect() {
  if (es) es.close();
  clearInterval(pollTimer);
  es = new EventSource('api/stream');
  es.addEventListener('state', (e) => { try { sync(JSON.parse(e.data)); } catch (err) { console.error(err); } });
  es.onerror = () => {
    // il browser riprova da solo; intanto chiediamo lo stato a mano
    if (!pollTimer) pollTimer = setInterval(() => fetch('api/state').then((r) => r.json()).then(sync).catch(() => {}), 5000);
  };
  es.onopen = () => { clearInterval(pollTimer); pollTimer = null; };
}

// ───────────────────────── interfaccia ─────────────────────────

const modelKey = (m) => String(m || '').toLowerCase().replace(/^omniroute\//, '');
function modelLabel(m) {
  if (!m) return '';
  const known = { 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-sonnet-5-5': 'Claude Sonnet 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5', 'claude-fable-5-2': 'Claude Fable 5.2' };
  for (const x of [...app.cfg.council.members, ...(app.cfg.crew?.members || [])]) if (x.model) known[modelKey(x.model)] = x.name;
  return known[modelKey(m)] || m.replace(/^(opencode|omniroute)\//, '');
}

function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'ora';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function placeName(id) { return app.places.get(id)?.name || 'Coworking'; }

const ICON = {
  server: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4.5" width="16" height="6.5" rx="1.5"/><rect x="4" y="13" width="16" height="6.5" rx="1.5"/></svg>',
  mac: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5.5" width="14" height="9.5" rx="1.5"/><path d="M3 18.5h18"/></svg>',
  mobile: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7.5" y="3.5" width="9" height="17" rx="2"/><path d="M11 17.5h2"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg>',
  unlock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 6.6-1.6"/></svg>',
};

// testo dell'attività senza emoji, per l'interfaccia attorno al mondo
function activityText(t) {
  if (t.state === 'waiting') return app.authed && t.activity?.text ? `Ti aspetta: ${t.activity.text}` : 'Ti aspetta';
  if (!ACTIVE.has(t.state)) return STATE_LABEL[t.state] || t.state;
  if (t.state === 'queued') return 'In coda';
  const verb = (ACTIVITY[t.activity?.kind] || ACTIVITY.think)[1];
  return app.authed && t.activity?.text ? t.activity.text : verb;
}

function taskCard(t) {
  const a = app.actors.get(t.id);
  const place = app.places.get(t.place);
  const prov = app.cfg.providers[t.provider] || {};
  const dev = app.cfg.devices[t.device] || {};
  const title = app.authed && t.title ? esc(t.title) : 'Compito riservato';
  const who = a ? a.person.name : place?.cfg?.agent?.name || placeName(t.place);
  const li = el('li');
  const b = el('button', `row ${t.state}`);
  b.type = 'button';
  b.innerHTML = `<span class="mark" style="--c:${esc(prov.color || '#8a91a1')}"></span>
    <span><span class="title">${title}</span><span class="meta">${esc(who)} · ${esc(placeName(t.place))} · ${esc(activityText(t))}</span></span>
    <span class="side" title="${esc(dev.label || '')}">${ago(t.startedAt)}</span>`;
  b.addEventListener('click', () => {
    const act2 = app.actors.get(t.id);
    if (act2) select({ type: 'person', id: act2.person.id }, true);
    else select({ type: 'place', id: t.place }, true);
    if (innerWidth < 768) setSheet('peek');
  });
  li.appendChild(b);
  return li;
}

function renderUi() {
  const s = app.state;
  if (!s) return;
  const tasks = s.tasks || [];
  const active = tasks.filter((t) => ACTIVE.has(t.state)).sort((a, b) => (a.state === 'waiting' ? -1 : 0) - (b.state === 'waiting' ? -1 : 0));
  const done = tasks.filter((t) => !ACTIVE.has(t.state)).reverse();
  const waiting = active.filter((t) => t.state === 'waiting').length;

  const stats = [`<span><i class="dot ${active.length ? 'on' : ''}"></i><b>${active.length}</b> attivi</span>`];
  if (waiting) stats.push(`<span class="warn"><b>${waiting}</b> in attesa</span>`);
  stats.push(`<span><b>${s.todayTotal || 0}</b> oggi</span>`);
  $('#stats').innerHTML = stats.join('');

  const envs = s.envs || {};
  const devs = [
    ['server', 'blancoserver', !!envs.server?.online, 'T3 Code su blancoserver'],
    ['mac', 'Mac', !!envs.mac?.online, envs.mac ? (envs.mac.online ? 'MacBook collegato' : `MacBook: ultimo contatto ${ago(envs.mac.lastSeen)} fa`) : 'MacBook: reporter non installato'],
    ['mobile', 'Telefono', !!envs.server?.online, 'Il telefono usa T3 Code di blancoserver'],
  ].map(([k, label, on, tip]) => `<span class="dev ${on ? 'on' : ''}" data-tip="${esc(tip)}" tabindex="0" aria-label="${esc(tip)}">${ICON[k]}<span>${label}</span><i></i></span>`).join('');
  $('#devices').innerHTML = devs;
  $('#devices-m').innerHTML = devs;

  $('#n-active').textContent = active.length;
  $('#n-recent').textContent = done.length;
  const w = $('#n-waiting');
  w.hidden = !waiting;
  w.textContent = waiting ? `${waiting} ti aspett${waiting > 1 ? 'ano' : 'a'}` : '';

  $('#task-list').replaceChildren(...(active.length ? active.map(taskCard) : [el('li', 'empty', 'Nessun agente al lavoro. Avvia un thread su T3 Code e un astronauta si alzerà dalla sedia.')]));
  $('#done-list').replaceChildren(...(done.length ? done.slice(0, 12).map(taskCard) : [el('li', 'empty', 'Niente di finito negli ultimi 20 minuti.')]));
  if (app.selected) renderInspector();
}

function renderLegend() {
  const items = [];
  const seenP = new Set();
  for (const [id, p] of Object.entries(app.cfg.providers)) {
    if (seenP.has(p.label)) continue;
    seenP.add(p.label);
    if (id === 'codex') continue;
    items.push(`<li><span class="sw" style="background:${esc(p.color)}"></span>${esc(p.label)}</li>`);
  }
  $('#legend').innerHTML = items.join('');
}

// ───────────────────────── limiti di modelli e provider ─────────────────────────

const LIMIT_TONE = { ok: 'ok', warning: 'warn', exhausted: 'bad', error: 'bad', disabled: 'dim' };
const LIMIT_FILTER_LABEL = { use: 'Da usare', avoid: 'Da evitare', all: 'Tutti' };
let limitsData = null;
let limitsAt = 0;
let limitsFilter = 'use';
let limitsAfterLogin = false;

function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('it-IT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function limitMeter(label, value, tone, title) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `<div class="meter ${tone}" title="${esc(title)}"><span>${esc(label)}</span><span class="track"><span class="fill" style="width:${v}%"></span></span><b>${Math.round(v)}%</b></div>`;
}

function providerMeter(w) {
  const credits = w.id === 'credits';
  const used = w.usedPercent == null ? 0 : w.usedPercent;
  const left = w.remainingPercent == null ? Math.max(0, 100 - used) : w.remainingPercent;
  const tone = w.isExhausted || left <= 10 ? 'bad' : left <= 30 ? 'warn' : 'ok';
  const reset = w.resetsAt ? ` · si azzera ${shortDate(w.resetsAt)}` : '';
  return limitMeter(w.label, left, tone, `${w.label}: ${Math.round(left)}% ancora disponibile${reset}`);
}

function limitProvider(p) {
  const wins = (p.windows || []).map(providerMeter).join('');
  // righe per account o modello: quota esaurita e quando torna, oppure disponibile
  const lines = (p.lines || []).map((l) => `<li><span class="dot-status ${l.tone === 'bad' ? 'bad' : l.tone === 'warn' ? 'warn' : 'ok'}"></span><span class="pl-name">${esc(l.label)}</span><span class="pl-text">${esc(l.text)}</span></li>`).join('');
  return `<div class="prov ${p.status === 'exhausted' ? 'is-out' : ''}">
    <div class="prov-name"><span class="dot-status ${LIMIT_TONE[p.status] || 'dim'}"></span>${esc(p.label)}</div>
    <div class="prov-sum">${wins && !lines ? '' : esc(p.summary || '')}</div>
    ${wins ? `<div class="prov-wins">${wins}</div>` : ''}
    ${lines ? `<ul class="prov-lines">${lines}</ul>` : ''}
    ${p.rules || p.nextResetAt ? `<p class="prov-rules">${esc(p.rules || '')}${p.nextResetAt && p.status !== 'exhausted' ? ` <span class="nowrap">Si azzera ${esc(shortDate(p.nextResetAt))}.</span>` : ''}</p>` : ''}
  </div>`;
}

const VERDICT = {
  usa: { label: 'usa', cls: 'use' },
  cautela: { label: 'con cautela', cls: 'warn' },
  riserva: { label: 'solo di riserva', cls: 'reserve' },
  no: { label: 'non usare', cls: 'avoid' },
};

function secs(ms) {
  if (ms == null) return '?';
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1).replace('.', ',')} s` : s < 120 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
}

function kTok(n) {
  if (!n) return '';
  return n >= 1e6 ? `${(n / 1e6).toLocaleString('it-IT', { maximumFractionDigits: 1 })}M` : `${Math.round(n / 1000)}k`;
}

function speedText(sp) {
  if (!sp) return '';
  if (sp.totalMs == null) return 'non ha mai risposto alla prova';
  let t = `${sp.class}, ${secs(sp.totalMs)} per una domanda breve`;
  if (sp.tokS) t += ` · ${Math.round(sp.tokS)} token/s`;
  if (sp.thinks) t += ' · ragiona prima di rispondere';
  return t;
}

function limitModel(m) {
  const v = VERDICT[m.verdict] || (m.recommended ? VERDICT.usa : VERDICT.no);
  const tone = m.verdict === 'usa' ? 'ok' : m.verdict === 'cautela' ? 'warn' : m.verdict ? 'bad' : (LIMIT_TONE[m.status] || 'dim');
  const meta = [];
  if (m.requestCap) meta.push(`massimo ~${kTok(m.requestCap)} token a richiesta`);
  else if (m.context) meta.push(`contesto ${kTok(m.context)} token${m.maxInputTokens ? ` (gliene diamo ${kTok(m.maxInputTokens)})` : ''}`);
  else if (m.maxInputTokens) meta.push(`gli diamo fino a ${kTok(m.maxInputTokens)} token`);
  if (m.traffic?.calls) meta.push(`lavori veri in ${m.traffic.days} giorni: ${m.traffic.ok}/${m.traffic.calls} riusciti${m.traffic.medianMs ? `, di solito ${secs(m.traffic.medianMs)}` : ''}`);
  const speed = speedText(m.speed);
  const reasons = (m.verdictReasons || []).filter((r) => !/^velocità non ancora/.test(r) && !/^richieste piccole/.test(r) && !/^lavori veri/.test(r));
  const left = m.remainingPercent == null ? null : m.remainingPercent;
  const meter = left == null ? '' : limitMeter(
    'quota', left,
    left <= 10 ? 'bad' : left <= 30 ? 'warn' : 'ok',
    `Quota ancora disponibile: ${Math.round(left)}%${m.resetsAt ? ` · si azzera ${shortDate(m.resetsAt)}` : ''}`,
  );
  return `<div class="model"><span class="dot-status ${tone}"></span><div class="model-main">
    <div class="model-name">${esc(m.label)} <span class="pill ${v.cls}">${v.label}</span> <span class="dim">${esc(m.providerLabel)}</span></div>
    ${reasons.length ? `<div class="model-meta">${esc(reasons.join(' · '))}</div>` : m.note ? `<div class="model-meta">${esc(m.note)}</div>` : ''}
    ${speed ? `<div class="model-meta">Velocità: ${esc(speed)}${m.speed?.lastAt ? ` <span class="dim">· provato ${esc(shortDate(m.speed.lastAt))}</span>` : ''}</div>` : ''}
    ${meta.length ? `<div class="model-meta dim">${meta.join(' · ')}</div>` : ''}
    ${meter}
  </div></div>`;
}

function renderLimits() {
  const box = $('#limits-body');
  if (!limitsData) {
    box.innerHTML = '<p class="muted">Leggo le quote dei provider…</p>';
    return;
  }
  const d = limitsData;
  const models = d.models || [];
  const providers = (d.providers || []).filter((p) => p.enabled !== false && p.status !== 'disabled');
  const use = models.filter((m) => m.recommended);
  const avoid = models.filter((m) => !m.recommended);
  const shown = limitsFilter === 'use' ? use : limitsFilter === 'avoid' ? avoid : models;

  for (const b of document.querySelectorAll('.limits-filters .chip')) {
    const f = b.dataset.filter;
    const n = f === 'use' ? use.length : f === 'avoid' ? avoid.length : models.length;
    b.textContent = `${LIMIT_FILTER_LABEL[f]} ${n}`;
  }

  let html = '';
  html += '<p class="limits-hint">Ogni modello riceve ogni tanto la stessa domanda breve: da lì vengono la velocità e il verdetto, insieme alle quote e a come sono andati i lavori veri degli ultimi 7 giorni. Le barre mostrano quanto resta.</p>';
  if (d.alerts?.length) {
    html += '<h3 class="limits-sec">Avvisi</h3>';
    html += d.alerts.map((a) => `<div class="alert ${a.level === 'error' ? 'error' : 'warning'}"><span aria-hidden="true">${a.level === 'error' ? '⛔' : '⚠'}</span><span>${esc(a.text)}</span></div>`).join('');
  }
  html += `<h3 class="limits-sec">Provider <span class="dim">· ${providers.length}</span></h3>`;
  html += providers.length ? providers.map(limitProvider).join('') : '<p class="muted">Nessun provider leggibile.</p>';
  html += `<h3 class="limits-sec">Modelli <span class="dim">· ${use.length} da usare, ${avoid.length} da evitare</span></h3>`;
  html += shown.length
    ? shown.map(limitModel).join('')
    : `<p class="muted">${limitsFilter === 'use' ? 'Nessun modello consigliato in questo momento: guarda i provider qui sopra.' : 'Niente da segnalare in questo filtro.'}</p>`;

  const when = d.updatedAt ? new Date(d.updatedAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : '';
  $('#limits-updated').textContent = `${when ? `Letto alle ${when}` : 'Letto ora'} · si aggiorna ogni minuto`;
  box.innerHTML = html;

  const alerts = d.alerts || [];
  const btn = $('#btn-limits');
  btn.classList.toggle('has-alert', alerts.length > 0);
  btn.classList.toggle('error', alerts.some((a) => a.level === 'error'));
  btn.setAttribute('aria-label', alerts.length ? `Limiti di modelli e provider · ${alerts.length} avvisi` : 'Limiti di modelli e provider');
}

async function loadLimits(force = false) {
  if (!app.authed) return false;
  if (new URLSearchParams(location.search).has('demo')) { renderLimits(); return true; }
  if (!force && limitsData && Date.now() - limitsAt < 30_000) { renderLimits(); return true; }
  const box = $('#limits-body');
  if (!limitsData) box.innerHTML = '<p class="muted">Leggo le quote dei provider…</p>';
  try {
    const r = await fetch('api/limits');
    if (r.status === 401) {
      app.authed = false;
      setLoginButton();
      box.innerHTML = '<p class="muted">La sessione è scaduta: accedi di nuovo per vedere i limiti.</p>';
      return false;
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    limitsData = await r.json();
    limitsAt = Date.now();
    renderLimits();
    return true;
  } catch {
    box.innerHTML = '<p class="muted">Non riesco a leggere i limiti in questo momento: riprova tra poco.</p>';
    return false;
  }
}

function select(pick, fly = false) {
  for (const p of app.people.values()) p.select(false);
  app.selected = pick;
  if (!pick) { $('#inspector').hidden = true; return; }
  if (pick.type === 'person') {
    const p = app.people.get(pick.id);
    if (!p) return select(null);
    p.select(true);
    if (fly) focusOn(p.position, 16);
  } else if (pick.type === 'rocket') {
    if (fly) focusOn(app.world.rocketPos.clone().setY(4), 30);
  } else {
    const pl = app.places.get(pick.id);
    if (!pl) { app.selected = null; $('#inspector').hidden = true; return; }
    if (fly) focusPlace(pl);
  }
  renderInspector();
}

// in cosa è specializzato: dal modulo dove abita, dal suo posto nell'equipaggio o nel Consiglio
function specialtyOf(p) {
  if (p.crew) return p.crew.good ? p.crew.good.charAt(0).toUpperCase() + p.crew.good.slice(1) : p.crew.role;
  if (p.member) return p.member.role || p.member.seat || '';
  const home = app.places.get(p.home);
  if (p.kind === 'worker' || p.kind === 'helper') {
    const spec = app.places.get(p.task?.specialty);
    return spec?.cfg?.description ? 'Aiutante per ' + spec.name : 'Aiutante generalista: dà una mano dove serve';
  }
  if (home?.kind === 'coworking') return 'Generalista: prende i compiti che non hanno un modulo preciso';
  const d = home?.cfg?.description || '';
  return (d.split(/\s+Su Marte/)[0] || d || 'Generalista').replace(/\.$/, '');
}
// cosa sta facendo in questo momento, in parole semplici
function nowDoing(p) {
  if (p.task) {
    const a = app.actors.get(p.task.id);
    if (a?.phase === 'going') return `Sta andando a lavorare (${placeName(p.task.place)})`;
    if (a?.phase === 'ending') return p.task.state === 'done' ? 'Ha appena finito il compito' : 'Il compito si è fermato';
    return { working: 'Lavora a un compito', waiting: 'Aspetta una tua risposta', queued: 'In coda, sta per cominciare' }[p.task.state] || 'Lavora';
  }
  if (p.presiding) return 'Presiede il Consiglio';
  if (p.inBed) return 'Dorme negli Alloggi';
  if (p.mode === 'walk' && p.bedCb && p.onArrive === p.bedCb) return 'Va a dormire';
  if (p.onBench) return p.bench?.workshop ? 'Aspetta una bozza nella Bottega' : 'In panchina, su chiamata';
  return 'Libero: fa due passi in attesa di un compito';
}

function tasksAt(id) { return (app.state?.tasks || []).filter((t) => t.place === id); }

function renderInspector() {
  const pick = app.selected;
  const box = $('#inspector-body');
  let html = '';
  if (pick.type === 'rocket') {
    const lp = app.cfg.launchpad || {};
    const list = [...(app.launches || [])].reverse().slice(0, 8);
    html += `<h3>${esc(lp.icon || '🚀')} ${esc(lp.name || 'Rampa delle consegne')}</h3><div class="sub">Parte a ogni consegna su GitHub</div>`;
    html += `<p>${esc(lp.description || '')}</p>`;
    html += list.length
      ? `<dl>${list.map((e) => `<dt>${ago(e.at)}</dt><dd>${launchText(e)}</dd>`).join('')}</dl>`
      : '<p class="dim">Nessuna consegna negli ultimi 7 giorni.</p>';
    html += `<div class="howto">Conta i push fatti da blancoserver verso GitHub (o un altro remoto), nei progetti in ~/code e ~/services. Un pull o un fetch non lo fanno partire.${app.authed ? '' : ' Accedi per vedere i nomi dei progetti.'}</div>`;
    box.innerHTML = html;
    $('#inspector').hidden = false;
    return;
  }
  if (pick.type === 'place' && app.places.get(pick.id)?.kind === 'bubble') {
    const pl = app.places.get(pick.id);
    const c = pl.cfg || {};
    const here = tasksAt(pl.id).filter((t) => ACTIVE.has(t.state));
    const day = (iso) => (iso ? new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' }) : '–');
    html += `<h3>${esc(pl.icon)} ${esc(pl.name)}</h3><div class="sub">${esc(app.cfg.city?.name || 'Quartiere dei progetti')} · lotto ${c.lot + 1}</div>`;
    html += `<dl><dt>Ora</dt><dd>${here.length ? `${here.length} al lavoro in team` : 'nessuno'}</dd><dt>Ultimo lavoro</dt><dd>${c.lastActive ? ago(c.lastActive) : '–'}</dd><dt>Thread</dt><dd>${c.threads || 0}</dd><dt>Costruita</dt><dd>${day(c.builtAt)}</dd></dl>`;
    if (here.length && app.authed) html += `<p>${here.map((t) => '• ' + esc(t.title)).join('<br>')}</p>`;
    html += `<div class="howto">È la bolla del progetto${app.authed ? '' : ' (accedi per vederne il nome)'}. Quando due o più agenti lavorano insieme su questo progetto si trasferiscono qui; se ci lavora uno solo resta nel suo modulo.</div>`;
    box.innerHTML = html;
    $('#inspector').hidden = false;
    return;
  }
  if (pick.type === 'place') {
    const pl = app.places.get(pick.id);
    if (!pl) return;
    const c = pl.cfg;
    const now = tasksAt(pl.id).filter((t) => ACTIVE.has(t.state));
    const today = app.state?.todayByPlace?.[pl.id] || 0;
    html += `<h3>${esc(pl.icon)} ${esc(pl.name)}</h3>`;
    if (pl.kind === 'office') html += `<div class="sub">${esc(c.agent.name)} · ${esc(c.agent.role)}</div>`;
    if (pl.kind === 'lab') html += `<div class="sub">${esc(c.model || '')}</div>`;
    if (pl.kind === 'dorm') {
      const asleep = [...app.people.values()].filter((p) => p.inBed);
      const beds = pl.slots.filter((s) => s.owner).length;
      html += `<p>${esc(c.description)}</p><dl><dt>A letto</dt><dd>${asleep.length} su ${beds}</dd><dt>Letti</dt><dd>${pl.slots.length}</dd></dl>`;
      if (asleep.length) html += `<p>${asleep.map((p) => '💤 ' + esc(p.name)).join('<br>')}</p>`;
      html += `<div class="howto">Ogni astronauta ha il suo letto. Vanno a dormire verso le 22:30 e si alzano all'alba di Milano (non prima delle 6:30). Se arriva un compito chi dorme si sveglia e va a lavorare.</div>`;
      box.innerHTML = html;
      $('#inspector').hidden = false;
      return;
    }
    html += `<p>${esc(c.description || '')}</p>`;
    html += `<dl><dt>Ora</dt><dd>${now.length ? `${now.length} al lavoro` : 'tranquillo'}</dd><dt>Oggi</dt><dd>${today} compiti</dd></dl>`;
    if (pl.kind === 'council') {
      const st = app.state?.council || {};
      const sw = (col) => `<span class="sw" style="width:12px;height:12px;border-radius:4px;background:${esc(col)}"></span>`;
      html += `<h4>👑 ${esc(c.chamberName || 'Gran Consiglio')} <span class="dim">· vota</span></h4>`;
      html += `<ul class="members">${c.members.map((m) => `<li>${sw(m.color)}<strong>${esc(m.name)}</strong> · ${esc(m.seat)}</li>`).join('')}</ul>`;
      for (const ch of c.minor || []) {
        html += `<h4>${esc(ch.icon || '')} ${esc(ch.name)} <span class="dim">· segnala, non vota</span></h4>`;
        html += `<ul class="members">${(ch.members || []).map((id) => crewOf(id)).filter(Boolean).map((m) => `<li>${sw(m.color)}<strong>${esc(m.name)}</strong>${m.id === ch.relatore ? ' · relatore' : ''}</li>`).join('')}</ul>`;
      }
      html += `<div class="howto">${st.inSession ? '🔔 Il consiglio è <strong>in seduta</strong>.' : st.active ? 'Il consiglio è pronto.' : 'Per ora è solo da guardare.'} Scrivi in un thread T3 Code <strong>«usa il consiglio»</strong>: i consigli minori fanno una prima lettura, Opus verifica le loro segnalazioni e il Gran Consiglio decide. Puoi chiedere anche solo <strong>«il gran consiglio»</strong> o solo <strong>«la commissione Qwen»</strong>.</div>`;
    } else if (pl.kind === 'office') {
      html += `<div class="howto">Per chiamare ${esc(c.agent.name)}: in un thread scrivi <strong>«chiedi all'agente ${esc(c.id)}…»</strong> oppure inizia il messaggio con <code>@${esc(c.id)}</code>. In Claude Code è il subagente <code>${esc(c.id)}</code>.</div>`;
    } else if (pl.kind === 'lab') {
      html += `<div class="howto">Qui lavorano i compiti delegati a ${esc(c.model || c.name)}. Il mestiere di ogni ricercatore si vede dal cappello.</div>`;
      if (pl.bench?.length && app.cfg.crew) {
        const cr = app.cfg.crew;
        html += `<h4>${esc(cr.icon || '📟')} ${esc(cr.name)}</h4><ul class="members">${(cr.members || []).map((m) => {
          const pp = app.crew.get(m.id);
          const busy = pp && !isFree(pp);
          const st = busy ? 'al lavoro' : m.tier === 'apprendista' ? 'in bottega, per bozze riviste da altri' : m.autonomous ? 'libero, lavora anche di sua iniziativa' : 'in panchina';
          return `<li><span class="sw" style="width:12px;height:12px;border-radius:4px;background:${esc(m.color)}"></span><span><strong>${esc(m.name)}</strong><br><span class="dim">${esc(m.role)} · ${st}</span></span></li>`;
        }).join('')}</ul>`;
        html += `<div class="howto">Quelli in panchina non lavorano mai di loro iniziativa: si chiamano per nome, <strong>«usa un subagente di Qwen 3.7 Max per…»</strong>, e fanno il ruolo che gli dai tu. Da soli si muovono solo per il Consiglio. Qwen 3.8 Max invece, come DeepSeek, può ricevere compiti di programmazione dagli agenti anche senza che tu lo chieda.</div>`;
      }
    }
    if (now.length && app.authed) html += `<p style="margin-top:10px">${now.map((t) => '• ' + esc(t.title)).join('<br>')}</p>`;
  } else {
    const p = app.people.get(pick.id);
    if (!p) return;
    const t = p.task;
    const home = app.places.get(p.home);
    html += `<h3>${esc(p.name || 'Aiutante')}</h3><div class="sub">${esc(p.role || '')}${home ? ' · ' + esc(home.name) : ''}</div>`;
    const ch = p.crew ? chamberOf(p.crew.id) : null;
    html += `<dl><dt>Specialità</dt><dd>${esc(specialtyOf(p))}</dd><dt>Adesso</dt><dd>${esc(nowDoing(p))}</dd>${ch ? `<dt>Consiglio</dt><dd>${esc(ch.name)}</dd>` : ''}${p.member ? `<dt>Consiglio</dt><dd>${esc(app.cfg.council.chamberName || 'Gran Consiglio')} · ${esc(p.member.seat || '')}</dd>` : ''}</dl>`;
    if (t) {
      const b = activityBubble(t, app.authed);
      html += `<dl>
        <dt>Stato</dt><dd><span class="badge ${t.state}">${esc(STATE_LABEL[t.state] || t.state)}</span></dd>
        <dt>Compito</dt><dd>${app.authed && t.title ? esc(t.title) : 'riservato (accedi per vederlo)'}</dd>
        <dt>Adesso</dt><dd>${b.html}</dd>
        <dt>Dove</dt><dd>${esc(placeName(t.place))}</dd>
        <dt>Modello</dt><dd>${esc(modelLabel(t.model))}</dd>
        <dt>Da</dt><dd>${esc(app.cfg.devices[t.device]?.icon || '')} ${esc(app.cfg.devices[t.device]?.label || t.device)}${app.authed && t.project ? ' · ' + esc(t.project) : ''}</dd>
        <dt>Da quanto</dt><dd>${ago(t.startedAt)}</dd>
        ${t.helpers?.length ? `<dt>Aiutanti</dt><dd>${t.helpers.length}</dd>` : ''}
      </dl>`;
    } else if (p.inBed) {
      html += `<p>💤 Dorme nel suo letto negli Alloggi. Se arriva un compito si sveglia e va a lavorare.</p>`;
    } else if (p.crew?.tier === 'apprendista') {
      html += `<p>🔧 Nella Bottega degli apprendisti. Gli agenti possono dargli di loro iniziativa compiti minori (${esc(p.crew.autonomousFor || 'bozze')}); quello che scrive lo rivede sempre un modello più forte.</p>`;
    } else if (p.crew?.autonomous) {
      html += `<p>Gira per la stazione. Gli agenti possono dargli compiti di ${esc(p.crew.autonomousFor || 'lavoro')} anche di loro iniziativa, come a DeepSeek.</p>`;
    } else if (p.crew) {
      html += `<p>📟 In panchina, su chiamata. Lavora solo se qualcuno lo chiama per nome («usa un subagente di ${esc(p.crew.name)}…») oppure quando si riunisce il Consiglio.</p>`;
    } else {
      html += `<p>Fa due passi sulla piazzola. Appena arriva un compito per ${home ? esc(home.name) : 'il suo modulo'} si mette al lavoro.</p>`;
    }
  }
  box.innerHTML = html;
  $('#inspector').hidden = false;
}

// avvisi piccoli: l'emoja iniziale diventa un pallino colorato, al massimo due alla volta
const TOAST_TONE = { '✅': 'ok', '✋': 'warn', '❌': 'bad', '🏗️': 'ok' };
function toast(html) {
  let tone = '';
  const m = html.match(/^(\p{Extended_Pictographic}️?)\s*/u);
  if (m) { tone = TOAST_TONE[m[1]] || ''; html = html.slice(m[0].length); }
  const t = el('div', `toast ${tone}`, `<i></i><span>${html}</span>`);
  const box = $('#toasts');
  box.appendChild(t);
  while (box.children.length > 2) box.firstChild.remove();
  setTimeout(() => t.classList.add('out'), 3400);
  setTimeout(() => t.remove(), 3700);
}

// la scheda di chi è selezionato si aggiorna mentre si muove (Adesso: va a lavorare, lavora, dorme…)
setInterval(() => {
  if (app.selected?.type === 'person' && !$('#inspector').hidden) renderInspector();
}, 1500);

function setLoginButton() {
  const b = $('#btn-login');
  b.innerHTML = app.authed ? ICON.unlock : ICON.lock;
  const label = app.authed ? 'Esci' : 'Accedi per vedere i dettagli';
  b.dataset.tip = app.authed ? 'Esci' : 'Accedi';
  b.setAttribute('aria-label', label);
}

// ── foglio dal basso (telefono): trascina la maniglia o toccala ──
let sheetState = 'peek';
function sheetY(state) {
  const p = $('#panel');
  const h = p.offsetHeight;
  return state === 'full' ? 0 : state === 'half' ? Math.max(0, h - innerHeight * 0.5) : h - (parseFloat(getComputedStyle(p).getPropertyValue('--peek')) || 64);
}
function setSheet(state) {
  sheetState = state;
  $('#panel').style.setProperty('--sheet-y', `${sheetY(state)}px`);
}
function wireSheet() {
  const p = $('#panel');
  const head = $('#sheet-head');
  let drag = null;
  head.addEventListener('pointerdown', (e) => {
    if (innerWidth >= 768 || e.target.closest('.tabs button')) return;
    drag = { y0: e.clientY, t0: sheetY(sheetState), y: e.clientY, at: performance.now(), v: 0, moved: false };
    head.setPointerCapture(e.pointerId);
    p.classList.add('dragging');
  });
  head.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const now = performance.now();
    drag.v = (e.clientY - drag.y) / Math.max(1, now - drag.at);
    drag.y = e.clientY;
    drag.at = now;
    if (Math.abs(e.clientY - drag.y0) > 6) drag.moved = true;
    const y = Math.min(Math.max(0, drag.t0 + e.clientY - drag.y0), sheetY('peek'));
    p.style.setProperty('--sheet-y', `${y}px`);
  });
  const end = () => {
    if (!drag) return;
    p.classList.remove('dragging');
    const d = drag;
    drag = null;
    if (!d.moved) return setSheet(sheetState === 'peek' ? 'half' : 'peek');
    const y = d.t0 + d.y - d.y0;
    if (d.v < -0.5) return setSheet(sheetState === 'peek' ? 'half' : 'full');
    if (d.v > 0.5) return setSheet(sheetState === 'full' ? 'half' : 'peek');
    const opts = ['full', 'half', 'peek'].map((st) => [st, Math.abs(sheetY(st) - y)]).sort((a, b) => a[1] - b[1]);
    setSheet(opts[0][0]);
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  addEventListener('resize', () => { if (innerWidth < 768) setSheet(sheetState); });
  if (innerWidth < 768) setSheet('peek');
}

// ── suggerimenti dei pulsanti: compaiono al passaggio del mouse e con la tastiera ──
function wireTooltips() {
  const tip = $('#tooltip');
  let cur = null;
  const show = (elx) => {
    cur = elx;
    tip.innerHTML = esc(elx.dataset.tip) + (elx.dataset.kbd ? ` <kbd>${esc(elx.dataset.kbd)}</kbd>` : '');
    tip.hidden = false;
    const r = elx.getBoundingClientRect();
    const tw = tip.offsetWidth;
    const left = Math.min(Math.max(8, r.left + r.width / 2 - tw / 2), innerWidth - tw - 8);
    tip.style.left = `${left}px`;
    tip.style.top = `${r.bottom + 8}px`;
  };
  const hide = (elx) => { if (!elx || elx === cur) { tip.hidden = true; cur = null; } };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const t = e.target.closest('[data-tip]');
    if (t) show(t); else hide();
  });
  document.addEventListener('focusin', (e) => { const t = e.target.closest?.('[data-tip]'); if (t && t.matches(':focus-visible')) show(t); });
  document.addEventListener('focusout', (e) => hide(e.target.closest?.('[data-tip]')));
  document.addEventListener('pointerdown', () => hide());
}

function setTab(which) {
  const act = which === 'active';
  $('#tab-active').setAttribute('aria-selected', String(act));
  $('#tab-recent').setAttribute('aria-selected', String(!act));
  $('#task-list').hidden = !act;
  $('#done-list').hidden = act;
  if (innerWidth < 768 && sheetState === 'peek') setSheet('half');
}

function setPanel(open) {
  $('#panel').classList.toggle('collapsed', !open);
  $('#btn-panel').setAttribute('aria-pressed', String(open));
  document.body.classList.toggle('panel-open', open && innerWidth >= 768);
  app.fit?.();
}

const SKY_MODES = ['auto', 'day', 'dusk', 'night'];
let skyIdx = 0;

function wireUi() {
  renderLegend();
  $('#btn-home').addEventListener('click', () => { select(null); home(); });
  $('#btn-sky').addEventListener('click', () => {
    skyIdx = (skyIdx + 1) % SKY_MODES.length;
    app.world.setSky(SKY_MODES[skyIdx]);
    toast({ auto: 'Cielo: ora vera di Milano', day: 'Cielo: giorno', dusk: 'Cielo: tramonto', night: 'Cielo: notte' }[SKY_MODES[skyIdx]]);
  });
  $('#btn-tour').addEventListener('click', () => {
    const on = !app.controls.autoRotate;
    app.controls.autoRotate = on;
    $('#btn-tour').setAttribute('aria-pressed', String(on));
    if (on) { select(null); home(); }
  });
  $('#inspector-close').addEventListener('click', () => select(null));
  $('#btn-panel').addEventListener('click', () => setPanel($('#panel').classList.contains('collapsed')));
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
  wireSheet();
  wireTooltips();
  setPanel(true);

  // limiti di modelli e provider: si aprono dalla barra in alto, solo con l'accesso
  const limitsDlg = $('#limits');
  $('#btn-limits').addEventListener('click', () => {
    if (limitsDlg.open) return limitsDlg.close();
    if (!app.authed) {
      toast('🔒 Accedi per vedere i limiti dei modelli');
      limitsAfterLogin = true;
      $('#login-error').textContent = '';
      $('#login-pw').value = '';
      $('#login').showModal();
      return;
    }
    limitsDlg.showModal();
    renderLimits();
    loadLimits();
  });
  $('#limits-close').addEventListener('click', () => limitsDlg.close());
  for (const b of document.querySelectorAll('.limits-filters .chip')) {
    b.addEventListener('click', () => {
      limitsFilter = b.dataset.filter;
      for (const x of document.querySelectorAll('.limits-filters .chip')) x.setAttribute('aria-pressed', String(x === b));
      renderLimits();
    });
  }
  setInterval(() => { if (limitsDlg.open && app.authed) loadLimits(true); }, 60_000);

  const dlg = $('#login');
  $('#btn-login').addEventListener('click', async () => {
    if (app.authed) {
      await fetch('api/logout', { method: 'POST' });
      app.authed = false;
      limitsData = null;
      limitsAt = 0;
      setLoginButton();
      connect();
      toast('Sei uscito: i titoli dei compiti ora sono nascosti');
      return;
    }
    $('#login-error').textContent = '';
    $('#login-pw').value = '';
    dlg.showModal();
  });
  $('#login-cancel').addEventListener('click', () => { limitsAfterLogin = false; dlg.close(); });
  $('#login-pw').addEventListener('input', () => { $('#login-error').textContent = ''; });
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-submit');
    btn.disabled = true;
    try {
      const r = await fetch('api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#login-pw').value }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { $('#login-error').textContent = j.error || 'Accesso non riuscito: riprova.'; return; }
      app.authed = true;
      limitsData = null;
      setLoginButton();
      dlg.close();
      connect();
      if (limitsAfterLogin) { limitsAfterLogin = false; limitsDlg.showModal(); }
      loadLimits();
      toast('✅ Accesso fatto: ora vedi titoli e attività');
    } catch {
      $('#login-error').textContent = 'Il server non risponde: controlla la connessione e riprova.';
    } finally {
      btn.disabled = false;
    }
  });

  addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'Escape') select(null);
    if (e.key === 'h' || e.key === 'H') { select(null); home(); }
    if (e.key === 'n' || e.key === 'N') $('#btn-sky').click();
    if (e.key === 'g' || e.key === 'G') $('#btn-tour').click();
    if (e.key === 'a' || e.key === 'A') $('#btn-panel').click();
    if (e.key === 'l' || e.key === 'L') $('#btn-limits').click();
  });
  setInterval(() => app.state && renderUi(), 30_000);
}


// ───────────────────────── modalità dimostrazione (?demo) ─────────────────────────

function startDemo() {
  app.authed = true;
  limitsData = {
    updatedAt: new Date().toISOString(),
    alerts: [{ level: 'warning', provider: 'claudeAgent', text: 'Claude: settimanale al 92% (demo)' }],
    providers: [
      { id: 'claudeAgent', label: 'Claude', enabled: true, status: 'warning', summary: '', windows: [
        { id: 'five_hour', label: 'sessione', usedPercent: 20, remainingPercent: 80, resetsAt: null, isExhausted: false },
        { id: 'seven_day', label: 'settimanale', usedPercent: 92, remainingPercent: 8, resetsAt: null, isExhausted: false },
      ] },
      { id: 'antigravity', label: 'Gemini (Antigravity)', enabled: true, status: 'warning', summary: '1 account su 2 disponibili', windows: [], lines: [{ label: 'Account 1', text: "Quota dell'account esaurita · torna 13/12 11:29", tone: 'bad' }, { label: 'Account 2', text: 'Disponibile', tone: 'ok' }] },
      { id: 'opencode', label: 'OpenCode', enabled: true, status: 'exhausted', summary: 'Quota gratuita esaurita · dalle 08/12 14:55', windows: [], lines: [{ label: 'deepseek-v4.1-flash-free', text: 'Quota gratuita esaurita · dalle 08/12 14:55 · ritorno non indicato', tone: 'bad' }] },
      { id: 'omniroute:xkiro', label: 'xKiro', enabled: true, status: 'ok', summary: '', rules: 'Quota giornaliera di token sui modelli gratuiti; quando finisce risponde 429 fino all\'azzeramento del giorno dopo.', nextResetAt: new Date(Date.now() + 5 * 3600e3).toISOString(), windows: [
        { id: 'free_daily', label: 'Quota giornaliera', usedPercent: 10, remainingPercent: 90, resetsAt: null, isExhausted: false },
      ] },
    ],
    models: [
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', provider: 'antigravity', providerLabel: 'Gemini (Antigravity)', status: 'ok', recommended: true, usedPercent: null, remainingPercent: null, resetsAt: null, maxInputTokens: 60000, calls24h: 3, errors24h: 0, rateLimits24h: 0, note: 'Revisione approfondita: correttezza, sicurezza, casi limite' },
      { id: 'opencode/deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash', provider: 'opencode', providerLabel: 'OpenCode', status: 'ok', recommended: true, usedPercent: null, remainingPercent: null, resetsAt: null, maxInputTokens: 60000, calls24h: 12, errors24h: 0, rateLimits24h: 0, note: 'Seconda lettura indipendente, gratuita', verdict: 'usa', verdictReasons: [], speed: { class: 'veloce', totalMs: 4100, tokS: 11.2, lastAt: new Date().toISOString(), lastOk: true, okRecent: 2, nRecent: 2 } },
      { id: 'omniroute/xkiro/qwen/qwen3.8-max:free', label: 'Qwen 3.8 Max', provider: 'omniroute:xkiro', providerLabel: 'xKiro', status: 'ok', recommended: true, usedPercent: 10, remainingPercent: 90, resetsAt: null, maxInputTokens: 60000, calls24h: 4, errors24h: 0, rateLimits24h: 0, note: 'Programmazione, anche di sua iniziativa' },
      { id: 'omniroute/runcrate/zai-org/GLM-5.3', ids: ['glm'], label: 'GLM 5.3', provider: 'omniroute:runcrate', providerLabel: 'Runcrate', status: 'ok', recommended: false, verdict: 'riserva', verdictReasons: ['nei lavori veri risponde 17 volte su 216'], context: 1048576, maxInputTokens: 60000, speed: { class: 'veloce', totalMs: 4700, ttftMs: 1100, tokS: 101.7, thinks: true, lastAt: new Date().toISOString(), lastOk: true, okRecent: 1, nRecent: 1 }, traffic: { calls: 216, ok: 17, medianMs: 5600, days: 7 }, calls24h: 0, errors24h: 0, rateLimits24h: 0, note: '' },
      { id: 'omniroute/groq/openai/gpt-oss-120b', ids: ['gpt-oss'], label: 'GPT-OSS 120B', provider: 'omniroute:groq', providerLabel: 'Groq', status: 'ok', recommended: true, verdict: 'cautela', verdictReasons: ['nei lavori veri risponde 9 volte su 14', 'richieste piccole: massimo ~8k token a richiesta'], requestCap: 8000, speed: { class: 'fulmineo', totalMs: 900, tokS: 380, lastAt: new Date().toISOString(), lastOk: true, okRecent: 3, nRecent: 3 }, traffic: { calls: 14, ok: 9, medianMs: 3300, days: 7 }, calls24h: 0, errors24h: 0, rateLimits24h: 0, note: '' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', provider: 'claudeAgent', providerLabel: 'Claude', status: 'exhausted', recommended: false, usedPercent: 92, remainingPercent: 8, resetsAt: null, maxInputTokens: 200000, calls24h: 8, errors24h: 1, rateLimits24h: 0, note: 'Quota settimanale quasi finita: riserva per i casi difficili' },
    ],
  };
  limitsAt = Date.now();
  const titles = {
    legale: ['Trattato sull\'uso del ghiaccio del polo', 'Contratto di noleggio del rover', 'Privacy dei dati dei sensori'],
    seo: ['Segnale più forte verso la Terra', 'Sitemap del diario di bordo', 'Parole chiave per la missione Ares'],
    ingegneria: ['Riparare il braccio del rover', 'Test del sistema di navigazione', 'API della serra idroponica'],
    informatica: ['Riallineare l\'antenna ad alto guadagno', 'Backup notturno del server della base', 'Nuovo canale con la stazione orbitale'],
    ricerca: ['Analisi campioni del cratere Jezero', 'Mappa del ghiaccio sotto la superficie', 'Riassunto paper sulle tempeste di sabbia'],
    design: ['Nuovo modulo abitativo', 'Toppa della missione', 'Interfaccia del casco'],
    finanza: ['Inventario di ossigeno e scorte', 'Budget della prossima missione'],
    salute: ['Allenamento in bassa gravità', 'Controllo del sonno dell\'equipaggio'],
    coworking: ['Meteo marziano di domani', 'Messaggio per la Terra'],
  };
  const kinds = ['terminal', 'edit', 'web', 'think', 'write', 'tool', 'search', 'memory'];
  const texts = { terminal: 'make rover-test', edit: 'navigazione.py', web: 'tempeste di sabbia marziane', tool: 'spettrometro · analizza', search: 'cerca nei registri', memory: 'memoria · recall' };
  const devices = ['server', 'mobile', 'mac'];
  let n = 0;
  const tasks = new Map();
  const mk = (place, provider, extra = {}) => {
    const office = place === 'opencode' || place === 'antigravity' || place === 'openai' ? app.cfg.offices[Math.floor(Math.random() * app.cfg.offices.length)].id : place;
    const pool = titles[office] || titles.coworking;
    const k = kinds[Math.floor(Math.random() * kinds.length)];
    const t = {
      id: `demo-${++n}`, env: 'server', device: devices[n % 3], via: 'desktop', provider, model: provider === 'opencode' ? 'opencode/deepseek-v4.1-flash-free' : provider === 'antigravity' ? 'gemini-4-hydrogen' : provider === 'codex' ? 'gpt-6.2-sol' : 'claude-opus-5-5',
      project: 'demo', title: pool[Math.floor(Math.random() * pool.length)], state: 'working', activity: { kind: k, text: texts[k] || '' },
      helpers: [], parentId: null, startedAt: new Date().toISOString(), endedAt: null, place, specialty: office === 'coworking' ? null : office, seat: null, ...extra,
    };
    tasks.set(t.id, t);
    return t;
  };
  // situazione iniziale
  for (const id of ['legale', 'seo', 'ingegneria', 'informatica', 'ricerca', 'design', 'coworking']) mk(id, 'claudeAgent');
  mk('opencode', 'opencode'); mk('opencode', 'opencode'); mk('antigravity', 'antigravity'); mk('openai', 'codex'); mk('openai', 'codex');
  const ing = [...tasks.values()].find((t) => t.place === 'ingegneria');
  ing.helpers = [{ title: 'Esplora il codice', specialty: 'ingegneria' }, { title: 'Scrive i test', specialty: 'ingegneria' }];
  [...tasks.values()].find((t) => t.place === 'legale').state = 'waiting';
  let council = false;
  const crewList = app.cfg.crew?.members || [];
  const old = new Date(Date.now() - 86400000 * 3).toISOString();
  const city = [
    { id: 'demo1', lot: 0, name: 'Rover autonomo', builtAt: old, lastActive: old, threads: 14, active: 0 },
    { id: 'demo2', lot: 1, name: 'Serra idroponica', builtAt: old, lastActive: old, threads: 6, active: 0 },
    { id: 'demo3', lot: 2, name: 'Antenna Ares', builtAt: old, lastActive: old, threads: 3, active: 0 },
  ];
  const newBubbles = ['Mappa del ghiaccio', 'Diario di bordo', 'Tute nuove', 'Laboratorio di rocce'];
  const push = () => sync({
    now: new Date().toISOString(), envs: { server: { online: true }, mac: { online: true, lastSeen: new Date().toISOString() } },
    tasks: [...tasks.values()], todayByPlace: { seo: 4, legale: 2, ingegneria: 6, ricerca: 9 }, todayTotal: 27,
    council: { active: true, inSession: council },
    city,
    launches,
  });
  // consegne finte: ogni tanto un progetto va su GitHub e parte il razzo
  const launches = [{ id: 'l0', repo: 'Bazaar', branch: 'main', commits: 3, at: new Date(Date.now() - 3600e3).toISOString() }];
  setInterval(() => {
    const repo = ['Bazaar', 'agentopoli', 'Studio', 'UniSearch'][Math.floor(Math.random() * 4)];
    launches.push({ id: 'l' + Date.now(), repo, branch: 'main', commits: 1 + Math.floor(Math.random() * 5), at: new Date().toISOString() });
    if (launches.length > 15) launches.shift();
    push();
  }, 45000);
  // il primo decollo dopo pochi secondi, così nella demo lo si vede subito
  setTimeout(() => {
    launches.push({ id: 'l-first', repo: 'Agentopoli', branch: 'main', commits: 4, at: new Date().toISOString() });
    push();
  }, 9000);
  push();
  let tick = 0;
  setInterval(() => {
    tick++;
    for (const t of tasks.values()) {
      if (t.state === 'working' && Math.random() < 0.35) { const k = kinds[Math.floor(Math.random() * kinds.length)]; t.activity = { kind: k, text: texts[k] || '' }; }
      if (t.state === 'done' || t.state === 'failed') { if (Date.now() - Date.parse(t.endedAt) > 15000) tasks.delete(t.id); continue; }
      if (Math.random() < 0.06) { t.state = Math.random() < 0.85 ? 'done' : 'failed'; t.endedAt = new Date().toISOString(); }
      else if (t.state === 'waiting' && Math.random() < 0.2) t.state = 'working';
    }
    if (tick % 3 === 0 && [...tasks.values()].filter((t) => ACTIVE.has(t.state)).length < 12) {
      const r = Math.random();
      if (r < 0.2) mk('opencode', 'opencode');
      else if (r < 0.32) mk('antigravity', 'antigravity');
      else if (r < 0.42) mk('openai', 'codex');
      else mk(['legale', 'seo', 'ingegneria', 'informatica', 'ricerca', 'design', 'finanza', 'salute', 'coworking'][Math.floor(Math.random() * 9)], 'claudeAgent');
    }
    // un team si forma su un progetto e si trasferisce nella sua bolla; ogni tanto nasce una bolla nuova
    if (tick % 7 === 2) {
      const b = city[Math.floor(Math.random() * city.length)];
      const offs = ['ingegneria', 'design', 'ricerca', 'informatica', 'seo'];
      for (let k = 0; k < 2 + Math.floor(Math.random() * 2); k++) {
        const office = offs[Math.floor(Math.random() * offs.length)];
        mk('bolla:' + b.id, 'claudeAgent', { office, specialty: office, project: b.name, title: `${b.name} · parte ${k + 1}` });
      }
      b.lastActive = new Date().toISOString();
      b.threads += 2;
    }
    if (tick % 17 === 9 && newBubbles.length) {
      city.push({ id: 'demo' + (city.length + 1), lot: city.length, name: newBubbles.shift(), builtAt: new Date().toISOString(), lastActive: new Date().toISOString(), threads: 1, active: 0 });
    }
    // ogni tanto qualcuno chiama per nome un astronauta dell'equipaggio
    if (tick % 9 === 5) {
      const free = crewList.filter((m) => isFree(app.crew.get(m.id)));
      const m = free[Math.floor(Math.random() * free.length)];
      if (m) mk('opencode', m.provider, { crew: m.id, model: m.model, title: `${m.name} · ${titles.ricerca[Math.floor(Math.random() * 3)]}` });
    }
    if (tick % 12 === 4) {
      council = true;
      mk('consiglio', 'claudeAgent', { seat: 'opus', title: 'Consiglio · Opus · revisione Agentopoli' });
      mk('consiglio', 'codex', { seat: 'gpt', title: 'Consiglio · GPT-6.2 Sol · revisione Agentopoli' });
      mk('consiglio', 'antigravity', { seat: 'gemini', title: 'Consiglio · Gemini · revisione Agentopoli' });
      mk('consiglio', 'opencode', { seat: 'deepseek', title: 'Consiglio · DeepSeek · revisione Agentopoli' });
      for (const ch of app.cfg.council.minor || []) {
        for (const id of ch.members || []) {
          const m = crewOf(id);
          if (m) mk('consiglio', m.provider, { seat: id, crew: id, model: m.model, title: `Consiglio · ${m.name} · revisione Agentopoli` });
        }
      }
    }
    if (tick % 12 === 10) {
      council = false;
      for (const t of tasks.values()) if (t.place === 'consiglio' && ACTIVE.has(t.state)) { t.state = 'done'; t.endedAt = new Date().toISOString(); }
    }
    push();
  }, 3000);
  toast('🎬 Simulazione di missione: dati inventati');
}

window.agentopoli = app;
boot().catch((e) => {
  console.error(e);
  const l = $('#loading');
  if (l) l.innerHTML = '😵 La base non si è caricata. Ricarica la pagina; se succede ancora, WebGL potrebbe essere disattivato.';
});
