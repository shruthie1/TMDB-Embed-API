-- Separate from OTT tables. Only the VM's service credential may read/write.
begin;
create table if not exists public.chitram_provider_config (
 id text primary key check (id = 'production'),
 revision bigint not null default 1,
 config jsonb not null,
 verified_heals jsonb not null default '{}'::jsonb,
 updated_at timestamptz not null default now()
);
create table if not exists public.chitram_provider_config_history (
 revision bigint primary key, config jsonb not null, verified_heals jsonb not null,
 updated_at timestamptz not null default now()
);
alter table public.chitram_provider_config_history enable row level security;
revoke all on public.chitram_provider_config_history from anon, authenticated;
grant select, insert on public.chitram_provider_config_history to service_role;
alter table public.chitram_provider_config enable row level security;
revoke all on public.chitram_provider_config from anon, authenticated;
grant select, insert, update on public.chitram_provider_config to service_role;
create or replace function public.chitram_publish_provider_config(p_expected_revision bigint, p_config jsonb, p_heals jsonb)
returns bigint language plpgsql security invoker set search_path = public as $$
declare next_revision bigint;
begin
 if auth.role() <> 'service_role' then raise exception 'service role required'; end if;
 if jsonb_typeof(p_config) <> 'object' or jsonb_typeof(p_heals) <> 'object'
    or octet_length(p_config::text) + octet_length(p_heals::text) > 262144
    or coalesce((p_config->>'version')::int,0) < 7 then
    raise exception 'invalid provider config';
 end if;
 if p_expected_revision = 0 then
  insert into chitram_provider_config(id,config,verified_heals)
  values('production',p_config,p_heals) on conflict(id) do nothing returning revision into next_revision;
 else
  update chitram_provider_config set config=p_config, verified_heals=p_heals,
    revision=revision+1, updated_at=now()
  where id='production' and revision=p_expected_revision
    and coalesce((config->>'version')::int,0) <= (p_config->>'version')::int
  returning revision into next_revision;
 end if;
 if next_revision is not null then
  insert into chitram_provider_config_history(revision,config,verified_heals)
    values(next_revision,p_config,p_heals);
 end if;
 return coalesce(next_revision,0);
end $$;
revoke all on function public.chitram_publish_provider_config(bigint,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.chitram_publish_provider_config(bigint,jsonb,jsonb) to service_role;
commit;
