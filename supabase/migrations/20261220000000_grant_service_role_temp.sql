-- The ingest Edge Function calls PostgREST with SUPABASE_SERVICE_ROLE_KEY.
-- service_role bypasses RLS but still needs explicit table privileges.
grant usage on schema public to service_role;
grant select on public.temp_devices, public.temp_readings,
               public.temp_ingest_audit, public.temp_export_audit
  to service_role;
grant insert on public.temp_readings, public.temp_ingest_audit,
               public.temp_export_audit
  to service_role;
grant update on public.temp_export_audit to service_role;
