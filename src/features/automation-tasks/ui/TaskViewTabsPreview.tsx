import {
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  Check,
  ClipboardPen,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Folder,
  FolderInput,
  FolderUp,
  History,
  LayoutGrid,
  Link2,
  ListTodo,
  StickyNote,
  Table2,
  Upload,
} from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  countFilesUnderFolder,
  downloadEntityTabFile,
  downloadEntityTabFiles,
  downloadEntityTabFolder,
  getEntityRecordById,
  filterEntityFieldGroupsForTab,
  formatEntityFileSize,
  getEntityFieldDisplayName,
  resolveEntityFieldLabel,
  getEntityFieldGroupArea,
  getEntityFieldGroupName,
  getEntityFieldTabId,
  EntityFileViewer,
  getEntityConfig,
  getEntityTabFilesValueKey,
  getSystemUserNameByAuthId,
  groupEntityFields,
  isEntityFieldVisibleByConditions,
  isEntityFieldVisibleOnRecord,
  formatEntityComputedNumber,
  getSystemUserName,
  getEntityTabChecklistProgress,
  getEntityTabChecklistValueKey,
  isEntityAutomationTasksTab,
  isEntityChecklistTab,
  isEntityFilesTab,
  isEntityHistoryTab,
  isEntityTimeSessionsTab,
  isEntityMirrorTab,
  isEntityNameField,
  isEntityRecordsTab,
  isEntityTabWithLinkedEntity,
  listRecordTimeEntries,
  parseEntityTabChecklistItems,
  parseEntityTabFileEntries,
  PRIMARY_ENTITY_FIELD_GROUP,
  RecordChecklistEditor,
  RecordNotesEditor,
  RecordValue,
  resolveEntityMirrorTab,
  runAsTaskFormWrite,
  serializeEntityTabFileEntries,
  updateEntityRecord,
  uploadFilesToFilesTabValues,
  useEntityConfig,
  useEntityValueContext,
  type Entity,
  type EntityField,
  type EntityRecord,
  type EntityTab,
  type EntityTabFileEntry,
} from "@/entities/entity";
import { useCurrentRole } from "@/entities/access";
import { useEntityRecordEvents } from "@/entities/history";
import { RecordEntityTabPanel } from "@/pages/entity/ui/RecordEntityTabPanel";
import {
  filterFilesTabEntriesForDepartmentHead,
  isProjectGanttHardcodeTab,
  isTkpPriceHardcodeTab,
  ProjectGanttHardcodeSlot,
  resolveTkpReviewCostVisibility,
  TkpReviewHardcodeSlot,
  withProjectGanttHardcodeTab,
  withTkpPriceHardcodeTab,
} from "@/features/hardcode";
import {
  formatDatetimeDisplay,
  formatTimestampDisplay,
} from "@/shared/lib/format-date";
import { toLocalDatetime } from "@/shared/lib/datetime";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { pluralRu } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

const FILES_ROOT_VALUE = "__root__";

const PREVIEW_LIMIT = 12;
/** Files tab in a task is meant for review — show a deeper tree. */
const FILES_PREVIEW_LIMIT = 80;
const FILL_TAB_ID = "__fill__";
const ALL_FILES_DOWNLOAD_ID = "__all_files__";

type TaskViewTabsPreviewProps = {
  entity: Entity;
  record: EntityRecord;
  tabIds: string[];
  /**
   * For files tabs: default-folder ids to show.
   * Missing / empty for a tab = entire tab.
   */
  filesTabEntryIds?: Record<string, string[]>;
  /** Allow moving files between folders on files tabs. */
  filesTabAllowMove?: boolean;
  /** Assignee can add files on the host files tab while the task is open. */
  filesTabAllowUpload?: boolean;
  /** When set, adds a leading «Заполнить» tab with this content. */
  fillSlot?: ReactNode;
  /** Optional badge on the fill tab (e.g. remaining required count). */
  fillBadge?: ReactNode;
  className?: string;
  /** Hardcode commercial pricing tab: block edits while task is busy. */
  readOnly?: boolean;
  /**
   * Linked-entity tabs (подзадачи и т.п.) accept create/edit in the task.
   * Files on the host record can be uploaded while the task is open.
   * Comments and field previews stay read-only.
   */
  relatedTabsWritable?: boolean;
  /**
   * Steps 8–9 (GIP / chief cost): never inject «Цена ТКП» — ТЗ price is
   * manager stage «Цена ТКП» / task «Сформировать ТКП».
   */
  omitPriceHardcodeTab?: boolean;
  /** Open a related record (подзадачи и т.п.) from a linked-entity tab. */
  onOpenRecord?: (entityId: string, recordId: string) => void;
};

function folderPathLabel(
  byId: Map<string, EntityTabFileEntry>,
  folderId: string,
): string {
  const parts: string[] = [];
  let cursor: EntityTabFileEntry | undefined = byId.get(folderId);
  const seen = new Set<string>();
  while (cursor && cursor.kind === "folder") {
    if (seen.has(cursor.id)) break;
    seen.add(cursor.id);
    parts.unshift(cursor.name);
    cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
  }
  return parts.join(" / ") || "Папка";
}

/**
 * Resolve selected default-folder ids to record file entries: matched folders
 * (by name) plus their descendants. Empty selection = no filter.
 */
