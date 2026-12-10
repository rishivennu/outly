# SEO, GEO and AI search: audit and change record (rounds R1367 to R1370, 2026-12-04)

What was found on the public site, what was changed, how it was checked, and what is still open.
Companion files: `docs/feature-inventory.md` (what the product really does), `docs/ai-visibility-report.md`
(how AI engines describe Outlly), `docs/admin-seo.md` (the admin section), `docs/COMPETITORS.md` (comparison
sources), `docs/seo-listings.md` (outside listings).

## 1. In short

Before this work the public site was one long home page, ten how-to guides, four comparison pages, a blog and the
legal pages. It had no page per feature, no pricing, integrations or about page, no product data for search
engines beyond a home-page FAQ, a share picture on two pages only, and a discovery file (`/llms.txt`) with no long
form. AI engines other than Google did not know the brand, and none named it for a category question.

Now there is one product description in code that every page, both discovery files, the structured data, the
sitemap, the blog generator and the admin read. Seventeen pages were added, every page has a share picture and
full metadata, and the admin has a section that checks all of it on demand.

## 2. What the audit found

### Pages and architecture
- 35 URLs in the sitemap (26 pages and 9 blog URLs) plus `/waitlist`. No broken page and no broken internal link.
- `/features` and `/pricing` were redirects to sections of the home page; a search engine sees such a redirect as
  the home page, so neither could rank or be cited on its own. `/about` and `/integrations` were 404.
- No page answered "who is it for" for creators, small businesses or agencies.

### Metadata
- Titles and descriptions were unique and inside length limits.
- Only the home page and `/help` had a share picture. Guides, comparison pages and articles shared with no image.
- The site-wide fallback title and description still used the older "Create once. Publish everywhere." line.
- The home page's canonical and the sitemap disagreed on the trailing slash (harmless, now consistent).

### Structured data
- Organization and WebSite were on the home page only. There was no SoftwareApplication or Offer data anywhere.
- Article data had no image and no publisher logo.
- HowTo, FAQPage, BreadcrumbList and CollectionPage data on guides and comparison pages was valid.

### Crawling and indexing
- `robots.txt` allowed everything except `/api/`. Private areas answer with a login redirect and a noindex header.
- The sitemap stamped every static page with the time of the request, which tells a crawler nothing.
- `/llms.txt` existed; `/llms-full.txt` was 404.
- `/waitlist` had no canonical and loaded a Google stylesheet that the content security policy blocked.

### Copy accuracy
The product had moved on since some of the copy was written. Corrected in this round:
- Three FAQ answers and two guides said connecting X or another platform needs "a developer app you connect".
  Accounts connect by signing in; Outlly's own apps do the rest.
- A guide said an X post could be text only. At the time an X post always carried a video; text posts to X, Threads, Facebook and LinkedIn shipped later, in R1425.
- Analytics copy did not say that X reports no numbers.
- The Hootsuite comparison overstated its inbox (it starts at the Standard plan).
- The blog generator described Outlly with six older feature names and linked only to home-page sections.

### AI visibility
See `docs/ai-visibility-report.md`. Google answered brand questions correctly; Perplexity, Brave and ChatGPT
confused the name with other products; nobody named Outlly for a category question.

### Performance (measured, not changed in this round)
- Home page, phone profile, lab: Largest Contentful Paint about 3.6 s; layout shift 0.00; long main-thread tasks
  while the page hydrates. Other public pages: 0.9 to 2.5 s.
- The cause is the size of the home page (about 3,900 elements, 18 sections hydrating at once), not images or fonts.
  Fonts are already limited to two preloaded families and the art is SVG and CSS.
- The new pages are plain server-rendered text with no client animation, so they do not add to this.

## 3. What changed

### 3.1 One source of truth
| File | Holds |
|---|---|
| `lib/marketing/product.ts` | The definition, value proposition, seven pillars, every feature with status and limits, what Outlly does not do, audiences, integrations and their status rule, the question list |
| `lib/marketing/product-pages.ts` | The text of the features hub, the eight feature pages and the three audience pages |
| `lib/marketing/page-registry.ts` | Every public page: path, group, structured data it carries, date its text last changed, sitemap priority |
| `lib/marketing/public-pages.ts` | That list after the admin's page switches (comparison pages, workshops) |
| `lib/marketing/meta.ts`, `jsonld.ts`, `site-jsonld.ts` | Metadata and structured data builders shared by every page |

The sitemap, `/llms.txt`, `/llms-full.txt`, the share pictures, the blog generator's link list and the admin's page
check all read the page list, so they cannot name different pages.

