import { json, route } from "@/lib/http";
import { STORAGE_SORTS, storageFiles, type StorageSort } from "@/lib/storage/manager";

export const dynamic = "force-dynamic";

/** R1209: Settings, Storage. Uploaded files and saved drafts with their real sizes; ?sort=largest|oldest|recent|drafts. */
export const GET = route(async (req, { user }) => {
  const s = new URL(req.url).searchParams.get("sort");
  const sort: StorageSort = (STORAGE_SORTS as readonly string[]).includes(s ?? "") ? (s as StorageSort) : "largest";
  // R1536: "Keep original videos after posting" is the studio owner's to change.
  return json({ ...(await storageFiles(user.id, sort)), canChangeKeep: user.role === "owner" && !user.viewAs });
}, { limit: [120, 60_000] });
