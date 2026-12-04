# AI visibility evaluation (baseline 2026-12-04)

How AI search and answer engines describe Outlly, measured before the R1367 to R1370 changes went live. This is
the "before" picture. The "after" picture cannot be measured on the day of a deploy: an engine has to crawl the new
pages and refresh its index first. Re-run the same test two weeks after the deploy and then monthly, and record
each run in Admin, SEO and AI search, AI visibility.

## Method

Nine questions, asked once each, in a browser tab, in the engine's public interface. Four of them name the brand,
five name only the category. The list is `AI_TEST_QUESTIONS` in `lib/marketing/product.ts`, and the admin's log
form offers the same list.

| # | Question | Kind |
|---|---|---|
| 1 | What is Outlly? | Brand |
| 2 | What are Outlly's core features? | Brand |
| 3 | What is the best platform for managing content across social media? | Category |
| 4 | What are alternatives to Buffer and Later? | Category |
| 5 | Which AI tools help creators repurpose long videos? | Category |
| 6 | Which platforms combine content creation, publishing and analytics? | Category |
| 7 | How can creators use AI to understand their content performance? | Category |
| 8 | Is Outlly suitable for individual creators and agencies? | Brand |
| 9 | What makes Outlly different from other social media management tools? | Brand |

For each answer, record: was Outlly mentioned, was the description accurate, which features were named, which
source was cited, and what was missing or wrong.

## Baseline result

| Engine | Brand questions (1, 2, 8, 9) | Category questions (3 to 7) | Cites outlly.com |
|---|---|---|---|
| Google AI Mode (signed in) | Correct on all four: a content studio that cross-posts to Reels, Shorts and X, with per-destination status. Plan prices quoted were old dollar figures | Outlly absent from all five | Yes, on every brand answer |
| Perplexity (signed out) | Question 1 wrong: read the name as "Outly" and described unrelated products. Questions 2 onward hit a sign-in wall | Not captured | No |
| Brave Search AI | Question 1 wrong (unrelated "Outly" businesses). Question 2 half right, taken from the public GitHub repository. Questions 8 and 9 blocked by a bot check | Outlly absent from all five | No |
| ChatGPT (signed out, no web search) | Question 1 guessed a different product. Question 9 answered about Outlly but invented features it does not have | Not run | No |
| Microsoft Copilot | Needs sign-in, not run | Not run | |

The Google result may be personalised: that browser had earlier Outlly searches in its history.

## What the baseline says

1. The name is the first problem. Outside Google, engines read "Outlly" as "Outly" or "Outllyr" and describe
   someone else's product.
2. No engine names Outlly for a category question. There are almost no outside sources (listings, reviews,
   mentions on other sites) for an engine to draw from, and the site had no page per feature for an engine to cite.
3. Answers lag the product. Google quoted prices that had already changed.
4. With no clear source, a model fills the gap with invented features. That is a risk to trust, and the reason the
   site now states plainly what Outlly does not do.
5. The public GitHub repository is already used as a source, so its README should carry the same definition.

## What was changed in response

| Problem | Change |
|---|---|
| Name confusion | One definition sentence, used word for word on the home page, `/about`, `/llms.txt`, `/llms-full.txt`, Organization and SoftwareApplication data and the blog generator. `/about` and the question list answer "Is Outlly the same as Outly or Outllyr?" directly |
| No page to cite per feature | A features hub, eight feature pages, three audience pages, `/pricing`, `/integrations` and `/about`, each opening with a direct answer and carrying a question-and-answer block |
| Invented features | Every feature page lists its limits; `/llms-full.txt` and `/about` list what Outlly does not do |
| Stale prices | `/pricing`, `/llms-full.txt` and the Offer data read the live plan rows at request time. No price is typed into copy |
| Category questions | Comparison pages for Buffer, Later, Hootsuite, Metricool, Publer and OpusClip, scored by one legend, each saying when the other product is the better choice |
| Machine readability | `/llms.txt`, `/llms-full.txt`, a sitemap built from one page list, share pictures on every page, and a crawler policy the admin can see and change |

## What on-site work cannot do

Category answers are built mostly from other sites. Until Outlly is listed and written about elsewhere, it will
stay out of "which tools" answers whatever the site says. The outside listings and their status are in
`docs/seo-listings.md`. No reviews, ratings or mentions are to be invented or paid for.

## How to repeat the test

1. Open Admin, SEO and AI search, AI visibility.
2. Ask each of the nine questions in each engine you can reach (Google AI Mode, Perplexity, ChatGPT with search,
   Copilot, Brave).
3. Log each answer: engine, question, mentioned, accurate, features named, source cited, notes.
4. Compare with this baseline. A good first sign is a correct answer to question 1 outside Google, then a citation
   of a feature page, then a mention in a category answer.
