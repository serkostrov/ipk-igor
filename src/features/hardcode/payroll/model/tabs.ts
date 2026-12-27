export function isUsersPayrollTab(
  entity: { systemKey?: string | null },
  tab: { name: string },
) {
  return entity.systemKey === "users" && tab.name === "Расчет заработной платы";
}

export function isEmployeePaymentRequest(
  entity: {
    fields: Array<{
      id: string;
      name: string;
      listOptions?: Array<{ id: string; name: string }>;
    }>;
  },
  record: { values: Record<string, string> },
) {
  const field = entity.fields.find((item) => item.name === "Тип заявки");
  if (!field) return false;
  const option = field.listOptions?.find(
    (item) => item.id === record.values[field.id],
  );
  return option?.name === "Выплата сотруднику";
}
