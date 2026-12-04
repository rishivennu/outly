# Off-site listings: copy to paste

Written 3 December 2026 (R1358). Search Console showed two external links to outlly.com, both from Pinterest, and
every search that found the site was a misspelling of the name. Google has no outside signal that Outlly is a
product. The pages on the site are fixed; this file is the part only the owner can do, because every listing needs
a sign-in.

## Update, 4 December 2026 (R1367): one description everywhere

The site now describes Outlly with one sentence, and AI search engines repeat whatever they find most often. Use
the same words on every outside profile and listing, including the two that already exist (LinkedIn, YouTube).
These replace the tagline, one line and short description further down wherever a form has room.

**Tagline (25 characters):**
The Content Growth Engine

**One line (187 characters), word for word as on the site:**
Outlly is an AI-powered content growth platform that helps creators, businesses and agencies create, adapt, publish, manage and understand social media content across supported platforms.

**Short description (149 characters):**
Outlly is the content growth engine for creators, businesses and agencies: AI captions, clips from long videos, scheduling, publishing and analytics.

**Second paragraph, where there is room:**
You upload a video once. Outlly drafts the captions, adapts them for each platform, cuts short clips from long
videos, schedules and publishes to Instagram Reels, YouTube Shorts and X, and shows how each post performed.

**Pages to link:** https://www.outlly.com/features, https://www.outlly.com/pricing, https://www.outlly.com/about,
https://www.outlly.com/compare (now six comparisons: Buffer, Later, Hootsuite, Metricool, Publer, OpusClip).

**Spelling:** Outlly, two l's. Other products are called Outly and Outllyr; where a form has a notes field, say
"not related to Outly or Outllyr".

Sign-up was open on the live site on 4 December 2026 (the waitlist switch is off). If that is the intended state,
every "Join the waitlist" and "Waitlist is open" line below becomes "Start free", SaaSHub and Product Hunt are no
longer blocked, and BetaList (a site for products that are not open yet) no longer fits.

The rules under "Everything below matches the product as it is today" still hold.

## Status (3 December 2026, R1360)

| Where | State | Link or what is left |
|---|---|---|
| LinkedIn company page | Done. The page already existed; tagline, About and industry now use the copy below. | https://www.linkedin.com/company/outlly |
| YouTube channel | Done. New channel with the logo, description and website link. | https://www.youtube.com/@outlly |
| X | Not created. x.com/outlly showed no account on 3 December. | Sign up (needs an email code, a password and a date of birth), then use the block below. |
| Instagram | Not created. instagram.com/outlly showed no account on 3 December. | Same as X. Make it a Business account. |
| Bing Webmaster Tools | Done. Site imported from Search Console, sitemap read (35 URLs). | Sign in with the Google account at bing.com/webmasters. |
| AlternativeTo | Account made with Google sign-in; the listing form opens after the email is confirmed. | Click the link AlternativeTo emailed, then add the application with the block below. |
| BetaList | Draft made. BetaList now charges to be featured. | Open the claim link, add one screenshot, pick a plan. |
| SaaSHub | Not submitted. It refuses products that only have a waitlist and asks that a person submits. | Submit when sign-up opens. |
| Crunchbase | Not submitted. | Needs the legal name, headquarters and founding date. |
| Product Hunt | Not submitted. | When sign-up opens. |

The two profiles that exist are in `SOCIAL_PROFILES` (`lib/marketing/site-jsonld.ts`). Add X and Instagram there
when they exist.

Everything below matches the product as it is today. Keep it that way when you edit:

- Outlly publishes to Instagram Reels (Business or Creator accounts), YouTube Shorts and X. Nothing else.
- The inbox has comments, and direct messages for Instagram only.
- The free plan covers Reels and Shorts. X is on paid plans. Team seats are on the higher plans.
- No prices and no user numbers in listings. Plans change in the admin; numbers go stale.
- Character limits below are the ones each site used when this was written. If a form refuses a line, trim it.
- The site is in waitlist mode. Lines that say "Join the waitlist" become "Start free" the day sign-up opens.

