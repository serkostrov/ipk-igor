import { useMemo } from "react";
import {
  keepPreviousData,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { erRecordsPage } from "../api/er-api";
import { erSourceEntityIds } from "../model/er-impact";
import { erKeys, erQueryHash } from "../model/er-keys";
import type { ErPageQuery, ErPageResult } from "../model/er-types";
import { toEntityRecord } from "../model/server-value-context";
import type { Entity } from "../model/types";
import { useEntityConfig } from "./use-entity";
import { ER_DISABLED_KEY, useErUid } from "./use-er-uid";
import { useRecordChanges } from "./use-record-changes";

export function useErRecordsPage(
  entityId: string | null,
  query: ErPageQuery | null,
  options?: { enabled?: boolean },
): UseQueryResult<ErPageResult> {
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
  const hash = erQueryHash(query);
  return useQuery({
    queryKey:
      uid && entityId ? [...erKeys.page(uid, entityId), hash] : ER_DISABLED_KEY,
    queryFn: () => erRecordsPage(entityId!, query!),
    enabled:
      uid != null &&
      entityId != null &&
      query != null &&
      (options?.enabled ?? true),
    placeholderData: keepPreviousData,
  });
}

/** Sample record for settings previews — first row of the server page. */
export function useFirstEntityRecord(entity: Entity | null | undefined) {
  const query = useMemo<ErPageQuery>(() => ({ limit: 1 }), []);
  const { data } = useErRecordsPage(entity?.id ?? null, query);
  const view = data?.items[0];
  return useMemo(() => (view ? toEntityRecord(view) : undefined), [view]);
}
