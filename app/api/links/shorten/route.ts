import { z } from "zod";
import { json, route } from "@/lib/http";
import { isPlatform } from "@/lib/domain";
import { shortenText } from "@/lib/short-links";

export const dynamic = "force-dynamic";

const Body = z.object({ text: z.string().max(70_000), platform: z.string().max(20).nullish() });

/** R1458: Create's "Track links". Swaps each usable https link in the text for a new tracked short link. */
export const POST = route(
  async (req, { user }) => {
    const b = Body.parse(await req.json());
    const platform = b.platform && isPlatform(b.platform) ? b.platform : null;
    return json(await shortenText(user.id, b.text, platform));
  },
  { limit: [60, 3_600_000] },
);
