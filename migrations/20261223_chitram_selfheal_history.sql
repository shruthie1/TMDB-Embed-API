-- Provider self-heal: repair history and shared learning (2026-12-23).
--
-- chitram_selfheal_history  append-only repair history (lib/selfheal/history.js).
--   One row per heal event: applied | replaced | expired | undone. The VM's
--   SQLite selfheal_history is the local cache and outbox; it upserts here with
--   on_conflict=id + ignore-duplicates, so a replay never adds a row. Values of
--   key / token / secret fields arrive as 'sha256:<12 hex>' only. The VM job
--   deletes rows older than 180 days.
-- chitram_selfheal_learning  daily copy of the VM's selfheal_variant and
--   selfheal_header rows (lib/selfheal/learningShare.js). A VM restores from it
--   only into an empty local table (a new VM); local traffic always wins.
--
-- Same access rule as chitram_provider_config: RLS on, anon/authenticated get
-- nothing, only the VM's service role reads and writes.
-- NOT applied by any job: apply by hand in the Supabase SQL editor.
--
-- Rollback (drops both tables and their data; the VM keeps working, logs one
-- "table ... missing" line per table and keeps its local SQLite copies):
--   begin;
--   drop table if exists public.chitram_selfheal_learning;
--   drop table if exists public.chitram_selfheal_history;
--   commit;
begin;
create table if not exists public.chitram_selfheal_history (
 id text primary key check (id ~ '^[0-9a-f]{32}$'),
 provider text not null check (char_length(provider) between 1 and 40),
 field text not null check (char_length(field) between 1 and 60),
 status text not null check (status in ('applied','replaced','expired','undone')),
 old_value text check (old_value is null or char_length(old_value) <= 400),
 new_value text check (new_value is null or char_length(new_value) <= 400),
 old_hash text check (old_hash is null or old_hash ~ '^[0-9a-f]{16}$'),
 new_hash text check (new_hash is null or new_hash ~ '^[0-9a-f]{16}$'),
 how text check (how is null or char_length(how) <= 80),
 proof text check (proof is null or char_length(proof) <= 300),
 revision bigint,
 at timestamptz not null,
 created_at timestamptz not null default now()
);
create index if not exists chitram_selfheal_history_provider_at on public.chitram_selfheal_history (provider, at desc);
create index if not exists chitram_selfheal_history_at on public.chitram_selfheal_history (at);
alter table public.chitram_selfheal_history enable row level security;
revoke all on public.chitram_selfheal_history from anon, authenticated;
grant select, insert, delete on public.chitram_selfheal_history to service_role;
comment on table public.chitram_selfheal_history is
 'Chitram provider repair history (applied/replaced/expired/undone). Written by the VM; secrets stored as short hashes only; 180-day retention by the same job.';

create table if not exists public.chitram_selfheal_learning (
 kind text not null check (kind in ('variant','header')),
 key text not null check (char_length(key) between 1 and 200),
 data jsonb not null check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 2048),
 learned_at timestamptz,
 updated_at timestamptz not null default now(),
 primary key (kind, key)
);
alter table public.chitram_selfheal_learning enable row level security;
revoke all on public.chitram_selfheal_learning from anon, authenticated;
grant select, insert, update, delete on public.chitram_selfheal_learning to service_role;
comment on table public.chitram_selfheal_learning is
 'Chitram learned provider variants and media-host header profiles, copied daily from the VM. Restored only into an empty local table.';
commit;
