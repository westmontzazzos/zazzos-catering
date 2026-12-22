-- Prep check-off history: every check-off, uncheck, amount change, hide and delete on the prep list is saved here.
-- Nothing in the apps can delete from this log. Paste all of this into the Supabase SQL editor and click Run. Safe to run twice.

create table if not exists cat_prep_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  op text not null,
  store text,
  prep_date date,
  item text,
  old jsonb,
  new jsonb
);
create index if not exists cat_prep_log_day on cat_prep_log (store, prep_date, at);

alter table cat_prep_log enable row level security;
drop policy if exists "prep log read" on cat_prep_log;
create policy "prep log read" on cat_prep_log for select to authenticated using (true);

create or replace function cat_prep_log_fn() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE'
     and old.qty is not distinct from new.qty
     and old.done_at is not distinct from new.done_at
     and old.done_by is not distinct from new.done_by
     and old.verified_at is not distinct from new.verified_at
     and old.verified_by is not distinct from new.verified_by
     and old.assigned_to is not distinct from new.assigned_to then
    return new;
  end if;
  if tg_op = 'DELETE' then
    insert into cat_prep_log (op, store, prep_date, item, old) values (tg_op, old.store, old.prep_date, old.item, to_jsonb(old));
    return old;
  end if;
  insert into cat_prep_log (op, store, prep_date, item, old, new)
  values (tg_op, new.store, new.prep_date, new.item, case when tg_op = 'UPDATE' then to_jsonb(old) end, to_jsonb(new));
  return new;
end $$;

drop trigger if exists cat_prep_log_t on cat_prep_items;
create trigger cat_prep_log_t after insert or update or delete on cat_prep_items
  for each row execute function cat_prep_log_fn();

-- Extra lock: the database itself refuses to delete a prep line that someone checked off.
create or replace function cat_prep_keep_checked() returns trigger
language plpgsql as $$
begin
  if old.done_at is not null or old.verified_at is not null then
    raise exception 'This prep line was checked off and cannot be deleted';
  end if;
  return old;
end $$;

drop trigger if exists cat_prep_keep_checked_t on cat_prep_items;
create trigger cat_prep_keep_checked_t before delete on cat_prep_items
  for each row execute function cat_prep_keep_checked();
