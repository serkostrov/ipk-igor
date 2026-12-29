import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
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

function linkKey(link: ScheduleWizardLink): string {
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
}: {
  value: string;
  onValueChange: (value: string) => void;
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
}) {
  return (
    <Select value={value} onValueChange={(next) => onValueChange(next ?? "")}>
      <SelectTrigger className="h-8 w-72">
        <SelectValue placeholder="Задача" />
      </SelectTrigger>
      <SelectContent>
        {selectedStages.map((stage) => {
          const tasks = tasksByStageId.get(stage.id) ?? [];
          if (tasks.length === 0) return null;
          return (
            <SelectGroup key={stage.id}>
              <SelectLabel>
                {stage.order}. {stage.name}
              </SelectLabel>
              {tasks.map((task) => (
                <SelectItem key={task.tempId} value={task.tempId}>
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

function LinkRow({
  link,
  pred,
  succ,
  successorStageName,
  onTypeChange,
  onLagChange,
  onRemove,
}: {
  link: ScheduleWizardLink;
  pred: ScheduleWizardCatalogTask | undefined;
  succ: ScheduleWizardCatalogTask | undefined;
  successorStageName: string | null;
  onTypeChange: (value: WorkItemDependencyType) => void;
  onLagChange: (value: number) => void;
  onRemove: () => void;
}) {
  const predLabel = pred ? taskLabel(pred) : link.predecessorTempId;
  const succLabel = succ ? taskLabel(succ) : link.successorTempId;
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-sm">
      <span className="min-w-0 flex-1">
        <span className="block">{predLabel}</span>
        <span className="text-muted-foreground">
          → {succLabel}
          {successorStageName ? ` · этап «${successorStageName}»` : ""}
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {link.source === "manual"
            ? "вручную"
            : scheduleLinkRuleLabel(link.ruleCode)}
        </span>
      </span>
      <DependencyTypeSelect
        value={link.dependencyType ?? FINISH_TO_START_DEPENDENCY_TYPE}
        onValueChange={onTypeChange}
        className="h-8 w-52"
        ariaLabel={`Тип связи: ${predLabel} → ${succLabel}`}
      />
      <label className="flex items-center gap-1 text-xs text-muted-foreground">
        Лаг
        <Input
          type="number"
          className="h-8 w-20"
          value={link.lagBusinessDays}
          aria-label={`Лаг: ${predLabel}`}
          onChange={(event) =>
            onLagChange(Math.trunc(Number(event.target.value) || 0))
          }
        />
      </label>
      <Button type="button" size="xs" variant="ghost" onClick={onRemove}>
        Убрать
      </Button>
    </div>
  );
}

function LinkList({
  links,
  catalogById,
  stageNameOf,
  onTypeChange,
  onLagChange,
  onRemove,
}: {
  links: ScheduleWizardLink[];
  catalogById: Map<string, ScheduleWizardCatalogTask>;
  stageNameOf: (tempId: string) => string | null;
  onTypeChange: (
    predecessorTempId: string,
    successorTempId: string,
    value: WorkItemDependencyType,
  ) => void;
  onLagChange: (
    predecessorTempId: string,
    successorTempId: string,
    value: number,
  ) => void;
  onRemove: (predecessorTempId: string, successorTempId: string) => void;
}) {
  return (
    <div className="divide-y divide-border/70">
      {links.map((link) => {
        const pred = catalogById.get(link.predecessorTempId);
        const succ = catalogById.get(link.successorTempId);
        const predStage = stageNameOf(link.predecessorTempId);
        const succStage = stageNameOf(link.successorTempId);
        const successorStageName =
          predStage && succStage && predStage !== succStage ? succStage : null;
        return (
          <LinkRow
            key={linkKey(link)}
            link={link}
            pred={pred}
            succ={succ}
            successorStageName={successorStageName}
            onTypeChange={(value) =>
              onTypeChange(link.predecessorTempId, link.successorTempId, value)
            }
            onLagChange={(value) =>
              onLagChange(link.predecessorTempId, link.successorTempId, value)
            }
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
  hint,
  onPredIdChange,
  onSuccIdChange,
  onLinkTypeChange,
  onAddLink,
  onRebuildLinks,
  onTypeChange,
  onLagChange,
  onRemoveLink,
}: {
  selectedStages: ProjectStage[];
  tasksByStageId: Map<string, ScheduleWizardCatalogTask[]>;
  stageIdByTaskId: Map<string, string>;
  catalogById: Map<string, ScheduleWizardCatalogTask>;
  links: ScheduleWizardLink[];
  predId: string;
  succId: string;
  linkType: WorkItemDependencyType;
  hint?: string;
  onPredIdChange: (value: string) => void;
  onSuccIdChange: (value: string) => void;
  onLinkTypeChange: (value: WorkItemDependencyType) => void;
  onAddLink: () => void;
  onRebuildLinks: () => void;
  onTypeChange: (
    predecessorTempId: string,
    successorTempId: string,
    value: WorkItemDependencyType,
  ) => void;
  onLagChange: (
    predecessorTempId: string,
    successorTempId: string,
    value: number,
  ) => void;
  onRemoveLink: (predecessorTempId: string, successorTempId: string) => void;
}) {
  const stageNameById = new Map(
    selectedStages.map((stage) => [stage.id, stage.name] as const),
  );
  const stageNameOf = (tempId: string) => {
    const stageId = stageIdByTaskId.get(tempId);
    return stageId ? (stageNameById.get(stageId) ?? null) : null;
  };

  const internalByStage = new Map(
    selectedStages.map((stage) => [stage.id, [] as ScheduleWizardLink[]]),
  );
  const outgoingByStage = new Map(
    selectedStages.map((stage) => [stage.id, [] as ScheduleWizardLink[]]),
  );
  const leftover: ScheduleWizardLink[] = [];

  for (const link of links) {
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
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="rounded-xl border border-border bg-muted/20 p-3">
        <div className="mb-2 text-sm font-medium">Добавить связь</div>
        <p className="mb-3 text-xs text-muted-foreground">
          {hint ??
            "Тип связи задаёт, от какой точки предшественника считается старт последователя."}
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              Предшественник
            </span>
            <TaskSelect
              value={predId}
              onValueChange={onPredIdChange}
              selectedStages={selectedStages}
              tasksByStageId={tasksByStageId}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Тип связи</span>
            <DependencyTypeSelect
              value={linkType}
              onValueChange={onLinkTypeChange}
              className="h-8 w-56"
              ariaLabel="Тип связи"
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Последователь</span>
            <TaskSelect
              value={succId}
              onValueChange={onSuccIdChange}
              selectedStages={selectedStages}
              tasksByStageId={tasksByStageId}
            />
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!predId || !succId}
            onClick={onAddLink}
          >
            Добавить связь
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onRebuildLinks}
          >
            Вернуть шаблон
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border">
        <div className="border-b border-border px-4 py-3">
          <div className="text-sm font-medium">Связи шаблона</div>
          <p className="text-xs text-muted-foreground">
            Связи собраны по этапам. Тип и лаг можно поправить до создания
            графика. Если последователь стоит в другом этапе, это видно в строке
            связи.
          </p>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3">
          {links.length === 0 ? (
            <p className="px-2 py-10 text-center text-sm text-muted-foreground">
              Для выбранных задач шаблон не построил связи. Можно добавить их
              вручную.
            </p>
          ) : (
            <>
              {stagesWithTasks.map((stage) => {
                const tasks = tasksByStageId.get(stage.id) ?? [];
                const internal = internalByStage.get(stage.id) ?? [];
                const outgoing = outgoingByStage.get(stage.id) ?? [];
                const stageLinkCount = internal.length + outgoing.length;
                const showSections = internal.length > 0 && outgoing.length > 0;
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
                              stageNameOf={stageNameOf}
                              onTypeChange={onTypeChange}
                              onLagChange={onLagChange}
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
                              stageNameOf={stageNameOf}
                              onTypeChange={onTypeChange}
                              onLagChange={onLagChange}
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
                    stageNameOf={stageNameOf}
                    onTypeChange={onTypeChange}
                    onLagChange={onLagChange}
                    onRemove={onRemoveLink}
                  />
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
