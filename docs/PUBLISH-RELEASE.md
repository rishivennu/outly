# Publishing release check (R1471)

What must hold before a release that touches publishing, how the automated check proves it against fake providers,
and the manual canary that proves it against real ones.

## The guarantees

1. A scheduled post goes out once, even if its job fires twice or the sweeper also picks it up.
2. A destination is `published` only after the platform confirms it (a `published` status answer, or a post found by
   `findExisting` during reconciliation). Practice accounts never get a link.
3. A refused token (`AUTH_EXPIRED`) fails only that destination, moves its account to `needs_reconnect`, and leaves
   the post `partial`. Retry is refused until the account is reconnected.
4. Reconnecting the same account updates the same row (same id), so the destination keeps its upload and its
   publish marker.
5. Retry sends only the failed destination. The live one is never uploaded, published or polled again.
6. If the lost answer hid a post that did go live, the retry records that post instead of publishing a second one.
7. After everything is live, Retry, Send again, the scheduled job, the sweeper and stale upload/publish jobs are all
   no-ops.
8. Two Retry requests at the same moment queue the destination once and post it once. A retry whose enqueue fails
   leaves the destination failed, exactly as it was, so Retry works again.

## Automated check (fake providers)

`tests/round-1471-publish-release.test.ts` runs the whole chain on a throwaway SQLite database (`tests/preload.ts`),
with one scripted fake provider per platform, a captured queue, and `fetch` replaced by a recorder so any network
call fails the test.

```sh
TEST_DB=r1471.db bun test tests/round-1471-publish-release.test.ts
```

Run it together with the existing publishing suites, one file per process:

```sh
TEST_DB=r1471-a.db bun test tests/publishing.test.ts
TEST_DB=r1471-b.db bun test tests/round-1095-reconnect.test.ts
TEST_DB=r1471-c.db bun test tests/round-1425-text-publish.test.ts
```

Delete the `prisma/r1471*.db` files afterwards.

| Test | Covers |
|---|---|
| full flow | guarantees 1-5 and 7: scheduled -> YouTube processing -> confirmed; X 401 -> `needs_reconnect`; reconnect; retry X only; each fake platform holds exactly one post |
| the 401 hid a post | guarantee 6: after reconnect, the retry finds the post and never calls publish |
| scheduled job firing twice | guarantee 1, with the sweeper running at the same time |
| two Retry presses at the same moment (x2) | guarantee 8: one upload job (`retry-<target>-<ms>` jobId), one post on a worker that runs every ready job at once |
| a retry whose enqueue fails | guarantee 8: the destination is back to failed with its error, attempts, upload and publish marker; the post stays partial; the next Retry publishes once |

### Fixed in R1471: two Retry requests at the same moment posted twice

`retryTarget` (lib/services.ts) read `platformStatus === "failed"`, then wrote `queued` with a plain `update` and
enqueued `SOCIAL_UPLOAD` without a `jobId`. Two requests that landed together (two tabs, the post sheet and the
publishing view, the support chat card, a retried fetch) both passed the check and queued two uploads. Production
runs the in-process queue (no `REDIS_URL`), where both jobs run at once, and `advance()` allows
`processing -> processing`, so both reached `publisher.publish`: two real posts. Reproduced against the fake
provider before the fix (2 upload jobs, 2 live posts).

Now, like `launchPost` and `scheduledPost`:

- The claim is conditional (`updateMany where platformStatus = "failed"`); the loser gets 409 "Nothing to retry here."
- The enqueue carries `jobId: retry-<target id>-<claim ms>`.
- If the enqueue throws, the destination goes back to failed with its previous error, attempts, account, upload and
  publish marker, but only while it is still this claim's untouched `queued` (matched on `updatedAt`). If that write
  fails too, `requeueStuckTargets` picks the stale `queued` row up as before.
- `syncPost` runs after a successful enqueue, so a failed enqueue never moves the post's status or its webhooks.

