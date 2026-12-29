import { CheckCircle2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import type { CrmActionCreateResult } from "../model/types";

export function CrmActionResult({
  result,
  onOpen,
  onDismiss,
}: {
  result: CrmActionCreateResult;
  onOpen: (recordId: string) => void;
  onDismiss: () => void;
}) {
  const primary = result.records[0];
  const extra = result.records.length - 1;
  const title = primary?.title || "Без названия";

  return (
    <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
            <CheckCircle2 className="size-4" />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium">Запись создана</p>
            <p className="mt-1 truncate text-sm">
              {title}
              <span className="text-muted-foreground">
                {" "}
                · {result.entityName}
              </span>
            </p>
            {extra > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Создано записей: {result.records.length}
              </p>
            ) : null}
            {result.advanced ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Запись переведена на следующую стадию.
              </p>
            ) : null}
            {result.advanceBlocked ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Запись сохранена на стартовой стадии: переход сейчас недоступен.
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          {primary ? (
            <Button type="button" onClick={() => onOpen(primary.id)}>
              Открыть карточку
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={onDismiss}>
            Закрыть
          </Button>
        </div>
      </div>
    </div>
  );
}
