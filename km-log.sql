create table if not exists public.km_sync_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null,
  ok boolean not null,
  detail jsonb
);
alter table public.km_sync_log enable row level security;
drop policy if exists "managers read" on public.km_sync_log;
create policy "managers read" on public.km_sync_log for select to authenticated using (true);
