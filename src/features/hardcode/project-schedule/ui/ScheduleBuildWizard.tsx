import { useMemo, useState } from "react";
import { Check, Loader2 } from "lucide-react";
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
import { Loader } from "@/shared/ui/loader";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useEntityConfig } from "@/entities/entity";
import {
  SCHEDULE_TASK_TYPE_LABELS,
  SCHEDULE_TASK_TYPES,
} from "../model/catalog";
import { formatStagePeriod, loadProjectStages } from "../model/project-stages";
import {
  generateScheduleLinks,
  keepAcyclicScheduleLinks,
  scheduleLinkWouldCycle,
} from "../model/link-rules";
import { catalogRowsFromSettings } from "../model/parse-department-tasks";
import { blankScheduleSettings } from "../model/settings";
import { templateTaskKey } from "../model/template-catalog";
import type { ScheduleImportRow } from "../model/types";
import {
  buildScheduleWizardPrefill,
  type ScheduleWizardPrefill,
} from "../model/wizard-prefill";
import {
  FINISH_TO_START_DEPENDENCY_TYPE,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import {
  fetchProjectScheduleSliceData,
  generateProjectSchedule,
} from "../api/schedule-api";
import { fetchScheduleSettings } from "../api/schedule-settings-api";
import { ScheduleWizardDurationsStep } from "./ScheduleWizardDurationsStep";
import {
  ScheduleWizardLinksStep,
  type ScheduleWizardLink,
} from "./ScheduleWizardLinksStep";
import {
  ScheduleWizardTasksStep,
  type ScheduleWizardCatalogTask,
} from "./ScheduleWizardTasksStep";

export type ScheduleBuildWizardMode = "create" | "edit";

type WizardStep = 1 | 2 | 3 | 4 | 5;

type CatalogTask = ScheduleImportRow & {
  tempId: string;
  defaultDurationBusinessDays: number;
  durationBusinessDays: number;
};

type WizardLink = ScheduleWizardLink;

const STEPS: { id: WizardStep; title: string; hint: string }[] = [
  { id: 1, title: "Этапы", hint: "Из проекта" },
  { id: 2, title: "Отделы", hint: "Кто участвует" },
  { id: 3, title: "Задачи", hint: "Состав и порядок" },
  { id: 4, title: "Длительности", hint: "Сроки по задачам" },
  { id: 5, title: "Связи", hint: "Последовательность" },
];

function orderTasksByStages(
  selectedIds: string[],
  stages: { id: string }[],
  taskStages: Record<string, string>,
): string[] {
  const buckets = new Map(stages.map((stage) => [stage.id, [] as string[]]));
  const leftover: string[] = [];
  for (const id of selectedIds) {
    const stageId = taskStages[id];
    const bucket = stageId ? buckets.get(stageId) : undefined;
    if (bucket) bucket.push(id);
    else leftover.push(id);
  }
  return [
    ...stages.flatMap((stage) => buckets.get(stage.id) ?? []),
    ...leftover,
  ];
}

function catalogFromSettings(
  settings: ReturnType<typeof blankScheduleSettings>,
): CatalogTask[] {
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
    };
  });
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
  mode = "create",
  onGenerated,
  onCancel,
}: {
  projectEntityId: string;
  projectRecordId: string;
  mode?: ScheduleBuildWizardMode;
  onGenerated: () => void;
  onCancel?: () => void;
}) {
  if (mode === "edit") {
    return (
      <ScheduleBuildWizardEditLoader
        projectEntityId={projectEntityId}
        projectRecordId={projectRecordId}
        onGenerated={onGenerated}
        onCancel={onCancel}
      />
    );
  }
  return (
    <ScheduleBuildWizardForm
      projectEntityId={projectEntityId}
      projectRecordId={projectRecordId}
      mode="create"
      seed={null}
      onGenerated={onGenerated}
      onCancel={onCancel}
    />
  );
}

function ScheduleBuildWizardEditLoader({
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
    () => loadProjectStages(projectEntityId, projectRecordId, entities),
    [projectEntityId, projectRecordId, entities],
  );
  const sliceLoad = useAsyncValue(
    () => fetchProjectScheduleSliceData({ projectEntityId, projectRecordId }),
    [projectEntityId, projectRecordId],
  );

  if (
    settingsLoad.status === "error" ||
    stagesLoad.status === "error" ||
    sliceLoad.status === "error"
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10 text-center text-sm text-muted-foreground">
        Не удалось загрузить текущий график. Закройте окно и попробуйте ещё раз.
      </div>
    );
  }

  if (
    settingsLoad.status !== "ready" ||
    stagesLoad.status !== "ready" ||
    sliceLoad.status !== "ready"
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10">
        <Loader block label="Загружаем текущий график…" />
      </div>
    );
  }

  const seed = buildScheduleWizardPrefill({
    slice: sliceLoad.value,
    catalog: catalogFromSettings(settingsLoad.value),
    projectStages: stagesLoad.value.stages,
    settings: settingsLoad.value,
  });

  return (
    <ScheduleBuildWizardForm
      projectEntityId={projectEntityId}
      projectRecordId={projectRecordId}
      mode="edit"
      seed={seed}
      onGenerated={onGenerated}
      onCancel={onCancel}
    />
  );
}

