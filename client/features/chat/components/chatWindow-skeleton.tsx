export default function ChatWindowSkeleton() {
  return (
    <div role="status" className="flex h-full flex-col justify-end gap-3 p-4 sm:p-6">
      <span className="sr-only">Loading conversation history</span>
      <div className="h-10 w-3/5 max-w-64 rounded-xl bg-secondary motion-safe:animate-pulse" />
      <div className="h-10 w-2/5 max-w-48 self-end rounded-xl bg-primary/10 motion-safe:animate-pulse" />
      <div className="h-10 w-1/2 max-w-56 rounded-xl bg-secondary motion-safe:animate-pulse" />
    </div>
  )
}