## Order to do them in

1. **Brand profiles first** (LinkedIn company page, X, Instagram, YouTube). They are free, they rank for the name
   within days, and Google uses them to tie the name to the site. Use the same name, logo and one-line description
   on all four. Logo: `public/brand/avatar-512.png`.
2. **Tell the site about them.** Each profile that exists goes into `SOCIAL_PROFILES` in
   `lib/marketing/site-jsonld.ts`, which adds it to the home page's structured data (`sameAs`). LinkedIn and
   YouTube are in; send the X and Instagram URLs when those accounts exist.
3. **Directories that list alternatives.** AlternativeTo now; SaaSHub when sign-up opens (it refuses products
   that only have a waitlist). People search "Buffer alternative"; these sites rank for it, and each listing
   links back.
4. **Crunchbase.** One more place that confirms the company exists.
5. **BetaList now, Product Hunt later.** BetaList is for products with a waitlist, which is where Outlly is, and
   it charges to be featured: decide whether the plan price is worth one newsletter mention. Save Product Hunt for
   the day sign-up opens: a launch that ends on a waitlist form wastes the one good day you get.
6. **Bing Webmaster Tools** (not a listing, but the same sitting): sign in at bing.com/webmasters (a Google
   account works), choose "Import from Google Search Console", pick outlly.com. Bing lists the site as
   `https://outlly.com/` and still reads the www sitemap. Bing's index also feeds DuckDuckGo and, in part, ChatGPT
   search.

Skip paid directory bundles and "submit to 500 sites" services. They add links Google ignores or counts against you.

## The blocks, reused everywhere

**Name:** Outlly

**Tagline (48 characters):**
One upload becomes a Reel, a Short and an X post

**One line (122 characters):**
Outlly turns one video upload into an Instagram Reel, a YouTube Short and an X post, each with its own AI-written caption.

**Short description (241 characters):**
Upload a video once. Outlly writes the caption, hook and hashtags for Instagram Reels, YouTube Shorts and X, drafts a separate Shorts title, schedules all three and shows what happened on each one, so a failed post can be retried on its own.

**Long description:**
Outlly is a publishing workspace for short video. You upload once, and it prepares the post for three places:
Instagram Reels, YouTube Shorts and X. The caption, hook and hashtags are written by AI for each destination, and
the Shorts title and description are drafted separately from the social caption. You schedule from one calendar,
and each destination reports its own result, so if X fails and the Reel went out, you retry only X.

After publishing, Outlly shows views and engagement per post where the platform shares them, and brings the
comments on your Reels, Shorts and X posts into one inbox with suggested replies. Source files stay in a media
library, linked to the posts made from them.

Outlly is built for creators posting short video to those three places. It does not publish to TikTok, LinkedIn,
Facebook or Pinterest, and its inbox has no DMs. The free plan covers Reels and Shorts; X is on the paid plans.

**Features (pick five where a form asks):**
- One upload to Instagram Reels, YouTube Shorts and X
- AI captions, hooks and hashtags written per destination
- A separate title and description for Shorts
- One calendar for scheduling
- Per-destination status, with retry for only the one that failed
- One inbox for comments, with suggested replies
- Media library linked to your posts

**Categories / tags:** Social media scheduling, Social media management, Creator tools, Video marketing,
AI writing, Content calendar

**Alternative to (where a form asks):** Buffer, Later, Metricool, Hootsuite. The honest comparisons are at
https://www.outlly.com/compare and say where each of those is the better choice; link to them rather than
claiming "better than".

**Website:** https://www.outlly.com
**Contact:** rishi@outlly.com
**Founder:** Tejeswara Naidu Vennu

## Brand profiles

### LinkedIn company page
- **Name:** Outlly
- **Tagline (116 of 120 characters):**
  Publishing workspace for short video: one upload to Instagram Reels, YouTube Shorts and X, with AI captions for each
- **Industry:** Software Development. **Size:** whichever is true of 0-1 and 2-10. **Type:** Privately held.
- **About:** the long description above, then:
  `See the step-by-step guides at https://www.outlly.com/guides and the comparisons at https://www.outlly.com/compare.`
