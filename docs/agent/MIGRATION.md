# Outlly Agent: database migration and rollback (R1410)

The agent adds tables and three columns. Nothing existing is renamed, dropped or rewritten, so existing users and data
are untouched. The change ships the usual way (`prisma db push` from db-sync on deploy).

## What is added

| Table | Purpose | Keys that stop duplicates |
|---|---|---|
| `AgentSettings` | One row per workspace owner: on/off, reply mode, permissions, hours, daily caps, emergency stop | `ownerId` unique |
| `AgentKnowledge` | Brand knowledge the creator wrote and verified (FAQ, facts, prices, policies, prohibited claims) | |
| `AgentConversation`, `AgentMessage` | The chat with the agent | `(conversationId, clientKey)` unique, so a double send stores one message |
| `AgentRun` | One instruction and its plan, status, cost | `(ownerId, clientKey)` unique, so a double send starts one run |
| `AgentStep` | One tool call in a run, with attempts, lease and outcome | `idemKey` unique and `(runId, key)` unique |
| `AgentApproval` | A request for the creator's decision, bound to one exact action by `actionHash` | |
| `AgentInboxItem` | A comment or DM the agent looked at, with its draft, decision and reply id | `(ownerId, platform, kind, itemId)` unique, so an item is answered once |
| `AgentEvent` | Append-only activity history and audit trail (no message bodies, no tokens) | |

Columns:
- `Plan.agentRuns Int default 0`: agent workflows per month. 0 means the agent is not on the plan.
- `Plan.agentReplies Int default 0`: automatic replies per month. 0 means no automatic replies.
- `Media.analysis String?`: JSON of the agent's analysis of a file, so a file is analysed once.

Every agent table has `ownerId` with a relation to `User` and `onDelete: Cascade`, so deleting an account deletes its
agent data with it. Row level security covers new tables the same way as the others (the existing lock applies to every
table). Stored reply drafts, sent reply texts and the copy of the comment or message being answered
(`AgentInboxItem.incoming`, clipped to 2000 characters) are encrypted with the same key as platform tokens.

## Defaults after deploy
- Every plan has `agentRuns = 0`, so no one has the agent until an admin sets a number on a plan in Admin > Pricing
  (and the plan carries the `agent` perk, or the plan's perks are empty, meaning all perks).
- The global switch (Setting `agent:config`) defaults to on; Admin > Agent turns it off for everyone.

## Rollback
1. Turn the agent off for everyone first: Admin > Agent > switch off (or set `agent:config` to `{"enabled":false}`).
2. Deploy the previous build. The old code never reads the new tables or columns, so it runs with them in place.
3. Only if the tables must go (this deletes all agent data):

```sql
DROP TABLE IF EXISTS "AgentEvent";
DROP TABLE IF EXISTS "AgentInboxItem";
DROP TABLE IF EXISTS "AgentApproval";
DROP TABLE IF EXISTS "AgentStep";
DROP TABLE IF EXISTS "AgentRun";
DROP TABLE IF EXISTS "AgentMessage";
DROP TABLE IF EXISTS "AgentConversation";
DROP TABLE IF EXISTS "AgentKnowledge";
DROP TABLE IF EXISTS "AgentSettings";
ALTER TABLE "Media" DROP COLUMN IF EXISTS "analysis";
ALTER TABLE "Plan" DROP COLUMN IF EXISTS "agentRuns", DROP COLUMN IF EXISTS "agentReplies";
DELETE FROM "Setting" WHERE "key" = 'agent:config';
```

Run step 3 only after step 2 is live, otherwise the next db-sync puts the tables back.
