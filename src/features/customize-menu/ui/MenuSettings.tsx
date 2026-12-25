import {
  createContext,
  createElement,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { LayoutGroup, motion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  EyeOff,
  Pencil,
  Plus,
  Shield,
  Trash2,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { TreeBranchGuides } from "@/shared/ui/tree-branch-guides";
import { cn } from "@/shared/lib/cn";
import {
  isEntityInternal,
  useEntityConfig,
  useEntityStatus,
} from "@/entities/entity";
import {
  groupHasProtectedItems,
  isEntityLinkedMenuItem,
  isMenuEntryDescendant,
  isProtectedMenuItem,
  isSystemMenuItem,
  itemHasProtectedChildren,
  addMenuGroup,
  getMenuEntryLocation,
  getMenuParentOptions,
  getMenuIcon,
  moveMenuEntry,
  removeMenuGroup,
  removeMenuItem,
  updateMenuGroup,
  updateMenuItem,
  useMenuConfig,
  useMenuStatus,
  type MenuEntry,
  type MenuEntryLocation,
  type MenuGroup,
  type MenuGroupEntry,
  type MenuIconName,
  type MenuItem,
  type MenuItemEntry,
} from "@/entities/menu";
import { MenuGroupDialog } from "./MenuGroupDialog";
import { MenuItemDialog } from "./MenuItemDialog";
import { MenuSettingsSkeleton } from "./MenuSettingsSkeleton";

function MenuIcon({
  name,
  className,
}: {
  name: MenuIconName;
  className?: string;
}) {
  return createElement(getMenuIcon(name), {
    className,
    "aria-hidden": true,
  });
}

type ItemDialogState =
  { mode: "closed" } | { mode: "edit"; groupId: string | null; item: MenuItem };

type GroupDialogState =
  { mode: "closed" } | { mode: "create" } | { mode: "edit"; group: MenuGroup };

/**
 * Root header: px-1(4) + half icon(16) = 20.
 * Nested header: half icon(16) = 16.
 */
const TREE_STEM_ROOT = "left-[20px]";
const TREE_PAD_ROOT = "pl-[40px]";
const TREE_STEM_NESTED = "left-[16px]";
const TREE_PAD_NESTED = "pl-[36px]";

const TreeStemContext = createContext({
  stemClassName: TREE_STEM_ROOT,
  contentPadClassName: TREE_PAD_ROOT,
});

const menuLayoutTransition = {
  type: "spring" as const,
  stiffness: 420,
  damping: 36,
  mass: 0.55,
};

function entryLabel(entry: MenuEntry): string {
  const raw = entry.type === "group" ? entry.title : entry.label;
  return raw.trim() || "Без названия";
}

function findEntryLabel(entries: MenuEntry[], id: string): string {
  for (const entry of entries) {
    if (entry.id === id) return entryLabel(entry);
    const nested =
      entry.type === "group" ? entry.entries : (entry.entries ?? []);
    const found = findEntryLabel(nested, id);
    if (found) return found;
  }
  return "";
}

function RowActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-0.5 pr-0.5">
      {children}
    </div>
  );
}