function filterFilesTabEntries(
  entries: EntityTabFileEntry[],
  tab: EntityTab,
  selectedFolderIds: string[] | undefined,
): EntityTabFileEntry[] {
  if (!selectedFolderIds || selectedFolderIds.length === 0) return entries;
  const selectedNames = new Set(
    tab.defaultFolders
      .filter((folder) => selectedFolderIds.includes(folder.id))
      .map((folder) => folder.name.trim().toLocaleLowerCase("ru"))
      .filter(Boolean),
  );
  if (selectedNames.size === 0) return entries;

  const matchedFolders = entries.filter(
    (entry) =>
      entry.kind === "folder" &&
      selectedNames.has(entry.name.trim().toLocaleLowerCase("ru")),
  );
  // Folder not created yet (or renamed) — show the whole tab rather than a
  // blank acceptance view for рукО.
  if (matchedFolders.length === 0) return entries;

  const allowed = new Set(matchedFolders.map((folder) => folder.id));
  let grew = true;
  while (grew) {
    grew = false;
    for (const entry of entries) {
      if (
        entry.parentId &&
        allowed.has(entry.parentId) &&
        !allowed.has(entry.id)
      ) {
        allowed.add(entry.id);
        grew = true;
      }
    }
  }
  return entries.filter((entry) => allowed.has(entry.id));
}

function compareFileEntries(a: EntityTabFileEntry, b: EntityTabFileEntry) {
  if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
  return a.name.localeCompare(b.name, "ru");
}

/** Root rows for preview: selected folders, or real roots when unfiltered. */
function filesPreviewRoots(
  entries: EntityTabFileEntry[],
  filtered: EntityTabFileEntry[],
  selectedFolderIds: string[] | undefined,
): EntityTabFileEntry[] {
  const filteredIds = new Set(filtered.map((entry) => entry.id));
  const source =
    selectedFolderIds && selectedFolderIds.length > 0 ? filtered : entries;
  return source
    .filter((entry) => {
      if (!filteredIds.has(entry.id) && filtered !== entries) return false;
      if (!entry.parentId) return true;
      // Selected nested folder: show as a root row in the task preview.
      return (
        selectedFolderIds != null &&
        selectedFolderIds.length > 0 &&
        entry.kind === "folder" &&
        !filteredIds.has(entry.parentId)
      );
    })
    .slice()
    .sort(compareFileEntries);
}

/** Flatten folder → nested folders + files under each root. */
function collectFilesPreviewRows(
  scope: EntityTabFileEntry[],
  roots: EntityTabFileEntry[],
): { entry: EntityTabFileEntry; depth: number }[] {
  const byParent = new Map<string | null, EntityTabFileEntry[]>();
  for (const entry of scope) {
    const key = entry.parentId;
    const list = byParent.get(key);
    if (list) list.push(entry);
    else byParent.set(key, [entry]);
  }
  for (const list of byParent.values()) {
    list.sort(compareFileEntries);
  }

  const rows: { entry: EntityTabFileEntry; depth: number }[] = [];
  const visit = (entry: EntityTabFileEntry, depth: number) => {
    rows.push({ entry, depth });
    if (entry.kind !== "folder") return;
    for (const child of byParent.get(entry.id) ?? []) {
      visit(child, depth + 1);
    }
  };
  for (const root of roots) {
    visit(root, 0);
  }
  return rows;
}

function TabKindIcon({ tab }: { tab: EntityTab }) {
  if (isTkpPriceHardcodeTab(tab))
    return <FileText className="size-3.5" aria-hidden />;
  if (isProjectGanttHardcodeTab(tab))
    return <Table2 className="size-3.5" aria-hidden />;
  if (isEntityFilesTab(tab)) return <Folder className="size-3.5" aria-hidden />;
  if (isEntityChecklistTab(tab))
    return <ListTodo className="size-3.5" aria-hidden />;
  if (isEntityHistoryTab(tab))
    return <History className="size-3.5" aria-hidden />;
  if (isEntityTimeSessionsTab(tab))
    return <Clock className="size-3.5" aria-hidden />;
  if (isEntityAutomationTasksTab(tab))
    return <ListTodo className="size-3.5" aria-hidden />;
  if (isEntityRecordsTab(tab))
    return <StickyNote className="size-3.5" aria-hidden />;
  if (isEntityMirrorTab(tab)) return <Link2 className="size-3.5" aria-hidden />;
  if (isEntityTabWithLinkedEntity(tab))
    return <Table2 className="size-3.5" aria-hidden />;
  return <LayoutGrid className="size-3.5" aria-hidden />;
}

function EmptyPreview({ children }: { children: ReactNode }) {
  return (
    <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>
  );
}

function RecordsPreview({
  entity,
  record,
  tab,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
}) {
  return (
    <RecordNotesEditor
      entity={entity}
      record={record}
      tab={tab}
      limit={PREVIEW_LIMIT}
      compact
    />
  );
}

function ChecklistPreview({
  entity,
  record,
  tab,
  readOnly = false,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  readOnly?: boolean;
}) {
  return (
    <RecordChecklistEditor
      entity={entity}
      record={record}
      tab={tab}
      limit={PREVIEW_LIMIT}
      compact
      readOnly={readOnly}
    />
  );
}

function filesUploadFolderId(
  tab: EntityTab,
  selectedFolderIds: string[] | undefined,
): string {
  if (selectedFolderIds?.length === 1) return selectedFolderIds[0] ?? "";
  // One configured folder (e.g. «Результат» on заявке ПБК) is the place
  // acceptance looks at — put the file there, not in the tab root.
  if (
    (selectedFolderIds?.length ?? 0) === 0 &&
    tab.defaultFolders.length === 1
  ) {
    return tab.defaultFolders[0]?.id ?? "";
  }
  return "";
}

