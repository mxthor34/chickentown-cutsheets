#!/usr/bin/env python3
"""Static integration checks across the cut-sheet pipeline."""
import os
import re
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


class ContractTests(unittest.TestCase):
    def setUp(self):
        self.contract = read("CONTRACT.md")
        self.web = read("web/app.js")
        self.staff = read("staff/app.js")
        self.schema = read("supabase/migrations/20261203000000_create_cutsheet.sql")
        self.haccp_schema = read("supabase/migrations/20261209000000_create_haccp_logs.sql")

    def test_every_contract_key_is_used_by_both_apps(self):
        keys = set(re.findall(r"`((?:b_|t_)[a-z_]+)`", self.contract))
        keys |= {"farm_name", "contact_phone", "slaughter_date", "species",
                 "approx_birds", "custom_labels", "custom_label_notes", "notes"}
        self.assertGreater(len(keys), 40)
        def used(key, source):
            if key in source:
                return True
            # The PWA derives organ keys as `<base>_packaging` / `_retail_packs`.
            for suffix in ("_packaging", "_packs"):
                if key.endswith(suffix) and key[:-len(suffix)] in source:
                    return True
            return False

        missing_web = sorted(k for k in keys if not used(k, self.web))
        missing_staff = sorted(k for k in keys if not used(k, self.staff))
        self.assertEqual(missing_web, [], "web/app.js missing keys: %s" % missing_web)
        self.assertEqual(missing_staff, [], "staff/app.js missing keys: %s" % missing_staff)

    def test_deboning_fee_shown_on_client_form(self):
        form = read("web/index.html")
        self.assertEqual(form.count("(+$1.00 per bird)"), 3)
        self.assertEqual(form.count("(+$5.00 per bird)"), 1)
        self.assertEqual(form.count("(+$2.50 per bird)"), 2)
        self.assertEqual(form.count('<p class="help small debone-hint"># Birds</p>'), 6)
        css = read("web/styles.css")
        self.assertIn('href="./styles.css?v=26"', form)
        self.assertIn(".help.small.debone-hint", css)
        self.assertIn("padding-right: 11px", css)

    def test_whole_leg_option(self):
        form = read("web/index.html")
        self.assertIn('data-count="b_whole_leg"', form)
        self.assertIn('data-toggle="b_whole_leg"', form)
        self.assertIn("'b_whole_leg'", self.web)
        self.assertIn("'b_whole_leg'", self.staff)
        self.assertIn("# Full Cut Birds -&gt; Whole Leg Option:", form)
        self.assertIn("# Birds Designated for Whole Legs", self.staff)

    def test_ground_and_sausage_fees_shown_on_client_form(self):
        form = read("web/index.html")
        self.assertEqual(form.count("($1.5 per 1lb pack)"), 2)
        self.assertEqual(form.count("($2.25 per 1lb pack)"), 8)

    def test_custom_labels_note_has_no_billing_text(self):
        self.assertNotIn("Billing and pricing are handled by CPS staff", read("web/index.html"))

    def test_approx_birds_has_no_hint_text(self):
        self.assertNotIn("Whole number, 0 or more", read("web/index.html"))

    def test_broiler_hints_removed(self):
        form = read("web/index.html")
        self.assertNotIn("bulk back boxes", form)
        self.assertNotIn("Shown on the staff cut sheet next to the full cut bird count.", form)
        self.assertLess(form.index("Quarter cut: 2 leg-quarter packs"), form.index("Full Cut Bird Options"))

    def test_option_lists_have_commas_between_entries(self):
        # A missing comma makes two adjacent option arrays parse as indexing.
        for source in (self.web, self.staff):
            self.assertIsNone(re.search(r"\]\n\s+\['[bt]_", source))

    def test_web_posts_plain_inserts_without_prefer(self):
        self.assertIn("/rest/v1/cutsheet_submissions", self.web)
        self.assertIn("/rest/v1/cutsheet_edit_requests", self.web)
        self.assertIn("crypto.randomUUID", self.web)
        # Comments explaining the choice are fine; the header must not be sent.
        self.assertNotIn("'Prefer'", self.web)
        self.assertNotIn('"Prefer"', self.web)
        self.assertNotIn("Prefer: resolution", self.web)

    def test_staff_has_login_farm_toggle_and_approval(self):
        self.assertIn("/auth/v1/token?grant_type=password", self.staff)
        self.assertIn("approve_cutsheet_edit", self.staff)
        self.assertIn("reject_cutsheet_edit", self.staff)
        self.assertIn("All farms", read("staff/index.html"))
        self.assertIn("CUT INSTRUCTIONS", self.staff.upper())
        self.assertIn("['Farm', 'LOT #', 'Slaughter date', 'Species', 'Approx birds', 'Status', 'Contact phone']", self.staff)
        self.assertIn("function julianLot(dateText, farmName)", self.staff)
        self.assertIn("julianLot(s.date, s.farm)", self.staff)
        self.assertIn("'maranatha farms': '101'", self.staff)
        self.assertIn("'pamplin poultry': '100'", self.staff)
        self.assertIn("String(year % 100).padStart(2, '0') + String(dayOfYear).padStart(3, '0')", self.staff)
        for header in ("DEBONE (# Birds)", "DEBONE (# Pieces)",
                       "# PIECES (For Grinding)", "# PIECES (For Retail Packs)"):
            self.assertIn(header, self.staff)
        self.assertIn("'THIGHS'", self.staff)
        self.assertIn("'DRUMSTICKS'", self.staff)
        self.assertIn("# PIECES BONE-IN", self.staff)
        self.assertIn("var separatedLegs = Math.max(0, full - wholeLeg);", self.staff)
        self.assertIn("Math.max(0, separatedLegs - thighDeboned) * 2", self.staff)
        self.assertIn("Math.max(0, separatedLegs - drumGrind) * 2", self.staff)
        self.assertIn("['WHOLE LEGS', wholeLeg * 2]", self.staff)
        self.assertIn("deboningBlocks(a, 'b')", self.staff)
        self.assertIn("deboningBlocks(a, 't')", self.staff)
        self.assertNotIn("buildServices(", self.staff)

    def test_bone_part_percentage_options(self):
        form = read("web/index.html")
        for key in ("b_feet_retail_pct", "b_neck_pet_treat_pct", "b_backs_broth_pct",
                    "t_feet_bulk_pct", "t_neck_no_back_pct", "b_backs_pet_meal_pct",
                    "b_feet_broth_pct", "b_neck_broth_pct",
                    "t_feet_broth_pct", "t_neck_broth_pct"):
            self.assertIn('data-count="' + key + '"', form)
        for key in ("t_feet_pet_treat_pct", "t_neck_pet_treat_pct", "t_backs_pet_meal_pct"):
            self.assertNotIn(key, form)
            self.assertNotIn(key, self.staff)
        self.assertNotIn('data-toggle="t_backs_retail_pct"', form)
        self.assertNotIn("t_backs_retail_pct", self.staff)
        for price in ("$2 per ~30-lb lined bulk box", "$4 per 4-oz dehydrated pet treat pack",
                      "$2 per 3-5-lb retail pack / stock bag", "$5 per 1-lb ground pet meal",
                      "$4 per quart bone broth production", "Do not want back ($0)"):
            self.assertIn(price, form)
            self.assertIn(price, self.staff)
        self.assertIn("right(k, 4) = '_pct' and jsonb_typeof(v) <> 'number'", self.schema)

    def test_organ_percentage_options(self):
        form = read("web/index.html")
        for key in ("b_livers_bulk_pct", "b_hearts_no_back_pct",
                    "b_livers_pet_treat_pct", "t_hearts_retail_pct"):
            self.assertIn('data-count="' + key + '"', form)
        for key in ("t_livers_pet_treat_pct", "t_hearts_pet_treat_pct"):
            self.assertNotIn(key, form)
            self.assertNotIn(key, self.staff)
        for price in ("$2 per 10-lb bag", "$2 per 1-lb retail-ready pack",
                      "$4 per 4-oz dehydrated pack", "Do not want back ($0)"):
            self.assertIn(price, form)
            self.assertIn(price, self.staff)
        self.assertIn("% of each organ by option", self.staff)
        self.assertNotIn("Legacy instruction", self.staff)

    def test_haccp_logs_are_wired_across_staff_and_backup(self):
        haccp = read("staff/app.js")
        self.assertIn("tab-haccp", read("staff/index.html"))
        self.assertIn("submit_haccp_log", haccp)
        self.assertIn("auth.uid() =", self.schema)
        self.assertIn("auth.uid() =", self.haccp_schema)
        self.assertIn("set search_path = ''", self.schema)
        self.assertIn("set search_path = ''", self.haccp_schema)
        self.assertNotIn("coalesce(auth.email(), '') =", self.schema)
        self.assertNotIn("coalesce(auth.email(), '') =", self.haccp_schema)
        self.assertIn("public.submit_haccp_log", self.haccp_schema)
        self.assertIn("create table if not exists public.haccp_logs", self.haccp_schema)
        self.assertIn("create table if not exists public.haccp_log_audit", self.haccp_schema)
        self.assertIn("public.is_cps_manager()", self.haccp_schema)
        binder = os.path.join(os.path.dirname(ROOT), "Downloads/dashboard/repo/scripts/export_haccp_binder.py")
        with open(binder, encoding="utf-8") as fh:
            exporter = fh.read()
        start = haccp.index("var HACCP_ITEMS")
        end = haccp.index("var HACCP_TYPES", start)
        js_keys = set(re.findall(r"\['([a-z_]+)',", haccp[start:end]))
        py_start = exporter.index("ITEMS = {")
        py_end = exporter.index("def result", py_start)
        py_keys = set(re.findall(r'\("([a-z_]+)",', exporter[py_start:py_end]))
        self.assertGreater(len(js_keys), 30)
        self.assertEqual(js_keys, py_keys)
        self.assertNotIn("op_preshipment_review", js_keys)
        self.assertIn("p_preshipment_result", self.haccp_schema)
        self.assertIn("preshipment_initials", self.haccp_schema)
        haccp_section = haccp[start:end]
        form_start = haccp.index("function buildHaccpForm")
        form_end = haccp.index("function submitHaccp", form_start)
        form = haccp[form_start:form_end]
        self.assertIn("type: 'checkbox'", form)
        self.assertNotIn("text: 'N/A'", form)
        self.assertNotIn("haccpField('Corrective action'", form)
        self.assertIn("type === 'operational'", form)
        import importlib.util
        binder_path = os.path.join(os.path.dirname(ROOT), "Downloads/dashboard/repo/scripts/export_haccp_binder.py")
        spec = importlib.util.spec_from_file_location("haccp_binder", binder_path)
        binder_mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(binder_mod)
        sample = {"log_type": "operational", "log_date": "2026-12-01",
                  "completed_by": "manager", "initials": "QA", "answers": {},
                  "notes": "", "product_disposition": ""}
        rendered = binder_mod.render("2026-12", [sample])
        for heading in ("General", "Slaughter — CCP1B", "Pet Treat Production [VDACS]"):
            self.assertIn("<h3>%s</h3>" % heading, rendered)
        self.assertEqual(rendered.count("<table>"), 6)
        self.assertIn("<h3>Pre-Shipment Review</h3>", rendered)
        self.assertIn('data-haccp-preshipment', haccp)
        self.assertIn("p_preshipment_initials", haccp)
        self.assertLess(form.index("form.append(buildCcpRows(previous))"),
                        form.index("form.append(el('div', { class: 'field-grid' }, fields))"))
        self.assertLess(form.index("form.append(el('div', { class: 'field-grid' }, fields))"),
                        form.index("form.append(buildPreshipmentBlock(previous))"))
        self.assertIn("'Submit ' + HACCP_TITLES[type],", form)
        self.assertNotIn("' log'", form)
        self.assertLess(rendered.index("<strong>Notes:</strong>"),
                        rendered.index("<h3>Pre-Shipment Review</h3>"))
        self.assertIn("['General', items.general]", haccp)
        index = read("staff/index.html")
        self.assertIn("haccp-infrequent", index)
        for kind in ("corrective_action", "calibration", "gf_sanitation", "ccp1b"):
            self.assertIn(kind, haccp)
            self.assertIn(kind, exporter)
        self.assertNotIn("retraining or improvement noted", haccp)
        self.assertNotIn("retraining or improvement noted", exporter)
        self.assertIn("var HACCP_OBJECTIVES", haccp)
        for objective in (
            "All equipment is disassembled, cleaned, and sanitized before production.",
            "All equipment is disassembled, cleaned, and sanitized after production.",
            "Processing is performed under sanitary conditions to prevent direct and cross-contamination of the product.",
            "Ensure establishment grounds and facilities are maintaining less-than-daily sanitation."
        ):
            self.assertIn(objective, haccp)
            self.assertIn(objective, exporter)
        self.assertIn("<strong>Objective:</strong>", rendered)
        self.assertIn("var HACCP_CRITERIA", haccp)
        for text in (
            "Complete spray with 500ppm PAA, with even coverage in cavity and around carcass",
            "Spray and inspection performed for each bird, with logs and checks performed after each rack",
            "Re-spray batch and re-check control log"
        ):
            self.assertIn(text, haccp)
            self.assertIn(text, exporter)
        self.assertIn("var CCP_ROW_COUNT = 25", haccp)
        self.assertIn("ccp_rows", haccp)
        self.assertIn("ccp_rows", self.haccp_schema)
        self.assertIn("ccp_rows", exporter)
        for heading in ("Slaughter — CCP1B", "Debone / Further Processing / Ground Production",
                        "Bone Broth Production — CCP4B", "Pet Treat Production [VDACS]"):
            self.assertIn(heading, haccp)
            self.assertIn(heading, read("../Downloads/dashboard/repo/scripts/export_haccp_binder.py"))

    def test_hardening_guards(self):
        client_sw = read("web/sw.js")
        self.assertNotIn("cache.put('config.js'", client_sw)
        framework = os.path.dirname(ROOT) + "/Downloads/dashboard/repo/"
        rbf_sw = open(os.path.join(os.path.dirname(ROOT), "rbf-daily-production/web/sw.js"), encoding="utf-8").read()
        self.assertNotIn("cache.put('config.js'", rbf_sw)
        health = open(framework + "scripts/health_check.sh", encoding="utf-8").read()
        self.assertNotIn("/tmp/health-rbf", health)
        self.assertIn("commonpath", open(framework + "backup/backup_supabase.py", encoding="utf-8").read())
        self.assertNotIn("cps_manager_password", open(framework + "backup/backup_supabase.py", encoding="utf-8").read())
        self.assertIn("*.token", read(".gitignore"))
        self.assertIn("*.token", open(framework + ".gitignore", encoding="utf-8").read())
        self.assertIn("_site", open(os.path.join(os.path.dirname(ROOT),
            "rbf-daily-production/.github/workflows/deploy-pages.yml"), encoding="utf-8").read())
        self.assertNotIn("exc.read()", open(os.path.join(os.path.dirname(ROOT),
            "rbf-daily-production/bridge/poll_submissions.py"), encoding="utf-8").read())
        self.assertIn("scrubSyncedRecord", read("web/app.js"))
        daily = open(framework + "scripts/daily_health.sh", encoding="utf-8").read()
        self.assertIn("health_check.sh", daily)
        self.assertIn("check_url", daily)
        self.assertIn("check_deploy", daily)
        self.assertIn("warn()", daily)

    def test_schema_has_tables_triggers_and_rls(self):
        for obj in ("cutsheet_submissions", "cutsheet_edit_requests", "cutsheet_audit",
                    "log_cutsheet_change", "approve_cutsheet_edit", "reject_cutsheet_edit"):
            self.assertIn(obj, self.schema)
        self.assertIn("enable row level security", self.schema)
        self.assertIn("for insert to anon", self.schema)
        self.assertIn("for select to authenticated", self.schema)
        for guard in ("public.is_cps_manager()", "public.can_read_cps()",
                      "validate_cutsheet_edit_request", "Invalid pack size for %",
                      "Not authorized"):
            self.assertIn(guard, self.schema)


