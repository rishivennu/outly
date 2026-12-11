import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function Loading() {
  return <RouteSkeleton shape="cards" label="Opening auto-replies" lines={["Reading your auto-replies\u2026", "Checking your accounts\u2026", "Almost there\u2026"]} frame="page-frame pb-20 pt-8 lg:pt-12" />;
}
