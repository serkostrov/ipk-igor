/**
 * The register table. A transfer is one line of it. A line tied to other
 * records — a transfer, a split, a chain of versions — opens into its
 * details: the records of its group as a tree, with what each version
 * changed, read from the server when the line opens.
 *
 * The table is laid out fixed, by `ddsRegisterLayout`: a column is as wide
 * as the column meta says, whatever the rows hold, so a filter, a page or an
 * opened detail never moves it.
 */

import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronDown,
  ChevronRight,
  GripVertical,
} from "lucide-react";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useLocalStorageState } from "@/shared/hooks/use-local-storage-state";
import { Button } from "@/shared/ui/button";
import { Loader } from "@/shared/ui/loader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/ui/table";
import { cn } from "@/shared/lib/cn";
import { pluralRu } from "@/shared/lib/plural";
import { formatMoney } from "../../finance-dashboards/lib/format";
import { fetchDdsRegistryGroup } from "../api/registry-api";
import { ddsCorrectionChanges } from "../model/correction";
import {
  DATE_LEAD,
  ddsRegisterLayout,
  type DdsRegisterColumnKey,
} from "../model/columns";
import {
  buildDdsGroupTree,
  ddsChangeSummary,
  ddsLineExpandable,
  type DdsGroupNode,
  type DdsRegistryLine,
} from "../model/group";
import type {
  DdsRegistryColumns,
  DdsRegistryDateSort,
  DdsRegistryRow,
} from "../model/types";
import {
  BADGE_CLASS,
  RegistryRowCells,
  type DdsRowAction,
} from "./RegistryRowCells";

const HEAD_CLASS =
  "relative h-8 select-none border-b border-border bg-card px-2 text-xs";
/** The records inside the opened details of a line. */
const DETAIL_ROW_CLASS = "bg-muted/50";
/** Last clicked row highlight (SCRUM-104). */
const SELECTED_ROW_CLASS = "bg-primary/10 hover:bg-primary/15";
const DETAIL_CELL_CLASS = "px-2 py-1.5 text-xs";
/** The cell padding the lead of a date starts from. */
const CELL_PAD = 8;
const MIN_COLUMN_WIDTH_PX = 56;
const REORDER_COLUMN_WIDTH_PX = 56;
const COLUMN_WIDTHS_STORAGE_KEY = "dds-registry:column-widths:v1";

export type DdsMoveLineInput = {
  recordId: string;
  beforeId: string | null;
  afterId: string | null;
};

function parseColumnWidths(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, number> = {};
  for (const [key, width] of Object.entries(value as Record<string, unknown>)) {
    if (
      typeof width === "number" &&
      Number.isFinite(width) &&
      width >= MIN_COLUMN_WIDTH_PX
    ) {
      out[key] = Math.round(width);
    }
  }
  return out;
}

/** What stands before the date of a record `depth` levels into the details. */
function leadWidth(depth: number): number {
  return (depth + 1) * DATE_LEAD.indentStep;
}

