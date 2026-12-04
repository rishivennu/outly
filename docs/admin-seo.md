# Admin: SEO and AI search

`/admin/seo`, in the Content Studio group. Area `seo`: super admins and the marketing lead. The page is
`app/admin/(panel)/seo/page.tsx`; every route under `app/api/admin/seo/` goes through `adminRoute("seo", ...)`.
Tabs are in the URL (`?tab=`), like Infrastructure & Costs.

Nothing on this page edits public copy. Static pages stay in code, so a change to what Outlly claims goes through
code review and the copy tests. The only things the admin can change here are the crawler switches and the AI
visibility log.

## Tabs

### Pages (`?tab=` empty or `pages`)
- What: every public page with its last check: status code, title and its length, meta description and its
  length, canonical, robots meta, number of h1, og:image, JSON-LD types, word count, internal links out and in,
  and a list of problems (missing or duplicate title or description, title over 60 or description over 160
  characters, no canonical or one pointing elsewhere, zero or several h1, no og:image, under 300 words, noindex on
  a page that should be indexed, JSON-LD that does not parse, a redirect).
- Data: **Run check** (`POST /api/admin/seo/check`) loads the pages one at a time from the public site
  (`siteUrl()`), or, outside production only, from the request's own origin when that is localhost. The list is `publicPaths()` from
  `lib/marketing/public-pages.ts` (after the Landing page switches) plus the newest published articles, at most
  80 pages, 6 seconds each, and the run stops taking new pages after 70 seconds (Cloudflare closes a request at
  100). The parser is `lib/seo/page-check.ts`. The result is one JSON row in the `Setting` table, key
  `seo:snapshot`; the page shows when it ran.
- Each row says where its text lives (a page file, `lib/marketing/guides.ts`, `lib/marketing/compare.ts`, or
  Admin > Blog library for articles).

### Product knowledge (`?tab=product`)
- What: the entity definition, value proposition, pillars, feature table (name, pillar, status, plans,
  platforms, limits), limitations and the question-and-answer list.
- Data: `lib/marketing/product.ts`, read only. Plan numbers come from Admin > Pricing, platform switches from
  Admin > Social platforms.

### Structured data (`?tab=schema`)
- What: per page, the JSON-LD types found against the types expected (`PUBLIC_PAGES[].schema`; articles expect
  Article and BreadcrumbList), parse errors, missing required fields and any `aggregateRating` or `review`
  (Outlly publishes none).
- Data: the same snapshot. Validator: `lib/seo/schema-check.ts`. Required fields: Organization (name, url,
  logo), WebSite (name, url), SoftwareApplication (name, applicationCategory, operatingSystem, offers), Article
  and BlogPosting (headline, datePublished, author, image), BreadcrumbList (itemListElement), FAQPage
  (mainEntity, each with question and answer text), HowTo (name, step). Only the page's own top-level nodes are
  held to these; nested references (a publisher, a list of posts) are not.

### AI discovery (`?tab=ai`)
- Discovery files: status and size of `/robots.txt`, `/sitemap.xml` (with its URL count), `/llms.txt` and
  `/llms-full.txt`, from the last check.
- Crawler policy: the known search and AI crawlers (`lib/seo/crawlers.ts`), what each is for (search index, AI
  answers with links, AI training) and an Allow switch. All are allowed by default. A blocked crawler gets its
  own `Disallow: /` group in `app/robots.ts`; the site-wide rule (`Disallow: /api/`), the sitemap and host lines
  do not change. Googlebot and Bingbot cannot be blocked here. The switch is stored in the settings key `seo`
  (`blockedBots`); if that cannot be read, robots.txt falls back to the site-wide rule alone. Each change is
  written to `AuditLog` (targetType `seo`). robots.txt is a request to a crawler, not a lock.
- IndexNow: submits the public URL list through the existing client (`lib/blog/indexnow.ts`). Needs
  `INDEXNOW_KEY`.

### Content (`?tab=content`)
- Thin pages, pages with no internal links in or out (among the checked pages), pages with no FAQ block and no
  question headings, published articles without a meta description or a cover image (og:image from the last
  check), and the guides and comparison pages with the oldest "last updated" dates.
- Data: the snapshot, the `BlogPost` table, `GUIDES` and `COMPARE_PAGES`.

### Search and analytics (`?tab=search`)
- Search Console: clicks, impressions, CTR, average position, top queries and top pages for the last 28 full
  days. Data runs two to three days behind. Cached for six hours in the `Setting` row `seo:gsc`; **Refresh**
  forces a new read. A failed read is not retried on every page load for 15 minutes.
- Connection: a Google service account. Env names (values never go in the repo):
  - `GSC_SERVICE_ACCOUNT_JSON`: the whole key file Google gives you, as one value.
  - `GSC_SITE_URL`: the property exactly as Search Console names it, for example `sc-domain:outlly.com`.
  Steps: create the service account and turn on the Search Console API in Google Cloud, create a JSON key, add the
  account's email as a user (Restricted) on the property in Search Console, set both values on the server,
  redeploy. The server signs a JWT with `node:crypto` (scope `webmasters.readonly`) and calls the REST API with
  `fetch`; code in `lib/seo/gsc.ts` and `lib/seo/gsc-cache.ts`.
- AI referrals: PostHog pageviews in the last 30 days by `$referring_domain` for ChatGPT, Perplexity, Gemini,
  Copilot, Claude, You.com, Phind and DuckDuckGo (labelled "DuckDuckGo, all": its AI answers and normal results
  send the same referrer), with the main search engines for scale. Query in `lib/seo/ai-referrals.ts`, run through
  `runHogQL` in `lib/analytics/posthog-report.ts`. PostHog loads only after cookie consent, so these count only
  visitors who accepted analytics. Needs `POSTHOG_PERSONAL_API_KEY` and `POSTHOG_PROJECT_ID`.

### AI visibility log (`?tab=ai-visibility`)
- Manual. No AI assistant offers an API for this that Outlly may use. For each test question
  (`AI_TEST_QUESTIONS` in `lib/marketing/product.ts`, or another question) and assistant (ChatGPT, Gemini / Google
  AI Mode, Perplexity, Copilot, Claude, Brave), a person records the date, whether Outlly was mentioned, accuracy
  (accurate, partly, wrong), the features named, the sources cited, what was missing or wrong, and a note.
- Shows the newest result per question and assistant as a grid, the mention rate by month, the history and a CSV
  export (`GET /api/admin/seo/visibility?format=csv`).
- Model `AiVisibilityRun` (both Prisma schema files). Nothing is seeded. Only a super admin can remove an entry;
  every create and delete is written to `AuditLog`.

## What is manual
- Running the page check (the button; there is no schedule).
- Every row of the AI visibility log.
- Connecting Search Console (the env values and the user on the property).
- Fixing what the checks find: page text in code, article fields in Admin > Blog library.
