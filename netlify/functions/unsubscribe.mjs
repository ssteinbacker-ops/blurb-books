/* ===================================================================
   unsubscribe.mjs — the way out, and it has to be the easiest thing in
   the whole system to use.

   Until now the footer carried a mailto: link, which meant an
   unsubscribe was a message somebody had to read and act on by hand.
   That was defensible for a list of fourteen. It is not defensible for
   a list anyone can write to without me, which is what this console
   makes it: a request to stop has to stop it, by itself, immediately.

   TWO METHODS, ON PURPOSE
   GET shows a page with a button. Link scanners, spam filters and
   corporate mail gateways fetch every URL in an email to see where it
   goes, and if GET performed the unsubscribe they would quietly
   unsubscribe people who never clicked anything.
   POST performs it. That is also what Gmail and Outlook send when
   somebody uses the one-click unsubscribe button beside the sender's
   name, which is the route most people will actually take.

   The address is signed (see unsubUrlFor in ../lib/club.mjs), so a
   link cannot be edited into somebody else's unsubscribe.

   BOTH SIDES GET TURNED OFF
   member_prefs.email_ok goes false, which is what Blurb's own join
   form reads — so the box shows unticked next time they look. And the
   address goes on Brevo's blocklist, which is what actually prevents a
   send, and which also covers addresses that never had an account.
   =================================================================== */

import { unsubTokenValid, blockAddress, rest, authUsers, env, esc } from "../lib/club.mjs";

function page({ title, message, form }) {
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} — Blurb</title>
<style>
  :root{--ink:#455CAA;--ink-deep:#32408A;--paper:#F3F5FD;--body:#574E47;--rule:#D7DFF6}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--paper);
       font:16px/1.6 'Nunito','Trebuchet MS','Segoe UI',Helvetica,Arial,sans-serif;
       color:var(--body);padding:24px}
  .card{background:#fff;border:1px solid var(--rule);border-radius:14px;
        padding:34px 30px;max-width:460px;width:100%;text-align:center}
  img{width:72px;height:auto;display:block;margin:0 auto 18px}
  h1{font-size:22px;color:var(--ink-deep);margin:0 0 12px}
  p{margin:0 0 14px}
  .mail{font-weight:700;color:var(--ink-deep);word-break:break-all}
  button{font:inherit;font-weight:700;cursor:pointer;border:0;border-radius:8px;
         background:var(--ink);color:#fff;padding:13px 26px;margin-top:8px}
  button:hover{background:var(--ink-deep)}
  a{color:var(--ink)}
  .small{font-size:13.5px;color:#8A7F75}
</style></head>
<body><div class="card">
  <img src="/logo.png" alt="Blurb">
  <h1>${esc(title)}</h1>
  ${message}
  ${form || ""}
  <p class="small" style="margin-top:20px"><a href="https://blurb-books.com">blurb-books.com</a></p>
</div></body></html>`, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export default async (request) => {
  const url = new URL(request.url);
  const email = (url.searchParams.get("e") || "").trim().toLowerCase();
  const token = url.searchParams.get("t") || "";

  if (!env().unsub) {
    return page({
      title: "Something is not set up",
      message: "<p>This link cannot be checked right now. Please email "
             + "<a href=\"mailto:info@blurb-books.com?subject=Unsubscribe\">info@blurb-books.com</a> "
             + "and it will be done by hand.</p>",
    });
  }

  if (!email || !(await unsubTokenValid(email, token))) {
    /* Says nothing about whether the address exists. */
    return page({
      title: "That link doesn’t look right",
      message: "<p>It may have been cut in half by your email program. Email "
             + "<a href=\"mailto:info@blurb-books.com?subject=Unsubscribe\">info@blurb-books.com</a> "
             + "and it will be done by hand — no explanation needed.</p>",
    });
  }

  /* GET: ask. The link may have been fetched by a scanner, not a person. */
  if (request.method !== "POST") {
    return page({
      title: "Stop these emails?",
      message: `<p>We’ll stop emailing <span class="mail">${esc(email)}</span>.</p>`
             + `<p class="small">Your shelf and your reviews stay exactly as they are. `
             + `You can start the emails again any time from your profile.</p>`,
      form: `<form method="POST" action="${esc(url.pathname + url.search)}">`
          + `<button type="submit">Yes, unsubscribe me</button></form>`,
    });
  }

  /* POST: do it. */
  const trouble = [];

  /* Brevo first, because Brevo is what actually stops a send. If only
     one of the two can be done, this is the one that matters. */
  try {
    await blockAddress(email);
  } catch (err) {
    trouble.push(String(err.message || err));
  }

  /* Then Blurb's own record, so the box on their profile tells the
     truth. The address lives in auth.users, so it has to be looked up
     to find the account it belongs to; somebody from the waiting list
     has no account at all, and that is fine — Brevo covers them. */
  try {
    const users = await authUsers();
    const user = users.find((u) => (u.email || "").trim().toLowerCase() === email);
    if (user) {
      await rest.upsert("member_prefs", {
        user_id: user.id, email_ok: false, email_ok_at: null,
        updated_at: new Date().toISOString(),
      }, "user_id");
    }
  } catch (err) {
    trouble.push(String(err.message || err));
  }

  if (trouble.length) {
    /* Never show the internals of a failure on a public page. */
    console.error("unsubscribe trouble:", trouble.join(" | "));
    return page({
      title: "Partly done",
      message: `<p>Something went wrong finishing this. Please email `
             + `<a href="mailto:info@blurb-books.com?subject=Unsubscribe">info@blurb-books.com</a> `
             + `so it can be checked by hand.</p>`,
    });
  }

  return page({
    title: "Done — no more emails",
    message: `<p>We won’t email <span class="mail">${esc(email)}</span> again.</p>`
           + `<p class="small">Your shelf and your reviews are untouched. If you change your `
           + `mind, tick the box on your profile at blurb-books.com.</p>`,
  });
};
