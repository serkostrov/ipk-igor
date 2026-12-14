/**
 * Admin-managed DDS config (singleton `dds_settings`). Mirrors the timesheet
 * settings pattern: the client maps which ENTITIES and which FIELDS the
 * backend RPC reads; the RPCs (dds_dashboard_slices, dds_registry_*) resolve
 * the records.
 *
 * All field refs are single-hop field ids on their owning entity (DDS needs no
 * relation-hop traversal — every value lives directly on the source record).
 */

import { DDS_LEVELS, type DdsLevel } from "@/entities/access";
import {
  getEntityRelationTargetId,
  SYSTEM_USERS_ENTITY_ID,
  type Entity,
} from "@/entities/entity";
import { WALLET_PARTS, type WalletPart } from "../../dds/wallet-parts";

/**
 * A typed field reference by path. A single-hop path reads a field directly on
 * the source entity; a longer path traverses relation hops
 * (`[relationFieldId, …, leafFieldId]`) to reach a field on a nested entity —
 * same shape the backend `pts_resolve_leaf` resolves. Null when unmapped.
 */
export type DdsFieldRef = { path: string[] } | null;

/** The path of a ref (empty when unset). */
export function ddsRefPath(ref: DdsFieldRef): string[] {
  return ref?.path ?? [];
}

/** Wrap a path as a ref (null when empty). */
export function makeDdsRef(path: string[]): DdsFieldRef {
  return path.length ? { path } : null;
}

export type DdsOperationsConfig = {
  entityId: string | null;
  date: DdsFieldRef;
  movement: DdsFieldRef;
  /** Option id (within `movement`) that marks an inflow. */
  movementIncomeOption: string | null;
  /** Option id (within `movement`) that marks an outflow. */
  movementExpenseOption: string | null;
  article: DdsFieldRef;
  wallet: DdsFieldRef;
  legalEntity: DdsFieldRef;
  project: DdsFieldRef;
  /**
   * Relation to the departments catalog — used only when a role scopes this
   * entity by «свой отдел». Optional; a record is in-scope when its department
   * ids intersect the viewer's (resolved via {@link DdsAccessConfig}).
   */
  department?: DdsFieldRef;
  amountWithVat: DdsFieldRef;
  amountWithoutVat: DdsFieldRef;
  status: DdsFieldRef;
  /** Option ids that mark an entry done; empty → any non-empty status is done. */
  doneStatusOptions: string[];
  /**
   * «Месяцы РБП» — amortization horizon for the P&L (ОПиУ) report. Spreads a
   * deferred expense over N months. OPIU-only; the DDS dashboard ignores it.
   */
  rbpMonths: DdsFieldRef;
  /** Register-only slot (optional): counterparty (relation → display name). */
  counterparty?: DdsFieldRef;
  /** Register-only slot: the «Проверено» boolean. */
  verified?: DdsFieldRef;
  /** Register-only slot: the «Архив» boolean of an archived operation. */
  archived?: DdsFieldRef;
  /**
   * Register-only slot: the «Ставка НДС» number. Transfers between wallets
   * are made out with rate 0, so their two operations carry no VAT.
   */
  vatRate?: DdsFieldRef;
  /** Register-only slot: the safe an operation is kept in (→ safes). */
  safe?: DdsFieldRef;
};

/**
 * «Сейфы» — the breakdown of the settlement account of a wallet by safes
 * (the old «аналитика сейфа»). Every safe is a record with the wallet it
 * belongs to and its own starting balance; together with the operations
 * without a safe they add up to the wallet's р/с — safes are a breakdown of
 * that balance, not money of their own.
 */
export type DdsSafesConfig = {
  entityId: string | null;
  /** Display-name field of the safe record. */
  name: DdsFieldRef;
  /** Relation to the wallet the safe belongs to. */
  wallet: DdsFieldRef;
  startingBalance: DdsFieldRef;
  /**
   * DDS levels safes are shown to — the column of the register, the filter,
   * the breakdown of a wallet's balance and the rows of the report. A role
   * without a level is shown them always; a level that is not still names
   * the safe of an operation when it enters it. Nothing is chosen by
   * default: until a level is picked here, no level is shown safes.
   */
  visibleLevels?: DdsLevel[];
};

