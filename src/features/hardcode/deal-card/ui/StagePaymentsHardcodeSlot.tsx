import type { ReactNode } from "react";
import { Loader } from "@/shared/ui/loader";
import type { Entity, EntityRecord, EntityTab } from "@/entities/entity";
import type { PlanLinkItem } from "../../payment-calendar/model/plan-links";
import type { ReceiptDraft } from "../../payment-calendar/ui/PaymentCalendarPage";
import { useStagePaymentsDds } from "../lib/use-stage-payments-dds";
import { DealPaymentCalendarPanel } from "./DealPaymentCalendarPanel";
import { DealEmptyState, DealPanel } from "./shared";

export type StagePaymentsDdsListArgs = {
  dds: Entity;
  tab: EntityTab;
  /** Calendar / allocation facts for this stage — same ДДС rows as on the contract. */
  receiptIds: readonly string[];
  createPresetValues: Record<string, string>;
  createPresetPlanLinks: PlanLinkItem[];
};

/**
 * Stage «Платежи»: plan calendar (like the deal). The page supplies the ДДС
 * list via `renderDdsList` so RecordEntityTabPanel stays in the pages layer.
 */
export function StagePaymentsHardcodeSlot({
  entity,
  record,
  onOpenRelation,
  onCreateReceipt,
  renderDdsList,
}: {
  entity: Entity;
  record: EntityRecord;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  onCreateReceipt?: (draft: ReceiptDraft) => void;
  renderDdsList: (args: StagePaymentsDdsListArgs) => ReactNode;
}) {
  const {
    ready,
    dds,
    ddsTab,
    receiptIds,
    createPresetValues,
    createPresetPlanLinks,
  } = useStagePaymentsDds(entity, record.id);

  if (!ready) {
    return <Loader block label="Загрузка…" />;
  }

  return (
    <div className="flex flex-col gap-4">
      <DealPaymentCalendarPanel
        record={record}
        scope="stage"
        onOpenRelation={onOpenRelation}
        onCreateReceipt={onCreateReceipt}
      />

      {dds && ddsTab ? (
        renderDdsList({
          dds,
          tab: ddsTab,
          receiptIds,
          createPresetValues,
          createPresetPlanLinks,
        })
      ) : (
        <DealPanel
          title="Поступления"
          description="Фактические операции ДДС, связанные с этим этапом."
        >
          <DealEmptyState>
            Настройте цепочку оплаты (сущность ДДС в настройках оплаты), чтобы
            показывать поступления этапа.
          </DealEmptyState>
        </DealPanel>
      )}
    </div>
  );
}
