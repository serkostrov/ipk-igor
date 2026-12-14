import type { Entity } from "@/entities/entity";

function normalizeName(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase("ru")
    .replaceAll("ё", "е")
    .replace(/\s+/g, " ");
}

export function isLeadsEntity(
  entity: Pick<Entity, "name" | "namePlural">,
): boolean {
  const text = normalizeName(`${entity.name} ${entity.namePlural}`);
  return text === "лид" || text === "лиды" || text.startsWith("лид ");
}
