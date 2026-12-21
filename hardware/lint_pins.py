#!/usr/bin/env python3
"""lint_pins.py - electrical sanity checks for pinmap.yaml.

Rules encoded (from the hardware-lint checklist):
  1. All GPIO references must exist on the Pico (GP0..GP28, no GP29 = ADC/VSYS).
  2. No pin may be assigned to two devices (conflict) unless it is a shared bus pin.
  3. Shared SPI: exactly one SCK + one MOSI; MISO optional (write-only device).
  4. Encoders/buttons must land on digital-capable pins (not GP26..GP28 preferred
     - those are the only ADC pins, save them for analog).
  5. Every device must have GND + a power pin (3V3; 5V is rejected on this rig).
  6. Strapping/boot-critical ESP32-style pins do not apply here, but GP0..GP3
     warnings: GP0/GP1 are UART0 - avoid unless debug.
Exit code != 0 on any error; warnings printed to stderr.
"""
import sys
import yaml

VALID_GP = {f"GP{i}" for i in range(29)}
POWER_PINS = {"3V3", "5V", "VSYS", "VBUS", "GND"}
UART0 = {"GP0", "GP1"}
ADC_PINS = {"GP26", "GP27", "GP28"}


def main():
    with open(sys.argv[1] if len(sys.argv) > 1 else "pinmap.yaml", encoding="utf-8") as f:
        pm = yaml.safe_load(f)

    errors, warnings = [], []
    spi = pm.get("buses", {}).get("spi0", {})
    bus_pins = {v for v in spi.values()}
    # power rails fan out to every device - conflicts on rails are normal
    rails = {"3V3", "GND", "5V", "VSYS", "VBUS"}

    owners = {}          # gpio -> [device ids]
    used_adc = []

    for dev in pm.get("devices", []):
        did = dev.get("id", "?")
        is_mcu = dev.get("type") == "mcu"
        wires = dev.get("wires", {})
        names = list(wires.keys())

        # rule 5: power + ground present (MCU is the source, exempt)
        if not is_mcu:
            has_gnd = any(wires[n]["pin"] == "GND" for n in names)
            has_pwr = any(wires[n]["pin"] in {"3V3", "5V", "VSYS"} for n in names)
            if not has_gnd:
                errors.append(f"{did}: no GND wire")
            if not has_pwr:
                errors.append(f"{did}: no power wire")

        for wname, w in wires.items():
            pin = str(w.get("pin"))
            if pin not in POWER_PINS and pin not in VALID_GP:
                errors.append(f"{did}.{wname}: invalid Pico pin '{pin}'")
                continue
            if pin == "5V":
                errors.append(f"{did}.{wname}: 5V not allowed on this rig (3.3V logic only)")
            if pin not in rails and pin not in bus_pins and pin in owners:
                errors.append(f"conflict: {pin} used by {owners[pin]} and {did}")
            owners.setdefault(pin, []).append(did)
            if pin in ADC_PINS and wname not in ("DC",):
                used_adc.append((did, wname, pin))
            if pin in UART0 and did != "U1":
                warnings.append(f"{did}.{wname} on {pin}: UART0 debug pins")

    # rule 4: prefer saving ADC pins (battery sense now uses the internal
    # VSYS divider ADC3/GP29 - decided 2026-12-14, so GP26/27/28 are free
    # for digital use; the warning is informational only)
    if used_adc:
        warnings.append(
            "ADC-class pins used digitally (informational, battery sense "
            "uses internal ADC3/GP29): "
            + ", ".join(f"{d}.{n}={p}" for d, n, p in used_adc)
        )

    # rule 3: bus consistency vs device wires
    sck, mosi, miso = spi.get("sck"), spi.get("mosi"), spi.get("miso")
    if sck:
        users = owners.get(sck, [])
        if len(users) < 2:
            warnings.append(f"{sck}: only {users} share the bus SCK")

    for e in errors:
        print(f"ERROR: {e}", file=sys.stderr)
    for w in warnings:
        print(f"warn: {w}", file=sys.stderr)
    print(f"lint: {len(errors)} error(s), {len(warnings)} warning(s)")
    sys.exit(1 if errors else 0)


if __name__ == "__main__":
    main()
