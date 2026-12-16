# Off-site listings: copy to paste

Written 3 December 2026 (R1358), rewritten 16 December 2026 (R1492). Search Console showed two external links to
outlly.com, both from Pinterest, and every search that found the site was a misspelling of the name. Google has no
outside signal that Outlly is a product. The pages on the site are fixed; this file is the part only the owner can
do, because every listing needs a sign-in.

## Before you paste anything (checked 16 December 2026)

The copy in this file is written for open sign-up: every call to action says "Start free". On 16 December 2026 the
live site was still invite-only: https://www.outlly.com/signup sent visitors to the waitlist page, and the pricing
page said new accounts need an invitation. So, in this order:

1. Turn the waitlist switch off, then open https://www.outlly.com/signup signed out and check that it shows the
   sign-up form. The home page already says "Start free" while the pricing page says invite-only; make the site
   say one thing before you send people to it.
2. Until that is done, hold SaaSHub (it refuses waitlist pages), Product Hunt (a launch that ends on a waitlist
   form wastes the one good day you get) and the X and Instagram bios (they end with "Start free"). Hold
   AlternativeTo and G2 as well: both are reported to turn away invite-only or beta products (see their sections).
3. LinkedIn, YouTube, Crunchbase and Bing do not depend on the switch. Do those now.
4. BetaList is a site for products that are not open yet. Once sign-up is open it no longer fits. Leave the draft
   unpaid.

## One description everywhere (R1367)

The site describes Outlly with one sentence, and AI search engines repeat whatever they find most often. Use the
same words on every outside profile and listing, including the two that already exist (LinkedIn, YouTube).

**Tagline (25 characters):**
The Content Growth Engine

**One line (187 characters), word for word as on the site:**
Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.

**Short description (149 characters):**
Outlly is the content growth engine for creators, businesses and agencies: AI captions, clips from long videos, scheduling, publishing and analytics.

**Second paragraph (401 characters), where there is room:**
You upload a video once. Outlly drafts the caption, hook and hashtags, adapts them for each platform, cuts short clips from long videos, and schedules and publishes to Instagram Reels, YouTube Shorts, X and LinkedIn. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. Afterwards it shows how each post performed, where the platform shares the numbers.

**Pages to link:** https://www.outlly.com/features, https://www.outlly.com/integrations,
https://www.outlly.com/pricing, https://www.outlly.com/about, https://www.outlly.com/compare (six comparisons:
Buffer, Later, Hootsuite, Metricool, Publer, OpusClip).

**Spelling:** Outlly, two l's. Other products are called Outly and Outllyr; where a form has a notes field, say
"not related to Outly or Outllyr".

## Status (16 December 2026, R1492)

| Where | State | Link or what is left |
|---|---|---|
| LinkedIn company page | Done on 3 December with the copy of that day, which named three platforms only. | https://www.linkedin.com/company/outlly Replace the tagline and About with the blocks below. |
| YouTube channel | Done on 3 December (logo, description, website link). | https://www.youtube.com/@outlly Replace the description with the block below. |
| X | Not created. Not rechecked on 16 December. | Sign up (needs an email code, a password and a date of birth), then use the block below. |
| Instagram | Not created. Not rechecked on 16 December. | Same as X. Make it a Business account. |
| Bing Webmaster Tools | Done. Site imported from Search Console, sitemap read. | Sign in with the Google account at bing.com/webmasters. |
| AlternativeTo | Account made with Google sign-in. The listing form opens after the email is confirmed. | Click the link AlternativeTo emailed, then add the application with the block below, after sign-up is open. |
| BetaList | Draft made, not paid. | Drop it once sign-up is open. |
| SaaSHub | Not submitted. | Held: submit when sign-up opens (the waitlist switch off). A person has to send the form. |
| Crunchbase | Not submitted. | Needs the legal name and the exact founding date. |
| Product Hunt | Not submitted. | Held until the waitlist switch is off. |
| G2 | Not submitted. | Request a profile with the block below. |
| Capterra | Not submitted. | After G2: it is now managed from the same G2 account. |

The two profiles that exist are in `SOCIAL_PROFILES` (`lib/marketing/site-jsonld.ts`). Add X and Instagram there
when they exist.

Everything below matches the product as it was on the live site on 16 December 2026. Keep it that way when you
edit, and read https://www.outlly.com/integrations first, because the platform list changes:

- Supported for publishing: Instagram (Reels, photos, carousels, Stories; Business or Creator accounts), YouTube
  Shorts, X, and LinkedIn (personal profiles).
- Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. Always say
  so when you name them.
- TikTok is waiting for TikTok's approval. Never list it as supported. Pinterest is not supported.
- The inbox has comments from Instagram, YouTube, X and Threads, and direct messages for Instagram only.
- The free plan connects any three platforms except X. X is on paid plans. Burned-in subtitles and server-made
  clips are on paid plans. Team seats, approvals and client reports are on the higher plans.
- Outlly does not generate images or videos. Never say it does.
- No prices and no user numbers in listings. Plans change in the admin; numbers go stale.
- No "top" or "number one" claims and no "better than". Comparisons link to https://www.outlly.com/compare.
- Character limits are in the table at the end, with how each one was checked. If a form refuses a line, trim it.

## Order to do them in

1. **Brand profiles first** (LinkedIn company page, X, Instagram, YouTube). They are free, they rank for the name
   within days, and Google uses them to tie the name to the site. Use the same name, logo and one-line description
   on all four. Logo: `public/brand/avatar-512.png`.
2. **Tell the site about them.** Each profile that exists goes into `SOCIAL_PROFILES` in
   `lib/marketing/site-jsonld.ts`, which adds it to the home page's structured data (`sameAs`). LinkedIn and
   YouTube are in; send the X and Instagram URLs when those accounts exist.
3. **Directories that list alternatives:** AlternativeTo and SaaSHub. People search "Buffer alternative"; these
   sites rank for it, and each listing links back.
4. **Crunchbase.** One more place that confirms the company exists.
5. **Review sites:** G2 first, then Capterra from the same account. A profile with no reviews does little, so
   after it is live ask a few real users for an honest review. Never write one yourself.
6. **Product Hunt last**, on a day you can sit in the comments from midnight Pacific time. It needs open sign-up,
   three or more screenshots and the first comment below.
7. **Bing Webmaster Tools** is done. Bing's index also feeds DuckDuckGo and, in part, ChatGPT search.

Skip paid directory bundles and "submit to 500 sites" services. They add links Google ignores or counts against you.

## The blocks, reused everywhere

Use the R1367 tagline, one line and short description above wherever a form lets you describe the company. Some
forms want a line that says what the product does instead (Product Hunt, SaaSHub). These are for those forms.

**Name:** Outlly

**Action tagline (59 characters):**
Upload a video once: AI captions, clips and scheduled posts

**Action one line (131 characters):**
Outlly turns one video upload into posts for Instagram Reels, YouTube Shorts, X and LinkedIn, each with its own AI-drafted caption.

**Action short description (235 characters):**
Upload a video once. Outlly drafts the caption, hook and hashtags for each platform, cuts clips from long videos, schedules and publishes to Instagram Reels, YouTube Shorts, X and LinkedIn, and lets you retry only the post that failed.

**Long description (1563 characters, four paragraphs; drop the last two where a form is short):**

Outlly is the content growth engine for creators, businesses and agencies. You upload a video once and it prepares a post for each place you publish. The caption, hook and hashtags are drafted by AI from the video itself (still frames and the transcript) and shaped to each platform's own fields: an Instagram caption with hashtags, a YouTube title and description, a short X post. Long recordings can be cut into short clips: Outlly suggests up to 12 moments with a reason for each, and you trim, reframe and add subtitles before posting.

Publishing goes through each platform's official API. Supported: Instagram (Reels, photos, carousels and Stories, on Business or Creator accounts), YouTube Shorts, X and LinkedIn personal profiles. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. You schedule from one calendar, and each destination reports its own result, so if one fails you retry only that one.

After publishing, Outlly shows views and engagement per post where the platform shares them, and brings comments from Instagram, YouTube, X and Threads into one inbox, with direct messages for Instagram. There is also a link in bio page, tracked short links, and team seats with approvals on the higher plans.

