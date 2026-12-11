/* Who is asking, and may they be here.

   The console calls this first. Everything it draws afterwards depends
   on the answer, and the answer comes from the server — a browser
   deciding for itself that it is an admin would be no gate at all. */

import { requireAdmin, missingConfig, json } from "../lib/club.mjs";
import { BLURB } from "../lib/email.mjs";

export default async (request) => {
  const gate = await requireAdmin(request);
  if (gate.error) return gate.error;

  return json({
    email: gate.user.email,
    missing: missingConfig(),
    sender: { name: BLURB.senderName, email: BLURB.senderEmail },
    address: BLURB.address,
  });
};
