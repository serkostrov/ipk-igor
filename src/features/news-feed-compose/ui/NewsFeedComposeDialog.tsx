import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  ensureEntityRecords,
  findLegalEntitiesEntity,
  getFeedCityOptions,
  getRelationRecordOptions,
  getSystemUsersEntity,
  parseEntityRelationIds,
  RelationSelect,
  serializeEntityRelationIds,
  useEntityConfig,
} from "@/entities/entity";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import {
  assertFeedFileAllowed,
  assertFeedFilesCount,
  expandFeedPollAudience,
  FEED_FILE_ACCEPT,
  FEED_MAX_FILES_PER_POST,
  formatFeedFileSize,
  type FeedAttachmentUploadProgress,
  type FeedLinkInput,
  type FeedPollAudienceTarget,
  type FeedPost,
  type FeedPostInput,
  loadNewsFeedPost,
  publishNewsFeedPost,
  saveNewsFeedPollEndsAt,
  saveNewsFeedPost,
} from "@/entities/news-feed";
import { Button } from "@/shared/ui/button";
import { DatePicker } from "@/shared/ui/date-picker";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Switch } from "@/shared/ui/switch";
import { RichTextEditor } from "@/shared/ui/rich-text-editor";
import { TimePicker } from "@/shared/ui/time-picker";
import { Progress } from "@/shared/ui/progress";
import { createAbortError, isAbortError } from "@/shared/lib/abort";
import { cn } from "@/shared/lib/cn";
import { joinDatetime, splitDatetime } from "@/shared/lib/format-date";
import { serializeRichTextValue } from "@/shared/lib/rich-text";
import {
  NewsFeedPollAudienceFields,
  type PollAudienceDraft,
} from "./NewsFeedPollAudienceFields";

type DraftLink = {
  kind: "external" | "google_form";
  url: string;
  title: string;
};

type DraftPoll = {
  enabled: boolean;
  question: string;
  allowMultiple: boolean;
  endsAt: string;
  options: string[];
  audience: PollAudienceDraft;
};

function emptyAudience(legalEntityIds: string[] = []): PollAudienceDraft {
  return {
    mode: "legal_entities",
    legalEntityIds: [...legalEntityIds],
    branchIds: [],
    employeeRecordIds: [],
  };
}

function emptyPoll(legalEntityIds: string[] = []): DraftPoll {
  return {
    enabled: false,
    question: "",
    allowMultiple: false,
    endsAt: "",
    options: ["", ""],
    audience: emptyAudience(legalEntityIds),
  };
}

function linksFromPost(post: FeedPost | null): DraftLink[] {
  if (!post) return [];
  return post.links.map((link) => ({
    kind: link.kind,
    url: link.url,
    title: link.title,
  }));
}

function audienceFromPoll(
  post: FeedPost,
  usersByAuthId: Map<string, string>,
): PollAudienceDraft {
  const poll = post.poll;
  if (!poll) {
    return emptyAudience(post.targetsAll ? [] : post.legalEntityIds);
  }
  const draft = emptyAudience();
  draft.mode = poll.audienceMode;
  for (const target of poll.audienceTargets) {
    if (target.kind === "legal_entity") draft.legalEntityIds.push(target.id);
    if (target.kind === "branch") draft.branchIds.push(target.id);
    if (target.kind === "employee") {
      const recordId = usersByAuthId.get(target.id) ?? target.id;
      draft.employeeRecordIds.push(recordId);
    }
  }
  if (
    draft.mode === "legal_entities" &&
    draft.legalEntityIds.length === 0 &&
    !post.targetsAll
  ) {
    draft.legalEntityIds = [...post.legalEntityIds];
  }
  return draft;
}

function pollFromPost(
  post: FeedPost | null,
  usersByAuthId: Map<string, string>,
): DraftPoll {
  if (!post?.poll) {
    return emptyPoll(post && !post.targetsAll ? post.legalEntityIds : []);
  }
  return {
    enabled: true,
    question: post.poll.question,
    allowMultiple: post.poll.allowMultiple,
    endsAt: post.poll.endsAt ? post.poll.endsAt.slice(0, 16) : "",
    options:
      post.poll.options.length >= 2
        ? post.poll.options.map((item) => item.label)
        : ["", ""],
    audience: audienceFromPoll(post, usersByAuthId),
  };
}

