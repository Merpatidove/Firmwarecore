// Holistic rig sim: RSVP-app firmware UF2 + virtual SD (FAT16) + virtual LCD
// + encoder/shaft GPIO injection + UART assertions. Exit 0 = all pass.
// Usage: npx tsx rig-sim.ts <firmware.uf2>
import * as fs from 'fs';
import { decodeBlock } from 'uf2';
import { Simulator, GPIOPinState } from 'rp2040js';
import { bootromB1 } from './bootrom.js';
import { VirtualSD, VirtualLCD } from './virtual-sd.js';
import { buildFat16Volume, writeFileToVolume } from './fat16.js';
import { writePng } from './png.js';

const uf2 = process.argv[2] ?? '../pico_sim/.pio/build/pico/firmware.uf2';

// rp2040js logs unimplemented-peripheral warnings straight to stdout; keep
// the assertion output readable (boot-time XIP/SIO noise is expected).
const origWrite = process.stdout.write.bind(process.stdout);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
process.stdout.write = (chunk: any, ...rest: any[]) => {
  const s = typeof chunk === 'string' ? chunk : String(chunk);
  if (/\[CortexM0Core\]|\[IO_QSPI_BASE\]|\[SSI\]|\[RP2040\]|Read from invalid|Opcode: 0xffff/.test(s))
    return true;
  return origWrite(chunk, ...rest);
};

// ---------------- virtual bus devices ----------------
// The CARD persists across power cycles (same sector Map handed to each
// fresh chip instance below); the CHIP does not (fresh Simulator per boot).
const sd = new VirtualSD();
const lcd = new VirtualLCD();
for (const [lba, data] of buildFat16Volume()) sd.sectors.set(lba, data);

// Seed the card with RSVP books: one small (drives assertions), two long
// (proves listing beyond one). SOH wire format = the same bytes the device
// parses from serial (rs_feed): chunk lines + 0x01 control lines.
const BOOK = [
  '\x01T 1',
  '\x01S 40\tChapter One',
  'the quick brown fox jumps over lazy dog while stars ignite above distant quiet mountains'.split(' '),
  '\x01S 400\tChapter Two',
  'silver rivers carve deep valleys beneath ancient sleeping forests forever'.split(' '),
  '\x01E',
].flat().join('\n') + '\n';
const LONG1 = ['\x01E', ...Array(120).fill('alpha')].join('\n') + '\n';
const LONG2 = ['\x01E', ...Array(120).fill('bravo')].join('\n') + '\n';
writeFileToVolume(sd.sectors, 'STORY.RSVP', BOOK);
writeFileToVolume(sd.sectors, 'BETA1.RSVP', LONG1);
writeFileToVolume(sd.sectors, 'BETA2.RSVP', LONG2);

