import { RouteSkeleton } from "@/components/shared/RouteSkeleton";
import { ContentTabs } from "@/components/content/ContentTabs";

export default function Loading() {
  return <RouteSkeleton shape="grid" label="Fetching your posts" lines={["Sorting the mail bag…", "Polishing your posts…", "We're doing great!", "Almost there, keep going!"]} tabs={<ContentTabs still className="mt-5" />} />;
}
