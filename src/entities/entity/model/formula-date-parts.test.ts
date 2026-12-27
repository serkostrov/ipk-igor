/**
 * Formula calendar parts used by rolling date queues.
 * Run: npx --yes vite-node src/entities/entity/model/formula-date-parts.test.ts
 */
import { evaluateFormula } from "./formula";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const today = "2026-12-23";

assert(evaluateFormula("YEAR(TODAY())", () => null, today) === 2026, "year");
assert(evaluateFormula("MONTH(TODAY())", () => null, today) === 12, "month");
assert(evaluateFormula("DAY(TODAY())", () => null, today) === 23, "day");
assert(
  evaluateFormula("DATE(2026; 12; 15)", () => null, today) === "2026-12-15",
  "date constructor",
);
assert(
  evaluateFormula("EOMONTH(TODAY())", () => null, today) === "2026-12-31",
  "end of month",
);
assert(
  evaluateFormula("EOMONTH(DATE(2027; 2; 1))", () => null, today) ===
    "2027-02-28",
  "February end",
);
assert(
  evaluateFormula("DATE(2026; 2; 30)", () => null, today) == null,
  "invalid date is empty",
);

const queue =
  'IF({{s}}="Ожидает оплаты";"Ожидает оплаты";IF({{d}}="";"Ожидает оплаты";IF({{s}}="На распределении" AND {{d}}<TODAY();"Просроченные платежи";IF({{d}}<=DATE(YEAR(TODAY());MONTH(TODAY());15);"Оплатить до 15 числа текущего месяца";IF({{d}}<=EOMONTH(TODAY());"Оплатить до 30 числа текущего месяца";IF({{d}}<=DATE(IF(MONTH(TODAY())=12;YEAR(TODAY())+1;YEAR(TODAY()));IF(MONTH(TODAY())=12;1;MONTH(TODAY())+1);15);"Оплатить до 15 числа следующего месяца";"Ожидает оплаты"))))))';

function queueOf(
  desired: string | null,
  status = "На распределении",
  onDate = today,
) {
  return evaluateFormula(
    queue,
    (fieldId) => {
      if (fieldId === "d") return desired;
      if (fieldId === "s") return status;
      return null;
    },
    onDate,
  );
}

assert(
  queueOf("2026-12-10") === "Просроченные платежи",
  "a distribution date before today is overdue",
);
assert(
  queueOf("2026-12-23") === "Оплатить до 30 числа текущего месяца",
  "today stays in the current-month due column",
);
assert(
  queueOf("2026-12-10", "На распределении", "2026-12-05") ===
    "Оплатить до 15 числа текущего месяца",
  "early current month",
);
assert(
  queueOf("2026-12-31") === "Оплатить до 30 числа текущего месяца",
  "rest of current month",
);
assert(
  queueOf("2027-01-15") === "Оплатить до 15 числа следующего месяца",
  "next month first half",
);
assert(queueOf("2027-01-16") === "Ожидает оплаты", "later date waits");
assert(queueOf(null) === "Ожидает оплаты", "empty date waits");
assert(
  queueOf("2026-12-10", "Ожидает оплаты") === "Ожидает оплаты",
  "waiting-payment status ignores a due date",
);
assert(
  queueOf("2026-12-10", "На распределении") === "Просроченные платежи",
  "only a distribution row becomes overdue",
);

console.log("formula-date-parts: ok");
