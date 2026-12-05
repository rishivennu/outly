import { Card } from "@/components/admin/ui";

/**
 * The admin skeleton. R1378: it is the fallback of one Suspense boundary in the panel layout, so it shows while the
 * first page of a visit streams in and never on a move between pages. (It used to be the route's loading.tsx: every
 * tap swapped the page for this skeleton first, and React then holds a fallback on screen for at least 300 ms, so
 * even a page the server answered in 50 ms took a third of a second and arrived in two steps.)
 */
export function AdminLoading() {
  return (
    <div role="status" data-route-skeleton="" className="admin-skel">
      <span className="sr-only">Loading</span>
      <div className="mb-7 space-y-3" aria-hidden>
        <div className="skeleton h-8 w-64 max-w-[70%] rounded-xl" />
        <div className="skeleton h-4 w-[26rem] max-w-[90%] rounded-lg" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <Card as="div" key={i}>
            <div className="skeleton h-3 w-20 rounded" />
            <div className="skeleton mt-3 h-7 w-24 rounded-lg" />
            <div className="skeleton mt-3 h-3 w-16 rounded" />
          </Card>
        ))}
      </div>
      <Card as="div" className="mt-5" aria-hidden>
        <div className="skeleton h-4 w-40 rounded" />
        <div className="mt-5 space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="skeleton h-10 rounded-xl" style={{ opacity: 1 - i * 0.14 }} />
          ))}
        </div>
      </Card>
    </div>
  );
}
