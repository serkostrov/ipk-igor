import { useEffect } from "react";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { notifyError } from "@/shared/lib/notify";
import { fetchDdsHiddenRecordIds } from "../api/registry-api";

let reportedError: unknown;

export type UseDdsHiddenRecordIdsInput = {
  /** The bound operations entity; re-reads when one of its records changes. */
  entity: Entity | null;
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
  const { entity, enabled } = input;

  const query = useAsyncValue(async () => {
    // `entity` is only the change signal (see UseDdsHiddenRecordIdsInput.entity).
    void entity;
    if (!enabled) return null;
    const ids = await fetchDdsHiddenRecordIds({
      userId: getCurrentUserRecordId(),
    });
    return ids.length > 0 ? new Set(ids) : null;
  }, [entity, enabled]);
  // A failed read hides nothing (the generic views' access rules still hold)
  // instead of falling out of React; every attempt is announced once.
  useEffect(() => {
    if (query.status !== "error" || reportedError === query.error) {
      return;
    }
    reportedError = query.error;
    notifyError("Не удалось загрузить скрытые операции журнала", query.error);
  }, [query]);

  return query.status === "ready" ? query.value : null;
}
