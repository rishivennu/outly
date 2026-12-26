# Outlly Agent: architecture

## The idea in one paragraph

A creator sends an instruction. The planner turns it into at most 20 steps; each step names one tool from a fixed
registry. The engine runs the steps one at a time, saving every move to the database, so a run survives a closed tab,
a deploy or a crashed request. A step that would send something outside Outlly (a post, a reply) stops and creates an
approval request that is tied to the exact action. Only after the creator approves that exact action does the tool
run it, through the same code the rest of Outlly uses. Every move writes an activity event.

## Modules (`lib/agent`)

| File | Role |
|---|---|
| `types.ts`, `views.ts` | Shared vocabulary: statuses, outcomes, tool names, JSON shapes of the API. Pure |
| `state-core.ts` | Run and step state machine: allowed moves, run status derived from its steps, retry backoff. Pure |
| `approval-core.ts` | `actionHash`, decision checks (version, expiry, role). Pure |
| `engine-core.ts` | Step picking, approval rules, error to outcome mapping, bounded JSON. Pure |
| `engine.ts` | The runner: create, plan, advance, pause, resume, cancel, answer, retry, approvals, emergency stop, cron sweep, views |
| `planner-core.ts`, `planner.ts` | Instruction to plan. One model call, then validation; a keyword plan when the model is unavailable |
| `registry.ts`, `tools/*.ts` | The tools. See [TOOLS.md](TOOLS.md) |
| `capabilities-core.ts`, `capabilities.ts` | What each connected account can do right now. See [CAPABILITIES.md](CAPABILITIES.md) |
| `policy-core.ts` | Message classification rules, reply validation, autopilot decision. Pure |
| `community.ts` | Reads comments and messages into the agent inbox, drafts, escalates, sends |
| `knowledge.ts` | Brand knowledge the creator wrote and verified |
| `settings-core.ts`, `settings.ts` | Per-workspace settings: reply mode, permissions, hours, daily caps, stop |
| `access.ts`, `usage.ts` | Who may use the agent (plan, admin switch, suspension, stop) and what is left this month |
| `ai.ts` | The only way agent code calls a model: charge the allowance first, refund on failure, count on the run |
| `untrusted.ts` | Fences text written by other people before it goes into a prompt |
| `audit.ts`, `notify.ts` | Activity events and notifications |
| `config.ts` | The admin's global switch and limits (`Setting` row `agent:config`) |
| `admin-core.ts`, `admin.ts` | Admin overview numbers |

## What was reused, not rebuilt

| Need | Existing code the agent calls |
|---|---|
| Sign-in, workspace, team role, account scope | `route()` in `lib/http`, `SessionUser` |
| Save a draft, schedule, unschedule | `lib/posts/compose.ts` (`savePost`, `schedulePost`, `unschedulePost`) |
| Publish | `launchPost` in `lib/services.ts` |
| Read and reply to comments | `lib/inbox.ts` |
| Read and reply to direct messages | `lib/messages/service.ts` (Instagram and Facebook, 24 hour window) |
| Reply slots, so one comment gets one reply | `reserveReply` in `lib/inbox-state` |
| AI | `gemini()` in `lib/ai/creative.ts`, allowance through `chargeAi` / `refundAi`, feature `agent` |
| Captions, hooks | The existing caption and hook generators |
| Short clips | A Clipper job (the Clipper page does the work in the browser) |
| Numbers | Post insights, Pip read-only tools, Outlly Intelligence recommendations |
| Notifications | `recordEvent` in `lib/notify-engine.ts`, new category `agent` |
| Usage counting | `FeatureUse` (features `agent_run`, `agent_reply`), `CostEvent` (feature `agent`) |
| Background work | The existing `/api/cron/sweep` tick. No new worker, queue or scheduler |

## States

Run: `draft -> planning -> (awaiting_info | awaiting_approval | queued) -> running ->
(awaiting_approval | paused | partial | completed | failed | cancelled)`.

Step: `pending -> ready -> running -> done | failed | skipped | cancelled | waiting | waiting_approval | blocked`.

- `waiting`: the step depends on something outside (a post still publishing, a scheduled time, the 72 hour comment
  watch, frames from the open tab).
- `blocked`: final. The platform, the plan or a setting does not allow it; the step says why.
- The run status is always derived from its steps (`deriveRunStatus`), never set by hand.
- `partial` means some steps finished and some did not (failed, blocked or skipped). It is reported as partial,
  never as done.
- `skipped` always means the step did NOT happen: the creator turned its request down, the request ran out, or a
  step it needed did not finish. A skipped step never counts as done, and every step that builds on it is skipped
  too, so nothing runs on missing input.
- A run with nothing done is `failed` when a step failed or was blocked, and `cancelled` when the only reason is
  that the creator turned the request down or let it run out. Only a run whose every step is done is `completed`.

## How a step runs

1. The engine picks the next ready step and claims it with a conditional update on `(id, status, attempts)` plus a
   90 second lease. Two runners claiming the same step: one wins, the other moves on.
2. Before the tool runs, the engine checks, in order: account suspended, admin switch, plan, emergency stop, agent
   switched off in settings, daily action cap, operating hours (external actions only).
3. The tool runs with a timeout and returns one outcome: `ok`, `waiting`, `needs_approval`, `needs_info`,
   `needs_client`, `not_supported`, `permission_required`, `rate_limited`, `out_of_credits`, `failed` or `unknown`.
   Only `ok` means the platform or the database confirmed it.
