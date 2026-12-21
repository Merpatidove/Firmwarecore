// Virtual SPI SD card - byte-accurate state machine (CS-gated, NCR delay).
// SDHC v2.0 (block addressing). Supports: init handshake, single/multi-block
// read (CMD17/18) and single/multi-block write (CMD24/25 + CMD12 stop).
export class VirtualSD {
  csLow = false;
  private cmdBuf: number[] = [];
  private ncr = 0;
  private respQueue: number[] = [];
  private dataQueue: number[] = [];
  private mode: 'idle' | 'multiRead' | 'multiWrite' = 'idle';
  private readLba = 0;
  private writeLba = 0;
  private writeTokenSeen = false;
  private writeMulti = false;
  private writeAccept = 0; // clocks to emit 0x05 (accepted) + 0x00 (busy) + 0xff
  private dataBuf: number[] = [];
  private expectApp = false;
  private skip = 0; // swallow remaining bytes of a CMD12 frame

  sectors = new Map<number, Uint8Array>();
  stats = { cmds: 0, reads: 0, writes: 0, multiReads: 0, multiWrites: 0 };
  lastCmd = -1;

  private readonly csd = [
    0x40, 0x26, 0x00, 0x32, 0x5f, 0x5a, 0x83, 0xbe, 0xf9, 0xcf, 0x80, 0x16, 0xff, 0xd9, 0x80, 0x16,
  ];
  private readonly cid = [
    0x03, 0x53, 0x44, 0x53, 0x43, 0x32, 0x47, 0x42, 0x11, 0x22, 0x33, 0x44, 0x01, 0x00, 0x50, 0x00,
  ];

  private sector(lba: number): Uint8Array {
    return this.sectors.get(lba) ?? new Uint8Array(512);
  }

  private commitSector(lba: number, data: number[]) {
    this.sectors.set(lba, Uint8Array.from(data.slice(0, 512)));
    this.stats.writes++;
  }

  private r1(v: number) {
    this.respQueue.push(v & 0x7f);
    this.ncr = 2;
  }

  private pushBlock(lba: number) {
    const data = this.sector(lba);
    this.dataQueue.push(0xfe, ...data, 0x00, 0x00);
  }

  /** One byte clocked on MOSI while selected. Returns MISO byte. */
  byte(b: number): number {
    if (!this.csLow) {
      this.cmdBuf = [];
      this.ncr = 0;
      this.skip = 0;
      return 0xff;
    }
    if (this.skip > 0) {
      this.skip--;
      return 0xff;
    }

    // ---- block write data phase (CMD24 single / CMD25 multi) ----
    if (this.mode === 'multiWrite') {
      if (this.respQueue.length > 0) {
        if (this.ncr > 0) {
          this.ncr--;
          return 0xff;
        }
        return this.respQueue.shift() ?? 0xff;
      }
      if (this.writeAccept > 0) {
        const r = this.writeAccept === 3 ? 0x05 : this.writeAccept === 2 ? 0x00 : 0xff;
        this.writeAccept--;
        if (this.writeAccept === 0 && !this.writeMulti) this.mode = 'idle';
        return r;
      }
      if (!this.writeTokenSeen) {
        if (b === 0xfe) {
          this.writeTokenSeen = true;
          this.dataBuf = [];
        }
        return 0xff;
      }
      this.dataBuf.push(b);
      if (this.dataBuf.length === 514) {
        this.commitSector(this.writeLba, this.dataBuf);
        this.writeLba++;
        this.stats.multiWrites++;
        this.writeTokenSeen = false;
        this.dataBuf = [];
        this.writeAccept = 3;
      }
      return 0xff;
    }

    // ---- multi-block read data phase ----
    if (this.mode === 'multiRead') {
      if (this.respQueue.length > 0) {
        if (this.ncr > 0) {
          this.ncr--;
          return 0xff;
        }
        return this.respQueue.shift() ?? 0xff;
      }
      if (this.dataQueue.length === 0 && b === 0x4c) {
        // host issues CMD12 between blocks (MOSI is 0xff while streaming data)
        this.mode = 'idle';
        this.skip = 5;
        this.r1(0x00);
        return 0xff;
      }
      if (this.dataQueue.length === 0) {
        this.pushBlock(this.readLba++);
        this.stats.multiReads++;
      }
      return this.dataQueue.shift() ?? 0xff;
    }

    // ---- responses / single-block read data ----
    if (this.respQueue.length > 0) {
      if (this.ncr > 0) {
        this.ncr--;
        return 0xff;
      }
      return this.respQueue.shift() ?? 0xff;
    }
    if (this.dataQueue.length > 0) {
      return this.dataQueue.shift() ?? 0xff;
    }

    // ---- command collection ----
    if (this.cmdBuf.length > 0) {
      this.cmdBuf.push(b);
      if (this.cmdBuf.length < 6) return 0xff;
      return this.execCmd();
    }
    if ((b & 0xc0) === 0x40) {
      this.cmdBuf = [b];
      return 0xff;
    }
    return 0xff;
  }

