import { z } from "zod";
import { json, route } from "@/lib/http";
import { keepOriginalsOf, setKeepOriginals } from "@/lib/storage/keep-originals";

export const dynamic = "force-dynamic";

const Body = z.object({ on: z.boolean() });

export const GET = route(async (_req, { user }) => json(await keepOriginalsOf(user.id)));

/** R1536: "Keep original videos after posting" in Settings, Storage. The studio owner only. */
export const POST = route(
  async (req, { user }) => {
    const b = Body.parse(await req.json());
    return json(await setKeepOriginals(user, b.on));
  },
  { limit: [20, 60_000] },
);
