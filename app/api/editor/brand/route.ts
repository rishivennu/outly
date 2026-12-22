import { realUserId } from "@/lib/auth";
import { json, route } from "@/lib/http";
import { assertEditor } from "@/lib/editor/switch";
import { brandView, saveBrandKit } from "@/lib/editor/brand";

export const dynamic = "force-dynamic";

/** R1567: this studio's brand kit for the Editor (the empty kit when none was saved). */
export const GET = route(async (_req, { user }) => {
  await assertEditor(user.id);
  return json({ brand: await brandView(user.id) }, { headers: { "cache-control": "private, no-store" } });
});

/** R1567: saves the whole kit: { colors: ["#rrggbb"], headingFont, bodyFont, logoMediaId | null }. */
export const PUT = route(
  async (req, { user }) => {
    await assertEditor(user.id);
    return json({ brand: await saveBrandKit(user.id, { id: realUserId(user) }, await req.json().catch(() => ({}))) });
  },
  { limit: [30, 60_000], maxBody: 2_000 },
);
