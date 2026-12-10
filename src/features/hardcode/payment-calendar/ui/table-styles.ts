export const PAYMENT_TABLE_COLUMNS = [
  { key: "dueDate", label: "План. дата", width: 112 },
  { key: "contract", label: "Договор", width: 224 },
  { key: "stage", label: "Этап / заявка", width: 224 },
  { key: "legal", label: "Юрлицо", width: 176 },
  { key: "counterparty", label: "Контрагент", width: 192 },
  { key: "kind", label: "Тип", width: 140 },
  { key: "acceptance", label: "Приёмка", width: 128 },
  { key: "deferral", label: "Отсрочка", width: 128 },
  { key: "plan", label: "План", width: 192 },
  { key: "deviation", label: "Отклонение", width: 144 },
  { key: "receiptDate", label: "Факт. дата", width: 112 },
  { key: "fact", label: "Факт", width: 192 },
  { key: "remaining", label: "Остаток", width: 144 },
  { key: "overdue", label: "Просрочка, дн.", width: 128 },
  { key: "status", label: "Статус", width: 160 },
  { key: "operations", label: "Операции ДДС", width: 224 },
  { key: "receive", label: "Операция", width: 140 },
] as const;

export const tableHeadClass =
  "sticky top-0 z-10 h-9 border-b border-border bg-muted px-3 text-left text-[11px] font-semibold tracking-wide whitespace-nowrap text-foreground/65 uppercase";

export const tableCellClass =
  "min-w-0 overflow-hidden px-3 py-2 text-left text-foreground/90";

export const tableFooterClass =
  "sticky bottom-0 z-[5] border-t border-border bg-muted [&>tr]:h-9 [&>tr]:border-0";

export const tableFootCellClass =
  "h-9 min-w-0 overflow-hidden px-3 py-0 text-left text-foreground/90";

export const tableFootLabelClass =
  "text-[11px] font-semibold tracking-wide text-foreground/65 uppercase";
