// rig-device.ts — the virtual rig as a long-lived, INTERACTIVE device for
// the GUI server. Same chip/SD/LCD/encoder wiring as rig-sim.ts (that file
// stays the frozen 16/16 verification harness; do not refactor it onto this).
// Card contents persist across power cycles; the chip does not.
import * as fs from 'fs';
import { decodeBlock } from 'uf2';
import { Simulator, GPIOPinState } from 'rp2040js';
import { bootromB1 } from './bootrom.js';
import { VirtualSD, VirtualLCD } from './virtual-sd.js';
import { buildFat16Volume, writeFileToVolume } from './fat16.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RigDevice {
  sd = new VirtualSD();
  lcd = new VirtualLCD();
  uart = '';
  bootCount = 0;
  ready = false;
  probe = { sspdr: 0, lcd8: 0, lcd16: 0, otherDss: 0, ramwrWords: 0 };
  private bootUartStart = 0;
  private simulator!: Simulator;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private mcu: any;
  private uf2: string;
  // GPIO sequences (detents, press) must never interleave: serialize them.
  private queue: Promise<void> = Promise.resolve();

  constructor(uf2: string) {
    this.uf2 = uf2;
    for (const [lba, data] of buildFat16Volume()) this.sd.sectors.set(lba, data);
    const BOOK = [
      '\x01T 1',
      '\x01S 40\tChapter One',
      'the quick brown fox jumps over lazy dog while stars ignite above distant quiet mountains'.split(' '),
      '\x01S 400\tChapter Two',
      'silver rivers carve deep valleys beneath ancient sleeping forests forever'.split(' '),
      '\x01E',
    ].flat().join('\n') + '\n';
    // real books (bench-feel sessions). Seeding order = FAT root order =
    // menu order: demian FIRST (user default = boot selection). Absent
    // files just skip.
    for (const [src, name] of [
      ['demian.rsvp', 'DEMIAN.RSVP'],
      ['emil.rsvp', 'EMIL.RSVP'],
      ['kafka.rsvp', 'KAFKA.RSVP'],
      ['lottchen.rsvp', 'LOTTCH.RSVP'],
      ['pkm.rsvp', 'PKM.RSVP'],
      ['multilang.rsvp', 'MULTILANG.RSVP'],
    ] as const) {
      try {
        writeFileToVolume(this.sd.sectors, name, fs.readFileSync(`C:/Users/ThinkPad/Downloads/${src}`, 'latin1'));
      } catch { /* not on this machine */ }
    }
    writeFileToVolume(this.sd.sectors, 'STORY.RSVP', BOOK);
    // harness fixtures: deterministic one-word streams for assert runs
    writeFileToVolume(this.sd.sectors, 'BETA1.RSVP', ['\x01E', ...Array(120).fill('alpha')].join('\n') + '\n');
    writeFileToVolume(this.sd.sectors, 'BETA2.RSVP', ['\x01E', ...Array(120).fill('bravo')].join('\n') + '\n');
    this.boot();
  }

  boot() {
    this.ready = false;
    this.bootUartStart = this.uart.length;
    this.bootCount++;
    const simulator = this.simulator = new Simulator();
    const mcu = this.mcu = simulator.rp2040;
    mcu.loadBootrom(bootromB1);
    const raw = fs.readFileSync(this.uf2);
    for (let i = 0; i < Math.floor(raw.length / 512); i++) {
      const { flashAddress, payload } = decodeBlock(raw.subarray(i * 512, i * 512 + 512));
      const off = flashAddress - 0x10000000;
      if (off >= 0 && off + payload.length <= mcu.flash.length) mcu.flash.set(payload, off);
    }
    mcu.spi[0].onTransmit = (value: number) => {
      if (this.sd.csLow) mcu.spi[0].completeTransmit(this.sd.byte(value));
      else mcu.spi[0].completeTransmit(0xff);
    };
    // LCD decoder on SSPDR writes (catches DMA frames); see rig-sim.ts.
    const spi0 = mcu.spi[0];
    const origWrite32 = spi0.writeUint32.bind(spi0);
    this.probe = { sspdr: 0, lcd8: 0, lcd16: 0, otherDss: 0, ramwrWords: 0 };
    const probe = this.probe;
    spi0.writeUint32 = (offset: number, value: number) => {
      if ((offset & 0xfff) === 0x08) {
        probe.sspdr++;
        if (this.lcd.csLow) {
          if (spi0.dataBits === 8) { probe.lcd8++; this.lcd.byte(value & 0xff); }
          else if (spi0.dataBits === 16) { probe.lcd16++; this.lcd.word16(value & 0xffff); if (this.lcd.pixelModePublic) probe.ramwrWords++; }
          else probe.otherDss++;
        }
      }
      origWrite32(offset, value);
    };
    mcu.gpio[5].addListener((s: unknown) => (this.sd.csLow = s === GPIOPinState.Low));
    mcu.gpio[27].addListener((s: unknown) => (this.lcd.csLow = s === GPIOPinState.Low));
    mcu.gpio[26].addListener((s: unknown) => (this.lcd.dc = s !== GPIOPinState.Low));
    mcu.uart[0].onByte = (v: number) => {
      this.uart += String.fromCharCode(v);
      if (!this.ready && this.uart.slice(this.bootUartStart).includes('[rig] ready')) this.ready = true;
    };
    // Real rig has INPUT_PULLUP on A/B/SW; rp2040js models no pull-ups.
    for (const p of [2, 3, 13]) mcu.gpio[p].setInputValue(true);
    mcu.gpio[24].setInputValue(true); // VBUS present
    this.setBatteryMv(4000);
    mcu.core.PC = 0x10000000;
    simulator.execute();
  }

  powerCycle() {
    this.simulator.stop();
    this.boot();
  }

  /** Live CPU state for hang forensics (device keeps executing while hung). */
  coreState() {
    const c = this.mcu.core;
    return { pc: c.PC, lr: c.LR, sp: c.SP, xpsr: c.xPSR };
  }

  /** ADC3 raw for a VSYS millivolt reading (internal /3 divider, 3.3V ref). */
  setBatteryMv(mv: number) {
    this.mcu.adc.channelValues[3] = Math.round((mv * 4095) / 9900);
  }

  setUSB(present: boolean) {
    this.mcu.gpio[24].setInputValue(present);
  }

  /** Queue ±n detents (KY-040 4-phase quadrature, 4ms/phase). */
  rotate(n: number) {
    const cw = n > 0;
    this.queue = this.queue.then(async () => {
      for (let i = 0; i < Math.abs(n); i++) {
        for (const [a, b] of cw ? ([[1, 0], [0, 0], [0, 1], [1, 1]] as const) : ([[0, 1], [0, 0], [1, 0], [1, 1]] as const)) {
          this.mcu.gpio[2].setInputValue(a === 1);
          this.mcu.gpio[3].setInputValue(b === 1);
          await sleep(4);
        }
      }
    }).catch(() => {});
  }

  /** Tear-free framebuffer copy: the core mutates fb across event-loop
   * turns (fillScreen/DMA stretched over many JS turns), so a single
   * snapshot catches mid-fill torn frames - the GUI showed the battery
   * corner flashing every word (label is redrawn AFTER each fillScreen).
   * Two equal consecutive copies with a gap = the panel is between
   * repaints; serve that. */
  async stableFrame(tries = 10): Promise<Uint16Array> {
    let prev = this.lcd.fb.slice();
    for (let i = 0; i < tries; i++) {
      await sleep(4);
      const cur = this.lcd.fb.slice();
      let same = cur.length === prev.length;
      if (same) for (let j = 0; j < cur.length; j++) if (cur[j] !== prev[j]) { same = false; break; }
      if (same) return cur;
      prev = cur;
    }
    return prev; /* repaint never pauses: best effort */
  }

  /** Shaft press: hold SW low until firmware confirms the debounced edge
   * ("[sw] edge stable=1"). A fixed wall hold loses presses during playback
   * (emulated time crawls while DMA pumps, so 30ms debounce needs a long
   * hold - found by the GUI, which pressed exactly like a user does).
   * holdMs: keep SW low for ~that long AFTER the edge (emulated ms lag means
   * wall hold >> firmware ms; ~14x observed). 0 = release right after edge
   * (tap). Optional pred extends the hold until a uart line appears. */
  press(holdMs = 0, pred?: () => boolean) {
    this.queue = this.queue.then(async () => {
      const mark = this.uart.length;
      this.mcu.gpio[13].setInputValue(false);
      const t0 = Date.now();
      while (Date.now() - t0 < 6000) {
        const u = this.uart.slice(mark);
        if (u.includes('edge stable=1') && (!pred || pred())) break;
        await sleep(30);
      }
      if (holdMs > 0) {
        // emulated millis() crawls (~14x wall) while DMA-heavy; hold in wall
        // time scaled up so the firmware sees >=holdMs emulated ms. Break on
        // hold-exit ONLY if it appeared after this press began (uart from
        // `mark`), never on stale lines from earlier presses (bench: once
        // one hold-exit had ever been logged, every later hold released
        // instantly and exit became impossible).
        const w0 = Date.now();
        while (Date.now() - w0 < holdMs * 14 && Date.now() - t0 < 20000) {
          if (this.uart.slice(mark).includes('hold-exit')) break;
          await sleep(30);
        }
      }
      this.mcu.gpio[13].setInputValue(true);
      await sleep(50);
    }).catch(() => {});
  }

  sinceBoot() {
    return this.uart.slice(this.bootUartStart);
  }

  status() {
    const u = this.sinceBoot();
    const sts = [...u.matchAll(/\[rsvp\] st=\d+ sel=(-?\d+) files=\d+ wpm=(\d+) playing=(\d+)/g)];
    const menus = [...u.matchAll(/\[rsvp\] menu=(-?\d+) files=(\d+)/g)];
    // take whichever line is NEWEST by position: after a park, the last
    // st= (sel=5, playing=0) predates later menu= moves - trusting st=
    // blindly reports a stale cursor (bench: sel stuck at 5 on screen).
    const st = sts.length && (!menus.length || sts[sts.length - 1].index! > menus[menus.length - 1].index!) ? sts[sts.length - 1] : undefined;
    const menu = menus.length && (!st || menus[menus.length - 1].index! > st.index!) ? menus[menus.length - 1] : undefined;
    // wpm has its own line on every detent; the st= line only logs on
    // state changes, so wpm from st= lags after a knob trim during play.
    const wm = [...u.matchAll(/\[rsvp\] wpm=(\d+)/g)].pop();
    return {
      ready: this.ready,
      bootCount: this.bootCount,
      wpm: wm ? Number(wm[1]) : (st ? Number(st[2]) : null),
      playing: st ? st[3] === '1' : null,
      sel: st ? Number(st[1]) : (menu ? Number(menu[1]) : null),
      files: menu ? Number(menu[2]) : null,
      sd: {
        cmds: this.sd.stats.cmds, reads: this.sd.stats.reads, writes: this.sd.stats.writes,
        lastCmd: `CMD${this.sd.lastCmd}`,
      },
      lcd: { initOk: this.lcd.sawSleepOut && this.lcd.sawDispOn && this.lcd.sawRamwr, probe: this.probe, windowWrites: this.lcd.windowWrites },
      uartTail: u.slice(-1500),
    };
  }
}
