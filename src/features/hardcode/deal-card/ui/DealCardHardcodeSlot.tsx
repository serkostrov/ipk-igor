import { useMemo, useSyncExternalStore } from "react";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Loader } from "@/shared/ui/loader";
import {
  useEntityConfig,
  type Entity,
  type EntityRecord,
  type EntityTab,
} from "@/entities/entity";
import { useDealCard } from "../lib/use-deal-card";
import { isDealsEntity, resolveDealCardSources } from "../match";
import {
  getContractPaymentSettingsVersion,
  loadContractPaymentSettings,
  subscribeContractPaymentSettings,
} from "../model/contract-payment-settings";
import { getDealLinkedTabSection, type DealCardSection } from "../model/tabs";
import { DealCalculationPanel } from "./DealCalculationPanel";
import { DealExpenseCategoriesPanel } from "./DealExpenseCategoriesPanel";
import type { ReceiptDraft } from "../../payment-calendar/ui/PaymentCalendarPage";
import { DealPaymentCalendarPanel } from "./DealPaymentCalendarPanel";
import { DealRequestsPanel } from "./DealRequestsPanel";

type SlotProps = {
  entity: Entity;
  record: EntityRecord;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onCreateReceipt?: (draft: ReceiptDraft) => void;
};

/** Content of a virtual deal tab or the block above a configured one. */
export function DealCardHardcodeSlot({
  entity,
  record,
  section,
  onOpenRelation,
  onCreateReceipt,
}: SlotProps & { section: DealCardSection }) {
  const state = useDealCard(entity, record);
  if (!state.ready) return <Loader block label="Загрузка…" />;

  switch (section) {
    case "payments":
      return (
        <DealPaymentCalendarPanel
          record={record}
          onOpenRelation={onOpenRelation}
          onCreateReceipt={onCreateReceipt}
        />
      );
    case "expenses":
      return (
        <div className="flex flex-col gap-4">
          <DealExpenseCategoriesPanel view={state.view} />
          <DealRequestsPanel
            sources={state.sources}
            data={state.data}
            onOpenRelation={onOpenRelation}
          />
        </div>
      );
    case "expense-totals":
      return <DealExpenseCategoriesPanel view={state.view} />;
    case "calculation":
      return (
        <DealCalculationPanel
          sources={state.sources}
          record={record}
          data={state.data}
          view={state.view}
          dealUpdatedAt={state.dealUpdatedAt}
        />
      );
  }
}

/**
 * Extra block above a configured deal tab (ДДС → plan of receipts,
 * «Заявки на оплату» → expense totals). Renders nothing for other tabs.
 */
export function DealLinkedTabExtras({
  entity,
  record,
  tab,
  onOpenRelation,
  onCreateReceipt,
}: SlotProps & { tab: EntityTab }) {
  const { entities } = useEntityConfig();
  const settingsVersion = useSyncExternalStore(
    subscribeContractPaymentSettings,
    getContractPaymentSettingsVersion,
    getContractPaymentSettingsVersion,
  );
  const settings = useAsyncValue(loadContractPaymentSettings, [
    settingsVersion,
  ]);
  const section = useMemo(
    () =>
      isDealsEntity(entity)
        ? getDealLinkedTabSection(
            tab,
            resolveDealCardSources(
              entity,
              entities,
              settings.status === "ready" ? settings.value : null,
            ),
          )
        : null,
    [entity, entities, settings, tab],
  );
  if (!section) return null;
  return (
    <div className="mb-4">
      <DealCardHardcodeSlot
        entity={entity}
        record={record}
        section={section}
        onOpenRelation={onOpenRelation}
        onCreateReceipt={onCreateReceipt}
      />
    </div>
  );
}
