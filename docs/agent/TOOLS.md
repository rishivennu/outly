# Outlly Agent: tool registry

A tool is one named thing the agent can do. The planner can only pick from this list, the engine checks every input
with the tool's own schema, and every tool calls existing Outlly code. The registry is `lib/agent/registry.ts`; the
tools are in `lib/agent/tools/`.

Each tool declares:

- `risk`: none, low, medium or high.
- `sideEffect`: none (reads), internal (changes inside Outlly, such as a draft) or external (something leaves Outlly).
- `approval`: `never`, `always`, or `settings` (the creator's settings decide).
- `timeoutMs`, `maxAttempts`, whether it is safe to repeat, and whether an emergency stop can cancel it while it waits.
- `available(ctx)`: a check that the plan, the settings and the platform allow it right now.

An external tool does nothing without `ctx.approved`, which only the engine can set after a matching approval. The
engine also refuses a result that claims an external action without it.

## Content

| Tool | What it does | Risk | Approval |
|---|---|---|---|
| `analyze_uploaded_video` | Looks at frames of the video (the open tab reads them) and writes what it is about. Stored on the file and reused | none | never |
| `analyze_uploaded_image` | Looks at a photo; first caption, hashtags and alt text. Stored and reused | none | never |
| `generate_hook` | Three opening lines | none | never |
| `generate_caption` | A caption per platform in the creator's voice and brand rules | none | never |
| `adapt_caption_for_platform` | Rewrites one caption for each platform without changing what it says | none | never |
| `generate_hashtags` | Takes hashtags from the captions already written. No extra model call | none | never |
| `generate_subtitles` | Not done by the agent. Answers `not_supported` and points to the caption editor in Create | none | never |
| `generate_thumbnail` | Not done by the agent (Outlly does not generate images). Points to the cover picker in Create | none | never |
| `detect_video_moments`, `generate_short_clips` | Creates a Clipper job and links to it. The Clipper page does the work in the browser | none | never |

## Publishing

| Tool | What it does | Risk | Approval |
|---|---|---|---|
| `list_connected_accounts` | The accounts the agent may use for this task (agent settings and the composer pick), practice accounts marked | none | never |
| `check_platform_capabilities` | What the agent can do per account, and why not | none | never |
| `validate_content_for_platform` | Outlly's own checks: text limits, file format and size, booking clashes | none | never |
| `create_post_draft` | Saves the post as a draft in Create. Nothing is sent | low | settings |
| `schedule_post` | Asks for approval of the exact captions, destinations and time, then books the post | high | always |
| `publish_approved_post` | Asks for approval of the exact captions and destinations, then hands the post to the publisher | high | always |
| `get_post_status` | Waits until every destination has settled, then reports each one: live with its link, failed with the reason, or practice | none | never |
| `cancel_scheduled_post` | Takes a booked post off the schedule. Live posts stay live | low | never |

`publish_approved_post` reports "handed to the publisher", not "published". Only `get_post_status` reports a post as
live, and only for destinations the platform confirmed.

## Community

| Tool | What it does | Risk | Approval |
|---|---|---|---|
| `retrieve_comments` | Reads new comments on published posts into the agent inbox | none | never |
| `retrieve_inbox_messages` | Reads the latest message of each open Instagram and Facebook conversation | none | never |
| `classify_message` | Category and risk: rules first, the model only for what the rules cannot tell | none | never |
| `retrieve_conversation_context` | Earlier replies in the same conversation and the verified brand knowledge | none | never |
| `generate_reply` | Drafts a reply from verified knowledge, then validates it. Nothing is sent | none | never |
| `validate_reply` | Length, links, prices, promises, prohibited terms, repeats | none | never |
| `send_approved_reply` | Sends a reply after approval; on autopilot only when every gate passes | medium | settings |
| `mark_conversation_status` | Resolved, ignored or new, inside Outlly | none | never |
| `escalate_conversation` | Leaves it for the creator and notifies them. Nothing is sent | none | never |
| `monitor_comments` | Checks a post's comments every 15 minutes for up to 72 hours | low | never |
| `reply_to_comments` | Finds the newest post published through Outlly, reads its comments and handles each by the reply mode: a draft, an approval request, or on autopilot a sent reply when every gate passes. Takes no ids (R1451). A post its platform no longer has is skipped for the newest one still up (R1454) | low | never |

The planner is offered `retrieve_comments`, `retrieve_inbox_messages`, `monitor_comments` and `reply_to_comments`.
The tools that work on one inbox item (`classify_message` to `escalate_conversation`) need an id that only exists
once the comments were read, so a plan can never name one. The engine still runs them for the inbox, for approvals
and for runs planned earlier. A plain "reply to the comments on my last post" plans the single `reply_to_comments`
step without a model call. That shortcut is taken only when the ask reads as an order ("reply to...", "can you
answer...", "draft replies...") and every word of it is on a short list of plain reply words; a reply ask with
anything else in it ("in Hindi", a typo, "an older post") is planned by the model. An ask to make something about
replying ("write a post about replying to comments"), a question or a statement about it ("I will reply to the
comments"), another job on the comments (hide, delete, translate) and standing work ("always reply") are not reply
asks at all: they go to the model. "Stop replying to comments" and the usual other ways of saying no replies plan
nothing: `validatePlan` drops `reply_to_comments` and `monitor_comments` from any plan for such an ask, and the
creator is told where the switch is in Agent settings. Every community tool
that reads, drafts or sends follows the accounts and platforms in the agent settings, the one-item tools included;
`mark_conversation_status` only changes a status inside Outlly.

## Analytics

| Tool | What it does | Risk | Approval |
|---|---|---|---|
| `retrieve_post_analytics` | Views, likes, comments, shares per platform, from the platforms. Practice posts have none | none | never |
| `compare_content_performance` | How the creator's posts did per platform over a period | none | never |
| `retrieve_creator_insights` | Overview, best times, formats, top posts, trend | none | never |
| `generate_growth_recommendation` | The creator's current recommendations from Outlly Intelligence | none | never |
| `update_creator_learning_profile` | Records counts from the run for Outlly Intelligence. Never caption or message text | none | never |

Analytics tools read real numbers or say there are none. They never fill gaps. They read only the accounts the
agent may use for the task: the member's scope, the agent settings and the accounts picked in the composer (R1453).

## Scheduling (R1588, `lib/agent/tools/schedule.ts`)

The chat's scheduling tools. Every post comes from Outlly's own database and calendar (never a platform's API),
inside the workspace, the member's account scope and the agent's settings. Every date comes from the pure engine in
`lib/agent/schedule-core.ts`, in the creator's timezone; a model never supplies one. The creator never gives an id:
the task layer fills the inputs from their words and the conversation.

| Tool | What it does | Changes anything |
|---|---|---|
| `list_scheduled_posts` | Scheduled posts, read page by page. `total` counts all of them; `offset` + `next` read lines past the first 30 | No |
| `resolve_account_scope` | The accounts an ask is about (named, else the chat's scope, else all), with the ones needing reconnect or off limits | No |
| `get_calendar_availability` | Day by day, how many posts each account already has and whether a day still has room under a rhythm | No |
| `detect_scheduling_conflicts` | Days over a rhythm per account ("frequency") and posts within 10 minutes of each other ("exact"), told apart | No |
| `generate_redistribution_plan` | A dry run of a spread: new dates in the original order around everything already booked | No |
| `validate_scheduling_plan` | Holds a stored plan against the calendar as it is now (moved by hand? time passed? rhythm still held?) | No |
| `execute_bulk_reschedule` | Stores the spread as ONE preview; the creator approves it once, or Autopilot applies it | Preview only |
| `verify_schedule_changes` | Reads the calendar back after a run: moved, already right, blocked, failed, still over the rhythm, lost or copied | No |
| `rollback_schedule_changes` | Puts the old dates back where the posts still hold the new ones and have not gone out; needs `confirm: true` | Yes, after a yes |

One post going to Instagram, YouTube and Facebook is one content item with three destinations: it is counted once on
each account and never conflicts with itself, and a spread moves its destinations together.

## Engine-internal

Asking for approval, sending a notification and writing an activity event are done by the engine itself. They are not
tools the planner can pick.

## Adding a tool

1. Add the name to `TOOL_NAMES` in `lib/agent/types.ts`.
2. Write the tool in `lib/agent/tools/` with a zod input, an honest `available()` and a `run()` that calls existing
   service code and returns one outcome.
3. If it sends anything outside Outlly: `sideEffect: "external"`, `approval: "always"` or `"settings"`, and write
   `current()` (rebuild the exact action from the database) and, if the creator may edit the text, `edit()`.
4. Add it to the list in `registry.ts` and to the tests.
