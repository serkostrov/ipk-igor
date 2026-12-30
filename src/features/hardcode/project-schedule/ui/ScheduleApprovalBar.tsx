import { Send } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/cn";
import type { ScheduleApprovalSlice } from "../api/approval-api";

function statusTone(status: string): string {
  const value = status.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  if (value === "опубликован") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200";
  }
  if (value.includes("возвращено")) {
    return "border-destructive/30 bg-destructive/10 text-destructive";
  }
  if (value.includes("согласовании")) {
    return "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-100";
  }
  return "border-border bg-muted/50 text-foreground";
}

function decisionTone(decision: string): string {
  const value = decision.trim().toLocaleLowerCase("ru").replaceAll("ё", "е");
  if (value === "согласовано") return "text-emerald-700 dark:text-emerald-300";
  if (value === "возвращено") return "text-destructive";
  return "text-muted-foreground";
}

export function ScheduleApprovalBar({
  slice,
  busy,
  onSubmit,
  onResubmitTargeted,
  onResubmitAll,
}: {
  slice: ScheduleApprovalSlice;
  busy: boolean;
  onSubmit: () => void;
  onResubmitTargeted: () => void;
  onResubmitAll: () => void;
}) {
  if (!slice.configured) return null;

  const leading = slice.leadingDepartmentName?.trim() || "не указан";
  const revision =
    slice.revisionNumber != null ? `Ревизия ${slice.revisionNumber}` : null;
  const showSubmit = slice.canSubmit;
  const showResubmit = slice.canResubmit;
  const blocked =
    !showSubmit &&
    !showResubmit &&
    !slice.locked &&
    slice.submitBlockedReason &&
    (slice.isAssignedGip || slice.isAdmin);

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                statusTone(slice.status),
              )}
            >
              {slice.status}
            </span>
            {revision ? (
              <span className="text-xs text-muted-foreground">{revision}</span>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Ведущий отдел: {leading}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {showSubmit ? (
            <Button type="button" size="sm" disabled={busy} onClick={onSubmit}>
              <Send className="mr-1.5 h-4 w-4" />
              Отправить на согласование
            </Button>
          ) : null}
          {showResubmit ? (
            <>
              {slice.rejectedDepartmentId ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={busy}
                  onClick={onResubmitTargeted}
                >
                  Только отделу {slice.rejectedDepartmentName ?? ""}
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={onResubmitAll}
              >
                Всем отделам
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {blocked ? (
        <p className="text-xs text-muted-foreground">{slice.submitBlockedReason}</p>
      ) : null}

      {slice.locked ? (
        <p className="text-xs text-muted-foreground">
          Пока идёт согласование, график доступен только для просмотра.
        </p>
      ) : null}

      {slice.decisions.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {slice.decisions.map((item) => (
            <li
              key={item.recordId}
              className="rounded-md border border-border bg-background px-2 py-1 text-[11px]"
            >
              <span className="font-medium text-foreground">
                {item.departmentName}
              </span>
              <span className={cn("ml-1.5", decisionTone(item.decision))}>
                {item.required ? item.decision : "не требуется"}
              </span>
              {item.comment?.trim() ? (
                <span className="mt-0.5 block text-muted-foreground">
                  {item.comment.trim()}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
