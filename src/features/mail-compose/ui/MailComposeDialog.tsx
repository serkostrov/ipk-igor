import { useId, useMemo, useState } from "react";
import { Paperclip, Send, Users, X } from "lucide-react";
import { toast } from "sonner";
import {
  SYSTEM_USERS_FIELD_EMAIL_ID,
  SYSTEM_USERS_FIELD_NAME_ID,
  ensureEntityRecords,
  getSystemUsersEntity,
  useEntityConfig,
} from "@/entities/entity";
import { sendMail, type MailMessage } from "@/entities/mail";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Textarea } from "@/shared/ui/textarea";

const MAX_BYTES = 10 * 1024 * 1024;

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result ?? "");
      const comma = value.indexOf(",");
      resolve(comma >= 0 ? value.slice(comma + 1) : value);
    };
    reader.onerror = () =>
      reject(reader.error ?? new Error("Файл не прочитан"));
    reader.readAsDataURL(file);
  });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

type UserOption = {
  id: string;
  name: string;
  email: string;
};

export function MailComposeDialog({
  open,
  accountId,
  mode,
  message,
  onOpenChange,
  onSent,
}: {
  open: boolean;
  accountId: string;
  mode: "new" | "reply" | "forward";
  message: MailMessage | null;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
}) {
  const formKey = `${mode}:${message?.id ?? "new"}:${open ? "1" : "0"}`;
  const title =
    mode === "reply"
      ? "Ответ"
      : mode === "forward"
        ? "Пересылка"
        : "Новое письмо";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
      }}
    >
      <DialogContent
        className={cn(
          "flex max-h-[min(92vh,52rem)] w-[min(100vw-1.5rem,48rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl",
        )}
      >
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4 pr-12 text-left">
          <DialogTitle className="text-lg">{title}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Напишите письмо и при необходимости приложите файлы
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <ComposeForm
            key={formKey}
            accountId={accountId}
            mode={mode}
            message={message}
            onOpenChange={onOpenChange}
            onSent={onSent}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ComposeForm({
  accountId,
  mode,
  message,
  onOpenChange,
  onSent,
}: {
  accountId: string;
  mode: "new" | "reply" | "forward";
  message: MailMessage | null;
  onOpenChange: (open: boolean) => void;
  onSent: () => void;
}) {
  const formId = useId();
  const { entities } = useEntityConfig();
  const usersEntity = useMemo(() => getSystemUsersEntity(entities), [entities]);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [to, setTo] = useState(() =>
    mode === "reply" ? (message?.from.email ?? "") : "",
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [userQuery, setUserQuery] = useState("");

  const subjectPrefix =
    mode === "forward" ? "Fwd: " : mode === "reply" ? "Re: " : "";
  const initialSubject = message
    ? `${subjectPrefix}${message.subject.replace(/^(re|fwd):\s*/i, "")}`
    : "";
  const initialText =
    mode === "forward" && message ? `\n\n----------\n${message.bodyText}` : "";

  const usersReady = useAsyncValue(async () => {
    if (!usersEntity) return false;
    await ensureEntityRecords(usersEntity.id);
    return true;
  }, [usersEntity]);

  void usersReady;

  const userOptions = useMemo((): UserOption[] => {
    if (!usersEntity) return [];
    return usersEntity.records
      .map((record) => {
        const email = (record.values[SYSTEM_USERS_FIELD_EMAIL_ID] ?? "").trim();
        const name = (record.values[SYSTEM_USERS_FIELD_NAME_ID] ?? "").trim();
        return { id: record.id, name, email };
      })
      .filter((item) => item.email.length > 0)
      .sort((a, b) =>
        (a.name || a.email).localeCompare(b.name || b.email, "ru"),
      );
  }, [usersEntity]);

  const filteredUsers = useMemo(() => {
    const q = userQuery.trim().toLowerCase();
    if (!q) return userOptions;
    return userOptions.filter(
      (item) =>
        item.email.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q),
    );
  }, [userOptions, userQuery]);

  const filesTotal = useMemo(
    () => files.reduce((sum, file) => sum + file.size, 0),
    [files],
  );

  async function submit(form: FormData) {
    if (filesTotal > MAX_BYTES) {
      toast.error("Вложения больше 10 МБ");
      return;
    }
    setBusy(true);
    try {
      const attachments = await Promise.all(
        files.map(async (file) => ({
          filename: file.name,
          contentType: file.type || "application/octet-stream",
          contentBase64: await fileToBase64(file),
        })),
      );
      await sendMail({
        accountId,
        to: to.trim() || String(form.get("to") ?? ""),
        cc: "",
        bcc: "",
        subject: String(form.get("subject") ?? ""),
        text: String(form.get("text") ?? ""),
        replyToRfcMessageId:
          mode === "reply" ? (message?.rfcMessageId ?? undefined) : undefined,
        attachments,
      });
      toast.success("Письмо отправлено");
      setFiles([]);
      onSent();
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Не удалось отправить",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      id={formId}
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <div className="flex items-end gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mail-to">Кому</Label>
              <Input
                id="mail-to"
                name="to"
                value={to}
                required
                placeholder="name@example.com"
                onChange={(event) => setTo(event.target.value)}
              />
            </div>
          </div>
          <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="mb-0.5 shrink-0 gap-1.5 text-muted-foreground"
                  aria-label="Выбрать из списка пользователей"
                />
              }
            >
              <Users className="size-3.5" />
              Список
            </PopoverTrigger>
            <PopoverContent
              align="end"
              sideOffset={6}
              className="w-80 gap-2 p-2"
            >
              <Input
                value={userQuery}
                placeholder="Поиск по имени или email"
                autoFocus
                onChange={(event) => setUserQuery(event.target.value)}
              />
              <div className="max-h-64 overflow-y-auto">
                {usersReady.status !== "ready" ? (
                  <p className="px-2 py-3 text-sm text-muted-foreground">
                    Загрузка…
                  </p>
                ) : filteredUsers.length === 0 ? (
                  <p className="px-2 py-3 text-sm text-muted-foreground">
                    {userOptions.length === 0
                      ? "Нет пользователей с email"
                      : "Никого не найдено"}
                  </p>
                ) : (
                  <ul className="flex flex-col">
                    {filteredUsers.map((user) => (
                      <li key={user.id}>
                        <button
                          type="button"
                          className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-muted/60"
                          onClick={() => {
                            setTo(user.email);
                            setPickerOpen(false);
                            setUserQuery("");
                          }}
                        >
                          <span className="truncate text-sm font-medium">
                            {user.name || user.email}
                          </span>
                          {user.name ? (
                            <span className="truncate text-xs text-muted-foreground">
                              {user.email}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </PopoverContent>
          </Popover>
        </div>

        <Field
          name="subject"
          label="Тема"
          defaultValue={initialSubject}
          placeholder="О чём письмо"
        />

        <div className="flex min-h-0 flex-col gap-1.5">
          <Label htmlFor="mail-body">Текст</Label>
          <Textarea
            id="mail-body"
            name="text"
            required
            defaultValue={initialText}
            placeholder="Напишите сообщение…"
            className="min-h-[16rem] flex-1 resize-y text-[15px] leading-relaxed"
          />
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label>Вложения</Label>
            <span className="text-xs text-muted-foreground">
              до 10 МБ
              {files.length > 0
                ? ` · ${files.length} · ${formatSize(filesTotal)}`
                : ""}
            </span>
          </div>

          <label
            className={cn(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-4 py-5 text-center transition-colors",
              "hover:border-primary/40 hover:bg-muted/40",
            )}
          >
            <Paperclip className="size-4 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">
              Выберите файлы или перетащите сюда
            </span>
            <input
              className="sr-only"
              type="file"
              multiple
              onChange={(event) => {
                const next = [...(event.target.files ?? [])];
                if (next.length === 0) return;
                setFiles((current) => {
                  const merged = [...current, ...next];
                  const total = merged.reduce(
                    (sum, file) => sum + file.size,
                    0,
                  );
                  if (total > MAX_BYTES) {
                    toast.error("Вложения больше 10 МБ");
                    return current;
                  }
                  return merged;
                });
                event.currentTarget.value = "";
              }}
            />
          </label>

          {files.length > 0 ? (
            <ul className="flex flex-col gap-1.5">
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${file.size}-${index}`}
                  className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2"
                >
                  <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm">
                    {file.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {formatSize(file.size)}
                  </span>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Убрать ${file.name}`}
                    onClick={() =>
                      setFiles((current) =>
                        current.filter((_, i) => i !== index),
                      )
                    }
                  >
                    <X className="size-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/15 px-5 py-3">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => onOpenChange(false)}
        >
          Отмена
        </Button>
        <Button type="submit" form={formId} disabled={busy}>
          <Send className="size-3.5" />
          {busy ? "Отправляем…" : "Отправить"}
        </Button>
      </div>
    </form>
  );
}

function Field({
  name,
  label,
  defaultValue = "",
  required = false,
  placeholder,
}: {
  name: string;
  label: string;
  defaultValue?: string;
  required?: boolean;
  placeholder?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`mail-${name}`}>{label}</Label>
      <Input
        id={`mail-${name}`}
        name={name}
        defaultValue={defaultValue}
        required={required}
        placeholder={placeholder}
      />
    </div>
  );
}
