/**
 * Run: npx --yes vite-node src/features/hardcode/payroll/lib/formulas.test.ts
 */
import {
  averageDaily,
  salaryByHours,
  scheduleDayHours,
  vacationPay,
} from "./formulas";

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

assert(
  scheduleDayHours("09:00", "18:00", "13:00", "14:00") === 8,
  "09:00–18:00 with lunch is 8 hours",
);
assert(salaryByHours(100000, 80, 160) === 50000, "half norm pays half salary");
assert(averageDaily(29300, 1) === 1000, "average uses 29.3");
assert(vacationPay(1000, 14) === 14000, "vacation is daily times paid days");
console.log("payroll formulas ok");
