import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function Loading() {
  return <RouteSkeleton shape="analytics" label="Opening Outlly Live" lines={["Reading the latest counts…", "Lining up the digits…", "Almost there!"]} frame="page-frame pb-20" />;
}