Not changed: `advance()` still allows `processing -> processing` in `socialPublish`, so any other source of two
concurrent jobs for one destination would still reach `publish` twice. Every known source is now claimed (launch,
schedule, retry, the sweeper's conditional requeue).

## Production verification

A stored publish ID shows the app received a platform acknowledgement. Neither a stored token nor configured app keys
proves access for a new account. Run the real canary below with a dedicated, authorized test account before claiming
reconnect and retry are verified on that platform. Keep account details and production counts in private release notes.

Check aggregate evidence with a read-only transaction (`BEGIN READ ONLY`) and these queries:

```sql
select platform, count(*) all_time, max("publishedAt")::text last
from "PostTarget" where practice = false and "platformStatus" = 'published' and "platformPostId" is not null group by 1;
select platform, "errorCode", count(*) from "PostTarget" where practice = false and "platformStatus" = 'failed' group by 1, 2;
select platform, status, count(*) from "SocialAccount" where "platformUserId" not like 'mock-%' group by 1, 2;
```

## Real-provider canary

Proves guarantees 2-6 against the real platforms. Run it only with dedicated accounts that belong to the company,
are written down as test accounts, and have no audience. Never use a personal account or a customer's account.

### Before you start

- **One Outlly studio user for canaries only** (a company mailbox, not a person's), on a plan that allows the
  platforms you test.
- **One test account per platform**, owned by the company, with written sign-off from whoever owns the platform
  relationship:
  - YouTube: a test channel on a company Google account. Post as **Private**.
  - Instagram: a professional (Business or Creator) test account with no followers, linked to a test Facebook Page.
  - Facebook: an unpublished test Page, or a Page with no followers.
  - Threads: the Threads profile of the Instagram test account.
  - X: a test account on the app's paid API tier. Skip X if the tier lapsed: it fails with `OUT_OF_CREDITS`, which
    proves nothing about reconnect.
  - LinkedIn, TikTok, Bluesky, Telegram: no confirmed real publish yet. Prove a single publish before trying the
    reconnect path.
- A short, clearly marked test video (5-10 s, vertical, 9:16) captioned `Outlly canary <date> - test, please ignore`.
- Read-only database access for the checks below. Nobody edits rows by hand during the canary.
- A note of the start time. Stop if anything in "Stop when" happens.

### Steps

Use two destinations: **A** stays healthy, **B** goes through reconnect. YouTube (A) plus Instagram (B) is the
cheapest pair with a working publish history.

1. **Schedule.** Create the post, pick A and B, schedule it about 5 minutes out. Expect: status Scheduled.
2. **Confirm.** Wait until both go live. Expect both destinations Published with a link. Open each link while signed
   in as the test account: the post exists, once.
3. **Break B.** Schedule a second canary post to A and B, about 15 minutes out. Right away, remove Outlly's access
   for B **on the platform** (Instagram: Settings > Website permissions > Apps and websites > Remove; YouTube:
   Google Account > Security > Third-party connections). Never edit the database to fake this.
4. **Let it fail.** Expect A Published (confirmed), B Failed with "needs reconnecting", the post Partly live, and the
   B account showing Reconnect in Accounts.
5. **Retry too early.** Press Retry on B once. Expect a refusal ("Reconnect the account first") and nothing queued.
6. **Reconnect.** In Accounts, press Reconnect on B and sign in to **the same test account**. Expect it Connected, as
   the same account. If the sign-in returns a different account, stop: that's guarantee 4 broken.
7. **Retry.** Press Retry on B. Expect B Published with a link and the post Published. Optional, once the single
   retry passed: on a third canary, press Retry in two tabs at once. Expect one tab to say "Nothing to retry here."
   and exactly one copy on the platform.
8. **Count on the platforms.** Signed in to each test account: A has exactly one copy of the second canary, B has
   exactly one.
9. **Clean up.** Remove both canary posts with Outlly's Remove (or on the platform). Leave the test accounts
   connected, or disconnect them in Accounts.

### Database checks (read-only)

After step 4 and again after step 7, for the second canary post:

```sql
select platform, "platformStatus", "errorCode", "platformPostId" is not null as has_id, attempts,
       "publishRequestedAt"::text, "publishedAt"::text
from "PostTarget" where "postId" = '<canary post id>';
select platform, status from "SocialAccount" where id in (select "socialAccountId" from "PostTarget" where "postId" = '<canary post id>');
```

- After step 4: A `published` with an id; B `failed` / `AUTH_EXPIRED`, no id; B's account `needs_reconnect`.
- After step 7: both `published`, each with its own id; A's `publishedAt` unchanged from step 4 (it was not sent
  again); B's account `connected`.

### Pass

Every expectation above holds, each platform has exactly one copy of each canary post, and A was never sent twice.

### Stop when

- A second copy shows up on any platform: stop, remove the extra copy, keep the target rows as they are and report.
- A destination says Published but the link doesn't open, or the post isn't on the account.
- Reconnect lands on a different account than the one that failed.
- Anything is about to go to an account that isn't a listed test account.

### Record

The date, the platforms, the post and target ids (internal notes only, not this repo), screenshots of steps 4 and 7,
and pass or fail per guarantee. Keep the result in private release notes.
