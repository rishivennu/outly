import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { safeTz } from "@/lib/pip/range";
import { effectiveQueue, loadQueue, loadSlots, queueTarget, saveSlots, saveWorkspaceSlots, type QueueTarget } from "@/lib/slots-server";
import { studioWorkspaces } from "@/lib/workspaces";
import type { SessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** Editors draft; the owner and managers decide when things go out, so they keep the queue. */
const canEdit = (role: string) => role !== "editor";

async function scopedAnswer(user: SessionUser, target: QueueTarget) {
  const [q, spaces] = await Promise.all([loadQueue(user.id, target), studioWorkspaces(user).catch(() => ({ list: [], canSwitch: false }))]);
  return {
    scoped: true,
    slots: q.slots,
    timezone: safeTz(user.timezone),
    canEdit: canEdit(user.role),
    workspace: target?.key ?? null,
    inherited: q.inherited,
    active: user.ws?.key ?? null,
    workspaces: spaces.canSwitch ? spaces.list.map((w) => ({ key: w.key, name: w.name })) : [],
  };
}

/**
 * R1421: the studio's weekly posting slots, in the owner's time zone. Brand queues: with ?scoped=1 one queue of the studio,
 * picked by ?workspace= (a key, or empty for the studio's; left out, the workspace the request is in). Without it the
 * old answer: the studio's, or, inside a workspace with its own queue, that queue read only (an older app can't name
 * the queue it writes to, so it must not change one it isn't showing).
 */
export const GET = route(async (req, { user }) => {
  const q = req.nextUrl.searchParams;
  if (q.has("scoped")) return json(await scopedAnswer(user, await queueTarget(user, q.has("workspace") ? q.get("workspace") : user.ws?.key ?? null)));
  const live = user.ws ? await effectiveQueue(user) : { slots: await loadSlots(user.id), target: null };
  return json({ slots: live.slots, timezone: safeTz(user.timezone), canEdit: !live.target && canEdit(user.role) });
});

/**
 * `base` is the list the client loaded: with it the save is a merge (see saveSlots), without it a full replace.
 * `workspace` names the queue (null or "" the studio's); a save never takes it from the workspace cookie, so a switch
 * in another tab can't redirect it.
 */
const Body = z.object(
  {
    slots: z.array(z.unknown(), "Send the slots as a list."),
    base: z.array(z.unknown(), "Send the slots you started from as a list.").optional(),
    workspace: z.string("Send the workspace as its key.").max(200, "Send the workspace as its key.").nullable().optional(),
  },
  "Send the slots as a list.",
);

export const PUT = route(
  async (req, { user }) => {
    if (!canEdit(user.role)) throw new HttpError(403, "Editors can't change queue slots. Ask the owner or a manager.", "ROLE");
    const raw = await req.json().catch(() => {
      throw new HttpError(400, "That request couldn't be read. Refresh the page and try again.", "BAD_JSON");
    });
    const body = Body.parse(raw);
    if (body.workspace === undefined) {
      if (user.ws && (await effectiveQueue(user)).target)
        throw new HttpError(409, `${user.ws.name} has its own queue. Update the app, or change it in Settings on the web.`, "QUEUE_SCOPE");
      const slots = await saveSlots(user.id, body.slots, body.base);
      return json({ slots, timezone: safeTz(user.timezone), canEdit: true });
    }
    const target = await queueTarget(user, body.workspace);
    if (target) await saveWorkspaceSlots(user.id, target, body.slots, body.base);
    else await saveSlots(user.id, body.slots, body.base);
    return json(await scopedAnswer(user, target));
  },
  { limit: [30, 60_000] },
);
