# Outlly Agent: API

All routes use the app's normal `route()` wrapper: the signed-in session, CSRF origin check, the workspace the person
is in, their team role and account scope. The owner id always comes from the session, never from a body or a query.
Every response is `Cache-Control: no-store`. Rate limits are per person per minute.

Shapes named below (`RunView`, `ApprovalView`, ...) are the TypeScript types in `lib/agent/views.ts`.

## Home, settings, stop

| Route | Body | Answer | Limit |
|---|---|---|---|
| `GET /api/agent/home` | | `AgentHomeView`: settings, access, usage, accounts with capabilities, recent runs, pending approvals, recent activity | 60 |
| `GET /api/agent/capabilities` | | The capability matrix per connected account | 60 |
| `GET /api/agent/settings` | | `{ settings, access }` | 60 |
| `PATCH /api/agent/settings` | Only the changed fields: `enabled`, `replyMode`, `permissions`, `hours`, `maxActionsDay`, `maxRepliesDay` | `{ settings }` | 30 |
| `POST /api/agent/emergency-stop` | `{ reason?, unscheduleAgentPosts? }` | `{ settings, stopped: { runsPaused, stepsCancelled, approvalsExpired, postsUnscheduled, postsKept } }` | 10 |
| `POST /api/agent/reactivate` | | `{ settings }` | 10 |
| `GET /api/agent/usage` | | `{ usage }` | 60 |
| `GET /api/agent/activity?cursor=` | | `{ events, next }` | 60 |

Emergency stop is open to every workspace member. Reactivating, changing settings and deciding approvals are for
the owner and managers only.

## Conversations and runs

| Route | Body | Answer | Limit |
|---|---|---|---|
| `GET /api/agent/conversations` | | `{ conversations }` | 60 |
| `POST /api/agent/conversations` | `{ title? }` | `{ conversation }` (201) | 20 |
| `GET /api/agent/conversations/:id` | | `{ conversation }` | 60 |
| `POST /api/agent/conversations/:id/messages` | `{ text, mediaIds?, accountIds?, clientKey }` | `SendResult` | 20 |
| `GET /api/agent/runs?cursor=` | | `{ runs, next }` | 60 |
| `POST /api/agent/runs` | `{ instruction, mediaIds?, accountIds?, clientKey }` | `SendResult` | 20 |
| `GET /api/agent/runs/:id` | | `{ run }` | 120 |
| `POST /api/agent/runs/:id/advance` | `{}` | `{ run }` | 40 |
| `POST /api/agent/runs/:id/pause` | `{}` | `{ run }` | 30 |
| `POST /api/agent/runs/:id/resume` | `{}` | `{ run }` | 30 |
| `POST /api/agent/runs/:id/cancel` | `{}` | `{ run }` | 30 |
| `POST /api/agent/runs/:id/answer` | `{ text }` | `{ run }` | 30 |
| `POST /api/agent/runs/:id/retry-step` | `{ stepId }` | `{ run }` | 30 |
| `POST /api/agent/runs/:id/steps/:stepId/client` | `{ kind: "frames", frames, duration?, transcript? }` | `{ run }` | 20 |

- `clientKey` (8 to 100 characters) makes a send safe to repeat: the same key returns the same run, never a second one.
- `frames` are base64 JPEGs read from the video by the open tab: at most 6, 3 MB in total. They are passed to the
  model once and are not stored.
- Media ids and account ids are checked against the owner's own rows and the member's account scope.

## Approvals

| Route | Body | Answer | Limit |
|---|---|---|---|
| `GET /api/agent/approvals?status=` | | `{ approvals }` (50 at most) | 60 |
| `POST /api/agent/approvals/:id/approve` | `{ version, note? }` | `{ approval, run }` | 30 |
| `POST /api/agent/approvals/:id/reject` | `{ version, note? }` | `{ approval, run }` | 30 |
| `POST /api/agent/approvals/:id/request-changes` | `{ version, note }` | `{ approval, run }` | 30 |
| `POST /api/agent/approvals/:id/edit` | `{ version, changes }` | `{ approval, run }` | 30 |

`version` must equal the stored version; otherwise `409 APPROVAL_CHANGED`. `changes` is treated as untrusted: only
the text fields (caption, title, description, hashtags, first comment, reply text) are read from it. Accounts, media,
destinations and times always come from the database.

## Agent inbox and brand knowledge

| Route | Body | Answer | Limit |
|---|---|---|---|
| `GET /api/agent/inbox?status=&cursor=` | | `{ items, next }` | 60 |
| `POST /api/agent/inbox/sync` | | `{ added, drafted, escalated, sent, problems }` | 6 |
| `POST /api/agent/inbox/:id/send` | `{ text, confirmResend? }` | `{ item, practice }` | 30 |
| `POST /api/agent/inbox/:id/resolve` | | `{ item }` | 60 |
| `POST /api/agent/inbox/:id/ignore` | | `{ item }` | 60 |
| `GET /api/agent/knowledge` | | `{ items }` | 60 |
| `POST /api/agent/knowledge` | `{ kind, title, body, language?, verified? }` | `{ item }` (201) | 30 |
| `PATCH /api/agent/knowledge/:id` | The same fields, partial, plus `active` | `{ item }` | 30 |
| `DELETE /api/agent/knowledge/:id` | | `{ ok: true }` | 30 |

`confirmResend` is only needed for an item whose last send could not be confirmed (`item.unconfirmed`). Without it
the route answers `409 UNCONFIRMED`, so a reply that may already be on the platform is never sent twice by accident.

## Admin

`GET /api/admin/agent?window=24h|7d|30d` (admin area `agent`): counts by status, failures, pending approvals, stops,
cost, per-platform errors, plus the global config. Counts, ids and masked emails only; never message text.

`PATCH /api/admin/agent` (super admin only): `{ enabled?, autopilot?, maxRunsPerTick?, sweepBudgetMs?,
maxStepsPerRun?, note? }`. Every change is written to the admin audit log.

## Error codes

Errors use the app's usual shape `{ error, code }`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `VALIDATION`, `EMPTY`, `BAD_MEDIA`, `BAD_ACCOUNT`, `EDIT_REFUSED` | The body is wrong, or names a file or account that is not the owner's |
| 402 | `AGENT_NOT_ON_PLAN`, `AGENT_RUNS_USED_UP` | The plan has no agent, or this month's tasks are used up |
| 403 | `ROLE`, `SCOPE`, `ACCOUNT_SUSPENDED` | The member's role or account scope does not allow it, or the account is on hold |
| 404 | `NOT_FOUND` | No such run, step, approval, item or conversation for this owner |
| 409 | `APPROVAL_CHANGED`, `NOT_EDITABLE`, `BUSY`, `CANCELLED`, `NOT_ACTIVE`, `NOT_PAUSED`, `NOT_FAILED`, `NOT_WAITING` | The thing is not in a state that allows the action |
| 409 | `ALREADY_ANSWERED`, `ALREADY_ANSWERING`, `UNCONFIRMED`, `WINDOW_CLOSED`, `DUPLICATE`, `KNOWLEDGE_FULL`, `AGENT_DISABLED` | Reply and knowledge guards |
| 413 | `TOO_BIG` | Frames over the size budget |
| 423 | `AGENT_STOPPED` | Emergency stop is on |
| 503 | `AGENT_OFF` | The admin switched the agent off for everyone |
