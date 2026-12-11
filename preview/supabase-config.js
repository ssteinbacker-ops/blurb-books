/* Where the club's database lives.

   The publishable key below is meant to be public — Supabase says so on
   the key itself. It grants nothing on its own: every table is closed by
   row level security, and the policies in supabase/schema.sql are what
   decide who may read and write what.

   The secret key (sb_secret_...) is a different animal. It bypasses every
   one of those policies, and must never appear in this file, in the
   repository, or anywhere a browser can reach. */
window.BLURB_SUPABASE = {
  url:     "https://jrwtscgrkducdrxrwbpq.supabase.co",
  anonKey: "sb_publishable_flkHbTQfU7h69-X704xC1g_oqmOEv0g"
};
