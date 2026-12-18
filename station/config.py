"""Config loading for the weigh station agent. JSON only; no third-party deps."""
import json
import os

DEFAULTS = {
    "supabase_url": "",
    "supabase_anon_key": "",
    "station_code": "SCALE-01",
    "station_user_email": "",
    "station_user_password": "",
    "operator_initials": "",
    "establishment_no": "",
    "weight_unit": "lb",
    "scale": {
        "type": "serial",
        "port": "/dev/ttyUSB0",
        "baudrate": 9600,
        "bytesize": 8,
        "parity": "N",
        "stopbits": 1,
        "poll_interval_s": 0.2,
        "stable_tokens": ["ST", "S", "STA"],
        "unstable_tokens": ["US", "U", "UNS"],
    },
    "printer": {"host": "192.168.1.50", "port": 9100},
    "settle_samples": 4,
    "settle_tolerance_g": 2.0,
    "settle_ms": 700,
    "settle_max_age_s": 10,
    "template_dir": "./templates",
    "offline_db": "./queue.sqlite3",
    "auto_print": False,
    "http_host": "127.0.0.1",
    "http_port": 8765,
}


def load(path):
    with open(path, encoding="utf-8") as handle:
        user = json.load(handle)
    cfg = dict(DEFAULTS)
    cfg.update(user)
    for key in ("scale", "printer"):
        merged = dict(DEFAULTS[key])
        merged.update(user.get(key, {}))
        cfg[key] = merged
    return cfg


def example_path():
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.example.json")
