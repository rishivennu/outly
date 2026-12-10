import { json, route } from "@/lib/http";
import { completeDirectUpload, directCompleteBody } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Step 2: the browser says it's done; the object is checked and claimed in lib/media/upload-server.ts completeDirectUpload. */
export const POST = route(async (req, { user }) => json(await completeDirectUpload(user, directCompleteBody.parse(await req.json()))));