  private execCmd(): number {
    const raw = this.cmdBuf.slice();
    const cmd = raw[0] & 0x3f;
    const arg = ((raw[1] << 24) | (raw[2] << 16) | (raw[3] << 8) | raw[4]) >>> 0;
    this.cmdBuf = [];
    this.lastCmd = cmd;
    this.stats.cmds++;

    if (cmd === 55) {
      this.expectApp = true;
      this.r1(0x01);
      return 0xff;
    }
    const isAcmd = this.expectApp;
    this.expectApp = false;

    switch (cmd) {
      case 0:
        this.r1(0x01);
        break;
      case 8: // SDHC v2.0: echo check pattern so host uses block addressing
        this.respQueue.push(0x00, raw[1], raw[2], raw[3], raw[4]);
        this.ncr = 2;
        break;
      case 9:
      case 10: {
        const blob = cmd === 9 ? this.csd : this.cid;
        this.respQueue.push(0x00, 0xfe, ...blob, 0x00, 0x00);
        this.ncr = 2;
        break;
      }
      case 12: // STOP_TRANSMISSION: also ends multi-block modes
        this.mode = 'idle';
        this.r1(0x00);
        break;
      case 13: // SEND_STATUS
        this.respQueue.push(0x00, 0x00, 0x00);
        this.ncr = 1;
        break;
      case 16:
        this.r1(0x00);
        break;
      case 17:
        this.stats.reads++;
        this.respQueue.push(0x00);
        this.ncr = 2;
        this.pushBlock(arg);
        break;
      case 18: // READ_MULTIPLE_BLOCK
        this.stats.reads++;
        this.mode = 'multiRead';
        this.readLba = arg;
        this.dataQueue = [];
        this.r1(0x00);
        break;
      case 24: // WRITE_BLOCK
        this.writeLba = arg;
        this.writeTokenSeen = false;
        this.dataBuf = [];
        this.writeMulti = false;
        this.mode = 'multiWrite';
        this.r1(0x00);
        break;
      case 25: // WRITE_MULTIPLE_BLOCK
        this.mode = 'multiWrite';
        this.writeMulti = true;
        this.writeLba = arg;
        this.writeTokenSeen = false;
        this.dataBuf = [];
        this.r1(0x00);
        break;
      case 41:
        // ACMD41 with HCS set -> SDHC ready
        this.r1(isAcmd ? 0x00 : 0x05);
        break;
      case 58: // READ_OCR: busy done + CCS=1 (SDHC)
        this.respQueue.push(0x00, 0xc0, 0x00, 0x00, 0x00);
        this.ncr = 1;
        break;
      default:
        this.r1(0x05);
    }
    return 0xff;
  }
}

