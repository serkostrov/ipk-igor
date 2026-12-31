import { useMemo } from "react";
import {
  getEntityRelationTargetId,
  getTimelineRowTargetEntity,
  parseEntityRelationIds,
  toEntityRecord,
  useEntityConfig,
  useErDisplayValueContext,
  useErRecordsByIds,
  useErRecordsPage,
  type Entity,
  type EntityRecord,
  type EntityTimelineSetup,
  type EntityValueContext,
  type ErLabels,
  type ErPageQuery,
  type ErRecordSource,
} from "@/entities/entity";
import type { PaymentCalendarSources } from "../match";
import type { PaymentRow } from "../model/types";

/** The graph reads whole small entities: ДДС (705 on PROD) and the articles. */
export const PAYMENT_GRAPH_LIMIT = 1000;
const GRAPH_QUERY: ErPageQuery = { limit: PAYMENT_GRAPH_LIMIT };
const EMPTY_RECORDS: readonly EntityRecord[] = [];

export type PaymentGraphRecords = {
  /** ДДС operations visible to the viewer. */
  records: readonly EntityRecord[];
  /** Visible records of the graph's row entity («Строки»: статьи). */
  rowRecords: readonly EntityRecord[];
  /** Context over the operations, the row and article records, plan labels. */
  valueContext: EntityValueContext;
  /** Labels of every record the operations and plan rows point to. */
  labels: ErLabels;
  /** More operations than the graph reads. */
  truncated: boolean;
  ready: boolean;
};

/**
 * Server records of the payment graph (C-02): the ДДС operations, the row
 * entity of the timeline (grouping, parents and sort of «Строки»), the
 * article entity (operation direction) and the labels of the records the
 * plan rows point to (filters and search over the plan).
 */
export function usePaymentGraphRecords(
  entity: Entity,
  sources: PaymentCalendarSources,
  setup: EntityTimelineSetup | null,
  rows: readonly PaymentRow[],
  planRecordOf: (row: PaymentRow) => EntityRecord,
): PaymentGraphRecords {
  const { entities } = useEntityConfig();
  const rowEntity = getTimelineRowTargetEntity(
    entity,
    setup?.groupField ?? null,
    entities,
  );
  const operations = useErRecordsPage(entity.id, GRAPH_QUERY);
  const rowPage = useErRecordsPage(rowEntity?.id ?? null, GRAPH_QUERY);
  const articlePage = useErRecordsPage(
    sources.article?.id ?? null,
    GRAPH_QUERY,
  );

  const planRelationIds = useMemo(() => {
    const relationFields = entity.fields.filter(
      (field) =>
        (field.type === "relation" || field.type === "belonging") &&
        getEntityRelationTargetId(field) != null,
    );
    const ids = new Set<string>();
    for (const row of rows) {
      const record = planRecordOf(row);
      for (const field of relationFields) {
        for (const id of parseEntityRelationIds(record.values[field.id])) {
          ids.add(id);
        }
      }
    }
    return [...ids];
  }, [entity, planRecordOf, rows]);
  const planLabels = useErRecordsByIds(
    planRelationIds.length > 0 ? planRelationIds : null,
  );

  const recordSources = useMemo(() => {
    const list: ErRecordSource[] = [];
    const pages = [
      [entity.id, operations.data],
      [rowEntity?.id, rowPage.data],
      [sources.article?.id, articlePage.data],
    ] as const;
    for (const [entityId, data] of pages) {
      if (entityId && data) list.push({ kind: "page", entityId, data });
    }
    if (planLabels.data) list.push({ kind: "byIds", data: planLabels.data });
    return list;
  }, [
    articlePage.data,
    entity.id,
    operations.data,
    planLabels.data,
    rowEntity?.id,
    rowPage.data,
    sources.article?.id,
  ]);
  const labels = useMemo(
    () => ({
      ...planLabels.data?.labels,
      ...articlePage.data?.labels,
      ...rowPage.data?.labels,
      ...operations.data?.labels,
    }),
    [
      articlePage.data?.labels,
      operations.data?.labels,
      planLabels.data?.labels,
      rowPage.data?.labels,
    ],
  );
  const valueContext = useErDisplayValueContext(recordSources, labels);

  const records = useMemo(
    () => operations.data?.items.map(toEntityRecord) ?? EMPTY_RECORDS,
    [operations.data],
  );
  const rowRecords = useMemo(
    () => rowPage.data?.items.map(toEntityRecord) ?? EMPTY_RECORDS,
    [rowPage.data],
  );

  if (operations.isError) throw operations.error;
  if (rowPage.isError) throw rowPage.error;
  if (articlePage.isError) throw articlePage.error;
  if (planLabels.isError) throw planLabels.error;

  return {
    records,
    rowRecords,
    valueContext,
    labels,
    truncated:
      (operations.data?.total.filtered ?? 0) >
      (operations.data?.items.length ?? 0),
    ready:
      operations.data != null &&
      (!rowEntity || rowPage.data != null) &&
      (!sources.article || articlePage.data != null),
  };
}
