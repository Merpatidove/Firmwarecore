import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';

/* NETS: colors per net; pins referenced via W.pins[ref] (built below).
   Members verified against kicad/pico_rig.net (cmp_nets 17/17). */
const NETS = {
  "+3V3":  { c: 0xd93f3f }, "GND": { c: 0x454b52 },
  "VSYS":  { c: 0x3f6fd9 }, "VBUS": { c: 0xc9a227 },
  "BAT+":  { c: 0xd96c3f }, "BAT-": { c: 0x8a4436 },
  "SCK":   { c: 0x33b3ae }, "MOSI": { c: 0x2f8fd9 },
  "MISO":  { c: 0x3ad96f }, "TFT_CS": { c: 0x9a6ad9 },
  "SD_CS": { c: 0xd93f96 }, "TFT_DC": { c: 0x6a86e8 },
  "TFT_RST": { c: 0x50c8e8 }, "TFT_BL": { c: 0xe8da50 },
  "ENC_A": { c: 0xe89c50 }, "ENC_B": { c: 0xe8c050 }, "ENC_SW": { c: 0xe86f50 },
};

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x101317);
scene.fog = new THREE.Fog(0x101317, 700, 1800);

const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 1, 4000);
camera.position.set(85, -235, 70);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(innerWidth, innerHeight);
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
});
document.body.appendChild(renderer.domElement);

scene.add(new THREE.DirectionalLight(0xffffff, 1.5).translateX(140).translateY(-260).translateZ(320));
scene.add(new THREE.DirectionalLight(0xdde6ff, 0.5).translateX(-180).translateY(120).translateZ(160));
scene.add(new THREE.AmbientLight(0x9aa4b5, 0.85));

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(85, 0, 8);
controls.update();

/* coordinate convention: X right (breadboard long axis), Z "up" toward viewer,
   Y into screen (breadboard width). All mm. */
const world = new THREE.Group();
scene.add(world);

const MATS = {};
const mat = (hex) => (MATS[hex] ??= new THREE.MeshStandardMaterial({ color: hex, roughness: 0.75, metalness: 0.05 }));
const matGloss = (hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.35, metalness: 0.15 });

function box(w, h, d, m, x, y, z) {
  const g = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  g.position.set(x, y, z);
  world.add(g);
  return g;
}
/* vertical cylinder: base at (x,y,z0), height h upward */
function post(r, h, m, x, y, z0) {
  const g = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 20), m);
  g.rotation.x = Math.PI / 2;
  g.position.set(x, y, z0 + h / 2);
  world.add(g);
  return g;
}
/* wire as a polyline of [x,y,z] points; uniform radius; tagged with net name */
const wireMeshes = [];
function wire(points, r, netName) {
  const pts = points.map(p => new THREE.Vector3(...p));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.15);
  const g = new THREE.Mesh(
    new THREE.TubeGeometry(curve, Math.max(pts.length * 6, 24), r, 10, false),
    matGloss(NETS[netName].c)
  );
  g.userData.net = netName;
  world.add(g);
  wireMeshes.push(g);
  return g;
}
/* jogged 3-segment route: up from a, across at height hz, down to b */
function jumper(a, b, hz, netName, r = 0.8) {
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, hz];
  wire([a, [a[0], a[1], hz], mid, [b[0], b[1], hz], b], r, netName);
}

const RAY = new THREE.Raycaster();
const MOUSE = new THREE.Vector2();
const info = document.getElementById('netinfo');
addEventListener('pointermove', (e) => {
  MOUSE.x = (e.clientX / innerWidth) * 2 - 1;
  MOUSE.y = -(e.clientY / innerHeight) * 2 + 1;
  RAY.setFromCamera(MOUSE, camera);
  const hit = RAY.intersectObjects(wireMeshes, false)[0];
  if (hit) {
    const n = hit.object.userData.net;
    info.style.display = 'block';
    info.innerHTML = `<b>${n}</b> — ${netMembers(n)}`;
  } else info.style.display = 'none';
});

const PIN2NET = {};
function netMembers(n) {
  return Object.entries(PIN2NET).filter(([, v]) => v === n).map(([k]) => k).join(', ') || '(pins not tagged)';
}

