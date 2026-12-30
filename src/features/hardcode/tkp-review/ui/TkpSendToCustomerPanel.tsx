import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import { Label } from "@/shared/ui/label";
import { completeAutomationTask } from "@/entities/automation";
import {
  findTkpLeadRelationField,
  getEntityRecordById,
  getEntityRelationTargetId,
  invalidateErEntityRecords,
  parseEntityRelationIds,
  refreshEntityRecordsByIds,
  useEntityConfig,
  type Entity,
  type EntityRecord,
} from "@/entities/entity";
import { fetchTkpPriceRevisions } from "../../tkp-commercial/api/price-revisions-api";
import { fixTkpSendToCustomer } from "../api/tkp-send-api";
import { readTkpApprovalState } from "../lib/tkp-approval";
import {
  TKP_SEND_AT_KEY,
  TKP_SEND_CALL_AT_KEY,
  TKP_SEND_REVISION_KEY,
} from "../lib/assert-tkp-send-to-customer";

function toDateInputValue(iso: string | undefined): string | null {
  const raw = iso?.trim() ?? "";
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

/**
 * Manager fixes send-to-customer after full approval chain (ТЗ шаг 13).
 * On the dedicated send task, pass `taskId`: the panel is always visible and
 * editable on a second loop after return (the server ignores the previous send).
 */
export function TkpSendToCustomerPanel({
  entity,
  record,
  revisionId,
  fullyApproved = false,
  readOnly = false,
  taskId = null,
  onCompleted,
}: {
  entity: Entity;
  record: EntityRecord;
  revisionId?: string | null;
  fullyApproved?: boolean;
  readOnly?: boolean;
  /** Task «Зафиксировать отправку…» — show even if soft approval step drifted. */
  taskId?: string | null;
  /** After successful fix (+ task complete) — e.g. leave the task page. */
  onCompleted?: () => void;
}) {
  const forceShow = taskId != null;
  const { entities } = useEntityConfig();
  const liveValue = useAsyncValue(async () => {
    const liveEntity = entities.find((item) => item.id === entity.id);
    return (
      (liveEntity ? await getEntityRecordById(liveEntity, record.id) : null) ??
      record
    );
  }, [entities, entity.id, record]);
  const live = liveValue.status === "ready" ? liveValue.value : record;
  const approval = readTkpApprovalState(live.values);
  const sentRevisionId = (live.values[TKP_SEND_REVISION_KEY] ?? "").trim();
  const alreadySent = Boolean(sentRevisionId);
  // Open send task (pending/returned, second loop): form as in settings, not
  // the static «Отправка зафиксирована» left from the previous round.
  const showRecorded = alreadySent && !forceShow;

  const [fallbackRevisionId, setFallbackRevisionId] = useState("");
  const [sentAt, setSentAt] = useState(() => {
    return (
      toDateInputValue(live.values[TKP_SEND_AT_KEY]) ??
      new Date().toISOString().slice(0, 10)
    );
  });
  const [nextCallAt, setNextCallAt] = useState(() => {
    const fromStore = toDateInputValue(live.values[TKP_SEND_CALL_AT_KEY]);
    if (fromStore) return fromStore;
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (showRecorded || revisionId?.trim() || approval.revisionId) return;
    let cancelled = false;
    void (async () => {
      try {
        const rows = await fetchTkpPriceRevisions(entity.id, live.id);
        if (cancelled) return;
        setFallbackRevisionId(rows[0]?.id?.trim() ?? "");
      } catch {
        if (!cancelled) setFallbackRevisionId("");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [approval.revisionId, entity.id, live.id, revisionId, showRecorded]);

  const effectiveRevisionId =
    revisionId?.trim() ||
    approval.revisionId ||
    fallbackRevisionId ||
    // Prefer latest revision when re-opening; fall back to previous send id.
    sentRevisionId ||
    "";
  const canSend = forceShow || fullyApproved || alreadySent;

  if (readOnly) return null;
  if (!canSend) return null;

  async function handleSubmit() {
    if (!effectiveRevisionId) {
      toast.warning("Нет согласованной ревизии ТКП");
      return;
    }
    setBusy(true);
    try {
      const result = await fixTkpSendToCustomer(live.id, {
        revisionId: effectiveRevisionId,
        sentAt: new Date(sentAt).toISOString(),
        nextCallAt: new Date(nextCallAt).toISOString(),
        taskId,
      });

      const leadField = findTkpLeadRelationField(entity, entities);
      const leadEntityId = leadField
        ? getEntityRelationTargetId(leadField)
        : null;
      const leadId = leadField
        ? (parseEntityRelationIds(live.values[leadField.id])[0] ?? null)
        : null;
      await refreshEntityRecordsByIds(leadId ? [live.id, leadId] : [live.id]);
      invalidateErEntityRecords(entity.id, [live.id]);
      if (leadEntityId && leadId) {
        invalidateErEntityRecords(leadEntityId, [leadId]);
      }

      if (result.openTaskId && result.outcomeId) {
        await completeAutomationTask(result.openTaskId, result.outcomeId);
      }

      toast.success("Отправка заказчику зафиксирована");
      onCompleted?.();
    } catch (error: unknown) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось зафиксировать отправку",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-xs"
      data-testid="tkp-send-to-customer-panel"
    >
      <p className="text-sm font-semibold text-foreground">
        Отправка ТКП заказчику
      </p>
      {showRecorded ? (
        <p className="text-sm text-muted-foreground">Отправка зафиксирована</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs font-medium">Дата отправки</Label>
              <DatePicker value={sentAt} onChange={setSentAt} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs font-medium">
                Дата следующего звонка
              </Label>
              <DatePicker value={nextCallAt} onChange={setNextCallAt} />
            </div>
          </div>
          <div className="flex justify-end">
            <Button
              type="button"
              size="sm"
              className="h-9"
              disabled={busy || !effectiveRevisionId}
              onClick={() => void handleSubmit()}
              data-testid="tkp-send-to-customer-submit"
            >
              {busy ? "Сохранение…" : "Зафиксировать отправку"}
            </Button>
          </div>
          {!effectiveRevisionId ? (
            <p className="text-xs text-destructive">
              Нет ревизии цены — сначала сохраните цену и сформируйте документ
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
