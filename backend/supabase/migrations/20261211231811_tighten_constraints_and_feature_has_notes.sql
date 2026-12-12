-- Supabase linter (function_search_path_mutable). The bodies only call now(),
-- which resolves in pg_catalog. NOT NULL, title checks, and events_end_after_start
-- already landed in 20261119193056_schema_constraints_created_via.sql.
alter function public.set_updated_at() set search_path = '';
alter function public.set_notes_updated_at() set search_path = '';

-- Whether a feature's notes hold any non-whitespace text, so feature lists can
-- leave the (growing) notes text itself out.
alter table public.features
    add column has_notes boolean generated always as (coalesce(notes ~ '\S', false)) stored;

notify pgrst, 'reload schema';