// ILI9341 command tracer.
// LIMITATION: rp2040js decouples SPI byte clocks from GPIO state, so on this
// emulator the data phase always clocks with CS high / DC low regardless of
// the real panel timing (which works on hardware). We can therefore only
// verify the command/init sequence, not pixel content.
export class VirtualLCD {
  csLow = false;
  dc = false;
  private lastCmd = -1;
  cmdCounts = new Map<number, number>();
  dataBytes = 0;
  sawReset = false;
  sawSleepOut = false;
  sawDispOn = false;
  sawRamwr = false;

  // ---- framebuffer model (rotation 0) ----
  /** Panel geometry: default now the REAL 2.25" 8-pin module (76x284
   * native, mounted rotated -> 284x76 landscape). Pass w/h for the old
   * 240x320 portrait glass. */
  readonly W: number;
  readonly H: number;
  fb: Uint16Array; // RGB565
  private xs = 0;
  private xe: number;
  private ys = 0;
  private ye: number;
  private px = 0;
  private py = 0;
  constructor(w = 284, h = 76) {
    this.W = w;
    this.H = h;
    this.fb = new Uint16Array(w * h);
    this.xe = w - 1;
    this.ye = h - 1;
  }
  windowWrites = 0; // ++ per completed address-window fill (flush marker)
  pixelsPut = 0; // total px decoded (dev probe)
  maxWin = { x0: 0, x1: 0, y0: 0, y1: 0 }; // union of all windows (dev probe)
  trace: number[] = []; // [caset, raset, ramwr...] command sequence sample
  wins: string[] = []; // first few address windows (dev probe)
  private hi = true; // RGB565 arrives MSB-first
  private cur = 0;
  private pixelMode = false; // RAMWR payload streaming
  /** true while RAMWR pixel streaming is active (device probe uses it) */
  get pixelModePublic() { return this.pixelMode; }
  private cmdDataLeft = 0; // CASET/RASET params = 4 bytes
  private cmdBuf: number[] = [];

  pixel(x: number, y: number): number {
    return this.fb[y * this.W + x]!;
  }

  /** Live decoder state for draw forensics (where did the pixels go?). */
  dbg() {
    return {
      xs: this.xs, xe: this.xe, ys: this.ys, ye: this.ye, px: this.px, py: this.py,
      lastCmd: this.lastCmd, pixelMode: this.pixelMode, cmdDataLeft: this.cmdDataLeft,
      dc: this.dc, csLow: this.csLow,
    };
  }

  /** 16-bit DSS phase (Arduino_GFX pixel mode): one SSPDR write = one full
   * RGB565 pixel; commands ride the low byte; CASET/RASET params arrive
   * packed 2 bytes per write (big-endian). */
  word16(v: number): void {
    if (!this.dc) {
      const c = v & 0xff;
      this.lastCmd = c;
      this.cmdDataLeft = c === 0x2a || c === 0x2b ? 4 : 0;
      this.pixelMode = c === 0x2c;
      this.hi = true;
      this.cmdBuf = [];
      if (c === 0x11) this.sawSleepOut = true;
      if (c === 0x29) this.sawDispOn = true;
      if (c === 0x2c) this.sawRamwr = true;
      return;
    }
    if (this.cmdDataLeft > 0) {
      const take = Math.min(2, this.cmdDataLeft);
      if (take >= 1) this.cmdBuf.push((v >> 8) & 0xff);
      if (take >= 2) this.cmdBuf.push(v & 0xff);
      this.cmdDataLeft -= take;
      if (this.cmdDataLeft === 0) this.setWindow();
      return;
    }
    if (this.pixelMode) this.putPixel(v & 0xffff);
  }

