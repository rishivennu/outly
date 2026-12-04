import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function Loading() {
  return <RouteSkeleton shape="grid" label="Fetching your files" lines={["Opening the library...", "Lining up your files...", "Almost there, keep going!"]} />;
}
