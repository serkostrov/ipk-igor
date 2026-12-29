import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import { pluralRu } from "@/shared/lib/plural";
import type { ProjectStage } from "../model/project-stages";
import { ScheduleEditMark } from "./ScheduleEditMark";
import { scheduleEditMarkClass } from "./schedule-edit-mark";
import type { ScheduleWizardTaskChange } from "../model/wizard-edit-diff";
import type { ScheduleWizardCatalogTask } from "./ScheduleWizardTasksStep";

export type ScheduleWizardDurationTask = ScheduleWizardCatalogTask & {
  defaultDurationBusinessDays: number;
};

export function ScheduleWizardDurationsStep({
  selectedStages,
  tasksByStageId,
  durationOf,
  hint,
  originalDurationOf,
  tasksReordered = false,
  taskChangeOf,
  onDurationChange,
  onResetDuration,
  onMoveTask,
}: {
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardDurationTask[]>;
  durationOf: (task: ScheduleWizardDurationTask) => number;
  hint?: string;
  originalDurationOf?: (task: ScheduleWizardDurationTask) => number;
  tasksReordered?: boolean;
  taskChangeOf?: (tempId: string) => ScheduleWizardTaskChange | null;
  onDurationChange: (tempId: string, value: number) => void;
  onResetDuration: (tempId: string) => void;
  onMoveTask: (tempId: string, delta: number) => void;
}) {
  const stagesWithTasks = selectedStages.filter(
    (stage) => (tasksByStageId.get(stage.id) ?? []).length > 0,
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border">
      <div className="border-b border-border px-4 py-3">
        <div className="text-sm font-medium">Длительность задач</div>
        <p className="text-xs text-muted-foreground">
          {hint ??
            "По умолчанию стоят сроки из настроек. Их можно поправить только для этого графика."}{" "}
          Порядок задач меняется слева и сохраняется в графике.
          {tasksReordered ? (
            <span className="text-amber-800 dark:text-amber-200">
              {" "}
              Порядок уже изменён.
            </span>
          ) : null}
        </p>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
        {stagesWithTasks.map((stage) => {
          const tasks = tasksByStageId.get(stage.id) ?? [];
          const totalDays = tasks.reduce(
            (sum, task) => sum + durationOf(task),
            0,
          );
          return (
            <section
              key={stage.id}
              className="overflow-hidden rounded-lg border border-border"
            >
              <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-muted/80 px-3 py-2.5 backdrop-blur">
                <div className="min-w-0">
                  <div className="text-sm font-medium">
                    {stage.order}. {stage.name}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {tasks.length}{" "}
                    {pluralRu(tasks.length, "задача", "задачи", "задач")}
                  </div>
                </div>
                <span className="shrink-0 rounded-md bg-background px-2 py-0.5 text-xs text-muted-foreground">
                  {totalDays}{" "}
                  {pluralRu(totalDays, "раб. день", "раб. дня", "раб. дней")}
                </span>
              </div>
              <table className="w-full min-w-[640px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border/70 text-xs text-muted-foreground">
                    <th className="w-[7.5rem] px-3 py-2 font-medium">
                      Порядок
                    </th>
                    <th className="px-3 py-2 font-medium">Задача</th>
                    <th className="px-3 py-2 font-medium">Отдел</th>
                    <th className="px-3 py-2 font-medium">Раб. дни</th>
                    <th className="px-3 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task, index) => {
                    const value = durationOf(task);
                    const original = originalDurationOf
                      ? originalDurationOf(task)
                      : task.defaultDurationBusinessDays;
                    const changed = value !== original;
                    const change = changed
                      ? "changed"
                      : (taskChangeOf?.(task.tempId) ?? null);
                    return (
                      <tr
                        key={task.tempId}
                        className={cn(
                          "border-b border-border/70 last:border-b-0",
                          change && scheduleEditMarkClass(change),
                        )}
                      >
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1">
                            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
                              {index + 1}
                            </span>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="outline"
                              disabled={index === 0}
                              aria-label={`Выше: ${task.name}`}
                              onClick={() => onMoveTask(task.tempId, -1)}
                            >
                              <ChevronUp />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="outline"
                              disabled={index === tasks.length - 1}
                              aria-label={`Ниже: ${task.name}`}
                              onClick={() => onMoveTask(task.tempId, 1)}
                            >
                              <ChevronDown />
                            </Button>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2">
                            <span>{task.name}</span>
                            {change ? <ScheduleEditMark kind={change} /> : null}
                          </span>
                          {originalDurationOf && changed ? (
                            <span className="mt-0.5 block text-xs text-muted-foreground">
                              было {original}
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {task.departmentName}
                        </td>
                        <td className="px-3 py-2">
                          <Input
                            type="number"
                            min={1}
                            className="h-8 w-24"
                            value={value}
                            aria-label={`Длительность: ${task.name}, ${task.departmentName}`}
                            onChange={(event) =>
                              onDurationChange(
                                task.tempId,
                                Math.max(
                                  1,
                                  Math.floor(Number(event.target.value) || 1),
                                ),
                              )
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          {changed ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => onResetDuration(task.tempId)}
                            >
                              {originalDurationOf
                                ? "Вернуть как было"
                                : "Вернуть шаблон"}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {originalDurationOf
                                ? "как в графике"
                                : "из настроек"}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
    </div>
  );
}
