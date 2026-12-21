// rig-server.ts — interactive GUI rig for manual/serial testing: virtual
// device in a browser. Zero dependencies (node:http + this folder's modules).
//   npx tsx rig-server.ts [firmware.uf2]   → http://localhost:8787
// Endpoints: GET / (UI), /frame (PNG), /status (JSON),
// POST /rotate {n}, /press, /boot (power-cycle), /power {mv,usb}.
import * as fs from 'fs';
import * as http from 'http';
import * as path from 'path';
import { RigDevice } from './rig-device.js';
import { writePng } from './png.js';

const here = path.dirname(path.resolve(process.argv[1] ?? '.'));
const uf2 = process.argv[2] ?? path.join(here, '../pico_sim/.pio/build/pico/firmware.uf2');
const PORT = 8787;

// rp2040js logs unimplemented-peripheral noise (SEV, invalid reads, QSPI/SSI
// probes) straight to the console - on BOTH streams (stderr is why rig-sim
// runs needed 2>$null). Filter both or the server console floods.
for (const stream of [process.stdout, process.stderr]) {
  const orig = stream.write.bind(stream);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stream.write = (chunk: any, ...rest: any[]) => {
    const s = typeof chunk === 'string' ? chunk : String(chunk);
    if (/\[CortexM0Core\]|\[IO_QSPI_BASE\]|\[SSI\]|\[RP2040\]|\[UART0\]|Read from invalid|Opcode: 0xffff|Write to invalid SIO|Write to undefined address/.test(s))
      return true;
    return orig(chunk, ...rest);
  };
}

const rig = new RigDevice(uf2);

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const body = (): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      let d = '';
      req.on('data', (c: Buffer) => (d += c.toString()));
      req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve({}); } });
    });

  (async () => {
    if (url.pathname === '/status') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(rig.status()));
    } else if (url.pathname === '/pc') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(rig.coreState()));
    } else if (url.pathname === '/lcddbg') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(rig.lcd.dbg()));
    } else if (url.pathname === '/frame') {
      const g = Number(url.searchParams.get('gamma') ?? 2.2);
      const z = Number(url.searchParams.get('zoom') ?? 1);
      const instant = url.searchParams.get('instant') === '1';
      // Tear-free by default: two equal fb copies 8ms apart = the panel is
      // between word repaints (battery label redraws right after each
      // fillScreen, so single-shot snapshots flashed). ?instant=1 skips it
      // for mid-repaint forensics.
      const fb = instant ? rig.lcd.fb : await rig.stableFrame();
      const f = path.join(here, '.live-frame.png');
      writePng(f, fb, rig.lcd.W, rig.lcd.H, g, z);
      res.setHeader('content-type', 'image/png');
      res.setHeader('cache-control', 'no-store');
      fs.createReadStream(f).pipe(res);
    } else if (url.pathname === '/rotate' && req.method === 'POST') {
      const { n } = await body();
      rig.rotate(Number(n ?? 1));
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    } else if (url.pathname === '/press' && req.method === 'POST') {
      const { wait, holdMs } = await body();
      rig.press(Number(holdMs ?? 0), typeof wait === 'string' ? () => rig.sinceBoot().includes(wait) : undefined);
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    } else if (url.pathname === '/boot' && req.method === 'POST') {
      rig.powerCycle();
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    } else if (url.pathname === '/power' && req.method === 'POST') {
      const { mv, usb } = await body();
      if (typeof mv === 'number') rig.setBatteryMv(mv);
      if (typeof usb === 'boolean') rig.setUSB(usb);
      res.setHeader('content-type', 'application/json');
      res.end('{"ok":true}');
    } else if (url.pathname === '/uart') {
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      res.end(rig.sinceBoot());
    } else if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('cache-control', 'no-store'); // UI iterates fast; stale caches show old buttons
      res.end(HTML);
    } else {
      res.statusCode = 404;
      res.end('nope');
    }
  })().catch((e) => { res.statusCode = 500; res.end(String(e)); });
});

server.listen(PORT, () => {
  console.log(`rig GUI: http://localhost:${PORT}  (device boots: ${uf2})`);
});

