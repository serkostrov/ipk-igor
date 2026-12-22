import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { erRecordsByIds } from "../api/er-api";
import { erKeys, erQueryHash } from "../model/er-keys";
import type { ErByIdsOptions, ErRecordsByIdsResult } from "../model/er-types";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";

export function useErRecordsByIds(
  ids: readonly string[] | null,
  options?: ErByIdsOptions,
): UseQueryResult<ErRecordsByIdsResult> {
  const uid = useErUid();
  const idsKey = JSON.stringify(ids ?? null);
  const sorted = useMemo(
    () => (ids ? [...new Set(ids.filter(Boolean))].sort() : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey serialises ids
    [idsKey],
  );
  const hash = erQueryHash({
    ids: sorted,
    fieldIds: options?.fieldIds ?? null,
  });
  return useQuery({
    queryKey:
      uid && sorted.length > 0 ? [...erKeys.byIds(uid), hash] : ER_DISABLED_KEY,
    queryFn: () => erRecordsByIds(sorted, options),
    enabled: uid != null && sorted.length > 0,
    staleTime: 60_000,
  });
}
