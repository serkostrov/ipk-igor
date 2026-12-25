import { useMemo, useState } from "react";
import { Check, ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { todayIsoDate } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useEntityConfig } from "@/entities/entity";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  SCHEDULE_TASK_TYPES,
  scheduleLinkRuleLabel,
  type ScheduleTaskType,
} from "../model/catalog";
import {
  formatStagePeriod,
  loadProjectContractStages,
} from "../model/contract-stages";
import {
  generateScheduleLinks,
  keepAcyclicScheduleLinks,
  scheduleLinkWouldCycle,
} from "../model/link-rules";
import { catalogRowsFromSettings } from "../model/parse-department-tasks";
import { blankScheduleSettings } from "../model/settings";
import { templateTaskKey } from "../model/template-catalog";
import type { ScheduleImportRow } from "../model/types";
import { generateProjectSchedule } from "../api/schedule-api";
import { fetchScheduleSettings } from "../api/schedule-settings-api";

type WizardStep = 1 | 2 | 3 | 4 | 5;

type CatalogTask = ScheduleImportRow & {
  tempId: string;
  defaultDurationBusinessDays: number;
  durationBusinessDays: number;
};

type WizardLink = {
  predecessorTempId: string;
  successorTempId: string;
  lagBusinessDays: number;
  source: "auto_rule" | "manual";
  ruleCode: string | null;
};

const STEPS: { id: WizardStep; title: string; hint: string }[] = [
  { id: 1, title: "Этапы", hint: "Из договора" },
  { id: 2, title: "Отделы", hint: "Кто участвует" },
  { id: 3, title: "Задачи", hint: "Состав и порядок" },
  { id: 4, title: "Длительности", hint: "Сроки по задачам" },
  { id: 5, title: "Связи", hint: "Последовательность" },
];

function moveItem<T>(items: T[], index: number, delta: number): T[] {
  const next = index + delta;
  if (next < 0 || next >= items.length) return items;
  const copy = [...items];
  const [row] = copy.splice(index, 1);
  if (row === undefined) return items;
  copy.splice(next, 0, row);
  return copy;
}

function taskLabel(task: CatalogTask): string {
  return `${task.departmentName} · ${task.name}`;
}

function scheduleErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string" &&
    error.message.trim()
  ) {
    return error.message;
  }
  return fallback;
}