function MenuRowContent({
  icon,
  label,
  active = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={active ? "Отменить перемещение" : "Нажмите, чтобы переместить"}
      className={cn(
        "flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg py-0.5 text-left transition-colors",
        active ? "bg-primary/8" : "hover:bg-muted/55",
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate text-sm font-medium">
        {label}
      </span>
    </button>
  );
}

function SystemMenuBadge() {
  return (
    <span
      title="Системный пункт — нельзя удалить"
      className="mr-1.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium tracking-wide text-muted-foreground"
    >
      <Shield className="size-3 shrink-0" aria-hidden />
      Система
    </span>
  );
}

function InternalMenuBadge() {
  return (
    <span
      title="Служебное — не показывается в боковом меню"
      className="mr-1.5 inline-flex shrink-0 items-center gap-1 rounded-md border border-border/80 bg-muted/60 px-1.5 py-0.5 text-[11px] font-medium tracking-wide text-muted-foreground"
    >
      <EyeOff className="size-3 shrink-0" aria-hidden />
      Служебное
    </span>
  );
}

function TreeRail({
  children,
  active = false,
  nestedParent = false,
}: {
  children: ReactNode;
  active?: boolean;
  nestedParent?: boolean;
}) {
  const stem = nestedParent
    ? {
        stemClassName: TREE_STEM_NESTED,
        contentPadClassName: TREE_PAD_NESTED,
      }
    : {
        stemClassName: TREE_STEM_ROOT,
        contentPadClassName: TREE_PAD_ROOT,
      };

  return (
    <TreeStemContext.Provider value={stem}>
      <ul
        className={cn(
          "relative overflow-visible rounded-md bg-muted/15 transition-colors",
          active && "bg-muted/30",
        )}
      >
        {children}
      </ul>
    </TreeStemContext.Provider>
  );
}

function TreeRow({
  actions,
  className,
  isFirst = false,
  isLast = false,
  children,
}: {
  actions?: ReactNode;
  className?: string;
  isFirst?: boolean;
  isLast?: boolean;
  children: ReactNode;
}) {
  const { stemClassName, contentPadClassName } = useContext(TreeStemContext);

  return (
    <li className={cn("relative", className)}>
      <TreeBranchGuides
        isFirst={isFirst}
        isLast={isLast}
        className={stemClassName}
        armClassName="w-2"
        elbowTopPx={20}
      />
      <motion.div
        layout="position"
        transition={menuLayoutTransition}
        className="relative flex min-h-10 w-full items-center"
      >
        <div
          className={cn(
            "relative flex min-w-0 flex-1 items-center py-0.5",
            contentPadClassName,
          )}
        >
          {children}
        </div>
        {actions}
      </motion.div>
    </li>
  );
}

function AddRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-10 w-full items-center gap-2 rounded-lg border border-dashed border-border px-3 text-left text-sm text-muted-foreground transition-colors hover:border-foreground/25 hover:bg-muted/40 hover:text-foreground"
    >
      <Plus className="size-4 shrink-0" />
      {label}
    </button>
  );
}

function PlaceSlot({
  nested,
  onPlace,
}: {
  nested: boolean;
  onPlace: () => void;
}) {
  const { contentPadClassName } = useContext(TreeStemContext);

  return (
    <li className={cn("relative py-1", nested && contentPadClassName)}>
      <button
        type="button"
        onClick={onPlace}
        className="flex h-8 w-full items-center justify-center rounded-md border border-dashed border-primary/30 text-xs text-primary transition-colors hover:border-primary/50 hover:bg-primary/8"
      >
        Поставить сюда
      </button>
    </li>
  );
}

function PlaceAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="flex size-7 items-center justify-center rounded-[5px] text-primary transition-colors hover:bg-primary/10 focus-visible:bg-primary/10 focus-visible:outline-none"
    >
      {children}
    </button>
  );
}

function PlaceActions({
  before,
  after,
  inside,
}: {
  before?: () => void;
  after?: () => void;
  inside?: () => void;
}) {
  if (!before && !after && !inside) return null;

  return (
    <div className="mr-1 flex shrink-0 items-center rounded-md border border-primary/20 bg-primary/5 p-0.5">
      {before ? (
        <PlaceAction label="Перед" onClick={before}>
          <ArrowUp className="size-3.5" aria-hidden />
        </PlaceAction>
      ) : null}
      {after ? (
        <PlaceAction label="После" onClick={after}>
          <ArrowDown className="size-3.5" aria-hidden />
        </PlaceAction>
      ) : null}
      {inside ? (
        <PlaceAction label="Внутрь" onClick={inside}>
          <CornerDownRight className="size-3.5" aria-hidden />
        </PlaceAction>
      ) : null}
    </div>
  );
}

