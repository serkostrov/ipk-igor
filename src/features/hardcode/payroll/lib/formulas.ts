export function scheduleDayHours(
  start: string,
  end: string,
  breakStart: string,
  breakEnd: string,
): number {
  const toMin = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const work = toMin(end) - toMin(start);
  const pause = Math.max(toMin(breakEnd) - toMin(breakStart), 0);
  return Math.round(((work - pause) / 60) * 100) / 100;
}

export function salaryByHours(
  amount: number,
  factHours: number,
  normHours: number,
): number {
  if (!normHours) return 0;
  return Math.round((amount * factHours) / normHours * 100) / 100;
}

export function vacationPay(dailyAverage: number, paidDays: number): number {
  return Math.round(dailyAverage * paidDays * 100) / 100;
}

export function averageDaily(sum: number, months: number): number {
  if (!months) return 0;
  return Math.round((sum / (months * 29.3)) * 100) / 100;
}
