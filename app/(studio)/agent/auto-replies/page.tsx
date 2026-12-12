import { redirect } from "next/navigation";

/** R1464: auto-replies moved to their own studio section; old links and bookmarks land there. */
export default function OldAutoRepliesPage() {
  redirect("/auto-replies");
}
