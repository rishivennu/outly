import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { bioEditor } from "@/lib/bio";
import { BioEditor } from "@/components/bio/BioEditor";

export const dynamic = "force-dynamic";
export const metadata = { title: "Link in bio" };

/** R1457: the creator's link-in-bio page editor. The page is the owner's, so a teammate goes Home. */
export default async function LinkInBioPage() {
  const user = (await getCurrentUser())!;
  if (user.actor) redirect("/home");
  return <BioEditor initial={await bioEditor(user.id)} />;
}