/**
 * The levels safes are shown to, lowest first: those the settings hold —
 * none until they are picked.
 */
export function ddsSafeLevels(
  safes: Pick<DdsSafesConfig, "visibleLevels"> | undefined,
): DdsLevel[] {
  const stored = safes?.visibleLevels;
  return DDS_LEVELS.filter((level) => stored?.includes(level));
}

/**
 * «Акты» source for the P&L (ОПиУ) report — revenue net of VAT. OPIU-only; the
 * DDS dashboard never reads this block.
 */
export type DdsActsConfig = {
  entityId: string | null;
  date: DdsFieldRef;
  amountWithoutVat: DdsFieldRef;
  amountWithVat: DdsFieldRef;
  vat: DdsFieldRef;
  /** Legal entity of the act — used to scope revenue by the viewer's role. */
  legalEntity: DdsFieldRef;
  /** Relation to the departments catalog — for «свой отдел» scope on acts. */
  department?: DdsFieldRef;
};

/**
 * Explicit article-record → kind mapping. Each array holds the record ids of
 * the (usually root) articles belonging to that kind; children inherit their
 * root's kind on the client. Replaces the old name-guessing `classifyCategoryName`
 * — the one place where the dashboard settings reference entity RECORDS (not
 * fields/options), so record existence is validated server-side.
 */
export type DdsArticleKinds = {
  clients: string[];
  vat: string[];
  depositInterest: string[];
  returnsAndSales: string[];
  /** Internal account-to-account transfers, excluded from turnover. */
  internalTransfer: string[];
};

export const DDS_ARTICLE_KIND_KEYS: Array<keyof DdsArticleKinds> = [
  "clients",
  "vat",
  "depositInterest",
  "returnsAndSales",
  "internalTransfer",
];

export function blankDdsArticleKinds(): DdsArticleKinds {
  return {
    clients: [],
    vat: [],
    depositInterest: [],
    returnsAndSales: [],
    internalTransfer: [],
  };
}

/** Normalize a possibly-absent/partial stored `kinds` block to a full object. */
export function ddsArticleKinds(articles: DdsArticlesConfig): DdsArticleKinds {
  const stored = articles.kinds;
  const base = blankDdsArticleKinds();
  if (!stored) return base;
  for (const key of DDS_ARTICLE_KIND_KEYS) {
    const value = stored[key];
    if (Array.isArray(value)) base[key] = value.filter((id) => !!id);
  }
  return base;
}

export type DdsArticlesConfig = {
  entityId: string | null;
  /** Display-name field of the article record. */
  name: DdsFieldRef;
  /** Self-relation (belonging) field pointing at the parent article. */
  parent: DdsFieldRef;
  /**
   * The article's movement (list) field. Used as the entry's movement when the
   * operation itself leaves it unset — this register defines Поступление /
   * Выбытие on the article, not on each operation.
   */
  movement: DdsFieldRef;
  /** Explicit record→kind mapping (optional on old stored configs). */
  kinds?: DdsArticleKinds;
  /** «Часть кошелька» list field on the article. */
  walletPart?: DdsFieldRef;
  walletPartOptions?: DdsWalletPartOptions;
  /** «Вид деятельности» list field on the article. */
  activity?: DdsFieldRef;
  /**
   * Options of the article «Вид деятельности» that mark a technical activity
   * — money that only moves between own accounts; the report leaves them out.
   */
  technicalActivityOptions?: string[];
  /**
   * «Сортировка» number field on the article: the report orders its rows by
   * it — smaller first, the articles without a value last, by name inside.
   */
  sort?: DdsFieldRef;
  /**
   * Article record ids whose «Поступление» operations the report treats as an
   * expense correction: they stand in «Расходы» with a negative amount and
   * reduce the expense total instead of counting as income.
   */
  incomeToExpenseArticleIds?: string[];
};

