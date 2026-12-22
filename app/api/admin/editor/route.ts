import { json } from "@/lib/http";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { EditorSwitch, editorOn, saveEditorSwitch } from "@/lib/editor/switch";

export const dynamic = "force-dynamic";

/** R1562: the Editor tab switch (Setting "editor:config"). GET = {on}; PUT {on} shows or hides the tab for everyone. */
export const GET = adminRoute("platforms", async () => json({ on: await editorOn() }));

export const PUT = adminRoute(
  "platforms",
  async (req, { admin }) => {
    const { on } = EditorSwitch.parse(await req.json());
    const before = await editorOn();
    await saveEditorSwitch(on);
    if (before !== on) await adminEvent("integration", `${admin.name} turned the Editor tab ${on ? "on" : "off"}`, undefined, "/admin/platforms");
    return json({ on });
  },
  [30, 60_000],
);
