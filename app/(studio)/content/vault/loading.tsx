import { RouteSkeleton } from "@/components/shared/RouteSkeleton";
import { ContentTabs } from "@/components/content/ContentTabs";

export default function Loading() {
  return <RouteSkeleton shape="grid" label="Opening the Content Vault" lines={["Opening the vault...", "Lining up your posts...", "Almost there, keep going!"]} tabs={<ContentTabs still className="mt-5" />} longTitle />;
}
