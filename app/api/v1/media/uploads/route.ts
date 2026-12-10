import { apiJson, apiRoute } from "@/lib/api-v1";
import { readApiBody } from "@/lib/api-v1-body";
import { uploadCreateBody } from "@/lib/api-v1-schemas";
import { apiUpload, assertApiDirect } from "@/lib/api-v1-uploads";
import { sha256 } from "@/lib/crypto";
import { realUserId } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { startDirectUpload } from "@/lib/media/upload-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1433: step 1 of a large upload. Checks the file the way the studio does, holds its size against the plan and
 * answers where to PUT the bytes (one URL, or parts). With an Idempotency-Key a retry gets this same upload back
 * and holds nothing more.
 */
export const POST = apiRoute(
  async (req, { user }) => {
    const raw = await readApiBody(req);
    return idempotent(
      req,
      realUserId(user),
      "v1:uploads",
      async () => {
        const body = uploadCreateBody.parse(JSON.parse(raw));
        assertApiDirect();
        return apiJson({ data: apiUpload(await startDirectUpload(user, body), body.size) }, 201);
      },
      { fingerprint: sha256(raw) },
    );
  },
  { name: "media.uploads", limit: [20, 60_000], as: () => ({ method: "POST", path: "/api/media/direct" }) },
);
