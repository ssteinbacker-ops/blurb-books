/* ===================================================================
   club.mjs — everything the admin functions share.

   This file is the security boundary of the console. Three rules, and
   every function in netlify/functions depends on all three:

   1. The secret keys live in Netlify's environment and are read ONLY
      here. They are never put in a response, never logged, never
      interpolated into HTML.

   2. Nothing happens until requireAdmin() has returned. It verifies the
      caller's Supabase session against Supabase itself and then checks
      public.club_admins. Being signed in to Blurb is not enough; being
      in club_admins is what grants it.

   3. Every request is checked. There is no "logged in" state kept on
      the server — each call carries its own access token and each call
      is re-verified. Removing somebody from club_admins locks them out
      of the next request they make, not the next time they sign in.
   =================================================================== */

/* ---------- environment ---------- */

/* The project URL is public: preview/supabase-config.js ships it to
   every visitor. Defaulting it here means one less thing to set up, and
   one less way for the console to be pointed somewhere unexpected. */
const DEFAULT_URL = "https://jrwtscgrkducdrxrwbpq.supabase.co";

export function env() {
  const url = (process.env.SUPABASE_URL || DEFAULT_URL).replace(/\/+$/, "");
  return {
    url,
    secret: process.env.SUPABASE_SECRET_KEY || "",
    brevo:  process.env.BREVO_API_KEY || "",
    unsub:  process.env.UNSUB_SECRET || "",
  };
}

/* ---------- the lock ----------

   Sending is OFF unless somebody has deliberately turned it on, and
   the switch is an environment variable, which means it lives on the
   server and cannot be flipped from a browser, a request, or a mistake.

   Off by default rather than on, because the two mistakes are not the
   same size. Forgetting to switch sending on costs a confused minute.
   Forgetting to switch it off costs an email that has already arrived
   in somebody's inbox and cannot be taken back. So the console arrives
   locked, and launching is a deliberate act: set SENDING=on and
   redeploy.

   Everything else still works while it is off — signing in, the club,
   writing, previewing. The only thing that cannot happen is an email
   leaving the building. */
export function sendingEnabled() {
  return String(process.env.SENDING || "").trim().toLowerCase() === "on";
}

/* What is missing, in words a person can act on. Returned to the
   console so it can say so on screen instead of failing obscurely —
   but it names the variable, never its value.

   Split in two, because while sending is off most of these are not
   actually stopping anything. SUPABASE_SECRET_KEY is the only one the
   console cannot open without. */
export function missingConfig() {
  const e = env();
  const out = [];
  if (!e.secret) out.push("SUPABASE_SECRET_KEY");
  if (!e.brevo)  out.push("BREVO_API_KEY");
  if (!e.unsub)  out.push("UNSUB_SECRET");
  return out;
}

/* ---------- replies ---------- */

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      /* The console is served from the same origin as the functions, so
         no caller needs cross-origin access and none is granted. */
      "cache-control": "no-store",
    },
  });
}

/* ---------- Supabase, with the secret key ---------- */

