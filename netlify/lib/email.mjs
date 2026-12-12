/* ===================================================================
   email.mjs — the Blurb email, and the only template this console has.

   Ported out of the bookshop CRM, where it lived as a brand variant of
   a bookshop email and inherited the bookshop's settings, catalogue and
   copy along with it. Here it is Blurb's own: no shop name, no
   questionnaire, no 1,273-book catalogue behind it.

   It builds on the server, not in the browser, for one reason worth
   stating: the email that gets previewed is then literally the email
   that gets sent, because the same function produces both. A preview
   built by different code from the send is a preview of nothing.

   Email HTML is not web HTML. Tables for layout, inline styles, 600px
   wide, no flexbox, no grid, nothing clever — Outlook renders through
   Word and will punish all of it.
   =================================================================== */

import { esc } from "./club.mjs";

/* ---------- the brand ----------
   Exact values from the site's own stylesheet. Change them here and the
   email follows; nothing else reads them. */
export const BLURB = {
  name:       "Blurb",
  siteUrl:    "https://blurb-books.com",

  /* Email clients load absolute https images or nothing at all. This is
     served by Netlify from the repository's own logo.png. */
  logoUrl:    "https://blurb-books.com/logo.png",
  logoWidth:  96,            // the mark is a circle, not a wide wordmark

  brandColor: "#455CAA",     // --ink, the logo blue, exact
  inkDeep:    "#32408A",     // --ink-deep
  highlight:  "#FFE45C",     // --hi, fills only
  paper:      "#F3F5FD",     // the page behind the card
  footerTint: "#EDF1FC",     // the band at the bottom
  rule:       "#D7DFF6",     // hairlines
  body:       "#574E47",     // running text
  ink:        "#26211D",

  /* The site's own type. Web fonts in email are a gamble worth taking
     only when losing it costs nothing: Apple Mail loads them, Gmail and
     Outlook ignore the @import and fall through to the stack. Trebuchet
     is the fallback because it is the one rounded humanist face
     installed nearly everywhere, so the email reads as the same object
     either way rather than as a broken version of itself.

     Bagel Fat One, the site's display face, is deliberately absent. It
     only works very large and has nothing to fall back to. The logo
     image carries it instead — the one place in an email where a
     typeface is guaranteed to arrive. */
  font: "'Nunito','Trebuchet MS','Segoe UI',Helvetica,Arial,sans-serif",
  webfont: "https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;800&display=swap",

  senderName:  "Blurb",
  senderEmail: "info@blurb-books.com",
  replyTo:     "info@blurb-books.com",

  /* Where Blurb is, not where anybody lives. A free, opt-in club that
     sells nothing is not sending commercial communications, so the
     postal-address rules written for marketing email do not reach it.
     What does have to be true is that the reader can tell who is
     writing and reach them: that is senderName, replyTo, the consent
     line in FOOTER_REASON, and the unsubscribe link.

     This becomes a real street address the day Blurb promotes or sells
     anything -- a paid tier, an affiliate bookshop link, a word about
     the bookshop -- because that is the day these emails become
     commercial communications and the rules do reach it. */
  origin: "Malta",
};

export const sender = { email: BLURB.senderEmail, name: BLURB.senderName };

/* ---------- the body the composer writes ----------
   Plain text in, paragraphs out. Deliberately not a rich text editor:
   anything pasted out of Word arrives carrying Word's HTML, which is
   how a careful email ends up looking broken on a phone. Blank lines
   separate paragraphs. A line starting "## " is a heading. A line of
   the form [Button text](https://…) becomes the button. */
export function parseBody(text) {
  const blocks = [];
  let button = null;

  const chunks = String(text || "").replace(/\r\n/g, "\n").split(/\n{2,}/);
  for (const raw of chunks) {
    const chunk = raw.trim();
    if (!chunk) continue;

    const link = chunk.match(/^\[([^\]]{1,60})\]\((https:\/\/[^\s)]+)\)$/);
    if (link) { button = { label: link[1], url: link[2] }; continue; }

    if (chunk.startsWith("## ")) {
      blocks.push({ type: "heading", text: chunk.slice(3).trim() });
      continue;
    }
    /* Single newlines inside a paragraph are line breaks, not new
       paragraphs — somebody writing a list expects them to survive. */
    blocks.push({ type: "para", text: chunk });
  }
  return { blocks, button };
}

