import { cn } from "@/shared/lib/cn";
import { payrollStatusLabel, payrollStatusTone } from "../model/labels";

const TONE_CLASS = {
  neutral: "border-border bg-muted text-muted-foreground",
  info: "border-primary/20 bg-primary/10 text-foreground",
  success:
    "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200",
  warning:
    "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
} as const;

export function PayrollStatusBadge({
  status,
  labels,
}: {
  status: string | null | undefined;
  labels: Record<string, string>;
}) {
  const tone = payrollStatusTone(status);
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        TONE_CLASS[tone],
      )}
    >
      {payrollStatusLabel(labels, status)}
    </span>
  );
}