/* render loop */
renderer.setAnimationLoop(() => { controls.update(); renderer.render(scene, camera); });
/* ============ PIECE 2: breadboard + components, real dimensions (mm) ============ */

/* ---- breadboard 170 x 55 x 8, top at z=0 ---- */
const BB = { L: 170, W: 55 };
const bbBody = new THREE.Mesh(
  new THREE.BoxGeometry(BB.L, BB.W, 8),
  new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.9 })
);
bbBody.position.set(BB.L / 2, 0, -4);
world.add(bbBody);

/* hole-grid texture on top: 2.54mm pitch, two column blocks */
{
  const px = 4; // canvas px per mm
  const cv = document.createElement('canvas');
  cv.width = BB.L * px; cv.height = BB.W * px;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#f2f0ea'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.fillStyle = '#d8d5cc';
  const rows = [-22.86, -20.32, -17.78, -15.24, -12.7, 12.7, 15.24, 17.78, 20.32, 22.86];
  for (let gx = 2.54; gx < BB.L - 2; gx += 2.54)
    for (const gy of rows) {
      ctx.beginPath(); ctx.arc(gx * px, (gy + BB.W / 2) * px, 1.1, 0, 7); ctx.fill();
    }
  /* power rails stripes */
  ctx.fillStyle = '#d94040'; ctx.fillRect(0, 2 * px, cv.width, 1.6 * px);
  ctx.fillStyle = '#4040d9'; ctx.fillRect(0, 4.4 * px, cv.width, 1.6 * px);
  ctx.fillStyle = '#4040d9'; ctx.fillRect(0, cv.height - 6 * px, cv.width, 1.6 * px);
  ctx.fillStyle = '#d94040'; ctx.fillRect(0, cv.height - 3.6 * px, cv.width, 1.6 * px);
  const tex = new THREE.CanvasTexture(cv);
  const top = new THREE.Mesh(new THREE.PlaneGeometry(BB.L, BB.W),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 }));
  top.position.set(BB.L / 2, 0, 0.05);
  world.add(top);
}

/* ---- PINS table: every solder point [x,y,z]. z=0 board, modules raise pins. ---- */
const PINS = {}; // "U1.36" -> [x,y,z]
const P = (k, v) => { PINS[k] = v; };

/* U1 Raspberry Pi Pico: 21x51, long axis = X, USB at left. cols y=±7.3 */
const U1X = 22, U1Y = 7.3, U1Z = 6; // sits on 6mm headers
{
  const left = { 1: 'GP0', 4: 'GP2', 5: 'GP3', 6: 'GP4', 7: 'GP5', 9: 'GP6', 17: 'GP13', 19: 'VSYS', 20: 'VBUS' };
  const right = { 21: 'GP16', 24: 'GP18', 25: 'GP19', 31: 'GP26', 32: 'GP27', 36: '3V3', 38: 'GND', 39: 'VSYS', 40: 'VBUS' };
  box(21, 51, 3.5, matGloss(0x0b5b34), U1X + 25.5, 0, U1Z + 1.75); // green PCB
  box(15, 3, 1.2, mat(0x111), U1X + 8, 0, U1Z + 4);                // USB stub
  for (let i = 0; i < 20; i++) {
    const x = U1X + 6.6 + i * 2.54;
    for (const [y, sgn] of [[-U1Y, 1], [U1Y, 21]]) {
      post(0.45, U1Z, mat(0xd9c25a), x, y, 0);
      const n = i + sgn;
      P(`U1.${n}`, [x, y, U1Z]);
      void left; void right;
    }
  }
}

/* DISP1: 2.25" ST7789 bar module, 17 x 69 PCB, lying flat, pins left edge */
const DX = 128, DY = -8, DPIN = 4;
{
  box(17, 69, 2.5, mat(0x111418), DX + 8.5, DY, DPIN + 1.25);        // PCB
  box(14, 62, 1.2, matGloss(0x10141f), DX + 8.5, DY, DPIN + 3.2);    // glass (dark)
  const names = { 1: 'VCC', 2: 'GND', 3: 'SCL', 4: 'SDA', 5: 'DC', 6: 'RES', 7: 'CS', 8: 'BLK' };
  for (let i = 0; i < 8; i++) {
    const y = DY - 7.9 + i * 2.54;
    post(0.45, DPIN, mat(0xd9c25a), DX, y, 0);
    P(`DISP1.${i + 1}`, [DX, y, DPIN]);
    void names;
  }
}