### 3.2 Routes

| Route | Before | Now |
|---|---|---|
| `/features` | Redirect to the home section | Hub page: the seven pillars and every feature in a table |
| `/features/ai-content-creation` | none | New |
| `/features/ai-caption-generator` | none | New |
| `/features/social-media-scheduler` | none | New |
| `/features/multi-platform-publishing` | none | New |
| `/features/ai-shorts-clipper` | none | New |
| `/features/social-media-analytics` | none | New |
| `/features/content-intelligence` | none | New |
| `/features/social-media-management` | none | New |
| `/for/creators`, `/for/small-business`, `/for/agencies` | none | New |
| `/pricing` | Redirect to the home section | Page built from the live plan rows: the same cards, a limits table, the extras each plan includes, pricing questions |
| `/integrations` | 404 | Page: supported platforms with what each needs; others shown as rolling out, never as available |
| `/about` | 404 | Page: what Outlly is, who it is for, how the parts connect, what it does not do |
| `/compare/outlly-vs-publer`, `/compare/outlly-vs-opusclip` | none | New, same rules as the other four |
| `/llms-full.txt` | 404 | The long product description for AI crawlers, with live plans |
| `/llms.txt` | Short list | Rebuilt from the page list |
| `/og/<page>.png`, `/og/blog/<slug>.png` | none | Share picture for every page and every article |
| `/sitemap.xml` | Hand-typed list | Built from the page list; a date only where the page's text has one |
| `/robots.txt` | Static rules | Same rules, plus a per-crawler block the admin can switch |
| `/faq` | Redirect to the home section | Unchanged |
| `/admin/seo` and `/api/admin/seo/*` | none | Admin section, see 3.6 |
| `pricing.outlly.com` | Landed on the home section | Lands on `/pricing` |

No existing URL was removed or renamed. The home page keeps every section, and its Features, Pricing and Platforms
sections each gained one link to the full page.

### 3.3 Metadata
Every public page now has a unique title and description, a canonical URL, Open Graph and X card fields and a
share picture (`pageMeta()` in `lib/marketing/meta.ts`). The site-wide fallback title and description use the
new positioning. `/waitlist` is noindex while sign-up is open.

### 3.4 Structured data
| Type | Where |
|---|---|
| Organization, WebSite | Every public page, once, from the marketing layout |
| SoftwareApplication with one Offer per plan on sale | Home page and `/pricing`, prices read from the live plan rows; no offers if the rows cannot be read |
| WebPage, BreadcrumbList, FAQPage | Feature, audience, pricing, integrations pages |
| HowTo | Guides, and the four feature pages that describe a process |
| AboutPage | `/about` |
| ItemList | `/features` |
| Article with image and publisher logo, BreadcrumbList | Articles |
| CollectionPage | `/guides`, `/compare`, article categories |

There is no rating, review or award data anywhere, because there are none to show. A test fails the build if one
appears.

### 3.5 Discovery files
- `/llms.txt`: the definition, the platforms by status, and a link to every public page by group.
- `/llms-full.txt`: the definition, value proposition, every pillar and feature with its limits, platforms,
  the live plans, the question list, what Outlly does not do, and the page links.
- Both are generated per request from the same data as the pages and say so with a date.

### 3.6 Admin: SEO and AI search
`/admin/seo` (super admins and the marketing lead), documented in `docs/admin-seo.md`. Seven tabs: Pages,
Product knowledge, Structured data, AI discovery (files, crawler switches, IndexNow), Content, Search performance,
AI visibility log. It checks the live site on demand and stores the last result. It edits no public copy.

### 3.7 Blog generator
New articles describe Outlly with the current feature names and the one definition, and may link to the feature,
audience, guide, comparison and about pages (only pages that are switched on). Settings an admin wrote by hand are
kept; only lines still equal to the old defaults move to the new ones.

### 3.8 Smaller fixes
- Footer: five groups, with the features, integrations, pricing, audience and about pages.
- The help assistant now answers a question typed exactly as the help centre words it, even if every word is a
  common one ("What is Outlly?").
- The content security policy allows the Google sign-in stylesheet.
- The home page's Platforms section, the "Publishes to" strip, the trust count and the help assistant now call a
  platform live by the same rule as the feature pages (`publicLive()` in `lib/marketing/product.ts`). Saved app keys
  alone no longer make a platform "live" in public; see section 8, question 1.
- Saving a page switch in the admin now refreshes the sitemap at once. Before, a page that was switched off stayed
  in the sitemap for up to five minutes.
