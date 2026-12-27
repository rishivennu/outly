import Link from "next/link";
import { Button } from "@/components/ui/button";

/* R1597 "Older" link for a cursor page (server-safe). */
export function Pager({ base, nextCursor, params = {} }: { base: string; nextCursor: string | null; params?: Record<string, string | undefined> }) {
  if (!nextCursor) return null;
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  q.set("cursor", nextCursor);
  return (
    <div className="mt-4">
      <Button asChild variant="outline">
        <Link href={`${base}?${q.toString()}`}>Older</Link>
      </Button>
    </div>
  );
}
