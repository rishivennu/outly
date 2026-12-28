# Outlly feature inventory (verified against the code, 2026-12-04)

This is the list every public page, `/llms.txt`, `/llms-full.txt` and the structured data are written from.
The data itself lives in `lib/marketing/product.ts` (`PRODUCT_FEATURES`, `PILLARS`, `LIMITATIONS`, `INTEGRATIONS`);
this file explains it and records what was checked. If the product changes, change `product.ts` first: the pages,
the discovery files and the admin's SEO checks all read it.

How to read the status column:

| Status | Meaning |
|---|---|
| live | On every plan, inside that plan's limits |
| limited | Works, with a limit a visitor should know before signing up (stated on the page) |
| gated | Needs a plan perk; the page says "higher paid plans" and the pricing page shows which |

Plan prices and plan limits are never typed into copy. Pages read the live plan rows at request time.

## 1. Positioning

- Brand line: Outlly, The Content Growth Engine.
- One definition, used word for word in the home page, the discovery files, Organization and SoftwareApplication
  data and the blog generator: "Outlly is an AI-powered content growth platform that helps creators, businesses and
  agencies create, adapt, publish, manage and understand social media content across supported platforms."
- Workflow: Create, Analyse, Adapt, Review, Approve, Publish, Measure, Improve.

## 2. The seven pillars and their pages

| Pillar | Page |
|---|---|
| AI content creation | `/features/ai-content-creation` |
| Multi-platform adaptation | `/features/ai-caption-generator` |
| Publishing and scheduling | `/features/multi-platform-publishing`, `/features/social-media-scheduler` |
| Outlly Personal Intelligence | `/features/content-intelligence` |
| AI Shorts Clipper | `/features/ai-shorts-clipper` |
| Analytics and performance | `/features/social-media-analytics` |
| Content management and workflow | `/features/social-media-management` |

## 3. Features