type MenuSettingsContext = {
  showInternal: boolean;
  isInternalItem: (itemId: string) => boolean;
  movingId: string | null;
  canPlaceAt: (to: MenuEntryLocation) => boolean;
  startMove: (id: string) => void;
  cancelMove: () => void;
  placeAt: (to: MenuEntryLocation) => void;
  onEditItem: (groupId: string | null, item: MenuItem) => void;
  onEditGroup: (group: MenuGroup) => void;
};

function EntryList({
  parentGroupId,
  entries,
  nested,
  ctx,
}: {
  parentGroupId: string | null;
  entries: MenuEntry[];
  nested: boolean;
  ctx: MenuSettingsContext;
}) {
  const visible = entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => {
      if (ctx.showInternal) return true;
      if (entry.type === "group") return !entry.internal;
      return !ctx.isInternalItem(entry.id);
    });
  if (visible.length === 0) {
    const emptyPlace: MenuEntryLocation = { parentGroupId, index: 0 };
    if (!ctx.canPlaceAt(emptyPlace)) return null;
    return (
      <PlaceSlot nested={nested} onPlace={() => ctx.placeAt(emptyPlace)} />
    );
  }

  return (
    <>
      {visible.map(({ entry, index }, visibleIndex) => {
        const isFirst = visibleIndex === 0;
        const isLast = visibleIndex === visible.length - 1;

        if (entry.type === "item") {
          return (
            <ItemRow
              key={entry.id}
              entry={entry}
              parentGroupId={parentGroupId}
              index={index}
              nested={nested}
              isFirst={isFirst}
              isLast={isLast}
              ctx={ctx}
            />
          );
        }

        return (
          <GroupBlock
            key={entry.id}
            entry={entry}
            parentGroupId={parentGroupId}
            index={index}
            nested={nested}
            isFirst={isFirst}
            isLast={isLast}
            ctx={ctx}
          />
        );
      })}
    </>
  );
}

function ItemRow({
  entry,
  parentGroupId,
  index,
  nested,
  isFirst = false,
  isLast = false,
  ctx,
}: {
  entry: MenuItemEntry;
  parentGroupId: string | null;
  index: number;
  nested: boolean;
  isFirst?: boolean;
  isLast?: boolean;
  ctx: MenuSettingsContext;
}) {
  const { stemClassName, contentPadClassName } = useContext(TreeStemContext);
  const isProtected = isProtectedMenuItem(entry.id);
  const isSystem = isSystemMenuItem(entry.id);
  const isInternal = ctx.isInternalItem(entry.id);
  const childEntries = entry.entries ?? [];
  const moving = ctx.movingId === entry.id;
  const placing = ctx.movingId != null;
  const beforeTo: MenuEntryLocation = { parentGroupId, index };
  const afterTo: MenuEntryLocation = { parentGroupId, index: index + 1 };
  const nestTo: MenuEntryLocation = {
    parentGroupId: entry.id,
    index: childEntries.length,
  };
  const canRemove = !isProtected && !itemHasProtectedChildren(entry);

  const icon = (
    <span className="flex size-8 items-center justify-center rounded-md bg-muted text-foreground">
      <MenuIcon name={entry.icon} className="size-4" />
    </span>
  );
  const actions = (
    <>
      {isInternal ? <InternalMenuBadge /> : null}
      {isSystem ? <SystemMenuBadge /> : null}
      {placing ? (
        moving ? (
          <span className="mr-2 shrink-0 text-xs font-medium text-primary">
            Перемещается
          </span>
        ) : (
          <PlaceActions
            before={
              ctx.canPlaceAt(beforeTo) ? () => ctx.placeAt(beforeTo) : undefined
            }
            after={
              ctx.canPlaceAt(afterTo) ? () => ctx.placeAt(afterTo) : undefined
            }
            inside={
              ctx.canPlaceAt(nestTo) ? () => ctx.placeAt(nestTo) : undefined
            }
          />
        )
      ) : (
        <RowActions>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Редактировать"
            onClick={() => ctx.onEditItem(parentGroupId, entry)}
          >
            <Pencil />
          </Button>
          {canRemove ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Удалить"
              onClick={() => removeMenuItem(entry.id)}
            >
              <Trash2 />
            </Button>
          ) : isProtected ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Удалить"
              disabled
              title="Нельзя удалить: внутри есть защищённые пункты"
            >
              <Trash2 />
            </Button>
          )}
        </RowActions>
      )}
    </>
  );

  const header = (
    <div
      className={cn(
        "relative flex min-h-10 w-full items-center rounded-lg",
        moving && "bg-primary/8",
        placing && !moving && "hover:bg-primary/5",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 py-0.5",
          nested ? "" : "px-1",
        )}
      >
        <MenuRowContent
          active={moving}
          label={entry.label}
          icon={icon}
          onClick={() => (moving ? ctx.cancelMove() : ctx.startMove(entry.id))}
        />
      </div>
      {actions}
    </div>
  );

  const showFolder = childEntries.length > 0;
  const children = showFolder ? (
    <TreeRail nestedParent={nested}>
      <EntryList
        parentGroupId={entry.id}
        entries={childEntries}
        nested
        ctx={ctx}
      />
    </TreeRail>
  ) : null;

  if (nested) {
    return (
      <li className="relative overflow-visible">
        <TreeBranchGuides
          isFirst={isFirst}
          isLast={isLast}
          className={stemClassName}
          armClassName="w-2"
          elbowTopPx={20}
        />
        <motion.div
          layout="position"
          layoutId={`menu-item-${entry.id}`}
          transition={menuLayoutTransition}
          className="relative"
        >
          <div className={contentPadClassName}>{header}</div>
          <div className={contentPadClassName}>{children}</div>
        </motion.div>
      </li>
    );
  }

  return (
    <li className="relative overflow-visible">
      <motion.div
        layout="position"
        layoutId={`menu-item-${entry.id}`}
        transition={menuLayoutTransition}
        className="relative"
      >
        {header}
        {children}
      </motion.div>
    </li>
  );
}

