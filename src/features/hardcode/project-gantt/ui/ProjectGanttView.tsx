import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarOff,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FoldVertical,
  Link2,
  Pencil,
  Plus,
  Trash2,
  UnfoldVertical,
} from "lucide-react";
import { toast } from "sonner";
import { todayIsoDate } from "@/shared/lib/business-days";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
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
import { Tabs, TabsList, TabsTrigger } from "@/shared/ui/tabs";
import {
  createProjectGanttTaskDependency,
  deleteProjectGanttTaskDependency,
  rescheduleProjectGanttTaskRecord,
} from "../api/tasks-gantt-api";
import {
  FINISH_TO_START_DEPENDENCY_TYPE,
  WORK_ITEM_DEPENDENCY_TYPE_CODES,
  WORK_ITEM_DEPENDENCY_TYPE_LABELS,
  WORK_ITEM_DEPENDENCY_TYPES,
  type ProjectGanttComparison,
  type ProjectGanttWorkItem,
  type WorkItemDependencyType,
} from "../model/contracts";
import { wouldCreateDependencyCycle } from "../model/dependency-graph";
import {
  applyProjectGanttCollapse,
  buildProjectGanttMonthBands,
  buildProjectGanttRows,
  buildProjectGanttTicks,
  buildProjectGanttTimeline,
  defaultCollapsedProjectGanttGroupIds,
  filterProjectGanttRows,
  fitProjectGanttTimeline,
  mergeProjectGanttSnapshots,
  PROJECT_GANTT_ROW_HEIGHT,
  projectGanttBarPosition,
  projectGanttTodayLeft,
  selectProjectGanttFocusDate,
  type ProjectGanttFilterState,
  type ProjectGanttRow,
  type ProjectGanttScale,
} from "../model/rows";
import type { ProjectGanttTasksBinding } from "../model/tasks-snapshot";
import { WorkItemFormDialog } from "./WorkItemFormDialog";

const LEFT_WIDTH = 476;
const LEFT_WIDTH_REORDER = 496;
const HEADER_HEIGHT = 52;
const DURATION_COL = "w-11 shrink-0";
const DEADLINE_COL = "w-[7.6rem] shrink-0";
const DEPARTMENT_COL = "w-9 shrink-0";

function taskCountLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} задача`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${count} задачи`;
  }
  return `${count} задач`;
}

function isSummaryRow(kind: ProjectGanttRow["kind"]): boolean {
  return kind === "stage" || kind === "department";
}

function pinGanttMonthLabels(header: HTMLElement, scrollLeft: number) {
  for (const band of header.querySelectorAll<HTMLElement>(
    "[data-gantt-month]",
  )) {
    const left = Number(band.dataset.left);
    const width = Number(band.dataset.width);
    const shift = Math.max(
      0,
      Math.min(scrollLeft - left, Math.max(0, width - 96)),
    );
    band.style.paddingLeft = `${8 + shift}px`;
  }
}

export type ProjectGanttLayerMode = "baseline" | "fact" | "combined";

/** How dependency arrows are drawn on the timeline. */
export type ProjectGanttLinksMode = "off" | "selected" | "critical" | "all";

const SCALE_LABELS: Record<ProjectGanttScale, string> = {
  day: "День",
  week: "Неделя",
  month: "Месяц",
};

const LINKS_MODE_LABELS: Record<ProjectGanttLinksMode, string> = {
  off: "Связи: скрыты",
  selected: "Связи: у задачи",
  critical: "Связи: КП",
  all: "Связи: все",
};

/** Above this count, drawing every arrow + label freezes the UI. */
const LINKS_ALL_SOFT_LIMIT = 80;

function resolveSnapshot(
  comparison: ProjectGanttComparison,
  layer: ProjectGanttLayerMode,
) {
  if (layer === "baseline" && comparison.baseline) {
    return comparison.baseline.snapshot;
  }
  if (layer === "combined" && comparison.baseline) {
    return mergeProjectGanttSnapshots(
      comparison.fact,
      comparison.baseline.snapshot,
    );
  }
  return comparison.fact;
}

function formatDateRange(
  startDate: string | null,
  endDate: string | null,
  withYear: boolean,
) {
  const format = (value: string | null) => {
    if (!value) return "—";
    const [y, m, d] = value.split("-");
    if (!y || !m || !d) return value;
    return withYear ? `${d}.${m}.${y.slice(2)}` : `${d}.${m}`;
  };
  return `${format(startDate)}–${format(endDate)}`;
}

function formatDeadline(
  startDate: string | null,
  endDate: string | null,
  withYear: boolean,
) {
  if (startDate && endDate)
    return formatDateRange(startDate, endDate, withYear);
  const value = startDate ?? endDate;
  if (!value) return "—";
  const [y, m, d] = value.split("-");
  if (!y || !m || !d) return value;
  return withYear ? `${d}.${m}.${y.slice(2)}` : `${d}.${m}`;
}

