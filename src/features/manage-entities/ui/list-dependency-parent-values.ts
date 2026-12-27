import {
  resolveEntityListFieldOptions,
  type Entity,
  type EntityField,
  type EntityListDependencyParentValue,
  type ErOptionsResult,
} from "@/entities/entity";

/**
 * Parent values to nest child list options under in the list settings.
 * For a relation parent the records come from `er_record_options`
 * (`useErOptions`), not from the store.
 */
export function listDependencyParentValues(
  parentField: EntityField | null,
  entities: readonly Entity[],
  relationOptions: ErOptionsResult | undefined,
): EntityListDependencyParentValue[] {
  if (!parentField) return [];
  if (parentField.type === "list") {
    return resolveEntityListFieldOptions(parentField, entities).map(
      (option) => ({
        id: option.id,
        name: option.name,
        color: parentField.listUseColors ? option.color : undefined,
      }),
    );
  }
  if (parentField.type === "relation") {
    return (relationOptions?.items ?? []).map((item) => ({
      id: item.id,
      name: item.label,
    }));
  }
  return [];
}
