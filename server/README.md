# Your Shuttle server

Shuttle keeps your videos in your own Cloudflare account. This folder is that server: it stores
your videos privately, writes transcripts, and shows the page people open from your private links
(video, transcript, and the Pattern: a step-by-step guide that people and AI agents can follow).

It runs on Cloudflare's free plan. Nobody else can manage your videos: every change needs your
**owner key**, which only you have.

## Set it up (about 10 minutes)

You need [Node.js](https://nodejs.org) 22.12 or newer, [Git](https://git-scm.com) and a free
[Cloudflare account](https://dash.cloudflare.com/sign-up). Turn on storage (R2) in the Cloudflare
dashboard first: **Storage & databases**, then **R2 Object Storage**, free plan. The
[README](../README.md#set-up-your-server) has the same steps with every click.

```sh
git clone https://github.com/swarnavspujari/shuttle
cd shuttle/server
npm install
npx wrangler login
npm run setup
```

`npx wrangler login` opens a browser window: sign in to Cloudflare, then click **Allow**.
`npm run setup` makes your storage and database, sets your secrets and puts your server online.
(If you are not signed in yet, it opens that window itself.) At the end it prints, once:

```
Shuttle server is ready.
Server address: https://shuttle.yourname.workers.dev
Owner key:      shk_…   (shown once; keep it secret)
Paste both into Shuttle > Set up your server.
```

Open Shuttle in Chrome, go to **Set up your server**, paste both, and click **Connect**. Chrome asks
to let Shuttle talk to that address: click **Allow**.

`npm install` comes first on purpose: it gets the exact version of Cloudflare's tool (wrangler) that
Shuttle was tested with, so a different version already on your computer is not used.

### If setup stops

`npm run setup` knows the three things a new Cloudflare account often still needs. It stops, says
which one in plain words, and tells you where to click. Do that, then run `npm run setup` again.
Nothing is lost; it picks up where it stopped.

- **"…doesn't have storage turned on yet."** Open [dash.cloudflare.com](https://dash.cloudflare.com),
  click **Storage & databases** in the left menu, then **R2 Object Storage**, and turn it on with
  the free plan (the button may say **Purchase R2 Plan** or **Add R2 subscription**). Cloudflare may
  ask for a card; you are not charged while all your R2 buckets together stay within the free 10 GB.
  Setup keeps Shuttle under that (see Limits below).
- **"…doesn't have a workers.dev address yet."** Open the dashboard, click **Workers & Pages** (it
  may say **Compute**) in the left menu, then **Overview**. Find **Subdomain** on the right, click
  **Set up** (or **Change**), pick a name and save.
- **"You're not signed in to Cloudflare yet."** Run `npx wrangler login` in this folder. A browser
  window opens: sign in, then click **Allow**.

Keep the owner key like a password. If you lose it or think someone saw it, make a new one (the
old one stops working at once):

```sh
npm run setup -- --new-key
```

Running `npm run setup` again is safe: it keeps your videos, database and secrets.

### Change the other secret keys

Your server has two more secret keys. Change one only if you think someone saw it (for example,
your Cloudflare account was shared or leaked). `npm run setup` explains what will happen and asks
you to type `yes` first.

```sh
npm run setup -- --rotate-cookie-key
```

Makes a new key for the "this video is unlocked" cookie. Everyone who has opened a
password-protected link has to type its password again. The passwords themselves keep working.

```sh
npm run setup -- --rotate-pepper
```

Makes a new password pepper. **Every link password you have set stops working at once**, and
nobody can open those links until you set each password again in Shuttle (open the video, then
Share, then Password). Links without a password are not affected.

### What setup does

Each run, in this order:

1. Checks that you are signed in to Cloudflare (and opens the sign-in window if not), and prints
   which Cloudflare account it will use. If your login has several accounts, it asks you to pick one
   (type its number), or you name one first with the environment variable `CLOUDFLARE_ACCOUNT_ID`
   (PowerShell: `$env:CLOUDFLARE_ACCOUNT_ID="the-id"; npm run setup`). Without a terminal to ask in,
   it stops and lists them. Every later step uses that account.
2. Finds your storage bucket and database, and makes the ones that are missing. It looks for
   their names in `wrangler.local.toml` first. Without that file (for example, on a new computer),
   it looks for the database called `shuttle` and the bucket called `shuttle-videos` (or
   `shuttle-videos-` and six letters) in your account.
3. Reads the size of your other storage buckets and works out Shuttle's storage cap (see Limits),
   then writes `wrangler.local.toml`: `wrangler.toml` with your database id, bucket name and cap. It
   is not committed, and it is written again on every run, so make your own changes in
   `wrangler.toml`.
4. Adds the database tables and changes your database does not have yet.
5. Makes the secret keys that are not set yet. It keeps the ones you have, and keeps your owner
   key unless you add `--new-key`. If it cannot read which keys are set, it stops and changes none.
6. Puts the server online and waits (up to a minute) until it answers with the new version. If it
   still answers with the old one, it says so and stops with an error.

If your account has more than one Shuttle bucket and no `wrangler.local.toml` says which one is
yours, setup stops and asks you to name it: `npm run setup -- --bucket=shuttle-videos`.

## Keep it up to date

Shuttle shows "Your server needs an update." (in its popup and on **Set up your server**) when your
server is older than the extension can use. Until you update, new videos wait on your computer.
To update, in the folder you cloned:

```sh
git pull
cd server && npm install && npm run update
```

`npm run update` does steps 1 to 4 and 6 above (it works out the storage cap again too), but it makes nothing new: no bucket, no database,
no secret key. It writes `wrangler.local.toml` again from the new `wrangler.toml`, adds the
database changes the new version needs (only the ones not added yet), and then puts the new
version online. If a database change fails, it stops before the new version goes online. If it
finds no Shuttle server in the account you are signed in to, it stops and tells you to run
`npm run setup`.

The share page is a document (0.3): a Pattern's sections, notes and what the author said show under each step, a video link
with sections gets a chapter list and a generated `/v/{slug}/chapters.vtt` (nothing extra is stored), "Print or save as PDF"
gives a clean printout with a readable close-up of each step, a bug report shows what was expected and what happened instead first, the top of the page says the goal, what to have ready, where to start and what it was recorded with, and a link whose video was removed to save space keeps showing its steps.

Your videos, links and secrets are kept. Shuttle 0.4.0 has no new database change; the update brings bug
reports and the new icons on the share page. 0.3.1 had none either; it brought the summary on the share page,
readable printouts and narration on the right step.

Shuttle 0.3.0 needs this update for the new share page and the
optional "Remove videos after" rule: it adds migration `0005_retention.sql` (applied by `npm run update`
before it deploys). Until you update, the extension hides the rule and the share page stays as it was.

Shuttle 0.2.0 needs this update for Safari and iPhone
viewers: it adds one database column (migration `0004_media_final.sql`, applied by `npm run update`) so the
link page can tell the copy that is streamed while you record from the finished MP4, and shows "almost
ready" instead of a dead player until the MP4 is there. Until you update, those viewers can see the
dead player. Videos you already shared count as finished. The same steps are in
[`docs/guides/update.md`](../docs/guides/update.md).

When the server is newer than the extension, Shuttle says "Your server is newer than this copy of
Shuttle. Update Shuttle to keep sending links." Then update the extension, not the server.

## Limits

Shuttle is built to run on Cloudflare's free plan and never bill by surprise. What happens at each limit:

| Limit (free plan) | Shuttle's setting | When reached, the owner sees | When reached, a viewer sees |
|---|---|---|---|
| Workers: 100,000 requests a day (resets 00:00 UTC). One view uses about 10–40 requests (page, 3 assets, video range requests). | none (can't be raised on Free) | API calls fail; the extension keeps videos on the computer and retries ("Can't reach your server…") | Cloudflare's own error page (error 1027, "temporarily rate limited") instead of the video, until 00:00 UTC. Shuttle's page cannot show its own message because the Worker is not run. |
| Workers: 10 ms CPU per request | no hashing on the server, streams not buffered | rare failed request, retried | rare Cloudflare error 1102 page; reload works |
| R2: 10 GB stored, for the whole account (all buckets together) | `MAX_TOTAL_BYTES` 9 GB, or less when other buckets share the account (below); `MAX_VIDEO_BYTES` 4 GB | "Your server is almost full" at 90%, "Your server is full…" at 100%; new videos stay local | nothing: existing links keep working |
| R2: 1M writes, 10M reads a month | 8 MiB parts | — (a heavy month could fail writes; retried) | — |
| Workers AI: ~214 min of transcript a day | `AI_DAILY_SECONDS` 12,600 (210 min) | "Your server reached today's free transcript limit. The rest will be done after {time}." | transcript tab says the transcript isn't ready yet |
| D1: 100,000 rows written a day | about 3 rows per view, ~20 per video | — | views stop counting for the day; watching works |

Upgrading to Workers Paid ($5/month) lifts the request and CPU limits; Shuttle needs no change.

### Remove old videos to save space (off by default)

Video is most of what you store: about 7 MB for each minute, against about 0.5 MB for the steps,
pictures and transcript. So the free 10 GB fills with videos long before it fills with anything else.
In Shuttle's settings, **Server storage** has **Remove videos after: Never / 30 days / 90 days / 1 year**.
It is **Never** until you change it, and Shuttle asks first, because a deleted video can't be brought back.

When you turn it on, once a day (03:17 UTC) your server deletes the video file of every video older
than that. The steps, pictures, transcript and link stay, and the link page says "Video removed". It
removes at most 28 videos a run (the free plan allows 50 database queries a run, and the pass keeps to
30), oldest first, so a big backlog takes several nights. It skips a video that is still sending, and never
touches one you pinned (**Keep video** in the library). A link that expired or was turned off is
removed on the same schedule (it is always older than the rule). The page shows "Would remove 3
videos, 2.5 GB" before you confirm. Needs the 0.3 server: run `npm run update` (it applies `0005_retention.sql` **before** it puts the new
code online). If the migration is missing (a plain `wrangler deploy` without it), the new code treats
the rule as unavailable instead of failing: sending videos and the link keep working, the setting and
the pin are not shown (as on a 0.2 server), and nothing is removed. Run `npm run update` to turn them on.

A video whose file was removed **stays removed**. If you trim or edit it later, the edit stays on your
computer; Shuttle does not send the video again, because the next night's run would delete it again.
Steps and notes you change still update the link.

### Storage is shared with your other buckets

R2's free 10 GB is for the whole Cloudflare account, not for each bucket. If you have other buckets
(4 GB of photos, say), a fixed 9 GB cap would let Shuttle pass the free 10 GB at about 6 GB of its
own. So `npm run setup` and `npm run update` run `wrangler r2 bucket info` on every other bucket
in the account, add up their sizes, and set `MAX_TOTAL_BYTES` in `wrangler.local.toml` to
10 GB minus 1 GB spare minus what the others hold, never above 9 GB. With 4 GB elsewhere the cap
becomes 5 GB. It prints what it decided, for example:

```
Other storage buckets in this account hold 4.0 GB. Cloudflare's free 10 GB is for the whole account, so Shuttle's storage cap is 5.0 GB (not 9.0 GB), keeping 1 GB spare.
```

Things to know:

- It works out the cap when you run setup or update. It does not watch your other buckets. After you
  add a lot to one, run `npm run update`; it lowers the cap again (and raises it again when the
  others shrink).
- Cloudflare's bucket sizes lag a little behind real use, and are rounded. The 1 GB spare covers that.
- If it cannot read the bucket list or a size, it says so and keeps the cap it had (9 GB on a first
  run). A bucket whose size it could not read is named, and is not counted.
- If your other buckets already hold more than 9 GB, the cap is 0: Shuttle will not send new
  videos, and the printed text says why. Existing videos and links keep working.
- A cap below what Shuttle already stores does not delete anything; new videos just stop being sent
  until you delete some.

### Checked on a real account

The automated tests run this server on local stand-ins for Cloudflare. `npm run setup` has also been
run on a real Cloudflare account (Windows 11, Chrome 158, wrangler 4.171.0). It finished on the first
run (bucket, database, 3 database changes, 3 secret keys, publish), and these worked on the live server:

- uploads in one part and in two parts, and a byte-identical download;
- range requests, including across parts;
- the password gate and unlock, and an unlock from another site refused;
- a turned-off link answering 410, and delete;
- Workers AI transcription: a 13.5 second clip, transcribed correctly in 5.9 seconds.

**Not tried on a real account yet:** `npm run update`. If it fails for you,
please [open an issue](https://github.com/swarnavspujari/shuttle/issues/new/choose).

### The password limiter is looser than it looks

Cloudflare's rate limiting is counted per Cloudflare location and is eventually consistent, so the
numbers in `wrangler.toml` are a rough ceiling, not an exact count. On the real account
`RL_UNLOCK` (5 tries a minute for one link from one address) let 10 wrong passwords through before
the first 429. Shuttle does not rely on it alone. Every wrong password is also counted in your
database (D1), which every location shares: 50 wrong passwords in 15 minutes from one network, or 500
from all networks together, lock that link until the 15 minutes end. Passwords are also stretched in
the browser (600,000 rounds), so each guess costs the guesser time. So the real limit on guessing
is the database lockout (tens of tries per 15 minutes), and the rate limiter only slows quick bursts.
Pick a password that is not a common word.

## What it keeps private

- Videos and files sit in a private storage bucket with no public address. People only reach
  them through your server, which checks the link every time: turned off, stopped working,
  password, still sending.
- Nothing is deleted on a schedule unless you turn on **Remove videos after** (it is off). Then only
  the video file goes: the steps, pictures and transcript stay.
- A trim or cut hides the link ("almost ready") until the trimmed file is in place. Then the
  server deletes the old file, and Shuttle deletes the steps, pictures and transcript parts inside
  the parts you cut. Anyone who opened the link before the trim may have seen the whole video.
- Links are 128-bit random. Passwords are checked without the password ever reaching the
  server: the viewer's browser turns it into a key first, and the server keeps only a peppered
  fingerprint of that key. Too many wrong tries from one network lock that network out of the
  video for 15 minutes; people on other networks can still unlock it. A very large number of
  wrong tries from many networks locks the video for everyone for 15 minutes.
- No tracking, no cookies except the one that remembers an unlocked video for 12 hours. Views
  are counted with a random daily value that is deleted the next day.
- What is not hidden automatically: anything visible in the video or said out loud. Trim it out
  before you send the link.
- Audio sent for the transcript is not kept: the server passes it to Workers AI in your account
  and stores only the text.

## For developers

```sh
npm test            # unit and handler tests (node:test, in-memory storage, database on node:sqlite)
npm run dev         # this server on your computer (local storage and database; makes .dev.vars)
npm run test:local  # wrangler dev end to end, plus screenshots of every viewer page in test/screens/
npm run sync-ui     # copy the design system (src/ui/*.css, icons/*.svg) into public/assets/v1/ and update the asset hash
node test/node-host.js 8787   # the same code on Node with in-memory storage, for extension tests
```

- Code: plain JavaScript modules with JSDoc, no runtime dependencies, no build step. Wrangler is
  the only dev dependency. The API is in [`docs/contracts.md`](../docs/contracts.md) section 10.
- Transcripts use Workers AI, which only runs in a Cloudflare account. Locally, and in tests, the
  AI binding is replaced (`test/fakes/ai.js`), and `npm run test:local` runs without it.
- The design-system copies in `public/assets/v1/` are generated by `npm run sync-ui` and checked
  by `test/sync-ui.test.js`; edit `src/ui/` and `icons/` in the extension instead.
- Viewer pages load the files in `public/assets/v1/` from `/assets/{hash}/`, where the hash is in
  `src/viewer/asset-version.js` (written by `npm run sync-ui`). Browsers keep these files for a
  year, so after you change `viewer.js`, `player.js` or `viewer.css`, run `npm run sync-ui` to get a new
  address; the tests fail until you do.
