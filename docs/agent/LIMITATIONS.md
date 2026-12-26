# Outlly Agent: known limitations

Written plainly so nobody is surprised. Nothing here is hidden from creators: the product says the same thing at the
moment it matters.

## Things the agent does not do

| Not done | Why | What the creator gets instead |
|---|---|---|
| Subtitles | Subtitles are made in the browser by the caption editor, which listens to the video. There is no server-side transcription | The step hands off with a link to Create's caption editor |
| Thumbnails or any generated image | Outlly does not generate images | The cover picker in Create |
| Text-only posts | The agent prepares posts from a photo or a video in the library | The step is blocked with that reason; text posts are written in New post |
| Anything on Bluesky or Telegram | The agent was built before Outlly added them | Not offered while they are switched off; when on, every capability shows as not available, and posts go out from New post |
| Reading or replying to Facebook, TikTok or LinkedIn comments | Those integrations do not include comments | The capability shows as not available and names the app to use |
| Direct messages anywhere except Instagram and Facebook | The other platforms' messages are not part of Outlly | Not available, with the reason |
| Posting from a link or a URL | The agent works with files already in the creator's library | It asks for a file |
| Replies in languages the rules do not cover | Classification rules are written for English and Hindi, and the model fills in the rest only for category and language | Sensitive or unclear messages are escalated, not guessed |
| Understanding dates in languages other than English | Times are parsed by code, which reads English words | It asks when to post instead of guessing |
| Interrupting a tool that is already running | A stop takes effect before the next step | The stop screen says so |
| A conversation history on screen | The page shows the agent's latest answer per run, the plan and the activity timeline, not a full chat transcript | Activity holds everything that happened |

## Things that depend on something outside the code

| Depends on | Effect when it is missing |
|---|---|
| Meta app review (Instagram, Facebook, Threads) | Publishing, comments and messages only work for permissions the app actually has. The capability matrix shows what is possible for the connected account |
| TikTok app audit | Posts may be private only |
| X API credits | Every X action reports "out of credits" until they are topped up. The page says so |
| YouTube quota | Reads and posts fail with the platform's reason, retried with backoff |
| A model key | Without it the planner falls back to a keyword plan, and captions, analysis and classification report honestly that they could not run |
| The cron sweep | Without it, runs only move while a tab is open. Scheduled posts still go out through the existing publisher |

## Design choices worth knowing

- Comments and messages are read when the creator presses Sync, when they ask the agent to reply to comments
  (`reply_to_comments`), or by a `monitor_comments` step of a run (every 15 minutes for up to 72 hours). There is no
  constant background scan of every account.
- "My last post" means the newest post published through Outlly on an account the agent settings allow (Instagram,
  YouTube, X or Threads). A post made in the platform's own app is not seen by the agent.
- A post its platform no longer has (deleted, archived or taken down there) is not "my last post" (R1454). When a
  comment read or a numbers read finds one, Outlly flags it "Needs verification" in the library, says so in plain
  words, and the reply step moves to the newest post that is still up, at most three posts per ask. These
  background reads only flag: Instagram gives the same answer for a post it removed and for one the app may no
  longer read, so the delete is recorded only by the creator's own check from the library (Sync now, or Check now
  on the post), at least 15 minutes after the first miss. The inbox's Check now reads comments and only flags.
  While a post is flagged, the numbers sync asks Instagram only whether it is there, comment reads ask again at
  most every 6 hours, and a post that is seen again is unflagged. Only Instagram can be asked whether a post still
  exists; on the other platforms a refused read is reported as it is.
- One "reply to comments" ask reads up to 20 comments per platform and spends at most 12 model calls on sorting and
  drafting (a sync or a monitoring check spends 6). Comments past that stay in the inbox with no draft; the step says
  how many, and asking again drafts them.
- An account or platform left out of the agent settings is not read, drafted for or answered by the agent. The
  creator can still reply there by hand.
- Accounts picked in the composer narrow that one task: its plan and every step (listing accounts, comments, drafts,
  numbers) stay inside the pick and the agent settings together. A pick never adds an account the settings leave
  out (R1453). A `monitor_comments` step is part of its task, so it keeps the pick for its whole watch. Work outside
  a task (Sync, the inbox's Check now, the background sweep) follows the agent settings only.
- Analytics follow the same accounts (R1453). A post that went out on an allowed and a left-out account shows the
  allowed one only; the platform is still asked for the whole post, because post numbers are cached per post.
  Recommendations are kept per platform, not per account, so advice for a platform the agent may use can come from
  any of the creator's accounts on it, and general advice (no platform) is always shown. A teammate's seat alone
  does not filter recommendations; the agent settings or a pick do.
- When a step is refused over an account, the message names the pick only when accounts were picked for that task;
  otherwise it points to the agent settings.
- The agent cannot change its own settings from a task. "Stop replying to comments" starts nothing and answers with
  where the switch is: Agent settings, Draft comment replies (or Automation mode set to Suggest, to keep the drafts
  and send nothing). The task then waits as a question; cancel it once the switch is set. The planner knows the
  usual ways of saying no replies; unusual wording is left to the model, which follows the same rule, so the switch
  is the sure way.
- Only a plain order to reply ("reply to the comments on my last post") skips the model. One with any other word
  in it ("in Hindi", a typo, "the post about Goa") is planned by the model. Without a model key the keyword plan runs
  the plain reply step and that extra detail is not used.
- Analysing a video needs the Agent tab open once, because frames are read in the browser. The step waits and says so.
- A reply whose result could not be confirmed is never re-sent automatically. The item says "we couldn't confirm" and
  the creator confirms before sending again.
- Approving a task runs it straight away in that request. A slow platform can make the approve click take a while;
  the result is still written once, and the page keeps the run moving if the request ends first.
- The plan is at most 20 steps and one model call. It is not a free-running agent loop.
- Practice accounts never reach a real platform, and every output says so.

- Scheduling (R1588): Outlly has no "pinned date" field on a post yet. What a spread never moves: published and
  publishing posts, posts due in the next 10 minutes, drafts and failed posts, posts going to an account that needs
  reconnecting, and every post that fits the rhythm when the creator says "only move the conflicting ones". Naming
  one post to keep ("leave the launch where it is") is not read yet.
- A cross-post that also goes to an account the agent may not manage keeps its date (one time moves every
  destination) and is listed as blocked; the card offers the same inline "allow the agent" (or reconnect) control
  as other previews. It is never moved silently.

## Not built in this round

- A second, server-side video pipeline (frames, transcription) so analysis needs no open tab.
- Agent-written replies on platforms that do not have reply APIs in Outlly yet.
- Learning that changes the plan automatically from past results (the agent records outcomes; recommendations stay
  advisory).
- Multi-workspace or agency-wide views of agent activity.
