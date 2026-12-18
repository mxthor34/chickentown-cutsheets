"""Scale adapters.

The indicator is expected to emit one line per sample, for example:
    ST,+0001234     (stable, 1234 g)
    US,+0001231     (unstable, 1231 g)
Adjust parse_line() / stable_tokens for the actual indicator protocol; the
rest of the agent only depends on WeightSample.
"""
import re
import time
from dataclasses import dataclass

LINE_RE = re.compile(r"^\s*(?P<status>[A-Za-z]+)[\s,]+(?P<sign>[+-]?)(?P<weight>\d+(?:\.\d+)?)\s*$")


@dataclass
class WeightSample:
    weight_g: float
    stable: bool
    raw: str


def parse_line(line, stable_tokens, unstable_tokens):
    match = LINE_RE.match(line or "")
    if not match:
        return None
    status = match.group("status").upper()
    if status in {s.upper() for s in stable_tokens}:
        stable = True
    elif status in {s.upper() for s in unstable_tokens}:
        stable = False
    else:
        return None
    weight = float(match.group("sign") + match.group("weight"))
    return WeightSample(weight_g=weight, stable=stable, raw=line.strip())


class SerialScale:
    def __init__(self, cfg):
        import serial  # pyserial, only needed for real hardware
        parity = {"N": serial.PARITY_NONE, "E": serial.PARITY_EVEN, "O": serial.PARITY_ODD}
        self.serial = serial.Serial(
            port=cfg["port"],
            baudrate=int(cfg["baudrate"]),
            bytesize=int(cfg["bytesize"]),
            parity=parity[cfg["parity"].upper()],
            stopbits=int(cfg["stopbits"]),
            timeout=1,
        )

    def read_line(self):
        raw = self.serial.readline()
        return raw.decode("ascii", "replace").strip() if raw else ""

    def close(self):
        self.serial.close()


class FileScale:
    """Simulator: replay weight lines from a text file."""

    def __init__(self, path, loop=True):
        with open(path, encoding="utf-8") as handle:
            self.lines = [line.strip() for line in handle if line.strip()]
        self.loop = loop
        self.index = 0

    def read_line(self):
        if not self.lines:
            time.sleep(0.2)
            return ""
        line = self.lines[self.index % len(self.lines)]
        self.index += 1
        time.sleep(0.05)  # approximate a real indicator's sample cadence
        if not self.loop and self.index >= len(self.lines):
            time.sleep(0.2)
        return line

    def close(self):
        pass
