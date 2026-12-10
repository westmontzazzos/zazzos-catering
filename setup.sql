-- Zazzo's Catering: one-time setup. Paste all of this into Supabase SQL editor and click Run.

create table if not exists catering_orders (
  id uuid primary key default gen_random_uuid(),
  location text not null check (location in ('Darien','Westmont')),
  event_date date not null,
  event_time time not null,
  order_type text not null check (order_type in ('Delivery','Pickup','Dine-in')),
  amount numeric(10,2) not null default 0,
  ticket text,
  customer text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- one row per ticket per store (blank tickets allowed for manual entries)
do $$ begin
  alter table catering_orders add constraint catering_orders_loc_ticket unique (location, ticket);
exception when duplicate_object or duplicate_table then null; end $$;
create index if not exists catering_orders_date on catering_orders (event_date);

alter table catering_orders enable row level security;

drop policy if exists "catering read" on catering_orders;
drop policy if exists "catering insert" on catering_orders;
drop policy if exists "catering update" on catering_orders;
drop policy if exists "catering delete" on catering_orders;
create policy "catering read"   on catering_orders for select using (true);
create policy "catering insert" on catering_orders for insert with check (true);
create policy "catering update" on catering_orders for update using (true) with check (true);
create policy "catering delete" on catering_orders for delete using (true);

-- live updates (safe to run twice)
do $$ begin
  alter publication supabase_realtime add table catering_orders;
exception when duplicate_object then null; end $$;

-- Darien orders from the Deferred Tickets report (Dec 9, 2026 7:34 PM)
insert into catering_orders (location, event_date, event_time, order_type, amount, ticket, customer) values
('Darien','2026-12-10','11:30','Delivery',119.00,'17751','Trinity (house acct)'),
('Darien','2026-12-10','18:30','Delivery',335.41,'17849','Boor, Bill'),
('Darien','2026-12-11','11:30','Delivery',65.00,'17752','Trinity (house acct)'),
('Darien','2026-12-12','15:00','Pickup',53.66,'17852','B., Mark'),
('Darien','2026-12-12','16:30','Pickup',78.95,'17854','Dorthy'),
('Darien','2026-12-12','17:00','Delivery',214.76,'17693','Fox, Sharon'),
('Darien','2026-12-13','11:30','Delivery',172.35,'17857','Patel, Ruchik'),
('Darien','2026-12-14','11:30','Delivery',70.00,'17778','Trinity (house acct)'),
('Darien','2026-12-15','11:30','Delivery',119.50,'17779','Trinity (house acct)'),
('Darien','2026-12-16','11:30','Delivery',168.25,'17780','Trinity (house acct)'),
('Darien','2026-12-17','11:30','Delivery',89.00,'17781','Trinity (house acct)'),
('Darien','2026-12-20','11:30','Delivery',81.28,'17809','Botbol, Florence'),
('Darien','2026-12-20','14:00','Delivery',151.77,'17847','Macartney, Lisa'),
('Darien','2026-12-21','11:00','Delivery',323.77,'17862','Hinsdale South (house acct)'),
('Darien','2026-12-21','14:00','Delivery',276.21,'17863','Hinsdale South (house acct)'),
('Darien','2026-12-22','11:00','Delivery',356.57,'17864','Hinsdale South (house acct)'),
('Darien','2026-12-22','14:00','Delivery',247.51,'17865','Hinsdale South (house acct)'),
('Darien','2026-12-23','11:00','Delivery',331.97,'17866','Hinsdale South (house acct)'),
('Darien','2026-12-23','14:00','Delivery',292.61,'17867','Hinsdale South (house acct)'),
('Darien','2026-12-26','11:00','Delivery',364.77,'17868','Hinsdale South (house acct)'),
('Darien','2026-12-26','14:00','Delivery',288.51,'17869','Hinsdale South (house acct)'),
('Darien','2026-12-28','11:30','Delivery',455.59,'17870','Hinsdale South (house acct)')
on conflict do nothing;

-- allow Dine-in on tables made before it existed
alter table catering_orders drop constraint if exists catering_orders_order_type_check;
alter table catering_orders add constraint catering_orders_order_type_check check (order_type in ('Delivery','Pickup','Dine-in'));

-- item lists for the Catering breakdown
alter table catering_orders add column if not exists items jsonb not null default '[]'::jsonb;