function GroupBlock({
  entry,
  parentGroupId,
  index,
  nested,
  isFirst = false,
  isLast = false,
  ctx,
}: {
  entry: MenuGroupEntry;
  parentGroupId: string | null;
  index: number;
  nested: boolean;
  isFirst?: boolean;
  isLast?: boolean;
  ctx: MenuSettingsContext;
}) {
  const { stemClassName, contentPadClassName } = useContext(TreeStemContext);
  const canRemove = !groupHasProtectedItems(entry);
  const moving = ctx.movingId === entry.id;
  const placing = ctx.movingId != null;
  const beforeTo: MenuEntryLocation = { parentGroupId, index };
  const afterTo: MenuEntryLocation = { parentGroupId, index: index + 1 };
  const nestTo: MenuEntryLocation = {
    parentGroupId: entry.id,
    index: entry.entries.length,
  };
  const canPlaceInsideEmpty =
    entry.entries.length === 0 &&
    ctx.canPlaceAt({ parentGroupId: entry.id, index: 0 });

  const header = (
    <div
      className={cn(
        "relative flex min-h-10 w-full items-center rounded-lg",
        moving && "bg-primary/8",
        placing && !moving && "hover:bg-primary/5",
      )}
    >
      <div
        className={cn(
          "flex min-w-0 flex-1 items-center gap-1 py-0.5",
          nested ? "" : "px-1",
        )}
      >
        <MenuRowContent
          active={moving}
          label={entry.title}
          icon={
            <span className="flex size-8 items-center justify-center rounded-md bg-muted text-foreground">
              <MenuIcon name={entry.icon} className="size-4" />
            </span>
          }
          onClick={() => (moving ? ctx.cancelMove() : ctx.startMove(entry.id))}
        />
      </div>
      {entry.internal ? <InternalMenuBadge /> : null}
      {placing ? (
        moving ? (
          <span className="mr-2 shrink-0 text-xs font-medium text-primary">
            Перемещается
          </span>
        ) : (
          <PlaceActions
            before={
              ctx.canPlaceAt(beforeTo) ? () => ctx.placeAt(beforeTo) : undefined
            }
            after={
              ctx.canPlaceAt(afterTo) ? () => ctx.placeAt(afterTo) : undefined
            }
            inside={
              ctx.canPlaceAt(nestTo) ? () => ctx.placeAt(nestTo) : undefined
            }
          />
        )
      ) : (
        <RowActions>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Редактировать группу"
            onClick={() => ctx.onEditGroup(entry)}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Удалить группу"
            disabled={!canRemove}
            title={
              canRemove
                ? undefined
                : "Нельзя удалить: внутри есть защищённые пункты"
            }
            onClick={() => removeMenuGroup(entry.id)}
          >
            <Trash2 />
          </Button>
        </RowActions>
      )}
    </div>
  );

  const children = (
    <TreeRail nestedParent={nested}>
      <EntryList
        parentGroupId={entry.id}
        entries={entry.entries}
        nested
        ctx={ctx}
      />
      {entry.entries.length === 0 && !canPlaceInsideEmpty ? (
        <TreeRow isLast>
          <p className="px-1 text-xs text-muted-foreground">Пустая группа</p>
        </TreeRow>
      ) : null}
    </TreeRail>
  );

  if (nested) {
    return (
      <li className="relative overflow-visible">
        <TreeBranchGuides
          isFirst={isFirst}
          isLast={isLast}
          className={stemClassName}
          armClassName="w-2"
          elbowTopPx={20}
        />
        <motion.div
          layout="position"
          layoutId={`menu-group-${entry.id}`}
          transition={menuLayoutTransition}
          className="relative"
        >
          <div className={contentPadClassName}>{header}</div>
          <div className={contentPadClassName}>{children}</div>
        </motion.div>
      </li>
    );
  }

  return (
    <li className="relative overflow-visible">
      <motion.div
        layout="position"
        layoutId={`menu-group-${entry.id}`}
        transition={menuLayoutTransition}
        className="relative"
      >
        {header}
        {children}
      </motion.div>
    </li>
  );
}

