import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  clearLinkedFieldLookupCache,
  refreshEntityRecordsByIds,
} from "@/entities/entity";
import { sendPaymentRequestToPay } from "../api/send-payment-to-pay-api";
import {
  closePaymentSendToPayDialog,
  getPaymentSendToPayDialog,
  subscribePaymentSendToPayDialog,
} from "../model/send-to-pay-dialog-store";

export function PaymentSendToPayDialogHost() {
  const pending = useSyncExternalStore(
    subscribePaymentSendToPayDialog,
    getPaymentSendToPayDialog,
    getPaymentSendToPayDialog,
  );
  const [draft, setDraft] = useState<{
    requestId: string;
    date: string;
  } | null>(null);
  const [savingRequestId, setSavingRequestId] = useState<string | null>(null);
  const date =
    pending && draft?.requestId === pending.requestId
      ? draft.date
      : (pending?.defaultDate ?? "");
  const saving = Boolean(pending && savingRequestId === pending.requestId);

  return (
    <Dialog
      open={Boolean(pending)}
      onOpenChange={(open) => {
        if (!open && !saving) closePaymentSendToPayDialog(false);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>В оплату</DialogTitle>
          <DialogDescription>
            {pending
              ? `Остаток «${pending.title}» уйдёт в оплату. Укажите согласованную дату платежа.`
              : "Укажите согласованную дату платежа."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="payment-send-to-pay-date">Дата платежа</Label>
          <Input
            id="payment-send-to-pay-date"
            type="date"
            value={date}
            disabled={saving}
            onChange={(event) => {
              if (!pending) return;
              setDraft({
                requestId: pending.requestId,
                date: event.target.value,
              });
            }}
            data-testid="payment-send-to-pay-date"
          />
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => closePaymentSendToPayDialog(false)}
          >
            Отмена
          </Button>
          <Button
            type="button"
            disabled={saving || !pending || !date.trim()}
            data-testid="payment-send-to-pay-submit"
            onClick={() => {
              if (!pending) return;
              const requestId = pending.requestId;
              void (async () => {
                setSavingRequestId(requestId);
                try {
                  const result = await sendPaymentRequestToPay({
                    requestId,
                    paymentDate: date,
                  });
                  await refreshEntityRecordsByIds([
                    result.requestId,
                    result.paymentId,
                  ]);
                  clearLinkedFieldLookupCache();
                  toast.success("Заявка переведена в оплату");
                  setDraft(null);
                  closePaymentSendToPayDialog(true);
                } catch (error) {
                  toast.error(
                    error instanceof Error
                      ? error.message
                      : "Не удалось перевести заявку в оплату",
                  );
                } finally {
                  setSavingRequestId(null);
                }
              })();
            }}
          >
            {saving ? "Перевод…" : "В оплату"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
