import { HeadingSkeleton, LoadingState, Skeleton } from '@/components/ui/skeleton';

// Con este esqueleto el enlace del menú precarga solo esto, no los datos: verlo no consulta la base.
export default function UsageLoading() {
  return (
    <LoadingState className="space-y-6">
      <HeadingSkeleton />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-2xl" />)}
      </div>
      <Skeleton className="h-64 w-full rounded-2xl" />
      <div className="grid gap-6 xl:grid-cols-2">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
      <div className="space-y-2">
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}
      </div>
    </LoadingState>
  );
}
