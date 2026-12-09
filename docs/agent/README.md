# Outlly Agent (R1410)

The Outlly Agent takes one instruction in plain words ("post this video to Instagram and YouTube tomorrow at 6 pm and
watch the comments"), turns it into a plan of steps, runs the steps through the services Outlly already has, asks the
creator before anything leaves Outlly, and records what really happened.

It is an orchestration layer. It does not have its own publishing code, its own inbox or its own AI models:
publishing goes through `launchPost`, replies through `replyToComment` and `replyToThread`, AI through the same
Gemini path and allowance as the rest of the app.

## Documents

| Document | What it covers |
|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, the run and step state machine, approvals, background work, what was reused |
| [MIGRATION.md](MIGRATION.md) | New tables and columns, defaults after deploy, rollback SQL |
| [API.md](API.md) | Every `/api/agent/*` and `/api/admin/agent` route, bodies, responses, error codes, rate limits |
| [CAPABILITIES.md](CAPABILITIES.md) | What each platform supports through Outlly, and the states a capability can be in |
| [TOOLS.md](TOOLS.md) | The tool registry: every tool, its risk, when it asks for approval, what it calls |
| [SAFETY.md](SAFETY.md) | Permissions, approval binding, autopilot gates, emergency stop, prompt injection, privacy |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Deploy steps, environment variables, turning the agent on, monitoring, rollback |
| [TEST-REPORT.md](TEST-REPORT.md) | What was tested, how, and the results |
| [LIMITATIONS.md](LIMITATIONS.md) | What the agent does not do, and platform approvals still outstanding |

## Where things live

- Page: `/agent` (`app/(studio)/agent`, `components/agent/*`).
- API: `app/api/agent/**` (31 route files), admin `app/api/admin/agent`.
- Logic: `lib/agent/**`. Files ending in `-core.ts` are pure (no database, no network) and unit tested.
- Admin: `/admin/agent` (overview, global switch, limits) and two plan columns in Admin > Pricing.
- Tests: `tests/round-1410-agent-*.test.ts`.

## Who has it

Nobody, until an admin gives a plan a monthly number of agent tasks (`Plan.agentRuns`, default 0) and the "agent"
perk in Admin > Pricing. Automatic replies have their own monthly number (`Plan.agentReplies`, default 0). The admin
can switch the whole agent off at any time in Admin > Agent.
