#!/usr/bin/env python3
"""
Hardware-free end-to-end test for the weigh station.

Starts a mock Supabase (Auth + master-data REST + weigh-event function) and a
mock Zebra printer on raw TCP, then runs the real agent against the simulator
weight file. Verifies:

  1. a settled weight is rendered into the label's net-weight field,
  2. the label is sent to the printer,
  3. the event is logged through the Edge Function,
  4. with the server down the label still prints and the event queues,
  5. the queued event syncs when the server returns.

No scale, printer or Supabase credentials are needed.
"""
import json
import os
import socket
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

HERE = os.path.dirname(os.path.abspath(__file__))
USER_ID = "11111111-1111-4111-8111-111111111111"
STATION_ID = "22222222-2222-4222-8222-222222222222"
TEMPLATE_ID = "33333333-3333-4333-8333-333333333333"

STATE = {"events": [], "zpl_streams": [], "case_labels": []}

CASE_TEMPLATE_ID = "77777777-7777-4777-8777-777777777777"
CASE_TEMPLATE_ZPL = """^XA
^MMT
{{LOGO}}
^FO40,120^A0N,40,40^FH^FDCASE LABEL^FS
^FO40,180^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,300^A0N,35,35^FH^FD{{UNIT_COUNT}} UNITS PER CASE^FS
^FO40,355^A0N,55,55^FH^FDTOTAL {{TOTAL_NET_WEIGHT_DISPLAY}}^FS
^FO40,435^A0N,28,28^FH^FDLOT {{LOT_CODE}}^FS
^FO40,650^A0N,25,25^FH^FDEST. {{ESTABLISHMENT_NO}}^FS
^XZ
"""
INTERNAL_TEMPLATE_ID = "88888888-8888-4888-8888-888888888888"
INTERNAL_TEMPLATE_ZPL = """^XA
^MMT
{{LOGO}}
^FO40,120^A0N,45,45^FH^FDINTERNAL - NOT FOR CUSTOMER^FS
^FO40,190^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,265^A0N,60,60^FH^FDNET WT {{NET_WEIGHT_DISPLAY}}^FS
^FO40,490^BY3^BCN,110,Y,N,N^FH^FD{{PRINTED_BARCODE}}^FS
^XZ
"""
CASE_TEMPLATES = [{
    "id": CASE_TEMPLATE_ID, "name": "Case label", "zpl": CASE_TEMPLATE_ZPL,
    "version": 1, "is_approved": True, "kind": "case",
}, {
    "id": INTERNAL_TEMPLATE_ID, "name": "Internal label",
    "zpl": INTERNAL_TEMPLATE_ZPL, "version": 1, "is_approved": True,
    "kind": "internal",
}]

TEMPLATE_ZPL = """^XA
^MMT
{{LOGO}}
^FO40,150^A0N,45,45^FH^FD{{PRODUCT_NAME}}^FS
^FO40,200^A0N,28,28^FH^FD{{CUSTOMER_NAME}}^FS
^FO40,265^A0N,60,60^FH^FDNET WT {{NET_WEIGHT_DISPLAY}}^FS
^FO40,355^A0N,28,28^FH^FDLOT {{LOT_CODE}}^FS
^FO40,650^A0N,25,25^FH^FDEST. {{ESTABLISHMENT_NO}}^FS
^XZ
"""

