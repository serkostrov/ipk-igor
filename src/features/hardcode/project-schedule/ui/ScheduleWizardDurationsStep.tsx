import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { pluralRu } from "@/shared/lib/plural";
import type { ProjectStage } from "../model/project-stages";
import type { ScheduleWizardCatalogTask } from "./ScheduleWizardTasksStep";

export type ScheduleWizardDurationTask = ScheduleWizardCatalogTask & {
  defaultDurationBusinessDays: number;
};

export function ScheduleWizardDurationsStep({
  selectedStages,
  tasksByStageId,
  durationOf,
  hint,
  onDurationChange,
  onResetDuration,
}: {
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardDurationTask[]>;
  durationOf: (task: ScheduleWizardDurationTask) => number;
  hint?: string;
  onDurationChange: (tempId: string, value: number) => void;
  onResetDuration: (tempId: string) => void;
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
            "По умолчанию стоят сроки из настроек. Их можно поправить только для этого графика."}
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
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border/70 text-xs text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Задача</th>
                    <th className="px-3 py-2 font-medium">Отдел</th>
                    <th className="px-3 py-2 font-medium">Раб. дни</th>
                    <th className="px-3 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => {
                    const value = durationOf(task);
                    const changed = value !== task.defaultDurationBusinessDays;
                    return (
                      <tr
                        key={task.tempId}
                        className="border-b border-border/70 last:border-b-0"
                      >
                        <td className="px-3 py-2">{task.name}</td>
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
                              Вернуть шаблон
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              из настроек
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