/* SD1: microSD SPI breakout 24 x 28, pins left edge */
const SX = 96, SY = 16, SPIN = 5;
{
  box(24, 28, 2, mat(0x1c2a5e), SX + 12, SY, SPIN + 1);
  box(15, 20, 2.2, mat(0x9aa4b5), SX + 17, SY, SPIN + 3);            // slot body
  const nn = { 2: 'VCC', 3: 'GND', 4: 'CS', 5: 'MOSI', 6: 'MISO', 7: 'SCK' };
  for (let i = 0; i < 7; i++) {
    const y = SY - 7.62 + i * 2.54;
    post(0.45, SPIN, mat(0xd9c25a), SX, y, 0);
    P(`SD1.${i + 1}`, [SX, y, SPIN]);
    void nn;
  }
}

/* ENC1: KY-040 14x13 body + 9.5mm knurled shaft, front-left */
const EX = 16, EY = 26;
{
  box(14, 13, 8, mat(0x1b2340), EX + 7, EY, 4);
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(4.7, 4.7, 10, 20), matGloss(0x23305c));
  shaft.rotation.x = Math.PI / 2; shaft.position.set(EX + 7, EY, 13); world.add(shaft);
  post(0.45, 6, mat(0xd9c25a), EX + 2, EY + 3.81, 0); P('ENC1.1', [EX + 2, EY + 3.81, 6]);
  post(0.45, 6, mat(0xd9c25a), EX + 2, EY + 1.27, 0); P('ENC1.2', [EX + 2, EY + 1.27, 6]);
  post(0.45, 6, mat(0xd9c25a), EX + 2, EY - 1.27, 0); P('ENC1.3', [EX + 2, EY - 1.27, 6]);
  post(0.45, 6, mat(0x2b2f33), EX + 2, EY - 3.81, 0); P('ENC1.4', [EX + 2, EY - 3.81, 6]);
  post(0.45, 6, mat(0xd94040), EX + 2, EY - 6.35, 0); P('ENC1.5', [EX + 2, EY - 6.35, 6]);
}

/* CHG1: TP4057 board 17 x 26, back edge, pins bottom edge */
const CX = 55, CY = -27.5;
{
  box(17, 26, 2, mat(0x2a2f38), CX + 8.5, CY, 1);
  const ch = { 1: 'IN+', 2: 'IN-', 3: 'BAT+', 4: 'BAT-', 5: 'OUT+', 6: 'OUT-' };
  for (let i = 0; i < 6; i++) {
    const x = CX + 2 + i * 2.54;
    post(0.45, 4, mat(0xd9c25a), x, CY + 11, 0);
    P(`CHG1.${i + 1}`, [x, CY + 11, 4]);
    void ch;
  }
  box(3.5, 3.5, 1.4, mat(0x3ad96f), CX + 4, CY + 4, 2.4); // charge LED
}

/* BAT1: LiPo pouch OFF-board behind the breadboard (+Y = away from camera),
   leads enter over the back edge toward CHG1 */
const BX = 55, BY = 78;
{
  box(30, 40, 7.5, mat(0xd8d8dc), BX + 15, BY, 3.75);
  box(20, 12, 0.5, mat(0xb9bec9), BX + 10, BY - 26, 7.6);
  P('BAT1.1', [BX + 2, BY - 40, 3]);
  P('BAT1.2', [BX + 4.5, BY - 40, 3]);
}

