/* ===================================================================
   admin-send.mjs — preview an email, then send it.

   Four actions on one endpoint, because they are one flow:

     preview   build the HTML and hand it back. Nothing leaves.
     start     work out the real recipient list, write it down, send
               nothing yet.
     chunk     send the next few, and record what happened.
     cancel    stop a send that has not finished.

   WHY IT IS CHUNKED
   A Netlify function has ten seconds. Brevo takes a few hundred
   milliseconds per email, so one request can manage perhaps twenty
   before it is killed mid-list — and a send killed mid-list with no
   record of how far it got is the worst possible failure, because the
   only safe thing to do afterwards is nothing. Chunking turns that
   into a loop the console drives: every chunk is written down before
   the next begins, a failure costs one chunk, and the same send can be
   picked up again rather than started again.

   WHY THE SERVER DECIDES THE RECIPIENTS
   The console names an audience ("members"); it does not hand over a
   list of addresses to mail. The rules about who may be mailed are
   enforced here, where a browser cannot reach them. The one exception
   is a pasted list, which is the point of a pasted list — and even
   then every address is checked against Brevo's blocklist first.
   =================================================================== */

import {
  requireAdmin, rest, authUsers, blocklist, json, readJson,
  sendOne, unsubUrlFor, UNREACHABLE, looksLikeEmail, sendingEnabled,
} from "../lib/club.mjs";
import { buildEmail, BLURB, sender, FOOTER_REASON } from "../lib/email.mjs";

/* One send cannot exceed this. Brevo's free plan allows 300 emails a
   day across the whole account, so anything approaching it is far more
   likely to be a mistake than a plan. */
const MAX_RECIPIENTS = 400;

/* How many go out per request. Eight at roughly 300ms each leaves most
   of the ten seconds spare for a slow answer from Brevo. */
const CHUNK = 8;

/* The per-recipient unsubscribe link is stamped in at send time, so the
   stored copy of the email holds a placeholder instead of one person's
   link. buildEmail() puts it where the footer link goes. */
const UNSUB = "{{UNSUB_URL}}";

export default async (request) => {
  const gate = await requireAdmin(request);
  if (gate.error) return gate.error;
  if (request.method !== "POST") return json({ error: "POST only" }, 405);

  const input = await readJson(request);
  const action = String(input.action || "");

  /* Preview and cancel are always allowed: one sends nothing, the other
     stops something. Everything that could put an email in front of a
     real person goes through the lock, and the lock is checked HERE
     rather than in the page, so it holds however the request arrives. */
  if (action === "preview") return preview(input);
  if (action === "cancel")  return cancel(input);

  if ((action === "start" || action === "chunk") && !sendingEnabled()) {
    return json({
      error: "Sending is switched off. Nothing has been sent. To turn it on, set "
           + "SENDING=on in Netlify's environment variables and redeploy.",
      locked: true,
    }, 423);
  }

  if (action === "start") return start(input, gate.user);
  if (action === "chunk") return chunk(input, gate.user);
  return json({ error: "unknown action" }, 400);
};

/* ---------- the email itself ---------- */

function compose(input, audience) {
  const subject = String(input.subject || "").trim();
  /* A composer cannot be allowed to place the unsubscribe placeholder
     itself; it would end up substituted into the running text. */
  const body = String(input.body || "").split(UNSUB).join("");

  return {
    subject,
    body,
    html: buildEmail({
      subject,
      preheader: String(input.preheader || "").trim(),
      greeting: String(input.greeting || "").trim() || "Hello,",
      body,
      footerReason: FOOTER_REASON[audience] || FOOTER_REASON.custom,
      unsubUrl: UNSUB,
    }),
  };
}

function problems({ subject, body }) {
  const out = [];
  if (!subject) out.push("The subject line is empty.");
  if (subject.length > 120) out.push("The subject line is very long; most clients cut it off around 60 characters.");
  if (!body.trim()) out.push("There is no message.");
  /* What the footer has to carry is not a street address -- Blurb sells
     nothing, so it is not sending commercial communications -- but the
     reader's ability to tell who wrote and to answer or leave. These
     three are that, and send() refuses without them.

     If Blurb ever charges, promotes, or carries an affiliate link, a
     real postal address belongs here too: see BLURB.origin in
     netlify/lib/email.mjs. */
  if (!BLURB.senderName) out.push("Blurb has no sender name in netlify/lib/email.mjs; the reader must be able to tell who wrote.");
  if (!BLURB.replyTo)    out.push("Blurb has no reply-to address in netlify/lib/email.mjs; the reader must be able to answer.");
  if (!BLURB.origin || /somewhere/i.test(BLURB.origin)) {
    out.push("Blurb has no location in netlify/lib/email.mjs (BLURB.origin).");
  }
  return out;
}

async function preview(input) {
  const audience = String(input.audience || "members");
  const built = compose(input, audience);
  return json({
    /* A real link, so the preview can be clicked and checked. */
    html: built.html.split(UNSUB).join("https://blurb-books.com/unsubscribe?e=you%40example.com&t=preview"),
    problems: problems(built),
  });
}

/* ---------- who it goes to ---------- */

