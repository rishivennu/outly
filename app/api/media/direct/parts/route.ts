import { json, route } from "@/lib/http";
import { directPartsBody, signDirectParts } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** R2/S3 multipart, step 2: presigned part URLs for the caller's own upload (lib/media/upload-server.ts signDirectParts). */
export const POST = route(async (req, { user }) => json(await signDirectParts(user, directPartsBody.parse(await req.json()))), { limit: [120, 60_000] });
