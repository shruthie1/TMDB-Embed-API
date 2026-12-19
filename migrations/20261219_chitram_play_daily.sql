-- Daily backup of the VM's play counts (lib/plays/backup.js). The VM SQLite
-- table play_day holds the full 30-day counts; this keeps only the top 100
-- titles of each finished UTC day, 90 days. No IP, device id or viewer data.
-- The VM job upserts on (day, media_key) and deletes rows older than 90 days.
-- NOT applied by the job: apply by hand in the Supabase SQL editor.
begin;
create table if not exists public.chitram_play_daily (
 day date not null,
 media_key text not null check (media_key ~ '^(movie|tv):[0-9]{1,10}$'),
 type text not null check (type in ('movie','tv')),
 tmdb_id bigint not null check (tmdb_id between 1 and 1000000000),
 title text check (title is null or char_length(title) <= 200),
 plays integer not null default 0 check (plays >= 0),
 fails integer not null default 0 check (fails >= 0 and fails <= plays),
 top_languages jsonb not null default '[]'::jsonb
  check (jsonb_typeof(top_languages) = 'array' and jsonb_array_length(top_languages) <= 3),
 updated_at timestamptz not null default now(),
 primary key (day, media_key)
);
create index if not exists chitram_play_daily_day on public.chitram_play_daily (day);
alter table public.chitram_play_daily enable row level security;
revoke all on public.chitram_play_daily from anon, authenticated;
grant select, insert, update, delete on public.chitram_play_daily to service_role;
comment on table public.chitram_play_daily is
 'Chitram top titles per UTC day (plays = sessions ok+fail). Written by the VM, 90-day retention by the same job.';
commit;
