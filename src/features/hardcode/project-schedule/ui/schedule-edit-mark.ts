export type ScheduleEditMarkKind =
  "added" | "removed" | "changed" | "moved" | "reordered";

export function scheduleEditMarkClass(
  kind: ScheduleEditMarkKind | null | undefined,
): string {
  if (!kind) return "";
  if (kind === "removed") {
    return "border-amber-200 bg-amber-50/80 dark:border-amber-500/30 dark:bg-amber-950/25";
  }
  return "border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-950/35";
}