export function DdsRegisterTable({
  entity,
  lines,
  columns,
  visibleColumnKeys,
  dateSort,
  onToggleDateSort,
  sorting,
  /** The first page is still being read: no line has arrived yet. */
  loading,
  expanded,
  onToggle,
  /** Last clicked line/record key to highlight (SCRUM-104). */
  selectedKey,
  onSelect,
  /** Move a line in the global manual order (SCRUM-105). */
  onMoveLine,
  prevRecordId = null,
  nextRecordId = null,
  moving = false,
  /** The menu of a record — of a listed line and of one in the details alike. */
  rowActions,
}: {
  entity: Entity;
  lines: readonly DdsRegistryLine[];
  columns: DdsRegistryColumns;
  visibleColumnKeys: ReadonlySet<DdsRegisterColumnKey>;
  dateSort: DdsRegistryDateSort | null;
  onToggleDateSort: () => void;
  sorting: boolean;
  loading: boolean;
  /** Keys of the open lines. */
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  onMoveLine?: (input: DdsMoveLineInput) => void;
  prevRecordId?: string | null;
  nextRecordId?: string | null;
  moving?: boolean;
  rowActions: (row: DdsRegistryRow) => readonly DdsRowAction[];
}) {
  const layout = ddsRegisterLayout(columns, visibleColumnKeys);
  const columnKeys = layout.columns.map(({ key }) => key);
  const SortIcon =
    dateSort === "asc"
      ? ArrowUp
      : dateSort === "desc"
        ? ArrowDown
        : ArrowUpDown;
  const canReorder = Boolean(onMoveLine);
  const span = layout.columns.length + (canReorder ? 1 : 0);
  const tableRef = useRef<HTMLTableElement>(null);
  const [storedWidths, setStoredWidths] = useLocalStorageState<
    Record<string, number>
  >(COLUMN_WIDTHS_STORAGE_KEY, parseColumnWidths, {});
  const [resizingKey, setResizingKey] = useState<string | null>(null);
  const [liveWidth, setLiveWidth] = useState<number | null>(null);
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    key: string;
    position: "before" | "after";
  } | null>(null);

  useEffect(() => {
    if (!resizingKey) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [resizingKey]);

  function startColumnResize(
    columnKey: string,
    event: ReactPointerEvent<HTMLDivElement>,
  ) {
    event.preventDefault();
    event.stopPropagation();
    const headCell = event.currentTarget.parentElement as HTMLElement | null;
    const startWidth = Math.max(
      MIN_COLUMN_WIDTH_PX,
      Math.round(headCell?.getBoundingClientRect().width ?? 120),
    );
    const startX = event.clientX;
    let latestWidth = startWidth;
    setResizingKey(columnKey);
    setLiveWidth(startWidth);

    const onMove = (moveEvent: PointerEvent) => {
      latestWidth = Math.max(
        MIN_COLUMN_WIDTH_PX,
        Math.round(startWidth + (moveEvent.clientX - startX)),
      );
      setLiveWidth(latestWidth);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setStoredWidths({ ...storedWidths, [columnKey]: latestWidth });
      setResizingKey(null);
      setLiveWidth(null);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function resetColumnWidth(columnKey: string) {
    if (!(columnKey in storedWidths)) return;
    const next = { ...storedWidths };
    delete next[columnKey];
    setStoredWidths(next);
  }

  function moveByStep(index: number, delta: -1 | 1) {
    if (!onMoveLine || moving) return;
    const line = lines[index];
    if (!line) return;
    if (delta === -1) {
      if (index <= 0) return;
      onMoveLine({
        recordId: line.row.id,
        beforeId: index >= 2 ? lines[index - 2].row.id : prevRecordId,
        afterId: lines[index - 1].row.id,
      });
      return;
    }
    if (index >= lines.length - 1) return;
    onMoveLine({
      recordId: line.row.id,
      beforeId: lines[index + 1].row.id,
      afterId:
        index + 2 < lines.length ? lines[index + 2].row.id : nextRecordId,
    });
  }

  function commitDrop(
    sourceKey: string,
    targetKey: string,
    position: "before" | "after",
  ) {
    if (!onMoveLine || moving || sourceKey === targetKey) return;
    const fromIdx = lines.findIndex((item) => item.key === sourceKey);
    const toIdx = lines.findIndex((item) => item.key === targetKey);
    if (fromIdx < 0 || toIdx < 0) return;

    const remaining = lines.filter((_, idx) => idx !== fromIdx);
    const targetInRemaining = remaining.findIndex(
      (item) => item.key === targetKey,
    );
    if (targetInRemaining < 0) return;
    const insertPos =
      position === "before" ? targetInRemaining : targetInRemaining + 1;
    if (insertPos === fromIdx) return;

    const beforeId =
      insertPos > 0 ? remaining[insertPos - 1].row.id : prevRecordId;
    const afterId =
      insertPos < remaining.length ? remaining[insertPos].row.id : nextRecordId;

    onMoveLine({
      recordId: lines[fromIdx].row.id,
      beforeId,
      afterId,
    });
  }

  function handleDragOverRow(
    lineKey: string,
    event: ReactDragEvent<HTMLTableRowElement>,
  ) {
    if (!draggedKey || draggedKey === lineKey || moving) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const position: "before" | "after" =
      event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    setDropTarget((prev) =>
      prev?.key === lineKey && prev.position === position
        ? prev
        : { key: lineKey, position },
    );
  }

  const totalBaseMinWidth =
    layout.minWidth + (canReorder ? REORDER_COLUMN_WIDTH_PX : 0);

  const resolvedColumns = layout.columns.map((column) => {
    const customWidth =
      resizingKey === column.key && liveWidth != null
        ? liveWidth
        : storedWidths[column.key];
    let widthStyle: string | undefined;
    if (customWidth != null) {
      widthStyle = `${customWidth}px`;
    } else if (column.width?.endsWith("%") && canReorder) {
      const pct = Number.parseFloat(column.width);
      widthStyle = `${((pct * layout.minWidth) / totalBaseMinWidth).toFixed(2)}%`;
    } else {
      widthStyle = column.width ?? undefined;
    }
    return {
      ...column,
      widthStyle,
      customPx: customWidth ?? null,
    };
  });

  const extraMinWidth = resolvedColumns.reduce(
    (sum, col) =>
      sum + (col.customPx != null ? Math.max(0, col.customPx - 120) : 0),
    0,
  );

  return (
    <Table
      ref={tableRef}
      aria-busy={loading || sorting}
      className="table-fixed"
      containerClassName="overflow-visible"
      style={{
        minWidth: totalBaseMinWidth + extraMinWidth,
      }}
    >
      <colgroup>
        {canReorder ? (
          <col style={{ width: `${REORDER_COLUMN_WIDTH_PX}px` }} />
        ) : null}
        {resolvedColumns.map((column) => (
          <col
            key={column.key}
            style={column.widthStyle ? { width: column.widthStyle } : undefined}
          />
        ))}
      </colgroup>
      <TableHeader className="sticky top-0 z-10">
        <TableRow className="border-0 hover:bg-transparent">
          {canReorder ? (
            <TableHead className={cn(HEAD_CLASS, "px-1 text-center")}>
              <span className="sr-only">Порядок</span>
            </TableHead>
          ) : null}
          {resolvedColumns.map((column) => (
            <TableHead
              key={column.key}
              className={HEAD_CLASS}
              aria-sort={
                column.key === "date"
                  ? dateSort === "asc"
                    ? "ascending"
                    : dateSort === "desc"
                      ? "descending"
                      : "none"
                  : undefined
              }
            >
              {column.key === "actions" ? (
                <span className="sr-only">{column.header}</span>
              ) : (
                <>
                  {column.key === "date" ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="-ml-1.5 max-w-full gap-1 px-1.5 text-xs font-medium"
                      onClick={onToggleDateSort}
                      disabled={moving || loading}
                      aria-label="Сортировать по дате операции"
                    >
                      <span className="truncate">{column.header}</span>
                      <SortIcon className="size-3 shrink-0" aria-hidden />
                    </Button>
                  ) : (
                    <span className="block truncate pr-1">{column.header}</span>
                  )}
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Изменить ширину столбца «${column.header}»`}
                    title="Потяните для изменения ширины (двойной клик — сбросить)"
                    onPointerDown={(event) =>
                      startColumnResize(column.key, event)
                    }
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                      resetColumnWidth(column.key);
                    }}
                    className={cn(
                      "absolute inset-y-0 right-0 z-20 w-2 cursor-col-resize touch-none",
                      "after:absolute after:inset-y-1.5 after:right-0.5 after:w-0.5 after:rounded-full after:transition-colors",
                      resizingKey === column.key
                        ? "after:bg-primary"
                        : "after:bg-transparent hover:after:bg-primary/60",
                    )}
                  />
                </>
              )}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.length === 0 ? (
          <TableRow>
            <TableCell
              colSpan={span}
              className="h-24 text-center text-sm text-muted-foreground"
            >
              {loading ? <Loader label="Загрузка реестра…" /> : "Нет операций"}
            </TableCell>
          </TableRow>
        ) : (
          lines.map((line, index) => {
            const expandable = ddsLineExpandable(line);
            const open = expandable && expanded.has(line.key);
            const selected = selectedKey === line.key;
            const isDragging = draggedKey === line.key;
            const isDropBefore =
              dropTarget?.key === line.key && dropTarget.position === "before";
            const isDropAfter =
              dropTarget?.key === line.key && dropTarget.position === "after";
            return (
              <Fragment key={line.key}>
                <TableRow
                  onClick={() => onSelect?.(line.key)}
                  data-selected={selected ? "true" : undefined}
                  onDragOver={
                    canReorder
                      ? (event) => handleDragOverRow(line.key, event)
                      : undefined
                  }
                  onDrop={
                    canReorder
                      ? (event) => {
                          event.preventDefault();
                          const sourceKey =
                            draggedKey ??
                            event.dataTransfer.getData("text/plain");
                          const position =
                            dropTarget?.key === line.key
                              ? dropTarget.position
                              : "before";
                          setDraggedKey(null);
                          setDropTarget(null);
                          if (sourceKey) {
                            commitDrop(sourceKey, line.key, position);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    "group cursor-pointer",
                    line.row.isArchived && "opacity-60",
                    selected && SELECTED_ROW_CLASS,
                    isDragging && "opacity-40",
                    isDropBefore && "shadow-[inset_0_2px_0_0_var(--primary)]",
                    isDropAfter && "shadow-[inset_0_-2px_0_0_var(--primary)]",
                  )}
                >
                  {canReorder ? (
                    <TableCell
                      className="px-1 py-1 text-muted-foreground"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <div className="flex items-center gap-0.5">
                        <span
                          draggable={!moving}
                          onDragStart={(event) => {
                            if (moving) {
                              event.preventDefault();
                              return;
                            }
                            setDraggedKey(line.key);
                            event.dataTransfer.effectAllowed = "move";
                            event.dataTransfer.setData("text/plain", line.key);
                          }}
                          onDragEnd={() => {
                            setDraggedKey(null);
                            setDropTarget(null);
                          }}
                          title="Перетащите строку для изменения порядка"
                          className={cn(
                            "flex size-5 items-center justify-center rounded-sm text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground",
                            moving
                              ? "cursor-wait opacity-40"
                              : "cursor-grab active:cursor-grabbing",
                          )}
                        >
                          <GripVertical className="size-3.5" aria-hidden />
                        </span>
                        <div className="flex flex-col">
                          <button
                            type="button"
                            disabled={moving || index === 0}
                            aria-label="Переместить строку выше"
                            title="Выше"
                            onClick={() => moveByStep(index, -1)}
                            className="flex size-3.5 items-center justify-center rounded-[2px] text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
                          >
                            <ArrowUp className="size-2.5" aria-hidden />
                          </button>
                          <button
                            type="button"
                            disabled={moving || index === lines.length - 1}
                            aria-label="Переместить строку ниже"
                            title="Ниже"
                            onClick={() => moveByStep(index, 1)}
                            className="flex size-3.5 items-center justify-center rounded-[2px] text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-25"
                          >
                            <ArrowDown className="size-2.5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    </TableCell>
                  ) : null}
                  <RegistryRowCells
                    line={line}
                    columnKeys={columnKeys}
                    showWalletPart={columns.walletPart}
                    dateAction={
                      <LineExpander
                        expandable={expandable}
                        open={open}
                        onToggle={() => onToggle(line.key)}
                      />
                    }
                    actions={rowActions(line.row)}
                  />
                </TableRow>
                {open ? (
                  <LineDetails
                    entity={entity}
                    line={line}
                    columns={columns}
                    columnKeys={columnKeys}
                    span={span}
                    canReorder={canReorder}
                    selectedKey={selectedKey}
                    onSelect={onSelect}
                    rowActions={rowActions}
                  />
                ) : null}
              </Fragment>
            );
          })
        )}
      </TableBody>
    </Table>
  );
}

/**
 * The chevron of an expandable line, rendered immediately after the date so
 * every date stays aligned flush to the left edge of the column.
 */
function LineExpander({
  expandable,
  open,
  onToggle,
}: {
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  if (!expandable) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="size-5 shrink-0 text-muted-foreground"
      aria-expanded={open}
      aria-label={open ? "Свернуть детали" : "Развернуть детали"}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      {open ? (
        <ChevronDown className="size-3.5" aria-hidden />
      ) : (
        <ChevronRight className="size-3.5" aria-hidden />
      )}
    </Button>
  );
}

/**
 * The details of an open line: every other record of its group as the
 * viewer may see it, with what each version standing on a record changed.
 * Read when the line opens; a record lists itself above, so inside come the
 * others — the two operations of a transfer come both.
 */
function LineDetails({
  entity,
  line,
  columns,
  columnKeys,
  span,
  canReorder,
  selectedKey,
  onSelect,
  rowActions,
}: {
  entity: Entity;
  line: DdsRegistryLine;
  columns: DdsRegistryColumns;
  columnKeys: readonly DdsRegisterColumnKey[];
  /** How many columns the table shows: a note runs through all of them. */
  span: number;
  canReorder: boolean;
  selectedKey?: string | null;
  onSelect?: (key: string) => void;
  rowActions: (row: DdsRegistryRow) => readonly DdsRowAction[];
}) {
  const query = useAsyncValue(async () => {
    // `entity` is only the change signal: a store change re-reads the group.
    void entity;
    return fetchDdsRegistryGroup(
      { userId: getCurrentUserRecordId() },
      line.row.id,
    );
  }, [entity, line.row.id]);
  if (query.status === "loading") {
    return (
      <TableRow className={DETAIL_ROW_CLASS}>
        <TableCell colSpan={span} className={DETAIL_CELL_CLASS}>
          <Loader label="Загрузка…" />
        </TableCell>
      </TableRow>
    );
  }
  if (query.status === "error") throw query.error;

  const group = query.value;
  const rows = new Map(group.rows.map((row) => [row.id, row]));
  const nodes = buildDdsGroupTree(group).filter(
    (node) => line.legs !== null || node.row.id !== line.row.id,
  );
  if (nodes.length === 0) {
    return (
      <TableRow className={DETAIL_ROW_CLASS}>
        <TableCell
          colSpan={span}
          className={cn(DETAIL_CELL_CLASS, "text-muted-foreground")}
        >
          Связанных записей больше нет.
        </TableCell>
      </TableRow>
    );
  }

  return nodes.flatMap((node) => {
    const detailSelected = selectedKey === node.row.id;
    const shown: ReactNode[] = [
      <TableRow
        key={node.row.id}
        onClick={() => onSelect?.(node.row.id)}
        data-selected={detailSelected ? "true" : undefined}
        className={cn(
          "cursor-pointer",
          detailSelected ? SELECTED_ROW_CLASS : DETAIL_ROW_CLASS,
          node.row.isArchived && "opacity-60",
        )}
      >
        {canReorder ? <TableCell className="px-1 py-1" /> : null}
        <RegistryRowCells
          line={{ key: node.row.id, row: node.row, legs: null }}
          columnKeys={columnKeys}
          showWalletPart={columns.walletPart}
          leading={
            <span
              className="shrink-0"
              style={{ width: leadWidth(node.depth) }}
              aria-hidden
            />
          }
          note={<NodeNote node={node} transfer={line.legs !== null} />}
          actions={rowActions(node.row)}
        />
      </TableRow>,
    ];
    // What each version standing on the record changed, read against it.
    for (const link of group.links) {
      if (link.kind !== "correction" || link.sourceId !== node.row.id) continue;
      const version = rows.get(link.targetId);
      if (!version) continue;
      shown.push(
        <NoteRow
          key={`${node.row.id}:${link.targetId}`}
          depth={node.depth + 1}
          span={span}
        >
          {ddsChangeSummary(ddsCorrectionChanges(node.row, version, columns)) ||
            "Изменены поля вне колонок реестра"}
        </NoteRow>,
      );
    }
    // A split: the record became these parts.
    const parts = group.links.filter(
      (link) => link.kind === "split" && link.sourceId === node.row.id,
    );
    if (parts.length > 0) {
      const amounts = parts.flatMap((link) => {
        const amount = rows.get(link.targetId)?.amountWithVat;
        return amount == null ? [] : [formatMoney(amount)];
      });
      shown.push(
        <NoteRow
          key={`${node.row.id}:split`}
          depth={node.depth + 1}
          span={span}
        >
          {`Разбита на ${parts.length} ${pluralRu(parts.length, "часть", "части", "частей")}: ${amounts.join(" + ")}`}
        </NoteRow>,
      );
    }
    return shown;
  });
}

/** What a record of the details is in its group. */
function NodeNote({
  node,
  transfer,
}: {
  node: DdsGroupNode;
  transfer: boolean;
}) {
  const note = transfer
    ? node.row.movement === "Выбытие"
      ? "списание"
      : "зачисление"
    : node.link?.kind === "split"
      ? `часть ${node.link.position ?? ""}`.trim()
      : node.link?.kind === "correction"
        ? `исправление · ур. ${node.row.level}`
        : "исходник";
  return <span className={BADGE_CLASS}>{note}</span>;
}

/** A line under a record of the details: what changed, or what it was split into. */
function NoteRow({
  depth,
  span,
  children,
}: {
  depth: number;
  span: number;
  children: ReactNode;
}) {
  return (
    <TableRow className={DETAIL_ROW_CLASS}>
      <TableCell
        colSpan={span}
        className={cn(DETAIL_CELL_CLASS, "text-muted-foreground")}
        style={{ paddingLeft: CELL_PAD + leadWidth(depth) + DATE_LEAD.gap }}
      >
        {children}
      </TableCell>
    </TableRow>
  );
}
