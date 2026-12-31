import type { AutomationTask } from "@/entities/automation";

const BASE_LABELS: Record<AutomationTask["status"], string> = {
  pending: "Ожидает",
  returned: "На доработке",
  completed: "Завершена",
  cancelled: "Отменена",
};

function isRecalcTask(
  task: Pick<AutomationTask, "name" | "description">,
): boolean {
  const text = `${task.name} ${task.description}`
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  return (
    text.includes("версия") ||
    text.includes("пересчет") ||
    text.includes("аннулировано") ||
    text.includes("исключено из новой версии")
  );
}

export function automationTaskStatusLabel(
  task: Pick<AutomationTask, "status" | "name" | "description">,
): string {
  const description = task.description ?? "";
  if (
    task.status === "cancelled" &&
    description.includes("Исключено из новой версии")
  ) {
    return "Исключено из новой версии";
  }
  if (
    task.status === "cancelled" &&
    description.includes("Аннулировано в связи с пересчетом")
  ) {
    return "Аннулировано в связи с пересчетом";
  }
  if (
    task.status === "cancelled" &&
    description.includes("Снято с текущего цикла")
  ) {
    return "Снято с текущего цикла";
  }
  if (!isRecalcTask(task)) return BASE_LABELS[task.status];
  if (task.status === "pending") return "Не начато";
  if (task.status === "returned") return "В работе";
  if (task.status === "completed") return "Выполнено";
  return BASE_LABELS[task.status];
}
