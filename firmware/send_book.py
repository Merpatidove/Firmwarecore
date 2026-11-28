#!/usr/bin/env python3
# send_book.py — push a .txt book to the RSVP reader over serial (SOH protocol).
# Wire format (firmware): plain lines = chunks; SOH (0x01) control lines:
#   0x01 S <byte_offset>\t<title>   section row (repeatable, BEFORE the text)
#   0x01 E                           end of transmission -> start playing
#   0x01 T <idx>                     theme preset (0 night, 1 paper, 2 ocean, 3 forest)
# usage: py send_book.py --port COM4 --file book.txt [--theme 0] [--dry-run]
import argparse
import re
import sys
import time

MAX_WORDS = 1  # true RSVP: one word per chunk; core adds 1.3x/1.8x pauses
BREAK = re.compile(r'[.;:!?…,]$')
HEADING = re.compile(
    r'^(BAB\s+\S+.*|DAFTAR.*|KATA PENGANTAR.*|PKM-KI.*|ABSTRAK.*|'
    r'Pendahuluan|Tujuan|Ruang Lingkup|Konsep Pelaksanaan Program|'
    r'Luaran|Manfaat|Penutup|Simpulan|Daftar Pustaka|Lampiran.*|'
    r'Bab\s+\S+.*)$',
    re.IGNORECASE)


def clean_line(l):
    """Drop PDF-extraction garbage. Text stays UTF-8: the device renders
    full Unicode via the built-in u8g2 unifont (no transliteration)."""
    l = l.strip()
    if not l or '\ufffd' in l:
        return ''
    # device renders full Unicode (u8g2 unifont): keep UTF-8. Only drop
    # PDF-ligature private-use chars (ﬁ ﬂ) the font lacks.
    l = ''.join(c for c in l if not (0xE000 <= ord(c) <= 0xF8FF))
    l = re.sub(r'\bid(?=[A-Z])', '', l)          # idDAFTAR -> DAFTAR
    l = re.sub(r'(?:\bid\s+)+', '', l).strip()   # "id id id" page headers
    l = re.sub(r'^\d{1,3}\s+', '', l)            # leading page number
    if not l or re.search(r'\.{6,}', l):         # TOC dot leaders
        return ''
    if any(ord(c) < 32 for c in l):              # font-subset binary junk
        return ''
    if re.search(r'[\[\]{}<>~^|@#$_=+*%\\]', l):  # symbol soup from subsets
        return ''
    good = sum(1 for c in l if c.isalpha() or c == ' ')
    if good < 0.6 * len(l) or len(l) < 2:
        return ''
    return l


def is_heading(l):
    """Generic heading: short, few Title/UPPER words, no ending punctuation."""
    if not 2 < len(l) < 48 or l.endswith(('.', ',', ';', ':', '!', '?')):
        return False
    words = l.split()
    if len(words) > 7:
        return False
    caps = sum(1 for w in words if w[:1].isupper() or w[:1].isdigit())
    return caps >= max(1, len(words) - 1)


def chunk(text):
    """Same rule as webapp chunker: <=8 words, break early at phrase punct."""
    out, cur = [], []
    for w in text.split():
        cur.append(w)
        if BREAK.search(w) or len(cur) >= MAX_WORDS:
            out.append(' '.join(cur))
            cur = []
    if cur:
        out.append(' '.join(cur))
    return out


def build(a, lines):
    sections = []  # (title, text)
    cur_title, cur = '', []
    for l in lines:
        if is_heading(l):
            if cur:
                sections.append((cur_title, '\n'.join(cur)))
                cur = []
            cur_title = l
        else:
            cur.append(l)
    if cur:
        sections.append((cur_title, '\n'.join(cur)))
    if sections and not sections[0][0]:
        sections[0] = ('awal', sections[0][1])

    buf = bytearray()
    rows = []
    for title, text in sections:
        piece = ('\n'.join(chunk(text)) + '\n').encode('utf-8')
        if len(buf) + len(piece) > a.limit:
            print(f'stop: buffer penuh sebelum "{title[:30]}"')
            break
        if len(rows) < a.max_sections:
            rows.append((len(buf), title.replace('\t', ' ')[:48]))
        buf += piece
    return rows, buf


def stream_bytes(a, rows, buf):
    """The exact byte stream — serial send and --out file share this."""
    out = bytearray()
    if a.theme is not None:
        out += f'\x01T {a.theme}\n'.encode('ascii')
    for off, title in rows:
        out += f'\x01S {off}\t{title}\n'.encode('utf-8', 'replace')
    out += bytes(buf)
    out += b'\x01E\n'
    return bytes(out)


