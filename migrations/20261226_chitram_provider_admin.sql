-- Provider admin (step 9, docs/provider-architecture.md section 2), 2026-12-26.
--
-- chitram_provider        only what an admin changed: `changes` holds the edited
--                         fields (a custom provider: its whole record), soft delete.
-- chitram_provider_audit  append only: one row per change, with before and after.
-- chitram_provider_write  writes the change and its audit row in one transaction
--                         and checks the revision (lib/providers/store.js).
--
-- Same access rule as chitram_provider_config: RLS on, no policy, anon and
-- authenticated get nothing; only the VM's service role reads and writes.
-- NOT applied by any job: the owner applies it by hand in the Supabase SQL editor.
-- Until then the VM logs "tables are missing" and keeps changes in SQLite.
--
-- Rollback (drops the admin changes; the VM falls back to its SQLite copy):
--   begin;
--   drop function if exists public.chitram_provider_write(jsonb, jsonb, bigint);
--   drop table if exists public.chitram_provider_audit;
--   drop table if exists public.chitram_provider;
--   commit;
begin;
create table if not exists public.chitram_provider (
 id text primary key check (id ~ '^[a-z0-9]{2,30}$'),
 changes jsonb not null default '{}'::jsonb check (jsonb_typeof(changes) = 'object' and octet_length(changes::text) <= 32768),
 is_custom boolean not null default false,
 revision bigint not null check (revision >= 1),
 updated_by text check (updated_by is null or char_length(updated_by) <= 80),
 updated_at timestamptz not null default now(),
 deleted_at timestamptz
);
alter table public.chitram_provider enable row level security;
revoke all on public.chitram_provider from anon, authenticated;
grant select, insert, update on public.chitram_provider to service_role;
comment on table public.chitram_provider is
 'Chitram provider records: admin changes over the shipped records.json. Written by the VM only.';

create table if not exists public.chitram_provider_audit (
 id text primary key check (id ~ '^[0-9a-f]{32}$'),
 provider_id text not null check (provider_id ~ '^[a-z0-9]{2,30}$'),
 revision bigint not null,
 action text not null check (action in ('create','update','delete','undo')),
 actor text check (actor is null or char_length(actor) <= 80),
 reason text not null check (char_length(reason) between 1 and 300),
 before jsonb,
 after jsonb,
 test_result jsonb check (test_result is null or octet_length(test_result::text) <= 16384),
 at timestamptz not null default now(),
 unique (provider_id, revision)
);
create index if not exists chitram_provider_audit_provider on public.chitram_provider_audit (provider_id, revision desc);
alter table public.chitram_provider_audit enable row level security;
revoke all on public.chitram_provider_audit from anon, authenticated;
-- Append only: no update or delete grant.
grant select, insert on public.chitram_provider_audit to service_role;
comment on table public.chitram_provider_audit is
 'Chitram provider admin audit, append only. Undo writes the before value as a new revision.';

create or replace function public.chitram_provider_write(p_provider jsonb, p_audit jsonb, p_expected bigint)
returns bigint
language plpgsql
security invoker
set search_path = public
as $$
declare
 cur bigint;
 n integer;
begin
 if (p_provider->>'revision')::bigint <> p_expected + 1 then
  raise exception 'revision mismatch: new revision must be expected + 1' using errcode = '40001';
 end if;
 select revision into cur from public.chitram_provider where id = p_provider->>'id' for update;
 if coalesce(cur, 0) <> p_expected then
  raise exception 'revision mismatch: have %, expected %', coalesce(cur, 0), p_expected using errcode = '40001';
 end if;
 insert into public.chitram_provider (id, changes, is_custom, revision, updated_by, updated_at, deleted_at)
 values (p_provider->>'id', coalesce(p_provider->'changes', '{}'::jsonb), coalesce((p_provider->>'is_custom')::boolean, false),
  (p_provider->>'revision')::bigint, p_provider->>'updated_by', coalesce((p_provider->>'updated_at')::timestamptz, now()),
  (p_provider->>'deleted_at')::timestamptz)
 on conflict (id) do update set changes = excluded.changes, is_custom = excluded.is_custom, revision = excluded.revision,
  updated_by = excluded.updated_by, updated_at = excluded.updated_at, deleted_at = excluded.deleted_at
  where public.chitram_provider.revision = p_expected;
 -- Two first writes of one new id: the second waits on the key, then finds
 -- revision 1 <> 0 and writes nothing. No row written = a lost race.
 get diagnostics n = row_count;
 if n <> 1 then
  raise exception 'revision mismatch: have newer, expected %', p_expected using errcode = '40001';
 end if;
 insert into public.chitram_provider_audit (id, provider_id, revision, action, actor, reason, before, after, test_result, at)
 values (p_audit->>'id', p_audit->>'provider_id', (p_audit->>'revision')::bigint, p_audit->>'action', p_audit->>'actor',
  p_audit->>'reason', p_audit->'before', p_audit->'after', p_audit->'test_result', coalesce((p_audit->>'at')::timestamptz, now()));
 return (p_provider->>'revision')::bigint;
end;
$$;
revoke all on function public.chitram_provider_write(jsonb, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.chitram_provider_write(jsonb, jsonb, bigint) to service_role;
commit;