let uart = '';
let simulator: Simulator;
let mcu: any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** One boot = one fresh chip. Card contents (sd.sectors) survive reboots. */
function boot() {
  simulator = new Simulator();
  mcu = simulator.rp2040;
  mcu.loadBootrom(bootromB1);

  const raw = fs.readFileSync(uf2);
  for (let i = 0; i < Math.floor(raw.length / 512); i++) {
    const { flashAddress, payload } = decodeBlock(raw.subarray(i * 512, i * 512 + 512));
    const off = flashAddress - 0x10000000;
    if (off >= 0 && off + payload.length <= mcu.flash.length) {
      mcu.flash.set(payload, off);
    }
  }

  mcu.spi[0].onTransmit = (value: number) => {
    if (sd.csLow) mcu.spi[0].completeTransmit(sd.byte(value));
    else mcu.spi[0].completeTransmit(0xff); // LCD ignores RX; fed below
  };

  // LCD decoder fed at the SSPDR register write (offset 0x08): catches BOTH
  // CPU FIFO pushes and DMA bulk transfers (Arduino_GFX sends pixel frames
  // via DMA, which never fires rp2040js's per-byte onTransmit - frames
  // silently bypassed the old decoder path). No completeTransmit here:
  // calling it mid-write derails SD init timing; LCD never reads.
  const spi0 = mcu.spi[0];
  const origWrite32 = spi0.writeUint32.bind(spi0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (mcu as any).spiProbe = { sspdr: 0, lcd: 0, sd: 0, other: 0 };
  const probe = (mcu as any).spiProbe;
  spi0.writeUint32 = (offset: number, value: number) => {
    if ((offset & 0xfff) === 0x08) {
      probe.sspdr++;
      if (value > 0xff) probe.wide++;
      if (lcd.csLow) {
        probe.lcd++;
        if (spi0.dataBits === 8) lcd.byte(value & 0xff);
        else if (spi0.dataBits === 16) lcd.word16(value & 0xffff);
        else probe.other++;
      } else if (sd.csLow) probe.sd++;
    }
    origWrite32(offset, value);
  };

  mcu.gpio[5].addListener((s: unknown) => (sd.csLow = s === GPIOPinState.Low));
  mcu.gpio[27].addListener((s: unknown) => (lcd.csLow = s === GPIOPinState.Low));
  mcu.gpio[26].addListener((s: unknown) => (lcd.dc = s !== GPIOPinState.Low));

  mcu.uart[0].onByte = (v: number) => {
    uart += String.fromCharCode(v);
  };

  // rp2040js does not model pull-ups: without an external drive every input
  // reads LOW. Real rig has INPUT_PULLUP on A/B/SW - pre-drive HIGH (idle).
  for (const p of [2, 3, 13]) mcu.gpio[p].setInputValue(true);
  // VBUS (GP24) HIGH = USB/bench power present. VSYS divider (ADC3): 1655
  // raw = 4.0 V on the pack (1655 * 3300 * 3 / 4095 ~ 3999 mV).
  mcu.gpio[24].setInputValue(true);
  mcu.adc.channelValues[3] = 1655;

  // BLK (GP6) observer: firmware drops backlight ONLY around SD-write save
  // bursts (brownout defense of record) - count low transitions per boot.
  blkDrops = 0;
  mcu.gpio[6].addListener((s: unknown) => {
    if (s === GPIOPinState.Low) blkDrops++;
  });

  mcu.core.PC = 0x10000000;
  simulator.execute();
}
let blkDrops = 0;

boot();

// ---------------- encoder + shaft injection ----------------
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One detent CW: idle 11->10->00->01->11 (KY-040 with pull-ups); table = +4.
async function detents(n: number) {
  for (let i = 0; i < n; i++) {
    for (const [a, b] of [[1, 0], [0, 0], [0, 1], [1, 1]] as const) {
      mcu.gpio[2].setInputValue(a === 1);
      mcu.gpio[3].setInputValue(b === 1);
      await sleep(4);
    }
  }
}
// Shaft press: SW (GP13) low ~300ms (real-knob press through 30ms debounce).
// pressUntil holds the level until the firmware CONFIRMS on uart - a fixed
// 300ms pulse races setup()/loop() because emulated time lags wall time.
async function press(ms = 300) {
  mcu.gpio[13].setInputValue(false);
  await sleep(ms);
  mcu.gpio[13].setInputValue(true);
  await sleep(50);
}
async function pressUntil(pred: () => boolean, timeoutMs = 8000) {
  mcu.gpio[13].setInputValue(false);
  const t0 = Date.now();
  while (!pred() && Date.now() - t0 < timeoutMs) await sleep(50);
  // Hold past the firmware's 400ms tap window (emulated ~= wall while
  // paused/DMA idle) so the release edge doesn't count as a resume-tap.
  await sleep(700);
  mcu.gpio[13].setInputValue(true);
  await sleep(50);
}
const results: Array<{ name: string; pass: boolean; info: string }> = [];
const check = (name: string, pass: boolean, info = '') => {
  results.push({ name, pass, info });
  console.log(`  ${pass ? 'PASS' : 'FAIL'}  ${name}${info ? ' — ' + info : ''}`);
};

const finish = () => {
  simulator.stop();
  const failed = results.filter((r) => !r.pass).length;
  console.log(
    `\nrig-sim: ${failed} failure(s) | SD: ${sd.stats.cmds} cmds, ${sd.stats.reads} reads, ` +
      `${sd.stats.writes} writes (${sd.stats.multiReads} multi-read, ${sd.stats.multiWrites} multi-write) | ` +
      `LCD: init seq ${lcd.sawSleepOut && lcd.sawDispOn && lcd.sawRamwr ? 'ok' : 'INCOMPLETE'} | ` +
      `UART: ${uart.length} bytes`,
  );
  fs.writeFileSync('uart-capture.txt', uart);
  process.exit(failed > 0 ? 1 : 0);
};

console.log('== rig-sim (holistic, RSVP app) ==');

// Event-driven driver: emulated firmware time lags wall time (the JS core is
// slow), so fixed-wall timers between actions are flaky. Advance on OBSERVED
// uart events; wall time is used only for hold-windows (pause frozen check).
const words = () => (uart.match(/\[rsvp\] word1:/g) ?? []).length;
const lastWpm = () => {
  const m = uart.match(/\[rsvp\] wpm=(\d+)/g);
  return m ? Number(m[m.length - 1].match(/\d+/)![0]) : 0;
};
type Step = { when: () => boolean; check?: () => void; act?: () => void };
const steps: Step[] = [
  { when: () => /\[rsvp\] menu=0 files=3/.test(uart),
    check: () => {
      // boot asserts (were on a 12s timer; the 284x76 panel paints so fast
      // the run finished before it fired - tie them to events instead)
      check('firmware booted (uart "[rig] boot")', uart.includes('[rig] boot'));
      check('SD card mounted by firmware (sd=ok)', uart.includes('[rig] sd=ok'), uart.match(/\[rig\] sd=\w+/)?.[0] ?? 'none');
      check('SD command handshake ran', sd.stats.cmds >= 5, `${sd.stats.cmds} cmds, last=CMD${sd.lastCmd}`);
      check('LCD initialized (SLPOUT + DISPON + RAMWR)', lcd.sawSleepOut && lcd.sawDispOn && lcd.sawRamwr);
      check('menu listed the books', true, uart.match(/\[rsvp\] menu=\d+ files=\d+/)?.[0] ?? 'none');
    },
    act: () => {
      // battery corner label must be drawn (non-bg pixels in top-right corner)
      const t = setInterval(() => {
        if (!uart.includes('[rig] ready')) return;
        clearInterval(t);
        // corner label region: top-right of the 284x76 landscape panel
        let n = 0;
        for (let y = 0; y < 10; y++) for (let x = 218; x < 284; x++) { const v = lcd.pixel(x, y); if (v !== 0x841 && v !== 0) n++; }
        check('battery/USB corner label drawn on menu', n >= 15, `${n} label px`);
        snap('01-menu');
        void pressUntil(() => /\[rsvp\] open=/.test(uart));
      }, 100);
    } },
  { when: () => /\[rsvp\] open=STORY\.RSVP/.test(uart) && /\[rsvp\] st=1/.test(uart),
    check: () => check('book selected + playback started', true, uart.match(/\[rsvp\] open=\S+/)?.[0] ?? 'none') },
  { when: () => words() >= 3,
    check: () => {
      const w1 = uart.match(/\[rsvp\] word1:(\S+)/) ?? [];
      check('first word is the real stream head (no SOH bytes)', w1[1] === 'the', w1[1] ?? 'none');
      check('playback streamed parsed words', words() >= 3, `${words()} words, last=${(uart.match(/\[rsvp\] word1:\S+/g) ?? []).slice(-1)}`);
    },
    act: () => { snap('02-play'); void detents(2); } },
  { when: () => lastWpm() > 300,
    check: () => {
      const wpms = (uart.match(/\[rsvp\] wpm=(\d+)/g) ?? []).map((s) => Number(s.match(/\d+/)![0]));
      check('encoder trims wpm during playback', wpms.length > 0 && wpms[wpms.length - 1] > 300, wpms.join(',') || 'none');
    },
    act: () => { snap('03-wpm'); void pressUntil(() => /playing=0/.test(uart)); } },
  { when: () => /playing=0/.test(uart),
    check: () => {
      const st = (uart.match(/\[rsvp\] st=[^\r\n]*/g) ?? []).find((l) => /playing=0/.test(l));
      check('shaft press pauses playback (playing=0)', !!st, st?.trim() ?? 'none');
      snap('04-paused');
    } },
];
let stepIdx = 0;
let pauseWords: number | null = null;
let pauseAt = 0;
let resumed = false;
let resumeAt = 0;
let uart2 = 0;
let phase2 = false;
let phase2Started = false;
let checkedResume = false;
let p2t0 = 0;
let p2step = 0;
// ---------------- screen preview (OB-5: pixels observable) ----------------
// UI/UX preview without flashing: the DRIVER snapshots at semantic moments
// (uart line proves the render completed just before). Every pixel is the
// actual RGB565 the firmware sent over SPI.
import * as path from 'path';
import { fileURLToPath } from 'url';
const PREVIEW_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'previews');
fs.mkdirSync(PREVIEW_DIR, { recursive: true });
const snap = (label: string) => {
  // Menu snaps are immediate (setup() finished both draws before [rig]
  // ready); playback snaps defer 600ms so the emulated firmware finishes
  // the word/status glyph writes. gamma 2.2 keeps dark themes legible.
  const fire = () => {
    const f = path.join(PREVIEW_DIR, `${label}.png`);
    writePng(f, lcd.fb, lcd.W, lcd.H, 2.2);
    // 4x zoom of the top-right corner: battery label is 6x8px text,
    // unreadable at full-size scale
    writePng(`${f.slice(0, -4)}-corner.png`, lcd.fb, lcd.W, lcd.H, 2.2, 4, [lcd.W - 70, 0, lcd.W - 1, 9]);
    console.log(`  [preview] ${label}.png +corner (${lcd.W}x${lcd.H})`);
  };
  // reboot menus are settled (post-[rig] ready); phase-1 menu must WAIT for
  // [rig] ready (its uart trigger prints between the two draw_menu passes);
  // streaming frames defer so the word/status glyphs finish writing
  if (label === '01-menu') {
    const t = setInterval(() => {
      if (uart.includes('[rig] ready')) {
        clearInterval(t);
        fire();
      }
    }, 100);
  } else if (label.includes('reboot')) fire();
  else setTimeout(fire, 600);
};

