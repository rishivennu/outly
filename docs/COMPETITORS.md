# Competitor research — Buffer, Metricool, Later, Hootsuite

Backing notes for `lib/marketing/comparison.ts`, which drives the comparison table on the landing page.

**Compiled:** 2026-10-10
**Method:** `web_search` (public) to locate each company's own pages, then `web_fetch` of the
official pricing / feature pages listed below. Only first-party pages were used for cells.
Third-party reviews and roundups were read for orientation and are **not** cited as evidence.

## Rules applied to every cell

| Value | Means |
|---|---|
| `yes` | Stated on the competitor's own page. |
| `partial` | Available, but gated behind an add-on, a higher tier, or a metered credit allowance. |
| `no` | The competitor's own page shows it is not offered (e.g. a platform absent from their supported list). |
| `unknown` | Not confirmable from their public pages. **Not** evidence of absence. |

No row is marked exclusive to Outlly. Where we could not verify a competitor's behaviour —
notably per-destination publish status and single-destination retry — the cell is `unknown`
for all four, not `no`.

Rows where Outlly is honestly behind are included on purpose: networks beyond Reels / Shorts / X
(`no`), analytics (`partial`), unified inbox (`partial`: comments, and direct messages for Instagram only), team approval
workflows (`partial`), and, since 2026-12-03, all three in one plan (`partial`).

Outlly's own column is read against the live plans, not from memory. On 2026-12-03 the free plan
read "Any 3 platforms (X is on paid plans)" (`xPostLimit: -1` in `lib/billing/pricing-preset.ts`),
every paid plan carried a monthly limit on X posts, every plan carried a monthly AI allowance, and
team seats were listed on the two higher plans. The rule in the table above is applied to Outlly
exactly as to the others: kept to a higher tier, or metered, is `partial`. So "Publishes to X" and
"All three in one plan" are `partial`, "AI caption and copy drafting" is `partial` (metered, like
Later's credits), and the free plan note says Reels and Shorts. Plans are edited in the admin;
re-read these when they change.

---

## Buffer

Sources fetched 2026-10-10:
- <https://buffer.com/pricing>
- <https://buffer.com/ai-assistant>

Evidence used:
- **Plans:** Free (3 channels, 10 scheduled posts per channel, 30-day Insights history, AI Assistant
  included), Essentials $5/channel/month, Team $10/channel/month. Pricing page states pricing was
  last updated November 2025. Per-channel billing with volume discounts above 10 channels.
- **Supported-channel table** lists *Automatic Publishing* for Instagram business and creator
  accounts, `YouTube (Shorts)`, and X/Twitter free and premium profiles. Instagram personal
  profiles are notification-publishing only.
- **AI Assistant** is on every plan with "unlimited credits"; the AI Assistant page describes
  "smart repurposing — turn a single post into multiple formats and styles tailored to each social
  media platform" and content tailoring per channel. This is what supports the `yes` on
  per-platform variants.
- **Calendar:** "Visual content calendar" included on all plans.
- **Media library:** not listed. The pricing page documents imports from Google Drive/Photos,
  Dropbox, OneDrive, Canva and Unsplash, plus an Ideas store with tags and board view — hence
  `partial`, not `yes` or `no`.
- **Community inbox** with AI replies on all plans; approval workflows on the Team plan only.
- Other networks listed: Facebook pages and groups, LinkedIn pages and profiles, TikTok business,
  Pinterest, Threads, Bluesky, Mastodon, Google Business Profile.

## Metricool

Sources fetched 2026-10-10:
- <https://metricool.com/pricing/> (the pricing page is heavily client-rendered; the plan-limit
  wording quoted below was surfaced by `web_search` from that same URL)
- <https://metricool.com/analyze-youtube-with-metricool/>

