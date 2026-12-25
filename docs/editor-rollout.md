# Device rendering: rollout, checks and what is still untested

How making videos on the creator's own device is switched on, what was checked before it shipped, how to read the
numbers in the admin, and what nobody has tested yet. Rounds R1578 to R1584 built it (Editor brief phases 1 to 6);
R1585 adds the switch and this document (phase 7).

## What it is

A creator can make an Editor export or a Shorts Clipper clip in the browser, on their own phone or computer, and
not on Outlly's servers. The server export is unchanged and is always there: every way out of a device problem ends
at "use Outlly's servers".

| Piece | Where |
| --- | --- |
| Device check, sizes, time estimate | `lib/render/caps-core.ts`, `lib/client/render/caps.ts` |
| The render itself (worker, encoder, file) | `lib/client/render/engine.ts`, `lib/client/render/render.worker.ts` |
| Battery saver, Balanced, Maximum performance | `lib/render/modes-core.ts`, `lib/client/render/lag.ts`, `lib/client/render/power.ts` |
| Export window | `components/editor/export/ExportModal.tsx` |
| Clipper on the device | `components/clipper/ReviewScreen.tsx`, `components/clipper/ClipEditor.tsx` |
| The switch | `lib/render/rollout-core.ts`, `lib/render/rollout.ts`, `lib/client/render/offer.ts` |
| Admin card and numbers | `components/admin/DeviceRenderCard.tsx`, `lib/render/load-core.ts`, `lib/render/load.ts` |

## The switch

Admin, Platforms, the "Device rendering" card. Three choices, saved as the setting `rendering`:

- **Editor**: the export window offers "On this device".
- **Shorts Clipper**: clips can be made on the device.
- **Share of studios**: 5, 10, 25, 50 or 100 in 100. A studio's place is fixed by its id (`bucketOf`), so a studio
  that had it at 10 still has it at 25, and nobody flips back and forth as the share grows. The admin route takes
  only those five numbers; any other share is refused (R1586).

The default is on for both, for every studio, which is how R1580 to R1584 already run in production. Nothing changes
on deploy.

How a change reaches people: the page asks `GET /api/me/rendering` when the Editor or the Clipper opens and again
each time the export window is opened (at most once in 30 seconds). When the answer is no, the choice of where to
make the video is not drawn at all. In the Editor the export then goes to Outlly's servers. In Shorts Clipper the
clip is made in the tab ("Export in this tab"), as it was before device rendering; that still runs in the creator's
browser, not on the servers. An export that is already running on a device is not stopped by the switch; it
finishes and can be saved, and its battery reading keeps updating (R1586).

If the question fails (offline, a server error), the page keeps what it last knew. A browser that never got an
answer offers device rendering, the same as before R1585.

### Rolling back

Turn both switches off. No deploy, no data to clean up: device files never reached Outlly unless the creator
saved one to the Media Library, and those are ordinary library videos.

### Opening it step by step

For a new risky change to the device renderer: set the share to 5, watch the numbers below and the error reports
for a day, then 10, 25, 50, 100. Turn it off at any step.

## Reading the numbers

The same admin card shows "Rendering in the last 7 days" against the 7 days before:

- **Editor exports on Outlly's servers**: finished rows in `editorRender`.
- **Clips on Outlly's servers** and **clips made on a device**: `render_rendered` clip events; the event says who
  made the clip.
- **Server time**: start to finish of those server exports and clips, added up. Only finished ones are counted. A
  render that failed, was cancelled or ran out of memory adds nothing, and for one that was tried again only the last
  go is counted, so the real time is higher than the card shows.
- **Clips made on a device** counts every clip the creator's browser made, which includes "Export in this tab". With
  the Clipper switch off this number does not drop to zero.

What it cannot show: Editor exports made on a device. They send nothing to Outlly (that is the point), so they are
not counted anywhere. The saving shows up as fewer server exports and less server time for the same number of
active studios, not as a count of device exports. Read it next to the studio count on the admin dashboard; a quiet
week also lowers the server numbers.

At most 5,000 rows a week are read for each kind. Past that the card still shows numbers, but they are a floor.
The page reads those rows each time it is opened; neither table has an index made for this question, so with a lot
of history the card will get slow before it gets wrong. Not changed yet (it needs a database migration).

## Publishing

A video made on the device is a file in the browser. "Save to Media Library" uploads it through the same upload
the library uses, and "Open in Create" then opens `/create?media=<id>` with the video attached, so it is scheduled
and published exactly like any other library video. Nothing in the publishing code knows where a video was made.

## Storage and privacy

- The file is written to the browser's private storage for the site (the folder `outlly-renders`). Other sites
  and other browser profiles cannot read it.
- It is removed 60 seconds after the export window lets go of it (`RELEASE_MS`), and anything older than a day is
  swept the next time a render starts (`KEEP_MS`), which covers a tab that was closed mid-way.
- `GET /api/me/rendering` needs a signed-in studio, answers only that studio's own yes or no, and is never
  cached. `GET` and `PUT /api/admin/rendering` need an admin with the Platforms permission; a change is written to
  the admin log with who made it and what the setting now is. Unknown fields are refused.
