-- Cat Prep: staff prep lists. Paste all of this into the Supabase SQL editor and click Run. Safe to run twice.

create table if not exists cat_prep_staff (
  id uuid primary key default gen_random_uuid(),
  store text not null check (store in ('Darien','Westmont')),
  name text not null,
  pin_hash text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists cat_prep_staff_store_name on cat_prep_staff (store, lower(name));

create table if not exists cat_prep_items (
  id uuid primary key default gen_random_uuid(),
  store text not null check (store in ('Darien','Westmont')),
  prep_date date not null,
  item text not null,
  qty text not null,
  assigned_to uuid references cat_prep_staff(id) on delete set null,
  done_at timestamptz,
  done_by uuid references cat_prep_staff(id) on delete set null,
  prev_qty text,
  changed_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (store, prep_date, item)
);
create index if not exists cat_prep_items_day on cat_prep_items (store, prep_date);

alter table cat_prep_staff enable row level security;
alter table cat_prep_items enable row level security;

drop policy if exists "prep staff all" on cat_prep_staff;
drop policy if exists "prep items all" on cat_prep_items;
create policy "prep staff all" on cat_prep_staff for all using (true) with check (true);
create policy "prep items all" on cat_prep_items for all using (true) with check (true);

do $$ begin alter publication supabase_realtime add table cat_prep_staff; exception when duplicate_object then null; end $$;
do $$ begin alter publication supabase_realtime add table cat_prep_items; exception when duplicate_object then null; end $$;
