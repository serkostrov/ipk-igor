import { useState } from "react";
import { toast } from "sonner";
import { useAsyncValue } from "@/shared/hooks/use-async-value";
import { useNow } from "@/shared/hooks/use-now";
import { copyTextToClipboard } from "@/shared/lib/clipboard";
import { getErrorMessage } from "@/shared/lib/error-message";
import { formatTimestampDisplay } from "@/shared/lib/format-date";
import { Alert } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  codexMcpUrl,
  fetchCodexStatus,
  fetchCodexToken,
  issueCodexToken,
  revokeCodexToken,
  saveCodexToken,
  type CodexStatus,
} from "../api/codex-api";

export function CodexSettings() {
  const status = useAsyncValue(fetchCodexStatus, []);
  const [busy, setBusy] = useState(false);
  const [existingToken, setExistingToken] = useState("");
  const [updatedToken, setUpdatedToken] =
    useState<Omit<CodexStatus, "allowed">>();
  const tokenStatus =
    updatedToken ?? (status.status === "ready" ? status.value : null);
  const expiresAt = tokenStatus?.expiresAt ?? null;
  const now = useNow(30_000, Boolean(expiresAt));

  if (status.status === "loading") {
    return <p role="status">Загрузка подключения Codex…</p>;
  }

  if (status.status === "error") {
    return <Alert title="Не удалось загрузить подключение Codex" />;
  }

  if (!status.value.allowed) {
    return (
      <Alert
        variant="info"
        title="Подключение Codex недоступно для вашей роли"
      />
    );
  }

  const hasActiveToken = !!expiresAt && Date.parse(expiresAt) > now;
  const { canCopyToken, lastUsedAt } = updatedToken ?? status.value;

  async function issueToken() {
    setBusy(true);
    try {
      const result = await issueCodexToken();
      setUpdatedToken({
        expiresAt: result.expiresAt,
        lastUsedAt: null,
        canCopyToken: true,
      });
      setExistingToken("");
      toast.success("Токен выпущен");
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось выпустить токен"));
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken() {
    setBusy(true);
    try {
      await revokeCodexToken();
      setUpdatedToken({
        expiresAt: null,
        lastUsedAt: null,
        canCopyToken: false,
      });
      setExistingToken("");
      toast.success("Токен отозван");
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось отозвать токен"));
    } finally {
      setBusy(false);
    }
  }

  async function saveToken() {
    setBusy(true);
    try {
      await saveCodexToken(existingToken);
      setExistingToken("");
      setUpdatedToken({ expiresAt, lastUsedAt, canCopyToken: true });
      toast.success("Действующий токен сохранён");
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось сохранить токен"));
    } finally {
      setBusy(false);
    }
  }

  async function copyToken(format: "token" | "bearer" | "chatgpt") {
    setBusy(true);
    try {
      const token = await fetchCodexToken();
      const values = {
        token,
        bearer: `Bearer ${token}`,
        chatgpt: `${codexMcpUrl}?token=${encodeURIComponent(token)}`,
      };
      await copy(values[format]);
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось получить токен"));
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string) {
    try {
      await copyTextToClipboard(value);
      toast.success("Скопировано");
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось скопировать"));
    }
  }

  return (
    <section className="flex max-w-2xl flex-col gap-5 py-3">
      <div>
        <h2 className="text-lg font-semibold">Подключение Codex</h2>
        <p className="text-sm text-muted-foreground">
          Codex сможет от вашего имени ставить и вести задачи (статусы,
          комментарии, сроки) и публиковать новости в ленте.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="codex-mcp-url" className="text-sm font-medium">
          URL сервера
        </label>
        <div className="flex gap-2">
          <Input id="codex-mcp-url" value={codexMcpUrl} readOnly />
          <Button variant="outline" onClick={() => void copy(codexMcpUrl)}>
            Копировать
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          В Codex: Plugins → MCPs → Add → Connect to a custom MCP. Name —{" "}
          <code>ipk-crm</code>, тип — Streamable HTTP, URL — этот адрес. В
          Headers добавьте <code>Authorization</code> со значением «Bearer
          токен» (кнопка «Копировать Bearer» ниже). Сохраните и перезапустите
          Codex.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground" role="status">
          {hasActiveToken
            ? `Токен действует до ${formatTimestampDisplay(expiresAt)}${
                lastUsedAt
                  ? `, последний запрос ${formatTimestampDisplay(lastUsedAt)}`
                  : ""
              }`
            : "Выпустите токен на 30 дней."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant={hasActiveToken ? "outline" : "default"}
            disabled={busy}
            onClick={() => void issueToken()}
          >
            {hasActiveToken ? "Заменить токен" : "Выпустить токен"}
          </Button>
          {hasActiveToken && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void revokeToken()}
            >
              Отозвать
            </Button>
          )}
        </div>
      </div>
      {hasActiveToken && canCopyToken && (
        <div className="flex flex-col gap-2 rounded-md border p-3">
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void copyToken("token")}
            >
              Копировать токен
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void copyToken("bearer")}
            >
              Копировать Bearer
            </Button>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void copyToken("chatgpt")}
            >
              Адрес для ChatGPT
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            ChatGPT: chatgpt.com → Plugins → «+» → Add custom MCP server, URL —
            «Адрес для ChatGPT», авторизация — No authentication. Адрес содержит
            токен: никому его не передавайте.
          </p>
        </div>
      )}
      {hasActiveToken && !canCopyToken && (
        <form
          className="flex flex-col gap-2 rounded-md border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saveToken();
          }}
        >
          <label htmlFor="codex-existing-token" className="text-sm font-medium">
            Сохранить действующий токен
          </label>
          <p className="text-sm text-muted-foreground" id="codex-token-hint">
            Вставьте токен, строку Bearer из Codex или адрес для ChatGPT. После
            сохранения токен можно будет копировать здесь.
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              id="codex-existing-token"
              className="min-w-40 flex-1 font-mono"
              type="password"
              value={existingToken}
              onChange={(event) => setExistingToken(event.target.value)}
              autoComplete="off"
              aria-describedby="codex-token-hint"
              disabled={busy}
              required
            />
            <Button type="submit" disabled={busy || !existingToken.trim()}>
              Сохранить токен
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
