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

  -- the client caps a shelf at 60 reviews; enforce it here too, so a
  -- tampered-with client cannot flood the table
  constraint shelves_items_is_array check (jsonb_typeof(items) = 'array'),
  constraint shelves_items_capped   check (jsonb_array_length(items) <= 60)
);

-- ---------- email consent ----------
-- A table of its own, not a column on shelves, for one reason: every
-- shelf is readable by everyone, and a mailing preference attached to a
-- named person is not something to broadcast. Postgres cannot carve a
-- column out of a table-wide grant, and taking that grant away from anon
-- would also stop realtime delivering shelf updates to signed-out
-- visitors. A separate table sidesteps both.
--
-- Consent is opt-in and stays that way: the column defaults to false,
-- the checkbox on the join form starts unticked, and nothing flips it on
-- but the member. email_ok_at is the evidence — an opt-in you cannot
-- date is an opt-in you cannot defend.
--
-- Nobody reads this but the member themselves and the secret key that
-- tools/fetch_blurb_members.py uses. Not other members, not an admin,
-- and not anonymous visitors.
create table if not exists public.member_prefs (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  email_ok    boolean not null default false,
  email_ok_at timestamptz,
  updated_at  timestamptz not null default now()
);

alter table public.member_prefs enable row level security;

drop policy if exists "a member reads only their own preferences"   on public.member_prefs;
drop policy if exists "a member creates only their own preferences" on public.member_prefs;
drop policy if exists "a member changes only their own preferences" on public.member_prefs;

create policy "a member reads only their own preferences"
  on public.member_prefs for select
  using (auth.uid() = user_id);

create policy "a member creates only their own preferences"
  on public.member_prefs for insert
  with check (auth.uid() = user_id);

create policy "a member changes only their own preferences"
  on public.member_prefs for update
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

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

-- ============================================================
-- THE SEND LOG
--
-- Every email the admin console sends is written down here before it
-- goes out, and updated as it goes. It exists for three reasons, in
-- order of importance:
--
--  1. Handing the console to somebody else is only safe if there is a
--     plain record of what they did with it. Each row names the account
--     that sent it.
--  2. A send is chunked — a few recipients per request, because a
--     serverless function has ten seconds and Brevo is not instant. The
--     "delivered" column is how the next chunk knows where the last one
--     stopped, which is what stops anyone being emailed twice.
--  3. An email cannot be recalled. Being able to see at a glance that
--     this subject line already went out this morning prevents the one
--     mistake that cannot be undone.
--
-- recipients and delivered hold email addresses, so NOBODY may read
-- this table through the API: row level security is on and there is
-- deliberately not a single policy on it. Only the secret key, which
-- bypasses policies and never leaves Netlify's servers, can touch it.
-- Not members, not admins in the browser, not anonymous visitors.
-- ============================================================

create table if not exists public.sends (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),

  -- who sent it. Kept as both the id and the address it had at the
  -- time: an account can be deleted, and the record should outlive it.
  sent_by        uuid references auth.users (id) on delete set null,
  sent_by_email  text,

  subject        text not null,
  audience       text not null,          -- 'members' | 'custom'

  -- the exact HTML that went out, with {{UNSUB_URL}} where each
  -- recipient's own unsubscribe link is stamped in at send time
  html           text not null,

  recipients     jsonb not null default '[]'::jsonb,   -- [{email,name}]
  delivered      jsonb not null default '[]'::jsonb,   -- [{email,ok,at,error}]

  -- whether Brevo's suppression lists were fully readable when this
  -- went out. If they were not, somebody who had already unsubscribed
  -- may be in the list above, and a later reader deserves to know.
  blocklist_complete boolean,
  blocklist_reason   text,

  finished_at    timestamptz,
  cancelled_at   timestamptz
);

create index if not exists sends_recent on public.sends (created_at desc);

alter table public.sends enable row level security;
-- No policies. This is intentional and is the whole protection: with
-- RLS enabled and no policy granting anything, every request that
-- arrives with the publishable key — which is every request from a
-- browser — is refused.

-- ============================================================
-- FOLLOWING
--
-- One row per "this member follows that member". The primary key is the
-- pair, so following somebody twice is impossible rather than merely
-- discouraged, and a check constraint stops anyone following themselves.
--
-- Readable by everyone, on purpose. Every shelf on this site is already
-- public and so is every name on it, so who reads whom is not a secret
-- being kept -- and a follower count that only the follower can see is
-- not a count. Writing is a different matter: a row can only be created
-- or removed by the person doing the following, which is what stops one
-- member adding followers to themselves or dropping somebody else's.
-- ============================================================