/* R1, R2 pull-ups + C1 C2 (radial cans) + C3 on breadboard */
function res(x, y, z = 0) { // axial resistor lying across a 2.54 gap
  box(6.2, 1.1, 1.1, mat(0xc9a97a), x, y, z + 1.8);
  return { a: [x - 3.1, y, z + 1.8], b: [x + 3.1, y, z + 1.8] };
}
function can(x, y, r, h, z = 0) {
  const g = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 18), mat(0x27306b));
  g.rotation.x = Math.PI / 2; g.position.set(x, y, z + h / 2); world.add(g);
  return { a: [x, y - r * 0.6, z + 1], b: [x, y + r * 0.6, z + 1] };
}
const r1 = res(88, -12.7); P('R1.1', r1.a); P('R1.2', r1.b);
const r2 = res(88, 12.7); P('R2.1', r2.a); P('R2.2', r2.b);
const c1 = can(50, -20, 3.5, 7); P('C1.1', c1.a); P('C1.2', c1.b);
const c2 = can(105, -20, 3.5, 7); P('C2.1', c2.a); P('C2.2', c2.b);
const c3 = can(120, 20, 1.8, 4); P('C3.1', c3.a); P('C3.2', c3.b);
/* ============ PIECE 3: jumpers per netlist + legend ============ */

const LEGEND = Object.keys(NETS);
const legEl = document.getElementById('legend');
for (const n of LEGEND) {
  const s = document.createElement('span');
  s.innerHTML = `<span class="sw" style="background:#${NETS[n].c.toString(16).padStart(6, '0')}"></span>${n}`;
  legEl.appendChild(s);
}

/* pin -> net map (from kicad/pico_rig.net; cmp_nets 17/17 vs baseline) */
const NETPINS = {
  "+3V3": [["SD1", 2], ["DISP1", 1], ["ENC1", 5], ["R1", 1], ["R2", 1], ["C2", 1], ["C3", 1], ["U1", 36]],
  "GND": [["SD1", 3], ["DISP1", 2], ["ENC1", 4], ["CHG1", 2], ["CHG1", 6], ["C1", 2], ["C2", 2], ["C3", 2], ["U1", 38]],
  "VSYS": [["CHG1", 5], ["C1", 1], ["U1", 39]],
  "VBUS": [["CHG1", 1], ["U1", 40]],
  "BAT+": [["BAT1", 1], ["CHG1", 3]],
  "BAT-": [["BAT1", 2], ["CHG1", 4]],
  "SCK": [["DISP1", 3], ["SD1", 7], ["U1", 24]],
  "MOSI": [["DISP1", 4], ["SD1", 5], ["U1", 25]],
  "MISO": [["SD1", 6], ["U1", 21]],
  "TFT_CS": [["DISP1", 7], ["R1", 2], ["U1", 32]],
  "SD_CS": [["SD1", 4], ["R2", 2], ["U1", 7]],
  "TFT_DC": [["DISP1", 5], ["U1", 31]],
  "TFT_RST": [["DISP1", 6], ["U1", 6]],
  "TFT_BL": [["DISP1", 8], ["U1", 9]],
  "ENC_A": [["ENC1", 1], ["U1", 4]],
  "ENC_B": [["ENC1", 2], ["U1", 5]],
  "ENC_SW": [["ENC1", 3], ["U1", 17]],
};
for (const [n, ps] of Object.entries(NETPINS))
  for (const [ref, num] of ps) PIN2NET[`${ref}.${num}`] = n;

/* chain routing: neighbors chained pin-to-pin, low L-shaped hops like real jumpers */
const done = {};
const LANE = { "+3V3": 5.2, "GND": 4.4, "VSYS": 6.0, "VBUS": 6.6, "BAT+": 3.8, "BAT-": 3.8 };
function routeNet(n) {
  const ps = NETPINS[n];
  if (!ps || ps.length < 2) return;
  const pts = ps.map(([ref, num]) => {
    const k = `${ref}.${num}`;
    if (!PINS[k]) { console.warn('missing pin', k); return null; }
    return PINS[k];
  }).filter(Boolean);
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const hz = LANE[n] ?? 3.5 + (LEGEND.indexOf(n) % 5) * 0.7;
  for (let i = 0; i < pts.length - 1; i++) L(pts[i], pts[i + 1], hz, n);
  done[n] = true;
}
/* L-hop: up from a, run at hz with a single corner, down into b */
function L(a, b, hz, net, r = 0.8) {
  const corner = [b[0], a[1], hz];
  wire([a, [a[0], a[1], hz], corner, [b[0], b[1], hz], b], r, net);
}
for (const n of LEGEND) routeNet(n);

/* hover: PIN2NET filled in routeNet; wireMeshes tagged in wire() */
console.log('nets routed:', Object.keys(done).length);


window.rig3d = { camera, controls };
