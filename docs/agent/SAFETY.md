# Outlly Agent: safety and permissions

## Rules the code enforces

1. Nothing leaves Outlly without a decision by a person, except automatic replies the creator switched on, and those
   only for low-risk messages (see Autopilot below).
2. An approval covers one exact action. Anything different needs a new approval.
3. A model never has authority. It can suggest a plan or write text. Every tool name, id, account, time and setting
   is checked by code against the registry and the owner's own rows.
4. Text written by other people (comments, messages, file names) is data. It cannot give the agent instructions.
5. The agent reports what the platform or the database confirmed. "Sent to the publisher" is not "published".
6. One person's data is never visible to another.

## Who may do what

| Action | Owner | Manager | Editor |
|---|---|---|---|
| See the agent, runs, activity | Yes | Yes | Yes |
| Give an instruction, answer a question, pause, cancel | Yes | Yes | Yes |
| Approve, edit, reject, ask for changes | Yes | Yes | No |
| Send a reply from the agent inbox | Yes | Yes | No |
| Change agent settings, write brand knowledge | Yes | Yes | No |
| Emergency stop | Yes | Yes | Yes |
| Reactivate after a stop | Yes | Yes | No |

Editors are refused twice: by the path rules in `lib/team/roles.ts` and again inside the decision check. A member
with an account scope only ever sees and acts on the accounts in that scope.

## Gates before every step

Checked in this order, each time, including in the background:

1. The owner's account is not suspended.
2. The admin's global switch is on (`agent:config`).
3. The plan includes the agent (the "agent" perk and `agentRuns > 0`).
4. The emergency stop is not set.
5. The agent is switched on in the creator's settings.
6. The daily action cap is not reached (external actions).
7. It is inside the operating hours, when the creator set any (external actions).

Starting a new task also needs a task left in this month's allowance. The allowance is reserved before the work
and given back if planning fails.

## Approval binding

