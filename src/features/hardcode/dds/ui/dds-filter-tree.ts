export type HierarchicalOption = {
  id: string;
  name: string;
  parentId?: string | null;
};

export type HierarchicalFilterItem<T extends HierarchicalOption> = {
  option: T;
  depth: number;
  descendantIds: string[];
};

export type HierarchicalCheckState = "checked" | "indeterminate" | "unchecked";

function buildChildrenMap<T extends HierarchicalOption>(
  options: readonly T[],
): {
  byId: Map<string, T>;
  childrenByParent: Map<string, T[]>;
  roots: T[];
  isHierarchical: boolean;
} {
  const byId = new Map<string, T>();
  for (const option of options) byId.set(option.id, option);

  const childrenByParent = new Map<string, T[]>();
  const roots: T[] = [];
  let isHierarchical = false;

  for (const option of options) {
    const parentId = option.parentId;
    if (parentId && parentId !== option.id && byId.has(parentId)) {
      isHierarchical = true;
      const list = childrenByParent.get(parentId) ?? [];
      list.push(option);
      childrenByParent.set(parentId, list);
    } else {
      roots.push(option);
    }
  }

  return { byId, childrenByParent, roots, isHierarchical };
}

function collectDescendants<T extends HierarchicalOption>(
  id: string,
  childrenByParent: ReadonlyMap<string, T[]>,
  visited = new Set<string>(),
): string[] {
  const result: string[] = [];
  visited.add(id);
  for (const child of childrenByParent.get(id) ?? []) {
    if (visited.has(child.id)) continue;
    result.push(child.id);
    result.push(...collectDescendants(child.id, childrenByParent, visited));
  }
  return result;
}

/**
 * Flatten hierarchical options in depth-first order and filter by search query.
 * When a parent matches the query, its descendants stay visible; when a child
 * matches, its ancestors stay visible to preserve hierarchy context.
 */
export function buildHierarchicalFilterItems<T extends HierarchicalOption>(
  options: readonly T[],
  query: string,
): { items: HierarchicalFilterItem<T>[]; isHierarchical: boolean } {
  const trimmed = query.trim().toLowerCase();
  const { byId, childrenByParent, roots, isHierarchical } =
    buildChildrenMap(options);

  if (!isHierarchical) {
    const filtered = trimmed
      ? options.filter((option) => option.name.toLowerCase().includes(trimmed))
      : options;
    return {
      isHierarchical: false,
      items: filtered.map((option) => ({
        option,
        depth: 0,
        descendantIds: [],
      })),
    };
  }

  const ordered: HierarchicalFilterItem<T>[] = [];
  const visited = new Set<string>();

  const visit = (option: T, depth: number) => {
    if (visited.has(option.id)) return;
    visited.add(option.id);
    const descendantIds = collectDescendants(option.id, childrenByParent);
    ordered.push({ option, depth, descendantIds });
    for (const child of childrenByParent.get(option.id) ?? []) {
      visit(child, depth + 1);
    }
  };

  for (const root of roots) visit(root, 0);
  // Guard against disconnected cycles so no option is ever dropped.
  for (const option of options) {
    if (!visited.has(option.id)) visit(option, 0);
  }

  if (!trimmed) {
    return { isHierarchical: true, items: ordered };
  }

  const included = new Set<string>();
  const itemById = new Map(ordered.map((item) => [item.option.id, item]));

  for (const item of ordered) {
    if (!item.option.name.toLowerCase().includes(trimmed)) continue;
    included.add(item.option.id);
    for (const descId of item.descendantIds) included.add(descId);
    let parentId = item.option.parentId ?? null;
    const seen = new Set<string>([item.option.id]);
    while (parentId && byId.has(parentId) && !seen.has(parentId)) {
      seen.add(parentId);
      included.add(parentId);
      parentId = itemById.get(parentId)?.option.parentId ?? null;
    }
  }

  return {
    isHierarchical: true,
    items: ordered.filter((item) => included.has(item.option.id)),
  };
}

/** Tri-state check indicator for a tree option. */
export function getHierarchicalCheckState<T extends HierarchicalOption>(
  item: HierarchicalFilterItem<T>,
  selected: ReadonlySet<string>,
): HierarchicalCheckState {
  const subtree = [item.option.id, ...item.descendantIds];
  let selectedCount = 0;
  for (const id of subtree) {
    if (selected.has(id)) selectedCount += 1;
  }
  if (selectedCount === 0) return "unchecked";
  if (selectedCount === subtree.length) return "checked";
  return "indeterminate";
}

/**
 * Toggle an option together with all of its descendants:
 * - if the option and all descendants are selected -> unselect the whole subtree;
 * - otherwise -> select the option and all missing descendants.
 * Unchecking a single child removes only that child (leaving siblings and parent
 * intact so parent-only operations remain visible while the child is excluded).
 */
export function toggleHierarchicalOption<T extends HierarchicalOption>(
  options: readonly T[],
  values: readonly string[],
  targetId: string,
): string[] {
  const { childrenByParent } = buildChildrenMap(options);
  const subtree = [targetId, ...collectDescendants(targetId, childrenByParent)];
  const selected = new Set(values);
  const allSelected = subtree.every((id) => selected.has(id));

  if (allSelected) {
    const remove = new Set(subtree);
    return values.filter((id) => !remove.has(id));
  }

  const next = [...values];
  for (const id of subtree) {
    if (!selected.has(id)) {
      selected.add(id);
      next.push(id);
    }
  }
  return next;
}