const HTML = String.raw`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Bacakilat — Virtual Rig</title>
<style>
  :root { --bg:#16181d; --panel:#1e2128; --edge:#2e323c; --ink:#d7dae0; --dim:#8b909a; --hot:#ffb347; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--ink); font:14px/1.5 system-ui,sans-serif; display:flex; gap:24px; padding:24px; height:100vh; }
  h1 { font-size:15px; font-weight:600; color:var(--dim); margin-bottom:12px; }
  .device { display:flex; flex-direction:column; gap:12px; }
  .screen { border:6px solid #0a0b0d; border-radius:10px; background:#000; width:568px; height:152px; } /* hardware glass 284x76 @2x */
  .screen img { width:100%; height:100%; image-rendering:pixelated; display:block; }
  .knobzone { background:var(--panel); border:1px solid var(--edge); border-radius:10px; padding:16px; width:360px; }
  .knob { width:150px; height:150px; border-radius:50%; background:radial-gradient(circle at 35% 30%, #4a4f5a, #23262d 70%);
          border:2px solid #3a3f4a; margin:0 auto; cursor:grab; user-select:none; position:relative; }
  .knob:active { cursor:grabbing; }
  .knob.holding { border-color:var(--hot); box-shadow:0 0 0 3px rgba(255,179,71,.3); }
  .knob::after { content:""; position:absolute; top:8px; left:50%; width:4px; height:26px; background:#c9ced8; border-radius:2px; transform:translateX(-50%); }
  .hint { text-align:center; color:var(--dim); font-size:12px; margin-top:8px; }
  .row { display:flex; gap:8px; justify-content:center; margin-top:10px; }
  button { background:#2a2e37; color:var(--ink); border:1px solid var(--edge); border-radius:6px; padding:7px 14px; cursor:pointer; font:inherit; }
  button:hover { background:#333844; }
  button.primary { background:var(--hot); color:#1a1206; border-color:var(--hot); font-weight:600; }
  .side { width:380px; display:flex; flex-direction:column; gap:16px; }
  .panel { background:var(--panel); border:1px solid var(--edge); border-radius:10px; padding:14px; }
  .kv { display:grid; grid-template-columns:auto 1fr; gap:2px 14px; font-size:13px; }
  .kv b { color:var(--dim); font-weight:500; }
  pre { font:11px/1.45 ui-monospace,Consolas,monospace; color:var(--dim); background:#14161b;
        border-radius:6px; padding:10px; overflow:auto; flex:1; white-space:pre-wrap; }
  .pill { display:inline-block; padding:1px 8px; border-radius:10px; font-size:12px; background:#2a2e37; }
  .pill.on { background:#204428; color:#7ddf8e; }
</style>
</head>
<body>
  <div class="device">
    <h1>DEVICE</h1>
    <div class="screen"><img id="frame" src="/frame" alt="panel"></div>
    <div class="knobzone">
      <div class="knob" id="knob"></div>
      <div class="hint">drag ring = rotate · press 0.6s = tap · 2s = exit to menu</div>
      <div class="row">
        <button id="ccw">↺ CCW</button>
        <button id="tap">TAP</button>
        <button id="hold">HOLD ⏱</button>
        <button id="cw">CW ↻</button>
      </div>
    </div>
  </div>
  <div class="side">
    <div class="panel">
      <h1>POWER</h1>
      <div class="kv">
        <b>battery</b><span><input id="mv" type="number" value="4000" style="width:80px;background:#14161b;color:var(--ink);border:1px solid var(--edge);border-radius:4px;padding:2px 6px;"> mV <button id="setmv">set</button></span>
        <b>USB</b><span><label><input type="checkbox" id="usb" checked> VBUS present</label></span>
        <b>reboot</b><span><button id="boot">power-cycle</button> <span class="pill" id="boots">#1</span></span>
      </div>
    </div>
    <div class="panel" style="flex:1;display:flex;flex-direction:column;">
      <h1>STATUS · UART</h1>
      <div class="kv" id="stat"></div>
      <pre id="uart">booting…</pre>
    </div>
    <div class="hint">wheel over the screen scrolls the menu too</div>
  </div>
</body>
<script>
const $ = (id) => document.getElementById(id);
let busy = 0;
let holdTimer = null;
let acc = 0;      // knob angle accumulator (detent = 30° center-crossing)
let dragDist = 0; // total angular travel since pointerdown
const post = (p, b) => { busy++; return fetch(p, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(b||{})}).finally(() => busy--); };

// ---- frame polling: one /status per loop tick drives BOTH the frame
// refetch decision and the status panel (two pollers = 2x request volume on
// a server that shares its thread with the CPU-hungry emulator core).
// Frame refetch is gated on ramwrWords change; on a repaint stall the
// interval backs off to 250ms so idle menus cost ~4 req/s total.
let lastPaint = -1;
let stall = 0;
setInterval(async () => {
  if (busy || document.hidden) return;
  try {
    const s = await (await fetch('/status')).json();
    $('stat').innerHTML =
      '<b>state</b><span>' + (s.ready ? 'ready' : 'booting') + ' · boot #' + s.bootCount + '</span>' +
      '<b>selection</b><span>' + (s.sel ?? '–') + ' / ' + (s.files ?? '–') + ' files</span>' +
      '<b>wpm</b><span>' + (s.wpm ?? '–') + '</span>' +
      '<b>playing</b><span>' + (s.playing == null ? '–' : (s.playing ? 'yes' : 'no')) + '</span>' +
      '<b>sd</b><span>' + s.sd.cmds + ' cmds · ' + s.sd.reads + ' reads · ' + s.sd.writes + ' writes · last ' + s.sd.lastCmd + '</span>' +
      '<b>lcd</b><span>' + (s.lcd.initOk ? 'init ok' : 'init incomplete') + '</span>' +
      '<b>speed</b><span>emulated ~1/3 real-time (js core limit; pacing valid on bench)</span>';
    $('uart').textContent = s.uartTail;
    $('boots').textContent = '#' + s.bootCount;
    const painted = s.lcd.probe ? s.lcd.probe.ramwrWords : null;
    if (painted !== null && painted !== lastPaint) {
      lastPaint = painted;
      stall = 0;
      $('frame').src = '/frame?ts=' + painted;
    } else if (++stall > 4) { /* no repaint (paused/menu-idle): back off */ }
  } catch { /* server restarting; keep last frame */ }
}, 150);

// ---- knob: drag around the center = detents (angle unwraps clockwise)
let prevA = null;
let dragDir = 0; // +1/-1 once the first detent fires: a KY-040 click never
                 // "un-clicks" mid-gesture; GUI arcs that swing back posted
                 // phantom reverse detents (menu=1 then menu=0 on its own)
const knob = $('knob');
const angleOf = (e) => {
  const r = knob.getBoundingClientRect();
  return Math.atan2(e.clientY - (r.top + r.height/2), e.clientX - (r.left + r.width/2));
};
knob.addEventListener('pointerdown', (e) => {
  prevA = angleOf(e);
  dragDist = 0;
  dragDir = 0;
  knob.setPointerCapture(e.pointerId);
  // press-and-hold: 600ms without meaningful movement = shaft down; 2s = exit
  holdTimer = setTimeout(() => {
    post('/press', {holdMs: 2200});
    knob.classList.add('holding');
  }, 600);
});
knob.addEventListener('pointermove', (e) => {
  if (prevA === null) return;
  const a = angleOf(e);
  let d = a - prevA;
  while (d > Math.PI) d -= 2*Math.PI;
  while (d < -Math.PI) d += 2*Math.PI;
  dragDist += Math.abs(d);
  // 30° per detent: count CENTER-CROSSINGS, not rounded distance (rounding
  // made a slow wiggle accumulate to phantom detents and stutter the cursor)
  acc += d;
  while (acc > Math.PI/6 && dragDir >= 0) { post('/rotate', {n:1}); acc -= Math.PI/6; dragDir = 1; }
  while (acc < -Math.PI/6 && dragDir <= 0) { post('/rotate', {n:-1}); acc += Math.PI/6; dragDir = -1; }
  if (Math.abs(acc) > Math.PI/6 && ((acc > 0 && dragDir < 0) || (acc < 0 && dragDir > 0))) acc = 0; // opposite overshoot ignored
  prevA = a;
  if (dragDist > 0.35) clearTimeout(holdTimer); // moved = not a press
});
const endHold = () => { clearTimeout(holdTimer); knob.classList.remove('holding'); };
knob.addEventListener('pointerup', () => { prevA = null; acc = 0; dragDir = 0; endHold(); });
knob.addEventListener('pointerleave', () => { if (prevA !== null) { prevA = null; acc = 0; dragDir = 0; endHold(); } });
$('tap').onclick = () => post('/press');
$('hold').onclick = () => post('/press', {holdMs: 2200});
$('cw').onclick = () => post('/rotate', {n:1});
$('ccw').onclick = () => post('/rotate', {n:-1});

// ---- wheel over the screen = menu scroll
$('frame').addEventListener('wheel', (e) => { e.preventDefault(); post('/rotate', {n: e.deltaY > 0 ? 1 : -1}); }, {passive:false});

// ---- power panel
$('setmv').onclick = () => post('/power', {mv: Number($('mv').value)});
$('usb').onchange = () => post('/power', {usb: $('usb').checked});
$('boot').onclick = () => post('/boot');
document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') post('/rotate', {n:1});
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') post('/rotate', {n:-1});
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); post('/press'); }
});
</script>
</html>`;