class TemperaturePageTests(unittest.TestCase):
    def setUp(self):
        self.index = read("staff/index.html")
        self.app = read("staff/app.js")
        self.css = read("staff/styles.css")
        self.sw = read("staff/sw.js")
        self.contract = read("CONTRACT.md")
        self.setup = read("SETUP.md")
        self.migration = read("supabase/migrations/20261210000000_create_temperature_logs.sql")
        self.limits_migration = read("supabase/migrations/20261211000000_temperature_per_channel_limits.sql")
        self.function = read("supabase/functions/ingest-temp/index.ts")
        self.function_doc = read("supabase/functions/ingest-temp/README.md")

    def test_tab_and_view_are_wired(self):
        for token in ('id="tab-temp"', 'data-view="temp"', 'id="view-temp"',
                      'id="temp-chart"', 'id="temp-device-form"',
                      'id="td-min-1"', 'id="td-max-1"',
                      'id="td-min-2"', 'id="td-max-2"',
                      'id="td-label-1"', 'id="td-label-2"'):
            self.assertIn(token, self.index)
        for token in ("'tab-temp'", "'view-temp'", "'temp'",
                      "function renderTempChart", "function renderTemp(",
                      "function exportTempCsv", "function registerTempDevice",
                      "function tempLimits", "function tempChannelLabel",
                      "p_channel1_label", "p_channel2_label",
                      "p_threshold1_min", "p_threshold2_max"):
            self.assertIn(token, self.app)
        self.assertIn(".temp-svg", self.css)
        self.assertIn(".temp-register", self.css)

    def test_new_shell_version_is_cached(self):
        self.assertIn("v60", self.sw)
        self.assertIn("app.js?v=60", self.index)
        self.assertIn("res.status === 404", self.app)

    def test_migration_has_tables_rpcs_and_audit(self):
        for obj in ("temp_devices", "temp_readings", "temp_ingest_audit",
                    "temp_export_audit", "register_temp_device", "begin_temp_export",
                    "finalize_temp_export", "can_read_temperature",
                    "temp_reading_dedupe"):
            self.assertIn(obj, self.migration)
        self.assertIn("enable row level security", self.migration)
        self.assertIn("revoke all on public.temp_devices, public.temp_readings",
                      self.migration)
        self.assertIn("for select to authenticated using (public.can_read_temperature())",
                      self.migration)
        self.assertIn("security definer", self.migration)
        for token in ("threshold1_min", "threshold1_max",
                      "threshold2_min", "threshold2_max",
                      "p_threshold1_min", "p_threshold2_max",
                      "channel1_label", "channel2_label",
                      "p_channel1_label", "p_channel2_label",
                      "'channel_label'"):
            self.assertIn(token, self.migration)
        for token in ("add column if not exists threshold1_min",
                      "add column if not exists channel1_label",
                      "drop constraint if exists temp_device_thresholds",
                      "drop function if exists public.register_temp_device",
                      "'channel_label'"):
            self.assertIn(token, self.limits_migration)

    def test_ingest_decodes_both_device_families(self):
        for token in ("decodeLtc2", "decodeLht65n", "x-ingest-secret",
                      "resolution=ignore-duplicates", "PROBE_DISCONNECTED",
                      "CLOCK_DRIFT", "datalog_backfill", "ChirpStack", "TTN",
                      "deduplicationId", "frame_key"):
            self.assertIn(token, self.function)
        self.assertIn("temp_reading_frame_key_idx",
                      read("supabase/migrations/20261219000000_temp_frame_key.sql"))
        self.assertIn("grant select on public.temp_devices",
                      read("supabase/migrations/20261220000000_grant_service_role_temp.sql"))
        self.assertNotIn("SUPABASE_SERVICE_ROLE_KEY", self.index)
        self.assertIn("INGEST_SECRET", self.function_doc)

    def test_docs_and_contract_cover_temperature(self):
        self.assertIn("## Temperature monitoring", self.contract)
        self.assertIn("ingest-temp", self.setup)
        self.assertIn("Temperature tab", read("staff/README.md"))
        self.assertIn("temperature", read("README.md").lower())


