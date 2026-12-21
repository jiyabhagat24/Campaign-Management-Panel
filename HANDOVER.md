# Campaign Panel: Team Handover

_Written 21 Dec 2026, from the code in `D:\the bored monkey\campaign-management-panel` and the project's working notes. Anything marked **(inferred)** was not checked directly and should be confirmed before you rely on it._

**Who this is for:** team leads who use the panel every day, and whoever picks up development next. Sections 1 to 5 are for everyone. Sections 6 to 11 are mostly for the developer.

---

## Quick facts

| | |
|---|---|
| Live site | https://campaign-management-panel-beryl.vercel.app |
| Code | GitHub `jiyabhagat24/Campaign-Management-Panel`, branch `main` |
| Local copy | `D:\the bored monkey\campaign-management-panel` |
| Hosting | Vercel, region `bom1` (Mumbai). A push to `main` deploys automatically. |
| Database | Supabase Postgres. **The laptop and the live site use the same database.** |
| Workflow spec (source of truth) | [Panel_Workflow_Spec_v1](https://docs.google.com/spreadsheets/d/1eeIksXmLaMeE0ffkjSdT9pxeuh4G6jfDnSjo5B8YhtM) |
| Historical data sheet | [Campaign Panel Historical](https://docs.google.com/spreadsheets/d/1OS4poJnQLlWRToXZBQu0E1v9xyl9_S7VGrQFfUy36mw) (owned by Jiya's Google account) |
| Super admin | Jiya Bhagat's login, hard-coded by user id in `src/lib/rbac.ts` (`SUPERADMIN_USER_IDS`). It bypasses every role gate. |

---

## 1. What the panel is

One place for the whole influencer campaign lifecycle, replacing the old Google Sheets plus WhatsApp way of working:

**Brief → Shortlist → Client Review → Negotiate → Onboard → Product → Script → Content → Go Live → Track → Report**

Alongside that it has creator discovery (the scouting queue and the All Creators database), finance (creator payouts, client invoices, month lock), team performance pages and an in-app notification feed.

Campaign status follows the spec's state machine: **Draft → Assigned → Active → On Hold → Closed** (plus Cancelled). A campaign moves Draft → Assigned on its own once it has a Campaign Manager and at least one IR Executive on its team.

---

## 2. Who uses it (roles)

Staff sign in with their **@theboredmonkey.com Google account**. A Google account alone is not enough: the person must also exist as a User in the panel (added on the Team page by a CXO). Clients sign in with **email and password** and only see campaigns they've been given access to.

| Role | Sees | Main things they do |
|---|---|---|
| **CXO** | Every campaign (org-wide) | Read-only leadership view. Writes the **month lock**. Adds/edits staff logins (Team page). Can delete campaigns. |
| **AI** (Jiya, Sai, Haji Karim) | Same as CXO (the login is treated as CXO) | CXO view, plus the IR team's shortlist rights, plus can approve/reject a pending locked final-cost change (not their own). Can have a reporting manager. |
| **Brand Solutions (BS)** | Only campaigns they're on | Creates campaigns, owns client intake (Clients page, Client Cash), works briefs, approves a Campaign Manager's request to reopen a locked cost (the "second person" check). |
| **Campaign Manager (CM)** | Only campaigns they're on | Vets and prices creators (sets quoted/final cost; only CMs can), assigns creator POCs, releases deliverables, closes execution, drop/hold/resume creators mid-campaign, adds client logins and grants access on their own campaigns, adds/removes IR Executives on their campaign team. |
| **IR Manager (IRM)** | Every campaign (org-wide) | Team assignment and reporting lines, assigns POCs, owns escalations, watches the pricing backlog. |
| **IR Executive (IRE)** | Only campaigns they're on; on the shortlist, only their own rows plus their interns' rows | Adds creators to the shortlist, works onboarded creators they are POC for (product, script, content, live links). |
| **IR Intern** | Only their own rows / creators they're POC for | Same work as IRE on their rows. **Never sees cost or margin** (spec gate G3). |
| **Finance** (Akash Pal) | Every campaign (org-wide) | Receivables, payables, payout validation, financial sign-off before closure. |
| **Business Development (BD)** (4 people) | Briefs only, no cost | Posts briefs and picks the Brand Solutions person who handles each one; chats with BS on the brief. |
| **Client** | Only campaigns they have access to | Likes / negotiates / rejects shortlisted creators, onboards creators (only the client or super admin can onboard), approves scripts and content, sees published reports and their own invoices. Never sees internal cost, rejection reasons, creator contact details or the team activity trail. |

Notes:
- Finance and BD logins are **beyond the spec** (the spec has 7 logins). The decision to keep them was deliberate.
- Naveen (IR Manager) and Akash (Finance) are meant to be added automatically to every new campaign, keeping their own roles.
- Internal cost is hidden from clients in the server code (`serializeCreatorForClient` in `rbac.ts`), not just hidden on screen. Keep it that way for anything new.
- The exact rules live in `src/lib/rbac.ts` (one small function per permission) and the role list in `src/lib/constants.ts`.

**Team by name** (from the team, Nov 2026): IR team: Vrushti Upadhyay, Bini Aji, Pavani Dantala, Priyanka Naidu, Abhishek Malghe, Rajdeep More. Campaign Managers: Disha Dharod, Prapti Khanna, Khushi Dusa. Brand Solutions: Adarsh Jadhav, Abhishek Bhat, Divya Yadavar.

---

## 3. Workflow and the spec sheet

The [workflow spec sheet](https://docs.google.com/spreadsheets/d/1eeIksXmLaMeE0ffkjSdT9pxeuh4G6jfDnSjo5B8YhtM) is the source of truth. Read **all** of its tabs before changing who-can-do-what: Read Me, End to End Workflow (33 steps), Role Actions, Page Permissions, Field Ownership, State Machine, Notifications, Gates and Rules (G1 to G14).

Key rules from it that the code follows:
- A creator only reaches the client once a CM has published a quoted cost and it isn't rejected (G1).
- Formats (YouTube long form, Shorts, Instagram Reels) are never merged in reporting. CPV is built from the quoted cost of live deliverables.
- Finance figures are provisional until the month is locked (G12).
- Only IR Manager and CXO (and here Finance) are unscoped; everyone else sees only campaigns they're on (G13).

Known gaps against the spec (checked 19 Nov 2026, **may have changed since**): no 12% margin floor enforcement (G11), the 3-round negotiation cap (G10) isn't wired, rejections don't ask for a reason, and Instagram live metrics have no automatic source.

---

## 4. Main pages

The sidebar is grouped. **Team, Pricing Queue, Overview and Invoices are hidden from the sidebar for every role on purpose**; the pages that still exist work by URL.

| Group | Page | What it's for |
|---|---|---|
| Home | Dashboard, Leadership Home, IR Manager Home, My Home | Role-specific homes. Leadership = CXO; My Home = CM, BS, Finance, BD, IRE. |
| Campaigns & creators | Campaigns (`/campaigns`, `/campaigns/[id]`) | Directory and the campaign workspace: brief, team, shortlist, onboarded creators, deliverables, finance and invoicing, report. |
| | Creator Board | Compact board of creators across campaigns. |
| | All Creators (`/all-creators`) | Search the TBM creator database and add picks to a campaign shortlist. See section 5. |
| | Pipeline, Reporting | Stage pipeline across campaigns; cross-campaign reporting. |
| | Briefs & Strategy (`/briefs`) | BD posts a brief and picks a BS assignee; My/Team briefs tabs; BD↔BS chat. |
| | Campaign Gates | Gate checks per campaign (internal only). |
| Follow-ups | My Actions, Activity, Escalations, Action Tracker | Personal to-dos, notifications, escalations owned by the IR Manager. |
| Team & performance | Time Analytics, Team & Turnaround, Team Feedback | Stage timings, reporting lines, a staff-only feedback board. |
| Money | Money & Exposure, Finance Ledger, Client Cash | Payables, receivables, exposure. |
| Admin | Clients, Month Lock | Client logins and campaign access; month lock (CXO). |

Other routes that exist: `/creators` (scouting queue), `/my-creators`, `/my-invoices` and `/client-home` (client views), `/team`, `/pricing-queue`, `/files`, `/reports`, `/communications`.

**Look and feel rule:** every page follows the "Creator records" style (big bold title ending in a full stop, muted subtitle, white cards, small uppercase table headers, plain-text statuses). Helpers are in `SandboxUi.tsx`.

**Live updates:** open tabs refresh themselves. `AutoRefresh` polls `/api/heartbeat` every 5 seconds and reloads data only when the database has changed. Supabase Realtime was considered and rejected because the panel uses NextAuth, not Supabase auth.

---

## 5. All Creators and the TBM creator API

- Page: `/all-creators` (any internal login). Lets you search and filter the shared TBM creator database (`tbmoutreach.tech`), open a creator's detail, add one creator, batch-import handles, edit, export, and add selected creators to a campaign shortlist (CXO/AI included).
- The browser never talks to the TBM API directly. Everything goes through the server proxy `src/app/api/creators/[[...path]]/route.ts`, which adds the API key from the server environment, plus `X-Source-App: campaign_panel` and, on writes, `X-Actor-Email` (the signed-in user's email).
- Env vars: `TBM_CREATOR_API_URL`, `TBM_CREATOR_API_KEY`. They live only in `.env` on the laptop and in Vercel's environment settings.
- Creators hand-shortlisted from Instagram are also saved back to the TBM creator database.
- Adding a creator from All Creators (or the search on a campaign's shortlist) copies name, handle, profile link, city, category, language, the three insight columns (Audience Size = followers, Median Views, Median ER%), and WhatsApp/email (into the Shortlist's Phone/Email). This is done in `addTbmCreatorToShortlist` in `src/components/campaign/TbmCreatorSearch.tsx`. The API's field names for avg views and engagement % were never confirmed, so several spellings are tried **(inferred)**. Added 21 Dec 2026, uncommitted when this doc was written.

**Batch import fix:** on 21 Dec the batch import was fixed (handles cleaned from URLs and `@`, de-duplicated, the reply is read for added/merged/failed, and it falls back to adding one by one if `/batch` is refused). That change is in commit `50d0feb` ("prod changes", 21 Dec, 15:48 IST), and the local `main` matched `origin/main` when last fetched, so it **appears to be pushed and live (inferred)**. It has **not been tested against the live API**, because the `/batch` request and reply shape were never confirmed with whoever runs the TBM API.

---

## 6. Cron jobs and integrations

All scheduled routes are protected by `CRON_SECRET` (as `?secret=` or the `x-cron-secret` header). `vercel.json` has **no cron schedule**, so something outside calls them: n8n, cron-job.org or similar. **Which scheduler is actually set up, and for which routes, was not verified (inferred).** Check the n8n workspace first.

| Route (`/api/cron/...`) | Does | Run |
|---|---|---|
| `refresh-youtube-metrics` | Pulls views/likes/comments for live YouTube deliverables | Daily |
| `refresh-creator-stats` | Refreshes subscribers / median views / ER% for shortlisted and onboarded creators | Daily |
| `sync-instagram-sheet` | Pulls the extension's Google Sheet into the Instagram cache, then refreshes creators from it | Daily |
| `sla-notifications` | 48h-dormant creators, go-live deadlines, pricing stuck 48h+, unclaimed escalations, 7-day client chase | Daily |
| `discover-youtube-creators` | Searches YouTube for each active campaign's brief and adds to the scouting queue | Once a day at most (quota: 100 units per search) |
| `dedupe-scouted-creators`, `backfill-scouted-handle-lower`, `backfill-youtube-stats` | One-time clean-ups | Already run once; safe to re-run |

Other integrations:
- **YouTube Data API v3**: auto-fill on Add Influencer and the metrics refresh. See `SETUP_YOUTUBE.md`.
- **Instagram**: Graph API Business Discovery for profile auto-fill (`SETUP_INSTAGRAM.md`), plus a browser extension that captures profiles you browse and posts them to `/api/extension/instagram-profile` (`EXTENSION_INTEGRATION.md`). There is **no automatic source for Instagram post metrics**; those are entered by hand or sent by n8n.
- **Google Sheets sync**: the extension's sheet → panel (`SETUP_GOOGLE_SHEETS_SYNC.md`), using a Google service account.
- **n8n**: `POST /api/n8n/deliverable-metrics` takes `{ deliverables: [{ id, views, likes, comments, shares? }] }` from an n8n "refresh stats" workflow and records view snapshots.
- **Email**: SMTP via `src/lib/mailer.ts`; sent after the response so pages stay fast.

---

## 7. Deploying and running locally

1. Make changes on the laptop in `D:\the bored monkey\campaign-management-panel`.
2. Commit and push to `main`. Vercel builds and deploys on its own.
3. Local dev: `npm install`, then `npm run dev` (http://localhost:3000). Tests: `npm test` (files in `tests/`).

**Be careful:** because the laptop and the live site share one Supabase database, anything you do locally (a test login, a test campaign, a script) changes live data. There is no separate staging database.

- Schema changes: edit `prisma/schema.prisma`, then `npx prisma db push`. This writes to the live database, so only additive changes, and only after checking. As of 18 Nov two indexes were waiting for a `db push` (ActivityLog and Notification); **whether that was run is not verified.**
- The tech stack: Next.js 16 (App Router, server actions in `src/lib/actions.ts`, ~180 KB, most of the workflow logic), React 19, Prisma 5, NextAuth 4, Tailwind 3, Recharts. `AGENTS.md` warns this Next.js version differs from older docs; read `node_modules/next/dist/docs/` before writing Next.js code.
- A full type check on this folder takes several minutes; checking only changed files with a small tsconfig is faster.

---

## 8. Data import scripts and the 21 Dec sheet sync

All scripts are in `scripts/import-history/` on the laptop and run with Node from the panel folder (they need the Windows Prisma client, so run them on the laptop).

| When | What | Undo |
|---|---|---|
| 27 Nov 2026 | `import-history.cjs --apply`: 22 closed historical campaigns created (C005, C009, C013, C014, C019 skipped, already in the panel). | `--rollback` with `import-log.json` |
| 18 Dec 2026 | `import-invoices.cjs`: 22 client invoices. | `invoices-log.json` |
| 21 Dec 2026 | `sync-sheet.cjs <csvDir> --apply` against the CSV snapshot in `sheet-2026-12-21/`: 261 changes (51 creators added, 140 creators and 53 deliverables had blanks filled, 3 briefs, 4 language rows, 1 team member). Rules: add missing data and fill blanks only; never overwrite a panel value. | `node scripts/import-history/sync-sheet.cjs --rollback` (uses `sync-log.json`). The first run's log is `sync-log-2026-12-21-run1.json`. |
| 21 Dec 2026 | 14 live links filled from the sheet's link chips. | In `sync-log.json` |
| 21 Dec 2026 | Stale creator copies on SOV July / Sept / AT Ceiling fan BBD set to Dropped. | `drop-stale-2026-12-21.json` |
| 21 Dec 2026 | 10 stray creators deleted from **closed** campaigns (not on that campaign's sheet Shortlist). Active campaigns were left alone. | Backup: `deleted-strays-2026-12-21.json` |
| 21 Dec 2026 | NeoSapien (3 Nov) and (11 Nov 2026) campaigns deleted at the user's request. Invoice PI # 158 now sits under NeoSapien (Sep 2026). | Backup: `deleted-neosapien-nov-2026-12-21.json` |

Full report: `sync-report-2026-12-21.md` (in the project's `data-import` folder). Usage: dry run first (`node scripts/import-history/sync-sheet.cjs <csvDir>` writes `sync-plan.md` and `sync-ops.json`), read the plan, then `--apply`.

**Rule for the historical sheet:** the team has filled it from row 5 down; never overwrite those rows. Tabs are locked: Creator Payouts is IR-only, Client Invoices is Finance-only, grey "(auto)" columns are formulas.

---

## 9. House rules

1. **Never change existing features. Only add what's missing.**
2. New components follow the sandbox layout/design but use the panel's existing colour palette, and match the Creator records look.
3. Who can do what comes from the spec sheet. Don't widen a role's powers on loose wording; confirm first. (CMs were once given extra powers "for now", and that was switched off on 27 Nov. The flags `CM_FULL_CAMPAIGN_ACCESS` and `CM_CAN_CREATE_CAMPAIGNS` in `rbac.ts` are both `false`.)
4. Treat every database write as a live write. Dry-run imports, keep an undo log or a backup file, and get a person's OK before applying.
5. Never put secrets in code, docs, chat or memory.

---

## 10. Open items

| Item | Detail |
|---|---|
| All Creators totals don't match | The API's facets total is **4,380** but its search total is **8,895**. Not explained yet; needs the TBM API owner. |
| Batch import not proven live | Fix is committed (see section 5), but the `/batch` shape was never confirmed with the TBM API. Try a small batch and check the result. |
| Sheet fixes needed (from the 21 Dec sync) | "Review Mart" has no campaign code. Final cost looks like a typo for C001 Prashant Rajput (₹3,00,000 vs quote ₹35,000) and C019 itlumilikhita (₹2,500 vs internal ₹15,000); neither was written. C001 BornCreator has two payout rows (₹4,15,000 and ₹50,000; the first was used). C016 JayarajGNath payout has no matching Shortlist row. |
| Invoice PI # 115 covers two campaigns | The sheet row says "Campaign Code C002 + C003" (Atomberg JAS IG and Atomberg JAS YT), ₹27,49,780, fully received. A panel invoice can belong to only one campaign, so it was imported whole under C002, with the two codes in its remark. C002's invoiced and received totals include C003's share, and C003 shows no invoice. A fix is ready but **not applied**: `scripts/import-history/link-shared-invoice.cjs` adds a ₹0 reference row for PI # 115 on C003 so it shows there without double counting (dry run checked 21 Dec: totals stay 22 invoices, ₹2,58,89,976 invoiced, ₹2,50,82,816 received). Run it with `--apply` after a person OKs it; undo with `--rollback`. |
| Onboarding rows with no Shortlist match | C018 TeluguTech Tuts; C005 Budget Gadget Tamil; C006 Techie Feed Tamil; C007 Tamil Today Tech; C008 LoudOliTech, GTlab1; C016 Urban Rasoi, ElectronicsVala; C019 Ankur Gulati, Bhavesh_Rai, Techie Feed Tamil; C014 clearbuy1, Solar Claps, V4VIDEOS, Techie Feed Tamil, BeforePurchasing, GadgetOneMalyalam, telugutechtv. Add them to the Shortlist tab and re-run the sync, or leave them out. |
| Not filled in the sheet | C015 Thinketh deliverables; payouts with no amount for 6 creators (C020 ×3, C014, C006, C005). |
| POCs with no login | Samiksha (10 creators), Aalya (2), Ritesh (2) are POCs in the sheet but have no panel login, so those creators have no POC. |
| Panel vs sheet disagreements | 26 fields where the panel was kept (mostly campaigns the CMs created directly). Listed in the sync report. |
| Spec gaps | See section 3. |
| Stray temp files in the repo | `scripts_tmp_add_jiya.ts`, `scripts/_tmp_poc_check.cjs`, `tsconfig.check.tmp.json`. Probably safe to remove **(inferred)**. |

---

## 11. Where credentials live

Values live **only** in `.env` on the laptop and in Vercel → Project → Settings → Environment Variables. They are not in Git. Ask whoever owns the Vercel and Supabase accounts for access.

| Env var | For |
|---|---|
| `DATABASE_URL`, `DIRECT_URL` | Supabase Postgres (pooled and direct) |
| `NEXTAUTH_SECRET`, `NEXTAUTH_URL` | Sign-in sessions |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Staff Google sign-in |
| `TBM_CREATOR_API_URL`, `TBM_CREATOR_API_KEY` | All Creators / TBM creator API |
| `YOUTUBE_API_KEY` | YouTube Data API |
| `INSTAGRAM_ACCESS_TOKEN`, `INSTAGRAM_BUSINESS_ACCOUNT_ID`, `INSTAGRAM_PROVIDER_API_KEY` | Instagram auto-fill (the last one is in `.env` but not used in code) |
| `EXTENSION_API_KEY` | Browser extension → panel |
| `GOOGLE_SHEETS_ID`, `GOOGLE_SHEETS_RANGE`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | Extension sheet sync |
| `CRON_SECRET` | Cron routes and the n8n endpoint |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Email |
| `IMPORT_CREATED_BY_EMAIL` | Import scripts (which user the imported records are created as) |

Accounts to hand over (owners **not verified**): the GitHub repo (`jiyabhagat24`), the Vercel project, the Supabase project, the Google Cloud project (OAuth client, YouTube key, service account), the Meta/Instagram app, the n8n workspace, and the TBM creator API key. Commits are made as "TBM STUDIO".
