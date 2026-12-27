import { HttpError, json, route } from "@/lib/http";
import { telemetryBody, TELEMETRY_MAX_BODY } from "@/lib/media/upload-telemetry";
import { telemetryEvent, uploadCtx } from "@/lib/media/upload-telemetry-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * R1596: upload telemetry the browser sends with navigator.sendBeacon (a failure, a cancel, a pause, the time to
 * ready). A beacon is text/plain, so the body is read as JSON whatever its type. Always 202 for a valid shape.
 */
export const POST = route(
  async (req, { user }) => {
    let raw: unknown;
    try {
      raw = JSON.parse(await req.text());
    } catch {
      throw new HttpError(400, "That isn't JSON.", "BAD_JSON");
    }
    const b = telemetryBody.safeParse(raw);
    if (!b.success) throw new HttpError(400, "That telemetry didn't have the expected shape.", "BAD_TELEMETRY");
    await telemetryEvent(user.id, uploadCtx(req), b.data);
    return json({ ok: true }, { status: 202 });
  },
  { limit: [30, 60_000], maxBody: TELEMETRY_MAX_BODY },
);