async function resolve(input) {
  const audience = String(input.audience || "members");
  const block = await blocklist();
  const skipped = [];

  if (audience === "custom") {
    /* A pasted list. Addresses typed by hand, so everything is
       suspect: shape, duplicates, test accounts, unsubscribes. */
    const seen = new Set();
    const list = [];
    for (const raw of String(input.addresses || "").split(/[\s,;]+/)) {
      const address = raw.trim().toLowerCase();
      if (!address) continue;
      if (!looksLikeEmail(address)) { skipped.push({ email: address, why: "does not look like an address" }); continue; }
      if (seen.has(address)) continue;
      seen.add(address);
      if (UNREACHABLE.test(address)) { skipped.push({ email: address, why: "a test address" }); continue; }
      if (block.set.has(address)) { skipped.push({ email: address, why: "has unsubscribed" }); continue; }
      list.push({ email: address, name: "" });
    }
    return { audience, list, skipped, block };
  }

  /* The club. Consent is email_ok AND absent from Brevo's blocklist. */
  const [users, prefRows, shelfRows] = await Promise.all([
    authUsers(),
    rest.select("member_prefs", "?select=user_id,email_ok"),
    rest.select("shelves", "?select=user_id,name"),
  ]);
  const prefs = new Map((prefRows || []).map((r) => [r.user_id, r]));
  const names = new Map((shelfRows || []).map((r) => [r.user_id, (r.name || "").trim()]));

  const list = [];
  for (const u of users) {
    const address = (u.email || "").trim();
    if (!address) continue;
    const optedIn = (prefs.get(u.id) || {}).email_ok === true;
    if (!optedIn) { skipped.push({ email: address, why: "did not tick the box" }); continue; }
    if (UNREACHABLE.test(address)) { skipped.push({ email: address, why: "a test address" }); continue; }
    if (block.set.has(address.toLowerCase())) { skipped.push({ email: address, why: "has unsubscribed" }); continue; }
    list.push({ email: address, name: names.get(u.id) || "" });
  }
  return { audience: "members", list, skipped, block };
}

async function start(input, user) {
  const { audience, list, skipped, block } = await resolve(input);
  const built = compose(input, audience);
  const found = problems(built);
  if (found.length) return json({ error: found.join(" "), problems: found }, 400);
  if (!list.length) return json({ error: "There is nobody to send this to.", skipped }, 400);
  if (list.length > MAX_RECIPIENTS) {
    return json({ error: `That is ${list.length} recipients, and one send is capped at ${MAX_RECIPIENTS}.` }, 400);
  }

  /* The console is shared, and an email cannot be recalled. If this
     exact subject went out in the last six hours, it is far more likely
     to be a second click, a second tab, or a second person than a
     deliberate repeat — so it has to be said out loud first. */
  const since = new Date(Date.now() - 6 * 3600e3).toISOString();
  const recent = await rest.select("sends",
    `?select=id,created_at,sent_by_email&subject=eq.${encodeURIComponent(built.subject)}`
    + `&created_at=gte.${encodeURIComponent(since)}&cancelled_at=is.null&limit=1`);
  if (recent && recent.length && !input.confirmDuplicate) {
    return json({
      error: `“${built.subject}” already went out at `
           + `${new Date(recent[0].created_at).toUTCString()}`
           + `${recent[0].sent_by_email ? `, sent by ${recent[0].sent_by_email}` : ""}.`,
      duplicate: true,
    }, 409);
  }

  const [row] = await rest.insert("sends", {
    sent_by: user.id,
    sent_by_email: user.email,
    subject: built.subject,
    audience,
    html: built.html,
    recipients: list,
    delivered: [],
    /* Recorded so a later reader knows whether the suppression list was
       fully readable when this went out. */
    blocklist_complete: block.complete,
    blocklist_reason: block.reason || null,
  });

  return json({
    id: row.id,
    total: list.length,
    skipped,
    blocklist: { complete: block.complete, reason: block.reason },
  });
}

/* ---------- sending ---------- */

async function chunk(input, user) {
  const id = String(input.id || "");
  if (!id) return json({ error: "which send?" }, 400);

  const [row] = await rest.select("sends",
    `?select=*&id=eq.${encodeURIComponent(id)}&limit=1`);
  if (!row) return json({ error: "no such send" }, 404);
  if (row.cancelled_at) return json({ error: "that send was cancelled" }, 409);

  const recipients = row.recipients || [];
  const delivered = row.delivered || [];
  const done = new Set(delivered.map((d) => d.email));
  const next = recipients.filter((r) => !done.has(r.email)).slice(0, CHUNK);

  if (!next.length) {
    if (!row.finished_at) {
      await rest.update("sends", `?id=eq.${encodeURIComponent(id)}`,
        { finished_at: new Date().toISOString() });
    }
    return json({ done: true, sent: delivered.filter((d) => d.ok).length,
                  failed: delivered.filter((d) => !d.ok).length,
                  total: recipients.length });
  }

  const results = [];
  for (const r of next) {
    /* One link per person, signed, so an unsubscribe cannot be forged
       and cannot be used to unsubscribe somebody else. */
    const unsubUrl = await unsubUrlFor(r.email);
    const html = row.html.split(UNSUB).join(unsubUrl);
    const out = await sendOne({
      to: r.email, name: r.name, subject: row.subject, html,
      replyTo: BLURB.replyTo, sender, unsubUrl,
      tag: `blurb-${row.audience}`,
    });
    results.push({ email: r.email, ok: out.ok, at: new Date().toISOString(),
                   error: out.ok ? null : out.error });
  }

  /* Written down immediately. If the next chunk never comes, the record
     still says exactly who was reached. */
  const merged = [...delivered, ...results];
  await rest.update("sends", `?id=eq.${encodeURIComponent(id)}`, { delivered: merged });

  const remaining = recipients.length - merged.length;
  return json({
    done: remaining <= 0,
    just: results,
    sent: merged.filter((d) => d.ok).length,
    failed: merged.filter((d) => !d.ok).length,
    total: recipients.length,
  });
}

async function cancel(input) {
  const id = String(input.id || "");
  if (!id) return json({ error: "which send?" }, 400);
  await rest.update("sends", `?id=eq.${encodeURIComponent(id)}`,
    { cancelled_at: new Date().toISOString() });
  return json({ ok: true });
}