/**
 * Option ids of the article «Часть кошелька» field per wallet part. An
 * article's part is its own option, else its parent's, else р/с.
 */
export type DdsWalletPartOptions = Record<WalletPart, string[]>;

export function blankDdsWalletPartOptions(): DdsWalletPartOptions {
  return { main: [], deposit: [], overdraft: [], factoring: [] };
}

/** Normalize a possibly-absent/partial stored `walletPartOptions` block. */
export function ddsWalletPartOptions(
  articles: Pick<DdsArticlesConfig, "walletPartOptions">,
): DdsWalletPartOptions {
  const stored = articles.walletPartOptions;
  const base = blankDdsWalletPartOptions();
  if (!stored) return base;
  for (const part of WALLET_PARTS) {
    const value = stored[part];
    if (Array.isArray(value)) base[part] = value.filter((id) => !!id);
  }
  return base;
}

export type DdsWalletsConfig = {
  entityId: string | null;
  /** Display-name field of the wallet record. */
  name: DdsFieldRef;
  legalEntity: DdsFieldRef;
  /** Relation to the departments catalog — for «свой отдел» scope on wallets. */
  department?: DdsFieldRef;
  startingBalance: DdsFieldRef;
  /**
   * Starting balance per wallet part (register balances). `main` falls back
   * to `startingBalance`; an unmapped part starts from 0.
   */
  startingBalances?: Partial<Record<WalletPart, DdsFieldRef>>;
  overdraftLimit: DdsFieldRef;
  factoringLimit: DdsFieldRef;
  /**
   * DDS level of the wallet — 1, 2 or 3 in a number or text field; empty —
   * no level. A wallet of a level is seen and used only by the levels not
   * below its own.
   */
  level?: DdsFieldRef;
};

export type DdsDictionaryConfig = {
  entityId: string | null;
  /** Display-name field of the dictionary record. */
  name: DdsFieldRef;
};

export type DdsPlannedConfig = {
  entityId: string | null;
  date: DdsFieldRef;
  amount: DdsFieldRef;
  remaining: DdsFieldRef;
  wallet: DdsFieldRef;
  legalEntity: DdsFieldRef;
  article: DdsFieldRef;
  project: DdsFieldRef;
  /** Relation to the departments catalog — for «свой отдел» scope on planned. */
  department?: DdsFieldRef;
};

/**
 * Access wiring for the «свой отдел» (department) data-scope. Explicitly mapped
 * (no Russian-name heuristics): `deptEntityId` is the departments catalog and
 * `userDepartment` is the path on the system Users entity to the viewer's
 * department(s). A record is in-scope when its own `department` ref intersects
 * the ids this path resolves for the viewer. Legacy configs omit it — then
 * «свой отдел» hides every row (department-incapable), matching the client.
 */
export type DdsAccessConfig = {
  deptEntityId: string | null;
  userDepartment: DdsFieldRef;
};

export type DdsSettings = {
  operations: DdsOperationsConfig;
  articles: DdsArticlesConfig;
  wallets: DdsWalletsConfig;
  legalEntities: DdsDictionaryConfig;
  projects: DdsDictionaryConfig;
  plannedReceipts: DdsPlannedConfig;
  plannedOutflows: DdsPlannedConfig;
  /** OPIU (P&L) revenue source. Shares operations/articles with the DDS blocks. */
  acts: DdsActsConfig;
  /** Department-scope wiring. Optional — legacy configs predate it. */
  access?: DdsAccessConfig;
  /** Safes of the wallets. Optional — absent when safes are not kept. */
  safes?: DdsSafesConfig;
};

export function blankDdsOperations(): DdsOperationsConfig {
  return {
    entityId: null,
    date: null,
    movement: null,
    movementIncomeOption: null,
    movementExpenseOption: null,
    article: null,
    wallet: null,
    legalEntity: null,
    project: null,
    department: null,
    amountWithVat: null,
    amountWithoutVat: null,
    status: null,
    doneStatusOptions: [],
    rbpMonths: null,
    counterparty: null,
    verified: null,
    archived: null,
    vatRate: null,
    safe: null,
  };
}

