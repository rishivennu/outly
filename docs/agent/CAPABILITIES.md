# Outlly Agent: platform capability matrix

The agent can only do what Outlly's own platform integrations can do. The table below is what the code supports
today (`PLATFORM_CAPS` in `lib/agent/capabilities-core.ts`). It is not what the platforms offer in general.

| | Instagram | Facebook | YouTube | TikTok | X | Threads | LinkedIn |
|---|---|---|---|---|---|---|---|
| Post a video | Yes (Reels) | Yes (Page) | Yes (Shorts) | Yes | Yes | Yes | Yes |
| Post a photo | Yes (JPEG, carousels) | Yes (Page) | No | No | Yes (up to 4) | Yes (carousels) | Yes |
| Post text only | No | No | No | No | No | No | No |
| Schedule | By Outlly | By Outlly | By Outlly | By Outlly | By Outlly | By Outlly | By Outlly |
| Read comments | Yes | No | Yes | No | Partly (paid API credit) | Yes | No |
| Reply to comments | Yes | No | Yes | No | Yes | Yes (500 characters) | No |
| Read direct messages | Yes | Yes (Messenger) | No | No | No | No | No |
| Reply to direct messages | Yes (24 h window) | Yes (24 h window) | No | No | No | No | No |
| Post numbers | Yes | Yes | Yes | Yes | Account totals only | Yes | Only what Outlly recorded |

"By Outlly" means Outlly holds the post and publishes it at the chosen time; the platform's own scheduler is not used.

## States of one capability on one account

The page and the planner see one of these per account and capability, with a one-line reason:

| State | Meaning |
|---|---|
| `enabled` | The agent can do it now. A practice account says so: nothing reaches the real platform |
| `unavailable` | Outlly's integration for this platform does not do it. Stated first, before any setting |
| `blocked_by_settings` | The creator's agent settings leave out this account, this platform or this kind of action |
| `reconnect` | The account is disconnected or its token ran out without a way to renew it |
| `not_on_plan` | The plan does not post to this platform |
| `permission_required` | Direct messages are switched off in Outlly for this platform |
| `out_of_credits` | The platform's paid API credit is used up (X today) |

The planner only plans with `enabled` capabilities. An instruction that asks for something else becomes a `blocked`
step that names the reason and what is possible instead (for example: "Outlly can't reply to Facebook comments yet.
Reply on Facebook."). The agent never pretends the action happened.

## Requirements outside the code

| Platform | Needed for | Status to check before relying on it |
|---|---|---|
| Meta (Instagram, Facebook, Threads) | Publishing, comments, messages | App review for the Facebook and Threads apps was in progress at the last check; only approved permissions work for people outside the app's test users |
| TikTok | Publishing | The app's audit status decides whether posts can be public |
| X | Everything | Paid API credits. When they run out every X action reports `out_of_credits` |
| YouTube | Publishing, comments | API quota per day |
| LinkedIn | Publishing | Comment and analytics products are not part of Outlly's integration |

When a permission is missing the capability shows as not available with the reason; the integration is not faked.
