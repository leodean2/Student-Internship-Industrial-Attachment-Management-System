import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "../api/http";

export function useCursorList<T>(
  key: readonly unknown[],
  path: string,
  query: Record<string, string | number | undefined> = {},
) {
  const list = useInfiniteQuery({
    queryKey: [...key, query],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api<{ items: T[]; nextCursor: string | null }>("GET", path, {
        query: { limit: 20, ...query, cursor: pageParam },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  return { ...list, items: list.data?.pages.flatMap((page) => page.items) ?? [] };
}
