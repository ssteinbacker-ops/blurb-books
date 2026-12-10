/* Where the club's database lives.
   The anon key is meant to be public — it only ever grants what the
   row-level security policies in supabase/schema.sql allow. The
   service_role key is a different thing entirely and must never
   appear in this file or anywhere else the browser can read. */
window.BLURB_SUPABASE = {
  url:     "",
  anonKey: ""
};
