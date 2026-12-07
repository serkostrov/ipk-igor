/**
 * The register table. A transfer is one line of it. A line tied to other
 * records — a transfer, a split, a chain of versions — opens into its
 * details: the records of its group as a tree, with what each version
 * changed, read from the server when the line opens.
 */

import { Fragment, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { getCurrentUserRecordId, type Entity } from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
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
  buildDdsGroupTree,
  ddsChangeSummary,
  ddsLineExpandable,
  type DdsGroupNode,
  type DdsRegistryLine,
} from "../model/group";
import type { DdsRegistryColumns, DdsRegistryRow } from "../model/types";
import { ddsVisibleColumnCount } from "../model/columns";
import {
  BADGE_CLASS,
  RegistryRowCells,
  type DdsRowAction,
} from "./RegistryRowCells";

const HEAD_CLASS = "h-8 px-2 text-xs";
/** The records inside the opened details of a line. */
const DETAIL_ROW_CLASS = "bg-muted/50";
const DETAIL_CELL_CLASS = "px-2 py-1.5 text-xs";
/** The expander before a date, and the indent of a record in the details. */
const LEAD_WIDTH = 20;
const DEPTH_STEP = 16;

export function DdsRegisterTable({
  entity,
  lines,
  columns,
  /** The first page is still being read: no line has arrived yet. */
  loading,
  expanded,
  onToggle,
  /** The menu of a record — of a listed line and of one in the details alike. */
  rowActions,
}: {
  entity: Entity;
  lines: readonly DdsRegistryLine[];
  columns: DdsRegistryColumns;
  loading: boolean;
  /** Keys of the open lines. */
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
  rowActions: (row: DdsRegistryRow) => readonly DdsRowAction[];
}) {
  const span = ddsVisibleColumnCount(columns) + 1;
  const right = cn(HEAD_CLASS, "text-right");
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className={HEAD_CLASS}>Дата</TableHead>
          <TableHead className={right}>Сумма с НДС</TableHead>
          <TableHead className={right}>НДС</TableHead>
          <TableHead className={right}>Без НДС</TableHead>
          <TableHead className={HEAD_CLASS}>Юрлицо</TableHead>
          <TableHead className={HEAD_CLASS}>Кошелёк</TableHead>
          {columns.safe ? (
            <TableHead className={HEAD_CLASS}>Сейф</TableHead>
          ) : null}
          {columns.counterparty ? (
            <TableHead className={HEAD_CLASS}>Контрагент</TableHead>
          ) : null}
          {columns.purpose ? (
            <TableHead className={HEAD_CLASS}>Назначение</TableHead>
          ) : null}
          <TableHead className={HEAD_CLASS}>Статья</TableHead>
          {columns.parentArticle ? (
            <TableHead className={HEAD_CLASS}>Подстатья</TableHead>
          ) : null}
          {columns.project ? (
            <TableHead className={HEAD_CLASS}>Проект</TableHead>
          ) : null}
          {columns.rbpMonths ? (
            <TableHead className={right}>РБП (мес.)</TableHead>
          ) : null}
          <TableHead className={HEAD_CLASS}>Тип</TableHead>
          {columns.activity ? (
            <TableHead className={HEAD_CLASS}>Вид д-ти</TableHead>
          ) : null}
          {columns.verified ? (
            <TableHead className={HEAD_CLASS}>Проверено</TableHead>
          ) : null}
          {columns.status ? (
            <TableHead className={HEAD_CLASS}>Статус</TableHead>
          ) : null}
          <TableHead className={cn(HEAD_CLASS, "w-10")} />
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
          lines.map((line) => {
            const expandable = ddsLineExpandable(line);
            const open = expandable && expanded.has(line.key);
            return (
              <Fragment key={line.key}>
                <TableRow
                  className={line.row.isArchived ? "opacity-60" : undefined}
                >
                  <RegistryRowCells
                    line={line}
                    columns={columns}
                    leading={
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

/** The chevron of a line; a line without details keeps its place. */
function LineExpander({
  expandable,
  open,
  onToggle,
}: {
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  if (!expandable) {
    return <span className="inline-block size-5" aria-hidden />;
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="-ml-1 mr-0.5 size-5 text-muted-foreground"
      aria-expanded={open}
      aria-label={open ? "Свернуть детали" : "Развернуть детали"}
      onClick={onToggle}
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
  rowActions,
}: {
  entity: Entity;
  line: DdsRegistryLine;
  columns: DdsRegistryColumns;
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
  const span = ddsVisibleColumnCount(columns) + 1;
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
    const shown: ReactNode[] = [
      <TableRow
        key={node.row.id}
        className={cn(DETAIL_ROW_CLASS, node.row.isArchived && "opacity-60")}
      >
        <RegistryRowCells
          line={{ key: node.row.id, row: node.row, legs: null }}
          columns={columns}
          leading={
            <span
              className="inline-block"
              style={{ width: LEAD_WIDTH + node.depth * DEPTH_STEP }}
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
        style={{ paddingLeft: LEAD_WIDTH + depth * DEPTH_STEP + 8 }}
      >
        {children}
      </TableCell>
    </TableRow>
  );
}
