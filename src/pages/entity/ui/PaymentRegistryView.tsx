import { PaymentRegistryWalletBalances } from "@/features/hardcode";
import type { Entity, EntityRecord } from "@/entities/entity";
import { EntityBoardView, type EntityBoardSource } from "./EntityBoardView";

/** Payment registry board: wallet remainders, page layout, and kanban columns. */
export function PaymentRegistryView({
  entity,
  records,
  source,
  hiddenFilterFieldIds,
  hiddenOptionIds,
  chromeCollapsed,
  onChromeCollapsedChange,
  onOpenRecord,
  onEditRecord,
  canMutateRecord,
  onOpenRelation,
  recordsMode,
}: {
  entity: Entity;
  records: EntityRecord[];
  /** Серверские данные доски (`useEntityBoardPage`, B-07). */
  source?: EntityBoardSource;
  hiddenFilterFieldIds?: ReadonlySet<string> | null;
  hiddenOptionIds?: Map<string, Set<string>> | null;
  chromeCollapsed?: boolean;
  onChromeCollapsedChange?: (collapsed: boolean) => void;
  onOpenRecord?: (record: EntityRecord) => void;
  onEditRecord?: (record: EntityRecord) => void;
  canMutateRecord?: (record: EntityRecord) => boolean;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  recordsMode?: "table" | "kanban";
}) {
  return (
    <EntityBoardView
      entity={entity}
      records={records}
      source={source}
      title={entity.namePlural.trim() || entity.name.trim() || "Реестр платежа"}
      chromeCollapsed={chromeCollapsed}
      onChromeCollapsedChange={onChromeCollapsedChange}
      hiddenFilterFieldIds={hiddenFilterFieldIds ?? undefined}
      hiddenOptionIds={hiddenOptionIds}
      lead={<PaymentRegistryWalletBalances entity={entity} records={records} />}
      recordsMode={recordsMode}
      onOpenRecord={onOpenRecord}
      onEditRecord={onEditRecord}
      canMutateRecord={canMutateRecord}
      onOpenRelation={onOpenRelation}
    />
  );
}
