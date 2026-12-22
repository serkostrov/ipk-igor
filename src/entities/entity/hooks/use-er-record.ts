import { useMemo } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { erRecordGet } from "../api/er-api";
import { erSourceEntityIds } from "../model/er-impact";
import { erKeys } from "../model/er-keys";
import type { ErRecordGetResult } from "../model/er-types";
import { useEntityConfig } from "./use-entity";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";
import { useRecordChanges } from "./use-record-changes";

export function useErRecord(
  recordId: string | null,
  entityId: string | null,
): UseQueryResult<ErRecordGetResult> {
  const uid = useErUid();
  const { entities } = useEntityConfig();
  const sources = useMemo(
    () => (entityId ? erSourceEntityIds(entityId, entities) : []),
    [entityId, entities],
  );
  const scopes = useMemo(
    () => sources.map((id) => ({ kind: "records" as const, entityId: id })),
    [sources],
  );
  useRecordChanges(scopes);
  return useQuery({
    queryKey: uid && recordId ? erKeys.record(uid, recordId) : ER_DISABLED_KEY,
    queryFn: () => erRecordGet(recordId!),
    enabled: uid != null && recordId != null,
  });
}
