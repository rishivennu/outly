/**
 * R1578: opening a project shows the Editor's own shape while it loads, inside the full-screen workspace (the
 * wrapper's data-editor-workspace, globals.css), so the studio's navigation does not show for a moment and vanish.
 */
export default function Loading() {
  return (
    <div data-editor-workspace="" aria-busy="true" aria-label="Opening the project" className="flex min-h-0 flex-1 flex-col gap-2 px-2 pb-[max(0.5rem,var(--sa-b))] pt-[max(0.375rem,var(--sa-t))] sm:px-3 lg:gap-3 lg:px-4 lg:pb-[max(0.75rem,var(--sa-b))] lg:pt-[max(0.75rem,var(--sa-t))]">
      <div className="flex h-11 shrink-0 items-center gap-2">
        <div className="skeleton h-9 w-9 rounded-full" />
        <div className="skeleton h-6 w-40 max-w-[50%] rounded-lg" />
        <div className="ml-auto skeleton h-9 w-24 rounded-full" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 lg:grid lg:grid-cols-[300px_minmax(0,1fr)_320px] lg:grid-rows-[minmax(320px,1fr)_minmax(230px,36%)] lg:gap-3">
        <div className="skeleton hidden rounded-3xl lg:block" />
        <div className="skeleton min-h-[150px] flex-1 rounded-3xl lg:min-h-0" />
        <div className="skeleton hidden rounded-3xl lg:block" />
        <div className="skeleton h-[clamp(160px,calc(var(--vvh,100dvh)*0.36),340px)] shrink-0 rounded-3xl lg:col-span-3 lg:h-auto" />
      </div>
    </div>
  );
}
