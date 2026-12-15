import { useState } from "react";
import { MessageCirclePlus } from "lucide-react";
import {
  MessengerCreateDialog,
  MessengerPanel,
} from "@/features/messenger-panel";
import { Button } from "@/shared/ui/button";

export function MessengerPage({
  onOpenRecord,
}: {
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-6 py-4 md:px-8">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Чаты</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Переписка с коллегами и чаты по записям CRM
          </p>
        </div>
        <Button
          type="button"
          className="shrink-0"
          onClick={() => setCreateOpen(true)}
        >
          <MessageCirclePlus className="size-4" />
          Новый
        </Button>
      </header>

      <MessengerPanel className="min-h-0 flex-1" onOpenRecord={onOpenRecord} />

      <MessengerCreateDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
