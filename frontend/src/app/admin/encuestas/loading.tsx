import { HeadingSkeleton, LoadingState, Skeleton } from '@/components/ui/skeleton';

export default function ExitSurveysLoading() {
  return (
    <LoadingState className="space-y-6">
      <HeadingSkeleton />
      <div className="space-y-2">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}
      </div>
    </LoadingState>
  );
}