class ChecklistTests(unittest.TestCase):
    def setUp(self):
        self.index = read("staff/index.html")
        self.app = read("staff/app.js")
        self.css = read("staff/styles.css")
        self.sw = read("staff/sw.js")
        self.contract = read("CONTRACT.md")
        self.setup = read("SETUP.md")
        self.migration = read(
            "supabase/migrations/20261212000000_create_cutsheet_progress.sql")
        self.new_migration = read(
            "supabase/migrations/20261212010000_add_checklist_sections.sql")
        self.fix_migration = read(
            "supabase/migrations/20261212020000_fix_checklist_function_lookup.sql")
        self.quarter_migration = read(
            "supabase/migrations/20261212030000_add_quarter_cut_checklist.sql")
        framework = os.path.dirname(ROOT) + "/Downloads/dashboard/repo/"
        self.backup = open(framework + "backup/backup_supabase.py",
                           encoding="utf-8").read()
        self.exporter = open(framework + "scripts/export_cutsheet_checklists.py",
                             encoding="utf-8").read()
        self.health = open(framework + "scripts/health_check.sh",
                           encoding="utf-8").read()

    def test_detail_rail_and_list_progress_are_wired(self):
        for token in ("class: 'detail-layout'", "buildProgressRail",
                      "progressStats", "PROGRESS_ITEMS", "data-progress-key",
                      "data-progress-initials", "progress-bar", "markDirty",
                      "save_cutsheet_progress", "finalize_cutsheet_progress",
                      "reopen_cutsheet_progress"):
            self.assertIn(token, self.app)
        for token in ("<th>Progress</th>", "<th>Progress updated</th>"):
            self.assertIn(token, self.index)
        for token in (".detail-layout", ".progress-rail", ".progress-bar",
                      ".list-progress"):
            self.assertIn(token, self.css)

    def test_nine_sections_and_three_states(self):
        for key in ("whole_birds", "half_birds", "spatch_birds",
                    "quarter_cut_birds", "full_cut_birds", "deboning_services",
                    "ground_product", "organs", "bone_parts"):
            self.assertIn("['" + key + "'", self.app)
            self.assertIn(key, self.quarter_migration)
            self.assertIn(key, self.contract)
            self.assertIn('("' + key + '"', self.exporter)
        for key in ("whole_birds", "half_birds", "spatch_birds",
                    "full_cut_birds", "deboning_services", "ground_product"):
            self.assertIn(key, self.migration)
        self.assertIn("exactly nine keys", self.contract)
        for token in ("'WIP'", "'DONE'", "'Not started'", "wip * 0.5"):
            self.assertIn(token, self.app)

    def test_zero_bird_sections_are_voided(self):
        for token in ("PROGRESS_COUNT_KEYS", "isVoidedSection",
                      "data-progress-void", "VOID · 0 birds", "stats.active",
                      "b_cut_quarter", "t_whole_turkeys",
                      "ground_product: ['b_ground_plain_pct', 't_ground_plain_pct']"):
            self.assertIn(token, self.app)
        self.assertIn(".progress-row.voided", self.css)
        self.assertIn(".void-badge", self.css)
        for token in ("COUNT_KEYS", "is_voided", "Voided (0 birds)",
                      "b_cut_quarter", '"ground_product": ["b_ground_plain_pct"'):
            self.assertIn(token, self.exporter)
        self.assertIn("voided automatically", self.contract)
        self.assertIn("Ground product (`b_ground_plain_pct`", self.contract)
        self.assertIn("voided\nautomatically", read("staff/README.md"))

    def test_migration_has_rpcs_audit_and_rls(self):
        for obj in ("cutsheet_progress", "cutsheet_progress_audit",
                    "save_cutsheet_progress", "finalize_cutsheet_progress",
                    "reopen_cutsheet_progress", "log_cutsheet_progress_change",
                    "cutsheet_progress_audit_trigger"):
            self.assertIn(obj, self.migration)
        for token in ("enable row level security", "revoke all",
                      "security definer", "Not authorized",
                      "submitted_at is not null", "set search_path = ''",
                      "exactly six sections"):
            self.assertIn(token, self.migration)
        self.assertIn("20261212000000_create_cutsheet_progress.sql", self.setup)
        for token in ("exactly eight sections", "organs", "bone_parts",
                      "grant execute on function public.save_cutsheet_progress"):
            self.assertIn(token, self.new_migration)
        self.assertIn("20261212010000_add_checklist_sections.sql", self.setup)
        for migration in (self.migration, self.new_migration, self.fix_migration,
                          self.quarter_migration):
            self.assertIn("public.jsonb_object_length(p_answers)", migration)
        self.assertIn("20261212020000_fix_checklist_function_lookup.sql", self.setup)
        for token in ("exactly nine sections", "quarter_cut_birds",
                      "grant execute on function public.save_cutsheet_progress"):
            self.assertIn(token, self.quarter_migration)
        self.assertIn("20261212030000_add_quarter_cut_checklist.sql", self.setup)

    def test_encrypted_export_is_wired(self):
        self.assertIn('"cutsheet_progress"', self.backup)
        self.assertIn('"cutsheet_progress_audit"', self.backup)
        for token in ("CPS Production Checklists", "ismount", "commonpath",
                      "cutsheet_progress", "atomic_write"):
            self.assertIn(token, self.exporter)
        self.assertIn("cutsheet_progress", self.health)
        self.assertIn("CPS Production Checklists", self.health)

    def test_docs_and_shell_version(self):
        self.assertIn("## Per-cut-sheet production checklist", self.contract)
        self.assertIn("## 7. Production checklist", read("staff/README.md"))
        self.assertIn("v60", self.sw)
        self.assertIn("app.js?v=60", self.index)
        self.assertIn("styles.css?v=46", self.index)


