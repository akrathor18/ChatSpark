export default function ChatSkeleton() {
  return (
    <div aria-hidden="true" className="flex h-full max-h-dvh min-h-[min(100dvh,30rem)] overflow-hidden bg-background">
      <div className="flex w-full min-w-0 shrink-0 flex-col gap-4 border-sidebar-border bg-sidebar p-4 md:w-72 md:border-r lg:w-80">
        <div className="mb-1 flex items-center gap-3">
          <div className="size-8 shrink-0 rounded-lg bg-primary/15 motion-safe:animate-pulse" />
          <div className="h-4 w-24 rounded bg-secondary motion-safe:animate-pulse" />
        </div>
        <div className="h-11 rounded-lg border bg-input" />
        {[0, 1, 2, 3, 4].map(row => <div key={row} className="flex items-center gap-3">
          <div className="size-10 shrink-0 rounded-xl bg-secondary motion-safe:animate-pulse" />
          <div className="min-w-0 flex-1 space-y-2">
            <div className="h-3 w-2/5 rounded bg-secondary motion-safe:animate-pulse" />
            <div className="h-3 w-3/5 rounded bg-secondary motion-safe:animate-pulse" />
          </div>
        </div>)}
      </div>
      <div className="hidden min-w-0 flex-1 flex-col md:flex">
        <div className="flex h-16 shrink-0 items-center gap-3 border-b bg-card px-5">
          <div className="size-10 rounded-xl bg-secondary motion-safe:animate-pulse" />
          <div className="h-4 w-24 rounded bg-secondary motion-safe:animate-pulse" />
        </div>
        <div className="mt-auto space-y-4 p-5">
          <div className="h-9 w-2/5 rounded-xl bg-secondary motion-safe:animate-pulse" />
          <div className="ml-auto h-9 w-1/3 rounded-xl bg-primary/10 motion-safe:animate-pulse" />
          <div className="h-12 rounded-lg border bg-input" />
        </div>
      </div>
    </div>
  )
}
