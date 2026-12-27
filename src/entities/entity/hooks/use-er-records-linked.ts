import { useMemo } from "react";
import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { erRecordsLinked } from "../api/er-api";
import { erKeys, erQueryHash } from "../model/er-keys";
import type { ErLinkedQuery, ErLinkedResult } from "../model/er-types";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";
import { useRecordChanges } from "./use-record-changes";

export function useErRecordsLinked(
  entityId: string | null,
  fieldId: string | null,
  recordId: string | null,
  query: ErLinkedQuery | null,
  options?: { enabled?: boolean },
): UseQueryResult<ErLinkedResult> {
  const uid = useErUid();
  const scopes = useMemo(
    () => (entityId ? [{ kind: "records" as const, entityId }] : []),
    [entityId],
  );
  useRecordChanges(scopes);
  const hash = erQueryHash({ fieldId, recordId, query });
  return useQuery({
    queryKey:
      uid && entityId
        ? [...erKeys.linked(uid, entityId), hash]
        : ER_DISABLED_KEY,
    queryFn: () => erRecordsLinked(entityId!, fieldId!, recordId!, query!),
    enabled:
      uid != null &&
      entityId != null &&
      fieldId != null &&
      recordId != null &&
      query != null &&
      (options?.enabled ?? true),
    placeholderData: keepPreviousData,
  });
}
