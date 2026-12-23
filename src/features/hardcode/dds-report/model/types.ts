/**
 * DDS report: the shape of the old journal report. Columns are periods,
 * rows are wallets with their parts, activities with their articles and the
 * money metrics. Everything is summed by the `dds_report` RPC server-side
 * over the same rows the register shows — the report never reads
 * client-loaded records.
 */

import type { WalletPart } from "../../dds/wallet-parts";

export type DdsReportScale = "day" | "week" | "month" | "year";

export const DDS_REPORT_SCALES: readonly DdsReportScale[] = [
  "day",
  "week",
  "month",
  "year",
];

export type DdsReportFilter = {
  dateFrom: string | null;
  dateTo: string | null;
  walletIds: string[];
  legalIds: string[];
};

export type DdsReportOption = { id: string; name: string };

export type DdsReportWalletOption = DdsReportOption & {
  legalEntityId: string | null;
  legalEntityName: string | null;
};

export type DdsReportActivityOption = DdsReportOption & {
  /** Marked in the DDS settings: money that only moves between own accounts. */
  isTechnical: boolean;
};

export type DdsReportArticle = {
  id: string;
  name: string;
  parentId: string | null;
  /** Option of the article «Вид деятельности». */
  activityId: string | null;
  /** Options of the article «Тип движения». */
  movements: string[];
  isTransfer: boolean;
  /**
   * The article's «Сортировка» value: the report orders its rows by it —
   * smaller first, the articles without a value last, by name inside.
   */
  sort: number | null;
};

export type DdsReportCatalogs = {
  wallets: DdsReportWalletOption[];
  legalEntities: DdsReportOption[];
  /** Article activities in their catalog order. */
  activities: DdsReportActivityOption[];
  articles: DdsReportArticle[];
};

/** Balance of one wallet part for every period of the report, oldest first. */
export type DdsReportPartBalance = {
  opening: number[];
  income: number[];
  expense: number[];
  closing: number[];
  ids: string[][];
};

/** Balance of one safe of a wallet for every period of the report. */
export type DdsReportSafe = {
  id: string;
  name: string;
  opening: number[];
  closing: number[];
  ids: string[][];
};

export type DdsReportWallet = DdsReportWalletOption & {
  parts: Partial<Record<WalletPart, DdsReportPartBalance>>;
  /**
   * The safes of the wallet — a breakdown of its р/с: with what р/с holds
   * outside them (`looseSafeIds`) they add up to the р/с row.
   */
  safes: DdsReportSafe[];
  /** Operations of each period on р/с that sit in no safe. */
  looseSafeIds: string[][];
  /** Operations of each period on the wallet, all parts together. */
  ids: string[][];
};

export type DdsReportMovement = "Поступление" | "Выбытие";

/** Turnover of one article in one direction for one period. */
export type DdsReportPosting = {
  articleId: string;
  movement: DdsReportMovement;
  /** Zero-based period index. */
  idx: number;
  amount: number;
  ids: string[];
};

export type DdsReportData = {
  periodCount: number;
  wallets: DdsReportWallet[];
  articles: DdsReportPosting[];
  /** Internal transfers of the periods that have them. */
  transfers: { idx: number; amount: number; ids: string[] }[];
  metrics: {
    income: number[];
    expense: number[];
    incomeIds: string[][];
    expenseIds: string[][];
  };
  /** Where the separated VAT is posted: an article id, or the built-in row. */
  vat: { receiptArticleId: string; outflowArticleId: string };
  /**
   * Operations behind a figure that the report flipped into expense
   * corrections — the details dialog shows them with a minus sign.
   */
  refundIds: string[];
};

export const EMPTY_DDS_REPORT_CATALOGS: DdsReportCatalogs = {
  wallets: [],
  legalEntities: [],
  activities: [],
  articles: [],
};

export const EMPTY_DDS_REPORT: DdsReportData = {
  periodCount: 0,
  wallets: [],
  articles: [],
  transfers: [],
  metrics: { income: [], expense: [], incomeIds: [], expenseIds: [] },
  vat: { receiptArticleId: "", outflowArticleId: "" },
  refundIds: [],
};
