-- =====================================================================
-- 001_bookings.sql: clinic booking database
-- Run ONCE in Supabase: Dashboard -> SQL Editor -> New query -> paste -> Run.
--
-- Hard rule (CLAUDE.md #1): two people must never get the same slot.
-- Enforced by the unique index "bookings_one_active_per_slot" below,
-- so the database rejects a second booking even if two arrive at once.
--
-- Clinic time zone: Asia/Kolkata (India Standard Time).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Working hours (edit rows here to change the schedule)
-- ---------------------------------------------------------------------
create table public.schedule (
  id           bigint generated always as identity primary key,
  weekday      smallint not null check (weekday between 0 and 6), -- 0 = Sunday ... 6 = Saturday
  start_time   time     not null,
  end_time     time     not null,
  slot_minutes smallint not null default 15 check (slot_minutes between 5 and 120),
  check (end_time > start_time)
);

-- Monday to Saturday: 09:00-17:00, 15-minute slots (last slot starts 16:45)
insert into public.schedule (weekday, start_time, end_time, slot_minutes)
select d, time '09:00', time '17:00', 15
from generate_series(1, 6) as d;

-- ---------------------------------------------------------------------
-- 2. Bookable time slots (one doctor, so one start time = one slot)
-- ---------------------------------------------------------------------
create table public.slots (
  id         bigint generated always as identity primary key,
  starts_at  timestamptz not null unique,
  ends_at    timestamptz not null,
  is_blocked boolean     not null default false,  -- staff can block a slot
  check (ends_at > starts_at)
);

-- ---------------------------------------------------------------------
-- 3. Bookings
-- ---------------------------------------------------------------------
create table public.bookings (
  id            uuid        primary key default gen_random_uuid(),  -- the patient's booking reference
  slot_id       bigint      not null references public.slots (id) on delete restrict,
  patient_name  text        not null check (char_length(btrim(patient_name)) between 2 and 80),
  patient_phone text        not null check (patient_phone ~ '^\+?[0-9]{10,15}$'),
  status        text        not null default 'booked'
                            check (status in ('booked', 'cancelled', 'done', 'no_show')),
  created_at    timestamptz not null default now()
);

-- THE no-double-booking rule: at most ONE non-cancelled booking per slot.
-- Cancelled bookings don't count, so a cancelled slot reopens automatically.
create unique index bookings_one_active_per_slot
  on public.bookings (slot_id)
  where status <> 'cancelled';

-- ---------------------------------------------------------------------
-- 4. Staff (people who can see the queue). Add a row per staff login later.
-- ---------------------------------------------------------------------
create table public.staff (
  user_id    uuid        primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.staff where user_id = (select auth.uid()));
$$;

-- ---------------------------------------------------------------------
-- 5. Security: Row Level Security on every table + tight table grants
--    Patients (anon) get NO direct table access; they use the functions below.
-- ---------------------------------------------------------------------
alter table public.schedule enable row level security;
alter table public.slots    enable row level security;
alter table public.bookings enable row level security;
alter table public.staff    enable row level security;

revoke all on public.schedule, public.slots, public.bookings, public.staff from anon, authenticated;

grant select on public.schedule, public.slots, public.bookings, public.staff to authenticated;
grant update (is_blocked) on public.slots    to authenticated;  -- staff may only block/unblock
grant update (status)     on public.bookings to authenticated;  -- staff may only change status

create policy "staff read schedule" on public.schedule
  for select to authenticated using ((select public.is_staff()));

create policy "staff read slots" on public.slots
  for select to authenticated using ((select public.is_staff()));

create policy "staff block slots" on public.slots
  for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));

create policy "staff read bookings" on public.bookings
  for select to authenticated using ((select public.is_staff()));

create policy "staff update booking status" on public.bookings
  for update to authenticated
  using ((select public.is_staff())) with check ((select public.is_staff()));

create policy "staff read own staff row" on public.staff
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------
-- 6. Create slots from the schedule (safe to run any number of times)
-- ---------------------------------------------------------------------
create function public.generate_slots(p_days integer default 14)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tz    constant text := 'Asia/Kolkata';
  v_today date := (now() at time zone v_tz)::date;
  v_count integer;