- One older help-centre answer still held long dashes in the database; it moves to the current wording once, like
  the three connection answers. An answer an admin wrote is left alone.

## 4. How it was checked

| Check | Result |
|---|---|
| Type check (`tsc --noEmit`) | No errors |
| Whole test tree, 423 files, one file at a time | 14 files failed on the first pass. Seven were real and are fixed (list below). Seven were timing failures while two runs shared the machine; each passes on its own. |
| Every test file that touches a module edited after that run began (72 files), on the final tree | 71 passed. One (`audit-pip`) hit two 5-second timeouts while the build was running beside it, and passes on its own (28 of 28). |
| Production build on a local machine | Builds |
| Page check on that build (`/sitemap.xml` walked page by page) | 48 pages: every one answers 200 with a unique title and description, a canonical URL, Open Graph and X card fields, one main heading, one Organization and one WebSite node, no rating data, and a share picture that loads as a PNG. 55 internal links, none broken. Both discovery files link every page in the sitemap. |
| Browser, four widths (375, 768, 1024, 1280 px), ten pages | No sideways scroll, no console errors, footer readable at each width |
| Admin section in a browser | Run check finished in under 10 seconds; all seven tabs open; no sideways scroll at 390 px |
| Comparison pages switched off in the admin | The pages answer 404 and leave the footer, `/llms.txt`, `/llms-full.txt` and the sitemap |
| Two independent reviews (code and structure; copy against the code) | Every finding applied; the copy review's owner questions are in section 8 |

The seven real failures and their fixes:
1. The help assistant could not answer "What is Outlly?" (every word is a common word). Fixed in `lib/support/bot.ts`.
2. The admin page's introduction was longer than the one-line rule. Shortened.
3. The AI visibility log used a plain button where the admin uses the shared one. Replaced.
4. Three older tests pinned lines of the hand-typed sitemap (`/partners`, `/delete-account`, guides, comparison
   pages). They now pin the page list. `/partners` keeps its 0.7 priority.
5. The share-picture card types the wordmark as text, which the brand test allows only in named files. The card is
   now a named exception, like the first share picture.
6. A test of the memory reading assumed the runtime always reports at least 1 MB in use. It now holds memory first.
7. A test still expected "text posts are next" in the home copy. That promise was removed (section 2, copy accuracy).

Not checked: real phones (the widths above were browser windows), and rich-result eligibility in Google's own
testing tool, which needs the pages to be live first.

## 5. Search Console and analytics status

| Item | Status |
|---|---|
| Google Search Console property | Exists and is verified. Two validations ("Page with redirect", "blocked by robots.txt") were started on 3 December 2026 and are still running on Google's side. |
| Search numbers inside the admin | Code is in place; not connected. It needs a Google service account in two environment values, `GSC_SERVICE_ACCOUNT_JSON` and `GSC_SITE_URL` (steps in `docs/admin-seo.md`). Until then the tab says so and estimates nothing. |
| Visits from AI assistants | The query is in place (`lib/seo/ai-referrals.ts`): pageviews in the last 30 days whose referrer is ChatGPT, Perplexity, Gemini, Copilot or Claude. It reads PostHog and needs `POSTHOG_PERSONAL_API_KEY` and `POSTHOG_PROJECT_ID`. It counts only visitors who accepted analytics. |
| IndexNow (Bing, Yandex and others) | Working since R1357. The admin can submit the whole public page list with one button. |
| Bing Webmaster Tools | Not checked in this work. IndexNow already tells Bing about new and changed pages. |
| AI answers over time | Manual by design: the admin's AI visibility log stores what each engine answered to the nine test questions on a date. Nothing queries an AI engine automatically. |

## 6. Performance and indexing

- Performance was measured, not changed (section 2). The new pages are server-rendered text and add no client code
  to the home page. The home page's hydration cost is the one real performance item and is listed under "Later".
- Sitemap: 35 URLs before; the public pages, guides, comparison pages, articles and article categories after, built
  from one list. A date is given only where the page's text has one.
- Canonical URLs: every public page names itself, without a trailing slash except the home page.
- Private areas (`/admin`, the studio, `/api`) are closed to crawlers as before. `/waitlist` is noindex while
  sign-up is open.
- AI crawlers (GPTBot, ClaudeBot, PerplexityBot, Google-Extended and others) are allowed by default. The admin can
  block any of them; the switch writes a rule into `/robots.txt`.
- New pages are found through the sitemap and IndexNow. Google decides when to index them; nothing in this work can
  promise a date or a position.

