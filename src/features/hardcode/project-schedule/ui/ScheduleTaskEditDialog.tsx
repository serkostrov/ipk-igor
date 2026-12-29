import { useMemo, useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { cn } from "@/shared/lib/cn";
import { pluralRu } from "@/shared/lib/plural";
import {
  FINISH_TO_START_DEPENDENCY_TYPE,
  WORK_ITEM_DEPENDENCY_TYPE_CODES,
  WORK_ITEM_DEPENDENCY_TYPE_LABELS,
  WORK_ITEM_DEPENDENCY_TYPES,
  formatDependencyLag,
  type ProjectGanttSnapshot,
  type ProjectGanttStage,
  type ProjectGanttWorkItem,
  type WorkItemDependencyType,
} from "../../project-gantt/model/contracts";
import {
  applyProjectScheduleDependency,
  updateProjectScheduleWorkItem,
} from "../api/schedule-api";
import { scheduleLinkWouldCycle } from "../model/link-rules";

type DraftLink = {
  predecessorWorkItemId: string;
  successorWorkItemId: string;
  dependencyType: WorkItemDependencyType;
  lagBusinessDays: number;
};

function taskLabel(item: ProjectGanttWorkItem): string {
  const dept = item.departmentName || item.departmentId;
  return dept ? `${dept} · ${item.name}` : item.name;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const [year, month, day] = value.split("-");
  if (!year || !month || !day) return value;
  return `${day}.${month}.${year.slice(2)}`;
}

function linkKey(link: DraftLink): string {
  return `${link.predecessorWorkItemId}→${link.successorWorkItemId}`;
}

function sameLink(left: DraftLink, right: DraftLink): boolean {
  return (
    left.dependencyType === right.dependencyType &&
    left.lagBusinessDays === right.lagBusinessDays
  );
}

function linksOfTask(
  snapshot: ProjectGanttSnapshot,
  workItemId: string,
): DraftLink[] {
  return snapshot.dependencies
    .filter(
      (dep) =>
        dep.predecessorWorkItemId === workItemId ||
        dep.successorWorkItemId === workItemId,
    )
    .map((dep) => ({
      predecessorWorkItemId: dep.predecessorWorkItemId,
      successorWorkItemId: dep.successorWorkItemId,
      dependencyType: dep.dependencyType,
      lagBusinessDays: dep.lagBusinessDays ?? 0,
    }));
}

function DependencyTypeSelect({
  value,
  onValueChange,
  ariaLabel,
}: {
  value: WorkItemDependencyType;
  onValueChange: (value: WorkItemDependencyType) => void;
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
      <SelectTrigger className="h-8 w-full" aria-label={ariaLabel}>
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
  stages,
  items,
  excludeId,
  ariaLabel,
}: {
  value: string;
  onValueChange: (value: string) => void;
  stages: ProjectGanttStage[];
  items: ProjectGanttWorkItem[];
  excludeId: string;
  ariaLabel: string;
}) {
  const grouped = stages.map((stage) => ({
    stage,
    tasks: items.filter(
      (item) => item.stageId === stage.id && item.id !== excludeId,
    ),
  }));
  const unstaged = items.filter(
    (item) =>
      item.id !== excludeId &&
      !stages.some((stage) => stage.id === item.stageId),
  );

  return (
    <Select value={value} onValueChange={(next) => onValueChange(next ?? "")}>
      <SelectTrigger className="h-8 w-full" aria-label={ariaLabel}>
        <SelectValue placeholder="Задача" />
      </SelectTrigger>
      <SelectContent>
        {grouped.map(({ stage, tasks }) =>
          tasks.length === 0 ? null : (
            <SelectGroup key={stage.id}>
              <SelectLabel>{stage.name}</SelectLabel>
              {tasks.map((item) => (
                <SelectItem
                  key={item.id}
                  value={item.id}
                  label={taskLabel(item)}
                >
                  {taskLabel(item)}
                </SelectItem>
              ))}
            </SelectGroup>
          ),
        )}
        {unstaged.map((item) => (
          <SelectItem key={item.id} value={item.id} label={taskLabel(item)}>
            {taskLabel(item)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ScheduleTaskEditDialog({
  open,
  projectEntityId,
  projectRecordId,
  snapshot,
  workItem,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  projectEntityId: string;
  projectRecordId: string;
  snapshot: ProjectGanttSnapshot;
  workItem: ProjectGanttWorkItem;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92dvh,44rem)] w-[min(36rem,calc(100%-2rem))] flex-col gap-4 overflow-hidden sm:max-w-none">
        {open ? (
          <ScheduleTaskEditBody
            key={workItem.id}
            projectEntityId={projectEntityId}
            projectRecordId={projectRecordId}
            snapshot={snapshot}
            workItem={workItem}
            onOpenChange={onOpenChange}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ScheduleTaskEditBody({
  projectEntityId,
  projectRecordId,
  snapshot,
  workItem,
  onOpenChange,
  onSaved,
}: {
  projectEntityId: string;
  projectRecordId: string;
  snapshot: ProjectGanttSnapshot;
  workItem: ProjectGanttWorkItem;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const stages = useMemo(
    () => [...snapshot.stages].sort((a, b) => a.sortOrder - b.sortOrder),
    [snapshot.stages],
  );
  const itemsById = useMemo(
    () => new Map(snapshot.workItems.map((item) => [item.id, item] as const)),
    [snapshot.workItems],
  );
  const initialLinks = useMemo(
    () => linksOfTask(snapshot, workItem.id),
    [snapshot, workItem.id],
  );

  const [name, setName] = useState(workItem.name);
  const [stageId, setStageId] = useState(workItem.stageId ?? "");
  const [duration, setDuration] = useState(
    Math.max(1, workItem.durationBusinessDays ?? 1),
  );
  const [links, setLinks] = useState<DraftLink[]>(initialLinks);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftType, setDraftType] = useState<WorkItemDependencyType>(
    FINISH_TO_START_DEPENDENCY_TYPE,
  );
  const [draftLag, setDraftLag] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addDirection, setAddDirection] = useState<"incoming" | "outgoing">(
    "incoming",
  );
  const [addOtherId, setAddOtherId] = useState("");
  const [addType, setAddType] = useState<WorkItemDependencyType>(
    FINISH_TO_START_DEPENDENCY_TYPE,
  );
  const [addLag, setAddLag] = useState(0);
  const [saving, setSaving] = useState(false);

  const incoming = links.filter(
    (link) => link.successorWorkItemId === workItem.id,
  );
  const outgoing = links.filter(
    (link) => link.predecessorWorkItemId === workItem.id,
  );
  const stageName =
    stages.find((stage) => stage.id === stageId)?.name ?? "Без этапа";

  const resetAdd = () => {
    setAddOpen(false);
    setAddOtherId("");
    setAddType(FINISH_TO_START_DEPENDENCY_TYPE);
    setAddLag(0);
    setAddDirection("incoming");
  };

  const startEdit = (link: DraftLink) => {
    setEditingKey(linkKey(link));
    setDraftType(link.dependencyType);
    setDraftLag(link.lagBusinessDays);
    setAddOpen(false);
  };

  const saveLinkEdit = (link: DraftLink) => {
    setLinks((prev) =>
      prev.map((item) =>
        linkKey(item) === linkKey(link)
          ? { ...item, dependencyType: draftType, lagBusinessDays: draftLag }
          : item,
      ),
    );
    setEditingKey(null);
  };

  const addLink = () => {
    if (!addOtherId) {
      toast.error("Выберите задачу");
      return;
    }
    const next: DraftLink = {
      predecessorWorkItemId:
        addDirection === "incoming" ? addOtherId : workItem.id,
      successorWorkItemId:
        addDirection === "incoming" ? workItem.id : addOtherId,
      dependencyType: addType,
      lagBusinessDays: addLag,
    };
    if (links.some((link) => linkKey(link) === linkKey(next))) {
      toast.error("Такая связь уже есть");
      return;
    }
    const edges = [
      ...snapshot.dependencies
        .filter(
          (dep) =>
            dep.predecessorWorkItemId !== workItem.id &&
            dep.successorWorkItemId !== workItem.id,
        )
        .map((dep) => ({
          predecessorId: dep.predecessorWorkItemId,
          successorId: dep.successorWorkItemId,
        })),
      ...links.map((link) => ({
        predecessorId: link.predecessorWorkItemId,
        successorId: link.successorWorkItemId,
      })),
    ];
    if (
      scheduleLinkWouldCycle(
        edges,
        next.predecessorWorkItemId,
        next.successorWorkItemId,
      )
    ) {
      toast.error("Эта связь образует цикл");
      return;
    }
    setLinks((prev) => [...prev, next]);
    resetAdd();
  };

  const fieldsDirty =
    name.trim() !== workItem.name ||
    (stageId || null) !== (workItem.stageId ?? null) ||
    duration !== Math.max(1, workItem.durationBusinessDays ?? 1);

  const linksDirty = (() => {
    if (links.length !== initialLinks.length) return true;
    const initialByKey = new Map(
      initialLinks.map((link) => [linkKey(link), link] as const),
    );
    return links.some((link) => {
      const initial = initialByKey.get(linkKey(link));
      return !initial || !sameLink(initial, link);
    });
  })();

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error("Укажите название задачи");
      return;
    }
    if (!Number.isInteger(duration) || duration < 1) {
      toast.error("Длительность должна быть не меньше 1 рабочего дня");
      return;
    }
    if (editingKey) {
      toast.error("Сначала сохраните или отмените изменение связи");
      return;
    }
    if (!fieldsDirty && !linksDirty) {
      onOpenChange(false);
      return;
    }

    setSaving(true);
    try {
      if (fieldsDirty) {
        await updateProjectScheduleWorkItem({
          projectEntityId,
          projectRecordId,
          workItemId: workItem.id,
          name: trimmed,
          durationBusinessDays: duration,
          stageId: stageId || null,
        });
      }

      const initialByKey = new Map(
        initialLinks.map((link) => [linkKey(link), link] as const),
      );
      const nextByKey = new Map(
        links.map((link) => [linkKey(link), link] as const),
      );

      for (const link of initialLinks) {
        if (nextByKey.has(linkKey(link))) continue;
        await applyProjectScheduleDependency({
          projectEntityId,
          projectRecordId,
          predecessorWorkItemId: link.predecessorWorkItemId,
          successorWorkItemId: link.successorWorkItemId,
          dependencyType: link.dependencyType,
          enabled: false,
        });
      }

      for (const link of links) {
        const initial = initialByKey.get(linkKey(link));
        if (initial && sameLink(initial, link)) continue;
        if (initial && initial.dependencyType !== link.dependencyType) {
          await applyProjectScheduleDependency({
            projectEntityId,
            projectRecordId,
            predecessorWorkItemId: initial.predecessorWorkItemId,
            successorWorkItemId: initial.successorWorkItemId,
            dependencyType: initial.dependencyType,
            enabled: false,
          });
        }
        await applyProjectScheduleDependency({
          projectEntityId,
          projectRecordId,
          predecessorWorkItemId: link.predecessorWorkItemId,
          successorWorkItemId: link.successorWorkItemId,
          dependencyType: link.dependencyType,
          lagBusinessDays: link.lagBusinessDays,
          enabled: true,
        });
      }

      toast.success("Задача обновлена");
      onSaved();
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось сохранить задачу",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Редактировать задачу</DialogTitle>
        <DialogDescription>
          Старт задачи сохраняется. Длительность меняет окончание, а связанные
          задачи сдвигаются, если связь этого требует.
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="schedule-task-name">Название</Label>
            <Input
              id="schedule-task-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7.5rem]">
            <div className="grid gap-1.5">
              <Label>Этап</Label>
              <Select
                value={stageId || "__none__"}
                onValueChange={(value) =>
                  setStageId(!value || value === "__none__" ? "" : value)
                }
              >
                <SelectTrigger className="w-full" aria-label="Этап задачи">
                  <SelectValue>{stageName}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Без этапа</SelectItem>
                  {stages.map((stage) => (
                    <SelectItem key={stage.id} value={stage.id}>
                      {stage.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="schedule-task-duration">Длительность</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="schedule-task-duration"
                  type="number"
                  min={1}
                  max={3650}
                  className="h-8"
                  value={duration}
                  onChange={(event) =>
                    setDuration(
                      Math.max(
                        1,
                        Math.min(
                          3650,
                          Math.floor(Number(event.target.value) || 1),
                        ),
                      ),
                    )
                  }
                />
                <span className="shrink-0 text-xs text-muted-foreground">
                  р.д.
                </span>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-5 gap-y-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs sm:grid-cols-[minmax(3.5rem,0.7fr)_minmax(10rem,1.35fr)_minmax(6.5rem,1fr)_minmax(3.5rem,0.7fr)]">
            <div>
              <div className="text-muted-foreground">Отдел</div>
              <div className="mt-0.5 font-medium text-foreground">
                {workItem.departmentName || "—"}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-muted-foreground">Срок</div>
              <div className="mt-0.5 font-medium whitespace-nowrap tabular-nums text-foreground">
                {formatDate(workItem.startDate)}–{formatDate(workItem.endDate)}
              </div>
            </div>
            <div className="sm:pl-1">
              <div className="text-muted-foreground">Путь</div>
              <div
                className={cn(
                  "mt-0.5 font-medium",
                  workItem.isCritical ? "text-[#b45309]" : "text-foreground",
                )}
              >
                {workItem.isCritical ? "Критический" : "С запасом"}
              </div>
            </div>
            <div>
              <div className="text-muted-foreground">Запас</div>
              <div className="mt-0.5 font-medium tabular-nums text-foreground">
                {workItem.totalFloat == null
                  ? "—"
                  : `${workItem.totalFloat} р.д.`}
              </div>
            </div>
          </div>
        </div>

        <section className="overflow-hidden rounded-lg border border-border">
          <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2">
            <div className="text-sm font-medium">Связи</div>
            <div className="text-xs text-muted-foreground">
              {links.length === 0
                ? "Нет связей"
                : `${links.length} ${pluralRu(links.length, "связь", "связи", "связей")}`}
            </div>
          </div>
          {links.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted-foreground">
              У этой задачи пока нет связей.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {[...incoming, ...outgoing].map((link) => {
                const key = linkKey(link);
                const incomingLink = link.successorWorkItemId === workItem.id;
                const otherId = incomingLink
                  ? link.predecessorWorkItemId
                  : link.successorWorkItemId;
                const other = itemsById.get(otherId);
                const editing = editingKey === key;
                return (
                  <div key={key} className="px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[11px] text-muted-foreground">
                          {incomingLink ? "Зависит от" : "От неё зависит"}
                        </div>
                        <div className="truncate text-sm">
                          {other ? taskLabel(other) : otherId}
                        </div>
                        {!editing ? (
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {
                              WORK_ITEM_DEPENDENCY_TYPE_CODES[
                                link.dependencyType
                              ]
                            }
                            {" · "}
                            {
                              WORK_ITEM_DEPENDENCY_TYPE_LABELS[
                                link.dependencyType
                              ]
                            }
                            {formatDependencyLag(link.lagBusinessDays)}
                          </div>
                        ) : null}
                      </div>
                      {!editing ? (
                        <div className="flex shrink-0 items-center">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label="Редактировать связь"
                            onClick={() => startEdit(link)}
                          >
                            <Pencil />
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            aria-label="Убрать связь"
                            onClick={() =>
                              setLinks((prev) =>
                                prev.filter((item) => linkKey(item) !== key),
                              )
                            }
                          >
                            <Trash2 />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {editing ? (
                      <div className="mt-2 grid gap-2">
                        <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
                          <DependencyTypeSelect
                            value={draftType}
                            onValueChange={setDraftType}
                            ariaLabel="Тип связи"
                          />
                          <Input
                            type="number"
                            className="h-8"
                            value={draftLag}
                            aria-label="Лаг связи"
                            onChange={(event) =>
                              setDraftLag(
                                Math.trunc(Number(event.target.value) || 0),
                              )
                            }
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => setEditingKey(null)}
                          >
                            Отмена
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            onClick={() => saveLinkEdit(link)}
                          >
                            Готово
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {addOpen ? (
            <div className="space-y-2 border-t border-border px-3 py-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <Select
                  value={addDirection}
                  onValueChange={(value) => {
                    if (value === "incoming" || value === "outgoing") {
                      setAddDirection(value);
                    }
                  }}
                >
                  <SelectTrigger
                    className="h-8 w-full"
                    aria-label="Направление связи"
                  >
                    <SelectValue>
                      {addDirection === "incoming"
                        ? "Эта задача зависит от"
                        : "От этой задачи зависит"}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="incoming">
                      Эта задача зависит от
                    </SelectItem>
                    <SelectItem value="outgoing">
                      От этой задачи зависит
                    </SelectItem>
                  </SelectContent>
                </Select>
                <TaskSelect
                  value={addOtherId}
                  onValueChange={setAddOtherId}
                  stages={stages}
                  items={snapshot.workItems}
                  excludeId={workItem.id}
                  ariaLabel="Связанная задача"
                />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-2">
                <DependencyTypeSelect
                  value={addType}
                  onValueChange={setAddType}
                  ariaLabel="Тип новой связи"
                />
                <Input
                  type="number"
                  className="h-8"
                  value={addLag}
                  aria-label="Лаг новой связи"
                  onChange={(event) =>
                    setAddLag(Math.trunc(Number(event.target.value) || 0))
                  }
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={resetAdd}
                >
                  Отмена
                </Button>
                <Button
                  type="button"
                  size="xs"
                  disabled={!addOtherId}
                  onClick={addLink}
                >
                  Добавить
                </Button>
              </div>
            </div>
          ) : (
            <div className="border-t border-border p-2">
              <Button
                type="button"
                variant="outline"
                className="h-8 w-full"
                onClick={() => {
                  setEditingKey(null);
                  setAddOpen(true);
                }}
              >
                <Plus />
                Добавить связь
              </Button>
            </div>
          )}
        </section>
      </div>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => onOpenChange(false)}
        >
          Отмена
        </Button>
        <Button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
        >
          {saving ? "Сохранение…" : "Сохранить"}
        </Button>
      </DialogFooter>
    </>
  );
}