Limits worth knowing: the free plan connects any three platforms except X. X, burned-in subtitles and server-made clips are on paid plans. TikTok is not available yet (the connection waits for TikTok's approval), and Outlly does not publish to Pinterest. It does not generate images or videos.

**Features (pick five where a form asks):**
- One upload to Instagram Reels, YouTube Shorts, X and LinkedIn
- AI captions, hooks and hashtags drafted from the video, adapted for each platform
- Short clips cut from long videos, with subtitles
- Subtitle translation into eight languages (English and seven Indian languages)
- One calendar for scheduling, with queue slots and a bulk planner
- Status for each destination, with retry for only the one that failed
- One inbox for comments, with Instagram direct messages
- Analytics per post, where the platform shares the numbers
- Link in bio page and tracked short links
- Team seats, approvals and client reports on the higher plans

**Categories / tags:** Social media scheduling, Social media management, Creator tools, Video marketing,
Video repurposing, AI writing, Content calendar

**Alternative to (where a form asks):** Buffer, Later, Metricool, Hootsuite, Publer. For the clipper: OpusClip.
The honest comparisons are at https://www.outlly.com/compare and say where each of those is the stronger choice;
link to them rather than claiming "better than".

**Website:** https://www.outlly.com
**Contact:** rishi@outlly.com
**Founder:** Tejeswara Naidu Vennu
**Founded:** 2026. **Based in:** Vizianagaram, Andhra Pradesh, India (both as on https://www.outlly.com/about).

## Brand profiles

### LinkedIn company page
- **Name:** Outlly
- **Tagline (113 of 120 characters):**
  The Content Growth Engine: AI captions, clips from long videos, scheduling, publishing and analytics for creators
- **Industry:** Software Development. **Size:** whichever is true of 0-1 and 2-10. **Type:** Privately held.
- **About:** the one line, a blank line, the long description above, then:
  `See the step-by-step guides at https://www.outlly.com/guides and the comparisons at https://www.outlly.com/compare.`
- **Website button:** https://www.outlly.com

### X profile
- **Name:** Outlly
- **Bio (148 of 160 characters):**
  The Content Growth Engine. Upload once: AI captions, clips from long videos, scheduling and publishing to Reels, Shorts, X and LinkedIn. Start free.
- **Link:** https://www.outlly.com

### Instagram profile (make it a Business account, category "Software")
- **Name:** Outlly
- **Bio (104 of 150 characters, line breaks included):**
  The Content Growth Engine.
  Upload once: AI captions, clips, scheduling and publishing.
  Start free below.
- **Link:** https://www.outlly.com

### YouTube channel
- **Name:** Outlly
- **Description:** the one line above, a blank line, then:
  `How-to guides: https://www.outlly.com/guides`
  `Compare with Buffer, Later, Hootsuite, Metricool, Publer and OpusClip: https://www.outlly.com/compare`
  `Contact: rishi@outlly.com`
- **Links section:** Website, https://www.outlly.com

The episode channel (bizwithrishi) is a personal channel. Do not list it as an Outlly profile; add Outlly's link in
its description instead: `Made with Outlly: https://www.outlly.com`.

## Directories

### AlternativeTo (alternativeto.net, "Add application")
AlternativeTo's FAQ is reported to refuse invite-only apps and closed betas (read second hand; the site blocks
automated reading). Add the application after the waitlist switch is off.
- **Name:** Outlly
- **Short description:** the one line above.
- **Description:** the long description above.
- **Platforms:** Web. Add Android only after the app is public on Google Play.
- **License:** Freemium.
- **Alternative to:** Buffer, Later, Metricool, Hootsuite, Publer.
- **Tags:** social-media-scheduling, instagram-reels, youtube-shorts, ai-captions, content-calendar,
  video-repurposing.

### SaaSHub (saashub.com, "Submit a product")
Read on 16 December 2026: SaaSHub does not accept "landing pages with an email form for a waiting list", products
that are not released, products on free subdomains or products that are not in English. It does not take
submissions by email, and it asks that a person, not an AI tool, sends the form. So send it yourself, after the
waitlist switch is off. The form sits behind a sign-in, so its character limits could not be read: check on the
form. Sign in with an @outlly.com address if it offers the choice.
- **Name:** Outlly
- **Tagline (59 characters):** the action tagline above. If the field is long enough, use the short
  description (149 characters) instead.
- **Description:** the short description, then the second paragraph.
- **Categories (names not confirmed, pick the closest on the form):** Social Media Tools, Social Media Marketing,
  Video Marketing.
- **Competitors (have them ready, the form asks):** Buffer, Later, Metricool, Hootsuite, Publer, OpusClip.
- **Notes field, if there is one:** Not related to Outly or Outllyr.

### Crunchbase (crunchbase.com, "Add new profile", Organization)
- **Short description:** the one line above.
- **Full description:** the long description above.
- **Categories:** Social Media Management, Software, Artificial Intelligence, Video.
- **Headquarters:** Vizianagaram, Andhra Pradesh, India. **Founded:** 2026 (both as on the About page).
- **Exact founding date and legal name:** fill in from the company's registration; they are not in the repo and
  should not be guessed.
- **Founder:** Tejeswara Naidu Vennu, linked to the LinkedIn profile.

### BetaList (betalist.com): skip once sign-up is open
BetaList is for products people cannot use yet, and it charges to be featured. A draft exists from 3 December. Once
the waitlist switch is off, Outlly is a released product and the listing no longer fits: do not pay for it. Nothing
to paste here.

### Product Hunt (after the waitlist switch is off)
Product Hunt gives any product a page, but it is reported not to feature waitlists without immediate access.
Its own help pages block automated reading, so the limits below come from two launch guides written by others.
The form shows a counter: check on the form.
- **Name:** Outlly
- **Tagline (59 of 60 characters):**
  Upload a video once: AI captions, clips and scheduled posts
- **Description (235 characters; the earlier version of this file used a limit of 260, and one launch
  guide says 500 with the first 250 shown, so this fits either way):**
  Upload a video once. Outlly drafts the caption, hook and hashtags for each platform, cuts clips from long videos, schedules and publishes to Instagram Reels, YouTube Shorts, X and LinkedIn, and lets you retry only the post that failed.
- **Topics (up to three; check on the form):** Social Media, Marketing, Artificial Intelligence.
- **Pricing option:** the one for a paid product with a free plan.
- **Gallery:** three or more screenshots of the real product: the upload with the caption per platform, the
  calendar, the per-destination status with a retry button.
- **First comment from the maker** (774 characters; one guide says the first 800 are shown; edit to sound
  like you):

  > I make short videos, and getting one out meant writing a caption for each app, a separate Shorts title, and then checking each app to see if it went up. Outlly is the tool I wanted: upload once, it drafts the caption for each platform from the video itself, posts them and tells me which ones went through, so I retry only the one that failed. It also cuts short clips from long recordings.
  >
  > It publishes to Instagram, YouTube Shorts, X and LinkedIn. Threads and Facebook Pages work too, but access may be limited while Meta reviews the app. TikTok is not open yet, and X is on the paid plans, not the free one. If TikTok is your main channel today, Buffer or Later will suit you better, and the comparison pages on the site say so. I would like to hear what breaks for you.

### G2 (sell.g2.com/create-a-profile, free profile)
How it works, from G2's own pages read on 16 December 2026: you send a request form, G2's research team checks the
product in about 3 to 5 business days and places it in a category, then you claim the profile and G2 approves the
claim in 1 to 3 business days. After that everything is edited in my.G2 under Listings > Manage Listings.

Three things that can get a request refused:
- G2 lists business software only ("G2 only lists business-to-business (B2B) software and services"). Describe
  Outlly as a tool for businesses, agencies and working creators, which is what the block below does.
- The website has to be reachable when G2 checks it.
- G2 is reported to refuse products in alpha or beta (read second hand). The site should not say "early access"
  or "invite-only" on the day you send the request.

Fields:
- **Product name:** Outlly (G2 wants the name exactly as on the website, with no description or symbols).
- **Seller name:** Outlly. **Seller domain:** outlly.com. **Year founded:** 2026.
  **HQ location:** Vizianagaram, Andhra Pradesh, India. **Company size:** whichever is true.
  **X handle:** leave empty until the account exists.
- **Product description (909 characters; limit not published, check on the form):**
  Outlly is a social media publishing workspace for businesses, agencies and creators who post short video. A team uploads a video once, and Outlly drafts the caption, hook and hashtags for each platform, cuts short clips from long recordings, and schedules and publishes through each platform's official API to Instagram, YouTube Shorts, X and LinkedIn. Threads and Facebook Pages publish too, but access may be limited while Meta reviews the Outlly app. Each destination reports its own result, so a failed post is retried on its own. Comments from Instagram, YouTube, X and Threads arrive in one inbox, and analytics show how each post performed where the platform shares the numbers. Higher plans add team seats, multiple workspaces, approvals, review links and client reports. An API, webhooks and an MCP server are on paid plans. TikTok is not available yet, and Outlly does not generate images or videos.
- **Seller description:** the one line above.
- **Software type:** Hosted (cloud, web-based): Yes. On-premise: No. **Licensing:** Proprietary.
  **Languages:** English.
- **Main category:** Social Media Management. G2 decides the category and a product has to meet the category's
  listed requirements, so open the category page, read "What is" > Show More, and ask for it only if every point
  is true of Outlly. Do not ask for monitoring or listening categories: Outlly has neither.
- **Alternatives / competitors (where the form asks):** Buffer, Later, Hootsuite, Metricool, Publer. For the
  clipper: OpusClip.
- **Packages and pricing:** leave the amounts out and link https://www.outlly.com/pricing, or fill them in only
  if you will keep them current. Mark that there is a free plan.
- **Target buyers (my.G2 asks for company sizes, number of users, industries and countries):** small companies
  and agencies; marketing, media and creator businesses; the countries you sell in. Check on the form.
- **Notes field, if there is one:** Not related to Outly or Outllyr.

### Capterra (free listing, now managed through G2)
What changed: earlier notes for this file said Capterra listings go through Gartner Digital Markets. G2 announced
on 29 January 2026 that it was buying Capterra, Software Advice and GetApp from Gartner. On 16 December 2026 the
old Gartner Digital Markets address no longer resolved, and G2's help page (updated 5 December 2026) says the
listings on G2, Capterra, Software Advice and GetApp are all managed from one place: my.G2 > Listings > Manage
Listings. So do G2 first, then open the Capterra tab there. If that tab is missing on a free profile, start from
the vendor link at the foot of capterra.com (not confirmed: the site blocks automated reading).

G2 asks for a different description on each marketplace, in English, so this one is not a copy of the G2 one.
- **Product name:** Outlly
- **Description (824 characters; limit not confirmed, check on the form):**
  Outlly helps small marketing teams, agencies and creators get short videos published without rewriting the same post for every network. Upload one video and Outlly writes a first draft of the caption, hook and hashtags for each platform, which you edit before anything goes out. Pick a time on the calendar or post now. Outlly publishes to Instagram, YouTube Shorts, X and LinkedIn, and to Threads and Facebook Pages where access is open (Meta is still reviewing the Outlly app). If one destination fails, you see which one and retry only that one. The clipper turns a long recording into short clips with subtitles. One inbox collects comments, and reports show results per post where the platform shares them. Agencies get multiple workspaces, approvals and client reports on the higher plans. TikTok is not supported yet.
- **Short description, if the form has one:** the short description above (149 characters).
- **Features (tick only these; names differ by category, check on the form):** post scheduling, automated
  publishing, multi-account management, content calendar, content management, AI text drafting, video clipping,
  subtitles, comment management, reporting and analytics, approval workflow (higher plans), collaboration (higher
  plans), API (paid plans).
- **Do not tick:** social listening, brand monitoring, ad management, influencer search, image generation, TikTok.
- **Categories (names not confirmed, pick the closest):** Social Media Management as the main one; Social Media
  Marketing and Video Editing as the others if the form allows more than one.
- **Deployment:** cloud, web-based. **Free version:** yes.
- **Screenshots:** the same three as Product Hunt.
- The same listing feeds Software Advice and GetApp, so there is nothing separate to write for them.

## After each listing goes live

- Open the listing signed out and check the link goes to https://www.outlly.com (with www, with https).
- Send me the X and Instagram profile URLs once those accounts exist, so they join LinkedIn and YouTube in the
  site's structured data.
- In about two weeks, Search Console > Links should show more than the two Pinterest links.
- When /integrations changes (TikTok opens, or Meta finishes its review), update the platform lines in this file
  and in every live listing on the same day.

## Field limits: what was confirmed on 16 December 2026

| Site | Field | Limit used here | How it was checked |
|---|---|---|---|
| Product Hunt | Tagline | 60 characters | Two launch guides by others agree. Product Hunt's own pages block automated reading. Check on the form. |
| Product Hunt | Description | Under 250 characters | Sources disagree (260, or 500 with 250 shown). Check on the form. |
| Product Hunt | Topics | Up to three | One launch guide. Check on the form. |
| Product Hunt | First comment | First 800 characters shown | One launch guide. Check on the form. |
| SaaSHub | Tagline, description, categories | None stated | Rules page read; the form is behind a sign-in. Check on the form. |
| G2 | Product description, categories | None stated | G2's help pages give no character limit. Check on the form. |
| Capterra | Description, features, categories | None stated | capterra.com blocks automated reading. Check on the form. |
| AlternativeTo | All fields | None stated | Site blocks automated reading. Check on the form. |
| LinkedIn, X, Instagram | Tagline 120, bio 160, bio 150 | Carried over from 3 December | Not rechecked. |
| BetaList | Not used any more | | |
