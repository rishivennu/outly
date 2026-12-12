import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { bioEditor } from "@/lib/bio";
import { MAX_BIO_LINKS, reorder } from "@/lib/bio/core";

export const dynamic = "force-dynamic";

const Body = z.object({ ids: z.array(z.string().max(40)).max(MAX_BIO_LINKS * 2) });

/** R1457: the buttons' order, top first. Unknown ids are ignored; any left out keep their order below. */
export const POST = route(async (req, { user }) => {
  if (user.actor) throw new HttpError(403, "Only the studio owner can change the link page.", "NOT_OWNER");
  const { ids } = Body.parse(await req.json());
  const current = await db.bioLink.findMany({ where: { userId: user.id }, select: { id: true, position: true } });
  const next = reorder(current, ids);
  await db.$transaction(next.map((l) => db.bioLink.update({ where: { id: l.id }, data: { position: l.position } })));
  return json(await bioEditor(user.id));
});
