export const PAYMENT_TABLE_COLUMNS = [
  { label: "План. дата", width: 112 },
  { label: "Договор", width: 224 },
  { label: "Этап", width: 224 },
  { label: "Юрлицо", width: 176 },
  { label: "Контрагент", width: 192 },
  { label: "Тип", width: 112 },
  { label: "Приёмка", width: 128 },
  { label: "Отсрочка", width: 128 },
  { label: "План", width: 192 },
  { label: "Факт. дата", width: 112 },
  { label: "Факт", width: 192 },
  { label: "Отклонение", width: 144 },
  { label: "Остаток", width: 144 },
  { label: "Просрочка, дн.", width: 128 },
  { label: "Статус", width: 160 },
  { label: "Операции ДДС", width: 224 },
  { label: "Поступление", width: 140 },
] as const;

export const PAYMENT_TABLE_MIN_WIDTH = PAYMENT_TABLE_COLUMNS.reduce(
  (sum, column) => sum + column.width,
  0,
);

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
