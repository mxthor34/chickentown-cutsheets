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

    def test_every_contract_key_is_used_by_both_apps(self):
        keys = set(re.findall(r"`((?:b_|t_)[a-z_]+)`", self.contract))
        keys |= {"farm_name", "contact_phone", "slaughter_date", "species",
                 "approx_birds", "custom_labels", "custom_label_notes", "notes"}
        self.assertGreater(len(keys), 40)
        def used(key, source):
            if key in source:
                return True
            # The PWA derives organ keys as `<base>_packaging` / `_retail_packs`.
            for suffix in ("_packaging", "_retail_packs"):
                if key.endswith(suffix) and key[:-len(suffix)] in source:
                    return True
            return False

        missing_web = sorted(k for k in keys if not used(k, self.web))
        missing_staff = sorted(k for k in keys if not used(k, self.staff))
        self.assertEqual(missing_web, [], "web/app.js missing keys: %s" % missing_web)
        self.assertEqual(missing_staff, [], "staff/app.js missing keys: %s" % missing_staff)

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
        self.assertIn("# PIECES BONE-IN", self.staff)
        self.assertIn("# PIECES BONELESS", self.staff)

    def test_schema_has_tables_triggers_and_rls(self):
        for obj in ("cutsheet_submissions", "cutsheet_edit_requests", "cutsheet_audit",
                    "log_cutsheet_change", "approve_cutsheet_edit", "reject_cutsheet_edit"):
            self.assertIn(obj, self.schema)
        self.assertIn("enable row level security", self.schema)
        self.assertIn("for insert to anon", self.schema)
        self.assertIn("for select to authenticated", self.schema)


if __name__ == "__main__":
    unittest.main(verbosity=2)
