# Outlly API and webhooks

The public API lets your own tools read your accounts, media and posts, upload files, and create, schedule and cancel
posts. Webhooks tell your tools when a post is scheduled, goes live or fails, and when an account is connected or needs
reconnecting. Both are on every paid plan (not Free).

AI assistants can use Outlly over MCP: see [mcp.md](mcp.md).

Base URL: `https://www.outlly.com/api/v1`

The whole API as an OpenAPI 3.1 file: [`/api/v1/openapi.json`](https://www.outlly.com/api/v1/openapi.json). It needs
no key, so you can load it straight into Postman, an SDK generator or an AI tool.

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
| 403 | `role`, `forbidden`, `platform_off` | The key's person may not do this (for example an Editor scheduling). `platform_off`: a target is on a platform that is switched off on Outlly right now; nothing was saved or booked. |
| 404 | `not_found` | Not there, or not yours. |
| 409 | `conflict`, `media_not_ready`, `media_failed`, `no_direct` and others | Already on its way, a double booking, a repeated Idempotency-Key still running. `media_not_ready` / `media_failed`: a file in the post isn't `ready`. `no_direct`: this server can't take large uploads straight to storage. |
| 411 | `length_required` | A one-call upload without a `Content-Length`. |
| 413 | `too_large`, `use_uploads`, `file_too_big`, `quota_monthly`, `quota_storage`, `storage_full` | `too_large`: the JSON body is over 256 KB. On `/api/v1/mcp` the code is `-31413` and, when `Content-Length` says so, it comes before the key is checked. See [mcp.md](mcp.md). `use_uploads`: a one-call upload over 8 MB. `storage_full`: a large upload sent more bytes than it said at the start. The others: the file is over the plan's file size, monthly uploads or storage. |
| 422 | `idempotency_key_reused` | The Idempotency-Key was already used with a different body. |
| 429 | `rate_limited` | Too many calls. Wait for `Retry-After` seconds. |
| 500 | `internal`, `queue_failed` | Something broke on our side. `queue_failed`: a post being queued hit an error after it was booked and is a draft now. |
| 503 | `maintenance`, `queue_busy`, `uploads_busy` | A short maintenance window; `queue_busy`: the queue was too busy to hold a slot (the post is left as it was), try again in a moment with the same Idempotency-Key; `uploads_busy`: too many one-call uploads at once. Wait for `Retry-After` seconds. |
| 504 | `upload_timeout` | A one-call upload took more than 60 seconds to store. Nothing was kept and no space is held: send it again. |

Other codes from the app (for example `format_unsupported`) come through lower-case.

## Rate limits

120 calls a minute per key in all. Creating posts: 30 a minute. Cancelling: 20 a minute. One-call uploads: 20 a
minute per studio (all its keys together). Starting large uploads: 20 a minute. More than 30 calls a minute with a wrong key from one address are answered with `429` for a minute, whatever key they carry.

## Accounts

`GET /accounts`: the connected accounts the key may post to.

```sh
curl https://www.outlly.com/api/v1/accounts -H "Authorization: Bearer outl_YOUR_KEY"
```

```json
{ "data": [{ "id": "acc_id", "platform": "instagram", "username": "yourbrand", "displayName": "Your Brand", "avatar": null, "status": "connected", "practice": false, "connectedAt": "2026-12-01T10:00:00.000Z" }] }
```

## Media

`GET /media`: the media library, newest first.
Query: `kind` (`image`, `video` or `document`), `q` (file name), `cursor` (the `nextCursor` of the page before).

```sh
curl "https://www.outlly.com/api/v1/media?kind=video" -H "Authorization: Bearer outl_YOUR_KEY"
```

`GET /media/{id}`: one file. Poll it after an upload: `status` goes `uploading`, then `processing` (videos only), then
`ready`, or `failed`. A post takes a file only once it is `ready`; before that `POST /posts` answers `409`
`media_not_ready` (or `media_failed` for a file that never finished). A file in Trash still answers, with `inTrash`
set to `true`.

```json
{ "data": { "id": "media_id", "name": "launch.mp4", "kind": "video", "mimeType": "video/mp4", "bytes": 52428800, "status": "processing", "duration": null, "width": null, "height": null, "createdAt": "2026-12-20T09:30:00.000Z", "inTrash": false } }
```

`DELETE /media/{id}`: moves the file to Trash for 30 days, as in the app. Add `?purge=1` to delete it for good and free
its space at once. A file a post uses, or one still uploading (cancel the upload instead), is refused with `409`.

### Uploading files

Outlly takes MP4 and MOV videos and JPEG photos. Every file is checked twice: by its name and type, and by its
content (an `.mp4` that is really a web page is refused with `415`). Each file counts against the plan's file size
limit and storage, the same as an upload in the app. A file over either is refused with `413` before anything is kept,
with `file_too_big`, `quota_monthly` or `quota_storage` as the code and the plan's numbers in the message.

**Small files (up to 8 MB): one call.** `POST /media` with the file as the body. Set `Content-Type` to `video/mp4`,
`video/quicktime`, `image/jpeg` or `application/pdf`, send a `Content-Length` (without it the answer is `411`) and
put the file name in `?name=`. A `multipart/form-data` body with the file in a field named `file` works too. A JPEG may
be up to 4 MB. A PDF is a LinkedIn document (format `document`, LinkedIn only, while document posts are open): up to
8 MB through the API and 300 pages; a locked or unreadable PDF is refused with `415`.
A photo or a PDF is `ready` at once; a video is `processing` for a short while. A file over 8 MB is refused with `413`
`use_uploads`: send it the large way. Control characters in the name (a line break, a NUL, a
right to left override) are left out, and a name with nothing else in it gets the default (`video.mp4`, `video.mov`
or `photo.jpg`).

Outlly takes in a few one-call uploads at a time. When it is full the answer is `503` `uploads_busy` with a
`Retry-After` header: wait that many seconds and send the file again. A one-call upload that takes more than 60 seconds is
stopped and answered `504` `upload_timeout`; nothing is kept, so send it again. With an `Idempotency-Key`, a retry with the same
file gets the first answer back and stores nothing new. The same key with another file is refused with `422`. Outlly
compares the type, the name, the length and the bytes: all of them for a photo or a form, the first 64 KB for a raw
video.

```sh
curl "https://www.outlly.com/api/v1/media?name=teaser.mp4" \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: video/mp4" \
  -H "Idempotency-Key: 6d0c1c1e-teaser" \
  --data-binary @teaser.mp4
```

The 8 MB limit keeps a one-call upload inside what the web server reads in one request. Bigger files go straight to
storage, never through Outlly's servers.

**Large files: straight to storage.**

1. `POST /media/uploads` with `{ "name": "launch.mp4", "type": "video/mp4", "size": 52428800 }`. The file is checked
   and its size is held against the plan now, so a file that won't fit is refused before you send a byte.
   The answer is an upload with an `id` (the file's id) and a `mode`:
   - `put`: one `PUT` of the whole file to `url` with the `headers` given, before `urlExpiresAt` (about 15 minutes).
     This URL can't be renewed. If it runs out, `DELETE /media/uploads/{id}` and start again with a new
     `Idempotency-Key` (a retry under the old key answers the same, expired URL).
   - `multipart`: the file goes in `parts` pieces of `partSize` bytes (the last one smaller). Ask for part URLs with
     `POST /media/uploads/{id}/parts` and `{ "uploadId": "...", "parts": [1, 2, 3] }` (up to 24 a call). Each URL
     lasts `urlTtlSeconds` and takes exactly that part's bytes. `PUT` each part and keep the `ETag` it answers.
2. `POST /media/uploads/{id}/complete` with `{ "uploadId": "...", "done": [{ "n": 1, "etag": "...", "size": 5242880 }] }`
   (for `put`, send `{}`). Outlly checks the file is all there, is the size you said and really is a video, then starts
   processing. Calling it again is safe: it answers the same file.
3. Poll `GET /media/{id}` until `status` is `ready`.

`DELETE /media/uploads/{id}` cancels an unfinished upload and frees the space it held. An upload not finished by
`expiresAt` (a day) is cancelled the same way. With an `Idempotency-Key` on step 1 a retry gets the same upload back
and holds the space once.

```sh
KEY="Authorization: Bearer outl_YOUR_KEY"
UP=$(curl -s https://www.outlly.com/api/v1/media/uploads -H "$KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: 9b1e7f2a-launch" \
  -d '{"name":"launch.mp4","type":"video/mp4","size":52428800}')
ID=$(echo "$UP" | jq -r .data.id); UPLOAD=$(echo "$UP" | jq -r .data.uploadId)
PART=$(echo "$UP" | jq -r .data.partSize); COUNT=$(echo "$UP" | jq -r .data.parts)
split -b "$PART" -d -a 4 launch.mp4 part.
URLS=$(curl -s "https://www.outlly.com/api/v1/media/uploads/$ID/parts" -H "$KEY" -H "Content-Type: application/json" \
  -d "{\"uploadId\":\"$UPLOAD\",\"parts\":[$(seq -s, 1 "$COUNT")]}")
DONE=""
for N in $(seq 1 "$COUNT"); do
  F=$(printf "part.%04d" $((N - 1)))
  ETAG=$(curl -s -X PUT --data-binary @"$F" -D - "$(echo "$URLS" | jq -r ".data.urls[\"$N\"]")" -o /dev/null | tr -d '\r' | awk -F': ' 'tolower($1)=="etag"{print $2}')
  DONE="$DONE{\"n\":$N,\"etag\":$(echo "$ETAG" | jq -R .),\"size\":$(wc -c < "$F")},"
done
curl -s "https://www.outlly.com/api/v1/media/uploads/$ID/complete" -H "$KEY" -H "Content-Type: application/json" \
  -d "{\"uploadId\":\"$UPLOAD\",\"done\":[${DONE%,}]}"
curl -s "https://www.outlly.com/api/v1/media/$ID" -H "$KEY"
```

When the server has no storage bucket to send to, `POST /media/uploads` answers `409` `no_direct`: use the one-call
upload for files up to 8 MB there. Outlly never fetches a file from a URL you send.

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
| `mediaId` | string | Required, except on a text post. A file from `GET /media`. |
| `targets` | array | Required. One per platform: `platform`, and optional `accountId`, `title`, `caption`, `description`, `hashtags`, `firstComment`, `options`. |
| `title` | string | Optional. |
| `format` | `video`, `photo`, `carousel`, `story`, `text` | Optional, default `video`. Photo, carousel and Story: send `items` too. |
| `items` | array | `{ mediaId, altText }` slides in order; the first is `mediaId`. |
| `scheduledAt` | string | Optional ISO 8601 time. Left out: a draft. |
| `schedule` | `"queue"` | Optional. Books the post into the next open queue slot instead of a time you pick. Not with `scheduledAt`. See [Queue](#queue). |

A text post (`"format": "text"`) is words only: no `mediaId` and no `items`, and every target needs a `caption`.
Send `"format": "text"` on every save of a text post; without it the post reads as a video and needs a `mediaId`.
Text posts go to X, Threads, Facebook and LinkedIn. Instagram and YouTube need a photo or a video, so a
text post with a place that needs one is refused with `400 format_unsupported`. The caption limits are X 280 (counted the way X
counts: every link is 23, an emoji or a CJK character is 2), Threads 500, LinkedIn 3000 (each of `\ | { } @ [ ] ( ) < > # * _ ~`
counts 2, because LinkedIn gets it with a backslash in front) and Facebook 5000, hashtags included; over the limit is `422 platform_limit` when it is scheduled. A text post to X uses the X allowance like any
X post. In every answer and webhook payload a text post has `"format": "text"`, `"mediaId": null` and `"items": []`.

Bluesky and Telegram are switched off on Outlly right now: a target with `"platform": "bluesky"` or `"telegram"` is
refused with `403 platform_off` and nothing is saved.

```sh
curl https://www.outlly.com/api/v1/posts \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 6f1c2a9e-text-01" \
  -d '{"format":"text","targets":[{"platform":"threads","caption":"Doors open at nine."},{"platform":"linkedin","caption":"Doors open at nine."}]}'
```

`firstComment` goes up a few seconds after the post is live on Instagram (up to 2200 characters), YouTube (10000),
X (280, as a reply) and Threads (500, as a reply; an emoji counts as its UTF-8 bytes there, as Threads
counts it). Other platforms ignore it. Longer than the limit is refused when the
post is scheduled or sent, never cut. If it can't go up, the post stays live.

`options` sets what the platform itself asks for at upload, per target. YouTube takes `visibility` (`public`,
`unlisted` or `private`), `madeForKids` and `notifySubscribers` (true or false). Threads takes `topicTag` (1 to 50
characters, no period or `&`; a leading `#` is dropped) and `linkAttachment` (an `https://` link, used on text posts).
Leave a key out and its stored value stays; send `"options": null` to go back to the platform's defaults. Options for any
other platform, or a value outside these rules, are refused with `400`. A post's targets carry `options` with only the
choices that differ from the defaults (`{}` when none, `null` on a platform without options), in answers and webhooks.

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

Answer: `201` with the post in `data`. With `"schedule": "queue"` the answer also has `queue`: `{ "at", "timezone" }`.

`PATCH /posts/:id`: books a draft, or moves a booked post, to `scheduledAt` or (with `"schedule": "queue"`) into the
next open queue slot. Send one of the two. The same checks and roles as `POST /posts` apply, and an `Idempotency-Key`
works the same way. Answer: `200` with the post in `data`, and `queue` when it was queued.
It also takes `targets`: `[{ "platform", "options" }]`, to change the options of destinations the post already has.
The keys you send are merged onto the stored ones (`null` resets them) before any booking in the same call. A post that
has gone out answers `409`.

```sh
curl -X PATCH https://www.outlly.com/api/v1/posts/POST_ID \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -d '{"schedule":"queue"}'
```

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

`GET /queue/next` only looks: it does not hold the time, so two callers can be shown the same one. To book a post
into the queue, send `"schedule": "queue"` to `POST /posts` or `PATCH /posts/:id` instead. Outlly then picks the slot
and holds it in the same step, so two posts queued at the same moment never share a slot on the calendar the key's
person sees; two team members with no accounts in common can be given the same time. A post being moved does not
count its own time as taken.

The queue is the calendar the key's person sees: a team member limited to some accounts, and the owner looking at one
profile, only count the posts shown to them, the same as `GET /queue/next` and the studio's Next queue slot button.
A post scheduled at a time you pick is never moved by the queue, and it may sit on a queue time.

An API key always uses the studio's queue, never a workspace's own times: a key carries no workspace pick, so
`GET /queue/next` and `"schedule": "queue"` read the same queue. A workspace (client or brand) with its own times in
**Settings > Queue slots** uses them only in the studio while that workspace is picked.

```sh
curl https://www.outlly.com/api/v1/posts \
  -H "Authorization: Bearer outl_YOUR_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: 6f1c2a9e-queue-01" \
  -d '{"mediaId":"MEDIA_ID","schedule":"queue","targets":[{"platform":"instagram","caption":"Here it is."}]}'
```

```json
{ "data": { "id": "post_id", "status": "scheduled", "scheduledAt": "2026-12-20T03:30:00.000Z", "...": "..." }, "queue": { "at": "2026-12-20T03:30:00.000Z", "timezone": "Asia/Kolkata" } }
```

When no queue times are set, or none is open in the next 8 weeks, the answer is `409` with code `no_queue_slots` or
`queue_full` and the same `reason` words as `GET /queue/next`; a new post is kept as a draft and the error carries
`draftId`. A repeat with the same `Idempotency-Key` gets the first booking back and books no second slot.

A post that cannot be queued is left as it was: a booked post keeps its time, a draft stays a draft. If it is refused
after it was booked into a slot, a post that was booked before goes back to its earlier time, or becomes a draft when
that time can no longer be booked, and the error ends with "It is a draft now.". When the queue is too busy to hold
the slot, the answer is `503` with code `queue_busy`: try again in a moment with the same `Idempotency-Key`.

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
| `account.disconnected` | A platform stopped accepting Outlly's access: the account needs reconnecting | `{ account, cause, reason }` |
| `account.connected` | An account was connected for the first time, or reconnected | `{ account, cause, reason }` |

`post.published` and `post.failed` come once per outcome, when the whole post has settled: never one per destination,
and never for a try that is retried. `post.status` is `published`, `partial` (some live, some failed) or `failed`, and
`post.targets` says which destination did what (`errorCode`, `errorMessage` are the platform's own words). A post that
is retried from the app and settles again sends a new event.
An `errorCode` is one of `AUTH_EXPIRED`, `RATE_LIMITED`, `MEDIA_REJECTED`, `NETWORK`, `PLATFORM_DOWN`, `NOT_CONNECTED`,
`DUPLICATE`, `FORBIDDEN`, `NEEDS_APPROVAL`, `CANCELED`, `OUT_OF_CREDITS`, `PLATFORM_OFF`, `TOO_LONG`,
`MISSED_SLOT` or `UNKNOWN`.
An `errorCode` of `PLATFORM_OFF` means the platform is switched off on Outlly right now, so nothing was sent there.
An `errorCode` of `TOO_LONG` means the words could not be shortened to fit the platform's limit as it counts them, so
nothing was sent there.
An `errorCode` of `OUT_OF_CREDITS` means the platform refused the call because the API credits it is sent with ran out
(X answers 402), so it did not go up there. It is not retried on its own: send it again once the credits are back.
An `errorCode` of `MISSED_SLOT` means the post could not start until long after its time, so Outlly held it back instead
of posting it late. Nothing went out there: pick a new time or send it now.

`account` is `{ id, platform, username, displayName, status }`: never a token. `reason` is plain words you can show a
person. `cause` says where Outlly found out: `token_refresh_refused`, `publish_auth_expired`, `remove_auth_expired`
or `import_auth_expired` for `account.disconnected`, and `new` or `reconnected` for `account.connected`. One change sends one event: two posts
failing on the same expired account send one `account.disconnected`. Webhooks made before these events existed keep
the events they had; tick the new ones in Settings to get them.

```json
{ "id": "evt_...", "event": "account.disconnected", "createdAt": "2026-12-20T09:30:04.000Z", "data": { "account": { "id": "acc_id", "platform": "instagram", "username": "yourbrand", "displayName": "Your Brand", "status": "needs_reconnect" }, "cause": "publish_auth_expired", "reason": "The platform said Outlly's access expired while sending a post. Reconnect the account in Outlly." } }
```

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