## 7. Completed, incomplete, later

### Completed
- Audit of the product, the public pages, the admin, six competitors and the AI engines' current answers.
- One product description in code, with a verified feature inventory (`docs/feature-inventory.md`).
- Seventeen new public pages; the home page, footer, guides, FAQ and comparison pages corrected.
- Publer and OpusClip comparison pages, with sources and dates. No invented weakness; "unverified" where a page
  did not say.
- Metadata, share pictures and structured data on every public page.
- Sitemap, robots, `/llms.txt`, `/llms-full.txt` from one page list.
- Admin section with seven tabs.
- Blog generator moved to the current product description and page links.
- Tests for all of it (`tests/round-1367-*`, `round-1368-*`, `round-1369-*`, `round-1370-*`).

### Incomplete
- Search numbers in the admin: waiting for the service account.
- Outside profiles (section 11 of the brief): `docs/seo-listings.md` has the one description to use and the status
  of each listing. Product Hunt and SaaSHub were waiting for sign-up to open, which it now has. Crunchbase needs
  company facts. X and Instagram brand accounts do not exist yet.
- About page: no legal name, city or founding date, because none was confirmed.
- AI visibility after the change: the baseline is recorded; the second reading belongs two to four weeks after
  the pages are indexed.
- The four platforms beyond Instagram, YouTube and X stay "rolling out" until their approval is confirmed.

### Later
- Split the home page's hydration so the first screen is interactive sooner.
- One page per integration (`/integrations/instagram` and so on), once each has enough to say that the
  integrations page does not.
- Hindi versions of the main pages, if search demand shows it.
- A public changelog entry for each release, so "what is new in Outlly" has an answer.
- Customer stories, when there are customers who agree to be named. No testimonial is shown before that.

## 8. Questions for the owner

1. **Which platforms are approved and open to everyone?** App keys are saved for all seven. The site now calls
   Instagram, YouTube and X live and TikTok, Threads, Facebook and LinkedIn "switching on once approved", because
   the Threads and Facebook reviews were still in progress on 4 December 2026 and TikTok's and LinkedIn's were not
   confirmed. To mark one as live everywhere, add it to `CONFIRMED_EXTRA` in `lib/marketing/product.ts`.
   Checked again on 4 December 2026 (R1373): Facebook and Threads are still in review. TikTok's developer portal
   needs the owner's login, so its result is not known. LinkedIn's app has "Share on LinkedIn" and "Sign In with
   LinkedIn" added, which need no review, so posting to a member's own profile is open; posting to a company Page
   needs the Community Management API, which is not on the app. `CONFIRMED_EXTRA` stays empty until the owner says
   LinkedIn should be called live (after one real post) and the other three approvals are seen.
2. **Direct messages.** The copy now says the inbox has direct messages for Instagram only, because Meta approved
   Instagram messaging for the Outlly app in November 2026 and the switch is on. If they should not be advertised,
   turn the switch off in Admin, Social platforms, and say so; the copy then goes back to comments only.
   Answered on 4 December 2026: the wording stands.
3. **"Multiple workspaces" and "Shared media library"** were named on the Studio plan card with no code behind them.
   Answered on 4 December 2026: build them. Both shipped in R1373 as the plan perks `workspaces` and
   `shared-library` (see `docs/feature-inventory.md`). Studio includes every perk, so it has both. A plan with its own
   perk list, such as Agency, gets them only when they are ticked in Admin, Pricing.
4. **Company facts** for the About page, the Organization data and Crunchbase: legal name, city, founding date.
   Done in R1373 for what is already on a public record: founded in 2026, based in Vizianagaram, Andhra Pradesh,
   India (`COMPANY` in `lib/marketing/site-jsonld.ts`, shown on /about and in the Organization data). Still open:
   the name the founder wants shown, the exact founding day, and whether the street address may be public.
5. **Search Console service account**, to connect the admin's search numbers. Still open: it needs the owner's
   Google Cloud login to create the account and its key. The site reads `GSC_SERVICE_ACCOUNT_JSON` and
   `GSC_SITE_URL` (`sc-domain:outlly.com`) once they are set on the server; the account needs read access to the
   property in Search Console.
6. **Two statements about what Outlly does not do** were checked against the code and found true, and are worth a
   yes from the owner: it adds no white-label branding to reports or review pages (agencies page), and it does not
   run ads or boost posts (small-business page).
7. **"Invoices land in your inbox the moment you pay"** (pricing note): the invoice email exists in code; delivery
   time was not measured.