- **Website button:** https://www.outlly.com

### X profile
- **Name:** Outlly
- **Bio (141 of 160 characters):**
  Upload once. Publish to Instagram Reels, YouTube Shorts and X, with AI captions written for each. Schedule, publish, track. Waitlist is open.
- **Link:** https://www.outlly.com

### Instagram profile (make it a Business account, category "Software")
- **Name:** Outlly
- **Bio (123 of 150 characters):**
  One upload. A Reel, a Short and an X post, each with its own AI caption.
  Schedule, publish, track.
  Join the waitlist below.
- **Link:** https://www.outlly.com

### YouTube channel
- **Name:** Outlly
- **Description:** the one line above, a blank line, then:
  `How-to guides: https://www.outlly.com/guides`
  `Compare with Buffer, Later, Metricool and Hootsuite: https://www.outlly.com/compare`
  `Contact: rishi@outlly.com`
- **Links section:** Website, https://www.outlly.com

The episode channel (bizwithrishi) is a personal channel. Do not list it as an Outlly profile; add Outlly's link in
its description instead: `Made with Outlly: https://www.outlly.com`.

## Directories

### AlternativeTo (alternativeto.net, "Add application")
- **Name:** Outlly
- **Short description:** the one line above.
- **Description:** the long description above.
- **Platforms:** Web. Add Android only after the app is public on Google Play.
- **License:** Freemium.
- **Alternative to:** Buffer, Later, Metricool, Hootsuite.
- **Tags:** social-media-scheduling, instagram-reels, youtube-shorts, ai-captions, content-calendar.

### SaaSHub (saashub.com, "Submit a product"): when sign-up opens
SaaSHub's rules refuse "landing pages with an email form for a waiting list" and products that are not released,
and ask that a person, not an automated tool, sends the form. Use this block the day sign-up opens.
- **Tagline:** the tagline above.
- **Description:** the short description above.
- **Categories:** Social Media Tools, Social Media Marketing, Content Marketing.
- **Competitors:** Buffer, Later, Metricool, Hootsuite.

### Crunchbase (crunchbase.com, "Add new profile", Organization)
- **Short description:** the one line above.
- **Full description:** the long description above.
- **Categories:** Social Media Management, Software, Artificial Intelligence, Video.
- **Headquarters, founded date, legal name:** fill in from the company's registration; they are not in the repo and
  should not be guessed.
- **Founder:** Tejeswara Naidu Vennu, linked to the LinkedIn profile.

### BetaList (betalist.com, "Submit your startup")
- **Pitch (75 characters at most, no product name):** the tagline above.
- **Description (700 characters at most):** the short description above, then the second paragraph of the long one.
- **Topics:** social-media-management, content-scheduling, short-form-video, creator-tool, ai-copywriting.
- **Link:** https://www.outlly.com. **Icon:** the logo. **Screenshot:** one is required before paying.
- BetaList charges to be featured (Lite, Standard or Premium; the price shows when you pick). Declined
  submissions are refunded.

### Product Hunt (when sign-up opens)
- **Name:** Outlly
- **Tagline (48 of 60 characters):** the tagline above.
- **Description (241 of 260 characters):** the short description above.
- **Topics:** Social Media, Marketing, Artificial Intelligence.
- **First comment from the maker** (edit to sound like you):

  > I make short videos, and getting one out meant writing three captions, three titles and checking three apps to
  > see if it went up. Outlly is the tool I wanted: upload once, it writes the caption for Reels, Shorts and X,
  > posts all three and tells me which ones went through.
  >
  > It only does those three places. If you need LinkedIn or TikTok, Buffer or Later will suit you better, and the
  > comparison pages on the site say so. I would like to hear what breaks for you.

## After each listing goes live

- Open the listing signed out and check the link goes to https://www.outlly.com (with www, with https).
- Send me the X and Instagram profile URLs once those accounts exist, so they join LinkedIn and YouTube in the
  site's structured data.
- In about two weeks, Search Console > Links should show more than the two Pinterest links.
