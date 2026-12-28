import {
  erRecordGet,
  erRecordsByIds,
  erRecordsPage,
  parseEntityRelationIds,
  type Entity,
  type EntityField,
  type ErRecordSource,
  type ErRecordView,
} from "@/entities/entity";
import type { DealCardSources } from "../match";
import { resolveDealCardLinks } from "../model/deal-data";

/** The card reads every record linked to one deal: a few dozen at most. */
const LINKED_LIMIT = 1000;

type Loaded = { sources: ErRecordSource[]; items: ErRecordView[] };

/** Records of `entity` whose `field` points to one of `ids`. */
async function readLinked(
  entity: Entity | null,
  field: EntityField | null,
  ids: readonly string[],
): Promise<Loaded> {
  if (!entity || !field || ids.length === 0) return { sources: [], items: [] };
  const data = await erRecordsPage(entity.id, {
    filters: [{ field: field.id, op: "in", values: [...ids] }],
    limit: LINKED_LIMIT,
  });
  return {
    sources: [{ kind: "page", entityId: entity.id, data }],
    items: data.items,
  };
}

/** Records by id with every field of `entity` (names, parents, directions). */
async function readByIds(
  entity: Entity | null,
  ids: readonly string[],
): Promise<Loaded> {
  if (!entity || ids.length === 0) return { sources: [], items: [] };
  const data = await erRecordsByIds(ids, {
    fieldIds: entity.fields.map((field) => field.id),
  });
  return { sources: [{ kind: "byIds", data }], items: data.records };
}

function merge(...loaded: Loaded[]): Loaded {
  return {
    sources: loaded.flatMap((item) => item.sources),
    items: loaded.flatMap((item) => item.items),
  };
}

function idsOf(items: readonly ErRecordView[]): string[] {
  return [...new Set(items.map((item) => item.id))];
}

function relationIds(
  items: readonly ErRecordView[],
  field: EntityField | null,
): string[] {
  if (!field) return [];
  return [
    ...new Set(
      items.flatMap((item) => parseEntityRelationIds(item.values[field.id])),
    ),
  ];
}

export type DealCardRecords = {
  sources: ErRecordSource[];
  /** Version of the deal record (optimistic manual edit). */
  dealUpdatedAt: string | null;
};

/**
 * Records the deal card is built from, read from the server hop by hop:
 * the deal, its contracts and their stages, projects, acts, requests, their
 * payments, incoming ДДС and the articles (with parents) they point to.
 */
export async function fetchDealCardRecords(
  sources: DealCardSources,
  dealId: string,
): Promise<DealCardRecords> {
  const links = resolveDealCardLinks(sources);
  const deal = [dealId];

  const [dealRecord, contracts, receipts, projectsByDeal, actsByDeal] =
    await Promise.all([
      erRecordGet(dealId),
      readLinked(sources.contract, links.contractDeal, deal),
      readLinked(sources.dds, links.ddsDeal, deal),
      readLinked(sources.project, links.projectDeal, deal),
      readLinked(sources.act, links.actDeal, deal),
    ]);
  const contractIds = idsOf(contracts.items);
  const [stages, projectsByContract, actsByContract] = await Promise.all([
    readLinked(sources.stage, links.stageContract, contractIds),
    readLinked(sources.project, links.projectContract, contractIds),
    readLinked(sources.act, links.actContract, contractIds),
  ]);
  const stageIds = idsOf(stages.items);
  const projectIds = idsOf([
    ...projectsByDeal.items,
    ...projectsByContract.items,
  ]);
  const [actsByStage, ...requestParts] = await Promise.all([
    readLinked(sources.act, links.actStage, stageIds),
    readLinked(sources.request, links.requestDeal, deal),
    readLinked(sources.request, links.requestContract, contractIds),
    readLinked(sources.request, links.requestStage, stageIds),
    readLinked(sources.request, links.requestProject, projectIds),
  ]);
  const requests = merge(...requestParts);
  const payments = await readLinked(
    sources.payment,
    links.paymentRequest,
    idsOf(requests.items),
  );
  const articles = await readByIds(sources.article, [
    ...new Set([
      ...relationIds(requests.items, links.requestArticle),
      ...relationIds(receipts.items, links.ddsArticle),
    ]),
  ]);
  const parentIds = relationIds(articles.items, links.articleParent).filter(
    (id) => !articles.items.some((item) => item.id === id),
  );
  const parents = await readByIds(sources.article, parentIds);

  return {
    dealUpdatedAt: dealRecord.record?.updatedAt ?? null,
    sources: [
      { kind: "record", data: dealRecord },
      ...merge(
        contracts,
        receipts,
        projectsByDeal,
        actsByDeal,
        stages,
        projectsByContract,
        actsByContract,
        actsByStage,
        requests,
        payments,
        articles,
        parents,
      ).sources,
    ],
  };
}
