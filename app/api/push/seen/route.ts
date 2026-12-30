import { z } from "zod";
import { json, route } from "@/lib/http";
import { pushReceipt } from "@/lib/admin/notify";

export const dynamic = "force-dynamic";

const Body = z.object({ d: z.string().min(10).max(40).regex(/^[a-z0-9]+$/i), e: z.enum(["shown", "clicked"]) });

/**
 * R1623: the device's own word that a push was displayed or tapped (public/sw.js). No session needed: the page may be
 * closed and signed out, and the delivery id is random, was only ever sent to that device, and stops counting after
 * three days. It changes two timestamps and answers nothing about the notification.
 */
export const POST = route(
  async (req) => {
    const b = Body.parse(await req.json());
    return json({ ok: await pushReceipt(b.d, b.e) });
  },
  { auth: false, limit: [120, 60_000] },
);
