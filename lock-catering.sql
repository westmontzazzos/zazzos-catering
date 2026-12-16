-- 1) Staff app (Cat Prep) gets a no-money view of the next tickets: no prices, no totals, no payment lines
create or replace function public.cat_prep_tickets(p_store text, p_from date, p_to date)
returns setof jsonb
language sql stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'id', o.id, 'ticket', o.ticket, 'event_date', o.event_date, 'event_time', o.event_time,
    'order_type', o.order_type, 'customer', o.customer, 'notes', o.notes,
    'created_at', o.created_at, 'updated_at', o.updated_at,
    'cold', (o.items::text ~* 'cold\s*order' or coalesce(o.notes, '') ~* 'cold\s*order'),
    'items', coalesce((
      select jsonb_agg(
        case
          when e ? '__ticket' then jsonb_build_object('__ticket', (
            select coalesce(jsonb_agg(t.l order by t.n), '[]'::jsonb)
            from jsonb_array_elements_text(e->'__ticket') with ordinality t(l, n)
            where t.n <= coalesce((select min(t2.n) from jsonb_array_elements_text(e->'__ticket') with ordinality t2(l, n) where t2.l ~ '^-{5}'), 100000)
              and t.l !~ '\d+\.\d{2}' and t.l !~* '\(balance' and t.l !~ '^\*{3,}'
          ))
          when e ? '__cancel' then jsonb_build_object('__cancel', true)
          else e - 'price'
        end)
      from jsonb_array_elements(o.items) e
      where jsonb_typeof(e) = 'object'
        and (e ? '__ticket' or e ? '__cancel'
             or not exists (select 1 from jsonb_object_keys(e) k where k like '\_\_%'))
    ), '[]'::jsonb)
  )
  from public.catering_orders o
  where o.location = p_store and o.event_date between p_from and p_to
  order by o.event_date, o.event_time;
$$;
revoke all on function public.cat_prep_tickets(text, date, date) from public;
grant execute on function public.cat_prep_tickets(text, date, date) to anon, authenticated;

-- 2) Lock the catering orders: only the four signed-in managers can read or change them
alter table public.catering_orders enable row level security;
do $$
declare p record;
begin
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'catering_orders' loop
    execute format('drop policy %I on public.catering_orders', p.policyname);
  end loop;
end $$;
create policy "signed-in managers" on public.catering_orders
  for all to authenticated using (true) with check (true);
