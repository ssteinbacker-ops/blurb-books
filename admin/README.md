# The Blurb console

A page at **blurb-books.com/admin** where an admin of the club can write
an email, see exactly who it will reach, and send it. No Terminal, no
keys, no files, nobody's laptop in particular.

It replaces the Blurb tab that lived inside the bookshop CRM, which
could only be used by the one person who had the keys on their machine.

---

## What it can do

- **Write an email** — subject, preview line, message. Plain text with
  blank lines between paragraphs; `## ` makes a heading;
  `[Button text](https://…)` on its own line makes the blue button.
- **See it first**, built by the same code that will send it, so the
  preview is the email and not an impression of it.
- **Send it** to either the club (everyone who ticked the box and has
  not unsubscribed) or to a list of addresses pasted in by hand.
- **See the club** — who joined, what they rate highly, how many books
  on their shelf, and whether they may be emailed.
- **See what has already gone out**, and who sent it.

## What it deliberately cannot do

- **Email somebody who has not opted in.** The rule lives on the server.
  A member who did not tick the box is skipped, and the console will say
  how many were.
- **Email somebody who has unsubscribed.** Checked against Brevo at the
  moment of sending, not against a stale copy.
- **Send without a postal address in the footer.** Required of marketing
  email in the EU.
- **Send recommendations.** Those still come out of the bookshop CRM,
  which has the catalogue and the matching in it. The console sends one
  email written by a person to everyone, which is a different job.

---

## Setting it up (once)

### 1. The table

Run `supabase/schema.sql` in the Supabase SQL editor. It is safe to run
again — everything in it is `if not exists` or `drop … create`. The part
this needs is `public.sends`, at the bottom.

### 2. The three environment variables

In **Netlify → Site configuration → Environment variables**, add:

| Name | Where it comes from | What it is for |
|---|---|---|
| `SUPABASE_SECRET_KEY` | Supabase → Project Settings → API keys → `sb_secret_…` | Reading members' addresses. They are in `auth.users`, which nothing else can read. |
| `BREVO_API_KEY` | Brevo → SMTP & API → API keys | Sending, and reading who has unsubscribed. **It needs Contacts access**, not just transactional — Brevo keeps two separate unsubscribe lists and a transactional-only key can read just one of them. |
| `UNSUB_SECRET` | Make one up: 40-odd random characters | Signing each unsubscribe link, so one cannot be edited into somebody else's. |
| `SENDING` | `on`, when you are ready to launch | **Leave it unset until then.** See below. |

Set them for **all deploy contexts**, not production only — otherwise a
deploy preview cannot see them and the console will not open there.

These live on Netlify's servers and are only ever read by the functions
in `netlify/functions`. They are never sent to a browser. Do not put any
of them in this repository — it is public.

Changing an environment variable needs a redeploy before it takes
effect: **Deploys → Trigger deploy → Clear cache and deploy site**.

### 3. The lock

**Sending is off until somebody deliberately turns it on.** With
`SENDING` unset — which is how it arrives — you can sign in, read the
club, write an email and preview it, and nothing can leave the
building. The Send button says "Sending is off", and so does the
server: the two requests that could put an email in front of a real
person are refused in `admin-send.mjs` before they do anything.

That is on purpose, and the reason is that the two mistakes are not the
same size. Forgetting to switch sending on costs a confused minute.
Forgetting to switch it off costs an email that has already arrived and
cannot be taken back.

**To launch:** set `SENDING=on` and redeploy. **To stop everything in a
hurry:** delete it, or set it to anything else, and redeploy. It takes
one variable either way, and no code change.

### 4. Who may use it

Being signed in to Blurb is not enough. An account has to be on the
club's admin list. In the Supabase SQL editor:

```sql
-- the uuid is in Authentication → Users, beside their email
insert into public.club_admins (user_id) values ('their-uuid-here');
```

To take access away again:

```sql
delete from public.club_admins where user_id = 'their-uuid-here';
```

That takes effect on their **next request**, not their next sign-in —
every call the console makes is checked separately.

---

## Handing it to somebody

1. They need a Blurb account. The ordinary one, made at
   blurb-books.com like anybody else's.
2. Add their uuid to `club_admins` as above.
3. Send them to **blurb-books.com/admin**. They sign in with the same
   email and password as the main site.

They will be able to email the club without asking anyone. Two things
make that safe to do rather than merely possible:

- **Every send is written down** — subject, audience, how many were
  reached, and which account sent it — and the whole history is on the
  "Already sent" tab where everyone can see it.
- **The same subject cannot go out twice within six hours** without
  somebody confirming out loud that they mean it.

One thing worth saying to them plainly: **an email cannot be recalled.**
The console asks for confirmation once, and after that it is gone.

---

## Things that are shared, and can therefore run out

Blurb and the bookshop CRM send through the **same Brevo account**, on
the free plan: **300 emails a day across both**. A send of 200 leaves
100 for everything else that day.

---

## When something goes wrong

**"That account is signed in, but it is not on the club's admin list."**
The sign-in worked. Add their uuid to `club_admins`.

**"The console is not finished being set up."** One of the three
environment variables is missing. The message names which. Add it, then
redeploy.

**"Brevo's unsubscribe list could not be fully read."** Almost always a
Brevo key without Contacts access. The console will still send, but it
can only see one of Brevo's two unsubscribe lists, so somebody who
unsubscribed may be emailed again. Make a new key with Contacts access.

**A send stopped part-way.** Press **Carry on from here**, on the send
itself or beside it in "Already sent". It picks up where it stopped and
cannot email anybody twice. Do not press Send again — that starts a new
send with a fresh list and would email everyone a second time.

---

## How it is put together

```
admin/index.html              the page. Holds no keys and no data.
netlify/functions/
  admin-session.mjs           who is asking, and may they be here
  admin-audience.mjs          the club, consent, and who may be emailed
  admin-send.mjs              preview, start, send a chunk, cancel
  admin-history.mjs           what has already gone out
  unsubscribe.mjs             public: the way out of the mailing list
netlify/lib/
  club.mjs                    keys, the admin gate, Supabase, Brevo
  email.mjs                   the Blurb email template
supabase/schema.sql           public.sends, at the bottom
```

The page decides nothing. Every rule about who may be emailed is
enforced in the functions, where a browser cannot reach it, and every
request is re-checked against `club_admins` on arrival.

A send goes out a few at a time rather than all at once: a Netlify
function has ten seconds, which is not enough for a long list, and a
send that died half way with no record of how far it got would be
unrecoverable. Each chunk is written to `public.sends` before the next
one starts.
