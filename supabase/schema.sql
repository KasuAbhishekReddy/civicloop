-- ============================================================================
-- CivicLoop — Supabase / Postgres schema
-- ----------------------------------------------------------------------------
-- Run this once in the Supabase SQL Editor (Dashboard -> SQL Editor -> New query)
-- on a fresh project. It is idempotent — safe to re-run.
--
-- Mirrors src/types.ts. A `case` keeps its append-only Ledger of agent decisions
-- as a JSONB array (the running app already shapes a case that way), and the
-- dashboard `metrics` live in a single row keyed 'global'.
--
-- Auth model (v1 / demo): there is no real login — the app identifies a viewer by
-- a localStorage `viewerId`. RLS is therefore permissive (the public anon key may
-- read + write). Tightening this to real Supabase anonymous auth is a later task.
-- ============================================================================

-- ---- cases -----------------------------------------------------------------
create table if not exists public.cases (
  case_id           text primary key,
  title             text        not null default 'New civic report',
  category          text        not null default 'other',
  severity          int         not null default 3,
  hazard_flags      jsonb       not null default '[]'::jsonb,
  description       text        not null default '',
  status            text        not null default 'new',
  confidence        numeric     not null default 0.7,
  photo_url         text,
  photo_data_url    text,                       -- base64 preview (v1). Move to Storage later.
  location          jsonb       not null default '{}'::jsonb,
  routed_department jsonb,
  sla               jsonb,
  vote_count        int         not null default 1,
  confirmations     jsonb       not null default '[]'::jsonb,
  created_by        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  resolved_at       timestamptz,
  decisions         jsonb       not null default '[]'::jsonb   -- the append-only Ledger
);

create index if not exists cases_status_idx     on public.cases (status);
create index if not exists cases_created_at_idx  on public.cases (created_at desc);

-- ---- metrics (single global row) -------------------------------------------
create table if not exists public.metrics (
  id                    text primary key default 'global',
  reported              int         not null default 0,
  deduped               int         not null default 0,
  routed                int         not null default 0,
  resolved              int         not null default 0,
  escalated             int         not null default 0,
  avg_time_to_route_mins int        not null default 0,
  routing_accuracy      text        not null default 'No cases routed yet',
  last_updated          timestamptz not null default now()
);

-- Ensure the single global metrics row exists.
insert into public.metrics (id) values ('global')
on conflict (id) do nothing;

-- ---- Row Level Security ----------------------------------------------------
alter table public.cases   enable row level security;
alter table public.metrics enable row level security;

-- Permissive demo policies: the anon key can read + write everything.
-- (Replace `to anon, authenticated` rules with viewerId/uid checks when you add
-- real Supabase anonymous auth.)
drop policy if exists cases_read   on public.cases;
drop policy if exists cases_write  on public.cases;
drop policy if exists cases_update on public.cases;
drop policy if exists cases_delete on public.cases;
create policy cases_read   on public.cases for select using (true);
create policy cases_write  on public.cases for insert with check (true);
create policy cases_update on public.cases for update using (true) with check (true);
create policy cases_delete on public.cases for delete using (true);

drop policy if exists metrics_read   on public.metrics;
drop policy if exists metrics_write  on public.metrics;
drop policy if exists metrics_update on public.metrics;
create policy metrics_read   on public.metrics for select using (true);
create policy metrics_write  on public.metrics for insert with check (true);
create policy metrics_update on public.metrics for update using (true) with check (true);

-- ---- Realtime --------------------------------------------------------------
-- Broadcast row changes so every connected client (the "whole city") sees the
-- Ledger update live. Adding a table to a publication errors if it's already a
-- member, so guard each add.
do $$
begin
  begin
    alter publication supabase_realtime add table public.cases;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.metrics;
  exception when duplicate_object then null;
  end;
end $$;
