export const WALLET_PARTS = [
  "main",
  "deposit",
  "overdraft",
  "factoring",
] as const;

export type WalletPart = (typeof WALLET_PARTS)[number];

export const WALLET_PART_LABELS: Record<WalletPart, string> = {
  main: "Расчетный счет",
  deposit: "Депозит",
  overdraft: "Овердрафт",
  factoring: "Факторинг",
};

const WALLET_PART_ALIASES: Record<WalletPart, readonly string[]> = {
  main: ["main", "расчетный счет", "расчётный счет", "рс", "р/с"],
  deposit: ["deposit", "депозит"],
  overdraft: ["overdraft", "овердрафт"],
  factoring: ["factoring", "факторинг"],
};

function normalizePartToken(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

/** Maps list option id/name to a known wallet part, or null if unknown. */
export function matchWalletPart(raw: string): WalletPart | null {
  const token = normalizePartToken(raw);
  if (!token) return null;

  for (const part of WALLET_PARTS) {
    if (token === part) return part;
    if (token === normalizePartToken(WALLET_PART_LABELS[part])) return part;
    if (
      WALLET_PART_ALIASES[part].some(
        (alias) => normalizePartToken(alias) === token,
      )
    ) {
      return part;
    }
  }

  if (token.includes("расчетн") || token.includes("р/с") || token === "рс") {
    return "main";
  }
  if (token.includes("депозит")) return "deposit";
  if (token.includes("овердрафт")) return "overdraft";
  if (token.includes("факторинг")) return "factoring";
  return null;
}
