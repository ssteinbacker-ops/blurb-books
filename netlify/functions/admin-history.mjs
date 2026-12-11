/* What has already gone out.

   This is the part that makes handing the console to somebody else
   safe to do. Every send is recorded against the account that sent it,
   so there is a plain answer to "what went out, to how many, and who
   sent it" without anyone having to be asked. It is also the guard
   against sending the same email twice: the console shows this list
   before the compose box, not after.

   The full HTML of each send is kept but not returned here — a list of
   twenty emails' worth of markup is a slow reply nobody reads. The
   console asks for one by id when somebody wants to look. */

import { requireAdmin, rest, json } from "../lib/club.mjs";

export default async (request) => {
  const gate = await requireAdmin(request);
  if (gate.error) return gate.error;

  const url = new URL(request.url);
  const one = url.searchParams.get("id");

  if (one) {
    const [row] = await rest.select("sends",
      `?select=id,created_at,sent_by_email,subject,audience,html,recipients,delivered,finished_at,cancelled_at`
      + `&id=eq.${encodeURIComponent(one)}&limit=1`);
    if (!row) return json({ error: "no such send" }, 404);
    return json({ send: row });
  }

  const rows = await rest.select("sends",
    "?select=id,created_at,sent_by_email,subject,audience,recipients,delivered,"
    + "finished_at,cancelled_at,blocklist_complete"
    + "&order=created_at.desc&limit=30");

  const sends = (rows || []).map((r) => {
    const delivered = r.delivered || [];
    return {
      id: r.id,
      at: r.created_at,
      by: r.sent_by_email,
      subject: r.subject,
      audience: r.audience,
      total: (r.recipients || []).length,
      sent: delivered.filter((d) => d.ok).length,
      failed: delivered.filter((d) => !d.ok).length,
      finished: !!r.finished_at,
      cancelled: !!r.cancelled_at,
      blocklistComplete: r.blocklist_complete !== false,
    };
  });

  return json({ sends });
};
