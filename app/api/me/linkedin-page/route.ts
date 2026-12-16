import { z } from "zod";
import { HttpError, json, route } from "@/lib/http";
import { realUserId } from "@/lib/auth";
import { patchUiPrefs, readUiPrefs } from "@/lib/ui-prefs";
import { pageRefProblem, parsePageRef } from "@/lib/social/linkedin-page";

export const dynamic = "force-dynamic";

const Body = z.object({ link: z.string().max(400) }).strict();

/**
 * R1493: the person's LinkedIn company Page, kept as its number on their account (User.uiPrefs) so "Post to company
 * page" opens the right composer from every device. It is only the link LinkedIn's own composer opens on; Outlly
 * gets no access to the Page from it.
 */
export const GET = route(async (_req, { user }) => {
  const prefs = await readUiPrefs(realUserId(user));
  return json({ pageId: prefs.liPage ?? null }, { headers: { "cache-control": "no-store" } });
});

export const PUT = route(
  async (req, { user }) => {
    const { link } = Body.parse(await req.json());
    const ref = parsePageRef(link);
    if (!ref.ok) throw new HttpError(400, pageRefProblem(ref.reason), "bad_page_link");
    await patchUiPrefs(realUserId(user), (p) => ({ ...p, liPage: ref.id }));
    return json({ pageId: ref.id });
  },
  { limit: [30, 60_000] },
);

export const DELETE = route(
  async (_req, { user }) => {
    await patchUiPrefs(realUserId(user), ({ liPage: _l, ...rest }) => rest);
    return json({ pageId: null });
  },
  { limit: [30, 60_000] },
);
