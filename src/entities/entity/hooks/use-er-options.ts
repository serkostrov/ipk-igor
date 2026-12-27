import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { erRecordOptions } from "../api/er-api";
import { erKeys, erQueryHash } from "../model/er-keys";
import type { ErOptionsQuery, ErOptionsResult } from "../model/er-types";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";

export function useErOptions(
  entityId: string | null,
  query: ErOptionsQuery | null,
  options?: { enabled?: boolean },
): UseQueryResult<ErOptionsResult> {
  const uid = useErUid();
  const hash = erQueryHash(query);
  return useQuery({
    queryKey:
      uid && entityId
        ? [...erKeys.options(uid, entityId), hash]
        : ER_DISABLED_KEY,
    queryFn: () => erRecordOptions(entityId!, query!),
    enabled:
      uid != null &&
      entityId != null &&
      query != null &&
      (options?.enabled ?? true),
    placeholderData: keepPreviousData,
  });
}
