import Link from "next/link";
import { cn } from "@/lib/utils";

/* R1597 the tabs of Admin > Marketplace (server-safe). */
const TABS = [
  ["", "Overview"],
  ["/moderation", "Review"],
  ["/reports", "Reports"],
  ["/sellers", "Sellers"],
  ["/orders", "Orders"],
  ["/transfers", "Transfers"],
  ["/disputes", "Disputes"],
  ["/statements", "Statements"],
  ["/settings", "Settings"],
] as const;

export type MpTab = (typeof TABS)[number][0];

export function AdminNav({ current }: { current: MpTab }) {
  return (
    <nav aria-label="Marketplace" className="-mx-1 mb-6 overflow-x-auto">
      <ul className="flex min-w-max gap-1 px-1">
        {TABS.map(([href, label]) => (
          <li key={href}>
            <Link
              href={`/admin/marketplace${href}`}
              aria-current={href === current ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center rounded-full px-4 text-[14px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                href === current ? "bg-foreground text-background" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
              )}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const TH = "py-2 pr-3 text-left text-[12.5px] font-medium text-muted-foreground";
export const TD = "py-3 pr-3 align-top text-[14px]";
