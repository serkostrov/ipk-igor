import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronLeft,
  ChevronRight,
  Clock3,
  Lock,
  RotateCcw,
  Search,
  Table2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { AppLocationLink, RecordLink } from "@/shared/ui/app-location-link";
import { Button } from "@/shared/ui/button";
import { taskLocation } from "@/shared/lib/navigation";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { ClearableFilter } from "@/shared/ui/filter-controls";
import {
  automationTasksScope,
  filterAutomationTasksForRole,
  useCanDeleteAutomationTasks,
  useCurrentRole,
  viewerAutomationAssigneeUserIds,
} from "@/entities/access";
import {
  deleteAutomationTask,
  fetchAutomationTasks,
  isAutomationSilentTaskKind,
  registerOverdueAutomationTasksRpc,
  subscribeAutomationTasks,
  type AutomationTask,
  type AutomationTaskStatus,
} from "@/entities/automation";
import { getAutomationErrorMessage } from "@/shared/lib/error-message";
import {
  DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  ENTITY_TABLE_PAGE_SIZES,
  ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
  getEntityRecordById,
  getSystemUserName,
  isEntityNameField,
  isEntityTablePageSize,
  parseEntityTablePageSize,
  resolveRelationRecordLabel,
  useCurrentUserRecordId,
  useEntityConfig,
  useEntityValueContext,
  type EntityTablePageSize,
} from "@/entities/entity";
import { useSessionUser } from "@/entities/session";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { cn } from "@/shared/lib/cn";
import { isEmptyRichText, richTextToPlainText } from "@/shared/lib/rich-text";
import { deptCalcApprovalDisplayDescription } from "@/features/hardcode";
import { automationTaskStatusLabel } from "../lib/task-status-label";
import {
  resolveTaskAssigneeName,
  resolveTaskLeadManagerName,
} from "../lib/task-people";

const EMPTY_TASKS: AutomationTask[] = [];
const ALL_OPTION = "__all__";
const NONE_ASSIGNEE = "__none__";

const headClass =
  "h-9 border-b border-border bg-foreground/[0.045] px-3 text-[11px] font-semibold tracking-wide text-foreground/65 uppercase";

const filterControlClass = "h-8 w-full min-w-0 text-sm";
const filterSearchClass = cn(
  filterControlClass,
  "box-border py-0 leading-none md:text-sm",
);

type StatusFilter = "active" | AutomationTaskStatus | "all";

const STATUS_LABELS: Record<AutomationTaskStatus, string> = {
  pending: "Ожидает",
  returned: "На доработке",
  completed: "Завершена",
  cancelled: "Отменена",
};

const STATUS_FILTER_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "active", label: "Активные" },
  { value: "pending", label: STATUS_LABELS.pending },
  { value: "returned", label: STATUS_LABELS.returned },
  { value: "completed", label: STATUS_LABELS.completed },
  { value: "cancelled", label: STATUS_LABELS.cancelled },
  { value: "all", label: "Все" },
];

const STATUS_FILTER_GROUPS: Array<{
  label: string;
  values: StatusFilter[];
}> = [
  { label: "Сводка", values: ["active"] },
  {
    label: "По статусу",
    values: ["pending", "returned", "completed", "cancelled"],
  },
  { label: "Все", values: ["all"] },
];

function FilterValueLabel({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 truncate">
      <span className="shrink-0 text-muted-foreground">{label}:</span>
      <span className="min-w-0 truncate">{value}</span>
    </span>
  );
}

function getVisiblePages(current: number, total: number) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }

  const pages = new Set<number>([1, total, current]);
  for (const offset of [-1, 1]) {
    const next = current + offset;
    if (next > 1 && next < total) pages.add(next);
  }
  if (current <= 3) {
    pages.add(2);
    pages.add(3);
    pages.add(4);
  }
  if (current >= total - 2) {
    pages.add(total - 1);
    pages.add(total - 2);
    pages.add(total - 3);
  }

  const sorted = [...pages].sort((a, b) => a - b);
  const result: Array<number | "ellipsis"> = [];
  for (const page of sorted) {
    const prev = result[result.length - 1];
    if (typeof prev === "number" && page - prev > 1) {
      result.push("ellipsis");
    }
    result.push(page);
  }
  return result;
}

