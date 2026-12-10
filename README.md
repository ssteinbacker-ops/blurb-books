# Blurb Bookclub

The website served at **https://blurb-books.com**.

Plain HTML and CSS. There is no build step: the files in this repository
are exactly the files the site serves.

| File | What it is |
|---|---|
| `index.html` | The coming-soon page, including the email sign-up form |
| `thanks.html` | Where the sign-up form lands after a submission |
| `404.html` | Shown for an address that does not exist |
| `logo.png` | The round BLURB logo |
| `preview/index.html` | The full site, not yet launched |

## How to change something

You do not need anything installed. Everything below happens in the browser.

1. Open the file you want to change and click the pencil icon.
2. Make the edit.
3. Click **Commit changes** and choose **Create a new branch and start a
   pull request**. Pushing straight to `main` is blocked on purpose.
4. Netlify builds a **deploy preview** and posts the link on the pull
   request: a complete copy of the site with your change, on its own
   address. Open it and check your edit.
5. Stefan reviews and merges. The change is live on blurb-books.com about
   a minute later.

For a bigger edit, press `.` on this repository to open it in a full
editor in the browser.

## The sign-up form

`index.html` holds a Netlify form named `notify`. Addresses collected by it
appear under **Forms** in the Netlify project, and each one sends a
notification email. If you edit that form, keep the hidden `form-name`
field and the honeypot field — without them Netlify stops recording
sign-ups.

## If something goes wrong

In Netlify, open **Deploys**, pick the last good one and click
**Publish deploy**. The site reverts in seconds.
