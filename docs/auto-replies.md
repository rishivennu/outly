# Keyword auto-replies (R1455)

A creator picks words. When someone comments one of them on Instagram, Outlly replies under the comment and sends the
person a private message (Instagram's "private reply") with an optional link button. It works like SuperProfile's
auto DM. Paid plans, no monthly count: the matching is plain text, no AI, so a reply costs only the API call. The
Outlly Agent's AI replies keep their own monthly caps; these do not touch them.

## Switch

Admin > Social platforms > Instagram > "Keyword auto-replies" (`platforms.instagram.autoReplies`, unset = off).

- Off: only a studio owned by a super admin can use it, on any plan, so the flow can be tried on a real account.
  Everyone else sees "not open on Outlly yet" and the Agent page shows no link to it.
- On: every paid plan (any plan that is not Free, including gifts and admin plans). A Free studio sees the plan offer.

Pricing and marketing copy do not mention it yet. Change them when the switch goes on.

## Where

- Studio: its own section, Auto-replies (`/auto-replies`, R1464), right after Inbox in the sidebar, the dock, the phone
  menu and search. It shows only while the switch is on (or to a super admin's studio). The old
  `/agent/auto-replies` address redirects there. Owners and managers change rules; editors read only.
- Code: `lib/auto-replies/core.ts` (pure rules and limits), `access.ts`, `store.ts`, `engine.ts`.
- API: `GET/POST /api/auto-replies`, `PATCH/DELETE /api/auto-replies/<id>`, `GET /api/auto-replies/posts?account=<id>`,
  and the public click link `GET /api/go/<hitId>`.
- Tables: `CommentRule` (a rule) and `RuleHit` (one answered comment; unique per account and comment).

## A rule

1. Posts: one specific post or reel, the next post (the first one published after the rule is saved), or any post.
2. Trigger: keywords (up to 20, whole words or phrases, any case, so "guide" answers "Guide pls" but not "guided"), or
   any comment. Indian scripts match whole words too.
3. Public reply: up to 3 versions (140 characters each), one picked at random.
4. Message: up to 1000 characters, or 640 with a button. Button: a label (20) and an https link.

Only one rule answers a comment: a rule for that post beats a next-post rule, which beats an any-post rule; a keyword
rule beats an any-comment rule; then the oldest. Up to 50 rules per account.

## How it runs

1. The Meta webhook delivers a comment. Once Meta has its answer, `enqueueComments` matches it and writes one
   `RuleHit`. Skipped: our own
   comments, replies inside a comment thread, comments over 7 days old, comments from before the rule was switched on,
   practice accounts.
2. `processHits` sends it right after the webhook answers, and the minute sweep picks up anything left: the message
   first, then the public reply.
3. Every 15 minutes per rule, a backup read of the rule's posts finds comments the webhook did not deliver.

Never sent twice: a part is marked "trying" before the call, and a send cut off half way (restart, crash) is marked
"unknown" and not sent again. A message whose answer was lost (no reply, a server error) is tried again; if Meta then
refuses it, the first one most likely arrived, so it is marked "unknown" (not failed) and the public reply still goes.
A refused button is sent once more as text with the link under it.

Retries: a rate limit or an outage is tried again after 1, 5, 15 and 60 minutes, never past 7 days from the comment.
A message Instagram does not allow is not retried, and the public reply is then left out (it usually says "check
your DMs").

Limits per account: 500 messages an hour (Meta allows 750; past it the message waits a few minutes) and 200 public
replies an hour (past it the public part is left out and the message still goes).

## Button taps

The button opens `/api/go/<hitId>`, which counts the tap (not link previews or bots; once an hour per message) and
redirects to the creator's link. An unknown id goes to the home page. One address may open 120 links a minute.

Editing a rule's words or posts, or switching it back on, means it answers comments from then on, not older ones.

## Dashboard (R1464)

The top of the page is an overview for the last 7 or 30 days (a two-way choice, arrow keys move it): comments matched,
messages sent, public replies and button taps, each with the change on the period before, and the share of messages
whose button was tapped. A bar per day shows comments matched with the part that got a message in lime; arrow keys
walk the bars and a line above reads the day out. Days follow the owner's time zone (`summarize()` in `core.ts`;
`autoRepliesHome()` reads the last 61 days of `RuleHit`). Below it, the rules and the latest answers sit side by side
on a wide screen.

## Pricing copy (R1455b)

While the switch is on, `listPlans()` marks every paid plan `keywordReplies`, so the plan cards (home page, /pricing,
Billing) show "Keyword auto-replies and DMs on Instagram comments" right after the Outlly Agent line, /pricing lists
them under Extras, and Pip's plan brief names them. Switching it off takes those away on the next request (saving the
switch revalidates the pricing pages). The feature catalogue (`lib/marketing/product.ts`, `keyword-replies`), the
workflow feature page and the inbox guide describe the feature whatever the switch says.

## Not in this version

Follow gate (message only followers), email capture, timed follow-ups, Facebook, stories and live comments, and
stopping it from the Agent's Stop button (each rule has its own switch).
