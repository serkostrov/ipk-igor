/**
 * DDS operations register: a bespoke view of the operations entity page. Rows
 * come one page at a time from the `dds_registry_*` RPCs, which resolve every
 * join and the viewer's scope server-side from the admin `dds_settings`
 * mapping — the register never reads client-loaded records.
 */

import type { DdsLevel } from "@/entities/access";
import type { WalletPart } from "../../dds/wallet-parts";

export type DdsMovement = "Поступление" | "Выбытие" | null;

/** One register row, already resolved to display values by the backend. */
export type DdsRegistryRow = {
  id: string;
  entryDate: string | null;
  amountWithVat: number | null;
  vat: number | null;
  amountWithoutVat: number | null;
  /** Wallet part the article posts to (р/с unless mapped otherwise). */
  walletPart: WalletPart;
  legalEntityId: string | null;
  legalEntityName: string | null;
  walletId: string | null;
  walletName: string | null;
  /** The safe the operation's money sits in (a share of the wallet's р/с). */
  safeId: string | null;
  safeName: string | null;
  counterpartyName: string | null;
  /** The record's title — its «Название» field. */
  name: string | null;
  /** The record number («ДС00001»); null when the operations are not numbered. */
  number: string | null;
  articleId: string | null;
  articleName: string | null;
  articleParentId: string | null;
  articleParentName: string | null;
  projectId: string | null;
  projectName: string | null;
  /** «Месяцы РБП». */
  rbpMonths: number | null;
  movement: DdsMovement;
  /** «Вид деятельности» label. */
  activityType: string | null;
  statusId: string | null;
  statusName: string | null;
  isDone: boolean;
  /** «Проверено». */
  isVerified: boolean;
  /**
   * Internal transfer (article of the kind «Перевод между счетами»): out of
   * turnover, still moves money between parts.
   */
  isInternalTransfer: boolean;
  /** Archived: out of the journal unless the archive filter is on. */
  isArchived: boolean;
  /**
   * A leg of a transfer between two wallets (the link id); null for a plain
   * operation. Both wallets of a linked transfer are visible to the viewer.
   */
  transferId: string | null;
  transferFromWalletId: string | null;
  transferFromWalletName: string | null;
  transferToWalletId: string | null;
  transferToWalletName: string | null;
  /**
   * Steps aside for this viewer: something they are shown stands on the
   * record, or a higher-level version of the same record shades it. Listed
   * only with «Показать исходники», never counts.
   */
  isReplaced: boolean;
  /** The viewer is shown the parts of a split instead of the record. */
  isSplitSource: boolean;
  /** How many parts the split source was split into (null — not a source). */
  splitParts: number | null;
  /** The viewer is shown a correction instead of the record. */
  isCorrected: boolean;
  /** That correction (`isCorrected`), down to the last one standing on it. */
  correctionId: string | null;
  /** The source operation of a split part. */
  splitSourceId: string | null;
  /** 1-based position of a part in its split. */
  splitPosition: number | null;
  /** This row stands in for the operation it corrects (`correctionOf`). */
  isCorrection: boolean;
  correctionOf: string | null;
  /** The first record of the chain of replacements; it owns «Проверено». */
  rootId: string;
  /** DDS level of the record (1–3): the level of whoever entered it. */
  level: DdsLevel;
  /**
   * DDS level of what the viewer is shown instead of the record
   * (`isSplitSource`, `isCorrected`); null — nothing does.
   */
  replacementLevel: DdsLevel | null;
  /**
   * The highest DDS level of the linked group the record belongs to (every
   * version of it, the parts of its split, both legs of its transfer):
   * archiving, restoring and deleting for good are open only to that level.
   */
  chainLevel: DdsLevel;
  /**
   * Working versions stand on the record, of any level and whether the viewer
   * sees them or not: an edit in place sends them to the archive.
   */
  hasStandingVersions: boolean;
};

/** One operation's stored field values, as the linking RPCs return it. */
export type DdsOperationValues = {
  id: string;
  values: Record<string, string>;
};

/** A transfer as stored: the withdrawal and the receipt operations. */
export type DdsTransferRecord = {
  linkId: string;
  expense: DdsOperationValues;
  income: DdsOperationValues;
};

/** Relation slots of the operations whose records the dialogs pick. */
export type DdsRelationSlot = "counterparty" | "project";

