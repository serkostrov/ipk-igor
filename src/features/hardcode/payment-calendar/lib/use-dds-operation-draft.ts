import { useMemo } from "react";
import {
  getEntityPreviewValueContext,
  useErDisplayValueContext,
  useErRecordsByIds,
  type Entity,
  type ErRecordSource,
} from "@/entities/entity";
import { configuredField } from "../../deal-card/model/contract-payment-settings";
import { firstRelationId } from "../../deal-card/model/deal-data";
import type { PaymentCalendarSources } from "../match";
import type { DdsOperationDraft } from "../model/collect";
import { readDdsOperationFromValues } from "../model/operation-draft";

/**
 * ДДС operation as it is in the form right now. The direction may come from
 * the chosen article, so its record is read from the server; formulas of the
 * draft are computed locally from the form values.
 */
export function useDdsOperationDraft(
  sources: PaymentCalendarSources | null,
  entity: Entity,
  recordId: string,
  values: Record<string, string>,
): DdsOperationDraft | null {
  const articleField =
    sources?.dds?.id === entity.id
      ? configuredField(entity, sources.settings.dds.article)
      : null;
  const articleId = articleField
    ? firstRelationId(
        {
          id: recordId,
          values,
          authUserId: null,
          createdBy: null,
          createdAt: null,
          schemaVersion: 1,
        },
        articleField,
      )
    : null;
  const article = useErRecordsByIds(
    articleId && sources?.article ? [articleId] : null,
  );
  const recordSources = useMemo<ErRecordSource[]>(
    () => (article.data ? [{ kind: "byIds", data: article.data }] : []),
    [article.data],
  );
  const ctx = useErDisplayValueContext(recordSources);
  return useMemo(
    () =>
      readDdsOperationFromValues(
        getEntityPreviewValueContext(ctx),
        sources,
        entity,
        recordId,
        values,
      ),
    [ctx, sources, entity, recordId, values],
  );
}