function audienceTargetsFromDraft(
  audience: PollAudienceDraft,
): FeedPollAudienceTarget[] {
  if (audience.mode === "branches") {
    return audience.branchIds.map((id) => ({ kind: "branch", id }));
  }
  if (audience.mode === "employees") {
    return audience.employeeRecordIds.map((id) => ({
      kind: "employee",
      id,
    }));
  }
  return audience.legalEntityIds.map((id) => ({
    kind: "legal_entity",
    id,
  }));
}

function uploadPercent(loaded: number, total: number): number {
  if (!Number.isFinite(loaded) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (loaded / total) * 100));
}

function completedUploadCount(
  progress: FeedAttachmentUploadProgress | null,
): number {
  if (!progress) return 0;
  if (progress.totalBytes > 0 && progress.loadedBytes >= progress.totalBytes) {
    return progress.fileIndex + 1;
  }
  return progress.fileIndex;
}

function validateUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

async function buildInput(params: {
  title: string;
  body: string;
  targetsAll: boolean;
  legalEntityIds: string[];
  targetsAllCities: boolean;
  cityIds: string[];
  links: DraftLink[];
  poll: DraftPoll;
  keepPoll: boolean;
  entities: Parameters<typeof expandFeedPollAudience>[0]["entities"];
}): Promise<FeedPostInput> {
  const links: FeedLinkInput[] = [];
  for (const link of params.links) {
    const url = link.url.trim();
    if (!url) continue;
    if (!validateUrl(url)) {
      throw new Error("Проверьте корректность URL");
    }
    links.push({
      kind: link.kind,
      url,
      title: link.title.trim(),
    });
  }

  let poll: FeedPostInput["poll"] = null;
  if (params.poll.enabled) {
    const question = params.poll.question.trim();
    const options = params.poll.options
      .map((item) => item.trim())
      .filter(Boolean);
    if (!question) throw new Error("Укажите вопрос опроса");
    if (options.length < 2) {
      throw new Error("В опросе должно быть минимум 2 варианта");
    }

    const audience = params.poll.audience;
    if (audience.mode === "branches" && audience.branchIds.length === 0) {
      throw new Error("Выберите хотя бы один филиал для опроса");
    }
    if (
      audience.mode === "employees" &&
      audience.employeeRecordIds.length === 0
    ) {
      throw new Error("Выберите хотя бы одного сотрудника для опроса");
    }

    const draftTargets = audienceTargetsFromDraft(audience);
    const preview = await expandFeedPollAudience({
      entities: params.entities,
      mode: audience.mode,
      targets: draftTargets,
    });
    if (preview.eligibleCount < 1) {
      throw new Error("В аудитории опроса нет участников");
    }

    const users = getSystemUsersEntity(params.entities);
    const recordToAuth = new Map(
      (users?.records ?? [])
        .map((record) => {
          const auth = record.authUserId?.trim();
          return auth ? ([record.id, auth] as const) : null;
        })
        .filter((item): item is readonly [string, string] => Boolean(item)),
    );

    const audienceTargets: FeedPollAudienceTarget[] =
      audience.mode === "employees"
        ? preview.eligibleUserIds.map((id) => ({
            kind: "employee" as const,
            id,
          }))
        : draftTargets.map((target) =>
            target.kind === "employee"
              ? {
                  kind: "employee" as const,
                  id: recordToAuth.get(target.id) ?? target.id,
                }
              : target,
          );

    poll = {
      question,
      allowMultiple: params.poll.allowMultiple,
      endsAt: params.poll.endsAt.trim()
        ? new Date(params.poll.endsAt).toISOString()
        : null,
      options,
      audienceMode: audience.mode,
      audienceTargets,
      eligibleUserIds: preview.eligibleUserIds,
    };
  }

  if (!params.targetsAll && params.legalEntityIds.length === 0) {
    throw new Error(
      "В блоке «Юридические лица» выберите юрлица или включите «Все юрлица»",
    );
  }
  if (!params.targetsAllCities && params.cityIds.length === 0) {
    throw new Error(
      "В блоке «Города» выберите города или включите «Все города»",
    );
  }

  return {
    title: params.title.trim(),
    body: serializeRichTextValue(params.body),
    targetsAll: params.targetsAll,
    legalEntityIds: params.targetsAll ? [] : params.legalEntityIds,
    targetsAllCities: params.targetsAllCities,
    cityIds: params.targetsAllCities ? [] : params.cityIds,
    links,
    poll,
    keepPoll: params.keepPoll,
  };
}

