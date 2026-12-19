#!/usr/bin/env python3
"""
Chickentown weigh station agent
-------------------------------
Reads a stable weight from an industrial scale, renders a ZPL label from the
approved template cached from Supabase, prints it to the Zebra printer, then
records the event through the weigh Edge Function. The print path is local, so
a network outage never stops production; events queue in SQLite and sync later.

Operator UI (same machine): http://127.0.0.1:8765
"""
import argparse
import json
import os
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from config import load
from offline import OfflineQueue
import printer
from scale import FileScale, SerialScale, parse_line
from settle import StableWeightTracker
from supabase_client import ApiError, SupabaseClient
from zpl import render_zpl

APP = None
UTC = timezone.utc

PRODUCT_QUERY = (
    "select=id,sku,name,customer_id,species,target_net_g,tolerance_g,"
    "default_tare_g,units_per_case,label_template_id,is_internal,"
    "label_templates(id,name,zpl,version,is_approved,kind),customers(name)"
    "&is_active=eq.true"
)
ASSET_QUERY = "select=id,name,kind,zpl_snippet"
CUSTOMER_QUERY = "select=id,name,code,logo_asset_id&active=eq.true"
CASE_TEMPLATE_QUERY = (
    "select=id,name,zpl,version,is_approved,kind"
    "&kind=eq.case&is_approved=eq.true&order=version.desc&limit=1"
)
STATION_QUERY = "select=id,code,label,active,ntep_cert_no,last_verified_on"


def utc_now():
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def julian_lot(date_text, producer_code):
    """Production date + producer code -> YYDDD-<code>, same as the dashboard."""
    day = datetime.strptime(date_text, "%Y-%m-%d")
    base = "%02d%03d" % (day.year % 100, day.timetuple().tm_yday)
    return base + ("-" + producer_code if producer_code else "")


