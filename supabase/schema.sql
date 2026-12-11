-- ============================================================
-- Blurb Bookclub — database schema
--
-- Run this once in the Supabase SQL editor on a new project.
-- It is written to be safe to re-run.
--
-- The design matches what the site already assumes:
--   one row per member, holding their shelf name and their reviews;
--   everybody reads every shelf; each member writes only their own;
--   a club admin can tidy up.
--
-- Email addresses live in Supabase's own auth.users table and are
-- NOT in this table, so the public read policy below never exposes
-- anyone's address — only the name they chose and what they wrote.
-- ============================================================

-- ---------- the shelves ----------
create table if not exists public.shelves (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  name       text        not null check (char_length(name) between 1 and 40),
  rec_book   text                 check (char_length(rec_book) <= 120),
  items      jsonb       not null default '[]'::jsonb,
  joined     timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- may we email them recommendations, and when did they say so
  email_ok    boolean not null default false,
  email_ok_at timestamptz,

  -- the client caps a shelf at 60 reviews; enforce it here too, so a
  -- tampered-with client cannot flood the table
  constraint shelves_items_is_array check (jsonb_typeof(items) = 'array'),
  constraint shelves_items_capped   check (jsonb_array_length(items) <= 60)
);

-- ---------- email consent ----------
-- The table above already exists on the live project, so "create table
-- if not exists" will not add these; the alters do.
--
-- Consent is opt-in and has to stay that way: the column defaults to
-- false, the checkbox on the join form starts unticked, and nothing
-- anywhere flips it on without the member doing it. email_ok_at is the
-- evidence — an opt-in you cannot date is an opt-in you cannot defend.
--
-- Shelflife reads this column to decide who may be emailed. Nothing in
-- the website itself reads it.
alter table public.shelves add column if not exists email_ok    boolean not null default false;
alter table public.shelves add column if not exists email_ok_at timestamptz;

-- ---------- who may moderate ----------
-- Add your own user id here after you have created your account:
--   insert into public.club_admins (user_id) values ('<your-uuid>');
create table if not exists public.club_admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create or replace function public.is_club_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (select 1 from public.club_admins where user_id = auth.uid());
$$;

-- ---------- keep updated_at honest ----------
create or replace function public.touch_shelf()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists shelves_touch on public.shelves;
create trigger shelves_touch
  before update on public.shelves
  for each row execute function public.touch_shelf();

-- ============================================================
-- Row level security
-- Without these policies the table is readable and writable by
-- nobody; with them, exactly the rules above apply. The anon key
-- the website ships with is public by design — these policies,
-- not the key, are what keep the data safe.
-- ============================================================
alter table public.shelves     enable row level security;
alter table public.club_admins enable row level security;

drop policy if exists "shelves are readable by everyone"   on public.shelves;
drop policy if exists "a member creates only their shelf"  on public.shelves;
drop policy if exists "a member edits only their shelf"    on public.shelves;
drop policy if exists "a member deletes only their shelf"  on public.shelves;
drop policy if exists "an admin may tidy any shelf"        on public.shelves;
drop policy if exists "an admin may remove any shelf"      on public.shelves;

create policy "shelves are readable by everyone"
  on public.shelves for select
  using (true);

create policy "a member creates only their shelf"
  on public.shelves for insert to authenticated
  with check (auth.uid() = user_id);

create policy "a member edits only their shelf"
  on public.shelves for update to authenticated
  using      (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "a member deletes only their shelf"
  on public.shelves for delete to authenticated
  using (auth.uid() = user_id);

create policy "an admin may tidy any shelf"
  on public.shelves for update to authenticated
  using      (public.is_club_admin())
  with check (public.is_club_admin());

create policy "an admin may remove any shelf"
  on public.shelves for delete to authenticated
  using (public.is_club_admin());

-- the admin list is readable only by admins, and changed only in this editor
drop policy if exists "admins see the admin list" on public.club_admins;
create policy "admins see the admin list"
  on public.club_admins for select to authenticated
  using (public.is_club_admin());

-- ---------- column grants ----------
-- Anyone at all may read the shelves, which is the point of the club.
-- A member's mailing preference is a different kind of fact: it is about
-- a named person and it is nobody else's business. Postgres cannot carve
-- a column out of a table-wide grant, so anon's blanket select is
-- replaced by a list.
--
-- IF YOU ADD A COLUMN the public page needs to read, add it here too,
-- or anonymous visitors will get an empty shelf and no obvious reason.
revoke select on public.shelves from anon;
grant  select (user_id, name, rec_book, items, joined, updated_at)
  on public.shelves to anon;

-- ---------- live updates ----------
-- so one member's new review appears on another member's open page
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename  = 'shelves'
  ) then
    alter publication supabase_realtime add table public.shelves;
  end if;
end
$$;
