import { cn } from "@/shared/lib/cn";
import type { ScheduleEditMarkKind } from "./schedule-edit-mark";

const MARK_LABEL = {
  added: "Добавлено",
  removed: "Снято",
  changed: "Изменено",
  moved: "Перенесено",
  reordered: "Порядок",
} as const;

export function ScheduleEditMark({
  kind,
}: {
  kind: ScheduleEditMarkKind | null | undefined;
}) {
  if (!kind) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
        kind === "removed"
          ? "bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
          : "bg-amber-100 text-amber-900 dark:bg-amber-900/60 dark:text-amber-100",
      )}
    >
      {MARK_LABEL[kind]}
    </span>
  );
}
