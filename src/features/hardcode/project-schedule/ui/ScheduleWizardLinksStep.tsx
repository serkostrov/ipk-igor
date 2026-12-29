import { useMemo, useState } from "react";
import { ArrowRight, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { pluralRu } from "@/shared/lib/plural";
import {
  FINISH_TO_START_DEPENDENCY_TYPE,
  WORK_ITEM_DEPENDENCY_TYPE_LABELS,
  WORK_ITEM_DEPENDENCY_TYPES,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import { scheduleLinkRuleLabel } from "../model/catalog";
import type { ProjectStage } from "../model/project-stages";
import type { ScheduleWizardLinkChange } from "../model/wizard-edit-diff";
import { ScheduleEditMark } from "./ScheduleEditMark";
import { scheduleEditMarkClass } from "./schedule-edit-mark";
import type { ScheduleWizardCatalogTask } from "./ScheduleWizardTasksStep";

export type ScheduleWizardLink = {
  predecessorTempId: string;
  successorTempId: string;
  dependencyType: WorkItemDependencyType;
  lagBusinessDays: number;
  source: "auto_rule" | "manual";
  ruleCode: string | null;
};

function taskLabel(task: ScheduleWizardCatalogTask): string {
  return `${task.departmentName} · ${task.name}`;
}

function linkKey(link: {
  predecessorTempId: string;
  successorTempId: string;
}): string {
  return `${link.predecessorTempId}→${link.successorTempId}`;
}

function DependencyTypeSelect({
  value,
  onValueChange,
  className,
  ariaLabel,
}: {
  value: WorkItemDependencyType;
  onValueChange: (value: WorkItemDependencyType) => void;
  className?: string;
  ariaLabel: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (
          next &&
          WORK_ITEM_DEPENDENCY_TYPES.includes(next as WorkItemDependencyType)
        ) {
          onValueChange(next as WorkItemDependencyType);
        }
      }}
    >
      <SelectTrigger className={className} aria-label={ariaLabel}>
        <SelectValue>{WORK_ITEM_DEPENDENCY_TYPE_LABELS[value]}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {WORK_ITEM_DEPENDENCY_TYPES.map((type) => (
          <SelectItem
            key={type}
            value={type}
            label={WORK_ITEM_DEPENDENCY_TYPE_LABELS[type]}
          >
            {WORK_ITEM_DEPENDENCY_TYPE_LABELS[type]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function TaskSelect({
  value,
  onValueChange,
  selectedStages,
  tasksByStageId,
  className,
  ariaLabel,
  excludeTempId,
}: {
  value: string;
  onValueChange: (value: string) => void;
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  className?: string;
  ariaLabel: string;
  excludeTempId?: string;
}) {
  return (
    <Select value={value} onValueChange={(next) => onValueChange(next ?? "")}>
      <SelectTrigger
        className={cn("h-8 w-full", className)}
        aria-label={ariaLabel}
      >
        <SelectValue placeholder="Задача" />
      </SelectTrigger>
      <SelectContent>
        {selectedStages.map((stage) => {
          const tasks = (tasksByStageId.get(stage.id) ?? []).filter(
            (task) => task.tempId !== excludeTempId,
          );
          if (tasks.length === 0) return null;
          return (
            <SelectGroup key={stage.id}>
              <SelectLabel>
                {stage.order}. {stage.name}
              </SelectLabel>
              {tasks.map((task) => (
                <SelectItem
                  key={task.tempId}
                  value={task.tempId}
                  label={taskLabel(task)}
                >
                  {taskLabel(task)}
                </SelectItem>
              ))}
            </SelectGroup>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function linkCaption(
  link: ScheduleWizardLink,
  successorStageName: string | null,
): string {
  const source =
    link.source === "manual" ? "вручную" : scheduleLinkRuleLabel(link.ruleCode);
  return successorStageName
    ? `${source} · этап «${successorStageName}»`
    : source;
}

function LinkRow({
  link,
  catalogById,
  selectedStages,
  tasksByStageId,
  successorStageName,
  change,
  editing,
  editLocked,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemove,
}: {
  link: ScheduleWizardLink;
  catalogById: Map<string, ScheduleWizardCatalogTask>;
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  successorStageName: string | null;
  change?: ScheduleWizardLinkChange | null;
  editing: boolean;
  editLocked: boolean;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onSaveEdit: (
    next: Pick<
      ScheduleWizardLink,
      | "predecessorTempId"
      | "successorTempId"
      | "dependencyType"
      | "lagBusinessDays"
    >,
  ) => boolean;
  onRemove: () => void;
}) {
  const [draft, setDraft] = useState(link);
  const pred = catalogById.get(link.predecessorTempId);
  const succ = catalogById.get(link.successorTempId);

  if (!editing) {
    return (
      <div
        className={cn(
          "flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between",
          change && scheduleEditMarkClass(change),
        )}
      >
        <div className="min-w-0">
          <div className="text-sm">
            {pred ? taskLabel(pred) : link.predecessorTempId}
          </div>
          <div className="text-sm text-muted-foreground">
            → {succ ? taskLabel(succ) : link.successorTempId}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {linkCaption(link, successorStageName)}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {
              WORK_ITEM_DEPENDENCY_TYPE_LABELS[
                link.dependencyType ?? FINISH_TO_START_DEPENDENCY_TYPE
              ]
            }
          </span>
          <span className="text-xs text-muted-foreground">
            Лаг {link.lagBusinessDays}
          </span>
          <ScheduleEditMark kind={change} />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Редактировать связь"
            disabled={editLocked}
            onClick={() => {
              setDraft(link);
              onStartEdit();
            }}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Убрать связь"
            disabled={editLocked}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "grid gap-2 bg-muted/20 px-3 py-2.5",
        change && scheduleEditMarkClass(change),
      )}
    >
      <div className="text-xs font-medium text-muted-foreground">
        Редактирование связи
      </div>
      <div className="grid gap-2 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_13.5rem_5.75rem] lg:items-center">
        <TaskSelect
          value={draft.predecessorTempId}
          onValueChange={(value) =>
            setDraft((prev) => ({ ...prev, predecessorTempId: value }))
          }
          selectedStages={selectedStages}
          tasksByStageId={tasksByStageId}
          ariaLabel="Предшественник"
          excludeTempId={draft.successorTempId}
        />
        <ArrowRight className="hidden size-4 text-muted-foreground lg:block" />
        <TaskSelect
          value={draft.successorTempId}
          onValueChange={(value) =>
            setDraft((prev) => ({ ...prev, successorTempId: value }))
          }
          selectedStages={selectedStages}
          tasksByStageId={tasksByStageId}
          ariaLabel="Последователь"
          excludeTempId={draft.predecessorTempId}
        />
        <DependencyTypeSelect
          value={draft.dependencyType ?? FINISH_TO_START_DEPENDENCY_TYPE}
          onValueChange={(value) =>
            setDraft((prev) => ({ ...prev, dependencyType: value }))
          }
          className="h-8 w-full"
          ariaLabel="Тип связи"
        />
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          Лаг
          <Input
            type="number"
            className="h-8 w-16"
            value={draft.lagBusinessDays}
            aria-label="Лаг"
            onChange={(event) =>
              setDraft((prev) => ({
                ...prev,
                lagBusinessDays: Math.trunc(Number(event.target.value) || 0),
              }))
            }
          />
        </label>
      </div>
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={onCancelEdit}
        >
          Отмена
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={() =>
            onSaveEdit({
              predecessorTempId: draft.predecessorTempId,
              successorTempId: draft.successorTempId,
              dependencyType: draft.dependencyType,
              lagBusinessDays: draft.lagBusinessDays,
            })
          }
        >
          Сохранить
        </Button>
      </div>
    </div>
  );
}

function LinkList({
  links,
  catalogById,
  selectedStages,
  tasksByStageId,
  stageNameOf,
  linkChangeOf,
  editingKey,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemove,
}: {
  links: ScheduleWizardLink[];
  catalogById: Map<string, ScheduleWizardCatalogTask>;
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  stageNameOf: (tempId: string) => string | null;
  linkChangeOf?: (link: ScheduleWizardLink) => ScheduleWizardLinkChange | null;
  editingKey: string | null;
  onStartEdit: (key: string) => void;
  onCancelEdit: () => void;
  onSaveEdit: (
    link: ScheduleWizardLink,
    next: Pick<
      ScheduleWizardLink,
      | "predecessorTempId"
      | "successorTempId"
      | "dependencyType"
      | "lagBusinessDays"
    >,
  ) => boolean;
  onRemove: (predecessorTempId: string, successorTempId: string) => void;
}) {
  return (
    <div className="divide-y divide-border/70">
      {links.map((link) => {
        const key = linkKey(link);
        const predStage = stageNameOf(link.predecessorTempId);
        const succStage = stageNameOf(link.successorTempId);
        const successorStageName =
          predStage && succStage && predStage !== succStage ? succStage : null;
        return (
          <LinkRow
            key={key}
            link={link}
            catalogById={catalogById}
            selectedStages={selectedStages}
            tasksByStageId={tasksByStageId}
            successorStageName={successorStageName}
            change={linkChangeOf?.(link) ?? null}
            editing={editingKey === key}
            editLocked={editingKey !== null && editingKey !== key}
            onStartEdit={() => onStartEdit(key)}
            onCancelEdit={onCancelEdit}
            onSaveEdit={(next) => onSaveEdit(link, next)}
            onRemove={() =>
              onRemove(link.predecessorTempId, link.successorTempId)
            }
          />
        );
      })}
    </div>
  );
}

export function ScheduleWizardLinksStep({
  selectedStages,
  tasksByStageId,
  stageIdByTaskId,
  catalogById,
  links,
  predId,
  succId,
  linkType,
  linkLag,
  hint,
  linkChangeOf,
  removedLinks = [],
  onPredIdChange,
  onSuccIdChange,
  onLinkTypeChange,
  onLinkLagChange,
  onAddLink,
  onRebuildLinks,
  onReplaceLink,
  onRemoveLink,
  onRestoreLink,
}: {
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  stageIdByTaskId: Map<string, string>;
  catalogById: Map<string, ScheduleWizardCatalogTask>;
  links: ScheduleWizardLink[];
  predId: string;
  succId: string;
  linkType: WorkItemDependencyType;
  linkLag: number;
  hint?: string;
  linkChangeOf?: (link: ScheduleWizardLink) => ScheduleWizardLinkChange | null;
  removedLinks?: ScheduleWizardLink[];
  onPredIdChange: (value: string) => void;
  onSuccIdChange: (value: string) => void;
  onLinkTypeChange: (value: WorkItemDependencyType) => void;
  onLinkLagChange: (value: number) => void;
  onAddLink: () => boolean;
  onRebuildLinks: () => void;
  onReplaceLink: (
    link: ScheduleWizardLink,
    next: Pick<
      ScheduleWizardLink,
      | "predecessorTempId"
      | "successorTempId"
      | "dependencyType"
      | "lagBusinessDays"
    >,
  ) => boolean;
  onRemoveLink: (predecessorTempId: string, successorTempId: string) => void;
  onRestoreLink?: (link: ScheduleWizardLink) => void;
}) {
  const [query, setQuery] = useState("");
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);

  const closeAddDialog = () => {
    setAddOpen(false);
    onPredIdChange("");
    onSuccIdChange("");
    onLinkTypeChange(FINISH_TO_START_DEPENDENCY_TYPE);
    onLinkLagChange(0);
  };

  // Close after the click finishes so the same press does not hit the list button below.
  const closeAddDialogAfterClick = () => {
    window.setTimeout(closeAddDialog, 0);
  };
  const activeEditingKey =
    editingKey && links.some((link) => linkKey(link) === editingKey)
      ? editingKey
      : null;
  const stageNameById = new Map(
    selectedStages.map((stage) => [stage.id, stage.name] as const),
  );
  const stageNameOf = (tempId: string) => {
    const stageId = stageIdByTaskId.get(tempId);
    return stageId ? (stageNameById.get(stageId) ?? null) : null;
  };

  const normalizedQuery = query
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е");
  const visibleLinks = useMemo(() => {
    if (!normalizedQuery) return links;
    return links.filter((link) => {
      const pred = catalogById.get(link.predecessorTempId);
      const succ = catalogById.get(link.successorTempId);
      const haystack = [
        pred ? taskLabel(pred) : link.predecessorTempId,
        succ ? taskLabel(succ) : link.successorTempId,
      ]
        .join(" ")
        .toLocaleLowerCase("ru")
        .replaceAll("ё", "е");
      return haystack.includes(normalizedQuery);
    });
  }, [catalogById, links, normalizedQuery]);

  const internalByStage = new Map(
    selectedStages.map((stage) => [stage.id, [] as ScheduleWizardLink[]]),
  );
  const outgoingByStage = new Map(
    selectedStages.map((stage) => [stage.id, [] as ScheduleWizardLink[]]),
  );
  const leftover: ScheduleWizardLink[] = [];

  for (const link of visibleLinks) {
    const predStageId = stageIdByTaskId.get(link.predecessorTempId);
    const succStageId = stageIdByTaskId.get(link.successorTempId);
    if (!predStageId || !internalByStage.has(predStageId)) {
      leftover.push(link);
      continue;
    }
    if (predStageId === succStageId) {
      internalByStage.get(predStageId)?.push(link);
    } else {
      outgoingByStage.get(predStageId)?.push(link);
    }
  }

  const stagesWithTasks = selectedStages.filter(
    (stage) => (tasksByStageId.get(stage.id) ?? []).length > 0,
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border">
        <div className="space-y-2 border-b border-border px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-medium">Связи графика</div>
              <p className="text-xs text-muted-foreground">
                {hint ? `${hint} ` : null}
                Связи показаны для просмотра. Карандаш у строки открывает
                редактирование. Цикл и повтор сохранить нельзя.
                {removedLinks.length > 0 ? (
                  <span className="text-amber-800 dark:text-amber-200">
                    {" "}
                    Снято связей: {removedLinks.length}.
                  </span>
                ) : null}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="shrink-0"
              onClick={() => {
                setEditingKey(null);
                onRebuildLinks();
              }}
            >
              Вернуть шаблон
            </Button>
          </div>
          <Input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setEditingKey(null);
            }}
            placeholder="Найти связь"
            className="h-8 w-full"
            aria-label="Найти связь"
          />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          {links.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">
              Для выбранных задач шаблон не построил связи. Можно добавить их
              вручную.
            </p>
          ) : visibleLinks.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">
              По этому поиску связей нет.
            </p>
          ) : (
            <>
              {stagesWithTasks.map((stage) => {
                const tasks = tasksByStageId.get(stage.id) ?? [];
                const internal = internalByStage.get(stage.id) ?? [];
                const outgoing = outgoingByStage.get(stage.id) ?? [];
                const stageLinkCount = internal.length + outgoing.length;
                const showSections = internal.length > 0 && outgoing.length > 0;
                if (normalizedQuery && stageLinkCount === 0) return null;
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
                        {stageLinkCount}{" "}
                        {pluralRu(stageLinkCount, "связь", "связи", "связей")}
                      </span>
                    </div>
                    {stageLinkCount === 0 ? (
                      <p className="px-3 py-3 text-xs text-muted-foreground">
                        В этом этапе связей нет
                      </p>
                    ) : (
                      <>
                        {internal.length > 0 ? (
                          <div>
                            {showSections ? (
                              <div className="border-b border-border/70 bg-muted/30 px-3 py-1.5 text-xs font-medium text-muted-foreground">
                                Внутри этапа
                              </div>
                            ) : null}
                            <LinkList
                              links={internal}
                              catalogById={catalogById}
                              selectedStages={selectedStages}
                              tasksByStageId={tasksByStageId}
                              stageNameOf={stageNameOf}
                              linkChangeOf={linkChangeOf}
                              editingKey={activeEditingKey}
                              onStartEdit={setEditingKey}
                              onCancelEdit={() => setEditingKey(null)}
                              onSaveEdit={(link, next) => {
                                if (!onReplaceLink(link, next)) return false;
                                setEditingKey(null);
                                return true;
                              }}
                              onRemove={onRemoveLink}
                            />
                          </div>
                        ) : null}
                        {outgoing.length > 0 ? (
                          <div>
                            {showSections ? (
                              <div className="border-y border-border/70 bg-muted/30 px-3 py-1.5 text-xs font-medium text-muted-foreground">
                                На другие этапы
                              </div>
                            ) : null}
                            <LinkList
                              links={outgoing}
                              catalogById={catalogById}
                              selectedStages={selectedStages}
                              tasksByStageId={tasksByStageId}
                              stageNameOf={stageNameOf}
                              linkChangeOf={linkChangeOf}
                              editingKey={activeEditingKey}
                              onStartEdit={setEditingKey}
                              onCancelEdit={() => setEditingKey(null)}
                              onSaveEdit={(link, next) => {
                                if (!onReplaceLink(link, next)) return false;
                                setEditingKey(null);
                                return true;
                              }}
                              onRemove={onRemoveLink}
                            />
                          </div>
                        ) : null}
                      </>
                    )}
                  </section>
                );
              })}
              {leftover.length > 0 ? (
                <section className="overflow-hidden rounded-lg border border-border">
                  <div className="border-b border-border bg-muted/80 px-3 py-2.5 text-sm font-medium">
                    Без этапа
                  </div>
                  <LinkList
                    links={leftover}
                    catalogById={catalogById}
                    selectedStages={selectedStages}
                    tasksByStageId={tasksByStageId}
                    stageNameOf={stageNameOf}
                    linkChangeOf={linkChangeOf}
                    editingKey={activeEditingKey}
                    onStartEdit={setEditingKey}
                    onCancelEdit={() => setEditingKey(null)}
                    onSaveEdit={(link, next) => {
                      if (!onReplaceLink(link, next)) return false;
                      setEditingKey(null);
                      return true;
                    }}
                    onRemove={onRemoveLink}
                  />
                </section>
              ) : null}
            </>
          )}

          {removedLinks.length > 0 && onRestoreLink ? (
            <section className="overflow-hidden rounded-lg border border-amber-300 bg-amber-50/70 dark:border-amber-500/40 dark:bg-amber-950/25">
              <div className="border-b border-amber-200 px-3 py-2.5 text-sm font-medium dark:border-amber-500/30">
                Снятые связи
              </div>
              <div className="divide-y divide-amber-200/80 dark:divide-amber-500/20">
                {removedLinks.map((link) => {
                  const pred = catalogById.get(link.predecessorTempId);
                  const succ = catalogById.get(link.successorTempId);
                  return (
                    <div
                      key={linkKey(link)}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm"
                    >
                      <div className="min-w-0">
                        <div>
                          {pred ? taskLabel(pred) : link.predecessorTempId}
                        </div>
                        <div className="text-muted-foreground">
                          → {succ ? taskLabel(succ) : link.successorTempId}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <ScheduleEditMark kind="removed" />
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          onClick={() => onRestoreLink(link)}
                        >
                          Вернуть
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}

          <Button
            type="button"
            variant="outline"
            className="h-8 w-full"
            onClick={() => setAddOpen(true)}
          >
            <Plus />
            Добавить связь
          </Button>
        </div>
      </div>

      <Dialog
        open={addOpen}
        onOpenChange={(open) => {
          if (open) setAddOpen(true);
          else closeAddDialog();
        }}
      >
        <DialogContent forceOverlay className="w-[min(32rem,calc(100%-2rem))]">
          <DialogHeader>
            <DialogTitle>Добавить связь</DialogTitle>
            <DialogDescription>
              Тип связи задаёт, от какой точки предшественника считается старт
              последователя.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                Предшественник
              </span>
              <TaskSelect
                value={predId}
                onValueChange={onPredIdChange}
                selectedStages={selectedStages}
                tasksByStageId={tasksByStageId}
                ariaLabel="Предшественник новой связи"
                excludeTempId={succId || undefined}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">
                Последователь
              </span>
              <TaskSelect
                value={succId}
                onValueChange={onSuccIdChange}
                selectedStages={selectedStages}
                tasksByStageId={tasksByStageId}
                ariaLabel="Последователь новой связи"
                excludeTempId={predId || undefined}
              />
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-xs text-muted-foreground">Тип связи</span>
                <DependencyTypeSelect
                  value={linkType}
                  onValueChange={onLinkTypeChange}
                  className="h-8 w-full"
                  ariaLabel="Тип новой связи"
                />
              </div>
              <label className="flex flex-col gap-1 text-xs text-muted-foreground">
                Лаг
                <Input
                  type="number"
                  className="h-8"
                  value={linkLag}
                  aria-label="Лаг новой связи"
                  onChange={(event) =>
                    onLinkLagChange(Math.trunc(Number(event.target.value) || 0))
                  }
                />
              </label>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={closeAddDialogAfterClick}
            >
              Отмена
            </Button>
            <Button
              type="button"
              disabled={!predId || !succId}
              onClick={() => {
                if (onAddLink()) closeAddDialogAfterClick();
              }}
            >
              Добавить связь
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