4. Retryable outcomes get another attempt after 30 seconds, 2 minutes, 10 minutes. A step with an outside effect
   whose result is `unknown` is reconciled first (the engine looks up the post or the reply) and is never blindly
   repeated.
5. The step, the run status and an activity event are saved.

## What moves a run forward

| Caller | Time budget |
|---|---|
| Sending an instruction (`POST /api/agent/runs`, or a chat message) | 8 s |
| The open Agent tab (`POST /api/agent/runs/:id/advance`, every few seconds while a run is active and the tab is visible) | 10 s |
| An approval decision, an answer, a retry, a resume | 8 s |
| Frames sent by the tab for a video step | 15 s |
| The cron sweep (`sweepAgents`): runs whose next step is due, at most 2 runs and 6 s per tick, skipped when the sweep is shedding load | set by the admin |

A run does not need the tab open, except for the two things that only a browser can do in this app: reading frames
out of a video for analysis, and transcribing for the Clipper. Those steps say so and wait.

## Approvals

`actionHash = sha256(canonical JSON of { kind, accountId, platform, payload })`. The payload is the exact content:
for a post, each destination's caption, title, hashtags, the media ids and the time; for a reply, the comment or
message id and the text.

On approve the engine reloads the current state from the database, asks the tool to rebuild the action
(`tool.current`), recomputes the hash and compares. A different hash, a stale version, an expired request or a role
that may not decide all refuse. Then the tool runs with `ctx.approved` and must act on that payload. Editing writes
a new version and marks the old one superseded. Rejecting skips the step and everything that depended on it.

## Community replies

`suggest` drafts only. `approval` drafts and asks. `autopilot` sends on its own only when every gate in
[SAFETY.md](SAFETY.md) passes; everything else is drafted or escalated. There is no global sweep over all accounts:
comments and messages are read when the creator presses Sync in the Agent inbox, by a `reply_to_comments` step (the
newest post, once), or by a `monitor_comments` step of a run (every 15 minutes for up to 72 hours, at most 5 posts
per tick). All three use the same pass (`syncTargets`), and all of them skip accounts and platforms the agent
settings leave out (`agentMayUse` in `policy-core.ts`, the rule posting already followed).

A plan never carries a post, comment or message id: `validatePlan` drops `postId` and `targetIds` from a model's
steps, the per-item reply tools are not offered to the planner, and a plain "reply to the comments on my last post"
is planned from keywords as the one `reply_to_comments` step (R1451).

## Scheduling assistant (R1588)

"Check my calendar and spread all scheduled reels across one reel per day at 10 PM" runs like this:

1. **Intent** (`intent-core.ts` with `schedule-core.ts` readers, typo tolerant): `redistribute` (new DATES under a
   rhythm) is told apart from `reschedule` (one day or time for everything) and from `check_schedule` (a read-only
   question: "do I have two posts today?", "is my calendar overcrowded?"). Rhythms: N per day, one every N days,
   N per week, weekdays or weekends only, "only the conflicting ones", "keep their times".
2. **Context** (`task-core.ts`): an open spread is patched by follow-ups ("At 10 PM", "make it 8 AM instead",
   "weekdays only", "include weekends") through `mergeFrequency`; the task, its posts and scope are never restarted.
3. **Data** (`posts.ts` `findPosts`): every matching post, page by page, from now on when no range is named, inside
   the workspace, the member's scope and the agent's account permissions.
4. **Plan** (`bulk.ts` `redistributeRows` -> `schedule-core.ts` `planRedistribution` + `validatePlan`): original order
   kept; today first when the time is still ahead and the day has room, else the next eligible day; published,
   publishing and other scheduled posts on the same accounts use up their days; the period extends as needed (two
   years at most, then "no free day"). Time: the one asked, else the saved posting time, else each post keeps its
   own; the card says which. Each move passes `assertPostSchedulable`, the Calendar's own check. The rhythm is
   held on EVERY destination of a moved post (a destination not pinned to an account counts on its platform). A
   post that can't move (still clashing, refused by the Calendar's checks, no free day) stays put and its slot is
   booked, then the plan is made again around it. A post going to an account that needs reconnecting keeps its
   date and is listed as blocked.
5. **Approval**: one operation, one card (`SchedulePlan.tsx`): counts, crowded days, posts moving, new range,
   rhythm, time and timezone, accounts, blocked posts, and an expandable before and after list with thumbnails.
   Actions: Apply schedule, Change time, Change frequency, Review changes, Cancel. Autopilot applies it as
   `auto_reversible`.
6. **Apply**: a plan whose posts moved since (a hand edit, a day gone by) is marked superseded and re-planned, never
   applied (`STALE_PREVIEW`). Each row is guarded by the post's revision; approving twice is one yes; publishing jobs
   are re-queued per post.
7. **Verify** (`verifySpread`): the calendar is read again; the result names moved, already right, blocked by
   permissions, failed and still over the rhythm. A run with clashes left or a lost post is never "Completed", and
   "No changes required" is never said while posts are blocked or still break the rhythm. Undo restores the old
   dates.

## Data

Nine tables, all owned by a workspace owner and deleted with the account. See [MIGRATION.md](MIGRATION.md).
Drafts, sent reply texts and the copy of the incoming comment or message are encrypted at rest. Activity events hold
plain summaries, never message bodies or tokens.
