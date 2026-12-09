import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function Loading() {
  return <RouteSkeleton shape="cards" label="Opening the Agent" lines={["Reading your settings…", "Checking your accounts…", "Almost there…"]} frame="page-frame pb-20 pt-8 lg:pt-12" />;
}