begin
  insert into public.slots (starts_at, ends_at)
  select t.local_start at time zone v_tz,
         (t.local_start + make_interval(mins => s.slot_minutes)) at time zone v_tz
  from generate_series(0, p_days) as g(n)
  cross join lateral (select v_today + g.n as day) as dd
  join public.schedule as s
    on s.weekday = extract(dow from dd.day)
  cross join lateral generate_series(
         dd.day + s.start_time,
         dd.day + s.end_time - make_interval(mins => s.slot_minutes),
         make_interval(mins => s.slot_minutes)
       ) as t(local_start)
  on conflict (starts_at) do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Patient functions (the ONLY way patients touch the data)
-- ---------------------------------------------------------------------

-- Open times for a day (India date). Shows no patient details.
create function public.available_slots(p_day date)
returns table (slot_id bigint, starts_at timestamptz, ends_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select s.id, s.starts_at, s.ends_at
  from public.slots as s
  where (s.starts_at at time zone 'Asia/Kolkata')::date = p_day
    and s.starts_at > now()
    and not s.is_blocked
    and not exists (
      select 1 from public.bookings as b
      where b.slot_id = s.id and b.status <> 'cancelled'
    )
  order by s.starts_at;
$$;

-- Book a slot. Returns the booking reference.
-- Errors (HTTP status via PostgREST): PT404 not found, PT422 bad input/slot unavailable, PT409 taken.
create function public.book_slot(p_slot_id bigint, p_name text, p_phone text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_slot  public.slots;
  v_name  text := btrim(coalesce(p_name, ''));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[\s()-]', '', 'g');
  v_id    uuid;
begin
  if char_length(v_name) not between 2 and 80 then
    raise exception 'Please enter your name.' using errcode = 'PT422';
  end if;
  if v_phone !~ '^\+?[0-9]{10,15}$' then
    raise exception 'Please enter a valid phone number.' using errcode = 'PT422';
  end if;

  select * into v_slot from public.slots where id = p_slot_id;
  if not found then
    raise exception 'That time slot does not exist.' using errcode = 'PT404';
  end if;
  if v_slot.is_blocked then
    raise exception 'That time slot is not available.' using errcode = 'PT422';
  end if;
  if v_slot.starts_at <= now() then
    raise exception 'That time has already passed.' using errcode = 'PT422';
  end if;

  begin
    insert into public.bookings (slot_id, patient_name, patient_phone)
    values (p_slot_id, v_name, v_phone)
    returning id into v_id;
  exception when unique_violation then
    -- Someone else got this slot first: the database rule did its job.
    raise exception 'Sorry, this slot was just taken. Please pick another time.'
      using errcode = 'PT409';
  end;

  return v_id;
end;
$$;

-- Cancel your own upcoming booking (needs booking reference + same phone).
create function public.cancel_booking(p_booking_id uuid, p_phone text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.bookings as b
     set status = 'cancelled'
   where b.id = p_booking_id
     and b.patient_phone = regexp_replace(coalesce(p_phone, ''), '[\s()-]', '', 'g')
     and b.status = 'booked'
     and exists (select 1 from public.slots s where s.id = b.slot_id and s.starts_at > now());
  return found;
end;
$$;

-- Function permissions: Supabase grants new functions to everyone by default, so reset.
revoke all on function public.is_staff()                       from public, anon, authenticated;
revoke all on function public.generate_slots(integer)          from public, anon, authenticated;
revoke all on function public.available_slots(date)            from public, anon, authenticated;
revoke all on function public.book_slot(bigint, text, text)    from public, anon, authenticated;
revoke all on function public.cancel_booking(uuid, text)       from public, anon, authenticated;

grant execute on function public.is_staff()                    to authenticated;
grant execute on function public.available_slots(date)         to anon, authenticated;
grant execute on function public.book_slot(bigint, text, text) to anon, authenticated;
grant execute on function public.cancel_booking(uuid, text)    to anon, authenticated;

-- ---------------------------------------------------------------------
-- 8. Nightly slot creation (00:00 India time = 18:30 UTC) + first run now
-- ---------------------------------------------------------------------
create extension if not exists pg_cron;

select cron.schedule(
  'generate-slots-nightly',
  '30 18 * * *',
  $$select public.generate_slots(14)$$
);

select public.generate_slots(14) as slots_created;
