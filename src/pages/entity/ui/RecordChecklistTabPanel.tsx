import { useMemo } from "react";
import {
  getEntityTabChecklistProgress,
  getEntityTabChecklistValueKey,
  parseEntityTabChecklistItems,
  RecordChecklistEditor,
  type Entity,
  type EntityRecord,
  type EntityTab,
} from "@/entities/entity";

type RecordChecklistTabPanelProps = {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  readOnly?: boolean;
};

export function RecordChecklistTabPanel({
  entity,
  record,
  tab,
  readOnly = false,
}: RecordChecklistTabPanelProps) {
  const valueKey = getEntityTabChecklistValueKey(tab.id);
  const progress = useMemo(() => {
    const items = parseEntityTabChecklistItems(record.values[valueKey]);
    return getEntityTabChecklistProgress(items);
  }, [record.values, valueKey]);

  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 className="text-base font-semibold tracking-tight text-foreground">
          {tab.name}
        </h2>
        {progress.total > 0 ? (
          <span className="text-sm text-muted-foreground">
            {progress.done}/{progress.total}
          </span>
        ) : null}
      </header>
      <div className="p-4">
        <RecordChecklistEditor
          entity={entity}
          record={record}
          tab={tab}
          readOnly={readOnly}
        />
      </div>
    </section>
  );
}
