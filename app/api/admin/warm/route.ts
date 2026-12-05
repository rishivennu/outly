import { readFile } from "node:fs/promises";
import path from "node:path";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { warmList } from "@/lib/admin/warm";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** R1378: read once per process. An error answers an empty list and is not kept, so the next request reads again. */
let kept: Promise<string[]> | null = null;
function files() {
  kept ??= readFile(path.join(process.cwd(), process.env.NEXT_DIST_DIR || ".next", "app-build-manifest.json"), "utf8")
    .then((s) => warmList((JSON.parse(s) as { pages?: Record<string, string[]> }).pages ?? {}))
    .catch((): string[] => {
      kept = null;
      return [];
    });
  return kept;
}

/**
 * The script files of the other admin pages, for components/admin/AdminBoot.tsx to fetch while the console is idle.
 * File names only (the same ones any admin page's HTML already lists), so every signed-in role may read it.
 */
export const GET = adminRoute("overview", async () => json({ files: await files() }, { headers: { "cache-control": "private, max-age=300" } }), [30, 60_000]);
