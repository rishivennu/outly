# Outlly API and webhooks

The public API lets your own tools read your accounts, media and posts, and create, schedule and cancel posts.
Webhooks tell your tools when a post is scheduled, goes live or fails. Both are on every paid plan (not Free).

AI assistants can use Outlly over MCP: see [mcp.md](mcp.md).

Base URL: `https://www.outlly.com/api/v1`

## Keys

Make a key in **Settings > API and webhooks**. It is shown once: copy it then. Outlly stores only a hash.

Send it on every call:

```
Authorization: Bearer outl_YOUR_KEY
```

Cookies are never accepted on `/api/v1`. A key acts as the person who made it, in the studio they made it in.
A team member's key reaches exactly what that member reaches in the app: their shared accounts, their role
(an Editor can make drafts and unschedule, as in the app, but not schedule), and the media library their plan allows.
Revoke a key in Settings and it stops working at once.

## Errors

Every error is JSON with a stable `code` and a plain `message`:

```json
{ "error": { "code": "not_found", "message": "We couldn't find that post." } }
```

| Status | code | When |
| --- | --- | --- |
| 400 | `validation`, `bad_json`, `bad_cursor`, `bad_request` | The request is not right. `validation` also lists `issues`. |
| 401 | `unauthorized` | Missing, wrong or revoked key. |
| 402 | `plan_limit` | The plan has no API, or the post is over a plan limit. |
| 403 | `role`, `forbidden` | The key's person may not do this (for example an Editor scheduling). |
| 404 | `not_found` | Not there, or not yours. |
| 409 | `conflict` and others | Already on its way, a double booking, a repeated Idempotency-Key still running. |
| 413 | `too_large` | The JSON body is over 256 KB. On `/api/v1/mcp` the code is `-31413` and, when `Content-Length` says so, it comes before the key is checked. See [mcp.md](mcp.md). |
| 422 | `idempotency_key_reused` | The Idempotency-Key was already used with a different body. |
| 429 | `rate_limited` | Too many calls. Wait for `Retry-After` seconds. |
| 503 | `maintenance` | A short maintenance window. |

Other codes from the app (for example `format_unsupported`) come through lower-case.

## Rate limits

120 calls a minute per key in all. Creating posts: 30 a minute. Cancelling: 20 a minute. More than 30 calls a minute
with a wrong key from one address are answered with `429` for a minute, whatever key they carry.

## Accounts

`GET /accounts`: the connected accounts the key may post to.

```sh
curl https://www.outlly.com/api/v1/accounts -H "Authorization: Bearer outl_YOUR_KEY"
```

```json
{ "data": [{ "id": "acc_id", "platform": "instagram", "username": "yourbrand", "displayName": "Your Brand", "avatar": null, "status": "connected", "practice": false, "connectedAt": "2026-12-01T10:00:00.000Z" }] }
```

## Media

`GET /media`: the media library, newest first. Upload in the app, then use the `id` here.
Query: `kind` (`image` or `video`), `q` (file name), `cursor` (the `nextCursor` of the page before).

```sh
curl "https://www.outlly.com/api/v1/media?kind=video" -H "Authorization: Bearer outl_YOUR_KEY"
```

## Posts

`GET /posts`: newest first. Query: `status` (`draft`, `scheduled`, `publishing`, `published`, `partial`, `failed`),
`from` and `to` (ISO 8601 with a time zone; a post's time is when it is booked for, else when it went out, else when
it was made), `limit` (1 to 100, default 25), `cursor`.

```sh
curl "https://www.outlly.com/api/v1/posts?status=scheduled&from=2026-12-01T00:00:00Z&limit=50" -H "Authorization: Bearer outl_YOUR_KEY"
```

```json
{ "data": [{ "id": "post_id", "status": "scheduled", "format": "video", "title": "Launch", "mediaId": "media_id", "items": [], "scheduledAt": "2026-12-20T09:30:00.000Z", "publishedAt": null, "createdAt": "...", "updatedAt": "...", "targets": [{ "id": "target_id", "platform": "youtube", "accountId": "acc_id", "status": "pending", "caption": "...", "url": null, "publishedAt": null, "errorCode": null, "errorMessage": null }] }], "nextCursor": null }
```

`GET /posts/:id`: one post, same shape, in `data`.

`POST /posts`: makes a draft, or a scheduled post when `scheduledAt` is set (at least a minute ahead). It runs the
same checks as the composer: plan limits, the X allowance, caption and format rules.

