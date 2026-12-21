// watch-multilang.mjs - deterministic: boot->menu->MULTILANG->60wpm->capture
// one frame per interesting word across DE/RU/ZH/AR sections.
import fs from 'node:fs';

const BASE = 'http://localhost:8787';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = async (p, b) => (await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b ?? {}) })).text();
const status = async () => (await (await fetch(BASE + '/status')).json());
const frame = async (name) => { await fetch(`${BASE}/frame?zoom=3&instant=1`).then((r) => r.arrayBuffer()).then((a) => fs.writeFileSync(`.watch/${name}.png`, Buffer.from(a))); };
fs.mkdirSync('.watch', { recursive: true });

await post('/boot');
await sleep(20000);
let s = await status();
if (!s.ready) { await sleep(15000); s = await status(); }
console.log('ready', s.ready, 'sel', s.sel);

// navigate to MULTILANG (index 5) one detent at a time
for (let i = 0; i < 6; i++) {
  await post('/rotate', { n: 1 });
  await sleep(600);
}
s = await status();
console.log('sel after rotate:', s.sel);

// open (press = select). This press also waits for playback to start.
await post('/press', { wait: 'word1' });
await sleep(2000);
s = await status();
console.log('after open: playing', s.playing);

// pause + slow to 60
await post('/press');
await sleep(1200);
for (let i = 0; i < 24; i++) { await post('/rotate', { n: -1 }); await sleep(280); }
s = await status();
console.log('wpm now:', (s.uartTail.match(/wpm=(\d+)/g) ?? ['']).slice(-1)[0]);

// resume
await post('/press');
await sleep(800);

// capture: one shot per new word; classify by expected script order.
// DE section 18 words, RU 20, ZH 12, AR 19. We shoot when uart shows a new word1.
const seen = new Set();
let shots = 0;
const t0 = Date.now();
while (shots < 26 && Date.now() - t0 < 240000) {
  const st = await status();
  const m = [...st.uartTail.matchAll(/word1:(\S+)/g)].slice(-1)[0];
  const w = m ? m[1] : '';
  if (w && !seen.has(w)) {
    seen.add(w);
    shots++;
    await frame(`${String(shots).padStart(2, '0')}_${w.replace(/[^\x20-\x7e]/g, '_').slice(0, 24)}`);
    console.log(shots, w);
  }
  await sleep(1500);
}
console.log('done', shots);
