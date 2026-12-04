import { getCurrentUser } from "@/lib/auth";
import { HttpError } from "@/lib/http";
import { mediaLibrary } from "@/lib/media/library";
import type { LibraryView } from "@/lib/media/library-core";
import { MediaLibrary } from "@/components/content/MediaLibrary";

export const dynamic = "force-dynamic";
export const metadata = { title: "Media library" };

/**
 * R1373: the media library. The first page of files is read on the server; searching, filtering and "Load more" go
 * through /api/library. A team member whose owner's plan has no shared library sees why, not an error page.
 */
export default async function MediaLibraryPage() {
  const user = (await getCurrentUser())!;
  let view: LibraryView | null = null;
  let blocked: string | null = null;
  try {
    view = await mediaLibrary(user);
  } catch (e) {
    if (e instanceof HttpError && e.status === 402) blocked = e.message;
    else throw e;
  }
  return <MediaLibrary initial={view} blocked={blocked} />;
}
