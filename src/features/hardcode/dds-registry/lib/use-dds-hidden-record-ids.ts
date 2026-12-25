import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  getCurrentUserRecordId,
  useErUid,
  type Entity,
} from "@/entities/entity";
import { notifyError } from "@/shared/lib/notify";
import { ddsKeys } from "../../finance-dashboards/api/dds-query";
import { useDdsChanges } from "../../finance-dashboards/lib/use-dds-changes";
import { fetchDdsHiddenRecordIds } from "../api/registry-api";

let reportedError: unknown;

export type UseDdsHiddenRecordIdsInput = {
  /**
   * @deprecated Not read: changes arrive through `useDdsChanges`. Kept until
   * the caller in `EntityListPage` stops passing it.
   */
  entity?: Entity | null;
  /** When false, nothing is read (the entity is not bound to the DDS). */
  enabled: boolean;
};

/**
 * The operations the register never shows the viewer — a higher level, a
 * wallet they cannot see. The generic views of the operations entity (the
 * kanban) leave them out, so a record never shows there while the register
 * hides it. Null when there are none and until the answer arrives: nothing is
 * left out then.
 */
export function useDdsHiddenRecordIds(
  input: UseDdsHiddenRecordIdsInput,
): ReadonlySet<string> | null {
  const { enabled } = input;
  const uid = useErUid();
  useDdsChanges(enabled);

  const query = useQuery({
    queryKey: ddsKeys.hidden(uid),
    queryFn: () =>
      fetchDdsHiddenRecordIds({ userId: getCurrentUserRecordId() }),
    enabled: enabled && uid != null,
  });

  // A failed read hides nothing (the generic views' access rules still hold)
  // instead of falling out of React; every attempt is announced once.
  const error = query.isError ? query.error : null;
  useEffect(() => {
    if (!error || reportedError === error) return;
    reportedError = error;
    notifyError("Не удалось загрузить скрытые операции журнала", error);
  }, [error]);

  const ids = enabled && !error ? query.data : undefined;
  return useMemo(() => (ids && ids.length > 0 ? new Set(ids) : null), [ids]);
}
