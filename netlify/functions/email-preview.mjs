/* ===================================================================
   email-preview.mjs — render the Blurb email, and nothing else.

   No sign-in, no keys, no database. It takes words in and gives the
   email's HTML back. There is nothing here to protect, because it
   touches nothing: no member, no address, no send.

   It exists so the email can be looked at and argued over before any
   of the sending machinery is set up — which is a different job from
   sending, and should not have to wait for it.

   Crucially it calls the SAME buildEmail() the real send calls. A
   preview built by a second copy of the template is a preview of
   something that will never be sent.

   POST only, and it answers with JSON rather than text/html on
   purpose. If it answered with a page, somebody could craft a link
   that renders their own words on blurb-books.com and looks official.
   JSON into a sandboxed frame cannot be used that way.
   =================================================================== */

import { json, readJson } from "../lib/club.mjs";
import { buildEmail, FOOTER_REASON, BLURB } from "../lib/email.mjs";

/* The placeholder the real send replaces with each person's own signed
   link. Here it becomes something clickable so the footer looks right. */
const UNSUB = "{{UNSUB_URL}}";

export default async (request) => {
  if (request.method !== "POST") return json({ error: "POST only" }, 405);

  const input = await readJson(request);
  const audience = String(input.audience || "members");

  const html = buildEmail({
    subject:   String(input.subject || "").trim(),
    preheader: String(input.preheader || "").trim(),
    greeting:  String(input.greeting || "").trim() || "Hello,",
    body:      String(input.body || "").split(UNSUB).join(""),
    footerReason: FOOTER_REASON[audience] || FOOTER_REASON.custom,
    unsubUrl: "https://blurb-books.com/unsubscribe",
  });

  return json({ html, sender: { name: BLURB.senderName, email: BLURB.senderEmail } });
};
