-- Final check: the end-of-day cooler check, per store, per day, per item
create table if not exists public.cat_final_check (
  id uuid primary key default gen_random_uuid(),
  store text not null,
  day date not null,
  item text not null,
  qty text,
  checked_by text,
  checked_at timestamptz not null default now(),
  unique (store, day, item)
);
alter table public.cat_final_check enable row level security;
drop policy if exists fc_read on public.cat_final_check;
drop policy if exists fc_write on public.cat_final_check;
create policy fc_read on public.cat_final_check for select to authenticated using (true);
create policy fc_write on public.cat_final_check for all to authenticated using (true) with check (true);