PRODUCTS = [{
    "id": "44444444-4444-4444-8444-444444444444",
    "sku": "WHOLE-BROILER", "name": "Whole broiler", "species": "broiler",
    "customer_id": "55555555-5555-4555-8555-555555555555",
    "target_net_g": 1200.00, "tolerance_g": 100.00, "default_tare_g": 0.00,
    "units_per_case": 1, "label_template_id": TEMPLATE_ID, "is_active": True,
    "customers": {"name": "Maranatha Farms"},
    "label_templates": {"id": TEMPLATE_ID, "name": "Retail weight label",
                        "zpl": TEMPLATE_ZPL, "version": 1, "is_approved": True,
                        "kind": "retail"},
}, {
    "id": "99999999-9999-4999-8999-999999999999",
    "sku": "DEBONED-DRUMSTICK", "name": "DEBONED DRUMSTICK", "species": "broiler",
    "target_net_g": 1200.00, "tolerance_g": 100.00, "default_tare_g": 0.00,
    "units_per_case": 30, "label_template_id": INTERNAL_TEMPLATE_ID,
    "is_internal": True, "is_active": True, "customers": None,
    "label_templates": {"id": INTERNAL_TEMPLATE_ID, "name": "Internal label",
                        "zpl": INTERNAL_TEMPLATE_ZPL, "version": 1,
                        "is_approved": True, "kind": "internal"},
}]
CUSTOMER_LOGO_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
CUSTOMER_LOGO_SNIPPET = "^GFA,4,1,1,A55A^FS"
ASSETS = [
    {"id": "66666666-6666-4666-8666-666666666666", "name": "DEFAULT",
     "kind": "zpl_graphic", "zpl_snippet": "^GFA,1,1,1,00^FS"},
    {"id": CUSTOMER_LOGO_ID, "name": "MARANATHA", "kind": "zpl_graphic",
     "zpl_snippet": CUSTOMER_LOGO_SNIPPET},
]
CUSTOMERS = [{
    "id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "name": "Maranatha Farms",
    "code": "101", "logo_asset_id": CUSTOMER_LOGO_ID,
}]
STATIONS = [{"id": STATION_ID, "code": "SCALE-01", "label": "Weigh station 1",
             "active": True, "auth_user_id": USER_ID, "ntep_cert_no": "TEST",
             "last_verified_on": "2026-12-17"}]


class MockHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def _send(self, status, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/rest/v1/products":
            self._send(200, PRODUCTS)
        elif path == "/rest/v1/label_assets":
            self._send(200, ASSETS)
        elif path == "/rest/v1/label_templates":
            self._send(200, CASE_TEMPLATES)
        elif path == "/rest/v1/customers":
            self._send(200, CUSTOMERS)
        elif path == "/rest/v1/stations":
            self._send(200, STATIONS)
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length else b"{}"
        if path == "/auth/v1/token":
            self._send(200, {"access_token": "selftest-token", "user": {"id": USER_ID}})
        elif path == "/functions/v1/weigh-event":
            try:
                payload = json.loads(raw)
            except ValueError:
                self._send(400, {"error": "bad json"})
                return
            STATE["events"].append(payload)
            self._send(200, {"ok": True, "result": {
                "id": payload.get("event_id"), "net_g": payload.get("net_g"),
                "duplicate": False}})
        elif path == "/rest/v1/rpc/ensure_station_lot":
            self._send(200, {"lot_code": json.loads(raw).get("p_lot_code")})
        elif path == "/rest/v1/case_labels":
            try:
                payload = json.loads(raw)
            except ValueError:
                self._send(400, {"error": "bad json"})
                return
            STATE["case_labels"].append(payload)
            self._send(201, [payload])
        else:
            self._send(404, {"error": "not found"})


class MockPrinter(threading.Thread):
    daemon = True

    def __init__(self):
        super().__init__()
        self.stop = threading.Event()
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.port = self.sock.getsockname()[1]
        self.sock.listen(5)
        self.sock.settimeout(0.3)

    def run(self):
        while not self.stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            data = b""
            while True:
                chunk = conn.recv(4096)
                if not chunk:
                    break
                data += chunk
            STATE["zpl_streams"].append(data)
            conn.close()
        self.sock.close()


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def http_get(url, timeout=2):
    with urlopen(url, timeout=timeout) as response:
        return response.status, response.read()


def http_post(url, payload, timeout=5):
    request = Request(url, data=json.dumps(payload).encode("utf-8"),
                      headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read())
    except HTTPError as exc:
        text = exc.read().decode("utf-8", "replace")
        try:
            return exc.code, json.loads(text)
        except ValueError:
            return exc.code, {"raw": text}


def wait_for(predicate, seconds, message):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.1)
    raise AssertionError("Timed out: " + message)


