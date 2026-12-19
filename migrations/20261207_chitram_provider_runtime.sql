-- Observed live state is separate from operator config and verified heal records.
begin;
create table if not exists public.chitram_provider_runtime (
 id text primary key check(id='production'),
 config_revision bigint not null,
 effective_config jsonb not null,
 providers jsonb not null,
 observed_at timestamptz not null default now()
);
alter table public.chitram_provider_runtime enable row level security;
revoke all on public.chitram_provider_runtime from anon,authenticated;
grant select,insert,update on public.chitram_provider_runtime to service_role;
create or replace function public.chitram_observe_provider_runtime(p_expected_revision bigint,p_effective_config jsonb,p_providers jsonb)
returns boolean language plpgsql security invoker set search_path=public as $$
begin
 if auth.role() <> 'service_role' then raise exception 'service role required'; end if;
 if jsonb_typeof(p_effective_config) <> 'object' or jsonb_typeof(p_providers) <> 'array'
    or jsonb_array_length(p_providers)>64
    or octet_length(p_effective_config::text)+octet_length(p_providers::text)>262144 then
  raise exception 'invalid runtime snapshot';
 end if;
 perform 1 from chitram_provider_config where id='production' and revision=p_expected_revision for share;
 if not found then return false; end if;
 insert into chitram_provider_runtime(id,config_revision,effective_config,providers)
 values('production',p_expected_revision,p_effective_config,p_providers)
 on conflict(id) do update set config_revision=excluded.config_revision,
 effective_config=excluded.effective_config,providers=excluded.providers,observed_at=now();
 return true;
end $$;
revoke all on function public.chitram_observe_provider_runtime(bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.chitram_observe_provider_runtime(bigint,jsonb,jsonb) to service_role;
commit;
