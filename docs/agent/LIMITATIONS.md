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

- Comments and messages are read when the creator presses Sync, or by a `monitor_comments` step of a run (every 15
  minutes for up to 72 hours). There is no constant background scan of every account.
- Analysing a video needs the Agent tab open once, because frames are read in the browser. The step waits and says so.
- A reply whose result could not be confirmed is never re-sent automatically. The item says "we couldn't confirm" and
  the creator confirms before sending again.
- Approving a task runs it straight away in that request. A slow platform can make the approve click take a while;
  the result is still written once, and the page keeps the run moving if the request ends first.
- The plan is at most 20 steps and one model call. It is not a free-running agent loop.
- Practice accounts never reach a real platform, and every output says so.

## Not built in this round

- A second, server-side video pipeline (frames, transcription) so analysis needs no open tab.
- Agent-written replies on platforms that do not have reply APIs in Outlly yet.
- Learning that changes the plan automatically from past results (the agent records outcomes; recommendations stay
  advisory).
- Multi-workspace or agency-wide views of agent activity.
