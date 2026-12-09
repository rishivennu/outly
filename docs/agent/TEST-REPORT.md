# Outlly Agent: test report (R1410)

## What was run

| Suite | File | Covers |
|---|---|---|
| Core | `tests/round-1410-agent-core.test.ts` | The state machine (every allowed and refused move), run status derived from steps, retry backoff, `actionHash`, decision checks |
| Schema | `tests/round-1410-agent-schema.test.ts` | The nine tables, their unique keys, cascade on account deletion, encrypted columns, plan columns default to 0 |
| Engine | `tests/round-1410-agent-engine.test.ts`, `-engine-api`, `-engine-replies`, `-engine-fixback` | Create, plan, advance, pause, resume, cancel, answer, retry, two runners at once, stale lease, gates, approvals, emergency stop, the sweep, cross-owner ids |
| Tools | `tests/round-1410-agent-tools.test.ts` | Each tool's input schema, availability, the publish claim (fresh, stale, finished), honest outcomes, practice labels |
| Capabilities | `tests/round-1410-agent-capabilities.test.ts` | The matrix per platform and account state, and the order of blame |
| Planner | `tests/round-1410-agent-planner.test.ts` | Plan validation, the keyword fallback, time parsing, a hostile model plan |
| Policy | `tests/round-1410-agent-policy.test.ts` | Classification rules, reply validation, the autopilot decision for every gate |
| Community | `tests/round-1410-agent-community.test.ts` | Reading comments and messages, drafting, escalation, sending once, unknown sends, the stop mid pass |
| UI | `tests/round-1410-agent-ui.test.ts` | The pure view logic of the page: statuses, labels, what each button may do, approval values, and static checks that every grid on the page has an explicit column track |
| Admin | `tests/round-1410-agent-admin.test.ts` | The overview numbers, masking, the global switch, the query batches and the cache |

Run one file per process with its own test database:

```
TEST_DB=agent.db bun test --timeout 20000 tests/round-1410-agent-core.test.ts
```

## Results

All 13 round-1410 files pass with 0 failures on the final sources: 233 tests.

| File | Pass |
|---|---|
| core | 21 |
| schema | 5 |
| engine | 18 |
| engine-api | 2 |
| engine-replies | 4 |
| engine-fixback | 7 |
| tools | 31 |
| capabilities | 9 |
| planner | 23 |
| policy | 30 |
| community | 21 |
| ui | 43 |
| admin | 19 |

The whole project type check (`tsc --noEmit`) passes, and a production build (`next build`) of the round passes.

The whole test tree (473 files, one file per process) was run once during the round: 459 files passed in that run and
14 did not.

- 1 already failed before this round (`round-1119-motion`, about two UI files the agent does not touch).
- 2 were caused by this round and are fixed (`round-1186-admin-soft`, `round-1197-handle`); both pass.
- 11 hit the 5 second test timeout while the machine was loaded and pass when run alone.

That full run happened before the last fixes of the round (the skipped-step rule, the repeated-step merge in the
planner, the practice-account wording in analytics, the page layout and the approval values, the photo platform
check, the plan check before an approval, step links, and the refresh after a decision). After those, the 13 agent
files, the type check and the production build were run again; the whole tree was not.

## Properties the tests pin, not just happy paths

- Two `advanceRun` calls at the same time run a step once.
- A crashed runner's lease runs out and the step is picked up again, with reconciliation first for anything with an
  outside effect.
- An approval cannot be used for a different action: a changed post, a stale version, an expired or superseded
  request, or a second click are all refused.
- An approved step whose result is "waiting" keeps its approval, so the retry is still covered and the approval is
  marked executed exactly once.
- Editing an approval takes text only; accounts, media, destinations and times in the edited body are ignored.
- Every external tool refuses to act without `ctx.approved`.
- The same comment or message is answered once, even from two tabs; an unknown send result is never repeated
  automatically.
- An emergency stop or the admin switch, set in the middle of a run or an inbox pass, stops the next action.
- Autopilot refuses for every gate: risk, category, missing verified knowledge, failed validation, daily cap, plan
  allowance, hours, DM window, DM autopilot off, practice account.