def send_to_sd(a, rows, buf):
    """USB -> board -> SD: send 0x01 W <name>, relay the stream, then E.
    Board writes every byte to the SD file; W/E framing excluded."""
    try:
        import serial
    except ImportError:
        print('butuh pyserial: pakai python PlatformIO')
        sys.exit(1)
    ser = serial.Serial()
    ser.port = a.port
    ser.baudrate = a.baud
    ser.timeout = 2
    ser.write_timeout = 10
    ser.dtr = False
    ser.rts = False
    ser.open()
    print(f'port {a.port} open')
    time.sleep(0.5)
    ser.dtr = True
    time.sleep(1.0)
    acc = b''
    deadline = time.time() + 8
    while time.time() < deadline:
        if ser.in_waiting:
            acc += ser.read(ser.in_waiting)
        if b'[rsvp] ready' in acc:
            break
        time.sleep(0.2)

    name = a.sd_name + ('' if a.sd_name.endswith('.rsvp') else '.rsvp')
    try:
        ser.write(f'\x01W /{name}\n'.encode('ascii'))
        ser.flush()
        time.sleep(0.2)
        data = stream_bytes(a, rows, buf)
        i, n = 0, len(data)
        while i < n:
            blk = data[i:i + 256]
            ser.write(blk)
            i += len(blk)
            # flow control: give the board time to hit the SD card;
            # its RX has no credit protocol, so pace at ~8KB/s worst case
            time.sleep(0.02)
        ser.flush()
        # stream already ends with 0x01E\n -> board closes the file
    except serial.SerialTimeoutException:
        print('WRITE TIMEOUT — ulangi.')
        ser.close()
        sys.exit(2)

    out = b''
    deadline = time.time() + 60  # SD write of a full book can be slow
    while time.time() < deadline:
        if ser.in_waiting:
            out += ser.read(ser.in_waiting)
        if b'[sd] wrote' in out or b'ERROR' in out:
            break
        time.sleep(0.2)
    print('device:', out[-200:])
    ser.close()
    print('DONE' if b'[sd] wrote' in out else 'NO CONFIRMATION')


def send_book(a, rows, buf):
    try:
        import serial
    except ImportError:
        print('butuh pyserial: pakai python PlatformIO')
        sys.exit(1)
    ser = serial.Serial()
    ser.port = a.port
    ser.baudrate = a.baud
    ser.timeout = 2
    ser.write_timeout = 5
    ser.dtr = False   # preset LOW: avoids the USB-serial-jtag reset wiggle
    ser.rts = False
    ser.open()
    print(f'port {a.port} open')
    time.sleep(0.5)
    ser.dtr = True    # ESP32 USB CDC gates data on DTR
    time.sleep(1.0)

    acc = b''
    deadline = time.time() + 8
    while time.time() < deadline:
        n = ser.in_waiting
        if n:
            acc += ser.read(n)
        if b'[rsvp] ready' in acc:
            break
        time.sleep(0.2)
    print('ready line:', b'[rsvp] ready' in acc)

    try:
        if a.theme is not None:
            ser.write(f'\x01T {a.theme}\n'.encode('ascii'))
            ser.flush()
            time.sleep(0.2)
        for off, title in rows:
            ser.write(f'\x01S {off}\t{title}\n'.encode('ascii'))
            ser.flush()
            time.sleep(0.01)
        i, n = 0, len(buf)
        while i < n:
            ser.write(bytes(buf[i:i + 256]))
            i += 256
            time.sleep(0.005)
        ser.flush()
        time.sleep(0.3)
        ser.write(b'\x01E\n')
        ser.flush()
        # wire-order parity with stream_bytes(): T, S rows, buf, E — keep
        # both paths in sync if the protocol ever grows (see --out).
    except serial.SerialTimeoutException:
        print('WRITE TIMEOUT — cabut-pasang kabel USB board, lalu ulangi.')
        ser.close()
        sys.exit(2)

    out = b''
    deadline = time.time() + 5
    while time.time() < deadline:
        n = ser.in_waiting
        if n:
            out += ser.read(n)
        if b'[rsvp] len=' in out:
            break
        time.sleep(0.2)
    print('device:', out[-200:])
    ser.close()
    print('DONE')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', default='COM4')
    ap.add_argument('--file', required=True)
    ap.add_argument('--baud', type=int, default=115200)
    ap.add_argument('--theme', type=int, default=None)
    ap.add_argument('--limit', type=int, default=190 * 1024,
                    help='max bytes (C6 book buffer = 192KB)')
    ap.add_argument('--max-sections', type=int, default=120)
    ap.add_argument('--dry-run', action='store_true')
    ap.add_argument('--out', default=None,
                    help='write the .rsvp file for SD cards instead of serial')
    ap.add_argument('--to-sd', action='store_true',
                    help='send over serial; board writes it to the SD card')
    ap.add_argument('--sd-name', default='book.rsvp',
                    help='filename on the SD card for --to-sd')
    ap.add_argument('--verify', default=None,
                    help='re-parse this .rsvp and diff against --file output')
    a = ap.parse_args()

    raw = open(a.file, encoding='utf-8', errors='replace').read()
    lines = [c for c in (clean_line(l) for l in raw.splitlines()) if c]
    rows, buf = build(a, lines)
    print(f'sections={len(rows)} bytes={len(buf)} limit={a.limit}')

    if a.verify:
        expected = stream_bytes(a, rows, buf)
        actual = open(a.verify, 'rb').read()
        if actual == expected:
            print(f'VERIFY OK: {a.verify} byte-identical '
                  f'({len(expected)} bytes)')
            return
        # differ: locate first mismatch for a useful message
        n = min(len(actual), len(expected))
        pos = next((i for i in range(n) if actual[i] != expected[i]), n)
        print(f'VERIFY FAIL at byte {pos}: '
              f'file {len(actual)}B vs expected {len(expected)}B')
        sys.exit(1)

    if a.out:
        data = stream_bytes(a, rows, buf)
        open(a.out, 'wb').write(data)
        print(f'wrote {a.out} ({len(data)} bytes)')
        print(f'next: py check_rsvp.py {a.out} '
              f'--expect-sections {len(rows)}')
        return

    if a.dry_run:
        for off, t in rows[:12]:
            print(f'  {off:7d}  {t}')
        if len(rows) > 12:
            print('  ...')
        return
    if a.to_sd:
        send_to_sd(a, rows, buf)
        return
    send_book(a, rows, buf)


if __name__ == '__main__':
    main()
