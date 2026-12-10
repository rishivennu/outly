import { json, route } from "@/lib/http";
import { abortDirectUpload, directAbortBody } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R1193: Cancel an unfinished upload of the caller's own and free the space it held (lib/media/upload-server.ts abortDirectUpload). */
export const POST = route(async (req, { user }) => json(await abortDirectUpload(user, directAbortBody.parse(await req.json()))), { limit: [30, 60_000] });
