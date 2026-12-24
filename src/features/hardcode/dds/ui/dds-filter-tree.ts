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

function collectAncestors<T extends HierarchicalOption>(
  id: string,
  byId: ReadonlyMap<string, T>,
): string[] {
  const result: string[] = [];
  const seen = new Set<string>([id]);
  let parentId = byId.get(id)?.parentId ?? null;
  while (parentId && byId.has(parentId) && !seen.has(parentId)) {
    seen.add(parentId);
    result.push(parentId);
    parentId = byId.get(parentId)?.parentId ?? null;
  }
  return result;
}

/**
 * Recompute parent selection flags bottom-up so a group node is present in
 * `selected` if and only if every one of its descendants is selected.
 * Keeps `values` compatible with recursive backend group-article expansion
 * while preserving exact child unchecking (SCRUM-150 + SCRUM-168).
 */
function syncGroupSelection<T extends HierarchicalOption>(
  options: readonly T[],
  byId: ReadonlyMap<string, T>,
  childrenByParent: ReadonlyMap<string, T[]>,
  selected: Set<string>,
): string[] {
  const checkedMemo = new Map<string, boolean>();
  const visiting = new Set<string>();

  const syncNode = (id: string): boolean => {
    const cached = checkedMemo.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return selected.has(id);
    visiting.add(id);

    const children = childrenByParent.get(id) ?? [];
    let isChecked: boolean;
    if (children.length === 0) {
      isChecked = selected.has(id);
    } else {
      // Evaluate every child so nested groups are also synchronized.
      let allChildrenChecked = true;
      for (const child of children) {
        if (!syncNode(child.id)) allChildrenChecked = false;
      }
      isChecked = allChildrenChecked;
      if (isChecked) selected.add(id);
      else selected.delete(id);
    }

    visiting.delete(id);
    checkedMemo.set(id, isChecked);
    return isChecked;
  };

  for (const option of options) {
    if (byId.has(option.id)) syncNode(option.id);
  }

  return options.map((option) => option.id).filter((id) => selected.has(id));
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
  if (item.descendantIds.length === 0) {
    return selected.has(item.option.id) ? "checked" : "unchecked";
  }
  let selectedDescendants = 0;
  for (const id of item.descendantIds) {
    if (selected.has(id)) selectedDescendants += 1;
  }
  if (selectedDescendants === item.descendantIds.length) {
    return "checked";
  }
  if (selectedDescendants > 0 || selected.has(item.option.id)) {
    return "indeterminate";
  }
  return "unchecked";
}

/**
 * Toggle an option together with all of its descendants:
 * - if the option and all descendants are selected -> unselect the whole subtree
 *   and its ancestors (ancestors turn indeterminate if siblings remain selected);
 * - otherwise -> select the option, all of its descendants, and any ancestor
 *   whose subtree is now completely selected.
 */
export function toggleHierarchicalOption<T extends HierarchicalOption>(
  options: readonly T[],
  values: readonly string[],
  targetId: string,
): string[] {
  const { byId, childrenByParent } = buildChildrenMap(options);
  const descendants = collectDescendants(targetId, childrenByParent);
  const subtree = [targetId, ...descendants];
  const selected = new Set(values);
  const allSelected =
    descendants.length > 0
      ? descendants.every((id) => selected.has(id))
      : selected.has(targetId);

  if (allSelected) {
    for (const id of subtree) selected.delete(id);
    for (const ancestorId of collectAncestors(targetId, byId)) {
      selected.delete(ancestorId);
    }
  } else {
    for (const id of subtree) selected.add(id);
  }

  return syncGroupSelection(options, byId, childrenByParent, selected);
}

/**
 * Select all currently visible options in a filtered tree without inadvertently
 * checking ancestors whose non-matching children were not visible.
 */
export function selectHierarchicalVisible<T extends HierarchicalOption>(
  options: readonly T[],
  values: readonly string[],
  visibleItems: readonly HierarchicalFilterItem<T>[],
): string[] {
  const { byId, childrenByParent } = buildChildrenMap(options);
  const selected = new Set(values);
  for (const item of visibleItems) {
    if (item.descendantIds.length === 0) {
      selected.add(item.option.id);
    }
  }
  return syncGroupSelection(options, byId, childrenByParent, selected);
}

/**
 * Compact display summary for the filter trigger:
 * - empty -> `allLabel`;
 * - single selected item OR single fully selected group branch -> that option's name;
 * - otherwise -> `Выбрано: N` (counting top-level selected branches/items).
 */
export function formatHierarchicalSummary<T extends HierarchicalOption>(
  options: readonly T[],
  values: readonly string[],
  allLabel: string,
): { summary: string; tooltipNames: string[] } {
  if (values.length === 0) {
    return { summary: allLabel, tooltipNames: [] };
  }
  const { byId, isHierarchical } = buildChildrenMap(options);
  if (!isHierarchical) {
    const names = values.map((id) => byId.get(id)?.name ?? id);
    return {
      summary:
        values.length === 1
          ? (names[0] ?? allLabel)
          : `Выбрано: ${values.length}`,
      tooltipNames: names,
    };
  }

  const selected = new Set(values);
  // Keep only top-most selected nodes (skip children whose ancestor is also selected).
  const topIds = values.filter((id) => {
    const ancestors = collectAncestors(id, byId);
    return !ancestors.some((ancestorId) => selected.has(ancestorId));
  });
  const topNames = topIds.map((id) => byId.get(id)?.name ?? id);
  if (topIds.length === 1) {
    return { summary: topNames[0] ?? allLabel, tooltipNames: topNames };
  }
  return {
    summary: `Выбрано: ${topIds.length}`,
    tooltipNames: topNames,
  };
}
