-- Rules the API already enforces, now held by the schema for every writer
-- (Studio included). No existing row broke any of them when this was written.

alter table public.tasks alter column status set not null;

alter table public.tasks alter column created_at set not null, alter column updated_at set not null;
alter table public.events alter column created_at set not null, alter column updated_at set not null;
alter table public.projects alter column created_at set not null, alter column updated_at set not null;
alter table public.features alter column created_at set not null, alter column updated_at set not null;

-- As the backend's _check_order: an event ends strictly after it starts.
alter table public.events add constraint events_end_after_start check (end_at > start_at);

-- Supabase linter (function_search_path_mutable). The bodies only call now(),
-- which resolves in pg_catalog.
alter function public.set_updated_at() set search_path = '';
alter function public.set_notes_updated_at() set search_path = '';

-- Whether a feature's notes hold any non-whitespace text, so feature lists can
-- leave the (growing) notes text itself out.
alter table public.features
    add column has_notes boolean generated always as (coalesce(notes ~ '\S', false)) stored;

notify pgrst, 'reload schema';
