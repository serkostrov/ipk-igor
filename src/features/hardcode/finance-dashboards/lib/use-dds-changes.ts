import { useRecordChanges, type ErChangeScope } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  DDS_SETTINGS_TABLE,
  ddsSourceEntityIds,
  type DdsSourceScope,
} from "../api/dds-query";
import { loadDdsSettings } from "../api/dds-settings-api";

/**
 * While mounted (and `enabled`), listen to the changes the reads of `scope`
 * are built from: the records of the bound entities and the config. A change
 * re-reads the keys through the rules of `dds-query.ts`.
 */
export function useDdsChanges(
  enabled = true,
  scope: DdsSourceScope = "register",
): void {
  const settings = useAsyncValue(loadDdsSettings, []);
  const entityIds =
    settings.status === "ready"
      ? ddsSourceEntityIds(settings.value, scope)
      : [];
  const scopes: ErChangeScope[] = enabled
    ? [
        { kind: "table", table: DDS_SETTINGS_TABLE },
        ...entityIds.map((entityId) => ({
          kind: "records" as const,
          entityId,
        })),
      ]
    : [];
  useRecordChanges(scopes);
}