export function blankDdsSafes(): DdsSafesConfig {
  return {
    entityId: null,
    name: null,
    wallet: null,
    startingBalance: null,
    visibleLevels: [],
  };
}

export function blankDdsActs(): DdsActsConfig {
  return {
    entityId: null,
    date: null,
    amountWithoutVat: null,
    amountWithVat: null,
    vat: null,
    legalEntity: null,
    department: null,
  };
}

export function blankDdsPlanned(): DdsPlannedConfig {
  return {
    entityId: null,
    date: null,
    amount: null,
    remaining: null,
    wallet: null,
    legalEntity: null,
    article: null,
    project: null,
    department: null,
  };
}

export function blankDdsAccess(): DdsAccessConfig {
  return { deptEntityId: null, userDepartment: null };
}

export function blankDdsSettings(): DdsSettings {
  return {
    operations: blankDdsOperations(),
    articles: {
      entityId: null,
      name: null,
      parent: null,
      movement: null,
      kinds: blankDdsArticleKinds(),
      walletPart: null,
      walletPartOptions: blankDdsWalletPartOptions(),
      activity: null,
      technicalActivityOptions: [],
      sort: null,
    },
    wallets: {
      entityId: null,
      name: null,
      legalEntity: null,
      department: null,
      startingBalance: null,
      overdraftLimit: null,
      factoringLimit: null,
    },
    legalEntities: { entityId: null, name: null },
    projects: { entityId: null, name: null },
    plannedReceipts: blankDdsPlanned(),
    plannedOutflows: blankDdsPlanned(),
    acts: blankDdsActs(),
    access: blankDdsAccess(),
    safes: blankDdsSafes(),
  };
}

/**
 * A stored field ref that does not hold against the schema: `field` — its
 * path breaks on an entity that DOES still exist (entity-level breakage is
 * surfaced elsewhere, and the RPC degrades such refs to null); `type` — a
 * flag slot points at a field that is not boolean (`ref` is its real type).
 */
export type DdsFieldIssue = {
  path: string;
  ref: string;
  kind: "field" | "type";
};

/**
 * Field refs that do not hold against the current schema (see DdsFieldIssue).
 * Pure over the loaded entity list — no round-trip.
 */