class FunctionHardeningTests(unittest.TestCase):
    def test_public_helper_calls_are_schema_qualified(self):
        # Functions use `set search_path = ''`; an unqualified call to a public
        # helper fails at runtime with SQLSTATE 42883 or 42501.
        paths = (
            "supabase/migrations/20261203000000_create_cutsheet.sql",
            "supabase/migrations/20261209000000_create_haccp_logs.sql",
            "supabase/migrations/20261215000000_qualify_jsonb_object_length.sql",
        )
        for path in paths:
            for line in read(path).splitlines():
                if line.lstrip().startswith('--'):
                    continue
                self.assertNotRegex(
                    line, r'(?<!\.)\bjsonb_object_length\s*\(',
                    '%s has an unqualified helper call: %s' % (path, line))

    def test_cutsheet_validators_run_as_definer(self):
        source = read("supabase/migrations/20261203000000_create_cutsheet.sql")
        for name in ("validate_cutsheet_submission", "validate_cutsheet_edit_request"):
            pattern = (r'create or replace function public\.' + name +
                       r'\(\)\s*\nreturns trigger language plpgsql security definer')
            self.assertRegex(source, pattern)

    def test_healthcheck_writes_are_rolled_back(self):
        source = read("supabase/migrations/20261216000000_healthcheck_cutsheet_write.sql")
        self.assertIn("healthcheck_cutsheet_write", source)
        self.assertIn("raise exception using errcode = 'P0001'", source)
        self.assertIn("when sqlstate 'P0001' then", source)
        self.assertIn("grant execute on function public.healthcheck_cutsheet_write() to anon", source)
        health = read("../Downloads/dashboard/repo/scripts/health_check.sh")
        self.assertIn("healthcheck_cutsheet_write", health)
        self.assertIn("client cut-sheet write path", health)


