# Setup checklist

## 1. Push the repo

```bash
cd /home/ham-been/chickentown-cutsheets
git remote add origin https://github.com/<account>/chickentown-cutsheets.git
git push -u origin main
```

Leave any starter README/license unchecked when creating the GitHub repo.

## 2. Apply the database schema

In the Supabase SQL editor, run
`supabase/migrations/20261203000000_create_cutsheet.sql`. It is idempotent.

Verify these exist: `cutsheet_submissions`, `cutsheet_edit_requests`,
`cutsheet_audit`, and functions `approve_cutsheet_edit`, `reject_cutsheet_edit`.

## 3. Create the manager login

In Supabase → Authentication → Users → Add user, create one user with an email
and a password. That password is the login code the plant manager enters on the
staff dashboard. No other accounts are needed.

Staff access is enforced by RLS: anonymous visitors can only submit cut sheets
and edit requests; only the authenticated manager account can read cut sheets
or approve/reject edits.

## 4. Configure GitHub Pages

In the GitHub repo, add Actions secrets:

| Secret | Value |
|---|---|
| `CUTSHEET_SUPABASE_URL` | `https://<project>.supabase.co` |
| `CUTSHEET_SUPABASE_ANON_KEY` | the project's anon/public key |

Settings → Pages → Source: **GitHub Actions**. The workflow generates
`config.js` for both apps from these secrets.

URLs after deploy:
- Client form: `https://<account>.github.io/chickentown-cutsheets/cut-sheet/`
- Staff dashboard: `https://<account>.github.io/chickentown-cutsheets/staff/`

## 5. Pilot

1. Open the client form on a phone, choose Broiler or Turkey, enter a test farm,
   date and bird counts, and submit.
2. Open the staff dashboard, sign in with the manager account, and confirm the
   cut sheet appears with the bird-flow breakdown.
3. If multiple farms submit in the same week, use the farm selector to toggle
   between them.
4. Submit an edit from the client form, confirm it appears as pending in the
   staff dashboard, then approve or reject it.

## Security notes

- The anon key is public by design; RLS is the access boundary.
- Client submissions cannot read other farms' data (no SELECT policy for anon).
- Custom labels are toggled by the client but must be physically supplied by
  the farm; CPS bills per bag on the backend.
