import { RouteSkeleton } from "@/components/shared/RouteSkeleton";

export default function Loading() {
  return <RouteSkeleton shape="grid" label="Opening the Content Vault" lines={["Opening the vault...", "Lining up your posts...", "Almost there, keep going!"]} />;
}
