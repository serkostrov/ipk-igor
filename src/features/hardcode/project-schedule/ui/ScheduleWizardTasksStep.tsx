import { ChevronDown, ChevronUp, X } from "lucide-react";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  type ScheduleTaskType,
} from "../model/catalog";
import type { ProjectStage } from "../model/project-stages";
import type { ScheduleWizardTaskChange } from "../model/wizard-edit-diff";
import { ScheduleEditMark } from "./ScheduleEditMark";
import { scheduleEditMarkClass } from "./schedule-edit-mark";

export type ScheduleWizardCatalogTask = {
  tempId: string;
  name: string;
  departmentName: string;
  taskType: ScheduleTaskType;
};

type CatalogGroup = {
  type: ScheduleTaskType;
  tasks: ScheduleWizardCatalogTask[];
};

export function ScheduleWizardTasksStep({
  query,
  onQueryChange,
  groupedCatalog,
  selectedStages,
  activeStageId,
  onActiveStageChange,
  tasksByStageId,
  stageIdByTaskId,
  onToggleTask,
  onToggleGroup,
  onMoveTask,
  onRemoveTask,
  taskChangeOf,
  tasksReordered = false,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  groupedCatalog: CatalogGroup[];
  selectedStages: ProjectStage[];
  activeStageId: string;
  onActiveStageChange: (stageId: string) => void;
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  stageIdByTaskId: Map<string, string>;
  onToggleTask: (tempId: string, checked: boolean) => void;
  onToggleGroup: (tasks: ScheduleWizardCatalogTask[], checked: boolean) => void;
  onMoveTask: (tempId: string, delta: number) => void;
  onRemoveTask: (tempId: string) => void;
  taskChangeOf?: (tempId: string) => ScheduleWizardTaskChange | null;
  tasksReordered?: boolean;
}) {
  const stageNameById = new Map(
    selectedStages.map((stage) => [stage.id, stage.name] as const),
  );
  const activeStage = selectedStages.find(
    (stage) => stage.id === activeStageId,
  );
  const activeCount = tasksByStageId.get(activeStageId)?.length ?? 0;
  const totalCount = [...tasksByStageId.values()].reduce(
    (sum, tasks) => sum + tasks.length,
    0,
  );

  return (
    <div className="grid h-full min-h-0 gap-3 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
      <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
        <div className="border-b border-border p-3">
          <div className="text-sm font-medium">Задачи выбранных отделов</div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {activeStage
              ? `Отметьте задачи — они попадут в этап «${activeStage.name}».`
              : "Сначала выберите этап справа."}
          </p>
          <Input
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder="Найти задачу, отдел или тип"
            className="mt-2 h-8"
          />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          {groupedCatalog.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">
              Для выбранных отделов нет задач по этому поиску.
            </p>
          ) : (
            groupedCatalog.map(({ type, tasks }) => {
              const inActiveCount = tasks.filter(
                (task) => stageIdByTaskId.get(task.tempId) === activeStageId,
              ).length;
              const allInActive = inActiveCount === tasks.length;
              return (
                <div
                  key={type}
                  className="overflow-hidden rounded-lg border border-border"
                >
                  <div className="flex items-center justify-between gap-2 bg-muted/40 px-3 py-2">
                    <div>
                      <div className="text-sm font-medium">
                        {SCHEDULE_TASK_TYPE_LABELS[type]}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {inActiveCount} из {tasks.length} в выбранном этапе
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!activeStageId}
                      onClick={() => onToggleGroup(tasks, !allInActive)}
                    >
                      {allInActive ? "Снять все" : "Выбрать все"}
                    </Button>
                  </div>
                  <div className="divide-y divide-border/70">
                    {tasks.map((task) => {
                      const assignedStageId = stageIdByTaskId.get(task.tempId);
                      const inActive = assignedStageId === activeStageId;
                      const otherStageName =
                        assignedStageId && !inActive
                          ? stageNameById.get(assignedStageId)
                          : null;
                      const change = taskChangeOf?.(task.tempId) ?? null;
                      return (
                        <label
                          key={task.tempId}
                          className={cn(
                            "flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-muted/30",
                            inActive && !change && "bg-primary/5",
                            change && scheduleEditMarkClass(change),
                          )}
                        >
                          <input
                            type="checkbox"
                            className="mt-0.5 size-3.5 accent-primary"
                            checked={inActive}
                            disabled={!activeStageId}
                            onChange={(event) =>
                              onToggleTask(task.tempId, event.target.checked)
                            }
                          />
                          <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-2">
                              <span className="block">{task.name}</span>
                              <ScheduleEditMark kind={change} />
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {task.departmentName}
                              {otherStageName
                                ? ` · сейчас в «${otherStageName}»`
                                : ""}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
        <div className="border-b border-border px-3 py-3">
          <div className="text-sm font-medium">Этапы графика</div>
          <div className="text-xs text-muted-foreground">
            Выберите ячейку этапа и отметьте задачи слева. В выбранном этапе:{" "}
            {activeCount} · всего: {totalCount}
            {tasksReordered ? (
              <span className="text-amber-800 dark:text-amber-200">
                {" "}
                · порядок изменён
              </span>
            ) : null}
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
          {selectedStages.map((stage) => {
            const tasks = tasksByStageId.get(stage.id) ?? [];
            const active = stage.id === activeStageId;
            return (
              <div
                key={stage.id}
                className={cn(
                  "overflow-hidden rounded-lg border",
                  active
                    ? "border-primary/40 bg-primary/5"
                    : "border-border bg-card",
                )}
              >
                <button
                  type="button"
                  aria-pressed={active}
                  onClick={() => onActiveStageChange(stage.id)}
                  className={cn(
                    "flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left",
                    active ? "bg-primary/5" : "hover:bg-muted/40",
                  )}
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">
                      {stage.order}. {stage.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {active
                        ? "Сюда попадут отмеченные задачи"
                        : "Нажмите, чтобы наполнить этот этап"}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 rounded-md px-2 py-0.5 text-xs",
                      active
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {tasks.length}
                  </span>
                </button>
                {tasks.length === 0 ? (
                  <p className="border-t border-border/70 px-3 py-3 text-xs text-muted-foreground">
                    Пока пусто
                  </p>
                ) : (
                  <div className="divide-y divide-border/70 border-t border-border/70">
                    {tasks.map((task, index) => {
                      const change = taskChangeOf?.(task.tempId) ?? null;
                      return (
                        <div
                          key={task.tempId}
                          className={cn(
                            "flex items-start gap-2 px-2 py-2",
                            change && scheduleEditMarkClass(change),
                          )}
                        >
                          <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
                            {index + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="text-sm leading-5">
                                {task.name}
                              </div>
                              <ScheduleEditMark kind={change} />
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {task.departmentName}
                            </div>
                          </div>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="outline"
                            disabled={index === 0}
                            aria-label="Выше"
                            onClick={() => onMoveTask(task.tempId, -1)}
                          >
                            <ChevronUp />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="outline"
                            disabled={index === tasks.length - 1}
                            aria-label="Ниже"
                            onClick={() => onMoveTask(task.tempId, 1)}
                          >
                            <ChevronDown />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label="Убрать из этапа"
                            onClick={() => onRemoveTask(task.tempId)}
                          >
                            <X />
                          </Button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
