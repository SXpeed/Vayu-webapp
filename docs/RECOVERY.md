# When something goes wrong

For the owner, and whoever helps in an emergency. Keep a copy outside
Cloudflare and GitHub: on a bad day those may be what you can't open.

| What happened | Go to |
|---|---|
| The app broke right after a release | [1](#1-undo-a-mistake) |
| Something was deleted or changed by mistake | [1](#1-undo-a-mistake) |
| The data, or the whole Cloudflare account, is gone | [2](#2-put-the-backup-back) |
| Someone got in, or a key leaked | [3](#3-someone-got-in) |
| Someone lost their phone and can't sign in | [4](#4-lost-phone) |
| Nothing yet: set the backup up, and rehearse | [5](#5-set-up-the-backup-once), [6](#6-rehearse-twice-a-year) |

Every night from 2 am (India) the app copies its data to a bucket in **another**
Cloudflare account, so the most that can be lost is about a day.

## 1. Undo a mistake

- **A release that broke the app.** In Cloudflare: Workers & Pages → `vayu-webapp` →
  Deployments → the three dots beside the last version that worked → Rollback. Do the
  same for `ateliersupport-app`, `ateliersupport-admin` and `ateliersupport-welcome`:
  the four are released together. No data changes. Then undo the change in GitHub too,
  or the next release brings it back.
- **A shared database, up to 30 days back.** From the repository's folder, with the
  time in UTC (India time minus 5:30). `PLATFORM_DB` holds accounts, shops and
  billing; `VAYU_DB` the original app's data:

  ```
  npx wrangler d1 time-travel restore PLATFORM_DB --timestamp 2026-12-29T10:00:00Z
  ```

  It replaces the whole database, so everything saved after that moment is lost,
  for every shop. It prints a bookmark that undoes it: keep that.
- **One shop's own records, or anything in KV.** There is no button for this. A
  developer can copy the rows from the nightly copy: `data/<night>/org-<id>/` and
  `data/<night>/kv/`, plain text once unzipped.
- **A photo or document.** Download it from the backup bucket, `files/…`, and
  upload it again in the app.

## 2. Put the backup back

Only for an **empty** deployment: it never replaces what is there. If just one
part is gone, stop and ask a developer to put back only that part.

You need this repository (after `npm ci` in it and in `frontend/`), the secrets (5.6),
and the sign-ins for the backup account, the new Cloudflare account and the domain
(GoDaddy).

1. `npx wrangler login` with the new account, on the Workers Paid plan. Add
   `ateliersupport.com` there and set the nameservers it shows at GoDaddy.
2. Make empty storage, and put the ids it prints in `wrangler.jsonc`. Don't run the
   migrations: the backup brings the tables.

   ```
   npx wrangler d1 create vayu-messaging-db
   npx wrangler d1 create ateliersupport-platform-production
   npx wrangler kv namespace create VAYU_KV
   npx wrangler r2 bucket create vayu-r2-bucket
   ```
3. Save each secret from 5.6 with `npx wrangler secret put <NAME>`, the three
   `BACKUP_` ones included. The first one asks to create the Worker: yes.
4. In the backup bucket open `data/` and pick the newest night that has a
   `manifest.json`. After a break-in, pick a night from before it.
5. **Before the first deploy**, add that night to `vars` in `wrangler.jsonc`, as in
   `"RESTORE_FROM": "2026-12-29T2035"`. Then `npm run deploy:api`.
6. `npx wrangler tail vayu-webapp` shows progress every 10 minutes, until
   `restore …: finished`. Each database is counted against the backup. After a
   `restore failed` line it tries again, from where it stopped. Visitors see
   "We are restoring the app".
7. Take `RESTORE_FROM` out, then:

   ```
   npx wrangler d1 migrations apply PLATFORM_DB --remote
   npm run deploy:api
   npm run build
   npm run deploy:sites
   ```
8. Set up email sending for the domain again ([EMAIL.md](EMAIL.md)). In the control
   centre look at System health, then sign in to a shop and open a photo and a chat.
9. Tell everyone: they have to sign in again, and may have to redo the last day.

## 3. Someone got in

**Write down the time you noticed.** CERT-In must be told within 6 hours of it.

**Stop it.**

| What | How |
|---|---|
| One person's account | Control centre → Accounts → the person → **Disable** |
| One shop | Control centre → Organizations → the shop → **Suspend** |
| The whole app, control centre included | Cloudflare → ateliersupport.com → Security rules → Create rule → Custom rules: Hostname contains `ateliersupport.com`, action **Block**. Delete the rule to open again |
| Your Cloudflare, GitHub or Google account | New password, sign out every other session, remove members and API tokens you don't know |
| A key that leaked | Get a new one where it came from, then `npx wrangler secret put <NAME>`. Not for the two below |

- `BETTER_AUTH_SECRET`: **never overwrite it.** That locks out everyone with two-step
  sign-in, you included. Leave it, and add a second secret, `BETTER_AUTH_SECRETS`,
  with the value `1:<new secret>` (`openssl rand -base64 32` makes one). Everyone is
  signed out and can sign in again. If the database may have leaked too, have people
  turn two-step sign-in off and on again.
- `PAYMENT_SECRETS_KEY`: follow "Rotating" in
  [PAYMENT_SECURITY.md](PAYMENT_SECURITY.md), and have shops replace their Razorpay keys.

**Keep the evidence, the same day.** Save the control centre's Audit log, Cloudflare's
logs for `vayu-webapp` (gone after 7 days) and GitHub's security log. Delete nothing.

**Tell people.**

- **CERT-In, within 6 hours:** incident@cert-in.org.in or 1800-11-4949,
  [form](https://www.cert-in.org.in/PDF/certinirform.pdf). For break-ins, leaked
  data, attacks that take the app down, malware, fake copies of the app. Send what
  you know by then; the rest can follow.
- **Money taken:** your bank and 1930 straight away, and Razorpay.
- **The shops it touched:** what happened, what of theirs was involved, what to do.
- **From 13 May 2027** (Digital Personal Data Protection Rules): also the Data
  Protection Board and every person affected, without delay, with full details to the
  Board within 72 hours.

This is not legal advice: call your lawyer the same day.

**Then** find how they got in, close it, put back what was changed (1 or 2), open
again, and write down what happened and what you changed.

## 4. Lost phone

They can use a backup code instead of the app's code. Without one:

- **Someone in a shop:** call them on a number you already had. If it is really them,
  control centre → Accounts → the person → **Turn off two-factor**. They sign in with
  their password and set it up again.
- **You, with no other owner to ask:** Cloudflare → D1 →
  `ateliersupport-platform-production` → Console, one line at a time, with your address:

  ```sql
  DELETE FROM twoFactor WHERE userId = (SELECT id FROM user WHERE email = 'you@example.com');
  UPDATE user SET twoFactorEnabled = 0 WHERE email = 'you@example.com';
  ```

## 5. Set up the backup, once

1. Make a second Cloudflare account, with another email address and its own two-step
   sign-in. Don't make it a member of the first. Turn on R2 there: it asks for a card;
   the first 10 GB a month are free, then about $0.015 per GB.
2. R2 → Create bucket, for example `atelier-backup`. In its Settings:
   - Bucket lock rules: prefix `data/` for 30 days, and prefix `files/` indefinitely.
     Now nobody who gets into the app can delete or change the copies.
   - Object lifecycle rules: prefix `data/`, delete after 35 days.
3. R2 → Overview → Manage API tokens → Create Account API token → **Object Read &
   Write**, for this bucket only. Copy both keys; the secret is shown once.
4. In this repository's folder:

   ```
   npx wrangler secret put BACKUP_URL          # https://<second account's id>.r2.cloudflarestorage.com/atelier-backup
   npx wrangler secret put BACKUP_KEY_ID       # Access Key ID
   npx wrangler secret put BACKUP_KEY_SECRET   # Secret Access Key
   ```
5. The next morning, control centre → System health → "Nightly backup" is green. If no
   backup finishes for 48 hours, the address under Notifications gets an email.
6. Save the secrets in a password manager. They are not in the backup, and Cloudflare
   never shows a saved secret again.

   | Secret | Without it, after a restore |
   |---|---|
   | `BETTER_AUTH_SECRET` (and `BETTER_AUTH_SECRETS`) | Nobody with two-step sign-in can sign in |
   | `PAYMENT_SECRETS_KEY` (and `PAYMENT_SECRETS_KEYS`) | Saved Razorpay and WhatsApp keys can't be read: every shop types them again |
   | `REALTIME_SECRET` | Make a new one: `openssl rand -hex 32` |
   | `RAZORPAY_…`, `GOOGLE_…`, `TURNSTILE_SECRET_KEY`, `MEETING_AI_KEY`, `CALENDARIFIC_API_KEY`, `BACKUP_…` | Get new ones where they came from |

   If nobody wrote the first two down, replace them now, the way section 3 says, while
   the old ones still work. Then turn your own two-factor off and on again.
7. Tell CERT-In who to contact: name, designation, organisation, office address, email,
   mobile and office phone, to info@cert-in.org.in.

**What is kept.** The nightly copies for 35 days; uploaded files until someone removes
them. Not in the backup: who is signed in, logs, secrets. When someone has the right to
be erased, delete their data in the app; the nightly copies drop it within 35 days.
Their files stay under `files/`: delete the `files/` lock rule, delete the files, and add
the rule again.

**Known gap.** CERT-In asks for 180 days of logs. The audit log keeps a year, but
Cloudflare's request logs only 7 days.

## 6. Rehearse, twice a year

On your own computer, into an empty folder. Nothing live is touched.

1. Put the three `BACKUP_` values in `frontend/.dev.vars` (git ignores it).
2. In `frontend/`:

   ```
   npx wrangler dev -c wrangler.json --local --persist-to C:\restore-test --test-scheduled --var RESTORE_FROM:<night>
   ```
3. Open `http://localhost:8787/__scheduled?cron=*/10+*+*+*+*`, and again after each
   "parts done" line, until the window says `finished`.
4. Write it down here, and delete the folder: it holds customers' data.

| Date | Night | Result |
|---|---|---|
| 2026-12-29 | test data, not a real night | Worked (`frontend/tests/backup.integration.test.mjs`) |
