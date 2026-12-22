import { HeadingSkeleton, LoadingState, Skeleton } from '@/components/ui/skeleton';

export default function ReniecLoading() {
  return (
    <LoadingState className="space-y-6">
      <HeadingSkeleton />
      <Skeleton className="h-11 w-full max-w-xl rounded-xl" />
      <Skeleton className="h-40 w-full rounded-2xl" />
    </LoadingState>
  );
}