create table if not exists public.follows (
  follower_id uuid        not null references auth.users (id) on delete cascade,
  followee_id uuid        not null references auth.users (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (follower_id, followee_id),
  constraint follows_not_yourself check (follower_id <> followee_id)
);

-- the follower list of one member, which is the direction the primary
-- key does not already cover
create index if not exists follows_followee on public.follows (followee_id);

alter table public.follows enable row level security;

-- Created only if absent, so this file stays safe to run again without
-- dropping a policy that is protecting live rows while it is replaced.
do $$
begin
  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='follows'
                   and policyname='follows are readable by everyone') then
    create policy "follows are readable by everyone"
      on public.follows for select using (true);
  end if;

  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='follows'
                   and policyname='a member follows only as themselves') then
    create policy "a member follows only as themselves"
      on public.follows for insert to authenticated
      with check (follower_id = auth.uid());
  end if;

  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='follows'
                   and policyname='a member unfollows only their own') then
    create policy "a member unfollows only their own"
      on public.follows for delete to authenticated
      using (follower_id = auth.uid());
  end if;
end
$$;

-- so a follow taken out on a phone shows on the same person's laptop
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='follows'
  ) then
    alter publication supabase_realtime add table public.follows;
  end if;
end
$$;


-- ============================================================
-- Usernames
--
-- Reviews are signed with a username rather than the name on the
-- account. The two are different things on purpose: the name is what
-- Blurb calls you in an email, the username is what the whole club
-- sees under everything you write, and somebody should be able to
-- change the second without changing the first.
--
-- The column is nullable because accounts made before usernames
-- existed do not have one. The site treats a missing username as
-- "not chosen yet" and asks for one; it does not invent one, because
-- a username nobody picked is a username nobody wants.
--
-- Uniqueness is on lower(username), so Mila and mila cannot both
-- exist. The shape check keeps them to the characters that survive
-- being typed, said out loud and put in a URL.
-- ============================================================
alter table public.shelves add column if not exists username text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'shelves_username_shape') then
    alter table public.shelves add constraint shelves_username_shape
      check (username is null or username ~ '^[a-z0-9_]{3,20}$');
  end if;
end
$$;

create unique index if not exists shelves_username_unique
  on public.shelves (lower(username));


-- ============================================================
-- Recommendations
--
-- A member says "read this" about a book. Our Recs counts those rows
-- and shows what the club pushed hardest.
--
-- One row per member per book, enforced by the unique index rather
-- than by the page: without it, somebody reloading a form twice would
-- count as two people recommending, and the whole page is a count.
-- Title and author are folded to lower case and trimmed for that
-- comparison, so "Piranesi" and "piranesi " are the same book.
--
-- There is no vote weight and no score. One member, one push.
-- ============================================================
create table if not exists public.recommendations (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users (id) on delete cascade,
  title      text        not null check (char_length(btrim(title)) between 1 and 120),
  author     text                 check (char_length(author) <= 80),
  cover_id   text                 check (char_length(cover_id) <= 20),
  created_at timestamptz not null default now()
);

create unique index if not exists recommendations_one_per_book
  on public.recommendations
     (user_id, lower(btrim(title)), lower(btrim(coalesce(author, ''))));

-- the count query groups by the book, so that is what gets the index
create index if not exists recommendations_book
  on public.recommendations (lower(btrim(title)), lower(btrim(coalesce(author, ''))));

alter table public.recommendations enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='recommendations'
                   and policyname='recommendations are readable by everyone') then
    create policy "recommendations are readable by everyone"
      on public.recommendations for select using (true);
  end if;

  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='recommendations'
                   and policyname='a member recommends only as themselves') then
    create policy "a member recommends only as themselves"
      on public.recommendations for insert to authenticated
      with check (user_id = auth.uid());
  end if;

  if not exists (select 1 from pg_policies
                 where schemaname='public' and tablename='recommendations'
                   and policyname='a member takes back only their own') then
    create policy "a member takes back only their own"
      on public.recommendations for delete to authenticated
      using (user_id = auth.uid());
  end if;
end
$$;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname='supabase_realtime' and schemaname='public' and tablename='recommendations'
  ) then
    alter publication supabase_realtime add table public.recommendations;
  end if;
end
$$;