| Field | Type | |
| --- | --- | --- |
| `mediaId` | string | Required. A file from `GET /media`. |
| `targets` | array | Required. One per platform: `platform`, and optional `accountId`, `title`, `caption`, `description`, `hashtags`, `firstComment`. |
| `title` | string | Optional. |
| `format` | `video`, `photo`, `carousel`, `story` | Optional, default `video`. Not video: send `items` too. |
| `items` | array | `{ mediaId, altText }` slides in order; the first is `mediaId`. |
| `scheduledAt` | string | Optional ISO 8601 time. Left out: a draft. |

Send an `Idempotency-Key` header (up to 64 letters, digits, `-` or `_`) so a retry never makes a second post. A repeat
with the same key and the same body within 24 hours gets the first answer back with `Idempotent-Replayed: true`. The
same key with a different body is refused with `422 idempotency_key_reused`: use a new key for a new post. When the
draft is saved but the time is refused, the error carries `draftId`, and a retry with the same key reuses that draft
(a refused request is not kept, so that retry may change the time).

```sh
curl https://www.outlly.com/api/v1/posts \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 6f1c2a9e-launch-01" \
  -d '{"mediaId":"MEDIA_ID","scheduledAt":"2026-12-20T09:30:00+05:30","targets":[{"platform":"youtube","title":"Launch day","description":"Here it is."},{"platform":"instagram","caption":"Here it is. #launch"}]}'
```

Answer: `201` with the post in `data`.

`DELETE /posts/:id`: cancels the post the way the app does. A scheduled post goes back to a draft (its plan slot and
X allowance are given back). A post being sent stops every destination that hasn't reached its platform yet;
anything already live stays live. The answer is the post in `data`, with `stopped` and `unscheduled`.

```sh
curl -X DELETE https://www.outlly.com/api/v1/posts/POST_ID -H "Authorization: Bearer outl_YOUR_KEY"
```

## Queue

`GET /queue/next`: the earliest open time in the posting queue set in **Settings > Queue slots**, in the studio's
time zone. Use `at` as `scheduledAt`. Query: `exclude` (a post id) leaves that post out of the taken times, for when
you are moving it. 60 calls a minute per key, shared with the MCP tool `next_queue_slot`.

```sh
curl https://www.outlly.com/api/v1/queue/next -H "Authorization: Bearer outl_YOUR_KEY"
```

```json
{ "data": { "at": "2026-12-20T03:30:00.000Z", "slots": 5, "timezone": "Asia/Kolkata", "reason": null } }
```

`at` is `null` when no queue times are set (`slots` is `0`) or every one in the next 8 weeks is taken; `reason` says
which in plain words.

## Webhooks

The studio owner adds webhooks in **Settings > API and webhooks**: an `https://` URL and the events to send.
The signing secret is shown once. The URL must be public: no user name or password in it, port 443 or 8443 only, and no
address that is private, loopback, link-local or a cloud metadata service (checked after DNS, on save and before every
delivery). Webhooks stop when the plan no longer has the API: deliveries still queued then are marked failed with
"Your plan has no webhooks." and are not counted against the webhook.

Events:

| Event | When | `data` |
| --- | --- | --- |
| `post.scheduled` | A post is booked for a time | `{ post }` |
| `post.published` | The post finished sending and every destination that was not stopped is live | `{ post }` |
| `post.failed` | The post finished sending and at least one destination failed (a Stop is not a failure) | `{ post }` |

`post.published` and `post.failed` come once per outcome, when the whole post has settled: never one per destination,
and never for a try that is retried. `post.status` is `published`, `partial` (some live, some failed) or `failed`, and
`post.targets` says which destination did what (`errorCode`, `errorMessage` are the platform's own words). A post that
is retried from the app and settles again sends a new event.

Settings can also send a `test` event.

Each delivery is a `POST` with a JSON body:

```json
{ "id": "evt_...", "event": "post.published", "createdAt": "2026-12-20T09:30:04.000Z", "data": { "post": { "id": "post_id", "status": "published", "targets": [{ "platform": "youtube", "status": "published", "url": "https://..." }] } } }
```

Headers: `X-Outlly-Event`, `X-Outlly-Delivery` (the delivery id; the same on every retry) and

```
X-Outlly-Signature: t=1797760204,v1=5f2b...
```

`v1` is the hex HMAC-SHA256 of `t + "." + body` with the webhook secret. Check it before trusting the body, and
refuse a `t` more than 5 minutes old:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, header, rawBody) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!m || Math.abs(Date.now() / 1000 - Number(m[1])) > 300) return false;
  const want = createHmac("sha256", secret).update(`${m[1]}.${rawBody}`).digest("hex");
  return timingSafeEqual(Buffer.from(want), Buffer.from(m[2]));
}
```

Answer with any `2xx` within 10 seconds. Anything else (a redirect too) is a failed try, and Outlly tries again after
1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours. After 10 deliveries in a row that used up every try, the
webhook is turned off; turn it back on in Settings. The last 30 days of deliveries are listed there.
