import { cn } from "@/shared/lib/cn";
import {
  TASK_HAS_OVERDUE_SUBTASK_LABEL,
  TASK_OVERDUE_LABEL,
} from "../model/task-overdue";

const TONE = {
  overdue: "border-transparent bg-[#ef4444] text-white",
  hasOverdueSubtask:
    "border-[#ef4444]/30 bg-[#ef4444]/10 text-[#b91c1c]",
} as const;

/** Compact overdue / has-overdue-subtask label for tracker lists. */
export function TaskOverdueChip({
  kind,
  className,
}: {
  kind: "overdue" | "hasOverdueSubtask";
  className?: string;
}) {
  const label =
    kind === "overdue" ? TASK_OVERDUE_LABEL : TASK_HAS_OVERDUE_SUBTASK_LABEL;
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center rounded-md border px-1.5 text-[11px] leading-none font-medium whitespace-nowrap",
        TONE[kind],
        className,
      )}
      title={label}
    >
      {label}
    </span>
  );
}