export function MenuSettings() {
  const config = useMenuConfig();
  const status = useMenuStatus();
  const entityStatus = useEntityStatus();
  const { entities } = useEntityConfig();
  const [itemDialog, setItemDialog] = useState<ItemDialogState>({
    mode: "closed",
  });
  const [groupDialog, setGroupDialog] = useState<GroupDialogState>({
    mode: "closed",
  });
  const itemParents = useMemo(
    () =>
      getMenuParentOptions(
        config.entries,
        itemDialog.mode === "edit" ? itemDialog.item.id : null,
      ),
    [config.entries, itemDialog],
  );
  const [showInternal, setShowInternal] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);

  const internalEntityIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entity of entities) {
      if (isEntityInternal(entity)) ids.add(entity.id);
    }
    return ids;
  }, [entities]);

  function isInternalItem(itemId: string) {
    return isEntityLinkedMenuItem(itemId) && internalEntityIds.has(itemId);
  }

  useEffect(() => {
    if (!movingId) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMovingId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [movingId]);

  const movingLabel = movingId ? findEntryLabel(config.entries, movingId) : "";

  const ctx: MenuSettingsContext = {
    showInternal,
    isInternalItem,
    movingId,
    canPlaceAt(to) {
      if (!movingId) return false;
      if (
        to.parentGroupId != null &&
        (movingId === to.parentGroupId ||
          isMenuEntryDescendant(config.entries, movingId, to.parentGroupId))
      ) {
        return false;
      }
      const from = getMenuEntryLocation(movingId);
      if (!from) return false;
      if (from.parentGroupId !== to.parentGroupId) return true;
      return to.index !== from.index && to.index !== from.index + 1;
    },
    startMove(id) {
      setMovingId(id);
    },
    cancelMove() {
      setMovingId(null);
    },
    placeAt(to) {
      if (!movingId) return;
      if (
        to.parentGroupId != null &&
        (movingId === to.parentGroupId ||
          isMenuEntryDescendant(config.entries, movingId, to.parentGroupId))
      ) {
        return;
      }
      const current = getMenuEntryLocation(movingId);
      if (
        current &&
        current.parentGroupId === to.parentGroupId &&
        (to.index === current.index || to.index === current.index + 1)
      ) {
        return;
      }
      const from = getMenuEntryLocation(movingId);
      if (!from) {
        setMovingId(null);
        return;
      }
      moveMenuEntry(from, to);
      setMovingId(null);
    },
    onEditItem(groupId, item) {
      setItemDialog({ mode: "edit", groupId, item });
    },
    onEditGroup(group) {
      setGroupDialog({ mode: "edit", group });
    },
  };

  if (
    status === "idle" ||
    status === "loading" ||
    entityStatus === "idle" ||
    entityStatus === "loading"
  ) {
    return <MenuSettingsSkeleton />;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">
            Навигационное меню
          </h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Структура бокового меню: группы и пункты. Чтобы изменить порядок,
            нажмите на пункт или группу и выберите место у нужной строки.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          <Label
            htmlFor="menu-show-internal"
            className="cursor-pointer text-sm text-muted-foreground"
          >
            Служебные
          </Label>
          <Switch
            id="menu-show-internal"
            checked={showInternal}
            onCheckedChange={setShowInternal}
            aria-label="Показать служебные группы и сущности"
            title="Показать служебные группы и сущности, чтобы расставить их в меню"
          />
        </div>
      </div>

      <div className="relative overflow-visible rounded-xl border border-border bg-card p-3 shadow-xs">
        {movingId ? (
          <div
            className="sticky top-0 z-10 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-[color-mix(in_oklch,var(--primary)_8%,var(--card))] px-3 py-2"
            role="status"
          >
            <p className="text-sm text-foreground">
              <span className="font-medium">
                Куда поставить «{movingLabel}»?
              </span>{" "}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <ArrowUp className="size-3.5 text-primary" aria-hidden />
                перед
              </span>
              {", "}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <ArrowDown className="size-3.5 text-primary" aria-hidden />
                после
              </span>
              {" или "}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <CornerDownRight
                  className="size-3.5 text-primary"
                  aria-hidden
                />
                внутрь
              </span>
              .
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setMovingId(null)}
            >
              Отмена
            </Button>
          </div>
        ) : null}

        <LayoutGroup id="menu-settings">
          <ul className="flex flex-col">
            <EntryList
              parentGroupId={null}
              entries={config.entries}
              nested={false}
              ctx={ctx}
            />
          </ul>
        </LayoutGroup>

        <div className="mt-2">
          <AddRow
            label="Добавить группу"
            onClick={() => setGroupDialog({ mode: "create" })}
          />
        </div>
      </div>

      <MenuGroupDialog
        open={groupDialog.mode !== "closed"}
        onOpenChange={(open) => {
          if (!open) setGroupDialog({ mode: "closed" });
        }}
        group={groupDialog.mode === "edit" ? groupDialog.group : null}
        onSubmit={(data) => {
          if (groupDialog.mode === "create") {
            addMenuGroup(data.title, data.icon, data.internal);
            return;
          }
          if (groupDialog.mode === "edit") {
            updateMenuGroup(groupDialog.group.id, {
              title: data.title,
              icon: data.icon,
              internal: data.internal,
            });
          }
        }}
      />

      <MenuItemDialog
        open={itemDialog.mode === "edit"}
        onOpenChange={(open) => {
          if (!open) setItemDialog({ mode: "closed" });
        }}
        parents={itemParents}
        initialGroupId={itemDialog.mode === "edit" ? itemDialog.groupId : null}
        item={itemDialog.mode === "edit" ? itemDialog.item : undefined}
        onSubmit={(data) => {
          if (itemDialog.mode !== "edit") return;
          updateMenuItem(itemDialog.item.id, {
            label: data.label,
            icon: data.icon,
            groupId: data.groupId,
          });
        }}
      />
    </div>
  );
}