Evidence used:
- **Free plan:** "Manage all your brands' social networks (except LinkedIn and Twitter)", limited
  scheduled posts per month, 30 days of analytics, AI social media assistant included. This is
  what supports `partial` on X: X is reachable, but via the paid **X add-on** ("Access to the X
  add-on" is listed as a paid-plan line).
- **YouTube:** their YouTube page states you can "analyze your channel, schedule Shorts and videos".
- **Per-platform variants:** planner step 3 on the same page — "Repurpose content across all
  platforms: publish the same video optimized for Shorts, Reels and TikTok in one click".
- **AI:** "Get AI-powered content ideas when creativity takes a break" (planner step 4) and the
  AI social media assistant in the plan list.
- **Analytics / reporting:** the core of the product, including automated reports and competitor
  benchmarking, available on the free plan.
- **Inbox:** "All your messages and comments, neatly in one place" (home page).
- **Media library / approvals:** not described on the pages checked → `unknown`.
- Other networks named across their pages: LinkedIn, Facebook, TikTok, Pinterest, Threads,
  Bluesky, Google Business Profile.

## Later

Source fetched 2026-10-10:
- <https://later.com/pricing/>

Evidence used:
- **Supported platforms, verbatim:** "Later supports Instagram, Facebook, TikTok, Threads, YouTube,
  Pinterest, LinkedIn and Snapchat." **X is not in that list**, which is the only `no` in the
  table drawn from an explicit platform list rather than an absence of evidence.
- **Scheduling row** names Instagram posts/Stories/Reels, Facebook posts and Reels, TikTok, Threads,
  Pinterest Pins, **YouTube Shorts**, LinkedIn, Snapchat Spotlight and Stories.
- **Plans:** Starter / Growth / Scale. No free tier is offered on the pricing page → `no`.
- **AI:** "AI credits are used to power Later's AI features: Ideas and Caption Writer. 1 credit
  generates 3 ideas or 1 caption." 5 credits/month on Starter, 50 on Growth, 100 on Scale → `partial`.
- **Media library:** "Upload and store unlimited photos and videos in your Media Library. Maximum
  file sizes 20MB/photo & 512MB/video" → `yes`.
- **Calendar:** drag-and-drop visual calendar across all platforms, all plans.
- **Analytics:** per-platform insights on all plans, but cross-profile "Custom Analytics" with
  filters and shareable reports is Scale-only → `partial`.
- **Collaboration:** submit-and-approve plus external reviewer links on Growth and Scale → `partial`.
- **Per-platform text variants:** the page documents scheduling one post to multiple profiles and
  saving captions, but not per-profile text variants → `unknown`.
- **Link in Bio (re-read 2026-12-03):** the pricing page lists a Link in Bio page on all three plans
  ("Add unlimited buttons to your Link in Bio page that link to anywhere on the web", plus linked
  posts, email forms and page analytics). It is not a row in the table; the /compare page for Later
  names it as a reason to choose Later, and Outlly has no such page.
- **Conversations (re-read 2026-12-03):** "Manage and reply to your Instagram DMs, comments, and
  post mentions", Facebook DMs and comments, and TikTok comments, on Growth and Scale.

## Hootsuite

Sources fetched 2026-10-10:
- <https://www.hootsuite.com/plans>
- <https://www.hootsuite.com/platform/integrations>
- <https://www.hootsuite.com/platform/publish>

Evidence used:
- **Plans:** Standard (10 social accounts), Professional (unlimited accounts), Advanced (approvals
  and team collaboration), Enterprise (custom). Per-user-seat pricing; the FAQ states paid plans
  start at $99 Standard, $199 Professional, up to $399 Advanced. 14-day trial, no credit card,
  **no free tier** → `no` on free plan.
- **Supported networks, verbatim:** "We support Facebook, Instagram, X (Twitter), LinkedIn, TikTok,
  YouTube, Threads, WhatsApp, and Pinterest."
- **Instagram:** "create, schedule, and post Instagram feed posts, carousels, and Reels"; a
  Business account is required for certain features.
- **X:** "You can use Hootsuite to post and schedule Tweets."
- **YouTube:** videos and Shorts can be published or scheduled to a channel (their help centre
  article `publish-yt`, linked from the integrations page; the help centre itself returned 401 to
  our fetch, so the claim rests on the integrations and YouTube product pages).
- **AI:** plans page — "Generate posts and images with AI" on every plan, under the "Wisdom" brand.
- **Approvals:** "Review and approve content with your team" starts on Advanced → `partial`.
- **Inbox:** "Respond to messages from one inbox" on every plan.
- **Media library / per-network text variants:** not described on the pages checked → `unknown`.

---

## Known gaps in this research

1. `help.hootsuite.com` and `help.metricool.com` both refused our fetches (401 / blocked), so
   help-centre detail was not used as evidence. Anything only documented there is `unknown`.
2. The Metricool pricing page is client-rendered; plan-limit wording came from a search index of
   that same URL rather than the fetched HTML. Re-verify in a browser before quoting prices.
3. Prices move. Buffer's page says its pricing last changed in November 2025; Metricool had a
   price change in 2026 per third-party trackers. The comparison table deliberately contains **no
   competitor prices** for this reason — only capability rows.
4. Per-destination retry semantics are genuinely hard to verify from marketing pages. If this
   becomes a load-bearing claim, it needs hands-on accounts, not more reading.

## Re-verification

When updating, change `lastVerified` per competitor in `lib/marketing/comparison.ts` and update
this file in the same commit. The landing page prints the date from that file, so a stale table
advertises its own staleness.

## Re-check 2026-12-03 (R1358, before the /compare pages)

Every competitor cell in `lib/marketing/comparison.ts` was re-read against the company's own pages on 2026-12-03
(pricing pages for all four, plus buffer.com/publish, buffer.com/ai-assistant, metricool.com/analyze-youtube-with-metricool/,
metricool.com/social-media-planner/, hootsuite.com/platform/publish, hootsuite.com/platform/integrations and
help.hootsuite.com/articles/en_US/Knowledge/publish-yt). Quotes are verbatim from those pages on that day.

Cells that changed:

| Competitor | Row | Was | Now | Quote | Page |
|---|---|---|---|---|---|
| Buffer | Analytics included | yes, "unlimited on paid" | yes, 2-year history on paid | "Free 30-day history / Essentials 2-year history / Team 2-year history" | buffer.com/pricing |
| Buffer | Unified inbox | yes, "AI replies on every plan" | yes, AI replies capped on Free | "AI replies: Free 5 suggestions per week, Essentials Unlimited" | buffer.com/pricing |
| Metricool | Reusable media library | unknown | yes | "Post library", "Image and Video Bank" | metricool.com/pricing/ |
| Metricool | Team approval workflows | unknown | partial | Advanced plan: "Team and client management, Role management, Post approval system" | metricool.com/pricing/ |
| Hootsuite | Per-platform variants | unknown | yes | "Schedule a post to multiple networks or customize your post for each network." | hootsuite.com/plans |
| Hootsuite | Reusable media library | unknown | yes | "Asset and content library: ... storing approved post templates and images within Hootsuite" | hootsuite.com/plans |

Notes reworded because the old wording is no longer on the page (value unchanged):

- Buffer, YouTube Shorts and X: the "supported-channel table" and "free and premium profiles" wording is gone. The page says "Buffer publishes to 12 channels: ... YouTube Shorts ..." and "You can schedule X (Twitter) threads directly in Buffer" (buffer.com/publish).
- Buffer, per-platform variants: "editable per channel" is not on the page; "tailored to each social media platform" is (buffer.com/ai-assistant).
- Metricool, X: the free plan line reads "Manage all your brands' social networks (except LinkedIn and Twitter)"; Starter has "Access to the X add-on".
- Metricool, free plan: the pricing page says "Schedule up to 20 posts per month" and the planner page says "up to 50 pieces of content per month for free". The two disagree, so the note quotes no number.
- Metricool, inbox: only the product name "Inbox" could be read; the note says so.
- Hootsuite, YouTube Shorts: not named on the plans, publishing or integrations pages. Confirmed in the help centre: "You can publish or schedule videos, shorts, and posts to your YouTube channels from Hootsuite" (article updated 2026-11-26).
- Hootsuite, analytics: "Select report templates" and "Post performance reports" are included on every plan; "Customizable reports and templates" is not on Standard.
- Hootsuite, free plan: the page says "Free 14-day trial"; "without a credit card" is not on it, so the clause is gone.

Outlly's own column, corrected the same day: X is connected through Outlly's own app, so the note no longer says "the X developer app you connect"; AI captions are a monthly allowance, so the free plan note no longer says every limit is weekly.

## R1369 (2026-12-04): Publer, OpusClip and one Hootsuite cell

Pages read on 2026-12-04, rendered in a browser. Publer and OpusClip have a /compare page each but no column in
the landing table (`PAGE_ONLY_COMPETITORS` in `lib/marketing/comparison.ts`), so the table and its admin switches
did not change.

### Hootsuite: one cell changed

| Row | Was | Now | Quote | Page |
|---|---|---|---|---|
| Unified inbox and comment replies | yes, "on every plan" | partial | "Respond to messages from one inbox" is listed from the Standard plan up; the Essentials card lists AI drafting and core reports | <https://www.hootsuite.com/plans> |

Hootsuite's `lastVerified` stays 2026-12-03: only the plans page was re-read, so the date is in the cell's note.

### Publer (same 14 rows as the first four)

Sources: <https://publer.com/pricing>, <https://publer.com/features/ai-assist>,
<https://publer.com/features/analytics>, <https://publer.com/features/calendar-view>. The guessed URLs
/features/inbox and /calendar-planner redirect to the home page, so Publer has no inbox feature page.

- Reels and Shorts `yes`: "all post types including YT Shorts, IG Reels" (pricing).
- X `partial`: "we can only support Twitter / X accounts on a paid subscription"; the free plan connects 3 social
  accounts "(except X)". All three in one plan `partial` for the same reason.
- AI `yes`: AI Assist (text, images, Brand Voice, platform-specific edits); "Unlimited AI prompts" on Business.
  How the lower plans meter prompts was not read, so the cell follows the research and stays `yes`.
- Per-platform variants `yes`: "Customize your post based on where you're posting to" (pricing).
- Calendar `yes`: calendar view, drag and drop to reschedule.
- Media library `partial`: "Media library" and "Unlimited media storage" are listed under paid features.
- Per-destination retry `unknown`: not documented.
- Analytics `partial`: insights and reports, best times, hashtag and competitor analysis are Business-plan items.
- Free plan `yes`: "Free forever", 1 user, 3 social accounts except X, 10 scheduled posts per account.
- Inbox `unknown`: no inbox on the pricing page or the feature menu; the only related line is AI Assist helping to
  "respond to comments". It reads Unverified, never No.
- Approvals `partial`: approval workflows are a paid feature; extra members are an add-on.
- Networks beyond `yes`: Facebook, LinkedIn, TikTok, Pinterest, Threads, Bluesky, Mastodon, Google Business,
  Telegram, WordPress. Also listed: bulk and CSV scheduling, recycling, RSS, first comments, link in bio.

### OpusClip (its own clipping rows, `CLIP_ROWS`; no price row)

Sources: <https://www.opus.pro/pricing>, <https://help.opus.pro>.

The legend is applied the same way to both columns: a feature listed from a paid plan only is `partial`.

| Row | Outlly | OpusClip | OpusClip evidence |
|---|---|---|---|
| Long-video import (file, URL) | partial (file upload only) | yes | local file up to 10 GB (30 GB Pro), public MP4 link on Pro, YouTube auto import |
| AI clip finding | yes | yes | ClipAnything, topic search, prompt to clip (help centre) |
| Virality score | no | partial | "AI clipping with Virality Score" from Starter |
| Animated captions | partial (three styles, whole lines) | yes | animated captions in 20+ languages, emoji and keyword highlight |
| Auto reframe to 9:16 | yes | yes | 9:16 on Free; Pro adds 1:1, 16:9, moving-object tracking |
| In-app editor | yes | partial | editor, B-roll, filler and silence removal from Starter; Free says "No editing" |
| Posts to Instagram Reels | yes | partial | "Auto post to YouTube Shorts, TikTok, IG Reels, or download" from Starter |
| Posts to YouTube Shorts | yes | partial | same line |
| Publishes to X | partial (paid plans) | unknown | X not named in the lines read |
| Comment inbox | yes (comments, and direct messages for Instagram only) | unknown | none listed on pricing or help pages |
| Clip analytics | partial (Instagram and YouTube, none for X) | unknown | a "Clip analytics" line exists; the tier could not be read |
| Free plan | yes | yes | 60 credits a month, watermark, no editing, exports kept 3 days |

Pass 2 of the research listed OpusClip's virality score, editor and auto posting as "yes (Starter and up)"; they
are `partial` here because that is the rule for a higher-tier feature (and why Outlly's X is `partial`).

Outlly's clipping column comes from the code: source limits from `lib/clipper/settings-core.ts`
(`MIN_SOURCE_SEC`, `MAX_SOURCE_SEC`, `MAX_SOURCE_BYTES`, `CANDIDATES_MAX`), the job is created from an uploaded
media row only (`app/api/clipper/jobs/route.ts`, `mediaId`), each moment carries a reason
(`lib/clipper/candidates-core.ts` `reasonOf`), reframe modes auto, crop, pillarbox and split
(`lib/clipper/reframe-core.ts`), caption styles Bold pop, Boxed and Clean (`lib/captions/cues.ts`) drawn as whole
lines (`lib/clipper/render-core.ts` `buildAss`), stored metrics for Instagram and YouTube and none for X
(`lib/analytics/core.ts`). No virality score exists in `lib/clipper` or `components/clipper`.

Not claimed: "more caption languages" for OpusClip. Its page says 20+; Outlly's caption editor offers 27
(`lib/captions/languages.ts`), so the pages do not say OpusClip has more.