export function ScheduleBuildWizard({
  projectEntityId,
  projectRecordId,
  onGenerated,
  onCancel,
}: {
  projectEntityId: string;
  projectRecordId: string;
  onGenerated: () => void;
  onCancel?: () => void;
}) {
  const { entities } = useEntityConfig();
  const settingsLoad = useAsyncValue(() => fetchScheduleSettings(), []);
  const stagesLoad = useAsyncValue(
    () => loadProjectContractStages(projectEntityId, projectRecordId, entities),
    [projectEntityId, projectRecordId, entities],
  );
  const settings =
    settingsLoad.status === "ready"
      ? settingsLoad.value
      : blankScheduleSettings();
  const contractStages = useMemo(
    () => (stagesLoad.status === "ready" ? stagesLoad.value.stages : []),
    [stagesLoad],
  );
  const stagesMessage =
    stagesLoad.status === "ready" ? stagesLoad.value.message : null;

  const catalog = useMemo(() => {
    const rows = catalogRowsFromSettings(settings);
    const counters = new Map<string, number>();
    return rows.map((row) => {
      const group = `${row.departmentCode}::${row.name}`;
      const index = counters.get(group) ?? 0;
      counters.set(group, index + 1);
      const duration = row.durationBusinessDays ?? 1;
      return {
        ...row,
        tempId: templateTaskKey(String(row.departmentCode), row.name, index),
        defaultDurationBusinessDays: duration,
        durationBusinessDays: duration,
      } satisfies CatalogTask;
    });
  }, [settings]);
  const catalogById = useMemo(
    () => new Map(catalog.map((task) => [task.tempId, task] as const)),
    [catalog],
  );

  const [step, setStep] = useState<WizardStep>(1);
  const [query, setQuery] = useState("");
  const [stageChoice, setStageChoice] = useState<string[] | null>(null);
  const [departmentCodes, setDepartmentCodes] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [taskStages, setTaskStages] = useState<Record<string, string>>({});
  const [durations, setDurations] = useState<Record<string, number>>({});
  const [links, setLinks] = useState<WizardLink[]>([]);
  const [predId, setPredId] = useState("");
  const [succId, setSuccId] = useState("");
  const [startDate, setStartDate] = useState(todayIsoDate());
  const [startDialogOpen, setStartDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedStageIds =
    stageChoice ?? contractStages.map((stage) => stage.id);
  const selectedStages = contractStages.filter((stage) =>
    selectedStageIds.includes(stage.id),
  );
  const stageNameById = useMemo(
    () => new Map(contractStages.map((stage) => [stage.id, stage.name])),
    [contractStages],
  );

  const departmentOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const task of catalog) {
      const code = String(task.departmentCode);
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return settings.departments
      .filter((dept) => (counts.get(dept.code) ?? 0) > 0)
      .map((dept) => ({
        code: dept.code,
        name: dept.name,
        taskCount: counts.get(dept.code) ?? 0,
      }));
  }, [catalog, settings.departments]);

  const visibleCatalog = useMemo(
    () =>
      catalog.filter((task) =>
        departmentCodes.includes(String(task.departmentCode)),
      ),
    [catalog, departmentCodes],
  );

  const selectedTasks: CatalogTask[] = [];
  for (const id of selectedIds) {
    const task = catalogById.get(id);
    if (task && departmentCodes.includes(String(task.departmentCode))) {
      selectedTasks.push(task);
    }
  }

  const groupedCatalog = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("ru");
    return SCHEDULE_TASK_TYPES.map((type) => ({
      type,
      tasks: visibleCatalog.filter((task) => {
        if (task.taskType !== type) return false;
        if (!needle) return true;
        return (
          task.name.toLocaleLowerCase("ru").includes(needle) ||
          task.departmentName.toLocaleLowerCase("ru").includes(needle) ||
          SCHEDULE_TASK_TYPE_LABELS[type]
            .toLocaleLowerCase("ru")
            .includes(needle)
        );
      }),
    })).filter((group) => group.tasks.length > 0);
  }, [visibleCatalog, query]);

  const defaultStageId = selectedStages[0]?.id ?? "";

  const stageOf = (tempId: string) => {
    const current = taskStages[tempId];
    if (current && selectedStageIds.includes(current)) return current;
    return defaultStageId;
  };

  const toggleTask = (tempId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) return prev.includes(tempId) ? prev : [...prev, tempId];
      return prev.filter((id) => id !== tempId);
    });
    if (checked && defaultStageId) {
      setTaskStages((prev) =>
        prev[tempId] ? prev : { ...prev, [tempId]: defaultStageId },
      );
    }
  };

  const toggleGroup = (tasks: CatalogTask[], checked: boolean) => {
    const ids = tasks.map((task) => task.tempId);
    setSelectedIds((prev) => {
      if (checked) {
        const next = [...prev];
        for (const id of ids) {
          if (!next.includes(id)) next.push(id);
        }
        return next;
      }
      return prev.filter((id) => !ids.includes(id));
    });
    if (checked && defaultStageId) {
      setTaskStages((prev) => {
        const next = { ...prev };
        for (const id of ids) {
          if (!next[id]) next[id] = defaultStageId;
        }
        return next;
      });
    }
  };

  const durationOf = (task: CatalogTask) =>
    durations[task.tempId] ?? task.defaultDurationBusinessDays;

  const rebuildLinks = () => {
    const generated = generateScheduleLinks(
      selectedTasks.map((task, index) => ({
        id: task.tempId,
        name: task.name,
        departmentId: String(task.departmentCode),
        taskType: task.taskType,
        documentType: task.documentType,
        rowOrder: index + 1,
      })),
      {
        rdToPdLagBusinessDays: settings.rdToPdLagBusinessDays,
        departments: settings.departments,
        stageTemplates: settings.stageTemplates,
        followRowOrder: true,
      },
    );
    setLinks(
      keepAcyclicScheduleLinks(generated).map((link) => ({
        predecessorTempId: link.predecessorId,
        successorTempId: link.successorId,
        lagBusinessDays: link.lagBusinessDays,
        source: "auto_rule",
        ruleCode: link.ruleCode,
      })),
    );
  };

  const goNext = () => {
    if (step === 1) {
      if (selectedStages.length === 0) {
        toast.error("Выберите хотя бы один этап договора");
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (departmentCodes.length === 0) {
        toast.error("Выберите хотя бы один отдел");
        return;
      }
      setSelectedIds((prev) =>
        prev.filter((id) => {
          const task = catalogById.get(id);
          return (
            task != null &&
            departmentCodes.includes(String(task.departmentCode))
          );
        }),
      );
      setStep(3);
      return;
    }
    if (step === 3) {
      if (selectedTasks.length === 0) {
        toast.error("Выберите хотя бы одну задачу");
        return;
      }
      if (selectedTasks.some((task) => !stageOf(task.tempId))) {
        toast.error("Укажите этап для каждой задачи");
        return;
      }
      setStep(4);
      return;
    }
    if (step === 4) {
      rebuildLinks();
      setStep(5);
    }
  };

  const addManualLink = () => {
    if (!predId || !succId || predId === succId) return;
    if (
      scheduleLinkWouldCycle(
        links.map((link) => ({
          predecessorId: link.predecessorTempId,
          successorId: link.successorTempId,
        })),
        predId,
        succId,
      )
    ) {
      toast.error("Эта связь образует цикл");
      return;
    }
    setLinks((prev) => {
      if (
        prev.some(
          (link) =>
            link.predecessorTempId === predId &&
            link.successorTempId === succId,
        )
      ) {
        return prev;
      }
      return [
        ...prev,
        {
          predecessorTempId: predId,
          successorTempId: succId,
          lagBusinessDays: 0,
          source: "manual",
          ruleCode: null,
        },
      ];
    });
    setPredId("");
    setSuccId("");
  };

  const generate = async () => {
    if (selectedTasks.length === 0 || selectedStages.length === 0) return;
    if (!startDate) {
      toast.error("Укажите дату начала проекта");
      return;
    }
    setBusy(true);
    try {
      const result = await generateProjectSchedule({
        projectEntityId,
        projectRecordId,
        startDate,
        stages: selectedStages.map((stage) => ({
          code: stage.id,
          name: stage.name,
          order: stage.order,
        })),
        rows: selectedTasks.map((task) => ({
          tempId: task.tempId,
          sourceLine: task.sourceLine,
          departmentCode: task.departmentCode,
          departmentName: task.departmentName,
          name: task.name,
          taskType: task.taskType,
          documentType: task.documentType,
          kitCode: task.kitCode,
          sectionCodes: task.sectionCodes,
          stageCode: stageOf(task.tempId),
          durationBusinessDays: durationOf(task),
          isMilestone: task.isMilestone,
          confidence: task.confidence,
        })),
        links: links.map((link) => ({
          predecessorTempId: link.predecessorTempId,
          successorTempId: link.successorTempId,
          dependencyType: "finish_to_start",
          lagBusinessDays: link.lagBusinessDays,
          source: link.source,
          ruleCode: link.ruleCode,
        })),
      });
      toast.success(
        `График создан: ${result.created} задач, ${result.linksCreated} связей`,
      );
      setStartDialogOpen(false);
      onGenerated();
    } catch (error) {
      console.error(error);
      toast.error(
        scheduleErrorMessage(error, "Не удалось сгенерировать график"),
      );
    } finally {
      setBusy(false);
    }
  };

  const stagesReady = stagesLoad.status === "ready";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-2 overflow-x-auto border-b border-border px-5 py-4">
        {STEPS.map((item) => {
          const done = step > item.id;
          const active = step === item.id;
          return (
            <div
              key={item.id}
              className={cn(
                "flex min-w-36 flex-1 items-center gap-3 rounded-lg border px-3 py-2",
                active
                  ? "border-primary/40 bg-primary/5"
                  : "border-border bg-muted/20",
              )}
            >
              <span
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  done || active
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {done ? <Check className="size-3.5" /> : item.id}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">
                  {item.title}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {item.hint}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden px-5 py-4">
        {step === 1 ? (
          <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border">
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <div className="text-sm font-medium">Этапы проекта</div>
                <p className="text-xs text-muted-foreground">
                  Этапы берутся из договора на вкладке проекта. В график попадут
                  только отмеченные.
                </p>
              </div>
              {contractStages.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setStageChoice(
                      selectedStageIds.length === contractStages.length
                        ? []
                        : contractStages.map((stage) => stage.id),
                    )
                  }
                >
                  {selectedStageIds.length === contractStages.length
                    ? "Снять все"
                    : "Выбрать все"}
                </Button>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              {!stagesReady ? (
                <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                  Загружаем этапы договора…
                </p>
              ) : stagesMessage ? (
                <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                  {stagesMessage}
                </p>
              ) : (
                <div className="space-y-2">
                  {contractStages.map((stage) => {
                    const checked = selectedStageIds.includes(stage.id);
                    const period = formatStagePeriod(
                      stage.startDate,
                      stage.endDate,
                    );
                    return (
                      <label
                        key={stage.id}
                        className={cn(
                          "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5",
                          checked
                            ? "border-primary/30 bg-primary/5"
                            : "border-border hover:bg-muted/30",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="mt-1 size-3.5 accent-primary"
                          checked={checked}
                          onChange={(event) => {
                            const next = event.target.checked
                              ? [...selectedStageIds, stage.id]
                              : selectedStageIds.filter(
                                  (id) => id !== stage.id,
                                );
                            setStageChoice(
                              contractStages
                                .map((item) => item.id)
                                .filter((id) => next.includes(id)),
                            );
                          }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">
                            {stage.order}. {stage.name}
                          </span>
                          {period ? (
                            <span className="text-xs text-muted-foreground">
                              {period}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        ) : null}

        {step === 2 ? (
          <section className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border">
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <div className="text-sm font-medium">Отделы</div>
                <p className="text-xs text-muted-foreground">
                  Отметьте отделы, которые участвуют в проекте. Задачи остальных
                  отделов в график не попадут.
                </p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() =>
                  setDepartmentCodes(
                    departmentCodes.length === departmentOptions.length
                      ? []
                      : departmentOptions.map((dept) => dept.code),
                  )
                }
              >
                {departmentCodes.length === departmentOptions.length
                  ? "Снять все"
                  : "Выбрать все"}
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              <div className="grid gap-2 sm:grid-cols-2">
                {departmentOptions.map((dept) => {
                  const checked = departmentCodes.includes(dept.code);
                  return (
                    <label
                      key={dept.code}
                      className={cn(
                        "flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5",
                        checked
                          ? "border-primary/30 bg-primary/5"
                          : "border-border hover:bg-muted/30",
                      )}
                    >
                      <input
                        type="checkbox"
                        className="size-3.5 accent-primary"
                        checked={checked}
                        onChange={(event) => {
                          setDepartmentCodes((prev) =>
                            event.target.checked
                              ? [...prev, dept.code]
                              : prev.filter((code) => code !== dept.code),
                          );
                        }}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">
                          {dept.name}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          Задач в шаблоне: {dept.taskCount}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          </section>
        ) : null}

        {step === 3 ? (
          <div className="grid h-full min-h-0 gap-3 lg:grid-cols-[minmax(0,0.95fr)_minmax(0,1.05fr)]">
            <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
              <div className="border-b border-border p-3">
                <div className="text-sm font-medium">
                  Задачи выбранных отделов
                </div>
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Найти задачу, отдел или тип"
                  className="mt-2 h-8"
                />
              </div>
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
                {groupedCatalog.map(({ type, tasks }) => {
                  const selectedCount = tasks.filter((task) =>
                    selectedIds.includes(task.tempId),
                  ).length;
                  const allSelected = selectedCount === tasks.length;
                  return (
                    <div
                      key={type}
                      className="overflow-hidden rounded-lg border border-border"
                    >
                      <div className="flex items-center justify-between gap-2 bg-muted/40 px-3 py-2">
                        <div>
                          <div className="text-sm font-medium">
                            {
                              SCHEDULE_TASK_TYPE_LABELS[
                                type as ScheduleTaskType
                              ]
                            }
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {selectedCount} из {tasks.length}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => toggleGroup(tasks, !allSelected)}
                        >
                          {allSelected ? "Снять все" : "Выбрать все"}
                        </Button>
                      </div>
                      <div className="divide-y divide-border/70">
                        {tasks.map((task) => {
                          const checked = selectedIds.includes(task.tempId);
                          return (
                            <label
                              key={task.tempId}
                              className={cn(
                                "flex cursor-pointer items-start gap-2 px-3 py-2 text-sm hover:bg-muted/30",
                                checked && "bg-primary/5",
                              )}
                            >
                              <input
                                type="checkbox"
                                className="mt-0.5 size-3.5 accent-primary"
                                checked={checked}
                                onChange={(event) =>
                                  toggleTask(task.tempId, event.target.checked)
                                }
                              />
                              <span className="min-w-0">
                                <span className="block">{task.name}</span>
                                <span className="text-xs text-muted-foreground">
                                  {task.departmentName}
                                </span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-border">
              <div className="border-b border-border px-3 py-3">
                <div className="text-sm font-medium">Порядок и этап</div>
                <div className="text-xs text-muted-foreground">
                  Выбрано задач: {selectedTasks.length}
                </div>
              </div>
              <div className="min-h-0 flex-1 space-y-1.5 overflow-auto p-3">
                {selectedTasks.length === 0 ? (
                  <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                    Отметьте задачи слева, задайте этап и расставьте порядок.
                  </p>
                ) : (
                  selectedTasks.map((task, index) => (
                    <div
                      key={task.tempId}
                      className="rounded-lg border border-border bg-card px-2 py-2"
                    >
                      <div className="flex items-start gap-2">
                        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-xs text-muted-foreground">
                          {index + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm leading-5">{task.name}</div>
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
                          onClick={() =>
                            setSelectedIds((prev) => moveItem(prev, index, -1))
                          }
                        >
                          <ChevronUp />
                        </Button>
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="outline"
                          disabled={index === selectedTasks.length - 1}
                          aria-label="Ниже"
                          onClick={() =>
                            setSelectedIds((prev) => moveItem(prev, index, 1))
                          }
                        >
                          <ChevronDown />
                        </Button>
                      </div>
                      <div className="mt-2 pl-8">
                        <Select
                          value={stageOf(task.tempId)}
                          onValueChange={(value) => {
                            if (!value) return;
                            setTaskStages((prev) => ({
                              ...prev,
                              [task.tempId]: value,
                            }));
                          }}
                        >
                          <SelectTrigger className="h-8 w-full min-w-0">
                            <span className="min-w-0 flex-1 truncate text-left">
                              {stageNameById.get(stageOf(task.tempId)) ??
                                "Этап"}
                            </span>
                          </SelectTrigger>
                          <SelectContent>
                            {selectedStages.map((stage) => (
                              <SelectItem
                                key={stage.id}
                                value={stage.id}
                                label={stage.name}
                              >
                                {stage.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        ) : null}

        {step === 4 ? (
          <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-border">
            <div className="border-b border-border px-4 py-3">
              <div className="text-sm font-medium">Длительность задач</div>
              <p className="text-xs text-muted-foreground">
                По умолчанию стоят сроки из настроек. Их можно поправить только
                для этого графика.
              </p>
            </div>
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="w-full min-w-[720px] border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-muted/80 backdrop-blur">
                  <tr className="border-b border-border text-xs text-muted-foreground">
                    <th className="px-4 py-2 font-medium">Этап</th>
                    <th className="px-3 py-2 font-medium">Задача</th>
                    <th className="px-3 py-2 font-medium">Отдел</th>
                    <th className="px-3 py-2 font-medium">Раб. дни</th>
                    <th className="px-3 py-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {selectedTasks.map((task) => {
                    const value = durationOf(task);
                    const changed = value !== task.defaultDurationBusinessDays;
                    return (
                      <tr
                        key={task.tempId}
                        className="border-b border-border/70"
                      >
                        <td className="px-4 py-2 text-muted-foreground">
                          {stageNameById.get(stageOf(task.tempId)) ?? "—"}
                        </td>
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
                            onChange={(e) =>
                              setDurations((prev) => ({
                                ...prev,
                                [task.tempId]: Math.max(
                                  1,
                                  Math.floor(Number(e.target.value) || 1),
                                ),
                              }))
                            }
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          {changed ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() =>
                                setDurations((prev) => {
                                  const next = { ...prev };
                                  delete next[task.tempId];
                                  return next;
                                })
                              }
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
            </div>
          </div>
        ) : null}

        {step === 5 ? (
          <div className="flex h-full min-h-0 flex-col gap-3">
            <div className="rounded-xl border border-border bg-muted/20 p-3">
              <div className="mb-2 text-sm font-medium">Связи шаблона</div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    Предшественник
                  </span>
                  <Select
                    value={predId}
                    onValueChange={(value) => setPredId(value ?? "")}
                  >
                    <SelectTrigger className="h-8 w-64">
                      <SelectValue placeholder="Задача" />
                    </SelectTrigger>
                    <SelectContent>
                      {selectedTasks.map((task) => (
                        <SelectItem key={task.tempId} value={task.tempId}>
                          {taskLabel(task)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <span className="text-xs text-muted-foreground">
                    Последователь
                  </span>
                  <Select
                    value={succId}
                    onValueChange={(value) => setSuccId(value ?? "")}
                  >
                    <SelectTrigger className="h-8 w-64">
                      <SelectValue placeholder="Задача" />
                    </SelectTrigger>
                    <SelectContent>
                      {selectedTasks.map((task) => (
                        <SelectItem key={task.tempId} value={task.tempId}>
                          {taskLabel(task)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!predId || !succId}
                  onClick={addManualLink}
                >
                  Добавить связь
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={rebuildLinks}
                >
                  Вернуть шаблон
                </Button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border">
              {links.length === 0 ? (
                <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                  Для выбранных задач шаблон не построил связи. Можно добавить
                  их вручную.
                </p>
              ) : (
                <ul className="divide-y divide-border">
                  {links.map((link, index) => {
                    const pred = catalogById.get(link.predecessorTempId);
                    const succ = catalogById.get(link.successorTempId);
                    return (
                      <li
                        key={`${link.predecessorTempId}-${link.successorTempId}-${index}`}
                        className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block">
                            {pred ? taskLabel(pred) : link.predecessorTempId}
                          </span>
                          <span className="text-muted-foreground">
                            → {succ ? taskLabel(succ) : link.successorTempId}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">
                            {link.source === "manual"
                              ? "вручную"
                              : scheduleLinkRuleLabel(link.ruleCode)}
                          </span>
                        </span>
                        <label className="flex items-center gap-1 text-xs text-muted-foreground">
                          Лаг
                          <Input
                            type="number"
                            className="h-8 w-20"
                            value={link.lagBusinessDays}
                            aria-label="Лаг, рабочие дни"
                            onChange={(e) =>
                              setLinks((prev) =>
                                prev.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? {
                                        ...item,
                                        lagBusinessDays: Math.trunc(
                                          Number(e.target.value) || 0,
                                        ),
                                      }
                                    : item,
                                ),
                              )
                            }
                          />
                        </label>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setLinks((prev) =>
                              prev.filter(
                                (_, itemIndex) => itemIndex !== index,
                              ),
                            )
                          }
                        >
                          Убрать
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </div>

      <Dialog
        open={startDialogOpen}
        onOpenChange={(open) => {
          if (busy) return;
          setStartDialogOpen(open);
        }}
      >
        <DialogContent forceOverlay className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Начало проекта</DialogTitle>
            <DialogDescription>
              От этой даты будут рассчитаны сроки задач графика.
            </DialogDescription>
          </DialogHeader>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="text-muted-foreground">Дата начала</span>
            <DatePicker
              value={startDate}
              aria-label="Дата начала"
              onChange={setStartDate}
            />
          </label>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setStartDialogOpen(false)}
            >
              Отмена
            </Button>
            <Button
              type="button"
              disabled={busy || !startDate}
              onClick={() => void generate()}
            >
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Сгенерировать график
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
        <div className="text-xs text-muted-foreground">
          Этапов: {selectedStages.length} · отделов: {departmentCodes.length} ·
          задач: {selectedTasks.length}
          {step === 5 ? ` · связей: ${links.length}` : ""}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {onCancel ? (
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              disabled={busy}
            >
              Отмена
            </Button>
          ) : null}
          {step > 1 ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setStep((prev) => (prev - 1) as WizardStep)}
            >
              Назад
            </Button>
          ) : null}
          {step < 5 ? (
            <Button
              type="button"
              onClick={goNext}
              disabled={busy || (step === 1 && !stagesReady)}
            >
              Далее
            </Button>
          ) : (
            <Button
              type="button"
              onClick={() => setStartDialogOpen(true)}
              disabled={busy}
            >
              Сгенерировать график
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
