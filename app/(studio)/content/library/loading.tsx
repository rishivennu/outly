import { RouteSkeleton } from "@/components/shared/RouteSkeleton";
import { ContentTabs } from "@/components/content/ContentTabs";

export default function Loading() {
  return <RouteSkeleton shape="grid" label="Fetching your files" lines={["Opening the library...", "Lining up your files...", "Almost there, keep going!"]} tabs={<ContentTabs still className="mt-4" />} longTitle />;
}
