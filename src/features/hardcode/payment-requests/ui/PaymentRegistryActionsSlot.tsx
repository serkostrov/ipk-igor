import { useEffect, useState, type ReactNode } from "react";
import { Scissors } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { RecordLink } from "@/shared/ui/app-location-link";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  getEntityConfig,
  getEntityRecordById,
  isEntityNameField,
  refreshEntityRecordsByIds,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { loadContractPaymentSettings } from "../../deal-card/model/contract-payment-settings";
import { isPaymentRequestEntity } from "../model/match";
import {
  paymentRegistryRequestId,
  resolvePaymentRegistrySplitTarget,
} from "../model/resolve-registry-split";
import { PaymentDistributionSplitPanel } from "./PaymentDistributionSplitPanel";

function requestTitle(entity: Entity, record: EntityRecord): string {
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const name = nameField ? (record.values[nameField.id] ?? "").trim() : "";
  return name || "Без названия";
}

function StatusCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4 shadow-xs">
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <div className="text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

/**
 * «Действия» on a payment-registry card: split the linked request the same
 * way as the founder automation task.
 */
export function PaymentRegistryActionsSlot({
  entity,
  record,
  readOnly = false,
  startOpen = false,
}: {
  entity: Entity;
  record: EntityRecord;
  readOnly?: boolean;
  /** Dialog opens straight into the split form. */
  startOpen?: boolean;
}) {
  const { entities } = useEntityConfig();
  const [open, setOpen] = useState(startOpen);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let active = true;
    void (async () => {
      await refreshEntityRecordsByIds([record.id]);
      const settings = await loadContractPaymentSettings().catch(() => null);
      const requestEntity =
        getEntityConfig().entities.find((item) =>
          isPaymentRequestEntity(item, settings),
        ) ?? null;
      const livePaymentEntity =
        getEntityConfig().entities.find((item) => item.id === entity.id) ??
        entity;
      const livePayment =
        (await getEntityRecordById(livePaymentEntity, record.id)) ?? record;
      const requestId = paymentRegistryRequestId(
        livePaymentEntity,
        livePayment,
        requestEntity,
      );
      if (requestId) await refreshEntityRecordsByIds([requestId]);
      if (active) setReloadTick((tick) => tick + 1);
    })();
    return () => {
      active = false;
    };
    // Refresh once per opened registry row. Object identity changes after the
    // store reload and must not restart the fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity.id, record.id]);

  const targetValue = useAsyncValue(() => {
    // reloadTick re-reads the request after the open refresh and after a split.
    void reloadTick;
    return resolvePaymentRegistrySplitTarget(entity, record, entities);
  }, [entities, entity, record, reloadTick]);

  if (targetValue.status === "loading") {
    return (
      <StatusCard title="Дробление">
        <p>Загружаем заявку на оплату…</p>
      </StatusCard>
    );
  }

  if (targetValue.status === "error") {
    return (
      <StatusCard title="Дробление">
        <p>
          {targetValue.error instanceof Error
            ? targetValue.error.message
            : "Не удалось открыть дробление"}
        </p>
      </StatusCard>
    );
  }

  const target = targetValue.value;

  if (target.status === "no-request") {
    return (
      <StatusCard title="Дробление">
        <p>У записи реестра нет связанной заявки на оплату.</p>
      </StatusCard>
    );
  }

  if (target.status === "missing-request") {
    return (
      <StatusCard title="Дробление">
        <p>Связанная заявка на оплату не найдена.</p>
      </StatusCard>
    );
  }

  if (target.status === "not-distribution") {
    const stage = target.stageName || "другой стадии";
    return (
      <StatusCard title="Дробление">
        <p>
          Дробление доступно, пока заявка на стадии «Распределение платежей».
          Сейчас заявка{" "}
          <RecordLink
            entityId={target.requestEntity.id}
            recordId={target.request.id}
            className="font-medium text-foreground hover:underline"
          >
            {requestTitle(target.requestEntity, target.request)}
          </RecordLink>{" "}
          на стадии «{stage}».
        </p>
      </StatusCard>
    );
  }

  if (readOnly) {
    return (
      <StatusCard title="Дробление">
        <p>Недостаточно прав, чтобы дробить заявку и запись реестра.</p>
      </StatusCard>
    );
  }

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="payment-registry-actions"
    >
      {startOpen ? null : (
        <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-sm font-semibold text-foreground">Дробление</p>
            <p className="text-sm text-muted-foreground">
              Отделить часть суммы в новую заявку и запись реестра. Остаток
              останется в исходной заявке.
            </p>
          </div>
          <Button
            type="button"
            variant={open ? "outline" : "default"}
            className="shrink-0 whitespace-nowrap"
            onClick={() => setOpen((value) => !value)}
            data-testid="payment-registry-split-open"
          >
            <Scissors className="size-4" />
            {open ? "Скрыть" : "Дробление"}
          </Button>
        </div>
      )}

      {open ? (
        <PaymentDistributionSplitPanel
          entity={target.requestEntity}
          record={target.request}
          context="registry"
          hideIntro
          onSplit={() => setReloadTick((tick) => tick + 1)}
        />
      ) : null}
    </div>
  );
}