function FilesPreview({
  entity,
  record,
  tab,
  selectedFolderIds,
  allowMove = false,
  allowUpload = false,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  selectedFolderIds?: string[];
  allowMove?: boolean;
  allowUpload?: boolean;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [destinationId, setDestinationId] = useState<string>("");
  const [actionError, setActionError] = useState<string | null>(null);

  const role = useCurrentRole();
  const valueKey = getEntityTabFilesValueKey(tab.id);
  const entries = useMemo(
    () =>
      filterFilesTabEntriesForDepartmentHead(
        parseEntityTabFileEntries(record.values[valueKey]),
        role,
      ),
    [record.values, role, valueKey],
  );

  const filtered = useMemo(
    () => filterFilesTabEntries(entries, tab, selectedFolderIds),
    [entries, selectedFolderIds, tab],
  );

  const rows = useMemo(() => {
    const roots = filesPreviewRoots(entries, filtered, selectedFolderIds);
    return collectFilesPreviewRows(filtered, roots);
  }, [entries, filtered, selectedFolderIds]);

  const byId = useMemo(() => {
    const map = new Map<string, EntityTabFileEntry>();
    for (const entry of entries) map.set(entry.id, entry);
    return map;
  }, [entries]);

  const moveTargets = useMemo(() => {
    const folders = filtered
      .filter((entry) => entry.kind === "folder")
      .slice()
      .sort((a, b) =>
        folderPathLabel(byId, a.id).localeCompare(
          folderPathLabel(byId, b.id),
          "ru",
        ),
      );
    return folders.map((folder) => ({
      id: folder.id,
      label: folderPathLabel(byId, folder.id),
    }));
  }, [byId, filtered]);

  const allowRootMove =
    allowMove && !(selectedFolderIds && selectedFolderIds.length > 0);

  const canChooseDestination =
    allowMove && (moveTargets.length > 0 || allowRootMove);

  const fileIds = useMemo(
    () =>
      rows
        .filter((row) => row.entry.kind === "file")
        .map((row) => row.entry.id),
    [rows],
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedCount = selectedIds.length;
  const allFilesSelected =
    fileIds.length > 0 && fileIds.every((id) => selectedSet.has(id));

  const fileCount = fileIds.length;
  const shown = rows.slice(0, FILES_PREVIEW_LIMIT);
  const rest = rows.length - shown.length;
  const hasFilter = (selectedFolderIds?.length ?? 0) > 0;

  const destinationLabel =
    destinationId === FILES_ROOT_VALUE
      ? "Корень"
      : destinationId
        ? (moveTargets.find((item) => item.id === destinationId)?.label ??
          "Папка")
        : "Куда переместить…";

  function toggleSelected(id: string) {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  function clearSelection() {
    setSelectedIds([]);
    setDestinationId("");
    setActionError(null);
  }

  function selectAllFiles() {
    setSelectedIds(fileIds);
  }

  const viewerFiles = useMemo(
    () =>
      filtered
        .filter((entry) => entry.kind === "file")
        .map((entry) => ({
          id: entry.id,
          name: entry.name,
          mimeType: entry.mimeType,
          size: entry.size,
          storagePath: entry.storagePath,
          dataUrl: entry.dataUrl,
        })),
    [filtered],
  );

  function openFile(entry: EntityTabFileEntry) {
    if (entry.kind !== "file") return;
    setActionError(null);
    setViewerId(entry.id);
  }

  async function downloadFile(entry: EntityTabFileEntry) {
    if (entry.kind !== "file") return;
    setActionError(null);
    setDownloadingId(entry.id);
    try {
      await downloadEntityTabFile(entry);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Не удалось скачать файл",
      );
    } finally {
      setDownloadingId(null);
    }
  }

  async function downloadFolder(entry: EntityTabFileEntry) {
    if (entry.kind !== "folder") return;
    setActionError(null);
    setDownloadingId(entry.id);
    try {
      await downloadEntityTabFolder(entries, entry.id, entry.name);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Не удалось скачать папку",
      );
    } finally {
      setDownloadingId(null);
    }
  }

  async function downloadAllFiles() {
    if (fileCount === 0) return;
    setActionError(null);
    setDownloadingId(ALL_FILES_DOWNLOAD_ID);
    try {
      await downloadEntityTabFiles(filtered, tab.name.trim() || "Файлы");
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Не удалось скачать файлы",
      );
    } finally {
      setDownloadingId(null);
    }
  }

  async function moveSelected() {
    if (!canChooseDestination || selectedCount === 0 || !destinationId) return;

    const nextParentId =
      destinationId === FILES_ROOT_VALUE ? null : destinationId;

    if (nextParentId) {
      const target = byId.get(nextParentId);
      if (!target || target.kind !== "folder") {
        setActionError("Папка назначения не найдена");
        return;
      }
    } else if (!allowRootMove) {
      setActionError("В выбранных папках корень недоступен");
      return;
    }

    const movingFiles = entries.filter(
      (item) => item.kind === "file" && selectedSet.has(item.id),
    );
    if (movingFiles.length === 0) return;

    const alreadyThere = movingFiles.every(
      (item) => (item.parentId ?? null) === nextParentId,
    );
    if (alreadyThere) {
      setActionError("Файлы уже в этой папке");
      return;
    }

    const nameSet = new Set(
      entries
        .filter(
          (item) =>
            item.kind === "file" &&
            !selectedSet.has(item.id) &&
            (item.parentId ?? null) === nextParentId,
        )
        .map((item) => item.name.trim().toLocaleLowerCase("ru")),
    );
    for (const file of movingFiles) {
      const key = file.name.trim().toLocaleLowerCase("ru");
      if (nameSet.has(key)) {
        setActionError(`В папке назначения уже есть файл «${file.name}»`);
        return;
      }
      nameSet.add(key);
    }

    setActionError(null);
    setMoving(true);
    try {
      const latestValues =
        (
          await getEntityRecordById(
            getEntityConfig().entities.find((item) => item.id === entity.id),
            record.id,
          )
        )?.values ?? record.values;
      const latestEntries = parseEntityTabFileEntries(latestValues[valueKey]);
      const nextEntries = latestEntries.map((item) =>
        item.kind === "file" && selectedSet.has(item.id)
          ? { ...item, parentId: nextParentId }
          : item,
      );
      // Patch only the files tab key — store merges into existing values.
      await runAsTaskFormWrite(() =>
        updateEntityRecord(entity.id, record.id, {
          [valueKey]: serializeEntityTabFileEntries(nextEntries),
        }),
      );
      clearSelection();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Не удалось переместить файлы",
      );
    } finally {
      setMoving(false);
    }
  }

  async function uploadFiles(list: FileList | File[] | null) {
    if (!allowUpload || !list || list.length === 0 || uploading) return;
    setUploading(true);
    setActionError(null);
    try {
      const latestValues =
        (
          await getEntityRecordById(
            getEntityConfig().entities.find((item) => item.id === entity.id),
            record.id,
          )
        )?.values ?? record.values;
      const folderId = filesUploadFolderId(tab, selectedFolderIds);
      const result = await uploadFilesToFilesTabValues({
        entity,
        recordId: record.id,
        tab,
        target: { filesTabId: tab.id, folderId, required: false },
        files: list,
        values: latestValues,
      });
      await runAsTaskFormWrite(() =>
        updateEntityRecord(entity.id, record.id, {
          [valueKey]: result.values[valueKey] ?? "",
        }),
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : "Не удалось загрузить файлы",
      );
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
      if (folderInputRef.current) folderInputRef.current.value = "";
    }
  }

  const dropHandlers = allowUpload
    ? {
        onDragEnter: (event: DragEvent) => {
          event.preventDefault();
          event.stopPropagation();
          dragDepthRef.current += 1;
          if (event.dataTransfer.types.includes("Files")) setDragOver(true);
        },
        onDragOver: (event: DragEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (event.dataTransfer.types.includes("Files")) {
            event.dataTransfer.dropEffect = "copy";
          }
        },
        onDragLeave: (event: DragEvent) => {
          event.preventDefault();
          event.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDragOver(false);
        },
        onDrop: (event: DragEvent) => {
          event.preventDefault();
          event.stopPropagation();
          dragDepthRef.current = 0;
          setDragOver(false);
          void uploadFiles(event.dataTransfer.files);
        },
      }
    : {};

  const uploadInputs = allowUpload ? (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => void uploadFiles(event.target.files)}
      />
      <input
        ref={(node) => {
          folderInputRef.current = node;
          if (node) {
            node.setAttribute("webkitdirectory", "");
            node.setAttribute("directory", "");
          }
        }}
        type="file"
        multiple
        className="hidden"
        onChange={(event) => void uploadFiles(event.target.files)}
      />
    </>
  ) : null;

  const uploadActions = allowUpload ? (
    <div className="flex shrink-0 items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 gap-1 px-2 text-xs"
        disabled={uploading || moving}
        onClick={() => fileInputRef.current?.click()}
      >
        <Upload className="size-3.5" />
        {uploading ? "Загрузка…" : "Файлы"}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-7 gap-1 px-2 text-xs"
        disabled={uploading || moving}
        onClick={() => folderInputRef.current?.click()}
      >
        <FolderUp className="size-3.5" />
        Папка
      </Button>
    </div>
  ) : null;

  if (rows.length === 0) {
    return (
      <div
        className={cn(
          "flex flex-col gap-2 rounded-xl",
          allowUpload && "border border-dashed px-3 py-3",
          dragOver
            ? "border-primary bg-primary/5"
            : allowUpload
              ? "border-border/80"
              : null,
        )}
        {...dropHandlers}
      >
        <EmptyPreview>
          {hasFilter
            ? "Выбранные папки пусты или не найдены"
            : "Файлов пока нет"}
        </EmptyPreview>
        {allowUpload ? (
          <div className="flex flex-wrap items-center justify-center gap-2 pb-1">
            {uploadActions}
          </div>
        ) : null}
        {actionError ? (
          <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
            {actionError}
          </p>
        ) : null}
        {uploadInputs}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-2 rounded-xl",
        dragOver && "bg-primary/5 ring-2 ring-primary/15",
      )}
      {...dropHandlers}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <p className="text-[11px] text-muted-foreground">
          {fileCount > 0
            ? `${fileCount} ${pluralRu(fileCount, "файл", "файла", "файлов")}`
            : "Только папки — файлов пока нет"}
          {hasFilter ? " · выбранные папки" : ""}
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {fileCount > 0 ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              disabled={downloadingId != null || moving || uploading}
              loading={downloadingId === ALL_FILES_DOWNLOAD_ID}
              onClick={() => downloadAllFiles()}
            >
              <Download className="size-3.5" />
              Скачать все
            </Button>
          ) : null}
          {allowMove && fileCount > 0 && selectedCount === 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px] text-muted-foreground"
              onClick={selectAllFiles}
            >
              Выбрать все
            </Button>
          ) : null}
          {uploadActions}
        </div>
      </div>

      {allowMove && selectedCount > 0 ? (
        <div className="flex flex-col gap-2 rounded-xl border border-border/80 bg-muted/25 p-2.5 sm:flex-row sm:items-center">
          <p className="shrink-0 text-xs font-medium text-foreground">
            Выбрано: {selectedCount}
          </p>
          <Select
            value={destinationId || undefined}
            disabled={moving || !canChooseDestination}
            onValueChange={(next) => {
              if (next == null) return;
              setDestinationId(String(next));
              setActionError(null);
            }}
          >
            <SelectTrigger className="h-8 min-w-0 flex-1 bg-background">
              <SelectValue placeholder="Куда переместить…">
                {destinationLabel}
              </SelectValue>
            </SelectTrigger>
            <SelectContent align="start">
              {allowRootMove ? (
                <SelectItem value={FILES_ROOT_VALUE}>Корень</SelectItem>
              ) : null}
              {moveTargets.map((folder) => (
                <SelectItem key={folder.id} value={folder.id}>
                  {folder.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5"
              disabled={moving || !destinationId || !canChooseDestination}
              onClick={() => void moveSelected()}
            >
              <FolderInput className="size-3.5" aria-hidden />
              {moving ? "Перемещение…" : "Переместить"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8"
              disabled={moving}
              onClick={clearSelection}
            >
              Отмена
            </Button>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <p className="rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
          {actionError}
        </p>
      ) : null}

      <ul className="flex flex-col gap-1">
        {shown.map(({ entry, depth }) => {
          const isFile = entry.kind === "file";
          const sizeLabel = isFile ? formatEntityFileSize(entry.size) : "";
          const canOpen = isFile && Boolean(entry.dataUrl || entry.storagePath);
          const indent = Math.min(depth, 6) * 14;
          const selected = selectedSet.has(entry.id);
          const folderLabel = isFile
            ? entry.parentId
              ? folderPathLabel(byId, entry.parentId)
              : "Корень"
            : null;

          if (isFile) {
            const busy = downloadingId != null || moving;
            return (
              <li key={entry.id} style={{ paddingLeft: indent }}>
                <div
                  className={cn(
                    "group/row flex items-start gap-2 rounded-lg border px-2.5 py-2 transition-colors",
                    selected
                      ? "border-primary/40 bg-primary/5"
                      : "border-border/60 bg-background",
                  )}
                >
                  {allowMove ? (
                    <button
                      type="button"
                      className={cn(
                        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                        selected
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border/80 bg-background hover:border-foreground/30",
                      )}
                      aria-label={selected ? "Снять выбор" : "Выбрать"}
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => toggleSelected(entry.id)}
                    >
                      {selected ? <Check className="size-2.5" /> : null}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={!canOpen}
                    onClick={() => openFile(entry)}
                    className={cn(
                      "flex min-w-0 flex-1 items-start gap-2.5 text-left text-sm transition-colors",
                      canOpen ? "hover:text-primary" : "opacity-70",
                    )}
                  >
                    <FileText
                      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">
                        {entry.name}
                      </span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                        {folderLabel ? (
                          <span className="truncate">
                            <span className="tracking-wide uppercase opacity-70">
                              Папка
                            </span>{" "}
                            {folderLabel}
                          </span>
                        ) : null}
                        {sizeLabel ? (
                          <span className="tabular-nums">{sizeLabel}</span>
                        ) : null}
                      </span>
                    </span>
                    {canOpen ? (
                      <ExternalLink
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                    ) : null}
                  </button>
                  {canOpen ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="mt-0.5 size-7 shrink-0 text-muted-foreground"
                      aria-label="Скачать"
                      title="Скачать"
                      disabled={busy}
                      loading={downloadingId === entry.id}
                      onClick={() => downloadFile(entry)}
                    >
                      <Download className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          }

          const folderFileCount = countFilesUnderFolder(entries, entry.id);
          const folderBusy = downloadingId != null || moving;
          return (
            <li
              key={entry.id}
              className="group/row flex items-center gap-2.5 rounded-lg border border-border/50 bg-muted/20 px-3 py-2 text-sm"
              style={{ marginLeft: indent }}
            >
              <Folder
                className={cn(
                  "size-4 shrink-0",
                  !entry.color && "text-muted-foreground",
                )}
                style={entry.color ? { color: entry.color } : undefined}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                {entry.name}
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {folderFileCount > 0
                  ? `${folderFileCount} ${pluralRu(folderFileCount, "файл", "файла", "файлов")}`
                  : "папка"}
              </span>
              {folderFileCount > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="size-7 shrink-0 text-muted-foreground"
                  aria-label="Скачать папку"
                  title="Скачать папку"
                  disabled={folderBusy}
                  loading={downloadingId === entry.id}
                  onClick={() => downloadFolder(entry)}
                >
                  <Download className="size-3.5" />
                </Button>
              ) : null}
            </li>
          );
        })}
        {rest > 0 ? (
          <li className="py-1 text-center text-[11px] text-muted-foreground">
            и ещё {rest}
          </li>
        ) : null}
      </ul>

      {allowMove && selectedCount > 0 && !allFilesSelected && fileCount > 1 ? (
        <button
          type="button"
          className="self-start px-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          disabled={moving}
          onClick={selectAllFiles}
        >
          Выбрать все файлы
        </button>
      ) : null}

      {uploadInputs}

      <EntityFileViewer
        open={viewerId != null}
        onOpenChange={(open) => {
          if (!open) setViewerId(null);
        }}
        files={viewerFiles}
        activeId={viewerId}
        onActiveIdChange={setViewerId}
      />
    </div>
  );
}

function historyActionLabel(
  entity: Entity,
  action: "insert" | "update" | "delete",
  changes: Record<string, { old: string | null; new: string | null }>,
) {
  if (action === "insert") return "Создание записи";
  if (action === "delete") return "Удаление записи";
  const fieldIds = Object.keys(changes).filter((key) =>
    entity.fields.some((field) => field.id === key),
  );
  if (fieldIds.length === 0) {
    const count = Object.keys(changes).length;
    return count > 0 ? `Изменено: ${count}` : "Изменение записи";
  }
  const names = fieldIds
    .slice(0, 2)
    .map((id) => resolveEntityFieldLabel(entity.fields, id));
  const extra = fieldIds.length - names.length;
  return `Изменено: ${names.join(", ")}${extra > 0 ? ` · +${extra}` : ""}`;
}

function HistoryPreview({
  entity,
  record,
}: {
  entity: Entity;
  record: EntityRecord;
}) {
  const { entities } = useEntityConfig();
  const { events, status } = useEntityRecordEvents({ recordId: record.id });
  const shown = events.slice(0, PREVIEW_LIMIT);
  const rest = events.length - shown.length;

  if (status === "loading" && events.length === 0) {
    return <EmptyPreview>Загрузка истории…</EmptyPreview>;
  }
  if (events.length === 0) {
    return <EmptyPreview>Событий пока нет</EmptyPreview>;
  }

  return (
    <ul className="flex flex-col gap-2">
      {shown.map((event) => {
        const actor =
          getSystemUserNameByAuthId(entities, event.actorId) ??
          (event.actorId ? "Пользователь" : "Система");
        return (
          <li
            key={event.id}
            className="rounded-lg border border-border/60 bg-background px-3 py-2.5"
          >
            <p className="text-[11px] text-muted-foreground">
              {actor}
              {" · "}
              {formatTimestampDisplay(event.createdAt)}
            </p>
            <p className="mt-0.5 line-clamp-2 text-sm text-foreground">
              {historyActionLabel(entity, event.action, event.changes)}
            </p>
          </li>
        );
      })}
      {rest > 0 ? (
        <li className="text-center text-[11px] text-muted-foreground">
          и ещё {rest}
        </li>
      ) : null}
    </ul>
  );
}

function TimeSessionsPreview({
  entity,
  record,
}: {
  entity: Entity;
  record: EntityRecord;
}) {
  const { entities } = useEntityConfig();
  const entries = listRecordTimeEntries(entity, record.id, entities);
  if (!entries) {
    return <EmptyPreview>Учёт времени не настроен</EmptyPreview>;
  }
  if (entries.length === 0) {
    return <EmptyPreview>Сессий пока нет</EmptyPreview>;
  }
  const shown = entries.slice(0, PREVIEW_LIMIT);
  const rest = entries.length - shown.length;

  return (
    <ul className="flex flex-col gap-2">
      {shown.map((row) => {
        const employeeName = row.employeeId
          ? getSystemUserName(entities, row.employeeId)
          : null;
        const startLabel = row.startedAt
          ? formatDatetimeDisplay(toLocalDatetime(row.startedAt))
          : "—";
        return (
          <li
            key={row.entry.id}
            className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background px-3 py-2.5"
          >
            <div className="min-w-0">
              <p className="truncate text-sm text-foreground">
                {startLabel}
                {row.running ? " · идёт" : ""}
              </p>
              {employeeName ? (
                <p className="truncate text-[11px] text-muted-foreground">
                  {employeeName}
                </p>
              ) : null}
            </div>
            <span className="shrink-0 text-sm font-medium tabular-nums text-foreground">
              {row.hours != null
                ? `${formatEntityComputedNumber(row.hours)} ч`
                : row.running
                  ? "…"
                  : "—"}
            </span>
          </li>
        );
      })}
      {rest > 0 ? (
        <li className="text-center text-[11px] text-muted-foreground">
          и ещё {rest}
        </li>
      ) : null}
    </ul>
  );
}

function FieldsPreview({
  entity,
  record,
  tab,
  onOpenRecord,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const valueContext = useEntityValueContext();
  const groups = useMemo(() => {
    const fields = entity.fields.filter((field) => {
      if (isEntityNameField(field)) return false;
      if (!isEntityFieldVisibleOnRecord(field)) return false;
      if (
        !isEntityFieldVisibleByConditions(valueContext, entity, record, field)
      ) {
        return false;
      }
      const groupName = getEntityFieldGroupName(field.group);
      if (groupName === PRIMARY_ENTITY_FIELD_GROUP) return false;
      if (
        getEntityFieldGroupArea(groupName, entity.fieldGroups) === "primary"
      ) {
        return false;
      }
      return getEntityFieldTabId(field) === tab.id;
    });
    return groupEntityFields(
      fields,
      filterEntityFieldGroupsForTab(entity.fieldGroups, tab.id, fields),
    ).filter((group) => group.fields.length > 0);
  }, [entity, tab.id, valueContext, record]);

  if (groups.length === 0) {
    return <EmptyPreview>На этой вкладке нет полей</EmptyPreview>;
  }

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <section
          key={group.name}
          className="overflow-hidden rounded-lg border border-border/60 bg-background"
        >
          <header className="flex h-8 items-center border-b border-border/60 bg-muted/30 px-3">
            <h3 className="min-w-0 truncate text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              {group.name}
            </h3>
          </header>
          <div className="divide-y divide-border/50">
            {group.fields.map((field: EntityField) => (
              <div
                key={field.id}
                className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-start gap-2 px-3 py-2"
              >
                <p className="truncate text-[11px] font-medium text-muted-foreground">
                  {getEntityFieldDisplayName(field)}
                </p>
                <RecordValue
                  ctx={valueContext}
                  entity={entity}
                  record={record}
                  field={field}
                  className="text-sm text-foreground"
                  onOpenRelation={onOpenRecord}
                />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function LinkedEntityPreview({
  tab,
  parentEntityId,
  parentRecordId,
  readOnly,
  onOpenRecord,
}: {
  tab: EntityTab;
  parentEntityId: string;
  parentRecordId: string;
  readOnly: boolean;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const { entities } = useEntityConfig();
  const linkedEntity =
    entities.find((item) => item.id === tab.linkedEntityId) ?? null;

  if (!linkedEntity) {
    return <EmptyPreview>Связанная сущность не найдена</EmptyPreview>;
  }

  return (
    <RecordEntityTabPanel
      tab={tab}
      linkedEntity={linkedEntity}
      parentEntityId={parentEntityId}
      parentRecordId={parentRecordId}
      entities={entities}
      readOnly={readOnly}
      // Task viewTabs are the grant — protocol / linked rows stay visible
      // even when the assignee’s entity scope is «own» (менеджер ≠ создатель).
      revealDespiteScope
      onOpenRelation={onOpenRecord}
      emptyHint={
        readOnly
          ? undefined
          : "Добавьте записи здесь — карточку основной записи открывать не нужно."
      }
    />
  );
}

function MirrorPreview({
  hostEntity,
  hostRecord,
  tab,
  onOpenRecord,
}: {
  hostEntity: Entity;
  hostRecord: EntityRecord;
  tab: EntityTab;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  const { entities } = useEntityConfig();
  const resolved = resolveEntityMirrorTab(
    tab,
    hostEntity,
    hostRecord,
    entities,
  );

  // Page scope may only have the task host (ТКП); lead files/comments need
  // an explicit fetch of the mirrored record.
  const sourceRecordValue = useAsyncValue(async () => {
    if (!resolved?.sourceRecordId) return null;
    if (resolved.sourceRecord) return resolved.sourceRecord;
    return (
      (await getEntityRecordById(
        resolved.sourceEntity,
        resolved.sourceRecordId,
      )) ?? null
    );
  }, [
    resolved?.sourceEntity,
    resolved?.sourceRecord,
    resolved?.sourceRecordId,
  ]);

  if (!resolved) {
    return (
      <EmptyPreview>
        Настройте поле связи и вкладку источника для этой вкладки
      </EmptyPreview>
    );
  }

  const { relationField, sourceEntity, sourceTab } = resolved;
  if (!resolved.sourceRecordId) {
    return (
      <EmptyPreview>
        В поле «{getEntityFieldDisplayName(relationField)}» не выбрана запись
      </EmptyPreview>
    );
  }

  if (sourceRecordValue.status !== "ready") {
    return <EmptyPreview>Загрузка…</EmptyPreview>;
  }

  const sourceRecord = sourceRecordValue.value;
  if (!sourceRecord) {
    return (
      <EmptyPreview>
        В поле «{getEntityFieldDisplayName(relationField)}» не выбрана запись
      </EmptyPreview>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] text-muted-foreground">
        Данные записи · вкладка «{sourceTab.name.trim() || "Вкладка"}»
      </p>
      <TabPreviewBody
        entity={sourceEntity}
        record={sourceRecord}
        tab={sourceTab}
        depth={1}
        onOpenRecord={onOpenRecord}
      />
    </div>
  );
}

function TabPreviewBody({
  entity,
  record,
  tab,
  filesTabEntryIds,
  filesTabAllowMove = false,
  filesTabAllowUpload = false,
  depth = 0,
  readOnly = true,
  relatedTabsWritable = false,
  onOpenRecord,
}: {
  entity: Entity;
  record: EntityRecord;
  tab: EntityTab;
  filesTabEntryIds?: Record<string, string[]>;
  filesTabAllowMove?: boolean;
  filesTabAllowUpload?: boolean;
  /** Prevent infinite mirror → mirror recursion. */
  depth?: number;
  readOnly?: boolean;
  relatedTabsWritable?: boolean;
  onOpenRecord?: (entityId: string, recordId: string) => void;
}) {
  if (isTkpPriceHardcodeTab(tab)) {
    return (
      <TkpReviewHardcodeSlot
        entity={entity}
        record={record}
        readOnly={readOnly}
        sections={["commercial"]}
        forceShowCommercialPricing
      />
    );
  }
  if (isProjectGanttHardcodeTab(tab)) {
    return (
      <ProjectGanttHardcodeSlot
        entity={entity}
        record={record}
        readOnly={readOnly}
      />
    );
  }
  if (isEntityRecordsTab(tab)) {
    return <RecordsPreview entity={entity} record={record} tab={tab} />;
  }
  if (isEntityChecklistTab(tab)) {
    // Task viewTabs grant edit (same as notes): assignee can check items.
    return <ChecklistPreview entity={entity} record={record} tab={tab} />;
  }
  if (isEntityFilesTab(tab)) {
    return (
      <FilesPreview
        entity={entity}
        record={record}
        tab={tab}
        selectedFolderIds={filesTabEntryIds?.[tab.id]}
        allowMove={filesTabAllowMove}
        allowUpload={filesTabAllowUpload}
      />
    );
  }
  if (isEntityHistoryTab(tab)) {
    return <HistoryPreview entity={entity} record={record} />;
  }
  if (isEntityTimeSessionsTab(tab)) {
    return <TimeSessionsPreview entity={entity} record={record} />;
  }
  if (isEntityAutomationTasksTab(tab)) {
    return (
      <EmptyPreview>
        Задания автоматизации открываются на карточке записи
      </EmptyPreview>
    );
  }
  if (isEntityMirrorTab(tab)) {
    if (depth > 0) {
      return <EmptyPreview>Вложенное зеркало недоступно в задаче</EmptyPreview>;
    }
    return (
      <MirrorPreview
        hostEntity={entity}
        hostRecord={record}
        tab={tab}
        onOpenRecord={onOpenRecord}
      />
    );
  }
  if (isEntityTabWithLinkedEntity(tab)) {
    return (
      <LinkedEntityPreview
        tab={tab}
        parentEntityId={entity.id}
        parentRecordId={record.id}
        readOnly={!relatedTabsWritable}
        onOpenRecord={onOpenRecord}
      />
    );
  }
  return (
    <FieldsPreview
      entity={entity}
      record={record}
      tab={tab}
      onOpenRecord={onOpenRecord}
    />
  );
}

/**
 * Task form shell: «Заполнить» + read-only card tabs from «Просмотреть вкладки».
 * Switches via tabs when view tabs (or fill + view tabs) are configured.
 */
export function TaskViewTabsPreview({
  entity,
  record,
  tabIds,
  filesTabEntryIds,
  filesTabAllowMove = false,
  filesTabAllowUpload = false,
  fillSlot,
  fillBadge,
  className,
  readOnly = true,
  relatedTabsWritable = false,
  omitPriceHardcodeTab = false,
  onOpenRecord,
}: TaskViewTabsPreviewProps) {
  const role = useCurrentRole();
  const showCommercialPricing = useMemo(
    () => resolveTkpReviewCostVisibility(role, entity.id).showCommercialPricing,
    [entity.id, role],
  );
  const { entities } = useEntityConfig();
  // Tab ids come from the task’s «Просмотреть вкладки» action — that is the
  // grant for the assignee. Do not re-check entity tab ACL here: roles like
  // «Руководитель отдела» often have Lead `read: false` (browse denied) but
  // must still open ТЗ / тех. исходные / протокол inside the assigned task.
  const viewTabs = useMemo(() => {
    const selected = tabIds
      .map((id) => entity.tabs.find((tab) => tab.id === id))
      .filter((tab): tab is EntityTab => tab != null);
    const withPrice = omitPriceHardcodeTab
      ? selected.filter((tab) => !isTkpPriceHardcodeTab(tab))
      : withTkpPriceHardcodeTab(selected, entity, entities, {
          showCommercialPricing,
          recordValues: record.values,
        });
    return withProjectGanttHardcodeTab(withPrice, entity);
  }, [
    entities,
    entity,
    omitPriceHardcodeTab,
    record.values,
    showCommercialPricing,
    tabIds,
  ]);

  const hasFill = fillSlot != null;
  const defaultTab = hasFill ? FILL_TAB_ID : (viewTabs[0]?.id ?? FILL_TAB_ID);
  const [tab, setTab] = useState(defaultTab);
  const [hadFill, setHadFill] = useState(hasFill);

  // When «Заполнить» appears after choosing an outcome, open it.
  if (hasFill !== hadFill) {
    setHadFill(hasFill);
    if (hasFill) setTab(FILL_TAB_ID);
  }

  // Only fill, no view tabs — render form as-is.
  if (viewTabs.length === 0) {
    return fillSlot ? (
      <div
        className={cn(
          "rounded-xl border border-border/70 bg-card px-3 py-3 shadow-xs",
          className,
        )}
      >
        {fillSlot}
      </div>
    ) : null;
  }

  const active =
    (hasFill && tab === FILL_TAB_ID) || viewTabs.some((item) => item.id === tab)
      ? tab
      : hasFill
        ? FILL_TAB_ID
        : (viewTabs[0]?.id ?? FILL_TAB_ID);

  const triggerClass =
    "!h-auto min-h-0 flex-none gap-1.5 self-stretch rounded-md px-3 text-sm font-medium transition-colors data-active:shadow-sm";

  return (
    <Tabs
      value={active}
      onValueChange={(next) => {
        if (typeof next === "string" && next) setTab(next);
      }}
      className={cn("flex min-h-0 flex-col gap-4", className)}
    >
      <div className="flex h-9 w-full shrink-0 items-stretch overflow-x-auto rounded-lg bg-muted p-1">
        <TabsList className="!h-auto min-h-0 w-auto flex-none items-stretch justify-start gap-0.5 self-stretch bg-transparent p-0">
          {hasFill ? (
            <TabsTrigger value={FILL_TAB_ID} className={triggerClass}>
              <ClipboardPen
                className="size-3.5 shrink-0 opacity-70"
                aria-hidden
              />
              <span className="truncate">Заполнить</span>
              {fillBadge}
            </TabsTrigger>
          ) : null}
          {viewTabs.map((item) => {
            const checklistProgress = isEntityChecklistTab(item)
              ? getEntityTabChecklistProgress(
                  parseEntityTabChecklistItems(
                    record.values[getEntityTabChecklistValueKey(item.id)],
                  ),
                )
              : null;
            return (
              <TabsTrigger
                key={item.id}
                value={item.id}
                className={triggerClass}
              >
                <span className="shrink-0 opacity-70">
                  <TabKindIcon tab={item} />
                </span>
                <span className="max-w-[10rem] truncate">
                  {item.name.trim() || "Вкладка"}
                </span>
                {checklistProgress && checklistProgress.total > 0 ? (
                  <span className="text-[11px] font-normal text-muted-foreground">
                    {checklistProgress.done}/{checklistProgress.total}
                  </span>
                ) : null}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>

      {hasFill ? (
        <TabsContent
          value={FILL_TAB_ID}
          className="mt-0 min-h-0 flex-1 overflow-y-auto rounded-xl border border-border/70 bg-card px-3 py-3 shadow-xs"
        >
          {fillSlot}
        </TabsContent>
      ) : null}

      {viewTabs.map((item) => (
        <TabsContent
          key={item.id}
          value={item.id}
          className="mt-0 min-h-0 flex-1 overflow-y-auto rounded-xl border border-border/70 bg-card px-3 py-3 shadow-xs"
        >
          <TabPreviewBody
            entity={entity}
            record={record}
            tab={item}
            filesTabEntryIds={filesTabEntryIds}
            filesTabAllowMove={filesTabAllowMove}
            filesTabAllowUpload={filesTabAllowUpload}
            readOnly={readOnly}
            relatedTabsWritable={relatedTabsWritable}
            onOpenRecord={onOpenRecord}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
}