/** The source of a split as the register shows it. */
export type DdsSplitDisplay = {
  entryDate: string | null;
  legalEntityName: string | null;
  walletName: string | null;
  /** With VAT, else without. */
  amount: number | null;
};

/**
 * A part of a split as stored. A part may be split in its turn: its own
 * parts go when the split above it is re-created or cancelled.
 */
export type DdsSplitPart = DdsOperationValues & {
  /** How many parts this part has of its own (0 — a leaf). */
  partCount: number;
};

/** A split as stored: the source operation and its parts in order. */
export type DdsSplitRecord = {
  source: DdsOperationValues;
  parts: DdsSplitPart[];
  /**
   * The source's date, legal entity, wallet and amount, resolved on the
   * server — the dialog reads no records in the browser.
   */
  display: DdsSplitDisplay;
};

/**
 * A correction as the register shows it and the record it stands in for —
 * two registry rows for the «как было / как стало» comparison.
 */
export type DdsCorrectionRecord = {
  sourceId: string;
  sourceRow: DdsRegistryRow;
  correctionRow: DdsRegistryRow;
};

/** A record removed by a server-side cascade. */
export type DdsDeletedRecord = { id: string; entityId: string };

/** Filter the register query; empty arrays / null = no constraint. */
export type DdsRegistryFilter = {
  dateFrom: string | null;
  dateTo: string | null;
  walletIds: string[];
  articleIds: string[];
  legalIds: string[];
  projectIds: string[];
  movements: Exclude<DdsMovement, null>[];
  statusIds: string[];
  safeIds: string[];
  counterpartyIds: string[];
  /** The range of «Сумма с НДС» (decimal strings, as typed). */
  amountWithVatFrom: string | null;
  amountWithVatTo: string | null;
  /** Free-text over name / article / counterparty / wallet / safe / amount. */
  search: string | null;
  /** Row list only: also show archived operations (totals never count them). */
  includeArchived: boolean;
  /** Row list only: also show the records replaced for the viewer. */
  includeReplacedSources: boolean;
};

export type DdsRegistryDateSort = "asc" | "desc";

/**
 * Turnover of the whole filtered set over the balance postings: done
 * operations, internal transfers included (they belong to the journal);
 * archived operations and sources replaced by a split never count.
 */
export type DdsRegistryTotals = {
  income: number;
  expense: number;
  net: number;
};

/** Optional columns that have a mapped settings slot behind them. */
export type DdsRegistryColumns = {
  /** The operations are numbered by the database. */
  number: boolean;
  numberFieldId: string | null;
  counterparty: boolean;
  project: boolean;
  activity: boolean;
  rbpMonths: boolean;
  verified: boolean;
  status: boolean;
  /** The article «Часть кошелька» field is mapped. */
  walletPart: boolean;
  /** The «Архив» flag of an operation is mapped. */
  archive: boolean;
  /** The operation's safe is mapped to a safes catalog. */
  safe: boolean;
  /**
   * Transfers between wallets are possible: the operation's own direction,
   * its two options and transfer articles are configured.
   */
  transfers: boolean;
};

export const NO_DDS_REGISTRY_COLUMNS: DdsRegistryColumns = {
  number: false,
  numberFieldId: null,
  counterparty: false,
  project: false,
  activity: false,
  rbpMonths: false,
  verified: false,
  status: false,
  walletPart: false,
  archive: false,
  safe: false,
  transfers: false,
};

export type DdsRegistryOption = { id: string; name: string };

export type DdsRegistryWalletOption = DdsRegistryOption & {
  legalEntityId: string | null;
};

/** A wallet of the transfer pickers: whether it keeps safes comes with it. */
export type DdsPickerWalletOption = DdsRegistryWalletOption & {
  keepsSafes: boolean;
};

export type DdsRegistryArticleOption = DdsRegistryOption & {
  /** Article of the kind «Перевод между счетами». */
  isTransfer: boolean;
  /** Parent article record id (null for a root article). */
  parentId: string | null;
  /** Name of the parent article (null for a root article). */
  parentName: string | null;
};

export type DdsRegistrySafeOption = DdsRegistryOption & {
  /** The wallet the safe belongs to (null — the safe names no wallet). */
  walletId: string | null;
};