def pending_count(path):
    db = sqlite3.connect(path)
    try:
        return db.execute("select count(*) from pending_events").fetchone()[0]
    finally:
        db.close()


def main():
    tmp = tempfile.mkdtemp(prefix="ct-selftest-", dir="/tmp/opencode"
                           if os.path.isdir("/tmp/opencode") else None)
    printer = MockPrinter()
    printer.start()
    api_port = free_port()
    agent_port = free_port()

    def start_server():
        class Server(ThreadingHTTPServer):
            allow_reuse_address = True
        server = Server(("127.0.0.1", api_port), MockHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        return server

    server = start_server()
    config = {
        "supabase_url": "http://127.0.0.1:%d" % api_port,
        "supabase_anon_key": "selftest-anon",
        "station_code": "SCALE-01",
        "station_user_email": "scale01@example.com",
        "station_user_password": "pw",
        "operator_initials": "AB",
        "establishment_no": "VA-0123",
        "weight_unit": "lb",
        "scale": {"type": "serial", "port": "/dev/null"},
        "printer": {"host": "127.0.0.1", "port": printer.port},
        "settle_samples": 4,
        "settle_tolerance_g": 2.0,
        "settle_ms": 100,
        "settle_max_age_s": 10,
        "template_dir": os.path.join(tmp, "templates"),
        "offline_db": os.path.join(tmp, "queue.sqlite3"),
        "http_host": "127.0.0.1",
        "http_port": agent_port,
    }
    config_path = os.path.join(tmp, "config.json")
    with open(config_path, "w", encoding="utf-8") as handle:
        json.dump(config, handle)

    proc = subprocess.Popen(
        [sys.executable, os.path.join(HERE, "agent.py"), "--config", config_path,
         "--simulate", os.path.join(HERE, "samples.txt")],
        cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        status_url = "http://127.0.0.1:%d/api/status" % agent_port
        wait_for(lambda: _ok(status_url), 10, "agent did not start")
        print("PASS  agent started and cached SKUs")

        status, chosen = http_post(
            "http://127.0.0.1:%d/api/select-customer" % agent_port,
            {"customer": "Maranatha Farms", "production_date": "2026-12-19"})
        assert status == 200 and chosen.get("lot_code") == "26353-101", chosen
        print("PASS  customer selection produced YYDDD-producer lot code")

        print_url = "http://127.0.0.1:%d/api/print" % agent_port
        body = {"sku": "WHOLE-BROILER", "lot_code": "62401",
                "run_code": "R1", "operator_initials": "AB"}

        def try_print():
            try:
                status, result = http_post(print_url, body)
                STATE["last_print"] = (status, result)
                return status == 200 and result.get("logged")
            except (URLError, OSError) as exc:
                STATE["last_print"] = ("error", str(exc))
                return False

        try:
            wait_for(try_print, 12, "first print was not logged")
        except AssertionError:
            print("DIAG last print:", STATE.get("last_print"))
            print("DIAG status:", http_get(status_url)[1].decode("utf-8", "replace"))
            raise
        wait_for(lambda: len(STATE["zpl_streams"]) >= 1, 5, "no ZPL reached printer")
        wait_for(lambda: len(STATE["events"]) >= 1, 5, "no event reached function")

        zpl = STATE["zpl_streams"][0].decode("utf-8", "replace")
        assert "NET WT 2.72 LB" in zpl, "net weight missing from label: " + zpl[:200]
        assert "Whole broiler" in zpl
        assert "62401" in zpl
        assert "Maranatha Farms" in zpl, zpl[:200]
        assert CUSTOMER_LOGO_SNIPPET in zpl, zpl[:200]
        assert "VA-0123" in zpl
        print("PASS  settled weight 1234 g rendered as 2.72 LB on the label")

        event = STATE["events"][0]
        assert event["net_g"] == 1234.0, event
        assert event["product_sku"] == "WHOLE-BROILER"
        assert event["stable"] is True
        assert event["label_template_version"] == 1
        assert event["print_status"] == "printed"
        print("PASS  weigh event logged with correct weight, SKU, version and status")

        wait_for(lambda: len(STATE["zpl_streams"]) >= 2, 5, "no case label reached printer")
        case_zpl = STATE["zpl_streams"][1].decode("utf-8", "replace")
        assert "CASE LABEL" in case_zpl, case_zpl[:200]
        assert "1 UNITS PER CASE" in case_zpl, case_zpl[:200]
        assert "2.72 LB" in case_zpl, case_zpl[:200]
        wait_for(lambda: len(STATE["case_labels"]) >= 1, 5, "case label not logged")
        case = STATE["case_labels"][0]
        assert case["unit_count"] == 1, case
        assert case["product_id"] == PRODUCTS[0]["id"], case
        print("PASS  case label printed at case pack and logged with unit count/total")

        def print_internal():
            try:
                status, result = http_post(print_url, {
                    "sku": "DEBONED-DRUMSTICK", "run_code": "R1"})
                STATE["last_internal"] = (status, result)
                return status == 200 and result.get("logged")
            except (URLError, OSError):
                return False

        wait_for(print_internal, 12, "internal label was not logged")
        status, internal_result = STATE["last_internal"]
        assert status == 200 and internal_result.get("logged"), internal_result
        internal_zpl = STATE["zpl_streams"][2].decode("utf-8", "replace")
        assert "INTERNAL - NOT FOR CUSTOMER" in internal_zpl, internal_zpl[:200]
        assert "Maranatha Farms" not in internal_zpl, internal_zpl[:200]
        assert STATE["events"][-1]["lot_code"] == "26353-101", STATE["events"][-1]
        print("PASS  internal SKU used the internal label and auto lot code")

        # --- manual partial case -----------------------------------------
        status, case_result = http_post(
            "http://127.0.0.1:%d/api/print-case" % agent_port,
            {"sku": "WHOLE-BROILER", "lot_code": "62401", "run_code": "R1"})
        assert status == 422 and "No units" in case_result.get("error", ""), case_result
        print("PASS  manual case print rejected when no units are in the case")

        # --- offline path ------------------------------------------------
        api_url = "http://127.0.0.1:%d/rest/v1/products" % api_port
        server.shutdown()
        server.server_close()
        wait_for(lambda: not _ok(api_url), 5, "mock server did not stop")

        def print_offline():
            try:
                status, result = http_post(print_url, body)
                return status == 200 and result.get("queued")
            except (URLError, OSError):
                return False

        wait_for(print_offline, 12, "offline print was not queued")
        wait_for(lambda: pending_count(config["offline_db"]) >= 1, 3,
                 "event was not queued locally")
        print("PASS  label printed while offline and event queued locally")

        # --- recovery ----------------------------------------------------
        server = start_server()
        wait_for(lambda: len(STATE["events"]) >= 3, 20,
                 "queued event did not sync after reconnect")
        wait_for(lambda: pending_count(config["offline_db"]) == 0, 5,
                 "queue did not drain")
        wait_for(lambda: len(STATE["case_labels"]) >= 2, 20,
                 "queued case label did not sync after reconnect")
        print("PASS  queued event and case label synced after the server returned")
        print("ALL SELFTEST CHECKS PASSED")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass
        printer.stop.set()
        stderr = proc.stderr.read()
        if stderr.strip():
            print("--- agent stderr (last lines) ---")
            print("\n".join(stderr.strip().splitlines()[-8:]))


def _ok(url):
    try:
        return http_get(url, timeout=1)[0] == 200
    except (URLError, OSError):
        return False


if __name__ == "__main__":
    main()
