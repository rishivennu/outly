import { route } from "@/lib/http";
import { thumbFor } from "@/lib/vault/actions";

export const dynamic = "force-dynamic";

/**
 * R1495: an imported post's cover. A redirect to the platform's own link, read again once it is old; 404 when the
 * platform gave none (the card shows its placeholder). Covers are only ever shown, never handed over as the original.
 */
export const GET = route<{ params: { id: string } }>(
  async (_req, { user, params }) => {
    const url = await thumbFor(user, params.id);
    if (!url) return new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } });
    return new Response(null, { status: 302, headers: { location: url, "cache-control": "private, max-age=300", "referrer-policy": "no-referrer" } });
  },
  { limit: [600, 60_000] },
);
