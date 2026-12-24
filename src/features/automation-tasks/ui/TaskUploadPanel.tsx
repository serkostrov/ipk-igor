import { useCallback } from "react";
import type { AutomationTaskUploadTarget } from "@/entities/automation";
import {
  EntityFilesUploadPanel,
  getEntityTabFilesValueKey,
  runAsTaskFormWrite,
  updateEntityRecord,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";

type TaskUploadPanelProps = {
  entity: Entity;
  record: EntityRecord;
  target: AutomationTaskUploadTarget;
  disabled?: boolean;
  onError?: (message: string | null) => void;
};

/**
 * Automation task upload: persists `__tab_files__` onto the live record.
 */
export function TaskUploadPanel({
  entity,
  record,
  target,
  disabled = false,
  onError,
}: TaskUploadPanelProps) {
  const handleValuesChange = useCallback(
    (next: Record<string, string>) => {
      const valueKey = getEntityTabFilesValueKey(target.filesTabId);
      const nextValue = next[valueKey];
      if (nextValue === undefined) return;
      if ((record.values[valueKey] ?? "") === nextValue) return;
      // Assignee often has no catalog update on the host record (ПБК / КДП):
      // the open task is the grant, same as checklist and comments.
      void runAsTaskFormWrite(() =>
        updateEntityRecord(entity.id, record.id, { [valueKey]: nextValue }),
      ).catch((err: unknown) => {
        onError?.(
          err instanceof Error ? err.message : "Не удалось сохранить файлы",
        );
      });
    },
    [entity.id, onError, record.id, record.values, target.filesTabId],
  );

  return (
    <EntityFilesUploadPanel
      entity={entity}
      recordId={record.id}
      values={record.values}
      target={target}
      disabled={disabled}
      onValuesChange={handleValuesChange}
      onError={onError}
    />
  );
}