class StationApp:
    def __init__(self, cfg, simulate=None):
        self.cfg = cfg
        self.queue = OfflineQueue(cfg["offline_db"])
        self.client = SupabaseClient(cfg["supabase_url"], cfg["supabase_anon_key"])
        self.token = None
        self.products = {}
        self.assets = {}
        self.assets_by_id = {}
        self.customers = {}
        self.case_template = {}
        self.station_id = ''
        self.current_customer = ''
        self.production_date = ''
        self.current_lot_code = ''
        session = self.queue.get_cache("production_session")
        if session:
            self.current_customer = session.get("customer", "")
            self.production_date = session.get("production_date", "")
            self.current_lot_code = session.get("lot_code", "")
        self.lock = threading.Lock()
        self.stop = threading.Event()
        self.tracker = StableWeightTracker(
            samples=cfg["settle_samples"],
            tolerance_g=cfg["settle_tolerance_g"],
            settle_ms=cfg["settle_ms"],
            max_age_s=cfg["settle_max_age_s"],
        )
        self.state = {
            "station_code": cfg["station_code"],
            "settled_g": None,
            "stable": False,
            "last_sample": "",
            "online": False,
            "pending": self.queue.pending_count(),
            "pending_cases": self.queue.pending_case_count(),
            "last_error": "",
            "products": [],
            "current_customer": self.current_customer,
            "production_date": self.production_date,
            "lot_code": self.current_lot_code,
        }
        self.simulate = simulate

    # -- connection and master data ------------------------------------
    def login(self):
        self.token = self.client.login(
            self.cfg["station_user_email"], self.cfg["station_user_password"]
        )
        self.state["online"] = True
        self.state["last_error"] = ""

    def refresh_master(self):
        """Pull SKUs, approved retail/case templates and logos; fall back to cache."""
        if not self.token:
            cached = self.queue.get_cache("master")
            if cached:
                self._install_master(
                    cached["products"], cached["assets"], cached.get("stations", []),
                    cached.get("case_templates", []), cached.get("customers", [])
                )
                self.state["online"] = False
                self.state["last_error"] = "Offline; using cached product data"
                return
            raise ApiError(401, "No station session and no cached master data")
        try:
            products = self.client.get("products", PRODUCT_QUERY, self.token)
            assets = self.client.get("label_assets", ASSET_QUERY, self.token)
            stations = self.client.get("stations", STATION_QUERY, self.token)
            case_templates = self.client.get(
                "label_templates", CASE_TEMPLATE_QUERY, self.token
            )
            customers = self.client.get("customers", CUSTOMER_QUERY, self.token)
            self._install_master(
                products, assets, stations, case_templates, customers
            )
            self.queue.set_cache("master", {
                "products": products, "assets": assets, "stations": stations,
                "case_templates": case_templates, "customers": customers
            })
            self.state["online"] = True
            self.state["last_error"] = ""
        except (ApiError, OSError) as exc:
            cached = self.queue.get_cache("master")
            if not cached:
                raise
            self._install_master(
                cached["products"], cached["assets"], cached.get("stations", []),
                cached.get("case_templates", []), cached.get("customers", [])
            )
            self.state["online"] = False
            self.state["last_error"] = "Offline; using cached product data: " + str(exc)

    def _install_master(self, products, assets, stations, case_templates=None,
                        customers=None):
        self.assets = {a["name"]: a.get("zpl_snippet", "") for a in assets}
        self.assets_by_id = {a["id"]: a.get("zpl_snippet", "") for a in assets
                             if a.get("id")}
        self.customers = {
            c["name"]: {"code": c.get("code", ""),
                        "logo_asset_id": c.get("logo_asset_id", "")}
            for c in customers or []
        }
        case_rows = case_templates or []
        self.case_template = case_rows[0] if case_rows else {}
        parsed = {}
        for row in products or []:
            template = row.get("label_templates") or {}
            if isinstance(template, list):
                template = template[0] if template else {}
            customer = row.get("customers") or {}
            if isinstance(customer, list):
                customer = customer[0] if customer else {}
            parsed[row["sku"]] = {
                "id": row.get("id", ""),
                "sku": row["sku"],
                "name": row["name"],
                "customer_name": customer.get("name", ""),
                "target_net_g": float(row["target_net_g"]),
                "tolerance_g": float(row["tolerance_g"]),
                "tare_g": float(row["default_tare_g"] or 0),
                "units_per_case": max(1, int(row.get("units_per_case") or 1)),
                "is_internal": bool(row.get("is_internal")),
                "template_kind": template.get("kind", "retail"),
                "template_zpl": template.get("zpl", ""),
                "template_version": int(template.get("version") or 0),
                "approved": bool(template.get("is_approved")),
            }
        self.products = parsed
        self.state["products"] = [
            {"sku": p["sku"], "name": p["name"], "customer": p["customer_name"],
             "target_net_g": p["target_net_g"], "tolerance_g": p["tolerance_g"]}
            for p in parsed.values()
        ]
        own = [s for s in stations or []
               if s.get("code") == self.cfg["station_code"] and s.get("active")]
        self.station_id = own[0].get("id", "") if own else ""
        self.state["station_registered"] = bool(own)

    # -- scale ----------------------------------------------------------
    def open_scale(self):
        if self.simulate:
            return FileScale(self.simulate)
        if self.cfg["scale"]["type"] != "serial":
            raise RuntimeError("Only serial indicators are wired up in this version")
        return SerialScale(self.cfg["scale"])

    def scale_loop(self):
        source = self.open_scale()
        tokens = self.cfg["scale"]
        while not self.stop.is_set():
            try:
                line = source.read_line()
                sample = parse_line(
                    line, tokens["stable_tokens"], tokens["unstable_tokens"]
                )
                if sample:
                    with self.lock:
                        self.state["last_sample"] = sample.raw
                        self.state["stable"] = sample.stable
                        if not sample.stable:
                            # Product removed / weight moving: the previous
                            # settled value must never be printed again.
                            self.state["settled_g"] = None
                    settled = self.tracker.add(sample)
                    if settled is not None:
                        with self.lock:
                            self.state["settled_g"] = settled
                elif not line:
                    time.sleep(0.05)
            except Exception as exc:  # keep the reader alive
                with self.lock:
                    self.state["last_error"] = "Scale read error: " + str(exc)
                time.sleep(0.5)
        source.close()

    def settled_weight(self):
        # Trust the tracker's timestamp, not a cached display value: a stale
        # weight from a previous product must never be printed.
        return self.tracker.current(max_age_s=self.cfg["settle_max_age_s"])

    # -- printing -------------------------------------------------------
    def display_weight(self, net_g):
        unit = self.cfg["weight_unit"].lower()
        if unit == "kg":
            return "%.3f KG" % (net_g / 1000.0)
        if unit == "g":
            return "%.0f G" % net_g
        return "%.2f LB" % (net_g / 453.59237)

    def build_barcode(self, lot_code, run_code):
        stem = lot_code or run_code or "PKG"
        return "%s-%s-%s" % (
            stem, datetime.now(UTC).strftime("%Y%m%d%H%M%S"), uuid.uuid4().hex[:4].upper()
        )

    # -- production customer -------------------------------------------
    def current_logo(self):
        customer = self.customers.get(self.current_customer)
        if customer:
            snippet = self.assets_by_id.get(customer.get("logo_asset_id"), "")
            if snippet:
                return snippet
        return self.assets.get("DEFAULT", "")

    def select_customer(self, customer, production_date):
        """Choose the customer for this production run; sets the lot code."""
        chosen = None
        needle = str(customer or "").strip().lower()
        for name, details in self.customers.items():
            if name.lower() == needle or details.get("code", "") == needle:
                chosen = (name, details)
                break
        if not chosen:
            return {"ok": False, "error": "Unknown customer: " + str(customer)}
        try:
            datetime.strptime(str(production_date), "%Y-%m-%d")
        except ValueError:
            return {"ok": False, "error": "Production date must be YYYY-MM-DD"}
        name, details = chosen
        lot_code = julian_lot(production_date, details.get("code", ""))
        registered = True
        if self.token:
            try:
                self.client.rpc("ensure_station_lot", {
                    "p_lot_code": lot_code,
                    "p_customer_name": name,
                    "p_production_date": production_date,
                }, self.token)
            except (ApiError, OSError):
                registered = False
        self.current_customer = name
        self.production_date = str(production_date)
        self.current_lot_code = lot_code
        self.queue.set_cache("production_session", {
            "customer": name, "production_date": self.production_date,
            "lot_code": lot_code,
        })
        with self.lock:
            self.state["current_customer"] = name
            self.state["production_date"] = self.production_date
            self.state["lot_code"] = lot_code
        return {"ok": True, "customer": name, "code": details.get("code", ""),
                "lot_code": lot_code, "registered": registered}

    def do_print(self, sku, run_code="", lot_code="", operator_initials=""):
        product = self.products.get(sku)
        if not product:
            return {"ok": False, "error": "Unknown product SKU: " + str(sku)}
        if not product["approved"]:
            return {"ok": False, "error": "The label template for this SKU is not approved"}
        if not product["template_zpl"]:
            return {"ok": False, "error": "No cached label template for this SKU"}

        lot_code = str(lot_code or "").strip() or self.current_lot_code
        if not lot_code:
            return {"ok": False, "error": "Select a customer and production date first"}

        gross_g = self.settled_weight()
        if gross_g is None:
            return {"ok": False, "error": "No settled weight yet"}

        tare_g = product["tare_g"]
        net_g = round(gross_g - tare_g, 2)
        if net_g <= 0:
            return {"ok": False, "error": "Net weight must be positive"}
        deviation = abs(net_g - product["target_net_g"])
        if deviation > product["tolerance_g"]:
            return {
                "ok": False,
                "error": "OUT_OF_TOLERANCE",
                "net_g": net_g,
                "target_g": product["target_net_g"],
                "tolerance_g": product["tolerance_g"],
            }

        barcode = self.build_barcode(lot_code, run_code)
        fields = {
            "LOGO": self.current_logo(),
            "PRODUCT_NAME": product["name"],
            "CUSTOMER_NAME": self.current_customer,
            "NET_WEIGHT_DISPLAY": self.display_weight(net_g),
            "LOT_CODE": lot_code,
            "RUN_CODE": run_code,
            "PRODUCTION_DATE": datetime.now(UTC).strftime("%Y-%m-%d"),
            "PRINTED_BARCODE": barcode,
            "ESTABLISHMENT_NO": self.cfg["establishment_no"],
        }
        try:
            zpl = render_zpl(product["template_zpl"], fields)
        except (KeyError, ValueError) as exc:
            return {"ok": False, "error": "Label template error: " + str(exc)}

        try:
            printer.print_zpl(
                self.cfg["printer"]["host"], self.cfg["printer"]["port"], zpl
            )
        except Exception as exc:
            return {"ok": False, "error": "Print failed: " + str(exc)}

        event = {
            "event_id": str(uuid.uuid4()),
            "station_code": self.cfg["station_code"],
            "product_sku": sku,
            "run_code": run_code,
            "lot_code": lot_code,
            "customer_name": self.current_customer,
            "production_date": self.production_date,
            "operator_initials": operator_initials or self.cfg["operator_initials"],
            "gross_g": gross_g,
            "tare_g": tare_g,
            "net_g": net_g,
            "stable": True,
            "label_template_version": product["template_version"],
            "printed_barcode": barcode,
            "print_status": "printed",
            "weighed_at": utc_now(),
        }

        try:
            response = self.client.weigh_event(event, self.token)
            if response and response.get("ok") is False:
                return {"ok": False, "error": response.get("error", "Rejected"),
                        "printed": True, "barcode": barcode,
                        "hint": "Label printed but not logged; remove and reweigh."}
            self.tracker.reset()
            with self.lock:
                self.state["settled_g"] = None
            result = {"ok": True, "printed": True, "logged": True,
                      "barcode": barcode, "net_g": net_g, "response": response}
            if not (response or {}).get("duplicate"):
                self._update_case(sku, lot_code, run_code, net_g, operator_initials, result)
            return result
        except (ApiError, OSError) as exc:
            self.queue.put_event(event["event_id"], event)
            self.state["pending"] = self.queue.pending_count()
            self.tracker.reset()
            with self.lock:
                self.state["settled_g"] = None
            result = {"ok": True, "printed": True, "logged": False, "queued": True,
                      "barcode": barcode, "net_g": net_g, "hint": "Will sync when online"}
            self._update_case(sku, lot_code, run_code, net_g, operator_initials, result)
            return result

    # -- case labels ----------------------------------------------------
    @staticmethod
    def _case_key(sku, lot_code, run_code):
        return "|".join((sku or "", lot_code or "", run_code or ""))

    def _update_case(self, sku, lot_code, run_code, net_g, operator_initials, result):
        product = self.products.get(sku)
        if not product:
            return
        key = self._case_key(sku, lot_code, run_code)
        state = self.queue.get_case_state(key)
        state["unit_count"] += 1
        state["total_net_g"] = round(state["total_net_g"] + net_g, 2)
        if state["unit_count"] >= product["units_per_case"]:
            printed = self._print_case(product, state, lot_code, run_code, operator_initials)
            result["case_label"] = printed
            if printed.get("ok"):
                self.queue.clear_case_state(key)
            else:
                self.queue.set_case_state(key, state["unit_count"], state["total_net_g"])
        else:
            self.queue.set_case_state(key, state["unit_count"], state["total_net_g"])
            result["case_progress"] = {
                "unit_count": state["unit_count"],
                "units_per_case": product["units_per_case"],
            }

    def _print_case(self, product, state, lot_code, run_code, operator_initials):
        template = self.case_template
        if not template or not template.get("zpl"):
            return {"ok": False, "error": "No approved case label template"}
        if not template.get("is_approved"):
            return {"ok": False, "error": "The case label template is not approved"}
        barcode = self.build_barcode("CASE-" + (lot_code or run_code or product["sku"]), run_code)
        fields = {
            "LOGO": self.current_logo(),
            "PRODUCT_NAME": product["name"],
            "CUSTOMER_NAME": self.current_customer,
            "UNIT_COUNT": str(state["unit_count"]),
            "TOTAL_NET_WEIGHT_DISPLAY": self.display_weight(state["total_net_g"]),
            "LOT_CODE": lot_code,
            "RUN_CODE": run_code,
            "PRODUCTION_DATE": datetime.now(UTC).strftime("%Y-%m-%d"),
            "PRINTED_BARCODE": barcode,
            "ESTABLISHMENT_NO": self.cfg["establishment_no"],
        }
        try:
            zpl = render_zpl(template["zpl"], fields)
        except (KeyError, ValueError) as exc:
            return {"ok": False, "error": "Case label template error: " + str(exc)}
        try:
            printer.print_zpl(
                self.cfg["printer"]["host"], self.cfg["printer"]["port"], zpl
            )
        except Exception as exc:
            return {"ok": False, "error": "Case label print failed: " + str(exc)}

        payload = {
            "id": str(uuid.uuid4()),
            "station_id": self.station_id,
            "product_id": product["id"],
            "lot_code": lot_code or "",
            "run_code": run_code or "",
            "operator_initials": operator_initials or self.cfg["operator_initials"],
            "unit_count": int(state["unit_count"]),
            "total_net_g": float(state["total_net_g"]),
            "label_template_id": template.get("id"),
            "label_template_version": int(template.get("version") or 0),
            "printed_barcode": barcode,
            "print_status": "printed",
            "printed_at": utc_now(),
        }
        logged = True
        try:
            self.client.insert("case_labels", payload, self.token)
        except (ApiError, OSError):
            self.queue.put_case_label(payload["id"], payload)
            logged = False
            with self.lock:
                self.state["pending_cases"] = self.queue.pending_case_count()
        return {"ok": True, "printed": True, "logged": logged,
                "barcode": barcode, "unit_count": payload["unit_count"],
                "total_net_g": payload["total_net_g"]}

    def print_case(self, sku, lot_code="", run_code="", operator_initials=""):
        """Print the current case early (partial case), then reset its counter."""
        product = self.products.get(sku)
        if not product:
            return {"ok": False, "error": "Unknown product SKU: " + str(sku)}
        key = self._case_key(sku, lot_code, run_code)
        state = self.queue.get_case_state(key)
        if state["unit_count"] < 1:
            return {"ok": False, "error": "No units in this case yet"}
        result = self._print_case(product, state, lot_code, run_code, operator_initials)
        if result.get("ok"):
            self.queue.clear_case_state(key)
        return result

    # -- offline sync ---------------------------------------------------
    def flush_queue(self):
        if not self.token:
            return
        for entry in self.queue.events(limit=50):
            try:
                payload = entry["payload"]
                if payload.get("customer_name") and payload.get("production_date") \
                        and payload.get("lot_code"):
                    self.client.rpc("ensure_station_lot", {
                        "p_lot_code": payload["lot_code"],
                        "p_customer_name": payload["customer_name"],
                        "p_production_date": payload["production_date"],
                    }, self.token)
                self.client.weigh_event(payload, self.token)
                self.queue.ack(entry["id"])
            except ApiError as exc:
                if exc.status in (401, 403):
                    break
                self.queue.fail(entry["id"])
            except OSError:
                break
        self.state["pending"] = self.queue.pending_count()
        for entry in self.queue.case_labels(limit=50):
            try:
                self.client.insert("case_labels", entry["payload"], self.token)
                self.queue.ack_case_label(entry["id"])
            except ApiError as exc:
                if exc.status in (401, 403):
                    break
                self.queue.fail_case_label(entry["id"])
            except OSError:
                break
        self.state["pending_cases"] = self.queue.pending_case_count()

    def sync_loop(self):
        while not self.stop.is_set():
            try:
                # Re-pull master data so manager label/product edits reach the
                # station within ~10 seconds, then flush any queued events.
                if self.token:
                    self.refresh_master()
                self.flush_queue()
            except Exception as exc:
                self.state["last_error"] = "Sync error: " + str(exc)
            self.stop.wait(10)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def _send(self, status, obj):
        body = b"" if status == 204 else json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/api/status":
            self._send(200, dict(APP.state))
        elif path == "/api/products":
            self._send(200, {"products": APP.state["products"]})
        elif path in ("/", "/index.html"):
            self._send(200, {"ui": "weigh-station", "endpoints": [
                "GET /api/status", "GET /api/products", "POST /api/print",
                "POST /api/print-case", "POST /api/select-customer"]})
        else:
            self._send(404, {"error": "Not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path not in ("/api/print", "/api/print-case", "/api/select-customer"):
            self._send(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length) or b"{}")
        except (ValueError, TypeError):
            self._send(400, {"error": "Invalid JSON body"})
            return
        if path == "/api/select-customer":
            result = APP.select_customer(
                customer=str(body.get("customer", "")),
                production_date=str(body.get("production_date", "")),
            )
        else:
            args = dict(
                sku=str(body.get("sku", "")),
                run_code=str(body.get("run_code", "")),
                lot_code=str(body.get("lot_code", "")),
                operator_initials=str(body.get("operator_initials", "")),
            )
            result = (APP.print_case(**args) if path == "/api/print-case"
                      else APP.do_print(**args))
        self._send(200 if result.get("ok") else 422, result)


def main():
    parser = argparse.ArgumentParser(description="Chickentown weigh station agent")
    parser.add_argument("--config", default="config.json")
    parser.add_argument("--simulate", help="replay weight lines from a text file")
    args = parser.parse_args()

    cfg = load(args.config)
    if not cfg["supabase_url"] or not cfg["supabase_anon_key"]:
        print("Copy config.example.json to config.json and fill in the Supabase settings.")
        return 1

    app = StationApp(cfg, simulate=args.simulate)
    global APP
    APP = app

    # Offline-first: a failed login must not stop the station from printing
    # with cached master data. It will reconnect in the sync loop.
    try:
        app.login()
    except (ApiError, OSError) as exc:
        print("Station login unavailable (%s); starting in offline mode" % exc,
              file=sys.stderr)
    try:
        app.refresh_master()
    except (ApiError, OSError) as exc:
        print("No Supabase access and no cache: %s" % exc, file=sys.stderr)
        return 1

    print("Station %s: %d SKUs cached, %d events pending sync" % (
        cfg["station_code"], len(app.products), app.state["pending"]))

    threads = [
        threading.Thread(target=app.scale_loop, daemon=True),
        threading.Thread(target=app.sync_loop, daemon=True),
    ]
    for thread in threads:
        thread.start()

    server = ThreadingHTTPServer(
        (cfg["http_host"], int(cfg["http_port"])), Handler
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        app.stop.set()
        server.shutdown()
    return 0


if __name__ == "__main__":
    sys.exit(main())
