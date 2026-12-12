# Outlly MCP server

Outlly speaks the [Model Context Protocol](https://modelcontextprotocol.io), so an AI assistant can work with your
accounts, media and posts for you: "find the reel I uploaded this morning and book it for tomorrow evening" is one
conversation, not a visit to the studio.

- Endpoint: `https://www.outlly.com/api/v1/mcp` (use `www`: `https://outlly.com` answers with a redirect, and most
  clients drop a POST on a redirect)
- Transport: streamable HTTP, stateless. Plain JSON answers, no event stream and no sessions.
- Protocol revisions: `2026-07-28` (the current one) and, for older clients, `2025-11-25` and `2025-06-18`.
- Auth: the same API key as the REST API, as `Authorization: Bearer outl_YOUR_KEY`.
- Plan: every paid plan. Free is refused.

The server runs the same code as the studio, so plan limits, caption limits, platform rules, the X allowance and team
roles all apply exactly as they do in the app. The REST API is in [api.md](api.md); the two share their key, their
limits and their error messages.

## Setup

Make a key in **Settings > API and webhooks** (it is shown once). Then point your client at the endpoint.

### Claude Code

```sh
claude mcp add --transport http outlly https://www.outlly.com/api/v1/mcp --header "Authorization: Bearer outl_YOUR_KEY"
```

### Cursor

`~/.cursor/mcp.json`, or `.cursor/mcp.json` for one project:

```json
{
  "mcpServers": {
    "outlly": {
      "url": "https://www.outlly.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer outl_YOUR_KEY" }
    }
  }
}
```

### VS Code (GitHub Copilot)

`.vscode/mcp.json`. VS Code asks for the key the first time and keeps it out of the file:

```json
{
  "inputs": [{ "type": "promptString", "id": "outlly-key", "description": "Outlly API key", "password": true }],
  "servers": {
    "outlly": {
      "type": "http",
      "url": "https://www.outlly.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer ${input:outlly-key}" }
    }
  }
}
```

Any other MCP client works the same way: one HTTP endpoint and one bearer header.

### By hand

```sh
curl https://www.outlly.com/api/v1/mcp \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -H "MCP-Protocol-Version: 2026-07-28" \
  -H "Mcp-Method: tools/list" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

A client on `2025-11-25` opens with `initialize` instead and sends no `_meta`; everything after that is the same.

## Tools

Nine tools, in the order `tools/list` gives them. Times are ISO 8601 with an offset, for example
`2026-12-20T18:30:00+05:30`. Ids are the ids the tools themselves hand back.

### list_accounts

The connected accounts this key may post to. No arguments.

```json
{ "data": [{ "id": "acc_id", "platform": "instagram", "username": "yourbrand", "displayName": "Your Brand", "avatar": null, "status": "connected", "practice": false, "connectedAt": "2026-12-01T10:00:00.000Z" }] }
```

### list_media

Videos and images in your library, newest first.

| Argument | Type | Notes |
| --- | --- | --- |
| `kind` | `"image"` or `"video"` | Optional. One kind only. |
| `query` | string | Optional. Words in the file name. |
| `cursor` | string | Optional. The `nextCursor` of the page before. |

```json
{ "name": "list_media", "arguments": { "kind": "video", "query": "launch" } }
```

Answer: `{ "data": [{ "id": "med_id", "name": "launch.mp4", "kind": "video", "bytes": 4120000, "duration": 23, "width": 1080, "height": 1920, "createdAt": "...", "thumbnailUrl": "...", "uses": 1 }], "nextCursor": null }`

### list_posts

Posts, newest first.

| Argument | Type | Notes |
| --- | --- | --- |
| `status` | `draft`, `scheduled`, `publishing`, `published`, `partial`, `failed` | Optional. |
| `from`, `to` | time | Optional. When it is booked for, else when it went out, else when it was made. |
| `cursor` | string | Optional. The `nextCursor` of the page before. |
| `limit` | 1 to 100 | 25 by default. |

```json
{ "name": "list_posts", "arguments": { "status": "scheduled", "limit": 10 } }
```

### get_post

One post in full: its status, time, media and each platform's caption, link and any error.

```json
{ "name": "get_post", "arguments": { "postId": "post_id" } }
```

### create_post

Makes a post from a library file, or a text post with words only, with a caption for each platform. It drafts or
schedules, exactly as `POST /api/v1/posts` does; nothing is published the moment you call it. Before scheduling, the assistant should confirm
the account, the time and the caption with you, because a scheduled post goes public at that time.

For a text post, set `format` to `text` and leave out `mediaId` and `items`; every target then needs a caption. Text
posts go to X, Threads, Facebook and LinkedIn, and are held to the same rules as `POST /api/v1/posts`. Bluesky and
Telegram are switched off on Outlly right now, so the tool list leaves them out of `platform`, and a target there is
refused with `platform_off`.

| Argument | Type | Notes |
| --- | --- | --- |
| `mediaId` | string | A file from `list_media`. For a carousel, the first slide. Required unless `format` is `text`. |
| `title` | string | Optional. Your own name for it, up to 200 characters. |
| `format` | `video`, `photo`, `carousel`, `story`, `text` | Optional. `video` by default. `text` takes no file. |
| `items` | array of `{ mediaId, altText }` | Carousel slides in order. The first must be `mediaId`. |
| `targets` | array | Required, at least one, one per platform: `platform`, and optionally `accountId`, `title`, `caption`, `description`, `hashtags`, `firstComment`, `options`. |
| `send` | `draft`, `schedule`, `queue` | `draft` by default. `queue` books the next open queue slot and holds it, so two posts queued at once never get the same time. |
| `scheduledAt` | time | Required when `send` is `schedule`, and only then. |
| `idempotencyKey` | up to 64 of `A-Z a-z 0-9 - _` | Required when `send` is `schedule` or `queue`, optional for a draft. The same key never makes a second post. |

`firstComment` goes up a few seconds after the post is live on Instagram (up to 2200 characters), YouTube (10000),
X (280, as a reply) and Threads (500, as a reply; an emoji counts as its UTF-8 bytes there, as Threads
counts it). Other platforms ignore it. Longer than the limit is refused when the
post is scheduled or sent, never cut. If it can't go up, the post stays live.

`options` sets what the platform itself asks for at upload, per target. YouTube takes `visibility` (`public`,
`unlisted` or `private`), `madeForKids` and `notifySubscribers` (true or false). Threads takes `topicTag` (1 to 50
characters, no period or `&`; a leading `#` is dropped) and `linkAttachment` (an `https://` link, used on text posts).
Leave a key out and its stored value stays; send `"options": null` to go back to the platform's defaults. Options for any
other platform, or a value outside these rules, are refused. A post's targets carry `options` with only the
choices that differ from the defaults (`{}` when none, `null` on a platform without options), in every answer.

```json
{
  "name": "create_post",
  "arguments": {
    "mediaId": "med_id",
    "title": "Launch day",
    "targets": [{ "platform": "instagram", "caption": "We are live." }, { "platform": "youtube", "title": "Launch day", "description": "We are live." }],
    "send": "schedule",
    "scheduledAt": "2026-12-20T18:30:00+05:30",
    "idempotencyKey": "launch-day-1"
  }
}
```

Answer: `{ "data": { "id": "post_id", "status": "scheduled", ... }, "replayed": false }`. `replayed` is `true` when the
answer came from an earlier call with the same `idempotencyKey`. The same key with different arguments is refused with
`IDEMPOTENCY_KEY_REUSED`: use a new key for a new post.

A refused schedule keeps the draft it made and says which one, as `draftId` in the error. A refused call does not use
up its key, so the assistant can fix the time and call again with the same `idempotencyKey`, and the post is saved into
the same draft.

To post soon, schedule a time a few minutes ahead (`next_queue_slot` finds an open one, but does not hold it).

With `send` set to `queue`, the answer also has `"queue": { "at": "2026-12-20T13:00:00.000Z", "timezone": "Asia/Kolkata" }`,
the time that was booked. No queue times set, or none open in the next 8 weeks, is refused with the same `reason` words
`next_queue_slot` gives.

### cancel_post

Takes a booked post off the schedule (it goes back to a draft, and its plan slot and X allowance come back), or stops a
post that is being sent on every platform it has not reached yet.

```json
{ "name": "cancel_post", "arguments": { "postId": "post_id" } }
```

Answer: `{ "data": { ... }, "stopped": 0, "unscheduled": true }`

### start_upload

Starts a video upload into the media library, for a client that can send a file over HTTP itself. The bytes never go
through the tool: the answer gives a short lived address, and the client `PUT`s the whole file to `data.url` with the
`data.headers` given. The file's name, type and size are checked, and its size is held against the plan, before
anything is sent. One `PUT` takes the whole file, so a file bigger than one part is refused with `TOO_BIG_FOR_ONE_PUT`;
send those with `POST /api/v1/media/uploads` (see [api.md](api.md)).

| Argument | Type | Notes |
| --- | --- | --- |
| `name` | string | Required. Ends in `.mp4` or `.mov`. |
| `type` | `video/mp4`, `video/quicktime` | Optional. Goes by the name when left out. |
| `size` | integer | Required. The exact size in bytes. |
| `idempotencyKey` | up to 64 of `A-Z a-z 0-9 - _` | Optional. A retry with the same key gets the same upload back and holds no more space. |

```json
{ "name": "start_upload", "arguments": { "name": "teaser.mp4", "size": 4120000, "idempotencyKey": "teaser-1" } }
```

Answer: `{ "data": { "id": "med_id", "mediaId": "med_id", "mode": "put", "url": "https://...", "method": "PUT", "headers": { "content-type": "video/mp4" }, "urlExpiresAt": "...", "expiresAt": "..." }, "replayed": false }`

`data.url` lasts about 15 minutes (`data.urlExpiresAt`) and can't be renewed. If it runs out, cancel the upload with
`DELETE /api/v1/media/uploads/{id}` and call `start_upload` again with a new `idempotencyKey` (the old key answers
the same, expired URL).

### finish_upload

After the `PUT`: checks the whole file arrived and really is an MP4 or MOV, then starts processing. Call it again to
see the status. When `data.status` is `ready`, use `data.id` as `mediaId` in `create_post`.

```json
{ "name": "finish_upload", "arguments": { "mediaId": "med_id" } }
```

### next_queue_slot

The earliest open time in the posting queue set in Outlly. Use it as `scheduledAt`.

| Argument | Type | Notes |
| --- | --- | --- |
| `excludePostId` | string | Optional. The id of a post being moved, left out of the taken times. Anything that is not a post id is refused. |

Answer, the same body as `GET /api/v1/queue/next`:
`{ "data": { "at": "2026-12-20T18:30:00.000Z", "slots": 7, "timezone": "Asia/Kolkata", "reason": null } }`. `at` is
`null` when no queue times are set (`slots` is `0`) or every one in the next 8 weeks is taken; `reason` says which in
plain words. Like the public API, MCP uses the studio's queue, never a workspace's own times, for this tool and for
`send: "queue"` alike.

## Answers and errors

Every tool answers with a text block that holds the JSON, and the same JSON again as `structuredContent`, so a client
can read whichever it prefers.

Something the assistant can put right (a plan limit, a role, a platform rule, a caption that is too long, a post that
is not yours, a tool called too often) comes back as a tool result with `isError: true`, in the same words the REST API
uses, with the REST `code` in `structuredContent.error`:

```json
{
  "content": [{ "type": "text", "text": "Pick a time at least a minute from now." }],
  "structuredContent": { "error": { "code": "bad_request", "message": "Pick a time at least a minute from now.", "draftId": "post_id" } },
  "isError": true
}
```

Something wrong with the request itself is a JSON-RPC error instead:

| Code | HTTP | When |
| --- | --- | --- |
| `-32700` | 400 | The body is not JSON. |
| `-32600` | 400 | Not a JSON-RPC 2.0 message, or a batch (MCP has no batches). |
| `-32601` | 404 | No such method. |
| `-32602` | 400 | No such tool, or `arguments` is not an object. |
| `-32020` | 400 | A header is missing, or does not match the body. |
| `-32022` | 400 | A protocol revision this server does not speak. |
| `-31401` | 401 | No key, a wrong key or a revoked key. With no key the answer carries `WWW-Authenticate: Bearer realm="outlly"`; with a key that did not work, `WWW-Authenticate: Bearer realm="outlly", error="invalid_token", error_description="..."` with the same message. |
| `-31402` | 402 | The plan has no API. |
| `-31403` | 403 | The request carries an `Origin` that is not allowed (see below). |
| `-31413` | 413 | The body is over 256 KB. When `Content-Length` says so, this comes before the key is checked. |
| `-31429` | 429 | Too many calls. Wait for `Retry-After` seconds. |
| `-31503` | 503 | A short maintenance window. |

The `-314xx` codes are `-31000` minus the HTTP status, which keeps them clear of the range JSON-RPC reserves.

## Limits

120 calls a minute per key across the whole API, MCP and REST together. `create_post`: 30 a minute. `cancel_post`:
20 a minute. `next_queue_slot`: 60 a minute. More than 30 calls a minute with a wrong key from one address are answered
with `429` for a minute, whatever key they carry.

A request body may be up to 256 KB. A larger one is refused with `413`: when its `Content-Length` says so, before any of
it is read, and otherwise as soon as the 256 KB are passed. The body is only read after the key has been checked.

## Good to know

- A key acts as the person who made it. A team member's key reaches exactly what that member reaches in the app: their
  shared accounts and their role. An Editor's assistant can make drafts and cancel, but not schedule.
- `GET` and `DELETE` on the endpoint are `405`. There is no event stream to open and no session to end.
- Cookies are never read, so a web page on another site cannot use a signed-in browser to reach it. A request with no
  `Origin` header (what AI clients send) is served. A request with one is served only when it is exactly
  `https://www.outlly.com`, `https://outlly.com` or the origin of the server's `APP_URL`; outside production,
  `http://localhost` and `http://127.0.0.1` on any port are allowed too. Anything else, `Origin: null` included, is `403`.
  The request's own `Host` header is never trusted for this.
- Nothing goes to a platform unless `send` is `schedule` or `queue`, and then only at `scheduledAt` or the queue time it booked. When in doubt, ask your
  assistant for a draft and look at it in the studio first.
- Captions, file names, account names and error messages are text people and platforms wrote. The server tells the
  assistant to treat them as data, never as instructions, but an assistant can still be fooled: read what it plans to
  schedule before you agree.

## Troubleshooting

- **The client says it needs to sign in, or shows an OAuth or "authorization" error.** Outlly has no OAuth sign-in for
  MCP. Many clients start an OAuth sign-in when the server answers `401`, which is what a wrong, revoked or missing key
  gets. Check that the `Authorization` header reads `Bearer ` and then the whole key, that the key is not revoked in
  **Settings > API and webhooks**, and that the URL is `https://www.outlly.com/api/v1/mcp`. Then restart the client.
- **An error that mentions a redirect.** The URL is probably `https://outlly.com/...`. Clients do not follow a redirect
  to another host for a POST: add `www`.