function ScheduleBuildWizardForm({
  projectEntityId,
  projectRecordId,
  mode,
  seed,
  onGenerated,
  onCancel,
}: {
  projectEntityId: string;
  projectRecordId: string;
  mode: ScheduleBuildWizardMode;
  seed: ScheduleWizardPrefill | null;
  onGenerated: () => void;
  onCancel?: () => void;
}) {
  const editing = mode === "edit";
  const { entities } = useEntityConfig();
  const settingsLoad = useAsyncValue(() => fetchScheduleSettings(), []);
  const stagesLoad = useAsyncValue(
    () => loadProjectStages(projectEntityId, projectRecordId, entities),
    [projectEntityId, projectRecordId, entities],
  );
  const settings =
    settingsLoad.status === "ready"
      ? settingsLoad.value
      : blankScheduleSettings();
  const projectStages = useMemo(
    () => (stagesLoad.status === "ready" ? stagesLoad.value.stages : []),
    [stagesLoad],
  );
  const stagesMessage =
    stagesLoad.status === "ready" ? stagesLoad.value.message : null;

  const templateCatalog = useMemo(
    () => catalogFromSettings(settings),
    [settings],
  );
  const [extraTasks] = useState<CatalogTask[]>(() => seed?.extraTasks ?? []);
  const catalog = useMemo(
    () =>
      extraTasks.length === 0
        ? templateCatalog
        : [...templateCatalog, ...extraTasks],
    [templateCatalog, extraTasks],
  );
  const catalogById = useMemo(
    () => new Map(catalog.map((task) => [task.tempId, task] as const)),
    [catalog],
  );

  const [step, setStep] = useState<WizardStep>(1);
  const [query, setQuery] = useState("");
  const [stageChoice, setStageChoice] = useState<string[] | null>(() =>
    seed && seed.stageIds.length > 0 ? seed.stageIds : null,
  );
  const [departmentCodes, setDepartmentCodes] = useState<string[]>(
    () => seed?.departmentCodes ?? [],
  );
  const [selectedIds, setSelectedIds] = useState<string[]>(
    () => seed?.selectedIds ?? [],
  );
  const [taskStages, setTaskStages] = useState<Record<string, string>>(
    () => seed?.taskStages ?? {},
  );
  const [activeStageId, setActiveStageId] = useState("");
  const [durations, setDurations] = useState<Record<string, number>>(
    () => seed?.durations ?? {},
  );
  const [links, setLinks] = useState<WizardLink[]>(() => seed?.links ?? []);
  const [predId, setPredId] = useState("");
  const [succId, setSuccId] = useState("");
  const [linkType, setLinkType] = useState<WorkItemDependencyType>(
    FINISH_TO_START_DEPENDENCY_TYPE,
  );
  const [startDate, setStartDate] = useState(
    () => seed?.startDate ?? todayIsoDate(),
  );
  const [startDialogOpen, setStartDialogOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedStageIds =
    stageChoice ?? projectStages.map((stage) => stage.id);
  const selectedStages = projectStages.filter((stage) =>
    selectedStageIds.includes(stage.id),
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

  const resolvedActiveStageId = selectedStageIds.includes(activeStageId)
    ? activeStageId
    : (selectedStageIds[0] ?? "");

  const stageOf = (tempId: string) => {
    const current = taskStages[tempId];
    if (current && selectedStageIds.includes(current)) return current;
    return selectedStageIds[0] ?? "";
  };

  const orderedSelectedIds = orderTasksByStages(
    selectedIds,
    selectedStages,
    Object.fromEntries(selectedIds.map((id) => [id, stageOf(id)] as const)),
  );

  const selectedTasks: CatalogTask[] = [];
  for (const id of orderedSelectedIds) {
    const task = catalogById.get(id);
    if (task && departmentCodes.includes(String(task.departmentCode))) {
      selectedTasks.push(task);
    }
  }

  const tasksByStageId = new Map<string, CatalogTask[]>();
  for (const stage of selectedStages) tasksByStageId.set(stage.id, []);
  const stageIdByTaskId = new Map<string, string>();
  for (const task of selectedTasks) {
    const stageId = stageOf(task.tempId);
    stageIdByTaskId.set(task.tempId, stageId);
    tasksByStageId.get(stageId)?.push(task);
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

  const assignTasksToStage = (tempIds: string[], stageId: string) => {
    if (!stageId || tempIds.length === 0) return;
    setTaskStages((prev) => {
      const next = { ...prev };
      for (const id of tempIds) next[id] = stageId;
      return next;
    });
    setSelectedIds((prev) => {
      const next = [...prev];
      for (const id of tempIds) {
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  };

  const removeTasks = (tempIds: string[]) => {
    if (tempIds.length === 0) return;
    const drop = new Set(tempIds);
    setSelectedIds((prev) => prev.filter((id) => !drop.has(id)));
    setTaskStages((prev) => {
      const next = { ...prev };
      for (const id of tempIds) delete next[id];
      return next;
    });
  };

  const pruneTasksToStages = (stageIds: string[]) => {
    setSelectedIds((prev) =>
      prev.filter((id) => stageIds.includes(taskStages[id] ?? "")),
    );
    setTaskStages((prev) => {
      const next: Record<string, string> = {};
      for (const [id, stageId] of Object.entries(prev)) {
        if (stageIds.includes(stageId)) next[id] = stageId;
      }
      return next;
    });
  };

  const toggleTask = (tempId: string, checked: boolean) => {
    if (checked) {
      assignTasksToStage([tempId], resolvedActiveStageId);
      return;
    }
    if (stageOf(tempId) === resolvedActiveStageId) removeTasks([tempId]);
  };

  const toggleGroup = (
    tasks: ScheduleWizardCatalogTask[],
    checked: boolean,
  ) => {
    const ids = tasks.map((task) => task.tempId);
    if (checked) {
      assignTasksToStage(ids, resolvedActiveStageId);
      return;
    }
    removeTasks(ids.filter((id) => stageOf(id) === resolvedActiveStageId));
  };

  const moveTaskInStage = (tempId: string, delta: number) => {
    const stageId = stageOf(tempId);
    const stageTaskIds = orderedSelectedIds.filter(
      (id) => stageOf(id) === stageId,
    );
    const index = stageTaskIds.indexOf(tempId);
    const nextIndex = index + delta;
    if (index < 0 || nextIndex < 0 || nextIndex >= stageTaskIds.length) return;
    const reordered = [...stageTaskIds];
    const [row] = reordered.splice(index, 1);
    if (row === undefined) return;
    reordered.splice(nextIndex, 0, row);
    setSelectedIds(
      selectedStages.flatMap((stage) =>
        stage.id === stageId
          ? reordered
          : orderedSelectedIds.filter((id) => stageOf(id) === stage.id),
      ),
    );
  };

  const durationOf = (task: {
    tempId: string;
    defaultDurationBusinessDays: number;
  }) => durations[task.tempId] ?? task.defaultDurationBusinessDays;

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
        dependencyType: FINISH_TO_START_DEPENDENCY_TYPE,
        lagBusinessDays: link.lagBusinessDays,
        source: "auto_rule",
        ruleCode: link.ruleCode,
      })),
    );
  };

  const goNext = () => {
    if (step === 1) {
      if (selectedStages.length === 0) {
        toast.error("Выберите хотя бы один этап проекта");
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
      setActiveStageId(selectedStages[0]?.id ?? "");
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
      if (editing) {
        const keep = new Set(selectedTasks.map((task) => task.tempId));
        setLinks((prev) =>
          prev.filter(
            (link) =>
              keep.has(link.predecessorTempId) &&
              keep.has(link.successorTempId),
          ),
        );
      } else {
        rebuildLinks();
      }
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
          dependencyType: linkType,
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
          dependencyType: link.dependencyType,
          lagBusinessDays: link.lagBusinessDays,
          source: link.source,
          ruleCode: link.ruleCode,
        })),
      });
      toast.success(
        editing
          ? `График обновлён: ${result.created} задач, ${result.linksCreated} связей`
          : `График создан: ${result.created} задач, ${result.linksCreated} связей`,
      );
      setStartDialogOpen(false);
      onGenerated();
    } catch (error) {
      console.error(error);
      toast.error(
        scheduleErrorMessage(
          error,
          editing
            ? "Не удалось сохранить график"
            : "Не удалось сгенерировать график",
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const stagesReady = stagesLoad.status === "ready";
  const saveLabel = editing ? "Сохранить график" : "Сгенерировать график";

  if (
    editing &&
    (settingsLoad.status === "error" || stagesLoad.status === "error")
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10 text-center text-sm text-muted-foreground">
        Не удалось загрузить текущий график. Закройте окно и попробуйте ещё раз.
      </div>
    );
  }

  if (
    editing &&
    (settingsLoad.status !== "ready" || stagesLoad.status !== "ready")
  ) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-10">
        <Loader block label="Загружаем текущий график…" />
      </div>
    );
  }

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
                  {editing
                    ? "Этапы текущего графика уже отмечены. В новый расчёт попадут только выбранные."
                    : "Этапы берутся с вкладки проекта. В график попадут только отмеченные."}
                </p>
              </div>
              {projectStages.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const next =
                      selectedStageIds.length === projectStages.length
                        ? []
                        : projectStages.map((stage) => stage.id);
                    setStageChoice(next);
                    pruneTasksToStages(next);
                  }}
                >
                  {selectedStageIds.length === projectStages.length
                    ? "Снять все"
                    : "Выбрать все"}
                </Button>
              ) : null}
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-3">
              {!stagesReady ? (
                <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                  Загружаем этапы проекта…
                </p>
              ) : stagesMessage ? (
                <p className="px-2 py-10 text-center text-sm text-muted-foreground">
                  {stagesMessage}
                </p>
              ) : (
                <div className="space-y-2">
                  {projectStages.map((stage) => {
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
                            const ordered = projectStages
                              .map((item) => item.id)
                              .filter((id) => next.includes(id));
                            setStageChoice(ordered);
                            pruneTasksToStages(ordered);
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
                  {editing
                    ? "Отделы текущего графика уже отмечены. Задачи снятых отделов в расчёт не попадут."
                    : "Отметьте отделы, которые участвуют в проекте. Задачи остальных отделов в график не попадут."}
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
          <ScheduleWizardTasksStep
            query={query}
            onQueryChange={setQuery}
            groupedCatalog={groupedCatalog}
            selectedStages={selectedStages}
            activeStageId={resolvedActiveStageId}
            onActiveStageChange={setActiveStageId}
            tasksByStageId={tasksByStageId}
            stageIdByTaskId={stageIdByTaskId}
            onToggleTask={toggleTask}
            onToggleGroup={toggleGroup}
            onMoveTask={moveTaskInStage}
            onRemoveTask={(tempId) => removeTasks([tempId])}
          />
        ) : null}

        {step === 4 ? (
          <ScheduleWizardDurationsStep
            selectedStages={selectedStages}
            tasksByStageId={tasksByStageId}
            durationOf={durationOf}
            hint={
              editing
                ? "Сейчас стоят сроки текущего графика. Их можно поправить только для этого расчёта."
                : undefined
            }
            onDurationChange={(tempId, value) =>
              setDurations((prev) => ({ ...prev, [tempId]: value }))
            }
            onResetDuration={(tempId) =>
              setDurations((prev) => {
                const next = { ...prev };
                delete next[tempId];
                return next;
              })
            }
          />
        ) : null}

        {step === 5 ? (
          <ScheduleWizardLinksStep
            selectedStages={selectedStages}
            tasksByStageId={tasksByStageId}
            stageIdByTaskId={stageIdByTaskId}
            catalogById={catalogById}
            links={links}
            predId={predId}
            succId={succId}
            linkType={linkType}
            hint={
              editing
                ? "Связи текущего графика сохранены. Их можно править или пересобрать по шаблону."
                : undefined
            }
            onPredIdChange={setPredId}
            onSuccIdChange={setSuccId}
            onLinkTypeChange={setLinkType}
            onAddLink={addManualLink}
            onRebuildLinks={rebuildLinks}
            onTypeChange={(predecessorTempId, successorTempId, value) =>
              setLinks((prev) =>
                prev.map((item) =>
                  item.predecessorTempId === predecessorTempId &&
                  item.successorTempId === successorTempId
                    ? { ...item, dependencyType: value }
                    : item,
                ),
              )
            }
            onLagChange={(predecessorTempId, successorTempId, value) =>
              setLinks((prev) =>
                prev.map((item) =>
                  item.predecessorTempId === predecessorTempId &&
                  item.successorTempId === successorTempId
                    ? { ...item, lagBusinessDays: value }
                    : item,
                ),
              )
            }
            onRemoveLink={(predecessorTempId, successorTempId) =>
              setLinks((prev) =>
                prev.filter(
                  (item) =>
                    item.predecessorTempId !== predecessorTempId ||
                    item.successorTempId !== successorTempId,
                ),
              )
            }
          />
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
              {editing
                ? "От этой даты заново рассчитаются сроки задач. Текущий график будет заменён."
                : "От этой даты будут рассчитаны сроки задач графика."}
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
              {saveLabel}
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
              {saveLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
