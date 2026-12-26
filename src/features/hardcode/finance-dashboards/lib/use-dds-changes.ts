import { useRecordChanges, type ErChangeScope } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { DDS_SETTINGS_TABLE, ddsSourceEntityIds } from "../api/dds-query";
import { loadDdsSettings } from "../api/dds-settings-api";

/**
 * While mounted (and `enabled`), listen to the changes the DDS reads are
 * built from: the records of the bound entities and the config. A change
 * re-reads the DDS keys through the rules of `dds-query.ts`.
 */
export function useDdsChanges(enabled = true): void {
  const settings = useAsyncValue(loadDdsSettings, []);
  const entityIds =
    settings.status === "ready" ? ddsSourceEntityIds(settings.value) : [];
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
