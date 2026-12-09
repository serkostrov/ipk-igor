export type StagePaymentKind = "advance" | "postpay";

export type PaymentKind = StagePaymentKind | "request";

export type PaymentDirection = "income" | "expense";

export type PaymentStatus =
  "planned" | "partial" | "paid" | "overdue" | "overpaid";

/** Условия оплаты этапа: «Аванс» / «Аванс плюс постоплата» / «Полная постоплата». */
export type PaymentCondition = "advance" | "advance-postpay" | "postpay";

export type DaysKind = "calendar" | "business";

/** `entityId` — сущность, которой реально принадлежит запись (`null`, если запись не найдена). */
export type RecordRef = { id: string; name: string; entityId: string | null };

export type PaymentAmount = {
  amount: number;
  amountWithoutVat: number | null;
};

/** Этап договора со всеми полями, нужными для плана (суммы — с НДС). */
export type CalendarStage = {
  id: string;
  name: string;
  articleId: string | null;
  activityId: string | null;
  contract: RecordRef | null;
  dealId: string | null;
  legal: RecordRef | null;
  counterparty: RecordRef | null;
  startDate: string | null;
  endDate: string | null;
  condition: PaymentCondition;
  cost: number | null;
  costWithoutVat: number | null;
  advanceAmount: number | null;
  advanceAmountWithoutVat: number | null;
  advancePercent: number | null;
  advanceDate: string | null;
  acceptanceDays: number;
  acceptanceKind: DaysKind;
  deferralDays: number;
  deferralKind: DaysKind;
};

/** Фактическое поступление — приходная операция ДДС. */
export type CalendarReceipt = PaymentAmount & {
  id: string;
  title: string;
  date: string;
  dealId: string | null;
  contractId: string | null;
  stageId: string | null;
  legalId: string | null;
  counterpartyId: string | null;
};

/** Утверждённая заявка на оплату с согласованной плановой датой. */
export type CalendarRequest = PaymentAmount & {
  id: string;
  name: string;
  dueDate: string;
  direction: PaymentDirection;
  articleId: string | null;
  activityId: string | null;
  contract: RecordRef | null;
  dealId: string | null;
  linkedStageId: string | null;
  legal: RecordRef | null;
  counterparty: RecordRef | null;
  paid: boolean;
  entityId: string;
};

export type PlannedPart = PaymentAmount & {
  key: string;
  stage: CalendarStage;
  kind: PaymentKind;
  dueDate: string | null;
};

/** `manual` — привязано пользователем (таблица распределений), а не подобрано автоматически. */
export type ReceiptShare = PaymentAmount & {
  receiptId: string;
  manual: boolean;
};

/** Явная привязка части операции ДДС к плановому платежу (аванс / постоплата этапа). */
export type PaymentAllocation = {
  id: string;
  ddsRecordId: string;
  stageId: string;
  partKind: StagePaymentKind;
  amount: number;
};

export type PaymentRow = PlannedPart & {
  /** Направление плановой операции (по умолчанию «Поступление» для этапов). */
  direction?: PaymentDirection;
  /** Сущность и ID исходной записи для открытия по клику (для заявок — сущность заявок). */
  sourceEntityId?: string | null;
  sourceRecordId?: string | null;
  paid: number;
  paidWithoutVat: number | null;
  remaining: number;
  /** Дней просрочки (только для статуса «Просрочен»). */
  overdueDays: number;
  status: PaymentStatus;
  receipts: ReceiptShare[];
};

export type UnallocatedReceipt = PaymentAmount & {
  receipt: CalendarReceipt;
};

export type PaymentCalendar = {
  rows: PaymentRow[];
  receiptsById: ReadonlyMap<string, CalendarReceipt>;
  /** Поступления (и их остатки), не отнесённые ни к одному плановому платежу. */
  unallocated: UnallocatedReceipt[];
};

export type PaymentCalendarFilters = {
  search: string;
  /** Границы периода (`YYYY-MM-DD`), пустая строка — не задано. */
  dateFrom: string;
  dateTo: string;
  legalId: string | null;
  counterpartyId: string | null;
  contractId: string | null;
  stageId: string | null;
  status: PaymentStatus | null;
};

export type PaymentCalendarSummary = {
  planned: PaymentAmount;
  received: PaymentAmount;
  expected: PaymentAmount;
  overdue: PaymentAmount;
  partial: PaymentAmount;
  unpaidCount: number;
};
