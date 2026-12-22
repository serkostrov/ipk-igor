import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import type { Entity, EntityRecord } from "@/entities/entity";
import { PaymentRegistryActionsSlot } from "./PaymentRegistryActionsSlot";

export function PaymentRegistrySplitDialog({
  open,
  onOpenChange,
  entity,
  record,
  readOnly = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entity: Entity;
  record: EntityRecord | null;
  readOnly?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-full max-w-[min(92vw,42rem)] gap-4 sm:max-w-[min(92vw,42rem)]">
        <DialogHeader>
          <DialogTitle>Дробление</DialogTitle>
          <DialogDescription>
            Отделённая часть уходит в «В оплате» отдельной заявкой и записью
            реестра. Остаток остаётся в исходной заявке.
          </DialogDescription>
        </DialogHeader>
        {record ? (
          <PaymentRegistryActionsSlot
            entity={entity}
            record={record}
            readOnly={readOnly}
            startOpen
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