export function findStaleDdsFieldRefs(
  settings: DdsSettings,
  entities: readonly Entity[],
): DdsFieldIssue[] {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const issues: DdsFieldIssue[] = [];

  const check = (label: string, entityId: string | null, ref: DdsFieldRef) => {
    const path = ddsRefPath(ref);
    if (!entityId || path.length === 0) return;
    let entity = byId.get(entityId) ?? null;
    for (let i = 0; i < path.length; i++) {
      if (!entity) return; // entity-level gap — surfaced elsewhere
      const field = entity.fields.find((f) => f.id === path[i]);
      if (!field) {
        issues.push({ path: `${label}[${i}]`, ref: path[i], kind: "field" });
        return;
      }
      const target = getEntityRelationTargetId(field);
      entity = target ? (byId.get(target) ?? null) : null;
    }
  };
  // A flag slot («Архив», «Проверено») must be a boolean field of the
  // operations entity itself: the register reads the flag off the record.
  const checkFlag = (label: string, ref: DdsFieldRef | null) => {
    const path = ddsRefPath(ref);
    const field =
      path.length > 0
        ? byId
            .get(settings.operations.entityId ?? "")
            ?.fields.find((f) => f.id === path[0])
        : undefined;
    if (field && field.type !== "boolean") {
      issues.push({ path: label, ref: field.type, kind: "type" });
    }
  };

  const ops = settings.operations;
  check("operations.date", ops.entityId, ops.date);
  check("operations.movement", ops.entityId, ops.movement);
  check("operations.article", ops.entityId, ops.article);
  check("operations.wallet", ops.entityId, ops.wallet);
  check("operations.legalEntity", ops.entityId, ops.legalEntity);
  check("operations.project", ops.entityId, ops.project);
  check("operations.department", ops.entityId, ops.department ?? null);
  check("operations.amountWithVat", ops.entityId, ops.amountWithVat);
  check("operations.amountWithoutVat", ops.entityId, ops.amountWithoutVat);
  check("operations.status", ops.entityId, ops.status);
  check("operations.rbpMonths", ops.entityId, ops.rbpMonths);
  check("operations.counterparty", ops.entityId, ops.counterparty ?? null);
  check("operations.verified", ops.entityId, ops.verified ?? null);
  check("operations.archived", ops.entityId, ops.archived ?? null);
  checkFlag("operations.verified", ops.verified ?? null);
  checkFlag("operations.archived", ops.archived ?? null);
  check("operations.vatRate", ops.entityId, ops.vatRate ?? null);
  check("operations.safe", ops.entityId, ops.safe ?? null);

  if (settings.safes) {
    check("safes.name", settings.safes.entityId, settings.safes.name);
    check("safes.wallet", settings.safes.entityId, settings.safes.wallet);
    check(
      "safes.startingBalance",
      settings.safes.entityId,
      settings.safes.startingBalance,
    );
  }

  check("articles.name", settings.articles.entityId, settings.articles.name);
  check(
    "articles.parent",
    settings.articles.entityId,
    settings.articles.parent,
  );
  check(
    "articles.movement",
    settings.articles.entityId,
    settings.articles.movement,
  );

  check(
    "articles.walletPart",
    settings.articles.entityId,
    settings.articles.walletPart ?? null,
  );
  check(
    "articles.activity",
    settings.articles.entityId,
    settings.articles.activity ?? null,
  );
  check(
    "articles.sort",
    settings.articles.entityId,
    settings.articles.sort ?? null,
  );

  const w = settings.wallets;
  check("wallets.name", w.entityId, w.name);
  check("wallets.legalEntity", w.entityId, w.legalEntity);
  check("wallets.department", w.entityId, w.department ?? null);
  check("wallets.startingBalance", w.entityId, w.startingBalance);
  check("wallets.overdraftLimit", w.entityId, w.overdraftLimit);
  check("wallets.factoringLimit", w.entityId, w.factoringLimit);
  check("wallets.level", w.entityId, w.level ?? null);
  for (const part of WALLET_PARTS) {
    check(
      `wallets.startingBalances.${part}`,
      w.entityId,
      w.startingBalances?.[part] ?? null,
    );
  }

  check(
    "legalEntities.name",
    settings.legalEntities.entityId,
    settings.legalEntities.name,
  );
  check("projects.name", settings.projects.entityId, settings.projects.name);

  const acts = settings.acts;
  check("acts.date", acts.entityId, acts.date);
  check("acts.amountWithoutVat", acts.entityId, acts.amountWithoutVat);
  check("acts.amountWithVat", acts.entityId, acts.amountWithVat);
  check("acts.vat", acts.entityId, acts.vat);
  check("acts.legalEntity", acts.entityId, acts.legalEntity);
  check("acts.department", acts.entityId, acts.department ?? null);

  for (const [key, cfg] of [
    ["plannedReceipts", settings.plannedReceipts],
    ["plannedOutflows", settings.plannedOutflows],
  ] as const) {
    check(`${key}.date`, cfg.entityId, cfg.date);
    check(`${key}.amount`, cfg.entityId, cfg.amount);
    check(`${key}.remaining`, cfg.entityId, cfg.remaining);
    check(`${key}.wallet`, cfg.entityId, cfg.wallet);
    check(`${key}.legalEntity`, cfg.entityId, cfg.legalEntity);
    check(`${key}.article`, cfg.entityId, cfg.article);
    check(`${key}.project`, cfg.entityId, cfg.project);
    check(`${key}.department`, cfg.entityId, cfg.department ?? null);
  }

  // Viewer's department path lives on the system Users entity.
  check(
    "access.userDepartment",
    SYSTEM_USERS_ENTITY_ID,
    settings.access?.userDepartment ?? null,
  );

  return issues;
}
