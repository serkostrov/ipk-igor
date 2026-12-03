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
  fetchCodexPilotStatus,
  issueCodexPilotToken,
  revokeCodexPilotToken,
} from "../api/codex-pilot-api";

export function CodexSettings() {
  const status = useAsyncValue(fetchCodexPilotStatus, []);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [updatedExpiry, setUpdatedExpiry] = useState<string | null>();
  const savedExpiry = status.status === "ready" ? status.value.expiresAt : null;
  const expiresAt = updatedExpiry === undefined ? savedExpiry : updatedExpiry;
  const now = useNow(30_000, Boolean(expiresAt));

  if (status.status === "loading") {
    return <p role="status">Загрузка подключения Codex…</p>;
  }

  if (status.status === "error") {
    return <Alert title="Не удалось загрузить подключение Codex" />;
  }

  if (!status.value.enabled) {
    return (
      <Alert variant="info" title="Пилот Codex недоступен для этой учётки">
        На тестовом стенде укажите аккаунт и тестовую сущность в настройке
        пилота.
      </Alert>
    );
  }

  const hasActiveToken = !!expiresAt && Date.parse(expiresAt) > now;

  async function issueToken() {
    setBusy(true);
    try {
      const result = await issueCodexPilotToken();
      setUpdatedExpiry(result.expiresAt);
      setToken(result.token);
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось выпустить токен"));
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken() {
    setBusy(true);
    try {
      await revokeCodexPilotToken();
      setUpdatedExpiry(null);
      setToken(null);
      toast.success("Токен отозван");
    } catch (error) {
      toast.error(getErrorMessage(error, "Не удалось отозвать токен"));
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
          Пилот позволяет создать задачу в тестовой сущности от вашей учётки.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor="codex-mcp-url" className="text-sm font-medium">
          Адрес MCP
        </label>
        <div className="flex gap-2">
          <Input id="codex-mcp-url" value={codexMcpUrl} readOnly />
          <Button variant="outline" onClick={() => void copy(codexMcpUrl)}>
            Копировать
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          Добавьте в Codex сервер Streamable HTTP. Укажите этот адрес и
          заголовок <code>Authorization</code> со значением{" "}
          <code>Bearer &lt;токен&gt;</code>.
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground" role="status">
          {hasActiveToken
            ? `Токен действует до ${formatTimestampDisplay(expiresAt)}`
            : "Выпустите токен на 24 часа."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void issueToken()}>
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
      {token && hasActiveToken && (
        <div className="flex flex-col gap-2 rounded-md border p-3">
          <label htmlFor="codex-pilot-token" className="text-sm font-medium">
            Скопируйте токен. Он показывается один раз.
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              id="codex-pilot-token"
              className="min-w-40 flex-1 font-mono"
              value={token}
              readOnly
              autoComplete="off"
              spellCheck={false}
            />
            <Button
              variant="outline"
              onClick={() => void copy(`Bearer ${token}`)}
            >
              Копировать Bearer
            </Button>
            <Button variant="ghost" onClick={() => setToken(null)}>
              Скрыть
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