| Feature | Status | Platforms | Limits a visitor is told | Code checked |
|---|---|---|---|---|
| AI captions, hooks and hashtags | live | Instagram, YouTube, X | Reads still frames and the transcript, not every second; monthly AI allowance; nothing posts without review | `lib/ai/video-caption.ts`, `lib/ai/creative.ts` |
| Photo captions with alt text | live | Instagram, Threads, Facebook, LinkedIn and X | Caption sized to the tightest limit of the places it goes (R1408); alt text sent to Instagram, Facebook, LinkedIn and X; Stories are Instagram only | `lib/ai/photo-caption.ts`, `lib/formats.ts` |
| Subtitles (Caption Studio) | limited | Any uploaded video | Burning subtitles into the file runs in the browser and is on paid plans | `lib/captions/cues.ts`, `lib/client/captions.ts`, `lib/billing/entitlements.ts` |
| Subtitle translation | live | Any uploaded video | Text only, the audio is not dubbed | `lib/captions/translate-core.ts`, `lib/ai/translate.ts` |
| Voice memory | gated (`voice-memory`) | Instagram, YouTube, X | A style note from up to eight past captions; no model is trained | `lib/ai/voice.ts`, `lib/ai/voice-core.ts` |
| A version for each platform | live | Instagram, YouTube, X | Instagram 2,200 characters and 30 hashtags; X 280 characters, video up to 140 seconds; text posts to X, Threads, Facebook and LinkedIn (R1425) | `components/create/format-gate.ts`, `lib/social/x.ts` |
| Videos, photos, carousels, Stories | live | Video: Reels, Shorts, X, Threads, Facebook, LinkedIn. Photos and carousels: Instagram, Threads, Facebook, LinkedIn and X (R1408). Stories: Instagram | MP4 or MOV; carousel 2 to 20 slides, X up to 4 photos (Outlly's own cap); Facebook, LinkedIn and X can't mix a video into a multi-photo post; JPEG, PNG or WebP | `lib/formats.ts`, `lib/social/instagram.ts`, `lib/social/threads.ts`, `lib/social/facebook.ts`, `lib/social/linkedin.ts`, `lib/social/x.ts` |
| Text posts | live | X, Threads, Facebook and LinkedIn | No file; X 280 characters as X counts them (paid plans), Threads 500, LinkedIn 3,000, Facebook 5,000; one post per place, no threads of several; written one at a time (not in the bulk planner or CSV import); Instagram and YouTube need a photo or a video (R1425) | `lib/formats.ts`, `lib/posts/limits.ts`, `lib/domain.ts`, `lib/social/x.ts`, `lib/social/threads.ts`, `lib/social/facebook.ts`, `lib/social/linkedin.ts` |
| First comment / first reply | live | Instagram, YouTube, X, Threads | Posted a few seconds after the post is live: Instagram and YouTube as a comment, X and Threads as a reply (Threads up to 500 characters, also on a text post). Over the limit is refused, never cut. A failure keeps the post live and says why. Not on Bluesky, Telegram, Facebook, LinkedIn or TikTok (R1434) | `lib/domain.ts`, `lib/queue/handlers.ts`, `lib/social/threads.ts`, `lib/social/x.ts` |
| Character counts as each platform counts | live | X, Threads, Bluesky, LinkedIn | The counter, the checks and the cut use the platform's own count: X weighs links as 23 and some letters (CJK, emoji) as two, never counting lower than X does (a file name like index.js may count as a link); Threads counts an emoji as more than one; Bluesky counts what you see as one character; LinkedIn counts the backslash it adds before some symbols. An over-limit post is refused with the reason (R1435) | `lib/domain.ts`, `lib/x-emoji.ts`, `lib/x-tld.ts`, `lib/client/checks.ts`, `lib/posts/limits.ts` |
| Media library | live | All | Private storage, signed links that expire; a page that lists every upload (search, kind filter, "Use in a post"); owner on every plan, team members with the shared library | `lib/storage/index.ts`, `lib/media/library.ts`, `app/(studio)/content/library` |
| Shared media library | gated (`shared-library`) | All | Team members open the library, files show who uploaded them, "Only my uploads", a file can be filed under one workspace; names start with files added from R1373. A member limited to some accounts cannot open, change or delete a file filed under a workspace they are not in, by any route, and is not shown it in Settings, Storage, the assistant's uploads list or a clipper job | `lib/media/library.ts`, `lib/media/library-core.ts`, `lib/media/reach.ts`, `app/api/library` |
| Direct publishing | live | Instagram Reels, YouTube Shorts, X | Instagram needs a professional account; X is on paid plans with a monthly number of X posts | `lib/social/*.ts`, `lib/billing/entitlements.ts` |
| Scheduling and calendar | live | Instagram, YouTube, X | Day, Week, Month and Upcoming views; drafts tray | `lib/calendar/range.ts`, `lib/queue` |
| Queue slots | live | All | Weekly posting times (weekday and time in the profile's time zone, up to 50, 5-minute steps) in Settings; "Next queue slot" in both composers books the earliest free one at least 5 minutes ahead, up to 8 weeks out; owner and managers edit, editors read (R1421) | `lib/slots.ts`, `lib/slots-server.ts`, `app/api/queue` |
| Best time to post | limited | Instagram, YouTube, X | Needs six of the creator's own published posts, otherwise no suggestion | `lib/schedule/best-time.ts` |
| Bulk planner | live | Instagram, YouTube, X | Up to ten videos, up to ten accounts; plan post limits apply; a CSV file (comma, semicolon or tab; file, title, caption, hashtags, date, time, platforms) fills in each video, matched by file name from the planner or the library (R1422); each video's captions, title and hashtags are written per place by the AI as it is added (three at a time, retried when busy), with preview, edit, Regenerate per video or all, and Try again on failure; a file name is never used as a caption, and a video with no words cannot be booked (R1557) | `lib/posts/bulk.ts`, `lib/posts/csv.ts`, `lib/client/bulk-captions.ts` |
| Status and retry per destination | live | Instagram, YouTube, X | Automatic retry up to three times for network, rate limit and outage errors | `lib/queue` |
| Platform settings per destination | live | YouTube, Threads | YouTube: who can watch (Public, Unlisted, Private), Made for kids, Tell subscribers; the category stays People & Blogs. Threads: one topic (1 to 50 characters, no period or &) on every post type, and a link card on text posts. Set on Everywhere (and on the text composer for Threads), and through the public API (`options` on POST and PATCH /api/v1/posts) and MCP create_post; not yet in the bulk planner or CSV (R1438) | `lib/target-options.ts`, `components/create/TargetOptions.tsx`, `lib/social/youtube.ts`, `lib/social/threads.ts`, `lib/api-v1-schemas.ts` |
| AI Shorts Clipper | limited | Clips publish to Reels, Shorts, X | Upload only (20 seconds to 2 hours, up to 2 GB), clips of 8 to 90 seconds, up to 12 moments; server-made clips on paid plans with monthly minutes; browser export up to 40 minutes | `lib/clipper/settings-core.ts`, `lib/clipper/allowance-core.ts` |
| Comment inbox | limited | Instagram, YouTube, X | Comments, and direct messages for Instagram only; the free plan has a weekly number of replies | `lib/social/instagram.ts`, `lib/social/x.ts` |
| Comment moderation | limited | Instagram, Threads, YouTube | Hide and unhide on Instagram, Threads (top-level replies only) and YouTube (held for review); delete on Instagram and YouTube (YouTube: rejected, permanent); not X (needs a permission Outlly does not ask for); no likes (no platform API); owner and managers only; does not use weekly replies (R1423) | `lib/inbox-moderate.ts`, `app/api/inbox/moderate` |
| AI reply suggestions | gated (`ai-replies`) | Instagram, YouTube, X | Nothing is sent automatically | `app/api/ai/replies` |
| Keyword auto-replies | limited | Instagram | Paid plans, no monthly count, behind the admin switch (Admin, Social platforms, Instagram). A top-level comment with a chosen word gets a public reply and one private message (optional link button, taps counted) within 7 days of the comment; 500 messages and 200 public replies an hour per account (R1455). Its own studio section with a 7 or 30 day overview: comments matched, messages, public replies, button taps, a bar per day (R1464) | `lib/auto-replies/core.ts`, `lib/auto-replies/engine.ts`, `app/api/auto-replies`, `app/(studio)/auto-replies` |
| Link in bio page | live | All | One public page at /@handle (the profile's handle): name, picture, cover, bio, profile icons and up to 20 buttons to https addresses, five themes; views and taps per button counted (a visitor once per 30 minutes for views, 10 minutes per button; previews and crawlers not counted); no linked posts, shop items or email forms; ends with a Made with Outlly line; an admin can turn a page off (Admin, Link pages) (R1457) | `lib/bio/core.ts`, `lib/bio/index.ts`, `app/bio/[handle]/page.tsx`, `app/(studio)/link-in-bio/page.tsx` |
| Tracked short links | live | All (not offered for Instagram and TikTok captions) | Short /l/<code> links that count taps, up to 500 per account (25 while the account is under a week old or its email is not proven), https only; made by hand in Analytics, Links, or by Track links under a caption in Create (each link in that caption gets its own short link); a visitor counts once per 10 minutes per link, known previews and crawlers (and HEAD requests and prefetches) not counted; still work during maintenance; taps per day only, no location or device; the creator can rename, turn off or remove one (owner and managers; editors can make them); every member sees all of the studio's short links, whatever accounts they are limited to; an admin can turn one off (Admin, Link pages) (R1458) | `lib/short-links/core.ts`, `lib/short-links/index.ts`, `app/l/[code]/route.ts`, `app/(studio)/analytics/links/page.tsx` |
| Team seats and roles | limited | All | Editor and manager roles; seats depend on the plan; a member can be limited to one workspace's accounts | `lib/team/roles.ts`, `lib/team/service.ts` |
| Workspaces | gated (`workspaces`) | All | One client or brand with its accounts; switching narrows the whole studio to it; inside one Outlly account (owner keeps billing, accounts, team); no white-label | `lib/workspaces.ts`, `lib/workspaces-core.ts`, `lib/auth.ts` |
| Approvals | gated (`approvals`) | All | One approval step | `lib/collab.ts` |
| Review links | gated (`review-links`) | All | Seven days, one decision, no account needed | `lib/review.ts` |
| Analytics | limited | Instagram, YouTube | Only posts published through Outlly; X reports no numbers; history depth depends on the plan | `lib/analytics/core.ts`, `lib/insights/post.ts` |
| X post numbers | limited (switched off) | X | Built but ships switched off (an admin switch); while off nothing calls X and the sheet says X numbers can't be read. When switched on: paid plans only, read about 1 hour, 1 day, 7 days and 30 days after posting, one manual refresh per post per day, a monthly read ceiling; not in best time, the weekly report or Home (R1432) | `lib/insights/x-numbers.ts`, `lib/insights/post.ts` |
| CSV export | gated (`csv-export`) | Instagram, YouTube | | `app/api/reports/route.ts` |
| Client PDF reports | gated (`client-reports`) | Instagram, YouTube | | `lib/reports/client-report.ts` |
| Content Intelligence | limited | Instagram, YouTube | Needs measured posts; fewer than three in a group shows "not enough posts yet"; numbers are calculated, AI only rewords | `lib/intelligence/core.ts` |
| Outlly Personal Intelligence | gated (`personal-intelligence`) | Instagram, YouTube | Estimates with a confidence level, never a guarantee; shared learning is opt-in | `lib/intelligence/README.md` |
| Pip, the assistant | live | All | Reads the account; changes nothing | `lib/pip/tools.ts` |
| Install on your phone | live | Any modern browser | Installable web app with an Android share target | `app/manifest.ts`, `app/share-target/route.ts` |
| Public REST API | limited (paid plans) | All | Personal API keys in Settings (up to 10 a person, shown once); `/api/v1` accounts, media, posts (list, get, save a draft or a text post, schedule at a time or into the next queue slot, move, unschedule), next free queue slot; media upload in one call up to 8 MB or straight to storage in parts for bigger files, then poll until ready (R1433); an OpenAPI 3.1 file at `/api/v1/openapi.json` (R1433); Idempotency-Key; 120 requests a minute per key; a key acts with its maker's role (R1424, R1431) | `lib/api-v1.ts`, `lib/api-keys.ts`, `docs/api.md` |
| Webhooks | limited (paid plans) | All | Signed (HMAC-SHA256) `post.scheduled`, `post.published`, `post.failed`, and `account.connected`, `account.disconnected` (R1433) to an https address; retries after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours; 30-day delivery log; paused after 10 failed deliveries in a row; up to 5 a studio; owner only (R1424) | `lib/webhooks.ts`, `lib/webhooks-core.ts`, `docs/api.md` |
| MCP server | limited (paid plans) | All | AI assistants connect at `/api/v1/mcp` with an API key (Streamable HTTP, stateless, plain JSON answers; protocol revision 2026-07-28, the older handshake is still answered); nine tools: list accounts, media and posts, get a post, save a draft or a text post or schedule one (at a time or into the queue), cancel, start and finish a file upload (R1433), next free queue slot; no publish-now tool; scheduling needs an idempotency key; plan limits, platform rules, team roles and rate limits are the REST API's (R1428) | `app/api/v1/mcp`, `lib/mcp`, `docs/mcp.md` |

## 4. Platforms

`integrationStatus()` in `lib/marketing/product.ts` decides what a page may call supported.

| Platform | Public status today | Why |
|---|---|---|
| Instagram (Reels, photos, carousels, Stories) | Supported | Always offered; professional accounts only |
| YouTube (Shorts) | Supported | Always offered |
| X (text, video posts, up to 4 photos) | Supported on paid plans | Always offered; monthly cap per plan; no X analytics |
| LinkedIn profiles (text, video, photos) | Supported | In `CONFIRMED_EXTRA` in `product.ts`; posting runs on LinkedIn's self-serve product |
| LinkedIn company Pages | Not claimed as open | A second LinkedIn app (R1401) needs LinkedIn's own approval; saved keys switch the picker on but do not prove approval. Copy uses `LINKEDIN_PAGES_NOTE` |
| Threads, Facebook Pages (text, video, photos, carousels) | Supported | In `CONFIRMED_EXTRA` (R1599): Meta gave the Page permissions Advanced access on 27 December 2026 and the Threads app was published on 28 December. Facebook comments are a separate permission that is not approved, so they stay off the public list. Personal Facebook profiles cannot be published to |
| TikTok | Waiting for approval | The publishing code exists and the admin can switch it on; TikTok's review asked for changes. Add it to `CONFIRMED_EXTRA` in `product.ts` once approved |

## 5. What the site does not claim

These are deliberate. Each was checked against the code and found missing, unapproved or unprovable.

| Not claimed | Reason |
|---|---|
| Direct messages outside Instagram | Meta approved Instagram messaging for the Outlly app in November 2026; Facebook Page messaging is not confirmed, and no other platform offers it to Outlly |
| Virality scores or predictions | The Clipper ranks moments and states a reason; it predicts nothing |
| An "AI video editor" or video generation | Outlly captions, clips, reframes and publishes existing video |
| "Trained on your voice" | Voice memory is a prompt style note |
| "Watches your whole video" | It reads still frames and the transcript |
| "Unlimited" anything | Every plan has stated limits |
| Certifications, awards, ratings, testimonials | There are none to show |
| A Play Store app | Not released; the installable web app is what exists |
| Link import for the Clipper | The Clipper takes an uploaded file only |

## 6. Open points for the owner

1. Threads and Facebook: R1469 (12 December) described them as "access may be limited" while Meta's reviews were
   open. R1599 (28 December): Meta approved the Page permissions and the Threads app is published, so both are in
   `CONFIRMED_EXTRA`. Facebook Page comments are still not approved and are not claimed.
2. Instagram direct messages are described as available, because Meta approved the messaging permission in November 2026. If they should not be advertised, turn the DM switch off in Admin, Social platforms, and the copy goes back to comments only.
3. "Multiple workspaces" and "Shared media library" on the Studio plan card: built in R1373 (4 December 2026), so the
   card is true. A plan with its own perk list (Agency) gets them only when they are ticked in Admin, Pricing.
4. Keyword auto-replies (R1455) are described as available on paid plans. The plan cards, Billing, the /pricing tables
   and Pip follow the admin switch by themselves (R1455b); the catalogue entry (`keyword-replies`), the workflow page
   FAQ and the inbox guide do not, so if the switch goes off for good, take those out too.
5. Company facts for the About page and the Organization data: the founding year and the city are in since R1373;
   the name the founder wants shown, the exact day and the street address are still the owner's to give.