  private setWindow() {
    if (this.lastCmd === 0x2a) {
      this.xs = (this.cmdBuf[0]! << 8) | this.cmdBuf[1]!;
      this.xe = (this.cmdBuf[2]! << 8) | this.cmdBuf[3]!;
    } else if (this.lastCmd === 0x2b) {
      this.ys = (this.cmdBuf[0]! << 8) | this.cmdBuf[1]!;
      this.ye = (this.cmdBuf[2]! << 8) | this.cmdBuf[3]!;
    }
    this.px = this.xs;
    this.py = this.ys;
    if (this.wins.length < 6) this.wins.push(`${this.xs}-${this.xe}/${this.ys}-${this.ye}`);
    if (this.xe - this.xs >= this.maxWin.x1 - this.maxWin.x0) {
      this.maxWin = { x0: this.xs, x1: this.xe, y0: this.ys, y1: this.ye };
    }
    this.cmdBuf = [];
  }

  private putPixel(c: number) {
    this.put(this.px, this.py, c);
    this.pixelsPut++;
    if (++this.px > this.xe) {
      this.px = this.xs;
      if (++this.py > this.ye) {
        this.py = this.ys;
        this.windowWrites++;
      }
    }
  }

  private put(x: number, y: number, v: number) {
    if (x < 0 || x >= this.W || y < 0 || y >= this.H) return;
    this.fb[y * this.W + x] = v;
  }

  byte(b: number): number {
    if (!this.csLow) return 0;
    if (this.dc) {
      this.dataBytes++;
      if (this.cmdDataLeft > 0) {
        // CASET(0x2A)/RASET(0x2B) 4 parameter bytes
        this.cmdBuf.push(b);
        if (--this.cmdDataLeft === 0) {
          if (this.lastCmd === 0x2a) {
            this.xs = (this.cmdBuf[0]! << 8) | this.cmdBuf[1]!;
            this.xe = (this.cmdBuf[2]! << 8) | this.cmdBuf[3]!;
          } else if (this.lastCmd === 0x2b) {
            this.ys = (this.cmdBuf[0]! << 8) | this.cmdBuf[1]!;
            this.ye = (this.cmdBuf[2]! << 8) | this.cmdBuf[3]!;
          }
          this.px = this.xs;
          this.py = this.ys;
          if (this.wins.length < 6) this.wins.push(`${this.xs}-${this.xe}/${this.ys}-${this.ye}`);
          if (this.xe - this.xs >= this.maxWin.x1 - this.maxWin.x0) {
            this.maxWin = { x0: this.xs, x1: this.xe, y0: this.ys, y1: this.ye };
          }
          this.cmdBuf = [];
        }
        return 0;
      }
      if (this.pixelMode) {
        // RAMWR pixel stream: RGB565 MSB-first, fill window L->R, T->B
        if (this.hi) {
          this.cur = b;
          this.hi = false;
          return 0;
        }
        this.hi = true;
        this.pixelsPut++;
        this.put(this.px, this.py, ((this.cur << 8) | b) & 0xffff);
        if (++this.px > this.xe) {
          this.px = this.xs;
          if (++this.py > this.ye) {
            this.py = this.ys;
            this.windowWrites++; // window completed (flush point)
          }
        }
        return 0;
      }
      if (this.lastCmd >= 0) {
        this.cmdCounts.set(this.lastCmd, (this.cmdCounts.get(this.lastCmd) ?? 0) + 1);
        this.lastCmd = -1;
      }
      return 0;
    }
    // command byte
    this.lastCmd = b;
    this.cmdDataLeft = b === 0x2a || b === 0x2b ? 4 : 0;
    this.pixelMode = b === 0x2c;
    this.hi = true;
    if (b === 0x2a || b === 0x2b || b === 0x2c) this.trace.push(b);
    switch (b) {
      case 0x01:
        this.sawReset = true;
        break;
      case 0x11:
        this.sawSleepOut = true;
        break;
      case 0x29:
        this.sawDispOn = true;
        break;
      case 0x2c:
        this.sawRamwr = true;
        break;
    }
    return 0;
  }
}