export function ProjectGanttView({
  binding = null,
  comparison,
  canEdit,
  onOpenRecord,
  onWorkItemActivate,
  onWorkItemReorder,
  onChanged,
}: {
  /** When null, schedule is driven by project_work_items RPC (no entity «Задачи»). */
  binding?: ProjectGanttTasksBinding | null;
  comparison: ProjectGanttComparison;
  canEdit: boolean;
  onOpenRecord?: (taskId: string) => void;
  /** Schedule chart: click a task to edit it. */
  onWorkItemActivate?: (workItemId: string) => void;
  /** Schedule chart: move a task within its stage. */
  onWorkItemReorder?: (
    workItemId: string,
    direction: "up" | "down",
  ) => void | Promise<void>;
  onChanged?: () => void;
}) {
  const entityEditable = Boolean(binding) && canEdit;
  const today = todayIsoDate();
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerScrollRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState<ProjectGanttScale>("week");
  const [layer, setLayer] = useState<ProjectGanttLayerMode>("fact");
  const [search, setSearch] = useState("");
  const [assignee, setAssignee] = useState("all");
  const [state, setState] = useState<ProjectGanttFilterState>("all");
  const [collapsed, setCollapsed] = useState<Set<string> | null>(null);
  const [depOpen, setDepOpen] = useState(false);
  const [depSuccessorId, setDepSuccessorId] = useState<string | null>(null);
  const [depPredecessorId, setDepPredecessorId] = useState("");
  const [depType, setDepType] = useState<WorkItemDependencyType>(
    FINISH_TO_START_DEPENDENCY_TYPE,
  );
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<ProjectGanttWorkItem | null>(
    null,
  );
  const [linksMode, setLinksMode] = useState<ProjectGanttLinksMode>("selected");
  const [pinnedWorkItemId, setPinnedWorkItemId] = useState<string | null>(null);
  const [hoveredWorkItemId, setHoveredWorkItemId] = useState<string | null>(
    null,
  );
  const [reorderingId, setReorderingId] = useState<string | null>(null);
  const focusedRef = useRef(false);

  const snapshot = useMemo(
    () => resolveSnapshot(comparison, layer),
    [comparison, layer],
  );

  const dependencyCount = snapshot.dependencies.length;
  const focusWorkItemId = hoveredWorkItemId ?? pinnedWorkItemId;

  const allRows = useMemo(
    () => buildProjectGanttRows(snapshot, today),
    [snapshot, today],
  );

  const workRows = useMemo(
    () => allRows.filter((row) => row.kind === "work_item" && row.sourceId),
    [allRows],
  );

  const undatedCount = useMemo(
    () => workRows.filter((row) => !row.startDate && !row.endDate).length,
    [workRows],
  );

  const assignees = useMemo(() => {
    const names = new Set(
      allRows
        .map((row) => row.assignee)
        .filter((value) => value && value !== "—" && value !== "Не назначен"),
    );
    return ["all", ...[...names].sort((a, b) => a.localeCompare(b, "ru"))];
  }, [allRows]);

  const filteredRows = useMemo(
    () =>
      filterProjectGanttRows(allRows, {
        search,
        assignee,
        state,
      }),
    [allRows, search, assignee, state],
  );

  const defaultCollapsed = useMemo(
    () => new Set(defaultCollapsedProjectGanttGroupIds()),
    [],
  );
  const collapsedIds = collapsed ?? defaultCollapsed;
  const filtersActive =
    search.trim() !== "" || assignee !== "all" || state !== "all";
  const canReorder = Boolean(onWorkItemReorder) && !filtersActive;
  const leftWidth = canReorder ? LEFT_WIDTH_REORDER : LEFT_WIDTH;

  const visibleRows = useMemo(
    () =>
      applyProjectGanttCollapse(
        filteredRows,
        filtersActive ? new Set() : collapsedIds,
      ),
    [filteredRows, collapsedIds, filtersActive],
  );

  const workItemCountByRow = useMemo(() => {
    const children = new Map<string, string[]>();
    const byId = new Map(allRows.map((row) => [row.id, row] as const));
    for (const row of allRows) {
      if (!row.parentId) continue;
      const list = children.get(row.parentId) ?? [];
      list.push(row.id);
      children.set(row.parentId, list);
    }
    const counts = new Map<string, number>();
    const count = (id: string): number => {
      const cached = counts.get(id);
      if (cached != null) return cached;
      let total = 0;
      for (const childId of children.get(id) ?? []) {
        if (byId.get(childId)?.kind === "work_item") total += 1;
        total += count(childId);
      }
      counts.set(id, total);
      return total;
    };
    for (const row of allRows) count(row.id);
    return counts;
  }, [allRows]);

  const chartCardRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(0);
  useEffect(() => {
    const node = chartCardRef.current;
    if (!node) return;
    const update = () => setChartWidth(node.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [workRows.length]);

  const timeline = useMemo(
    () =>
      fitProjectGanttTimeline(
        buildProjectGanttTimeline(visibleRows, scale, today),
        Math.max(0, chartWidth - leftWidth),
      ),
    [visibleRows, scale, today, chartWidth, leftWidth],
  );
  const ticks = useMemo(
    () => buildProjectGanttTicks(timeline, scale),
    [timeline, scale],
  );
  const monthBands = useMemo(
    () => buildProjectGanttMonthBands(timeline),
    [timeline],
  );
  const todayLeft = projectGanttTodayLeft(timeline, today);

  const criticalWorkItemIds = useMemo(() => {
    const ids = new Set<string>();
    for (const item of snapshot.workItems) {
      if (item.isCritical) ids.add(item.id);
    }
    return ids;
  }, [snapshot.workItems]);

  const dependencyPaths = useMemo(() => {
    if (linksMode === "off" || snapshot.dependencies.length === 0) return [];

    const rowBySourceId = new Map<
      string,
      { row: ProjectGanttRow; index: number }
    >();
    visibleRows.forEach((row, index) => {
      if (row.kind === "work_item" && row.sourceId) {
        rowBySourceId.set(row.sourceId, { row, index });
      }
    });

    const focusId = focusWorkItemId;
    const paths: Array<{
      id: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      mid: number;
      label: string;
      emphasized: boolean;
    }> = [];

    for (const dependency of snapshot.dependencies) {
      if (linksMode === "selected") {
        if (!focusId) continue;
        if (
          dependency.predecessorWorkItemId !== focusId &&
          dependency.successorWorkItemId !== focusId
        ) {
          continue;
        }
      } else if (linksMode === "critical") {
        if (
          !criticalWorkItemIds.has(dependency.predecessorWorkItemId) ||
          !criticalWorkItemIds.has(dependency.successorWorkItemId)
        ) {
          continue;
        }
      }

      const pred = rowBySourceId.get(dependency.predecessorWorkItemId);
      const succ = rowBySourceId.get(dependency.successorWorkItemId);
      if (!pred || !succ) continue;
      const predBar = projectGanttBarPosition(pred.row, timeline);
      const succBar = projectGanttBarPosition(succ.row, timeline);
      if (!predBar || !succBar) continue;

      const x1 = predBar.left + predBar.width;
      const y1 =
        pred.index * PROJECT_GANTT_ROW_HEIGHT + PROJECT_GANTT_ROW_HEIGHT / 2;
      const x2 = succBar.left;
      const y2 =
        succ.index * PROJECT_GANTT_ROW_HEIGHT + PROJECT_GANTT_ROW_HEIGHT / 2;
      const mid = (x1 + x2) / 2;
      const typeCode =
        WORK_ITEM_DEPENDENCY_TYPE_CODES[dependency.dependencyType];
      const lag =
        dependency.lagBusinessDays && dependency.lagBusinessDays !== 0
          ? ` ${dependency.lagBusinessDays > 0 ? "+" : ""}${dependency.lagBusinessDays}`
          : "";

      paths.push({
        id: dependency.id,
        x1,
        y1,
        x2,
        y2,
        mid,
        label: `${typeCode}${lag}`,
        emphasized: linksMode === "selected" || linksMode === "critical",
      });
    }

    return paths;
  }, [
    linksMode,
    snapshot.dependencies,
    visibleRows,
    timeline,
    focusWorkItemId,
    criticalWorkItemIds,
  ]);

  const showDependencyLabels =
    dependencyPaths.length > 0 && dependencyPaths.length <= 40;
  const showDependencyMarkers = dependencyPaths.length <= LINKS_ALL_SOFT_LIMIT;

  useEffect(() => {
    if (focusedRef.current || !scrollRef.current || chartWidth <= 0) return;
    const focusDate = selectProjectGanttFocusDate(visibleRows, today);
    const offset = projectGanttBarPosition(
      { startDate: focusDate, endDate: focusDate },
      timeline,
    );
    if (offset) {
      const nextLeft = Math.max(0, offset.left - 120);
      scrollRef.current.scrollLeft = nextLeft;
      if (headerScrollRef.current) {
        headerScrollRef.current.scrollLeft = nextLeft;
        pinGanttMonthLabels(headerScrollRef.current, nextLeft);
      }
      focusedRef.current = true;
    }
  }, [visibleRows, timeline, today, chartWidth]);

  useEffect(() => {
    const body = scrollRef.current;
    const header = headerScrollRef.current;
    if (!body || !header) return;
    pinGanttMonthLabels(header, body.scrollLeft);
  }, [monthBands, timeline.width]);

  const canCreateDep =
    Boolean(binding) &&
    snapshot.availableActions.includes("project_gantt.dependency.create") &&
    binding!.fields.dependenciesField != null;
  const canDeleteDep =
    Boolean(binding) &&
    snapshot.availableActions.includes("project_gantt.dependency.delete") &&
    binding!.fields.dependenciesField != null;

  function toggleCollapse(rowId: string) {
    setCollapsed((prev) => {
      const next = new Set(prev ?? defaultCollapsed);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  }

  const collapsibleIds = useMemo(
    () => allRows.filter((row) => row.kind === "stage").map((row) => row.id),
    [allRows],
  );

  function collapseAllGroups() {
    setCollapsed(new Set(collapsibleIds));
  }

  function expandAllGroups() {
    setCollapsed(new Set());
  }

  function openCreateWorkItem() {
    setEditingItem(null);
    setFormOpen(true);
  }

  function openEditWorkItem(row: ProjectGanttRow) {
    if (row.kind !== "work_item" || !row.sourceId) return;
    const item = snapshot.workItems.find((value) => value.id === row.sourceId);
    if (!item) return;
    setEditingItem(item);
    setFormOpen(true);
  }

  function openTask(row: ProjectGanttRow) {
    if (row.kind !== "work_item" || !row.sourceId) return;
    onOpenRecord?.(row.sourceId);
  }

  async function handleCreateDependency() {
    if (!binding || !depSuccessorId || !depPredecessorId) return;
    if (
      wouldCreateDependencyCycle(snapshot.dependencies, {
        predecessorWorkItemId: depPredecessorId,
        successorWorkItemId: depSuccessorId,
      })
    ) {
      toast.error("Зависимости образуют цикл");
      return;
    }
    try {
      await createProjectGanttTaskDependency({
        binding,
        predecessorWorkItemId: depPredecessorId,
        successorWorkItemId: depSuccessorId,
        dependencyType: depType,
      });
      const successor = snapshot.workItems.find(
        (item) => item.id === depSuccessorId,
      );
      if (successor?.startDate && successor.endDate) {
        await rescheduleProjectGanttTaskRecord({
          binding,
          workItemId: successor.id,
          newStartDate: successor.startDate,
          newEndDate: successor.endDate,
        });
      }
      toast.success("Зависимость добавлена");
      setDepOpen(false);
      onChanged?.();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось создать зависимость",
      );
    }
  }

  async function handleDeleteDependency(dependencyId: string) {
    if (!binding) return;
    try {
      await deleteProjectGanttTaskDependency({ binding, dependencyId });
      toast.success("Зависимость удалена");
      onChanged?.();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Не удалось удалить зависимость",
      );
    }
  }

  function syncHeaderScroll() {
    const body = scrollRef.current;
    const header = headerScrollRef.current;
    if (!body || !header) return;
    header.scrollLeft = body.scrollLeft;
    pinGanttMonthLabels(header, body.scrollLeft);
  }

  const taskCount = workRows.length;

  const stageOrder = useMemo(() => {
    const byStage = new Map<string | null, string[]>();
    for (const item of [...snapshot.workItems].sort(
      (left, right) =>
        left.rowOrder - right.rowOrder || left.id.localeCompare(right.id),
    )) {
      const list = byStage.get(item.stageId) ?? [];
      list.push(item.id);
      byStage.set(item.stageId, list);
    }
    return byStage;
  }, [snapshot.workItems]);

  async function moveWorkItem(workItemId: string, direction: "up" | "down") {
    if (!onWorkItemReorder || reorderingId) return;
    setReorderingId(workItemId);
    try {
      await onWorkItemReorder(workItemId, direction);
    } finally {
      setReorderingId(null);
    }
  }

  return (
    <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col gap-2">
      <div className="flex flex-col gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">
              График задач
            </p>
            <p className="text-xs text-muted-foreground">
              {taskCount === 0
                ? "Пока нет задач на проекте"
                : `${taskCountLabel(taskCount)}${binding ? " с вкладки «Задачи»" : ""}`}
              {undatedCount > 0 ? ` · ${undatedCount} без дат` : null}
              {dependencyCount > 0 ? ` · связей ${dependencyCount}` : null}
              {onWorkItemActivate
                ? " · нажмите на задачу, чтобы изменить"
                : null}
              {canReorder ? " · стрелки меняют порядок" : null}
              {!onWorkItemActivate &&
              linksMode === "selected" &&
              !focusWorkItemId &&
              dependencyCount > 0
                ? " · выберите задачу, чтобы увидеть её связи"
                : null}
            </p>
          </div>
          {taskCount > 0 ? (
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-5 rounded-sm bg-[#2563eb]" />
                Задача
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-5 rounded-sm bg-[#b45309]" />
                Критический путь
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-px bg-destructive/80" />
                Сегодня
              </span>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {taskCount > 0 ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Развернуть"
                title="Развернуть"
                onClick={expandAllGroups}
              >
                <UnfoldVertical />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label="Свернуть"
                title="Свернуть"
                onClick={collapseAllGroups}
              >
                <FoldVertical />
              </Button>
            </>
          ) : null}

          {dependencyCount > 0 ? (
            <Select
              value={linksMode}
              onValueChange={(value) =>
                setLinksMode((value as ProjectGanttLinksMode) ?? "selected")
              }
            >
              <SelectTrigger size="sm" className="w-[168px] text-xs">
                <SelectValue placeholder={LINKS_MODE_LABELS[linksMode]}>
                  {LINKS_MODE_LABELS[linksMode]}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {(
                  Object.keys(LINKS_MODE_LABELS) as ProjectGanttLinksMode[]
                ).map((value) => {
                  const label =
                    value === "all" && dependencyCount > LINKS_ALL_SOFT_LIMIT
                      ? `${LINKS_MODE_LABELS[value]} (${dependencyCount})`
                      : LINKS_MODE_LABELS[value];
                  return (
                    <SelectItem key={value} value={value} label={label}>
                      {label}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
          ) : null}

          <Tabs
            value={scale}
            onValueChange={(value) => setScale(value as ProjectGanttScale)}
          >
            <TabsList className="h-8">
              {(Object.keys(SCALE_LABELS) as ProjectGanttScale[]).map(
                (value) => (
                  <TabsTrigger key={value} value={value} className="text-xs">
                    {SCALE_LABELS[value]}
                  </TabsTrigger>
                ),
              )}
            </TabsList>
          </Tabs>

          {comparison.baseline ? (
            <Select
              value={layer}
              onValueChange={(value) =>
                setLayer(value as ProjectGanttLayerMode)
              }
            >
              <SelectTrigger size="sm" className="w-[140px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="fact">Факт</SelectItem>
                <SelectItem value="baseline">Baseline</SelectItem>
                <SelectItem value="combined">Сравнение</SelectItem>
              </SelectContent>
            </Select>
          ) : null}

          <Input
            className="h-8 w-44 text-xs"
            placeholder="Поиск…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />

          {assignees.length > 1 ? (
            <Select
              value={assignee}
              onValueChange={(value) => setAssignee(value ?? "all")}
            >
              <SelectTrigger size="sm" className="w-[150px] text-xs">
                <SelectValue placeholder="Исполнитель" />
              </SelectTrigger>
              <SelectContent>
                {assignees.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value === "all" ? "Все исполнители" : value}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}

          <Select
            value={state}
            onValueChange={(value) =>
              setState(value as ProjectGanttFilterState)
            }
          >
            <SelectTrigger size="sm" className="w-[148px] text-xs">
              <SelectValue>
                {
                  (
                    {
                      all: "Все статусы",
                      active: "Активные",
                      done: "Готовые",
                      overdue: "Просроченные",
                      undated: "Без дат",
                    } as const
                  )[state]
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" label="Все статусы">
                Все статусы
              </SelectItem>
              <SelectItem value="active" label="Активные">
                Активные
              </SelectItem>
              <SelectItem value="done" label="Готовые">
                Готовые
              </SelectItem>
              <SelectItem value="overdue" label="Просроченные">
                Просроченные
              </SelectItem>
              <SelectItem value="undated" label="Без дат">
                Без дат
              </SelectItem>
            </SelectContent>
          </Select>

          {entityEditable ? (
            <Button
              type="button"
              size="sm"
              className="h-8"
              onClick={openCreateWorkItem}
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              Задача
            </Button>
          ) : null}
        </div>
      </div>

      {binding && !binding.hasScheduleDates ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-900 dark:text-amber-100">
          <CalendarOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <p>
            У «Задач» нет полей дат начала/окончания — полоски на шкале не
            появятся. Настройте график сущности или добавьте поля дат.
          </p>
        </div>
      ) : null}

      {taskCount === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-card px-6 py-14 text-center">
          <ChartEmptyIcon />
          <div className="space-y-1">
            <p className="text-sm font-medium text-foreground">
              На графике пока пусто
            </p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Создайте задачу здесь или на вкладке «Задачи» — она сразу появится
              в графике.
            </p>
          </div>
          {entityEditable ? (
            <Button type="button" size="sm" onClick={openCreateWorkItem}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Добавить задачу
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          ref={chartCardRef}
          className="flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm"
        >
          <div className="flex border-b border-border bg-muted/35">
            <div
              className="flex shrink-0 items-end gap-1.5 border-r border-border px-2 py-2 text-[11px] font-medium text-muted-foreground"
              style={{ width: leftWidth, height: HEADER_HEIGHT }}
            >
              {canReorder ? <span className="w-4 shrink-0" /> : null}
              <span className="min-w-0 flex-1 tracking-wide uppercase">
                Этап / задача
              </span>
              <span className={DEADLINE_COL}>Срок</span>
              <span
                className={cn(DURATION_COL, "text-right")}
                title="Длительность"
              >
                Дн.
              </span>
              <span className={DEPARTMENT_COL}>Отдел</span>
            </div>
            <div
              ref={headerScrollRef}
              className="relative min-w-0 flex-1 overflow-hidden"
            >
              <div
                className="relative"
                style={{ width: timeline.width, height: HEADER_HEIGHT }}
              >
                {monthBands.map((band) => (
                  <div
                    key={band.key}
                    data-gantt-month=""
                    data-left={band.left}
                    data-width={band.width}
                    className="absolute top-0 overflow-hidden border-l border-border/50 px-2 pt-1 text-[11px] font-medium text-foreground/80"
                    style={{ left: band.left, width: band.width, height: 24 }}
                  >
                    {band.label}
                  </div>
                ))}
                {scale === "month"
                  ? null
                  : ticks.map((tick) => (
                      <div
                        key={tick.date}
                        className="absolute bottom-0 border-l border-border/40 px-1.5 pb-1 text-[10px] text-muted-foreground"
                        style={{ left: tick.left, height: 26 }}
                      >
                        {tick.label}
                      </div>
                    ))}
              </div>
            </div>
          </div>

          <div
            ref={scrollRef}
            className="min-h-0 flex-1 overflow-auto"
            onScroll={syncHeaderScroll}
          >
            <div
              className="flex"
              style={{ minWidth: leftWidth + timeline.width }}
            >
              <div
                className="sticky left-0 z-10 shrink-0 border-r border-border bg-card"
                style={{ width: leftWidth }}
              >
                {visibleRows.map((row) => {
                  const hasChildren = filteredRows.some(
                    (item) => item.parentId === row.id,
                  );
                  const isLinkFocus =
                    row.kind === "work_item" &&
                    row.sourceId != null &&
                    (row.sourceId === pinnedWorkItemId ||
                      row.sourceId === hoveredWorkItemId);
                  const summaryCount = isSummaryRow(row.kind)
                    ? (workItemCountByRow.get(row.id) ?? 0)
                    : 0;
                  const stageItem =
                    row.kind === "work_item" && row.sourceId
                      ? snapshot.workItems.find(
                          (value) => value.id === row.sourceId,
                        )
                      : undefined;
                  const siblings = stageItem
                    ? (stageOrder.get(stageItem.stageId) ?? [])
                    : [];
                  const siblingIndex = row.sourceId
                    ? siblings.indexOf(row.sourceId)
                    : -1;
                  return (
                    <div
                      key={row.id}
                      className={cn(
                        "group/row flex items-center gap-1.5 border-b border-border/60 px-2",
                        row.kind === "stage" && "bg-muted/15",
                        isLinkFocus && "bg-primary/5",
                      )}
                      style={{
                        height: PROJECT_GANTT_ROW_HEIGHT,
                      }}
                      onMouseEnter={() => {
                        if (row.kind === "work_item" && row.sourceId) {
                          setHoveredWorkItemId(row.sourceId);
                        }
                      }}
                      onMouseLeave={() => setHoveredWorkItemId(null)}
                      onClick={() => {
                        if (row.kind !== "work_item" || !row.sourceId) return;
                        if (onWorkItemActivate) {
                          setPinnedWorkItemId(row.sourceId);
                          onWorkItemActivate(row.sourceId);
                          return;
                        }
                        setPinnedWorkItemId((prev) =>
                          prev === row.sourceId ? null : row.sourceId,
                        );
                      }}
                    >
                      {canReorder ? (
                        <div className="flex h-full w-4 shrink-0 flex-col items-center justify-center">
                          {row.kind === "work_item" && row.sourceId ? (
                            <>
                              <button
                                type="button"
                                className="flex h-3.5 w-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                                title="Выше"
                                aria-label={`Выше: ${row.name}`}
                                disabled={
                                  reorderingId != null || siblingIndex <= 0
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void moveWorkItem(row.sourceId!, "up");
                                }}
                              >
                                <ChevronUp className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                className="flex h-3.5 w-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30"
                                title="Ниже"
                                aria-label={`Ниже: ${row.name}`}
                                disabled={
                                  reorderingId != null ||
                                  siblingIndex < 0 ||
                                  siblingIndex >= siblings.length - 1
                                }
                                onClick={(event) => {
                                  event.stopPropagation();
                                  void moveWorkItem(row.sourceId!, "down");
                                }}
                              >
                                <ChevronDown className="h-3 w-3" />
                              </button>
                            </>
                          ) : null}
                        </div>
                      ) : null}

                      <div
                        className="flex min-w-0 flex-1 items-center gap-1"
                        style={{ paddingLeft: row.depth * 12 }}
                      >
                        {hasChildren ? (
                          <button
                            type="button"
                            className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleCollapse(row.id);
                            }}
                          >
                            {!filtersActive && collapsedIds.has(row.id) ? (
                              <ChevronRight className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        ) : (
                          <span className="w-4" />
                        )}

                        <button
                          type="button"
                          className={cn(
                            "min-w-0 flex-1 text-left disabled:cursor-default disabled:opacity-100",
                            row.kind === "work_item" &&
                              (onOpenRecord || onWorkItemActivate) &&
                              "hover:underline",
                          )}
                          onClick={(event) => {
                            if (row.kind !== "work_item" || !row.sourceId)
                              return;
                            if (onWorkItemActivate) {
                              event.stopPropagation();
                              setPinnedWorkItemId(row.sourceId);
                              onWorkItemActivate(row.sourceId);
                              return;
                            }
                            if (onOpenRecord) {
                              openTask(row);
                              return;
                            }
                            if (entityEditable) {
                              openEditWorkItem(row);
                            }
                          }}
                          disabled={
                            row.kind !== "work_item" ||
                            (!onOpenRecord && !canEdit && !onWorkItemActivate)
                          }
                          title={[row.name, row.departmentName]
                            .filter(Boolean)
                            .join(" · ")}
                        >
                          <span
                            className={cn(
                              "block truncate text-[13px] leading-4",
                              row.kind === "stage" && "font-medium",
                              row.isCritical && "text-[#b45309]",
                            )}
                          >
                            {row.name}
                            {row.kind === "stage" && summaryCount > 0 ? (
                              <span className="ml-1.5 font-normal text-muted-foreground">
                                {taskCountLabel(summaryCount)}
                              </span>
                            ) : null}
                          </span>
                        </button>

                        {row.kind === "work_item" && row.sourceId ? (
                          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100">
                            {onOpenRecord ? (
                              <button
                                type="button"
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title="Открыть задачу"
                                onClick={() => openTask(row)}
                              >
                                <ExternalLink className="h-3 w-3" />
                              </button>
                            ) : null}
                            {entityEditable ? (
                              <button
                                type="button"
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title="Редактировать"
                                onClick={() => openEditWorkItem(row)}
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            ) : null}
                            {canCreateDep ? (
                              <button
                                type="button"
                                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                                title="Зависимость"
                                onClick={() => {
                                  setDepSuccessorId(row.sourceId);
                                  setDepPredecessorId("");
                                  setDepType(FINISH_TO_START_DEPENDENCY_TYPE);
                                  setDepOpen(true);
                                }}
                              >
                                <Link2 className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>

                      <span
                        className={cn(
                          DEADLINE_COL,
                          "truncate text-[12px] tabular-nums text-muted-foreground",
                        )}
                      >
                        {formatDeadline(row.startDate, row.endDate, true)}
                      </span>
                      <span
                        className={cn(
                          DURATION_COL,
                          "truncate text-right text-[12px] tabular-nums text-muted-foreground",
                        )}
                      >
                        {row.durationBusinessDays == null
                          ? "—"
                          : row.durationBusinessDays}
                      </span>
                      <span
                        className={cn(
                          DEPARTMENT_COL,
                          "truncate text-[12px] text-muted-foreground",
                        )}
                        title={row.departmentName ?? undefined}
                      >
                        {row.kind === "work_item"
                          ? (row.departmentName ?? "—")
                          : ""}
                      </span>
                    </div>
                  );
                })}
              </div>

              <div className="relative" style={{ width: timeline.width }}>
                {(scale === "month"
                  ? monthBands.map((band) => ({
                      id: band.key,
                      left: band.left,
                    }))
                  : ticks.map((tick) => ({ id: tick.date, left: tick.left }))
                ).map((line) => (
                  <div
                    key={`grid-${line.id}`}
                    className="pointer-events-none absolute top-0 border-l border-border/40"
                    style={{
                      left: line.left,
                      height: visibleRows.length * PROJECT_GANTT_ROW_HEIGHT,
                    }}
                  />
                ))}
                {todayLeft != null ? (
                  <div
                    className="pointer-events-none absolute top-0 z-[1] w-px bg-destructive/80"
                    style={{
                      left: todayLeft,
                      height: visibleRows.length * PROJECT_GANTT_ROW_HEIGHT,
                    }}
                  />
                ) : null}

                {visibleRows.map((row) => {
                  const bar = projectGanttBarPosition(row, timeline);
                  const clickable =
                    row.kind === "work_item" && Boolean(row.sourceId);
                  const summary = isSummaryRow(row.kind);
                  const isLinkFocus =
                    clickable &&
                    row.sourceId != null &&
                    (row.sourceId === pinnedWorkItemId ||
                      row.sourceId === hoveredWorkItemId);
                  return (
                    <div
                      key={row.id}
                      className={cn(
                        "relative border-b border-border/40",
                        row.kind === "stage" && "bg-muted/10",
                        isLinkFocus && "bg-primary/5",
                      )}
                      style={{ height: PROJECT_GANTT_ROW_HEIGHT }}
                      onMouseEnter={() => {
                        if (clickable && row.sourceId) {
                          setHoveredWorkItemId(row.sourceId);
                        }
                      }}
                      onMouseLeave={() => setHoveredWorkItemId(null)}
                    >
                      {bar ? (
                        <button
                          type="button"
                          className={cn(
                            "absolute top-1/2 -translate-y-1/2 rounded-md transition-opacity",
                            summary ? "rounded-sm opacity-70" : "shadow-sm",
                            clickable
                              ? "cursor-pointer hover:opacity-100"
                              : "cursor-default",
                            isLinkFocus
                              ? "opacity-100 ring-2 ring-primary/40"
                              : summary
                                ? "opacity-70"
                                : "opacity-90",
                          )}
                          style={{
                            left: bar.left,
                            width: Math.max(bar.width, 8),
                            height: summary ? 8 : 16,
                            backgroundColor: summary
                              ? "#94a3b8"
                              : (row.statusColor ?? "#3b82f6"),
                          }}
                          title={`${row.name}: ${row.startDate ?? "—"} — ${row.endDate ?? "—"}`}
                          onClick={() => {
                            if (!clickable || !row.sourceId) return;
                            if (onWorkItemActivate) {
                              setPinnedWorkItemId(row.sourceId);
                              onWorkItemActivate(row.sourceId);
                              return;
                            }
                            setPinnedWorkItemId((prev) =>
                              prev === row.sourceId ? null : row.sourceId,
                            );
                            if (onOpenRecord) openTask(row);
                            else if (entityEditable) openEditWorkItem(row);
                          }}
                          disabled={!clickable}
                        />
                      ) : row.kind === "work_item" ? (
                        <div className="absolute inset-y-0 left-3 flex items-center">
                          <span className="text-[10px] text-muted-foreground/70">
                            укажите даты
                          </span>
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {dependencyPaths.length > 0 ? (
                  <svg
                    className="pointer-events-none absolute inset-0"
                    width={timeline.width}
                    height={visibleRows.length * PROJECT_GANTT_ROW_HEIGHT}
                  >
                    <defs>
                      <marker
                        id="gantt-arrow"
                        markerWidth="6"
                        markerHeight="6"
                        refX="5"
                        refY="3"
                        orient="auto"
                      >
                        <path
                          d="M0,0 L6,3 L0,6 Z"
                          className="fill-muted-foreground/70"
                        />
                      </marker>
                    </defs>
                    {dependencyPaths.map((path) => (
                      <g key={path.id}>
                        <path
                          d={`M ${path.x1} ${path.y1} C ${path.mid} ${path.y1}, ${path.mid} ${path.y2}, ${path.x2} ${path.y2}`}
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={path.emphasized ? 1.5 : 1}
                          className={
                            path.emphasized
                              ? "text-primary/70"
                              : "text-muted-foreground/45"
                          }
                          markerEnd={
                            showDependencyMarkers
                              ? "url(#gantt-arrow)"
                              : undefined
                          }
                        />
                        {showDependencyLabels ? (
                          <text
                            x={path.mid}
                            y={(path.y1 + path.y2) / 2 - 4}
                            className="fill-muted-foreground text-[9px]"
                            textAnchor="middle"
                          >
                            {path.label}
                          </text>
                        ) : null}
                      </g>
                    ))}
                  </svg>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      )}

      {canDeleteDep && snapshot.dependencies.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {snapshot.dependencies.slice(0, 12).map((dependency) => {
            const pred = snapshot.workItems.find(
              (item) => item.id === dependency.predecessorWorkItemId,
            );
            const succ = snapshot.workItems.find(
              (item) => item.id === dependency.successorWorkItemId,
            );
            return (
              <button
                key={dependency.id}
                type="button"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
                onClick={() => void handleDeleteDependency(dependency.id)}
                title="Удалить зависимость"
              >
                {pred?.name ?? "?"} → {succ?.name ?? "?"}
                <Trash2 className="h-3 w-3" />
              </button>
            );
          })}
        </div>
      ) : null}

      <Dialog open={depOpen} onOpenChange={setDepOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Добавить зависимость</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <Select
              value={depPredecessorId}
              onValueChange={(value) => setDepPredecessorId(value ?? "")}
            >
              <SelectTrigger>
                <SelectValue placeholder="Предшественник" />
              </SelectTrigger>
              <SelectContent>
                {snapshot.workItems
                  .filter((item) => item.id !== depSuccessorId)
                  .map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <Select
              value={depType}
              onValueChange={(value) =>
                setDepType(value as WorkItemDependencyType)
              }
            >
              <SelectTrigger>
                <SelectValue>
                  {WORK_ITEM_DEPENDENCY_TYPE_LABELS[depType]}
                </SelectValue>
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
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDepOpen(false)}
            >
              Отмена
            </Button>
            <Button
              type="button"
              disabled={!depPredecessorId}
              onClick={() => void handleCreateDependency()}
            >
              Добавить
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {formOpen && binding ? (
        <WorkItemFormDialog
          key={editingItem?.id ?? "new"}
          open={formOpen}
          onOpenChange={setFormOpen}
          binding={binding}
          workItem={editingItem}
          onSaved={() => {
            onChanged?.();
          }}
        />
      ) : null}
    </div>
  );
}

function ChartEmptyIcon() {
  return (
    <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
      <CalendarOff className="size-5" aria-hidden />
    </span>
  );
}
