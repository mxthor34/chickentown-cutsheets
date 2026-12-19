#!/usr/bin/env python3
"""Checks for the weigh-station ERP extension (SQL, Edge Function, agent)."""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATION = os.path.join(ROOT, "station")
sys.path.insert(0, STATION)

import scale  # noqa: E402
import settle  # noqa: E402
import zpl  # noqa: E402


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as handle:
        return handle.read()


class ERPContractTests(unittest.TestCase):
    def setUp(self):
        self.sql = read("supabase/migrations/20261222000000_create_erp_core.sql")
        self.function = read("supabase/functions/weigh-event/index.ts")
        self.agent = read("station/agent.py")
        self.template = read("station/templates/example.zpl")

    def test_migration_has_required_objects(self):
        for name in (
            "create table if not exists public.products",
            "create table if not exists public.label_templates",
            "create table if not exists public.label_assets",
            "create table if not exists public.lots",
            "create table if not exists public.production_runs",
            "create table if not exists public.weigh_events",
            "create table if not exists public.stock_ledger",
            "create table if not exists public.erp_audit",
            "public.record_weigh_event(",
            "enable row level security",
            "before update or delete on public.weigh_events",
        ):
            self.assertIn(name, self.sql)

    def test_rpc_is_service_role_only(self):
        self.assertIn("to service_role;", self.sql)
        self.assertIn("from public, anon, authenticated;", self.sql)
        self.assertIn("WEIGHT_OUT_OF_TOLERANCE", self.sql)
        self.assertIn("'ok', false", self.sql)

    def test_edge_function_is_the_only_write_path(self):
        self.assertIn("/rest/v1/rpc/record_weigh_event", self.function)
        self.assertIn("/auth/v1/user", self.function)
        self.assertIn("SUPABASE_SERVICE_ROLE_KEY", self.function)
        self.assertIn("result.ok === false", self.function)

    def test_agent_uses_local_print_then_remote_log(self):
        self.assertIn("printer.print_zpl", self.agent)
        self.assertIn("weigh_event(event, self.token)", self.agent)
        self.assertIn("queue.put_event", self.agent)
        self.assertIn("POST /api/print", self.agent)

    def test_staff_tabs_are_wired(self):
        html = read("staff/index.html")
        app = read("staff/app.js")
        for token in ("id=\"tab-labels\"", "id=\"tab-trace\"",
                      "id=\"view-labels\"", "id=\"view-trace\"",
                      "id=\"trace-body\"", "id=\"labels-body\""):
            self.assertIn(token, html)
        for token in ("renderLabels", "renderTrace", "fetchWeighTrace",
                      "convertLogo", "exportTraceCsv", "saveTemplateVersion",
                      "approveTemplate"):
            self.assertIn(token, app)

    def test_case_pack_migration(self):
        sql = read("supabase/migrations/20261223000000_add_erp_ui_fields.sql")
        self.assertIn("units_per_case", sql)
        self.assertIn("check (units_per_case > 0)", sql)

    def test_case_label_migration(self):
        sql = read("supabase/migrations/20261225000000_add_case_labels.sql")
        for token in (
            "add column if not exists kind", "check (kind in ('retail', 'case'))",
            "'Case label'", "create table if not exists public.case_labels",
            "unit_count             integer not null check (unit_count > 0)",
            "before update or delete on public.case_labels",
            "erp read case labels", "erp write case labels",
        ):
            self.assertIn(token, sql)

    def test_production_customer_selection_wiring(self):
        sql = read("supabase/migrations/20261227000000_production_customer_selection.sql")
        for token in (
            "logo_asset_id", "'Chicory Hill Farm'", "'Snyder Family Farm'",
            "public.ensure_station_lot", "STATION_NOT_AUTHORIZED",
            "left join public.customers c on c.id = l.customer_id",
        ):
            self.assertIn(token, sql)
        agent = read("station/agent.py")
        for token in (
            "CUSTOMER_QUERY", "def julian_lot", "def select_customer",
            "/api/select-customer", "def current_logo", "ensure_station_lot",
        ):
            self.assertIn(token, agent)
        app = read("staff/app.js")
        for token in (
            "customers: []", "erp-customer-name", "erp-customer-code",
            "function producerCode", "Customers', 'producer codes and logos",
        ):
            self.assertIn(token, app)

    def test_internal_label_migration_and_wiring(self):
        sql = read("supabase/migrations/20261226000000_add_internal_labels.sql")
        for token in (
            "add column if not exists is_internal", "check (kind in ('retail', 'case', 'internal'))",
            "'Internal label'", "not for customers",
        ):
            self.assertIn(token, sql)
        app = read("staff/app.js")
        for token in ("erp-internal", "is_internal: document.getElementById('erp-internal').checked",
                      "'Internal (not customer-facing)'", "'Internal' : 'Customer'"):
            self.assertIn(token, app)
        agent = read("station/agent.py")
        self.assertIn("is_internal", agent)
        selftest = read("station/selftest.py")
        self.assertIn("INTERNAL - NOT FOR CUSTOMER", selftest)

    def test_case_labels_wired_across_station_and_labels_tab(self):
        agent = read("station/agent.py")
        for token in (
            "CASE_TEMPLATE_QUERY", "def _update_case", "def _print_case",
            "def print_case", "/api/print-case", "case_labels",
            "UNIT_COUNT", "TOTAL_NET_WEIGHT_DISPLAY", "pending_case_count",
        ):
            self.assertIn(token, agent)
        offline = read("station/offline.py")
        for token in ("pending_case_labels", "case_state", "get_case_state", "set_case_state"):
            self.assertIn(token, offline)
        app = read("staff/app.js")
        for token in ("erp-template-kind", "(t.kind || 'retail')",
                      "kind: field('erp-template-kind') || 'retail'"):
            self.assertIn(token, app)

    def test_assets_bumped(self):
        html = read("staff/index.html")
        self.assertIn("app.js?v=64", html)
        self.assertIn("styles.css?v=46", html)
        self.assertIn("v64", read("staff/sw.js"))

    def test_product_groups_migration(self):
        sql = read("supabase/migrations/20261224000000_create_product_groups.sql")
        for token in (
            "create table if not exists public.product_groups",
            "add column if not exists group_id uuid",
            "references public.product_groups(id) on delete set null",
            "enable row level security",
            "erp read master", "erp write master",
            "('CUTS')", "('GROUND')", "('MISC')", "('ORGANS')",
            "('PET TREATS')", "('STOCK PARTS')", "('TURKEY')", "('WHOLE')",
        ):
            self.assertIn(token, sql)

    def test_labels_tab_classifies_products_into_groups(self):
        app = read("staff/app.js")
        for token in (
            "productGroups: []", "selectedGroupId: ''",
            "product_groups?select=id,name&order=name.asc",
            "group_id,product_groups(name)",
            "buildGroupsCard", "groupNameFor", "saveGroup", "deleteGroup",
            "id: 'erp-group'", "group_id: field('erp-group') || null",
            "makeTable(['SKU', 'Name', 'Group', 'Target', 'Status', 'Label', '']",
        ):
            self.assertIn(token, app)

    def test_agent_refreshes_master_data(self):
        self.assertIn("self.refresh_master()", self.agent)

    def test_agent_clears_stale_weight(self):
        self.assertIn("if not sample.stable:", self.agent)
        self.assertIn('self.state["settled_g"] = None', self.agent)
        self.assertIn("return self.tracker.current(max_age_s=", self.agent)
        self.assertIn("import printer", self.agent)

    def test_seed_and_selftest_present(self):
        seed = read("supabase/seed/erp_seed.sql")
        self.assertIn("Products are no longer seeded here", seed)
        self.assertIn("insert into public.stations", seed)
        selftest = read("station/selftest.py")
        self.assertIn("MockPrinter", selftest)
        self.assertIn("ALL SELFTEST CHECKS PASSED", selftest)

    def test_zpl_field_escaping(self):
        self.assertEqual(zpl.zpl_field("AB^C~D_E\\F"), "AB_5EC_7ED_5FE_5CF")

    def test_render_requires_every_placeholder(self):
        fields = {
            "LOGO": "^GFA,1,1,1,00^FS", "PRODUCT_NAME": "Whole Bird",
            "CUSTOMER_NAME": "Farm", "NET_WEIGHT_DISPLAY": "1.25 LB",
            "LOT_CODE": "62401", "RUN_CODE": "R1", "PRODUCTION_DATE": "2026-12-17",
            "PRINTED_BARCODE": "62401-X", "ESTABLISHMENT_NO": "VA-0123",
        }
        rendered = zpl.render_zpl(self.template, fields)
        self.assertIn("NET WT 1.25 LB", rendered)
        self.assertIn("^GFA,1,1,1,00^FS", rendered)
        self.assertNotIn("{{", rendered)
        with self.assertRaises(KeyError):
            zpl.render_zpl("^XA^FD{{MISSING}}^FS^XZ", {})

    def test_scale_line_parsing(self):
        stable = scale.parse_line("ST,+0001234", ["ST"], ["US"])
        self.assertIsNotNone(stable)
        self.assertTrue(stable.stable)
        self.assertEqual(stable.weight_g, 1234.0)
        unstable = scale.parse_line("US,+0001230", ["ST"], ["US"])
        self.assertFalse(unstable.stable)
        self.assertIsNone(scale.parse_line("garbage", ["ST"], ["US"]))

    def test_settle_tracker_needs_consistent_stable_readings(self):
        tracker = settle.StableWeightTracker(samples=4, tolerance_g=2.0, settle_ms=0)
        for value in (1000, 1001, 1000, 1001):
            tracker.add(scale.WeightSample(float(value), True, "ST"))
        self.assertEqual(tracker.current(), 1000.5)
        tracker.add(scale.WeightSample(1100.0, True, "ST"))
        self.assertIsNone(tracker.current())  # outlier breaks the window
        tracker.add(scale.WeightSample(900.0, False, "US"))
        self.assertIsNone(tracker.current())  # instability resets the window


if __name__ == "__main__":
    unittest.main()
