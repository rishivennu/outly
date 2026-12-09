# Outlly Agent: deployment, environment and operations

## Environment variables

The agent adds no environment variable. It uses what the app already has:

| Variable | Used for | Needed |
|---|---|---|
| `DATABASE_URL` | The nine agent tables | Already set |
| `TOKEN_ENCRYPTION_KEY` | Encrypting drafts, reply texts and incoming text (the same key as platform tokens) | Already set |
| `GEMINI_API_KEY` (fallback `KIMI_API_KEY`) | Planning, analysis, captions, classification, drafts | Already set. Without a working model the agent falls back to a keyword plan and canned or no drafts; it does not fail silently |
| Platform app keys | Publishing, comments, messages through the existing integrations | Already set per platform |
| `CRON_SECRET` and the cron that calls `/api/cron/sweep` | Background progress of runs | Already set |
| `MOCK_SOCIAL_PUBLISHING` | Local and test only. Must not be `true` in production | Unchanged |

## Deploy steps

1. Merge. The deploy runs `prisma db push` as usual, which creates the tables and columns in
   [MIGRATION.md](MIGRATION.md). Nothing existing is altered.
2. Check the service is healthy: `/api/health`, then load `/` and `/agent` signed in.
3. At this point nobody has the agent: every plan has `agentRuns = 0`.
4. In Admin > Pricing, on the plans that should have it: tick the "agent" perk, set "Agent tasks per month", and, if
   automatic replies are wanted, "Automatic replies per month".
5. In Admin > Agent, confirm the switch is on and the limits are what you want (defaults: 2 runs per sweep tick,
   6 seconds, 20 steps per run, autopilot allowed).
6. Try it on a practice account first: give an instruction, approve the post, confirm the activity says "practice".
7. Then on a real account with a real post.

## Turning it off

| Scope | How | Effect |
|---|---|---|
| One workspace | Stop button on `/agent` | Immediate for that workspace |
| Everyone, automatic replies only | Admin > Agent, autopilot off | Drafts and approvals keep working |
| Everyone | Admin > Agent, switch off | Every run and reply holds at its next step (within 30 seconds, the config cache) |
| A plan | Admin > Pricing, set agent tasks to 0 | That plan loses the agent; existing data stays |

None of these needs a deploy.

## Monitoring

- Admin > Agent: runs by status, failed steps with the reason, pending approvals, stops, cost, errors per platform,
  for the last 24 hours, 7 days or 30 days.
- Admin audit log: every change to the switch or limits.
- Server logs: lines starting with `[agent]` (a step that threw, a reply that was not sent, a sweep error). They
  carry ids and codes, never message text.
- The cost screens show the feature `agent`.
- The existing watchdog and health checks cover the sweep the agent rides on. If the watchdog is disabled in
  production, nothing alerts on a stuck sweep; that is true for the whole app, not only the agent.

## Capacity notes

- The agent runs inside the web service. There is no separate worker. Progress happens in the request that sent the
  instruction, in the open tab's periodic nudge, and in the cron sweep.
- Every query is paged (50 rows at most). No media is held in server memory beyond the frames of one analysis call
  (at most 6 JPEGs, 3 MB in total).
- The admin overview runs its queries in small batches and is cached for 30 seconds, because the database pool is
  small.

## Rollback

1. Fast: switch the agent off in Admin > Agent. No deploy.
2. Code: redeploy the previous commit. The new tables and columns are ignored by the old code.
3. Data, only if the tables must go: the SQL in [MIGRATION.md](MIGRATION.md). Posts the agent created are normal
   posts and stay.