/** Dropdown catalogs the filter bar needs, resolved alongside the page. */
export type DdsRegistryCatalogs = {
  wallets: DdsRegistryWalletOption[];
  articles: DdsRegistryArticleOption[];
  legalEntities: DdsRegistryOption[];
  projects: DdsRegistryOption[];
  counterparties: DdsRegistryOption[];
  safes: DdsRegistrySafeOption[];
  statuses: DdsRegistryOption[];
};

export type DdsRegistryPage = {
  rows: DdsRegistryRow[];
  total: number;
  /** Lead record id immediately before this page (for reordering at page top). */
  prevRecordId: string | null;
  /** Lead record id immediately after this page (for reordering at page bottom). */
  nextRecordId: string | null;
  totals: DdsRegistryTotals;
  catalogs: DdsRegistryCatalogs;
  columns: DdsRegistryColumns;
  /** False when the operations entity is not mapped in `dds_settings` yet. */
  hasOperations: boolean;
};

export const EMPTY_DDS_REGISTRY_CATALOGS: DdsRegistryCatalogs = {
  wallets: [],
  articles: [],
  legalEntities: [],
  projects: [],
  counterparties: [],
  safes: [],
  statuses: [],
};

export const EMPTY_DDS_REGISTRY_PAGE: DdsRegistryPage = {
  rows: [],
  total: 0,
  prevRecordId: null,
  nextRecordId: null,
  totals: { income: 0, expense: 0, net: 0 },
  catalogs: EMPTY_DDS_REGISTRY_CATALOGS,
  columns: NO_DDS_REGISTRY_COLUMNS,
  hasOperations: false,
};

export function blankDdsRegistryFilter(): DdsRegistryFilter {
  return {
    dateFrom: null,
    dateTo: null,
    walletIds: [],
    articleIds: [],
    legalIds: [],
    projectIds: [],
    movements: [],
    statusIds: [],
    safeIds: [],
    counterpartyIds: [],
    amountWithVatFrom: null,
    amountWithVatTo: null,
    search: null,
    includeArchived: false,
    includeReplacedSources: false,
  };
}

/** Money figures of one wallet part over the balances period. */
export type DdsWalletPartBalance = {
  opening: number;
  income: number;
  expense: number;
  closing: number;
};

export type DdsWalletBalance = {
  id: string;
  name: string;
  legalEntityId: string | null;
  legalEntityName: string | null;
  /** Per wallet part; a part without a figure starts from zero. */
  parts: Partial<Record<WalletPart, DdsWalletPartBalance>>;
  /**
   * The wallet's own turnover: its operations, each once by its own side —
   * no part mirroring or inversion. The row by the wallet's name shows these;
   * older servers without the field keep the own-cash part sum.
   */
  totals?: { income: number; expense: number };
  /**
   * The safes of the wallet — a breakdown of its р/с; what р/с holds outside
   * them is the difference. Empty when the wallet has no safes.
   */
  safes: DdsWalletSafeBalance[];
};

export type DdsWalletSafeBalance = DdsWalletPartBalance & {
  id: string;
  name: string;
};

export type DdsWalletBalances = {
  /** False when the wallets entity is not mapped in `dds_settings`. */
  hasWallets: boolean;
  /** Wallets visible to the viewer under the current wallet / legal filters. */
  wallets: DdsWalletBalance[];
};

export const EMPTY_DDS_WALLET_BALANCES: DdsWalletBalances = {
  hasWallets: false,
  wallets: [],
};

/** One period of a graph column: both dates inclusive (`YYYY-MM-DD`). */
export type DdsWalletPeriod = { from: string; to: string };

/** Money figures of one wallet part for each period, in the periods' order. */
export type DdsWalletPartFigures = {
  opening: number[];
  income: number[];
  expense: number[];
  closing: number[];
};

export type DdsWalletPeriodBalance = DdsRegistryWalletOption & {
  legalEntityName: string | null;
  /** Per wallet part; a part without a starting balance and postings is absent. */
  parts: Partial<Record<WalletPart, DdsWalletPartFigures>>;
};

/** Period balances of the wallets visible to the viewer under the filters. */
export type DdsWalletPeriodBalances = {
  wallets: DdsWalletPeriodBalance[];
};

export const EMPTY_DDS_WALLET_PERIOD_BALANCES: DdsWalletPeriodBalances = {
  wallets: [],
};