function TablePagination({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
}: {
  page: number;
  pageSize: EntityTablePageSize;
  total: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: EntityTablePageSize) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const from = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const to = Math.min(currentPage * pageSize, total);
  const visiblePages = getVisiblePages(currentPage, totalPages);

  return (
    <div className="flex h-9 shrink-0 flex-wrap items-center justify-between gap-x-3 border-t border-border bg-muted px-3">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <span className="shrink-0">На странице</span>
        <Select
          value={String(pageSize)}
          onValueChange={(next) => {
            const size = Number(next);
            if (isEntityTablePageSize(size)) onPageSizeChange(size);
          }}
        >
          <SelectTrigger
            size="sm"
            className="h-7 w-[3.75rem] px-2 text-[11px]"
            aria-label="Записей на странице"
          >
            <SelectValue>{pageSize}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {ENTITY_TABLE_PAGE_SIZES.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="tabular-nums">
          {total === 0 ? "0 записей" : `${from}–${to} из ${total}`}
        </span>
      </div>

      <div className="flex items-center gap-0.5">
        <Button
          type="button"
          variant="default"
          size="icon-sm"
          className="size-7"
          disabled={currentPage <= 1}
          aria-label="Предыдущая страница"
          onClick={() => onPageChange(currentPage - 1)}
        >
          <ChevronLeft className="size-3.5" />
        </Button>
        {visiblePages.map((item, index) =>
          item === "ellipsis" ? (
            <span
              key={`ellipsis-${index}`}
              className="flex size-7 items-center justify-center text-[11px] text-muted-foreground"
              aria-hidden
            >
              …
            </span>
          ) : (
            <Button
              key={item}
              type="button"
              variant="ghost"
              size="icon-sm"
              className={cn(
                "size-7 text-[11px] tabular-nums text-foreground hover:bg-transparent hover:text-foreground",
                item === currentPage && "font-semibold",
              )}
              aria-label={`Страница ${item}`}
              aria-current={item === currentPage ? "page" : undefined}
              onClick={() => onPageChange(item)}
            >
              {item}
            </Button>
          ),
        )}
        <Button
          type="button"
          variant="default"
          size="icon-sm"
          className="size-7"
          disabled={currentPage >= totalPages}
          aria-label="Следующая страница"
          onClick={() => onPageChange(currentPage + 1)}
        >
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

async function taskRecordTitle(
  entities: ReturnType<typeof useEntityConfig>["entities"],
  task: AutomationTask,
) {
  const entity = entities.find((item) => item.id === task.entityId);
  if (!entity) return null;
  const record = await getEntityRecordById(entity, task.recordId);
  const nameField = entity.fields.find((field) => isEntityNameField(field));
  const raw = nameField ? (record?.values[nameField.id] ?? "").trim() : "";
  if (raw && raw !== task.recordId && !raw.startsWith("record-")) {
    return raw;
  }
  if (raw && raw !== task.recordId && raw.startsWith("record-")) {
    const resolved = resolveRelationRecordLabel(entity, raw)?.trim() ?? "";
    if (
      resolved &&
      resolved !== "Без названия" &&
      !resolved.startsWith("record-")
    ) {
      return resolved;
    }
  }
  const fromRelation = resolveRelationRecordLabel(entity, task.recordId);
  if (
    fromRelation &&
    fromRelation !== "Без названия" &&
    fromRelation !== task.recordId &&
    !fromRelation.startsWith("record-")
  ) {
    return fromRelation;
  }
  return raw ? "Без названия" : null;
}

function StatusBadge({ task }: { task: AutomationTask }) {
  const status = task.status;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        status === "pending" && "bg-primary/10 text-primary",
        status === "returned" &&
          "bg-amber-500/10 text-amber-700 dark:text-amber-400",
        status === "completed" && "bg-muted text-muted-foreground",
        status === "cancelled" && "bg-muted text-muted-foreground",
      )}
    >
      {automationTaskStatusLabel(task)}
    </span>
  );
}

