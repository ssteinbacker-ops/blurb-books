/* ===================================================================
   admin-audience.mjs — who is in the club, and who may be written to.

   Three sources have to agree before an address counts as mailable:

     auth.users      the address itself. Not in any public table.
     member_prefs    did they tick the box, and when.
     Brevo           have they since unsubscribed.

   The third one is not optional and not a nicety. Unsubscribing happens
   inside the email, at Brevo; Blurb's own database never hears about
   it. Consent means email_ok AND not on Brevo's blocklist, and a
   console that checked only the first would cheerfully mail somebody
   who had already asked it to stop.

   Addresses are returned to the console because the person using it is
   an admin of the club and about to email them. Nothing here is
   reachable without passing requireAdmin() first.
   =================================================================== */

import { requireAdmin, rest, authUsers, blocklist, json, UNREACHABLE } from "../lib/club.mjs";

export default async (request) => {
  const gate = await requireAdmin(request);
  if (gate.error) return gate.error;

  const [users, prefRows, shelfRows, block] = await Promise.all([
    authUsers(),
    rest.select("member_prefs", "?select=user_id,email_ok,email_ok_at"),
    rest.select("shelves", "?select=user_id,name,rec_book,items,joined"),
    blocklist(),
  ]);

  const prefs = new Map((prefRows || []).map((r) => [r.user_id, r]));
  const shelves = new Map((shelfRows || []).map((r) => [r.user_id, r]));

  const members = [];
  for (const u of users) {
    const address = (u.email || "").trim();
    if (!address) continue;                       // a provider login with no address

    const pref = prefs.get(u.id) || {};
    const shelf = shelves.get(u.id) || {};
    const items = Array.isArray(shelf.items) ? shelf.items : [];
    const blocked = block.set.has(address.toLowerCase());

    members.push({
      id: u.id,
      email: address,
      /* The shelf name is the only name a member ever gives us. It may
         be a nickname, and it is what they expect to be called. */
      name: (shelf.name || "").trim(),
      joined: shelf.joined || u.created_at || null,
      books: items.length,
      /* Four stars or more is what counts as "I would read them again".
         Shown so an admin can see what the club actually likes before
         writing to it. */
      liked: [...new Set(items
        .filter((it) => it && Number(it.s) >= 4 && (it.a || "").trim())
        .map((it) => String(it.a).trim()))].slice(0, 4),
      recBook: (shelf.rec_book || "").trim(),
      optedIn: pref.email_ok === true,
      optedInAt: pref.email_ok_at || null,
      unsubscribed: blocked,
      /* The single question the console cares about. */
      mayEmail: pref.email_ok === true && !blocked && !UNREACHABLE.test(address),
      testAddress: UNREACHABLE.test(address),
    });
  }

  members.sort((a, b) => String(b.joined || "").localeCompare(String(a.joined || "")));

  return json({
    checkedAt: new Date().toISOString(),
    blocklist: { complete: block.complete, reason: block.reason, size: block.set.size },
    counts: {
      members: members.length,
      mayEmail: members.filter((m) => m.mayEmail).length,
      notOptedIn: members.filter((m) => !m.optedIn).length,
      unsubscribed: members.filter((m) => m.unsubscribed).length,
      testAddresses: members.filter((m) => m.testAddress).length,
    },
    members,
  });
};