class HaccpProcessSelectorTests(unittest.TestCase):
    def test_preop_process_checkboxes_are_wired(self):
        app = read("staff/app.js")
        for key in ("preop_process_slaughter", "preop_process_post_processing",
                    "preop_process_grinding", "preop_process_rte",
                    "preop_process_pet_treats"):
            self.assertIn(key, app)
        self.assertIn("'Pet Treats'", app)
        for token in ("data-haccp-optional", "haccpProcessResult",
                      "Processes occurring today"):
            self.assertIn(token, app)
        self.assertIn("v60", read("staff/sw.js"))
        self.assertIn("app.js?v=60", read("staff/index.html"))
        for token in ("HACCP_PROCESS_SECTIONS", "haccpSectionEnabled",
                      "if (input.disabled) return", "not applicable today",
                      "Pre-Operational log for this date"):
            self.assertIn(token, app)

    def test_new_keys_are_accepted_by_rpc(self):
        migration = read("supabase/migrations/20261217000000_add_preop_processes.sql")
        for key in ("preop_process_slaughter", "preop_process_post_processing",
                    "preop_process_grinding", "preop_process_rte"):
            self.assertIn(key, migration)
        self.assertIn("public.jsonb_object_length(p_answers)", migration)
        self.assertIn("security definer", migration)
        pet_migration = read("supabase/migrations/20261218000000_add_preop_pet_treats.sql")
        self.assertIn("preop_process_pet_treats", pet_migration)
        self.assertIn("preop_process_pet_treats", read("CONTRACT.md"))


    def test_haccp_operational_sop_matches_current_prps(self):
        app = read("staff/app.js")
        framework = os.path.dirname(ROOT) + "/Downloads/dashboard/repo/"
        with open(framework + "scripts/export_haccp_binder.py",
                  encoding="utf-8") as fh:
            exporter = fh.read()
        migration = read(
            "supabase/migrations/20261219000000_update_haccp_operational_sop.sql")
        for key in ("op_product_reconditioning", "op_rte_sanitation",
                    "op_rte_hotfill", "op_broth_sealed_transport",
                    "op_broth_separated_storage"):
            self.assertIn("['" + key + "'", app)
            self.assertIn('("' + key + '"', exporter)
        for key in ("op_rte_staging", "op_rte_cook", "op_rte_chill",
                    "op_pet_treat_odor"):
            self.assertNotIn("['" + key + "'", app)
            self.assertNotIn('("' + key + '"', exporter)
        self.assertIn("Operations – Generic - Sanitation SOP Log",
                      read("CONTRACT.md"))
        self.assertIn("20261219000000_update_haccp_operational_sop.sql",
                      read("SETUP.md"))


    def test_manager_can_edit_submitted_cutsheet(self):
        migration = read(
            "supabase/migrations/20261220000000_add_manager_cutsheet_edit.sql")
        for token in ("edit_cutsheet_submission", "edit_reason", "edit_initials",
                      "set_config('cutsheet.edit_reason'", "grant execute"):
            self.assertIn(token, migration)
        app = read("staff/app.js")
        for token in ("buildCutSheetEditCard", "edit_cutsheet_submission",
                      "data-edit-key", "Save edit"):
            self.assertIn(token, app)
        self.assertIn("edit_cutsheet_submission", read("CONTRACT.md"))
        self.assertIn("20261220000000_add_manager_cutsheet_edit.sql",
                      read("SETUP.md"))
        self.assertIn(".edit-meta-fields", read("staff/styles.css"))
        self.assertEqual(app.count("function buildCutSheetEditCard"), 1)
        for token in ("function editorDefault", "return 'split'",
                      "return 'BULK'", "return 'bone_in'"):
            self.assertIn(token, app)


if __name__ == "__main__":
    unittest.main(verbosity=2)