const pump = setInterval(() => {
  if (stepIdx < steps.length) {
    const s = steps[stepIdx];
    if (s.when()) {
      s.check?.();
      s.act?.();
      stepIdx++;
      if (stepIdx === steps.length) pauseAt = Date.now();
    }
    return;
  }
  // after pause observed: hold 1.2s wall, require zero new words, resume
  if (pauseWords === null) {
    pauseWords = words();
    return;
  }
  if (!resumed && Date.now() - pauseAt > 1200) {
    const frozen = words();
    check('stream frozen while paused (no new words)', frozen === pauseWords, `${pauseWords} -> ${frozen}`);
    resumed = true;
    resumeAt = Date.now();
    void press(); // resume
    return;
  }
  if (phase2) {
    const u = uart.slice(uart2);
    if (p2step === 0 && /\[rig\] ready/.test(u)) {
      p2step = 1;
      snap('05-menu-reboot');
      void pressUntil(() => (uart.slice(uart2).match(/\[rsvp\] open=/g) ?? []).length >= 1);
    } else if (p2step === 1 && /\[rsvp\] word1:/.test(u)) {
      // gate on the first RESUMED word actually rendering (st=1 logs at
      // select time, a full word-interval before word1 arrives)
      p2step = 2;
      const res = /\[rsvp\] resume@\d+/.test(u);
      const w1 = u.match(/\[rsvp\] word1:(\S+)/) ?? [];
      check('reboot: state restored (resume@ instead of restart)', res, u.match(/\[rsvp\] resume@\d+/)?.[0] ?? 'none');
      check('reboot: playback resumes mid-book (not "the")', !!w1[1] && w1[1] !== 'the', w1[1] ?? 'none');
      check('save gated the backlight (BLK dropped at pause)', blkDrops >= 1, `${blkDrops} BLK low transition(s) since boot`);
      snap('06-resume-reboot');
      clearInterval(pump);
      setTimeout(finish, 800); // let the resume snap flush before exit
    } else if (Date.now() - p2t0 > 30000) {
      check('phase2 completed', false, `p2step=${p2step}`);
      clearInterval(pump);
      finish();
    }
    return;
  }
  if (resumed && Date.now() - resumeAt > 1500) {
    if (!checkedResume) {
      checkedResume = true;
      const after = words();
      const last = (uart.match(/\[rsvp\] word1:\S+/g) ?? []).slice(-1)[0];
      check('resume advances playback (new words after pause)', after > pauseWords, `${pauseWords} -> ${after}, ${last ?? 'none'}`);
    }
    // ---- phase 2: power-cycle (fresh chip, same card + RSVP.SAV) ----
    if (!phase2Started) {
      phase2Started = true;
      simulator.stop();
      uart2 = uart.length; // phase-2 events are matched beyond this boundary
      p2t0 = Date.now();
      boot();
      phase2 = true;
    }
    return;
  }
}, 150);
setTimeout(() => {
  clearInterval(pump);
  check('driver completed all steps', false, `stuck at step ${stepIdx}/${steps.length}`);
  finish();
}, 75000);