/* ---------- the email ---------- */

export function buildEmail({ subject, preheader, body, greeting, footerReason, unsubUrl }) {
  const B = BLURB;
  const { blocks, button } = parseBody(body);

  const rendered = blocks.map((b) => {
    if (b.type === "heading") {
      return `<div style="font-family:${B.font};font-size:18px;font-weight:800;`
           + `color:${esc(B.inkDeep)};padding-top:22px;">${esc(b.text)}</div>`;
    }
    const withBreaks = esc(b.text).replace(/\n/g, "<br>");
    return `<div style="font-size:15px;line-height:1.65;color:${esc(B.body)};`
         + `padding-top:14px;">${withBreaks}</div>`;
  }).join("");

  const buttonHtml = button ? `
      <table cellpadding="0" cellspacing="0" border="0" role="presentation" style="padding-top:24px;">
        <tr><td bgcolor="${esc(B.brandColor)}" style="border-radius:8px;">
          <a href="${esc(button.url)}"
             style="display:inline-block;padding:13px 26px;font-family:${B.font};
                    font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">
            ${esc(button.label)}
          </a>
        </td></tr>
      </table>` : "";

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(subject)}</title>
<style>
  @import url('${B.webfont}');
  @media only screen and (max-width:620px){
    .container{width:100% !important;}
    .pad{padding-left:14px !important;padding-right:14px !important;}
  }
</style>
</head>
<body style="margin:0;padding:0;background:${esc(B.paper)};">

<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader || "")}</div>

<table width="100%" cellpadding="0" cellspacing="0" border="0" role="presentation" bgcolor="${esc(B.paper)}">
<tr><td align="center" style="padding:24px 12px;">

  <table class="container" width="600" cellpadding="0" cellspacing="0" border="0" role="presentation"
         style="width:600px;max-width:600px;background:#FFFFFF;border-radius:12px;overflow:hidden;">

    <tr><td bgcolor="#FFFFFF" align="center"
            style="padding:26px 20px 20px 20px;border-bottom:3px solid ${esc(B.brandColor)};">
      <a href="${esc(B.siteUrl)}" style="text-decoration:none;">
        <img src="${esc(B.logoUrl)}" alt="${esc(B.name)}" width="${B.logoWidth}"
             style="display:block;border:0;width:${B.logoWidth}px;max-width:${B.logoWidth}px;height:auto;">
      </a>
    </td></tr>

    <tr><td class="pad" style="padding:28px 24px 8px 24px;
             font-family:${B.font};color:${esc(B.ink)};">

      <div style="font-family:${B.font};font-size:26px;font-weight:800;color:${esc(B.inkDeep)};">
        ${esc(greeting || "Hello,")}
      </div>

      ${rendered}
      ${buttonHtml}

    </td></tr>

    <tr><td bgcolor="${esc(B.footerTint)}" class="pad" style="padding:18px 24px;
             font-family:${B.font};font-size:12px;line-height:1.6;color:#8A7F75;
             border-top:1px solid ${esc(B.rule)};">
      <div><strong style="color:${esc(B.body)};">${esc(B.name)}</strong></div>
      <div>${esc(B.origin)} &middot; a free book club, nothing for sale</div>
      <div style="padding-top:9px;">
        ${esc(footerReason)}
        <a href="${esc(unsubUrl)}" style="color:#8A7F75;">Unsubscribe</a>
        &middot;
        <a href="mailto:${esc(B.replyTo)}" style="color:#8A7F75;">${esc(B.replyTo)}</a>
      </div>
    </td></tr>

  </table>
</td></tr>
</table>
</body>
</html>`;

  return html;
}

/* ---------- why this email exists, in the reader's words ----------
   This is the consent disclosure and the one sentence in the whole
   email that has to be literally true. It differs by audience, because
   the two audiences agreed to different things: the waiting list asked
   to be told when Blurb was live, and nothing more. */
export const FOOTER_REASON = {
  members: "You are getting this because you joined Blurb at blurb-books.com "
         + "and ticked the box for book recommendations.",
  waiting: "You are getting this because you left your address at "
         + "blurb-books.com and asked to be told when the club was live.",
  custom:  "You are getting this because you gave Blurb your address.",
};
