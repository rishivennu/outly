/** R1410: request bodies of the /api/agent routes (pure, shared by the routes and the tests). */
import { z } from "zod";
import { PLATFORMS } from "../domain";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "That id isn't valid.");
const idList = z.array(id).max(20).optional();
const clientKey = z.string().regex(/^[A-Za-z0-9_:.-]{8,100}$/, "Missing request key.");

export const SendBody = z.object({ text: z.string().trim().min(1, "Tell the agent what to do.").max(4000), mediaIds: idList, accountIds: idList, clientKey });
export const RunBody = z.object({ instruction: z.string().trim().min(1, "Tell the agent what to do.").max(4000), mediaIds: idList, accountIds: idList, clientKey });
export const AnswerBody = z.object({ text: z.string().trim().min(1, "Type an answer first.").max(2000) });
export const RetryBody = z.object({ stepId: id });

export const version = z.number().int().min(1).max(10_000);
export const ApproveBody = z.object({ version, note: z.string().max(1000).nullish() });
export const ChangesBody = z.object({ version, note: z.string().trim().min(1, "Say what to change.").max(1000) });
/** `changes` stays unknown here on purpose: only the tool's edit hook decides which text fields it takes. */
export const EditBody = z.object({ version, changes: z.unknown() });

/** Same frame rules as /api/ai/video-caption: base64 JPEG (a data URL prefix is dropped), at most 6, 3 MB in total. */
export const FRAME_BUDGET = 3 * 1024 * 1024;
const frame = z
  .string()
  .max(600_100)
  .transform((s) => s.replace(/^data:image\/jpeg;base64,/, ""))
  .pipe(z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/, "Each frame is a base64 JPEG.").min(200).max(600_000));
export const FramesBody = z.object({
  kind: z.literal("frames"),
  frames: z.array(frame).min(1, "Add a video first.").max(6),
  duration: z.number().positive().max(24 * 3600).optional(),
  transcript: z.string().max(20_000).optional(),
});

export function pickFrames(frames: string[], budget = FRAME_BUDGET): string[] {
  const out: string[] = [];
  let total = 0;
  for (const f of frames) {
    if (total + f.length > budget) break;
    total += f.length;
    out.push(f);
  }
  return out;
}

export const APPROVAL_FILTER = ["pending", "approved", "rejected", "changes_requested", "expired", "superseded", "executed"] as const;

/* R1565: the task card's buttons. */
const platform = z.enum(PLATFORMS);
/** `rev` (R1628): the version of the preview on the screen, so a yes never covers words the person has not seen. */
export const TaskApproveBody = z.object({ confirmed: z.boolean().optional(), rev: z.string().datetime().optional() });
/** R1628: the answer to an access request. No body at all is the older "Allow agent to manage these accounts". */
export const TaskAccessBody = z.object({ mode: z.enum(["once", "future", "recheck"]), accountIds: idList });
/** R1628: one caption reworded, or one post left out (or taken back), before the yes. */
export const TaskEditBody = z
  .object({ rowId: id.optional(), postId: id.optional(), after: z.string().max(100_000).optional(), selected: z.boolean().optional() })
  .refine((b) => !!b.rowId !== !!b.postId, { message: "Pick one caption or one post." })
  .refine((b) => (b.after !== undefined ? !!b.rowId && b.selected === undefined : b.selected !== undefined), { message: "Nothing to change." });
export const TaskUndoBody = z.object({ platforms: z.array(platform).max(PLATFORMS.length).optional() });
/** R1574: a decision about posts whose requested time has passed. `at` only with "at"; no postId = every such post. */
export const TaskDecideBody = z
  .object({ choice: z.enum(["keep", "next_day", "at"]), postId: z.string().min(1).max(64).optional(), at: z.string().datetime({ offset: true }).optional() })
  .refine((b) => b.choice !== "at" || !!b.at, { message: "Pick a time." })
  // One picked time is for one post: two posts on one account at the same instant would clash.
  .refine((b) => b.choice !== "at" || !!b.postId, { message: "Pick the post this time is for." });
export const CHANGE_FILTERS = ["all", "changed", "problems", "pending"] as const;
export const ChangesQuery = z.object({
  filter: z.enum(CHANGE_FILTERS).optional(),
  platform: z.enum(PLATFORMS).optional(),
  cursor: z.coerce.number().int().min(0).max(10_000_000).optional(),
  take: z.coerce.number().int().min(1).max(100).optional(),
});
