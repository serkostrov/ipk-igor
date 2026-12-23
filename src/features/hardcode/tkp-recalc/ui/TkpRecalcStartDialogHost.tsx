import { useState, useSyncExternalStore } from "react";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Label } from "@/shared/ui/label";
import { Textarea } from "@/shared/ui/textarea";
import { notifyError } from "@/shared/lib/notify";
import { refreshEntityRecordsByIds } from "@/entities/entity";
import { startTkpRecalc } from "../api/tkp-recalc-api";
import {
  closeTkpRecalcStartDialog,
  getTkpRecalcStartLeadId,
  subscribeTkpRecalcStartDialog,
} from "../model/start-dialog-store";

export function TkpRecalcStartDialogHost() {
  const leadId = useSyncExternalStore(
    subscribeTkpRecalcStartDialog,
    getTkpRecalcStartLeadId,
    getTkpRecalcStartLeadId,
  );
  const [reason, setReason] = useState("");
  const [comment, setComment] = useState("");
  const [saving, setSaving] = useState(false);

  return (
    <Dialog
      open={Boolean(leadId)}
      onOpenChange={(open) => {
        if (!open && !saving) {
          setReason("");
          setComment("");
          closeTkpRecalcStartDialog(false);
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Нужен пересчет</DialogTitle>
          <DialogDescription>
            Текущая версия будет зафиксирована. Укажите причину повторного
            расчёта.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="tkp-recalc-reason">Причина пересчета</Label>
            <Textarea
              id="tkp-recalc-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="tkp-recalc-comment">Комментарий</Label>
            <Textarea
              id="tkp-recalc-comment"
              value={comment}
              onChange={(event) => setComment(event.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => {
              setReason("");
              setComment("");
              closeTkpRecalcStartDialog(false);
            }}
          >
            Отмена
          </Button>
          <Button
            type="button"
            disabled={saving || !reason.trim() || !leadId}
            onClick={() => {
              if (!leadId) return;
              void (async () => {
                setSaving(true);
                try {
                  await startTkpRecalc(leadId, reason.trim(), comment.trim());
                  await refreshEntityRecordsByIds([leadId]);
                  setReason("");
                  setComment("");
                  closeTkpRecalcStartDialog(true);
                } catch (error) {
                  notifyError("Не удалось запустить пересчет", error);
                } finally {
                  setSaving(false);
                }
              })();
            }}
          >
            Запустить пересчет
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
