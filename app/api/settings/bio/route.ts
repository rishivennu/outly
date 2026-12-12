import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError, json, route } from "@/lib/http";
import { parsePatch } from "@/lib/patch-body";
import { bioEditor, ensurePage } from "@/lib/bio";
import { isTheme } from "@/lib/bio/core";

export const dynamic = "force-dynamic";

/** R1457: the link-in-bio editor's state. Owner only (members never reach /api/settings, lib/team/roles.ts). */
export const GET = route(async (_req, { user }) => json(await bioEditor(user.id)));

const Body = z.object({
  published: z.boolean(),
  theme: z.string().refine(isTheme, "Pick one of the themes."),
  showSocial: z.boolean(),
});

/** Publish or unpublish, the theme, and whether the profile icons show. Only the keys sent are changed (R1354). */
export const PATCH = route(
  async (req, { user }) => {
    if (user.actor) throw new HttpError(403, "Only the studio owner can change the link page.", "NOT_OWNER");
    const b = parsePatch(Body, await req.json());
    const me = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { handle: true } });
    if (b.published && !me.handle) throw new HttpError(400, "Pick a handle first. It becomes your page's address.", "NO_HANDLE");
    const page = await ensurePage(user.id);
    await db.bioPage.update({
      where: { userId: user.id },
      data: {
        ...(b.theme !== undefined ? { theme: b.theme } : {}),
        ...(b.showSocial !== undefined ? { showSocial: b.showSocial } : {}),
        ...(b.published !== undefined ? { publishedAt: b.published ? (page.publishedAt ?? new Date()) : null } : {}),
      },
    });
    return json(await bioEditor(user.id));
  },
  { limit: [60, 60_000] },
);
