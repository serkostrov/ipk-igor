import { useMemo } from "react";
import { Loader } from "@/shared/ui/loader";
import { canEntity, useCurrentRole } from "@/entities/access";
import type { EntityRecord } from "@/entities/entity";
import { usePaymentCalendar } from "../../payment-calendar/lib/use-payment-calendar";
import { summarizePayments } from "../../payment-calendar/model/filters";
import { paymentReceiptPreset } from "../../payment-calendar/model/plan-records";
import type { PaymentRow } from "../../payment-calendar/model/types";
import type { ReceiptDraft } from "../../payment-calendar/ui/PaymentCalendarPage";
import { PaymentTable } from "../../payment-calendar/ui/PaymentTable";
import { UnallocatedTable } from "../../payment-calendar/ui/UnallocatedTable";
import { DealEmptyState, DealPanel } from "./shared";

export type PaymentCalendarPanelScope = "deal" | "stage";

/** Payment calendar for a deal or a single contract stage (plan vs. ДДС fact). */
export function DealPaymentCalendarPanel({
  record,
  scope = "deal",
  onOpenRelation,
  onCreateReceipt,
}: {
  record: EntityRecord;
  scope?: PaymentCalendarPanelScope;
  onOpenRelation?: (entityId: string, recordId: string) => void;
  /** Same «Оформить» flow as the payment calendar page. */
  onCreateReceipt?: (draft: ReceiptDraft) => void;
}) {
  const role = useCurrentRole();
  const { sources, ready, calendar, today } = usePaymentCalendar(
    scope === "stage" ? { stageId: record.id } : { dealId: record.id },
  );

  const rows = useMemo(
    () =>
      calendar?.rows.filter((row) =>
        scope === "stage"
          ? row.stage.id === record.id
          : row.stage.dealId === record.id,
      ) ?? [],
    [calendar, record.id, scope],
  );
  const unallocated = useMemo(
    () =>
      calendar?.unallocated.filter((item) =>
        scope === "stage"
          ? item.receipt.stageId === record.id
          : item.receipt.dealId === record.id,
      ) ?? [],
    [calendar, record.id, scope],
  );
  const totals = useMemo(() => summarizePayments(rows), [rows]);

  const dds = sources?.dds;
  const onReceive =
    dds && canEntity(role, dds.id, "create") && onCreateReceipt && sources
      ? (row: PaymentRow) => {
          onCreateReceipt({
            entity: dds,
            values: paymentReceiptPreset(dds, sources, row, today),
            links:
              row.kind === "request"
                ? []
                : [
                    {
                      stageId: row.stage.id,
                      partKind: row.kind,
                      amountText: String(row.remaining),
                    },
                  ],
          });
        }
      : undefined;

  const description =
    scope === "stage"
      ? "Аванс и постоплата этого этапа и фактические поступления из ДДС."
      : "Из платежного календаря: аванс и постоплата по этапам договоров сделки и фактические поступления из ДДС.";
  const emptyLabel =
    scope === "stage"
      ? "Нет плановых платежей: укажите сумму и условия оплаты на этапе."
      : "Нет плановых платежей: план строится по этапам договора с суммой.";

  return (
    <DealPanel title="План поступлений" description={description}>
      {!ready || !calendar || !sources ? (
        <Loader block label="Загрузка…" />
      ) : rows.length === 0 && unallocated.length === 0 ? (
        <DealEmptyState>{emptyLabel}</DealEmptyState>
      ) : (
        <div className="flex flex-col gap-4">
          {rows.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border border-border">
              <PaymentTable
                rows={rows}
                receiptsById={calendar.receiptsById}
                stageEntityId={sources.stage?.id}
                ddsEntityId={sources.dds?.id}
                totals={totals}
                onOpenRecord={onOpenRelation}
                onReceive={onReceive}
              />
            </div>
          ) : null}
          {unallocated.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                Нераспределённые поступления
              </p>
              <div className="overflow-x-auto rounded-lg border border-border">
                <UnallocatedTable
                  items={unallocated}
                  ddsEntityId={sources.dds?.id}
                  onOpenRecord={onOpenRelation}
                />
              </div>
            </div>
          ) : null}
        </div>
      )}
    </DealPanel>
  );
}