- The switch is a convenience, not a lock: it decides what the page offers. It does not need to be a lock, because
  a device render uses the creator's own media, which they can already download, and uses none of Outlly's compute.

## Checked before shipping

All of this was measured on one Windows desktop (Microsoft Edge, 14 logical cores, 32 GB, plugged in) against a
local production build. Treat the times as one data point, not as what creators will see.

| What | Result |
| --- | --- |
| A 10 second, 300 frame, 720 by 1280 project with sound, made on the device | 3 to 4 seconds in Maximum performance and in Balanced, 6 to 7 seconds in Battery saver (which rests about half the time). The files are H.264 with AAC sound, 30 frames a second, 300 frames, 10.005 seconds, checked with ffprobe. |
| The same project at 4K (2160 by 3840) | Made in 15 to 20 seconds in Balanced, 23.6 MB, H.264 with AAC, 300 frames, checked with ffprobe. |
| A size the device can't make | Shown switched off with the reason. Picking one that the encoder then refuses says so and offers the largest size that works, or Outlly's servers. |
| Low battery, unplugged (simulated) | Battery saver is suggested; very low says to plug in or use Outlly's servers. |
| A slow or stuttering page (simulated by slowing the processor) | Balanced slows down; the preview's Auto quality steps down one size and says so. |
| The switch off for the Editor | The export window has no "On this device" choice and exports on Outlly's servers. |
| The switch off for Shorts Clipper | "Make on this device" is gone and the clip editor offers "Export in this tab", as it did before device rendering. |
| The switch turned off while the export window had "On this device" picked | The next time the window is opened the choice is gone and the export is on Outlly's servers. (A render already running is left to finish by the code; that case was not run.) |
| A device video saved, then opened in Create | The video is in the Media Library (720 by 1280, 10 seconds, ready) and attached to a new post; the servers rendered nothing and no export minutes were used. The file in the browser's storage was gone 70 seconds later. On the local test server the preview picture on Create did not load, because that server is plain http and the page asks for media over https; this was not seen as a fault of device rendering, but it means the preview on Create was not checked. |
| Signed out, or signed in as a creator | The admin routes answer 401 to both, and the studio route answers 401 signed out. A write sent from another site is refused (403), and a body with an unknown field, a share over 100 or a wrong type is refused (400). An admin account without the Platforms permission was not tried. |
| A phone-sized window (390 wide, in the desktop browser) | The export window and the admin card fit with no sideways scroll. The share buttons are 44 px tall and each switch sits in a row at least 44 px tall. |

Unit tests: `tests/round-1578-*` to `tests/round-1585-rollout.test.ts`.

### The encoder that gives up part-way

In back-to-back device exports on that desktop, a few stopped with an error before finishing. One was caught with
its reason: the browser's own video encoder reported "OperationError: Encoding error." after frame 288 of 300,
once in 36 exports, while the machine was busy with other work. Nothing was wrong with the project, and the same
export worked on the next try.

Since R1584 the render worker handles it: when the encoder gives up part-way (`encoderTripped` in
`lib/render/job-core.ts`), the render starts over once, asking for the software encoder, and the export window
says the video is being made again and will take longer. If it stops a second time, the window says the video
couldn't be made on this device and offers to try again or use Outlly's servers; no broken file is kept.

What is not known: how often this happens on other machines, and whether a phone's encoder fails the same way.
If error reports show device exports failing in production, lower the share or switch the Editor off while it is
looked at.

## Not tested

Say this plainly to anyone who asks whether it works on their phone.

- **No real phone or tablet.** Not an iPhone, not an iPad, not an Android phone. Everything above ran in a desktop
  browser; the phone-sized check is only a narrow window. Safari was not run at all: no Mac or iPhone was
  available.
- **The Android app's own renderer** (R-APP27 and R-APP28, Media3) is covered by unit tests on the build machine
  and has never run on a device or an emulator. Its signed build has not been uploaded to Play.
- **There is no iPhone app.** `iosRenderer` in `lib/client/render/engine.ts` says so and always answers
  unavailable.
- **Heat, a phone call or a locked screen during a render, a full disk, a tab put in the background by the
  phone.** The code handles the cases it can see (a stopped render says so and keeps nothing), but none was tried
  on real hardware.
- **Production numbers.** The before and after in the admin card will be real once creators use it. There is no
  measured saving yet, and none is claimed.
- **Slow or metered connections.** The render reads the project's media over the network; only a local server was
  used.

### When a real device is at hand

1. Open a project with one video clip, a title and sound. Export 720p "On this device" in each of the three modes.
   Play the file in the phone's own gallery and check the sound is in step at the end.
2. Lock the screen half-way through one export. It should either finish or say it stopped; it must not leave a
   file that won't play.
3. Start an export at the largest size offered, then at one size that is switched off: the reason should read
   sensibly for that phone.
4. Save one to the Media Library, open it in Create, and schedule it.
5. In Shorts Clipper, make one clip on the device and one on Outlly's servers; compare them.
6. Note the phone, the browser and its version, and the times shown, and add a row to the table above.