export function TaskTableView({
  onOpenTask,
  onOpenRecord,
}: {
  onOpenTask: (taskId: string) => void;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const { entities } = useEntityConfig();
  const valueContext = useEntityValueContext();
  const role = useCurrentRole();
  const sessionUser = useSessionUser();
  const userRecordId = useCurrentUserRecordId();
  const canDelete = useCanDeleteAutomationTasks();
  const [tasks, setTasks] = useState<AutomationTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AutomationTask | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [entityFilter, setEntityFilter] = useState(ALL_OPTION);
  const [recordFilter, setRecordFilter] = useState(ALL_OPTION);
  const [assigneeFilter, setAssigneeFilter] = useState(ALL_OPTION);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useLocalStorageState(
    ENTITY_TABLE_PAGE_SIZE_STORAGE_KEY,
    parseEntityTablePageSize,
    DEFAULT_ENTITY_TABLE_PAGE_SIZE,
  );

  const reload = useCallback(() => {
    setReloadToken((token) => token + 1);
  }, []);

  // null = role not ready; string[] = «Только свои»; undefined = full queue.
  const ownAssigneeIds = useMemo(() => {
    if (!role) return null;
    if (automationTasksScope(role) !== "own") return undefined;
    return viewerAutomationAssigneeUserIds({
      authUserId: sessionUser?.id,
      userRecordId,
    });
  }, [role, sessionUser?.id, userRecordId]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        setLoading(true);
        setError(null);
        try {
          // Role not resolved yet — do not fetch the global queue.
          if (ownAssigneeIds === null) {
            if (!cancelled) setTasks([]);
            return;
          }
          // «Только свои»: ask the API for this assignee only
          // (auth id + Users record), do not pull every open task.
          if (Array.isArray(ownAssigneeIds) && ownAssigneeIds.length === 0) {
            if (!cancelled) setTasks([]);
            return;
          }
          const status =
            statusFilter === "active"
              ? (["pending", "returned"] as AutomationTaskStatus[])
              : statusFilter === "all"
                ? undefined
                : statusFilter;
          const next = await fetchAutomationTasks({
            ...(status ? { status } : {}),
            ...(Array.isArray(ownAssigneeIds)
              ? { assigneeUserIds: ownAssigneeIds }
              : {}),
          });
          if (!cancelled) setTasks(next);
        } catch (err: unknown) {
          if (!cancelled) {
            setError(
              err instanceof Error
                ? err.message
                : "Не удалось загрузить задачи",
            );
          }
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [reloadToken, statusFilter, ownAssigneeIds]);

  // Mark overdue tasks once on mount — not inside the reload path, where the
  // write would echo back via realtime and retrigger an endless reload loop.
  useEffect(() => {
    void registerOverdueAutomationTasksRpc().catch(() => null);
  }, []);

  useEffect(() => {
    return subscribeAutomationTasks(() => {
      setReloadToken((token) => token + 1);
    });
  }, []);

  const visible = useAsyncValue(
    async () =>
      (
        await filterAutomationTasksForRole(role, tasks, {
          authUserId: sessionUser?.id ?? null,
          userRecordId,
          entities,
          valueContext,
        })
      ).filter((task) => !isAutomationSilentTaskKind(task.config.kind)),
    [role, tasks, sessionUser?.id, userRecordId, entities, valueContext],
  );
  if (visible.status === "error") throw visible.error;
  const scopedTasks = visible.status === "ready" ? visible.value : EMPTY_TASKS;

  const meta = useAsyncValue(async () => {
    const map = new Map<
      string,
      { recordTitle: string | null; leadManager: string | null }
    >();
    await Promise.all(
      scopedTasks.map(async (task) => {
        const entity = entities.find((item) => item.id === task.entityId);
        const record = entity
          ? await getEntityRecordById(entity, task.recordId)
          : undefined;
        const [recordTitle, leadManager] = await Promise.all([
          taskRecordTitle(entities, task),
          resolveTaskLeadManagerName(entities, entity, record),
        ]);
        map.set(task.id, { recordTitle, leadManager });
      }),
    );
    return map;
  }, [scopedTasks, entities]);
  if (meta.status === "error") throw meta.error;
  const taskMeta = useMemo(
    () =>
      meta.status === "ready"
        ? meta.value
        : new Map<
            string,
            { recordTitle: string | null; leadManager: string | null }
          >(),
    [meta],
  );

  const entityOptions = useMemo(() => {
    const ids = new Set(scopedTasks.map((task) => task.entityId));
    return entities
      .filter((entity) => ids.has(entity.id))
      .map((entity) => ({
        id: entity.id,
        label: entity.namePlural?.trim() || entity.name,
      }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [scopedTasks, entities]);

  const recordOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const task of scopedTasks) {
      if (entityFilter !== ALL_OPTION && task.entityId !== entityFilter) {
        continue;
      }
      if (seen.has(task.recordId)) continue;
      seen.set(
        task.recordId,
        taskMeta.get(task.id)?.recordTitle ?? "Без названия",
      );
    }
    return [...seen.entries()]
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
  }, [scopedTasks, taskMeta, entityFilter]);

  const assigneeOptions = useMemo(() => {
    const seen = new Map<string, string>();
    let hasNone = false;
    for (const task of scopedTasks) {
      if (!task.assigneeUserId) {
        hasNone = true;
        continue;
      }
      if (seen.has(task.assigneeUserId)) continue;
      seen.set(
        task.assigneeUserId,
        getSystemUserName(entities, task.assigneeUserId) ?? "Без имени",
      );
    }
    const named = [...seen.entries()]
      .map(([id, label]) => ({ id, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "ru"));
    return { named, hasNone };
  }, [scopedTasks, entities]);

  const effectiveEntityFilter =
    entityFilter === ALL_OPTION ||
    entityOptions.some((item) => item.id === entityFilter)
      ? entityFilter
      : ALL_OPTION;

  const effectiveRecordFilter =
    recordFilter === ALL_OPTION ||
    recordOptions.some((item) => item.id === recordFilter)
      ? recordFilter
      : ALL_OPTION;

  const effectiveAssigneeFilter =
    assigneeFilter === ALL_OPTION
      ? ALL_OPTION
      : assigneeFilter === NONE_ASSIGNEE
        ? assigneeOptions.hasNone
          ? NONE_ASSIGNEE
          : ALL_OPTION
        : assigneeOptions.named.some((item) => item.id === assigneeFilter)
          ? assigneeFilter
          : ALL_OPTION;

  const filtered = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase("ru");
    return scopedTasks.filter((task) => {
      if (
        effectiveEntityFilter !== ALL_OPTION &&
        task.entityId !== effectiveEntityFilter
      ) {
        return false;
      }
      if (
        effectiveRecordFilter !== ALL_OPTION &&
        task.recordId !== effectiveRecordFilter
      ) {
        return false;
      }
      if (effectiveAssigneeFilter === NONE_ASSIGNEE) {
        if (task.assigneeUserId) return false;
      } else if (
        effectiveAssigneeFilter !== ALL_OPTION &&
        task.assigneeUserId !== effectiveAssigneeFilter
      ) {
        return false;
      }
      if (!needle) return true;
      const entity = entities.find((item) => item.id === task.entityId);
      const info = taskMeta.get(task.id);
      const recordTitle = info?.recordTitle ?? "";
      const assignee = resolveTaskAssigneeName(entities, task) ?? "";
      const leadManager = info?.leadManager ?? "";
      const haystack = [
        task.name,
        task.description,
        entity?.name ?? "",
        recordTitle,
        assignee,
        leadManager,
        automationTaskStatusLabel(task),
        String(task.stepOrder),
      ]
        .join(" ")
        .toLocaleLowerCase("ru");
      return haystack.includes(needle);
    });
  }, [
    scopedTasks,
    search,
    entities,
    taskMeta,
    effectiveEntityFilter,
    effectiveRecordFilter,
    effectiveAssigneeFilter,
  ]);

  const paginationResetKey = `${search}|${statusFilter}|${effectiveEntityFilter}|${effectiveRecordFilter}|${effectiveAssigneeFilter}|${pageSize}`;
  const [activePaginationKey, setActivePaginationKey] =
    useState(paginationResetKey);

  let effectivePage = page;
  if (activePaginationKey !== paginationResetKey) {
    setActivePaginationKey(paginationResetKey);
    setPage(1);
    effectivePage = 1;
  }

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const currentPage = Math.min(Math.max(1, effectivePage), totalPages);
  const pageItems = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage, pageSize]);

  const statusDisplay =
    STATUS_FILTER_OPTIONS.find((item) => item.value === statusFilter)?.label ??
    "Все";
  const entityDisplay =
    effectiveEntityFilter === ALL_OPTION
      ? "все"
      : (entityOptions.find((item) => item.id === effectiveEntityFilter)
          ?.label ?? "все");
  const recordDisplay =
    effectiveRecordFilter === ALL_OPTION
      ? "все"
      : (recordOptions.find((item) => item.id === effectiveRecordFilter)
          ?.label ?? "все");
  const assigneeDisplay =
    effectiveAssigneeFilter === ALL_OPTION
      ? "все"
      : effectiveAssigneeFilter === NONE_ASSIGNEE
        ? "Без исполнителя"
        : (assigneeOptions.named.find(
            (item) => item.id === effectiveAssigneeFilter,
          )?.label ?? "все");

  const hasExtraFilters =
    search.trim().length > 0 ||
    effectiveEntityFilter !== ALL_OPTION ||
    effectiveRecordFilter !== ALL_OPTION ||
    effectiveAssigneeFilter !== ALL_OPTION ||
    statusFilter !== "active";

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="grid shrink-0 grid-cols-2 items-center gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
        <div className="col-span-2 flex h-8 items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            className="size-8 shrink-0"
            aria-label="Обновить"
            title="Обновить"
            onClick={reload}
          >
            <RotateCcw className="size-3.5" aria-hidden />
          </Button>
          <div className="relative h-8 min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Поиск задач"
              aria-label="Поиск задач"
              className={cn(filterSearchClass, "absolute inset-0 pl-8")}
            />
          </div>
        </div>

        <ClearableFilter
          label="Сущность"
          active={effectiveEntityFilter !== ALL_OPTION}
          onClear={() => {
            setEntityFilter(ALL_OPTION);
            setRecordFilter(ALL_OPTION);
          }}
        >
          <Select
            value={effectiveEntityFilter}
            onValueChange={(next) => {
              setEntityFilter(next ?? ALL_OPTION);
              setRecordFilter(ALL_OPTION);
            }}
          >
            <SelectTrigger
              size="sm"
              className={filterControlClass}
              aria-label="Фильтр: Сущность"
            >
              <SelectValue>
                <FilterValueLabel label="Сущность" value={entityDisplay} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_OPTION}>Все</SelectItem>
              {entityOptions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ClearableFilter>

        <ClearableFilter
          label="Запись"
          active={effectiveRecordFilter !== ALL_OPTION}
          onClear={() => setRecordFilter(ALL_OPTION)}
        >
          <Select
            value={effectiveRecordFilter}
            onValueChange={(next) => setRecordFilter(next ?? ALL_OPTION)}
          >
            <SelectTrigger
              size="sm"
              className={filterControlClass}
              aria-label="Фильтр: Запись"
            >
              <SelectValue>
                <FilterValueLabel label="Запись" value={recordDisplay} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_OPTION}>Все</SelectItem>
              {recordOptions.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ClearableFilter>

        <ClearableFilter
          label="Исполнитель"
          active={effectiveAssigneeFilter !== ALL_OPTION}
          onClear={() => setAssigneeFilter(ALL_OPTION)}
        >
          <Select
            value={effectiveAssigneeFilter}
            onValueChange={(next) => setAssigneeFilter(next ?? ALL_OPTION)}
          >
            <SelectTrigger
              size="sm"
              className={filterControlClass}
              aria-label="Фильтр: Исполнитель"
            >
              <SelectValue>
                <FilterValueLabel label="Исполнитель" value={assigneeDisplay} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_OPTION}>Все</SelectItem>
              {assigneeOptions.hasNone ? (
                <SelectItem value={NONE_ASSIGNEE}>Без исполнителя</SelectItem>
              ) : null}
              {assigneeOptions.named.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </ClearableFilter>

        <ClearableFilter
          label="Статус"
          active={statusFilter !== "active"}
          onClear={() => setStatusFilter("active")}
        >
          <Select
            value={statusFilter}
            onValueChange={(next) => {
              const value = (next ?? "active") as StatusFilter;
              setStatusFilter(value);
            }}
          >
            <SelectTrigger
              size="sm"
              className={filterControlClass}
              aria-label="Фильтр: Статус"
            >
              <SelectValue>
                <FilterValueLabel label="Статус" value={statusDisplay} />
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTER_GROUPS.map((group) => (
                <SelectGroup key={group.label}>
                  <SelectLabel>{group.label}</SelectLabel>
                  {group.values.map((value) => {
                    const item = STATUS_FILTER_OPTIONS.find(
                      (option) => option.value === value,
                    );
                    if (!item) return null;
                    return (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    );
                  })}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </ClearableFilter>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        {loading ? (
          <div className="flex flex-1 items-center justify-center px-6 py-16 text-sm text-muted-foreground">
            Загрузка…
          </div>
        ) : error ? (
          <div className="flex flex-1 items-center justify-center px-6 py-16 text-sm text-destructive">
            {error}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center">
            <span className="flex size-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
              <Table2 className="size-4" aria-hidden />
            </span>
            <div className="flex flex-col gap-0.5">
              <p className="text-sm font-medium">
                {hasExtraFilters
                  ? "Нет задач по фильтру"
                  : "Нет активных задач"}
              </p>
              <p className="text-xs text-muted-foreground">
                {hasExtraFilters
                  ? "Измените поиск или фильтры"
                  : "Новые задачи появятся здесь при запуске процессов"}
              </p>
            </div>
          </div>
        ) : (
          <>
            <div className="min-h-0 min-w-0 flex-1 overflow-auto">
              <Table className="min-w-[68rem] table-fixed text-[13px]">
                <colgroup>
                  <col style={{ width: "28%" }} />
                  <col style={{ width: "12%" }} />
                  <col style={{ width: "12%" }} />
                  <col style={{ width: "14%" }} />
                  <col style={{ width: "14%" }} />
                  <col className="w-16" />
                  <col className="w-36" />
                  <col className="w-36" />
                  {canDelete ? <col className="w-12" /> : null}
                </colgroup>
                <TableHeader className="sticky top-0 z-10">
                  <TableRow className="border-0 hover:bg-transparent">
                    <TableHead className={headClass}>Название</TableHead>
                    <TableHead className={headClass}>Запись</TableHead>
                    <TableHead className={headClass}>Сущность</TableHead>
                    <TableHead className={headClass}>Исполнитель</TableHead>
                    <TableHead className={headClass}>Менеджер</TableHead>
                    <TableHead className={cn(headClass, "text-center")}>
                      Шаг
                    </TableHead>
                    <TableHead className={headClass}>Статус</TableHead>
                    <TableHead className={headClass}>Срок</TableHead>
                    {canDelete ? (
                      <TableHead className={cn(headClass, "w-12 px-1")}>
                        <span className="sr-only">Действия</span>
                      </TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody className="[&_tr:last-child]:border-b">
                  {pageItems.map((task) => {
                    const entity = entities.find(
                      (item) => item.id === task.entityId,
                    );
                    const info = taskMeta.get(task.id);
                    const recordTitle = info?.recordTitle ?? null;
                    const assignee = resolveTaskAssigneeName(entities, task);
                    const leadManager = info?.leadManager ?? null;
                    const entityLabel =
                      entity?.namePlural?.trim() || entity?.name || "—";
                    const visibleDescription =
                      deptCalcApprovalDisplayDescription(task.description);
                    const description = isEmptyRichText(visibleDescription)
                      ? ""
                      : richTextToPlainText(visibleDescription);
                    return (
                      <TableRow
                        key={task.id}
                        className="cursor-pointer border-border/70 hover:bg-muted/35"
                        onClick={() => onOpenTask(task.id)}
                      >
                        <TableCell className="px-3 py-2.5">
                          <div className="flex min-w-0 items-start gap-2">
                            {task.isBlocking ? (
                              <Lock
                                className="mt-0.5 size-3.5 shrink-0 text-primary"
                                aria-label="Блокирует переход"
                              />
                            ) : (
                              <Clock3
                                className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/70"
                                aria-hidden
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <AppLocationLink
                                location={taskLocation(task.id)}
                                onNavigate={() => onOpenTask(task.id)}
                                onClick={(event) => event.stopPropagation()}
                                className="block truncate font-medium tracking-tight text-foreground"
                                title={task.name}
                              >
                                {task.name}
                              </AppLocationLink>
                              {description ? (
                                <p
                                  className="mt-0.5 truncate text-[11px] leading-snug text-muted-foreground"
                                  title={description}
                                >
                                  {description}
                                </p>
                              ) : null}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          {recordTitle && onOpenRecord ? (
                            <RecordLink
                              entityId={task.entityId}
                              recordId={task.recordId}
                              title={recordTitle}
                              onNavigate={() =>
                                onOpenRecord(task.entityId, task.recordId)
                              }
                              onClick={(event) => event.stopPropagation()}
                              className="block max-w-full truncate font-medium text-primary underline-offset-2 hover:underline"
                            >
                              {recordTitle}
                            </RecordLink>
                          ) : (
                            <span
                              className="block truncate text-muted-foreground"
                              title={recordTitle ?? undefined}
                            >
                              {recordTitle ?? "—"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className="truncate px-3 py-2.5 text-muted-foreground"
                          title={entityLabel}
                        >
                          {entityLabel}
                        </TableCell>
                        <TableCell
                          className="truncate px-3 py-2.5"
                          title={assignee ?? undefined}
                        >
                          {assignee ?? (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell
                          className="truncate px-3 py-2.5"
                          title={leadManager ?? undefined}
                        >
                          {leadManager ?? (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="px-3 py-2.5 text-center tabular-nums text-muted-foreground">
                          {task.stepOrder}
                        </TableCell>
                        <TableCell className="px-3 py-2.5">
                          <StatusBadge task={task} />
                        </TableCell>
                        <TableCell className="px-3 py-2.5 tabular-nums text-muted-foreground">
                          {task.dueAt
                            ? formatTimestampDisplay(task.dueAt)
                            : "—"}
                        </TableCell>
                        {canDelete ? (
                          <TableCell className="px-1 py-2.5">
                            <div
                              className="flex justify-end"
                              onClick={(event) => event.stopPropagation()}
                            >
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-muted-foreground hover:text-destructive"
                                aria-label="Удалить задачу"
                                title="Удалить задачу"
                                onClick={() => setPendingDelete(task)}
                              >
                                <Trash2 className="size-3.5" aria-hidden />
                              </Button>
                            </div>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <TablePagination
              page={currentPage}
              pageSize={pageSize}
              total={filtered.length}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
            />
          </>
        )}
      </div>

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
        title="Удалить задачу?"
        description={
          pendingDelete
            ? `Задача «${pendingDelete.name}» будет удалена без возможности восстановления.`
            : "Задача будет удалена без возможности восстановления."
        }
        confirmLabel={deleting ? "Удаление…" : "Удалить"}
        confirmDisabled={deleting}
        onConfirm={async () => {
          if (!pendingDelete || deleting) return;
          setDeleting(true);
          try {
            await deleteAutomationTask(pendingDelete.id);
            setTasks((current) =>
              current.filter((item) => item.id !== pendingDelete.id),
            );
            setPendingDelete(null);
            toast.success("Задача удалена");
          } catch (err: unknown) {
            toast.error(
              getAutomationErrorMessage(err, "Не удалось удалить задачу"),
            );
            throw err;
          } finally {
            setDeleting(false);
          }
        }}
      />
    </div>
  );
}