export function NewsFeedComposeDialog({
  open,
  onOpenChange,
  post = null,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  post?: FeedPost | null;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        if (!next) setBusy(false);
        onOpenChange(next);
      }}
    >
      {open ? (
        <NewsFeedComposeForm
          key={post?.id ?? "new"}
          post={post}
          busy={busy}
          onBusyChange={setBusy}
          onOpenChange={onOpenChange}
        />
      ) : null}
    </Dialog>
  );
}

function NewsFeedComposeForm({
  post,
  busy,
  onBusyChange,
  onOpenChange,
}: {
  post: FeedPost | null;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenChange: (open: boolean) => void;
}) {
  const { entities } = useEntityConfig();
  const editing = post != null;
  const pollLocked = Boolean(post?.poll?.hasVoted || post?.poll?.totalVotes);

  const usersByAuthId = useMemo(() => {
    const users = getSystemUsersEntity(entities);
    const map = new Map<string, string>();
    for (const record of users?.records ?? []) {
      const auth = record.authUserId?.trim();
      if (auth) map.set(auth, record.id);
    }
    return map;
  }, [entities]);

  const [title, setTitle] = useState(post?.title ?? "");
  const [body, setBody] = useState(post?.body ?? "");
  // New posts default to «Все юрлица» (same as «Все города») so publish
  // works without a mandatory second audience pass for the poll block.
  const [targetsAll, setTargetsAll] = useState(post?.targetsAll ?? true);
  const [legalEntityIds, setLegalEntityIds] = useState<string[]>(
    post?.legalEntityIds ?? [],
  );
  const [targetsAllCities, setTargetsAllCities] = useState(
    post?.targetsAllCities ?? true,
  );
  const [cityIds, setCityIds] = useState<string[]>(post?.cityIds ?? []);
  const [links, setLinks] = useState<DraftLink[]>(() => linksFromPost(post));
  const [poll, setPoll] = useState<DraftPoll>(() =>
    pollFromPost(post, usersByAuthId),
  );
  const [files, setFiles] = useState<File[]>([]);
  const [removeAttachmentIds, setRemoveAttachmentIds] = useState<string[]>([]);
  const [uploadProgress, setUploadProgress] =
    useState<FeedAttachmentUploadProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [savedAttachments, setSavedAttachments] = useState(
    post?.attachments ?? [],
  );
  const uploadAbortRef = useRef<AbortController | null>(null);
  const uploadProgressRef = useRef<FeedAttachmentUploadProgress | null>(null);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  const legalEntitiesEntity = useMemo(
    () => findLegalEntitiesEntity(entities),
    [entities],
  );
  const catalogsReady = useAsyncValue(async () => {
    const ids = [legalEntitiesEntity?.id].filter((id): id is string =>
      Boolean(id),
    );
    await Promise.all(ids.map((id) => ensureEntityRecords(id)));
    return true;
  }, [legalEntitiesEntity?.id]);
  void catalogsReady;

  const legalEntityOptions = useMemo(
    () => getRelationRecordOptions(legalEntitiesEntity, entities),
    [legalEntitiesEntity, entities],
  );
  const cityOptions = useMemo(() => getFeedCityOptions(entities), [entities]);

  const visibleAttachments = useMemo(() => {
    if (!post) return [];
    return savedAttachments.filter(
      (item) => !removeAttachmentIds.includes(item.id),
    );
  }, [post, removeAttachmentIds, savedAttachments]);

  function addLink(kind: DraftLink["kind"]) {
    setLinks((current) => [...current, { kind, url: "", title: "" }]);
  }

  function updateLink(index: number, patch: Partial<DraftLink>) {
    setLinks((current) =>
      current.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  }

  function removeLink(index: number) {
    setLinks((current) => current.filter((_, i) => i !== index));
  }

  function onPickFiles(list: FileList | null) {
    if (busy || !list || list.length === 0) return;
    try {
      const next = Array.from(list);
      for (const file of next) assertFeedFileAllowed(file);
      assertFeedFilesCount(
        visibleAttachments.length + files.length,
        next.length,
      );
      setFiles((current) => [...current, ...next]);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось добавить файлы",
      );
    }
  }

  function cancelUpload() {
    if (!busy || cancelling) return;
    setCancelling(true);
    uploadAbortRef.current?.abort();
  }

  async function handleSubmit() {
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    onBusyChange(true);
    setCancelling(false);
    setUploadProgress(null);
    uploadProgressRef.current = null;
    try {
      const keepPoll = pollLocked && poll.enabled;
      const input = await buildInput({
        title,
        body,
        targetsAll,
        legalEntityIds,
        targetsAllCities,
        cityIds,
        links,
        poll,
        keepPoll,
        entities,
      });
      if (controller.signal.aborted) throw createAbortError();
      if (!input.title) throw new Error("Укажите заголовок");
      if (!input.body) throw new Error("Укажите текст публикации");

      let lastProgressAt = 0;
      const onProgress = (progress: FeedAttachmentUploadProgress) => {
        const now = Date.now();
        const done =
          progress.totalUploadBytes > 0 &&
          progress.uploadedBytes >= progress.totalUploadBytes;
        uploadProgressRef.current = progress;
        if (!done && now - lastProgressAt < 80) return;
        lastProgressAt = now;
        setUploadProgress(progress);
      };

      if (editing && post) {
        await saveNewsFeedPost(post.id, input, {
          filesToAdd: files,
          attachmentIdsToRemove: removeAttachmentIds,
          onProgress,
          signal: controller.signal,
        });
        // keep_poll skips replace — patch ends_at separately for managers.
        if (keepPoll && poll.enabled && post.poll) {
          await saveNewsFeedPollEndsAt(
            post.id,
            post.poll.id,
            input.poll?.endsAt ?? null,
          );
        }
        toast.success("Публикация сохранена");
      } else {
        await publishNewsFeedPost(input, files, onProgress, controller.signal);
        toast.success("Публикация создана");
      }
      onOpenChange(false);
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        const completed = completedUploadCount(uploadProgressRef.current);
        if (editing && post) {
          setFiles((current) => current.slice(completed));
          try {
            const next = await loadNewsFeedPost(post.id);
            setSavedAttachments(next.attachments);
            setRemoveAttachmentIds([]);
          } catch {
            // Keep the draft if the post cannot be refreshed.
          }
        }
        toast.info("Загрузка отменена");
      } else {
        toast.error(
          error instanceof Error ? error.message : "Не удалось сохранить",
        );
      }
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
      onBusyChange(false);
      setCancelling(false);
      setUploadProgress(null);
      uploadProgressRef.current = null;
    }
  }

  return (
    <DialogContent
      showCloseButton={!busy}
      className="flex max-h-[90vh] w-full max-w-[min(92vw,52rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(92vw,52rem)]"
    >
      <DialogHeader className="shrink-0 border-b border-border px-6 py-4">
        <DialogTitle>
          {editing ? "Редактировать публикацию" : "Создать публикацию"}
        </DialogTitle>
        <DialogDescription>
          Новости и объявления для выбранных юридических лиц
        </DialogDescription>
      </DialogHeader>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
        <div className="space-y-2">
          <Label htmlFor="feed-title">Заголовок</Label>
          <Input
            id="feed-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Краткий заголовок"
            autoFocus
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="feed-body">Текст публикации</Label>
          <RichTextEditor
            id="feed-body"
            value={body}
            onChange={setBody}
            placeholder="Текст новости или объявления"
            editorClassName="min-h-32"
            hint={null}
          />
        </div>

        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Юридические лица</p>
              <p className="text-xs text-muted-foreground">
                Кому будет видна публикация
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="feed-targets-all" className="text-xs">
                Все юрлица
              </Label>
              <Switch
                id="feed-targets-all"
                checked={targetsAll}
                onCheckedChange={setTargetsAll}
              />
            </div>
          </div>
          {!targetsAll ? (
            legalEntitiesEntity ? (
              <RelationSelect
                id="feed-legal-entities"
                multiple
                options={legalEntityOptions}
                value={serializeEntityRelationIds(legalEntityIds)}
                placeholder="Выберите юрлица"
                aria-label="Юридические лица"
                onChange={(value) =>
                  setLegalEntityIds(parseEntityRelationIds(value))
                }
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                Каталог «Юрлица» не найден в конфигурации сущностей
              </p>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              Без ограничения по юридическим лицам
            </p>
          )}
        </div>

        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Города</p>
              <p className="text-xs text-muted-foreground">
                Видна сотрудникам с выбранным городом в карточке
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor="feed-targets-all-cities" className="text-xs">
                Все города
              </Label>
              <Switch
                id="feed-targets-all-cities"
                checked={targetsAllCities}
                onCheckedChange={setTargetsAllCities}
              />
            </div>
          </div>
          {!targetsAllCities ? (
            cityOptions.length > 0 ? (
              <RelationSelect
                id="feed-cities"
                multiple
                options={cityOptions}
                value={serializeEntityRelationIds(cityIds)}
                placeholder="Выберите города"
                aria-label="Города"
                onChange={(value) => setCityIds(parseEntityRelationIds(value))}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                В карточке пользователя нет поля «Город» типа список с
                вариантами
              </p>
            )
          ) : (
            <p className="text-xs text-muted-foreground">
              Без ограничения по городу привязки сотрудника
            </p>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Label>Вложения</Label>
            <span className="text-[11px] text-muted-foreground">
              до {FEED_MAX_FILES_PER_POST} файлов
            </span>
          </div>
          {visibleAttachments.length > 0 ? (
            <ul className="space-y-1.5">
              {visibleAttachments.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2 text-sm"
                >
                  <span className="min-w-0 truncate">
                    {item.fileName}
                    <span className="ml-2 text-xs text-muted-foreground">
                      {formatFeedFileSize(item.sizeBytes)}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 shrink-0"
                    disabled={busy}
                    onClick={() =>
                      setRemoveAttachmentIds((current) => [...current, item.id])
                    }
                  >
                    <X className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {files.length > 0 ? (
            <ul className="space-y-1.5">
              {files.map((file, index) => {
                const current =
                  uploadProgress && uploadProgress.fileIndex === index
                    ? uploadProgress
                    : null;
                const done = Boolean(
                  uploadProgress && uploadProgress.fileIndex > index,
                );
                const loadedBytes = done
                  ? file.size
                  : (current?.loadedBytes ?? 0);
                const percent = done
                  ? 100
                  : current
                    ? uploadPercent(loadedBytes, file.size)
                    : 0;
                return (
                  <li
                    key={`${file.name}-${index}`}
                    className="rounded-lg border border-dashed border-border px-3 py-2 text-sm"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        {file.name}
                        <span className="ml-2 text-xs text-muted-foreground">
                          {busy
                            ? `${formatFeedFileSize(loadedBytes)} из ${formatFeedFileSize(file.size)}`
                            : formatFeedFileSize(file.size)}
                        </span>
                      </span>
                      {busy ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="text-xs tabular-nums text-muted-foreground">
                            {Math.round(percent)}%
                          </span>
                          {!done ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-7 shrink-0"
                              disabled={cancelling}
                              aria-label={`Отменить загрузку ${file.name}`}
                              title="Отменить загрузку"
                              onClick={cancelUpload}
                            >
                              <X className="size-3.5" />
                            </Button>
                          ) : null}
                        </div>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 shrink-0"
                          aria-label={`Убрать ${file.name}`}
                          onClick={() =>
                            setFiles((currentFiles) =>
                              currentFiles.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <X className="size-3.5" />
                        </Button>
                      )}
                    </div>
                    {busy ? (
                      <Progress
                        value={percent}
                        className={cn("mt-2 h-1.5", cancelling && "opacity-60")}
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <label
            className={cn(
              "flex flex-col items-center justify-center rounded-xl border border-dashed border-border/80 bg-muted/10 px-4 py-8 transition-colors",
              busy
                ? "pointer-events-none opacity-60"
                : "cursor-pointer hover:border-border hover:bg-muted/20",
            )}
          >
            <input
              type="file"
              multiple
              accept={FEED_FILE_ACCEPT}
              className="hidden"
              disabled={busy}
              onChange={(event) => {
                onPickFiles(event.target.files);
                event.target.value = "";
              }}
            />
            <span className="inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-sm shadow-xs">
              Добавить файлы или видео
            </span>
            <span className="mt-2 text-xs text-muted-foreground">
              MP4, MOV, AVI, MKV, WebM и другие видеоформаты
            </span>
          </label>
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="mr-auto">Ссылки</Label>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => addLink("external")}
            >
              <Plus className="size-3.5" />
              Внешняя ссылка
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => addLink("google_form")}
            >
              <Plus className="size-3.5" />
              Google Form
            </Button>
          </div>
          {links.map((link, index) => (
            <div
              key={`${link.kind}-${index}`}
              className="space-y-2 rounded-xl border border-border p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">
                  {link.kind === "google_form"
                    ? "Google Form"
                    : "Внешняя ссылка"}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  onClick={() => removeLink(index)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
              <Input
                value={link.title}
                onChange={(event) =>
                  updateLink(index, { title: event.target.value })
                }
                placeholder="Название"
              />
              <Input
                value={link.url}
                onChange={(event) =>
                  updateLink(index, { url: event.target.value })
                }
                placeholder="https://"
              />
            </div>
          ))}
        </div>

        <div className="space-y-3 rounded-xl border border-border p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium">Опрос</p>
              <p className="text-xs text-muted-foreground">
                Встроенный опрос в публикации
              </p>
            </div>
            <Switch
              checked={poll.enabled}
              disabled={pollLocked}
              onCheckedChange={(checked) =>
                setPoll((current) => ({
                  ...current,
                  enabled: checked,
                  audience:
                    checked &&
                    current.audience.mode === "legal_entities" &&
                    current.audience.legalEntityIds.length === 0 &&
                    !targetsAll
                      ? {
                          ...current.audience,
                          legalEntityIds: [...legalEntityIds],
                        }
                      : current.audience,
                }))
              }
            />
          </div>
          {poll.enabled ? (
            <div className="space-y-3">
              {pollLocked ? (
                <p className="text-xs text-muted-foreground">
                  В опросе уже есть голоса — структуру менять нельзя. Срок
                  окончания можно изменить.
                </p>
              ) : null}
              <Input
                value={poll.question}
                disabled={pollLocked}
                onChange={(event) =>
                  setPoll((current) => ({
                    ...current,
                    question: event.target.value,
                  }))
                }
                placeholder="Вопрос"
              />
              <div className="space-y-2">
                {poll.options.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Input
                      value={option}
                      disabled={pollLocked}
                      onChange={(event) =>
                        setPoll((current) => ({
                          ...current,
                          options: current.options.map((item, i) =>
                            i === index ? event.target.value : item,
                          ),
                        }))
                      }
                      placeholder={`Вариант ${index + 1}`}
                    />
                    {!pollLocked && poll.options.length > 2 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0"
                        onClick={() =>
                          setPoll((current) => ({
                            ...current,
                            options: current.options.filter(
                              (_, i) => i !== index,
                            ),
                          }))
                        }
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
                {!pollLocked ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setPoll((current) => ({
                        ...current,
                        options: [...current.options, ""],
                      }))
                    }
                  >
                    <Plus className="size-3.5" />
                    Вариант
                  </Button>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <label
                  className={cn(
                    "flex items-center gap-2 text-sm",
                    pollLocked && "opacity-60",
                  )}
                >
                  <Switch
                    checked={poll.allowMultiple}
                    disabled={pollLocked}
                    onCheckedChange={(checked) =>
                      setPoll((current) => ({
                        ...current,
                        allowMultiple: checked,
                      }))
                    }
                  />
                  Несколько вариантов
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Label
                    htmlFor="feed-poll-ends"
                    className="text-xs text-muted-foreground"
                  >
                    До
                  </Label>
                  {(() => {
                    const { date, time } = splitDatetime(poll.endsAt);
                    return (
                      <div className="grid grid-cols-[1.25fr_1fr] gap-2">
                        <DatePicker
                          id="feed-poll-ends"
                          value={date}
                          onChange={(next) =>
                            setPoll((current) => ({
                              ...current,
                              endsAt: joinDatetime(next, time),
                            }))
                          }
                        />
                        <TimePicker
                          id="feed-poll-ends-time"
                          value={time}
                          onChange={(next) =>
                            setPoll((current) => ({
                              ...current,
                              endsAt: joinDatetime(date, next),
                            }))
                          }
                        />
                      </div>
                    );
                  })()}
                </div>
              </div>
              <NewsFeedPollAudienceFields
                value={poll.audience}
                disabled={pollLocked}
                onChange={(audience) =>
                  setPoll((current) => ({ ...current, audience }))
                }
              />
            </div>
          ) : null}
        </div>
      </div>

      <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
        <Button
          type="button"
          variant="outline"
          disabled={cancelling || (busy && files.length === 0)}
          onClick={() => {
            if (busy) {
              cancelUpload();
              return;
            }
            onOpenChange(false);
          }}
        >
          {busy && files.length > 0
            ? cancelling
              ? "Отмена…"
              : "Отменить загрузку"
            : "Отмена"}
        </Button>
        <Button
          type="button"
          disabled={busy}
          onClick={() => void handleSubmit()}
        >
          {busy
            ? files.length > 0
              ? cancelling
                ? "Отмена…"
                : "Загрузка…"
              : editing
                ? "Сохранение…"
                : "Публикация…"
            : editing
              ? "Сохранить"
              : "Опубликовать"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