async function sb(path, init = {}) {
  const e = env();
  if (!e.secret) throw new Error("SUPABASE_SECRET_KEY is not set");
  const res = await fetch(`${e.url}${path}`, {
    ...init,
    headers: {
      apikey: e.secret,
      authorization: `Bearer ${e.secret}`,
      "content-type": "application/json",
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    /* Supabase errors can quote the request back, and the request
       carries the key in a header. Keep the status and the body, which
       is the useful part, and never the headers. */
    throw new Error(`Supabase ${res.status} on ${path}: ${text.slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

export const rest = {
  select: (table, query = "") => sb(`/rest/v1/${table}${query}`),
  insert: (table, row, prefer = "return=representation") =>
    sb(`/rest/v1/${table}`, {
      method: "POST", body: JSON.stringify(row), headers: { prefer },
    }),
  update: (table, query, patch) =>
    sb(`/rest/v1/${table}${query}`, {
      method: "PATCH", body: JSON.stringify(patch),
      headers: { prefer: "return=representation" },
    }),
  upsert: (table, row, onConflict) =>
    sb(`/rest/v1/${table}?on_conflict=${onConflict}`, {
      method: "POST", body: JSON.stringify(row),
      headers: { prefer: "resolution=merge-duplicates,return=representation" },
    }),
};

/* Every account, with its address. Addresses are not in a public table —
   they live in auth.users, which only the secret key can read. */
export async function authUsers() {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const body = await sb(`/auth/v1/admin/users?page=${page}&per_page=200`);
    const users = (body && body.users) || [];
    out.push(...users);
    if (users.length < 200) break;
  }
  return out;
}

/* ---------- the gate ---------- */

/* Verifies the caller by asking Supabase who the token belongs to. This
   is a network round trip where verifying the JWT locally would not be,
   and it is worth it: it needs no copy of the signing secret, and a
   session that has been revoked stops working immediately rather than
   when it expires. */
export async function requireAdmin(request) {
  const header = request.headers.get("authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token) return { error: json({ error: "not signed in" }, 401) };

  const e = env();
  if (!e.secret) {
    return { error: json({ error: "The console is not configured yet.",
                           missing: missingConfig() }, 503) };
  }

  const res = await fetch(`${e.url}/auth/v1/user`, {
    headers: { apikey: e.secret, authorization: `Bearer ${token}` },
  });
  if (!res.ok) return { error: json({ error: "that session is not valid" }, 401) };
  const user = await res.json();
  if (!user || !user.id) return { error: json({ error: "that session is not valid" }, 401) };

  const rows = await rest.select("club_admins",
    `?select=user_id&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
  if (!rows || !rows.length) {
    /* Deliberately the same shape of answer whether the person has no
       account, a member account, or an account that used to be an admin.
       There is nothing useful in telling them which. */
    return { error: json({ error: "This account is not an admin of the club." }, 403) };
  }

  return { user: { id: user.id, email: user.email || "" } };
}

/* ---------- Brevo ---------- */

/* Brevo keeps TWO separate suppression lists and an address on either
   one must not be mailed: /v3/smtp/blockedContacts is the transactional
   list (which is what sending through smtp/email writes to) and
   /v3/contacts is the marketing one. Reading only the first is how
   somebody who has already unsubscribed gets mailed a second time.
   Either list may refuse a key that is scoped too narrowly, so this
   reports WHICH list it could not read rather than pretending success. */
export async function blocklist() {
  const e = env();
  if (!e.brevo) return { set: new Set(), complete: false, reason: "BREVO_API_KEY is not set" };

  const set = new Set();
  const problems = [];

  const walk = async (label, build, pick, pageSize) => {
    for (let offset = 0; offset < 20000; offset += pageSize) {
      const res = await fetch(build(offset, pageSize), {
        headers: { "api-key": e.brevo, accept: "application/json" },
      });
      if (!res.ok) {
        problems.push(`${label} (HTTP ${res.status})`);
        return;
      }
      const body = await res.json();
      const rows = pick(body) || [];
      for (const row of rows) {
        const address = (row.email || "").trim().toLowerCase();
        if (address) set.add(address);
      }
      if (rows.length < pageSize) return;
    }
  };

  /* The transactional endpoint caps limit at 100 and answers 400
     out_of_range above it; the contacts endpoint allows 500. */
  await walk("the transactional blocklist",
    (o, n) => `https://api.brevo.com/v3/smtp/blockedContacts?limit=${n}&offset=${o}`,
    (b) => b.contacts, 100);

  await walk("the marketing blocklist",
    (o, n) => `https://api.brevo.com/v3/contacts?limit=${n}&offset=${o}&blacklisted=true`,
    (b) => b.contacts, 500);

  return {
    set,
    complete: problems.length === 0,
    reason: problems.length ? `could not read ${problems.join(" or ")}` : "",
  };
}

/* Adds an address to Brevo's transactional blocklist. This is the
   authoritative "do not mail" switch, because it also covers addresses
   that never had a Blurb account — anyone from the waiting list. */
export async function blockAddress(email) {
  const e = env();
  if (!e.brevo) throw new Error("BREVO_API_KEY is not set");
  const res = await fetch("https://api.brevo.com/v3/smtp/blockedContacts", {
    method: "POST",
    headers: { "api-key": e.brevo, "content-type": "application/json",
               accept: "application/json" },
    body: JSON.stringify({ emails: [email] }),
  });
  /* 204 is success, and a 400 saying it is already blocked is also a
     perfectly good outcome for an unsubscribe. */
  if (res.ok || res.status === 204) return true;
  const detail = (await res.text()).slice(0, 200);
  if (/already/i.test(detail)) return true;
  throw new Error(`Brevo ${res.status}: ${detail}`);
}

export async function sendOne({ to, name, subject, html, replyTo, sender, unsubUrl, tag }) {
  const e = env();
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": e.brevo, "content-type": "application/json",
               accept: "application/json" },
    body: JSON.stringify({
      sender,
      to: [{ email: to, name: name || to }],
      subject,
      htmlContent: html,
      replyTo: { email: replyTo, name: sender.name },
      headers: {
        /* The one-click unsubscribe button Gmail and Outlook put beside
           the sender's name reads these two. With a real URL behind it,
           an unsubscribe now happens without anybody reading a mailbox. */
        "List-Unsubscribe": `<${unsubUrl}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
      tags: [tag || "blurb"],
    }),
  });
  if (res.ok) return { ok: true };
  return { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` };
}

/* ---------- unsubscribe links ---------- */

/* A link in an email cannot be trusted to come back unchanged, so the
   address is signed. Without this, /unsubscribe?email=... would let
   anybody unsubscribe anybody — including a competitor quietly emptying
   the list. The signature is over the lowercased address, so the link
   works forever and nothing has to be stored to make it work. */
async function hmac(message) {
  const e = env();
  if (!e.unsub) throw new Error("UNSUB_SECRET is not set");
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(e.unsub),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Buffer.from(sig).toString("base64url").slice(0, 32);
}

export async function unsubUrlFor(email) {
  const address = String(email || "").trim().toLowerCase();
  const token = await hmac(address);
  return "https://blurb-books.com/unsubscribe"
       + `?e=${encodeURIComponent(address)}&t=${token}`;
}

export async function unsubTokenValid(email, token) {
  const address = String(email || "").trim().toLowerCase();
  const expected = await hmac(address);
  /* Constant-time-ish: compare every character, so the time taken does
     not reveal how much of a guessed token was right. */
  const given = String(token || "");
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/* ---------- small shared pieces ---------- */

export function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/* Invented addresses never leave the building. A send where a third of
   it bounces is the quickest way to ruin a brand-new sending domain's
   reputation, and example.com is where test accounts go. */
export const UNREACHABLE = /@(example|test|invalid|localhost)\.(com|org|net)$|@example\.|@test$/i;

export function looksLikeEmail(value) {
  return /^[^\s@]+@[^\s@.]+\.[^\s@]{2,}$/.test(String(value || "").trim());
}

export async function readJson(request) {
  try { return await request.json(); } catch { return {}; }
}