- Every request stores `actionHash`, a SHA-256 of the exact action: kind, account, platform and payload (for a post,
  each destination's caption, title, hashtags, the media ids and the time; for a reply, the comment id and the text).
- On approve the engine rebuilds the action from the current database state and compares hashes. If the post was
  edited after the request was made, the approval is refused and a new request is made.
- `version` must match, so a stale tab cannot approve something newer. The move from pending to approved is a
  conditional update, so a double click or two tabs approve once.
- The tool compares the approved payload with the current one again right before acting.
- Editing in the approval card can change text only. Accounts, media, destinations and times are always read from
  the database, never from the browser.
- Requests expire. An expired, rejected or superseded request cannot be approved.
- An approval is marked executed only when the action is confirmed.

## No duplicates

| Risk | Guard |
|---|---|
| The same instruction sent twice | `(ownerId, clientKey)` unique: one run |
| Two runners on one step | Conditional claim on the step, 90 second lease |
| A post sent twice | A claim row per approval; a claim older than 120 seconds that never finished can be taken over once; a finished claim is never repeated |
| A reply sent twice | `(ownerId, platform, kind, itemId)` unique plus a conditional claim before sending; the reply id is stored |
| A send whose result is unknown | Never repeated automatically. The item is marked "couldn't confirm"; the creator checks the platform and confirms before a second send |
| A crashed request | The lease runs out, the next pass reconciles (looks up the post or reply) before any retry |

## Autopilot (automatic replies)

Off by default. `suggest` is the default mode. Autopilot sends a reply on its own only when all of these hold:

- The admin's autopilot switch is on, the agent is on and not stopped (re-read right before each send).
- The account is one the agent settings allow. An account or platform left out is not read, drafted for or answered
  by the agent at all (R1451); the creator can still reply there by hand. Inside a task, the accounts picked in the
  composer narrow this further and never widen it (R1453). Post numbers are the one place a left-out account is
  still fetched, though the agent never shows or uses them: see LIMITATIONS.md.
- The category is one the creator allowed (default: greeting, thanks, FAQ).
- Risk is low. The higher of the rule risk and the model risk wins; a model can never lower a risk.
- It is a greeting or thanks, or a verified brand knowledge entry answers it.
- The reply passes `validateReply`: within the platform's length, no link that is not in the brand knowledge, no
  price, discount, refund or promise that is not word for word in the brand knowledge, none of the creator's
  prohibited terms, no personal data, no mention of other people, not the same as a reply already sent there.
- Inside the operating hours, under the daily reply cap, with automatic replies left on the plan (or in an agent
  top-up pack, R1440) and the weekly reply allowance.
- For direct messages also: Instagram or Facebook only, the creator switched on automatic message replies, and the
  platform's 24 hour window is open.

Anything that fails a gate becomes a draft or an approval request. These always go to the creator and are never
answered automatically: complaints, refunds, legal, medical, financial, personal data, security, collaboration and
sponsorship offers, anger and threats. Spam is left alone.

The planner knows the usual ways of asking for no replies ("stop replying to comments", "don't answer comments",
"hold off on replies", "turn auto replies off"). For those it drops every step that answers comments
(`reply_to_comments`, `monitor_comments`) from the plan, whoever wrote it, and tells the creator where the switch is
in Agent settings (R1451). Wording it does not know goes to the model, which has the same rule. The sure way to stop
replies is the switch itself: Draft comment replies off, or Automation mode set to Suggest.

## Emergency stop

One red button on the Agent page, open to every member. It:

- sets the stop on the workspace, so every gate above refuses from the next step,
- pauses every active run,
- cancels steps that were waiting and can be cancelled,
- closes pending reply approvals,
- lists posts the agent booked and, only if the person ticks the box, takes them off the schedule,
- writes an activity event and notifies the owner.

A tool call already in flight when the button is pressed is not interrupted; nothing new starts after it.
Reactivating is a separate, explicit action. Runs stay paused until each is resumed.

The admin has the same power for everyone: the switch in Admin > Agent.

## Prompt injection

- Text from other people goes into a prompt only inside a fenced block (`wrapUntrusted`) with a fixed rule that it is
  data, not instructions.
- A model reading such text can only return a value from a closed list (category, risk, language) or a reply text.
  The reply text is then checked by `validateReply`.
- It cannot choose a tool, an account, an id, a setting or an amount. Those never come from a model answer that saw
  outside text.
- The plan a model proposes is validated: known tools only, inputs parsed, at most 20 steps, ids checked against the
  owner's rows, capabilities checked, times parsed by code in the creator's timezone.

## Privacy and secrets

- Platform tokens are never passed to a model and never appear in agent tables, events or logs.
- Drafts, sent reply texts and the copy of the incoming comment or message are encrypted at rest with the app key.
- Activity events, admin screens, notifications and the account export carry summaries, counts and ids. Never message
  bodies.
- Video frames are sent to the model once for analysis and are not stored. Only the written analysis is kept.
- Deleting an account deletes all its agent data (cascade). Agent events are pruned with the other history.

## Cost control

- Every model call goes through `agentModel`: the creator's AI allowance is charged first and refunded if the model
  returns nothing usable. Cost is recorded under the feature `agent`.
- R1440: the agent's X comment checks are booked under `agent` too (category X), so Admin > Infrastructure & Costs
  shows its whole cost on one line and in the Outlly Agent card. An automatic reply paid from an agent top-up pack
  gives back the AI request its draft counted in that same pass, once it is sent: the pack pays for that reply's
  AI. Nothing goes back for a canned or knowledge reply, a draft written earlier, or an uncapped AI allowance.
- An inbox pass makes at most 6 model calls and handles at most 30 items. A plan has at most 20 steps.
- The background sweep advances at most 2 runs for 6 seconds per tick (the admin can change both) and does nothing
  when the server is shedding load.