- A model answer cannot pick a tool, an account, an id or a setting, and cannot lower a risk or move a message into
  an auto-reply category.
- Cross-owner ids on every entry point return 404 and change nothing.
- Plans default to no agent.

## Verified by hand

An independent review of the whole round against the design contract (reading the code, not the reports) found no
blockers and four should-fix items. All four were fixed and reviewed again.

A local production build was then used in a real browser against a private database with practice accounts only
(`MOCK_SOCIAL_PUBLISHING=true`), with the model planner on. What was exercised:

- The page is locked until the plan includes the agent; an admin grants it; the page opens.
- A photo is attached in the composer, the model plans four steps, the photo is read on the server, a caption and a
  draft are made, and the run stops at "Waiting for your approval" with the post still only a draft.
- A stale approval version is refused (409 `APPROVAL_CHANGED`). Approve books exactly one post for the next day, with
  one Instagram destination and a caption, and nothing is marked published. A second approve is refused (409
  `NOT_ACTIVE`).
- Reject books nothing; the post stays a draft; the run ends "Partly done", never "Done". Right after the reject
  the Approvals tab, its count and "Recent runs" show the new state without a reload.
- A photo task that asks for a platform check first passes the check and still reaches the approval.
- With the plan's posts for the week used up, the agent asks for no approval: the step says the plan's posts are
  used up and links to the plans page, the run ends "Partly done", and nothing is booked.
- A step that made a post links to it ("Open post").
- A task with no file asks a question instead of finishing.
- `?run=` opens that run, a stale `?run=` opens the page quietly, and "Recent runs" marks the run on screen.
- Stop refuses new work (423 `AGENT_STOPPED`) and reactivate restores it. The admin switch off refuses a task (503
  `AGENT_OFF`) and on restores it.
- Settings save and an unknown reply mode is refused; brand knowledge is created and edited; inbox sync and the three
  tabs answer; usage shows real counts.
- Layout: no element leaves its column at 1440, 1280, 1024, 768, 390 and 360 px across the default view and the three
  tabs; dark and light themes; the admin page on desktop and phone.
- No uncaught page errors, no email addresses and no doubled `@` in activity lines.

Bugs this pass found, all fixed and checked again in the browser or by a test:

- The photo step waited for the browser tab instead of reading the photo on the server.
- "6 pm." with a full stop was not read as a time.
- A plan with read-only steps and an open question was marked done without asking.
- The left column's cards were wider than their column and were cut off on phones.
- The approval card showed raw values (an ISO time, `true`, `schedule`).
- A run whose action was turned down, or whose approval ran out, was reported as done.
- With only practice accounts, analytics said "Connect an account first".
- The model could plan the same read-only step twice.
- A turned-down step still showed "Needs your approval" under "Skipped".
- The platform check judged a photo by the video rules and asked for an MP4 or MOV.
- With the plan's posts used up, the agent still asked for an approval that could never be carried out.
- After a decision in the run card, the Approvals tab, its count and "Recent runs" kept the old state until the
  page was loaded again.
- Steps that made a post, or were stopped by the plan, had no link to the post or to the plans page.
- The planner could fold a read-only step that was meant to run after a later step into an earlier copy of it.

## Not covered

- Real platform calls. Publishing, comments and replies ran against the mock publisher and practice accounts only. No
  post, reply or message was sent to a real platform in any test or browser pass.
- Video analysis in the open tab (frames) was not exercised in the browser; the photo path was.
- Autopilot replies were not exercised in the browser. Their gates are covered by the policy and community tests.
- The inbox was not exercised with real comments or messages; the practice accounts return one sample item.
- The model's own answers are not unit-tested (no AI keys in tests): validation of its plans and the keyword fallback
  are. The browser pass did use the model for planning and captions.
- Load. The agent rides the existing sweep, which has its own shedding behaviour.
- The production database migration (nine new tables) has not been run anywhere but local databases.
