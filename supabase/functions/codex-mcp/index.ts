import { McpServer } from "npm:@modelcontextprotocol/sdk@1.32.2/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "npm:@modelcontextprotocol/sdk@1.32.2/server/webStandardStreamableHttp.js";
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import { z } from "npm:zod@3.25.76";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
// Newer self-hosted stacks pass the opaque secret key instead of the JWT one.
const serviceRoleKey =
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  Deno.env.get("SUPABASE_SECRET_KEY");
const crmUrl = Deno.env.get("CODEX_CRM_URL");
const storagePublicUrl =
  Deno.env.get("CODEX_SUPABASE_PUBLIC_URL")?.trim() ||
  Deno.env.get("SUPABASE_PUBLIC_URL")?.trim();
const openAiFileHosts = new Set([
  "files.openai.com",
  "oaisdmntprnortheu.blob.core.windows.net",
  "oaisdmntprukwest.blob.core.windows.net",
  ...(Deno.env.get("CODEX_OPENAI_FILE_HOSTS") ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean),
]);
const database =
  supabaseUrl && serviceRoleKey
    ? createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

/** Errors raised by the CRM for bad input, access or workflow rules. */
const USER_ERROR_CODES = new Set([
  "22023",
  "22007",
  "22008",
  "23505",
  "42501",
  "P0001",
]);

const taskForm = z.object({
  priorities: z.array(z.string()).min(1),
  statuses: z.array(z.string()).min(1),
  isAdmin: z.boolean(),
});
const taskAccess = z.object({
  stepIds: z.array(z.string()).nullable().optional(),
  showSubtasks: z.boolean().optional(),
});

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("YYYY-MM-DD");
const requestId = z
  .string()
  .uuid()
  .describe("Новый UUID для каждого действия; тот же при повторе запроса");
const ids = z.array(z.string().min(1)).max(50);
const readOnly = { readOnlyHint: true, openWorldHint: false };
const feedWrite = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const feedBucket = "feed-files";
const taskBucket = "entity-files";
const feedMaxFileBytes = 25 * 1024 * 1024;
const feedMaxInlineFileBytes = 128 * 1024;
const feedMaxAttachments = 10;
const postFilePickerUri = "ui://ipk-crm/post-file-picker-v2.html";
const mcpAppMimeType = "text/html;profile=mcp-app";
const feedImageExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

const postId = z.string().trim().min(1).max(100);
const fileName = z.string().trim().min(1).max(255);
const receivedFile = z.object({
  download_url: z.string().url(),
  file_id: z.string().min(1).max(200),
  mime_type: z.string().max(200).optional(),
  file_name: fileName.optional(),
});
const uploadedFile = z.object({ uploadId: z.string().uuid(), fileName });
const taskFiles = {
  files: z
    .array(receivedFile)
    .max(10)
    .optional()
    .describe("Вложения, которые передал ChatGPT, с file_id и download_url"),
  uploadedFiles: z
    .array(uploadedFile)
    .max(10)
    .optional()
    .describe(
      "Файлы из prepare_task_upload или upload_task_file с тем же requestId",
    ),
};
const taskFileLocation = {
  tabId: z
    .string()
    .min(1)
    .optional()
    .describe("ID вкладки файлов из карточки. По умолчанию первая вкладка"),
  folderId: z
    .string()
    .min(1)
    .optional()
    .describe("ID папки из карточки или uploadTarget кнопки этапа"),
};
const inlineFileFields = {
  fileName: fileName.regex(/^[^/\\]+$/, "Передайте имя файла"),
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .max(200)
    .regex(/^[\w.+-]+\/[\w.+-]+$/),
  contentBase64: z
    .string()
    .min(1)
    .max(
      Math.ceil(feedMaxInlineFileBytes / 3) * 4,
      "Файл превышает лимит 128 КиБ",
    )
    .base64("Передайте содержимое файла в Base64")
    .describe(
      "Base64 исходных байтов файла без префикса data: и переносов строк",
    ),
};
const feedFiles = {
  files: z
    .array(receivedFile)
    .max(feedMaxAttachments)
    .optional()
    .describe("Вложения, которые передал ChatGPT, с file_id и download_url"),
  uploadedFiles: z
    .array(uploadedFile)
    .max(feedMaxAttachments)
    .optional()
    .describe(
      "Файлы, загруженные через upload_post_file или prepare_post_upload",
    ),
};
const feedFields = {
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20000),
  legalEntityIds: ids.describe(
    "Аудитория из list_legal_entities. Пустой список — для всех",
  ),
  links: z
    .array(
      z.object({
        kind: z.enum(["external", "google_form"]).default("external"),
        url: z
          .string()
          .trim()
          .url()
          .regex(/^https?:\/\//i),
        title: z.string().trim().max(200).default(""),
      }),
    )
    .max(10),
  poll: z
    .object({
      question: z.string().trim().min(1).max(500),
      options: z.array(z.string().trim().min(1).max(250)).min(2).max(30),
      allowMultiple: z.boolean().default(false),
      endsAt: z.string().datetime({ offset: true }).nullable().optional(),
    })
    .nullable()
    .describe("Опрос. null — удалить текущий опрос при редактировании"),
};
const feedChanges = z.object(feedFields).partial();
const fileResult = z.object({ path: z.string(), fileName });
const uploadTarget = z.union([
  z.object({ result: z.record(z.unknown()) }),
  z.object({ prefix: z.string(), remaining: z.number().int() }),
]);

class CrmError extends Error {}

function feedPostChanges(input: z.infer<typeof feedChanges>) {
  const { poll, ...fields } = input;
  return {
    ...fields,
    poll: poll && {
      question: poll.question,
      options: poll.options,
      allow_multiple: poll.allowMultiple,
      ends_at: poll.endsAt,
    },
  };
}

function trustedFileUrl(url: URL) {
  const host = url.hostname;
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    (host.endsWith(".oaiusercontent.com") ||
      openAiFileHosts.has(host) ||
      (host === "chatgpt.com" &&
        /^\/backend-api\/(?:files|estuary)(?:\/|$)/.test(url.pathname)))
  );
}

async function downloadChatFile(
  file: z.infer<typeof receivedFile>,
  forTask = false,
) {
  const signal = AbortSignal.timeout(25_000);
  let url = new URL(file.download_url);
  for (let redirects = 0; redirects < 4; redirects += 1) {
    if (!trustedFileUrl(url)) {
      const alternative = forTask
        ? "Используйте prepare_task_upload для файла с компьютера."
        : "Откройте форму выбора файла через choose_post_files.";
      throw new CrmError(
        `CRM не может получить вложение из источника ${url.host || url.protocol}. ${alternative}`,
      );
    }

    const response = await fetch(url, { signal, redirect: "manual" });
    const redirect = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && redirect) {
      await response.body?.cancel();
      url = new URL(redirect, url);
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new CrmError(
        "Не удалось получить вложение. Прикрепите файл заново",
      );
    }
    const mimeType = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (mimeType === "text/html" || mimeType === "application/xhtml+xml") {
      await response.body.cancel();
      throw new CrmError(
        "Ссылка открывает страницу вместо файла. Прикрепите файл заново",
      );
    }
    if (Number(response.headers.get("content-length")) > feedMaxFileBytes) {
      await response.body.cancel();
      throw new CrmError("Файл превышает допустимый размер (25 МБ)");
    }

    const chunks: BlobPart[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > feedMaxFileBytes) {
        throw new CrmError("Файл превышает допустимый размер (25 МБ)");
      }
      chunks.push(chunk.slice().buffer);
    }
    if (size === 0) throw new CrmError("Нельзя прикрепить пустой файл");

    const imageMimeType =
      !mimeType || mimeType === "application/octet-stream"
        ? (file.mime_type?.toLowerCase() ?? "")
        : mimeType;
    const imageExtension = feedImageExtensions[imageMimeType];
    return {
      content: new Blob(chunks, {
        type: imageExtension
          ? imageMimeType
          : forTask && mimeType === "application/pdf"
            ? mimeType
            : "application/octet-stream",
      }),
      fileName:
        file.file_name ?? (imageExtension ? `photo.${imageExtension}` : "file"),
    };
  }
  throw new CrmError("Не удалось получить ссылку на вложение");
}

async function fileUploadId(key: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function inlineBytes(encoded: string) {
  const decoded = atob(encoded);
  if (!decoded.length || decoded.length > feedMaxInlineFileBytes) {
    throw new CrmError("Размер файла должен быть от 1 байта до 128 КиБ");
  }
  return Uint8Array.from(decoded, (value) => value.charCodeAt(0)).buffer;
}

function publicStorageOrigin(request: Request) {
  const requestUrl = new URL(request.url);
  const publicBase =
    storagePublicUrl ||
    (requestUrl.protocol === "https:" ? requestUrl.origin : "");
  const publicUrl = URL.canParse(publicBase) ? new URL(publicBase) : null;
  if (
    publicUrl &&
    ["http:", "https:"].includes(publicUrl.protocol) &&
    !publicUrl.username &&
    !publicUrl.password
  ) {
    return publicUrl.origin;
  }
}

function publicStorageLink(signedUrl: string, request: Request) {
  const origin = publicStorageOrigin(request);
  if (!origin) {
    throw new CrmError(
      "Укажите внешний адрес Supabase для ссылок на файлы в SUPABASE_PUBLIC_URL или CODEX_SUPABASE_PUBLIC_URL",
    );
  }

  const publicUrl = new URL(origin);
  const signed = new URL(signedUrl);
  publicUrl.pathname = signed.pathname;
  publicUrl.search = signed.search;
  return publicUrl.href;
}

const postFilePickerHtml = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font: 14px/1.5 system-ui, sans-serif; }
  body { margin: 0; padding: 16px; }
  #upload { display: flex; flex-direction: column; align-items: flex-start; gap: 10px; }
  input, button { max-width: 100%; font: inherit; }
  button { padding: 5px 12px; }
  p { margin: 0; overflow-wrap: anywhere; }
</style>
</head>
<body>
<div id="upload">
  <label for="files">Выберите файлы для публикации</label>
  <input id="files" type="file" multiple
    accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf,.png,.jpg,.jpeg,.gif,.webp">
  <button id="submit" type="button" disabled>Загрузить</button>
  <p id="status" role="status" aria-live="polite"></p>
</div>
<script>
  const picker = document.getElementById("files");
  const button = document.getElementById("submit");
  const status = document.getElementById("status");
  const pendingRequests = new Map();
  const uploadedFiles = [];
  let target;
  let connecting = true;
  let bridgeReady = false;
  let requestNumber = 0;
  let reportedHeight = 0;
  let uploading = false;
  let completed = false;

  function sendToHost(message) {
    window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  }

  function requestHost(method, params, timeoutMs = 120000) {
    return new Promise((resolve, reject) => {
      const id = "ipk-files-" + ++requestNumber;
      const timer = setTimeout(() => {
        pendingRequests.delete(id);
        reject(new Error("ChatGPT не ответил на запрос формы."));
      }, timeoutMs);
      pendingRequests.set(id, { resolve, reject, timer });
      sendToHost({ id, method, params });
    });
  }

  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || data?.jsonrpc !== "2.0") return;
    if (data.method === "ui/notifications/tool-result") {
      if (!target && data.params?.structuredContent?.requestId) {
        target = data.params.structuredContent;
        status.textContent = "";
      }
      refresh();
      return;
    }
    if (data.method === "ui/resource-teardown" || data.method === "ping") {
      sendToHost({ id: data.id, result: {} });
      return;
    }
    if (data.method || !pendingRequests.has(data.id)) return;
    const pending = pendingRequests.get(data.id);
    pendingRequests.delete(data.id);
    clearTimeout(pending.timer);
    if (data.error) pending.reject(new Error(data.error.message));
    else pending.resolve(data.result);
  });

  async function connect() {
    try {
      await requestHost("ui/initialize", {
        appInfo: { name: "ipk-crm-file-picker", version: "2.0.0" },
        appCapabilities: {},
        protocolVersion: "2026-01-26",
      }, 5000);
      bridgeReady = true;
      sendToHost({ method: "ui/notifications/initialized" });
    } catch {
      // Older hosts can still provide the window.openai compatibility bridge.
    } finally {
      connecting = false;
      refresh();
    }
  }

  function refresh() {
    const host = window.openai;
    if (!target && host?.toolOutput?.requestId) {
      target = host.toolOutput;
      completed = host.widgetState?.privateContent?.requestId === target.requestId;
      status.textContent = completed ? host.widgetState.privateContent.status : "";
    }
    const connected = bridgeReady || Boolean(host?.callTool);
    picker.disabled = uploading || completed || uploadedFiles.length > 0;
    button.disabled = !target || !connected || uploading || completed;
    if (!connected) {
      status.textContent = connecting
        ? "Подключаем форму к IPK CRM…"
        : "ChatGPT не подключил форму. Откройте её заново через IPK CRM.";
    } else if (!target) {
      status.textContent = "Ждём данные публикации от ChatGPT…";
    }
    const height = document.body.offsetHeight;
    if (bridgeReady && height !== reportedHeight) {
      reportedHeight = height;
      sendToHost({ method: "ui/notifications/size-changed", params: { height } });
    }
  }

  async function callTool(name, args) {
    const result = bridgeReady
      ? await requestHost("tools/call", { name, arguments: args })
      : await window.openai.callTool(name, args);
    const message = result.content?.find((item) => item.type === "text")?.text;
    if (result.isError) throw new Error(message || "CRM не приняла запрос.");
    if (result.structuredContent) return result.structuredContent;
    if (message) return JSON.parse(message);
    throw new Error("CRM вернула пустой результат.");
  }

  function readBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
      reader.onerror = () => reject(new Error("Не удалось прочитать файл."));
      reader.readAsDataURL(file);
    });
  }

  async function uploadFile(file, targetArgs) {
    const mimeType = file.type || "application/octet-stream";
    if (file.size <= ${feedMaxInlineFileBytes}) {
      return callTool("upload_post_file", {
        ...targetArgs,
        fileName: file.name,
        mimeType,
        contentBase64: await readBase64(file),
      });
    }

    const { uploadUrl, uploadId } = await callTool("prepare_post_upload", targetArgs);
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mimeType },
      body: file,
    });
    if (!response.ok) throw new Error("Хранилище отклонило загрузку (HTTP " + response.status + ").");
    return { uploadId, fileName: file.name };
  }

  button.addEventListener("click", async () => {
    if (!target || uploading || completed) return;
    const files = Array.from(picker.files);
    if (!files.length || files.length > target.remaining) {
      status.textContent = "Доступно мест для вложений: " + target.remaining + ".";
      return;
    }
    if (files.some((file) => !file.size || file.size > ${feedMaxFileBytes})) {
      status.textContent = "Выберите непустые файлы до 25 МБ каждый.";
      return;
    }

    uploading = true;
    refresh();
    try {
      const { requestId, postId } = target;
      const targetArgs = postId ? { requestId, postId } : { requestId };
      while (uploadedFiles.length < files.length) {
        const file = files[uploadedFiles.length];
        status.textContent = "Загружается " + file.name + "…";
        uploadedFiles.push(await uploadFile(file, targetArgs));
      }

      const modelContent = { ...targetArgs, uploadedFiles };
      if (postId) {
        await callTool("update_post", modelContent);
        status.textContent = "Файлы прикреплены к публикации.";
      } else {
        if (bridgeReady) {
          await requestHost("ui/update-model-context", {
            structuredContent: modelContent,
          }, 5000);
        }
        status.textContent = "Файлы загружены. Продолжите публикацию в чате.";
      }
      if (!bridgeReady) {
        window.openai.setWidgetState({
          modelContent: { ...modelContent, attached: Boolean(postId) },
          privateContent: { requestId, status: status.textContent },
        });
      }
      completed = true;
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : "Не удалось загрузить файл.";
    } finally {
      uploading = false;
      refresh();
    }
  });
  window.addEventListener("openai:set_globals", refresh);
  window.addEventListener("resize", refresh);
  refresh();
  void connect();
</script>
</body>
</html>`;

function unauthorized() {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Bearer realm="IPK CRM"' },
  });
}

type ToolResult = {
  isError?: boolean;
  content: { type: "text"; text: string }[];
};

function text(value: unknown, isError = false): ToolResult {
  return {
    isError,
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value),
      },
    ],
  };
}

function link(path: string) {
  return crmUrl ? new URL(path, crmUrl).href : path;
}

function recordLink(entityId: unknown, recordId: unknown) {
  return typeof entityId === "string" && typeof recordId === "string"
    ? link(
        `/e/${encodeURIComponent(entityId)}/r/${encodeURIComponent(recordId)}`,
      )
    : undefined;
}

/** Task slots of the SQL API, named for Codex. */
function taskChanges(input: {
  title?: string;
  description?: string;
  priority?: string;
  assigneeId?: string;
  acceptorId?: string | null;
  deadline?: string;
  startBefore?: string;
  watcherIds?: string[];
  customerIds?: string[];
  result?: string;
  status?: string;
  parentTaskId?: string | null;
}) {
  const changes: Record<string, unknown> = {
    title: input.title,
    description: input.description,
    priority: input.priority,
    assignee: input.assigneeId,
    acceptor: input.acceptorId,
    deadline: input.deadline,
    startBefore: input.startBefore,
    watchers: input.watcherIds,
    customers: input.customerIds,
    result: input.result,
    status: input.status,
    parentTaskId: input.parentTaskId,
  };
  return Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  );
}

Deno.serve(async (request) => {
  // Codex runs outside the browser; pages must not call this endpoint.
  if (request.headers.has("Origin")) {
    return new Response("Forbidden origin", { status: 403 });
  }
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  // ChatGPT cannot send custom headers, so the token may also come in the URL.
  const queryToken = new URL(request.url).searchParams.get("token") ?? "";
  const token =
    /^Bearer (ipk_codex_[0-9a-f]{64})$/i.exec(
      request.headers.get("Authorization") ?? "",
    )?.[1] ?? /^(ipk_codex_[0-9a-f]{64})$/i.exec(queryToken)?.[1];
  if (!token) return unauthorized();
  if (!database) return new Response("Service unavailable", { status: 503 });
  const db = database;

  const form = await db.rpc("codex_mcp_session", { p_token: token });
  if (form.error?.code === "42501") return unauthorized();
  const parsedForm = taskForm.safeParse(form.data);
  if (form.error || !parsedForm.success) {
    return new Response("Service unavailable", { status: 503 });
  }
  const priorities = parsedForm.data.priorities as [string, ...string[]];
  const statuses = parsedForm.data.statuses as [string, ...string[]];
  const { isAdmin } = parsedForm.data;

  async function readRpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const { data, error } = await db.rpc(fn, { p_token: token, ...args });
    if (error) {
      throw new CrmError(
        error.code && USER_ERROR_CODES.has(error.code)
          ? error.message
          : "CRM не ответила. Повторите запрос позже.",
      );
    }
    return data;
  }

  async function rpc(
    fn: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    if (isAdmin || fn.startsWith("codex_feed_")) return readRpc(fn, args);

    const access = taskAccess.parse(
      await readRpc("codex_mcp_task_access", { p_rpc: fn, p_args: args }),
    );
    const result = await readRpc(fn, args);
    if (fn !== "codex_get_task" && fn !== "codex_task_time") return result;

    const data = z.record(z.unknown()).parse(result);
    const stepIds = new Set(access.stepIds ?? []);
    const visibleSteps = z.array(
      z.object({ automationTaskId: z.string() }).passthrough(),
    );
    if (fn === "codex_task_time" && args.p_action === "list") {
      return {
        ...data,
        sessions: visibleSteps
          .parse(data.sessions)
          .filter((entry) => stepIds.has(entry.automationTaskId)),
      };
    }
    if (fn === "codex_get_task") {
      const { subtaskCount, subtasksAvailable, ...card } = data;
      return {
        ...card,
        ...(access.showSubtasks ? { subtaskCount, subtasksAvailable } : {}),
        actions: visibleSteps
          .parse(data.actions)
          .filter((entry) => stepIds.has(entry.automationTaskId)),
      };
    }
    return result;
  }

  async function respond(action: () => Promise<unknown>): Promise<ToolResult> {
    try {
      return text(await action());
    } catch (error) {
      return text(
        error instanceof CrmError
          ? error.message
          : "CRM не ответила. Повторите запрос позже.",
        true,
      );
    }
  }

  function call(
    fn: string,
    args: Record<string, unknown>,
    present: (data: Record<string, unknown>) => unknown = (data) => data,
  ): Promise<ToolResult> {
    return respond(async () =>
      present((await rpc(fn, args)) as Record<string, unknown>),
    );
  }

  const withTaskLink = (data: Record<string, unknown>) => {
    const parent = data.parentTask as
      Record<string, unknown> | null | undefined;
    return {
      ...data,
      url: recordLink(data.entityId, data.id ?? data.taskId),
      parentTask: parent
        ? {
            ...parent,
            url: recordLink(parent.entityId ?? data.entityId, parent.id),
          }
        : parent,
    };
  };
  const taskStorage = db.storage.from(taskBucket);
  const openAiFiles = { "openai/fileParams": ["files"] };
  const widgetAccessible = { "openai/widgetAccessible": true };
  const destructiveTaskWrite = { ...feedWrite, destructiveHint: true };

  async function getTaskUploadPrefix(
    requestId: string,
    taskId?: string,
    parentTaskId?: string,
  ) {
    return z.object({ prefix: z.string() }).parse(
      await rpc("codex_task_file_target", {
        p_request_id: requestId,
        p_task_id: taskId ?? null,
        p_parent_task_id: parentTaskId ?? null,
      }),
    ).prefix;
  }

  async function storeFile(
    bucket: typeof taskStorage,
    path: string,
    content: Blob | ArrayBuffer,
    contentType: string,
  ) {
    const { error } = await bucket.upload(path, content, {
      upsert: false,
      contentType,
    });
    if (error && !(await bucket.exists(path)).data) {
      throw new CrmError(
        "Не удалось загрузить файл в CRM. Повторите запрос с тем же requestId",
      );
    }
  }

  type TaskFileInput = {
    files?: z.infer<typeof receivedFile>[];
    uploadedFiles?: z.infer<typeof uploadedFile>[];
  };

  async function taskUploads(
    input: TaskFileInput,
    requestId: string,
    taskId?: string,
    parentTaskId?: string,
  ) {
    const { files = [], uploadedFiles = [] } = input;
    if (files.length + uploadedFiles.length > 10) {
      throw new CrmError("За один запрос можно прикрепить до 10 файлов");
    }
    if (!files.length) return uploadedFiles;
    const prefix = await getTaskUploadPrefix(requestId, taskId, parentTaskId);
    const attachments = [...uploadedFiles];
    let total = 0;
    for (const file of files) {
      const uploadId = await fileUploadId(file.file_id);
      if (attachments.some((attachment) => attachment.uploadId === uploadId))
        continue;
      const downloaded = await downloadChatFile(file, true);
      total += downloaded.content.size;
      if (total > feedMaxFileBytes)
        throw new CrmError("Общий размер файлов превышает 25 МБ");
      await storeFile(
        taskStorage,
        prefix + uploadId,
        await downloaded.content.arrayBuffer(),
        downloaded.content.type,
      );
      attachments.push({ uploadId, fileName: downloaded.fileName });
    }
    return attachments;
  }

  async function attachTaskFiles(
    input: TaskFileInput & {
      requestId: string;
      tabId?: string;
      folderId?: string;
    },
    taskId?: string,
    createFields?: Record<string, unknown>,
  ) {
    const replay = z.object({ result: z.record(z.unknown()).nullable() }).parse(
      await rpc("codex_task_write_result", {
        p_request_id: input.requestId,
        p_kind: "task_attach_files",
      }),
    ).result;
    if (replay) return withTaskLink(replay);
    const parentTaskId =
      typeof createFields?.parentTaskId === "string"
        ? createFields.parentTaskId
        : undefined;
    const files = await taskUploads(
      input,
      input.requestId,
      taskId,
      parentTaskId,
    );
    return withTaskLink(
      z.record(z.unknown()).parse(
        await rpc("codex_task_attach_files", {
          p_task_id: taskId ?? null,
          p_request_id: input.requestId,
          p_tab_id: input.tabId ?? null,
          p_folder_id: input.folderId ?? null,
          p_files: files,
          p_create_fields: createFields ?? null,
        }),
      ),
    );
  }

  async function removeTaskObjects(paths: string[]) {
    if (!paths.length) return;
    const { error } = await taskStorage.remove(paths);
    if (error) {
      throw new CrmError(
        "Вложение убрано из карточки. Повторите запрос с тем же requestId, чтобы завершить удаление из хранилища",
      );
    }
  }

  const server = new McpServer(
    { name: "ipk-crm", version: "2.11.0" },
    {
      instructions: [
        "Работа с общими задачами CRM, лентой новостей и кадровыми карточками сотрудников от имени владельца токена.",
        "Разделы CRM (лиды, сделки, проекты, отделы, контрагенты, договоры, финансы и др.) доступны для чтения по правам роли. Сначала запроси актуальный список разделов через list_crm_sections (поле menuPath помогает отличить одноимённые разделы).",
        "Для кадровой работы с карточками сотрудников и документами (трудовые договоры, допсоглашения, пакеты PDF/сканов) используй search_employees (по ФИО и юрлицу-работодателю), get_employee_card, update_employee_card, prepare_employee_document_upload / upload_employee_document и attach_employee_documents. Структуру карточки, настройки и роли/права доступа менять нельзя.",
        "Обязательный порядок для одного документа и пакета документов сотрудников: 1) найди карточку через search_employees (если найдено несколько или 0 — не прикрепляй и уточни у пользователя); 2) вызови get_employee_card, чтобы увидеть доступные для редактирования поля, юрлица и существующие договоры; 3) вызови update_employee_card(dryRun: true) и attach_employee_documents(dryRun: true) для каждой карточки и покажи пользователю сводку: какие поля изменятся (было → станет) и какие исходные файлы в какую папку/договор загрузятся; 4) только после подтверждения пользователя применяй с dryRun: false и новым requestId.",
        "Трудовой договор (documentKind: employment_contract, укажи contractKey, например «ТД №12 от 01.03.2026») и каждое допсоглашение (documentKind: addendum, привяжи к своему договору через contractFolderId, contractEntryId или contractKey) загружай как отдельные исходные файлы без изменений во вкладку «Документы» через attach_employee_documents, а не в комментарии. Если договор для допсоглашения нельзя определить однозначно — не прикрепляй до уточнения.",
        "Для отправки обращения в раздел «Разработчикам» сначала вызови get_dev_request_form (получишь актуальные поля и варианты), затем create_dev_request — он вернёт ссылку url на созданную заявку.",
        "Изменения (создание, правка, действия, комментарии, публикации) — только по явной просьбе пользователя.",
        "Сотрудников для задач ищи через find_users; если найдено несколько — уточни у пользователя.",
        "Для @упоминаний в комментариях к задачам передавай ID сотрудников из find_users в mentionUserIds.",
        "Статус задачи меняется только кнопками из actions в get_task (task_action), как в CRM.",
        "Для каждого изменения передавай новый requestId; при повторе того же запроса — тот же.",
        "Уточняй принимающего через find_users и передавай acceptorId при создании или правке. Если CRM просит заполнить принимающего перед переходом, назначь его и повтори переход.",
        "Чтобы создать подзадачу или посмотреть список подзадач, укажи parentTaskId в create_task или list_tasks. Для переноса подзадачи используй changes.parentTaskId в update_task.",
        "Файлы задачи прикладывай через create_task или add_task_files. Для файла с компьютера вызови prepare_task_upload, отправь байты методом PUT и передай uploadId с тем же requestId. Если кнопка этапа требует файл, прикрепи в uploadTarget из get_task, затем выполни действие с новым requestId.",
        "Используй files, если клиент передаёт объект вложения с file_id и download_url. В ChatGPT открой choose_post_files, если пользователь хочет выбрать файлы или если ссылка вложения недоступна. Форма сама прикрепит файлы к указанному посту. Для нового поста используй полученные из формы uploadedFiles и requestId при публикации.",
        "Клиенты с доступом к локальным байтам могут вызвать upload_post_file для файлов до 128 КиБ или загрузить файл по ссылке из prepare_post_upload. Используй те же requestId и uploadId при прикреплении файлов.",
      ].join(" "),
    },
  );

  const findUsers = z.object({ query: z.string().trim().max(100) });
  server.registerTool(
    "find_users",
    {
      title: "Найти сотрудника",
      description:
        "Ищет сотрудников по части ФИО или почты. Возвращает id для исполнителя и наблюдателей.",
      inputSchema: findUsers.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ query }: z.infer<typeof findUsers>) =>
      call("codex_find_users", { p_query: query }),
  );

  const parentTaskId = z
    .string()
    .trim()
    .min(1)
    .describe("ID родительской общей задачи");
  const listTasks = z.object({
    role: z
      .enum(["any", "assignee", "setter", "watcher", "all"])
      .optional()
      .describe(
        "any — задачи сотрудника; all — все задачи. С parentTaskId по умолчанию все подзадачи",
      ),
    userId: z
      .string()
      .optional()
      .describe("id сотрудника из find_users; по умолчанию — вы"),
    statuses: z
      .array(z.string().trim().min(1))
      .optional()
      .describe(
        "Статусы выбранного типа задачи. Для общих задач: " +
          statuses.join(", "),
      ),
    subtasksOnly: z
      .boolean()
      .optional()
      .describe("Ограничивает список подзадачами"),
    query: z.string().trim().max(100).optional(),
    deadlineTo: date.optional().describe("Срок не позже, YYYY-MM-DD"),
    parentTaskId: parentTaskId
      .optional()
      .describe("Показывает прямые подзадачи указанной общей задачи"),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  });
  server.registerTool(
    "list_tasks",
    {
      title: "Список задач",
      description:
        "Задачи с фильтрами по участнику, статусу, тексту и сроку. Для списка подзадач укажите parentTaskId. Сортировка по сроку. hasMore — есть следующая страница.",
      inputSchema: listTasks.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    (input: z.infer<typeof listTasks>) =>
      call("codex_list_tasks", { p_filter: input }, (data) => ({
        ...data,
        items: (data.items as Record<string, unknown>[]).map((item) => ({
          ...item,
          url: recordLink(data.entityId, item.id),
        })),
      })),
  );

  const getTask = z.object({ taskId: z.string().min(1) });
  server.registerTool(
    "get_task",
    {
      title: "Карточка задачи",
      description:
        "Поля, файлы, комментарии, родительская задача, число подзадач и кнопки этапа. Список подзадач запрашивайте через list_tasks с parentTaskId. blockedReason объясняет, чего не хватает для перехода.",
      inputSchema: getTask.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ taskId }: z.infer<typeof getTask>) =>
      call("codex_get_task", { p_task_id: taskId }, withTaskLink),
  );

  const taskFields = {
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1),
    priority: z
      .string()
      .trim()
      .min(1)
      .describe(
        "Приоритет выбранного типа задачи. Для общих задач: " +
          priorities.join(", "),
      ),
    acceptorId: z.string().min(1).describe("id принимающего из find_users"),
    assigneeId: z.string().min(1).describe("id сотрудника из find_users"),
    deadline: date.describe("Срок, YYYY-MM-DD"),
    startBefore: date.describe("Начать до, YYYY-MM-DD"),
    watcherIds: ids.describe("id наблюдателей из find_users"),
    customerIds: ids.describe("id компаний-заказчиков из list_legal_entities"),
  };

  const createTask = z.object({
    title: taskFields.title,
    description: taskFields.description,
    priority: taskFields.priority,
    assigneeId: taskFields.assigneeId,
    acceptorId: taskFields.acceptorId.optional(),
    deadline: taskFields.deadline,
    startBefore: taskFields.startBefore.optional(),
    watcherIds: taskFields.watcherIds.optional(),
    customerIds: taskFields.customerIds.optional(),
    parentTaskId: parentTaskId.optional(),
    ...taskFiles,
    requestId,
  });
  server.registerTool(
    "create_task",
    {
      title: "Создать задачу",
      description:
        "Создаёт общую задачу. Не используйте для заявок в раздел «Разработчикам» — для них есть create_dev_request (при отказе в правах верните пользователю ошибку, а не обычную задачу). Укажите parentTaskId для подзадачи. Прикрепляет файлы из сообщения или из prepare_task_upload с тем же requestId без taskId.",
      inputSchema: createTask.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: openAiFiles,
    },
    ({
      requestId,
      files,
      uploadedFiles,
      ...fields
    }: z.infer<typeof createTask>) =>
      respond(() =>
        attachTaskFiles(
          { requestId, files, uploadedFiles },
          undefined,
          taskChanges(fields),
        ),
      ),
  );

  const updateTask = z.object({
    taskId: z.string().min(1),
    changes: z
      .object({
        title: taskFields.title,
        description: taskFields.description,
        priority: taskFields.priority,
        assigneeId: taskFields.assigneeId,
        acceptorId: taskFields.acceptorId.nullable(),
        status: z
          .string()
          .trim()
          .min(1)
          .describe(
            "Статус из карточки. Только если для записи нет автоматизации статусов",
          ),
        deadline: taskFields.deadline,
        startBefore: taskFields.startBefore,
        watcherIds: taskFields.watcherIds.describe(
          "Полный новый список наблюдателей",
        ),
        customerIds: taskFields.customerIds.describe(
          "Полный новый список компаний-заказчиков",
        ),
        result: z.string().trim(),
        parentTaskId: parentTaskId
          .nullable()
          .describe(
            "Новая родительская задача. null убирает связь с родителем",
          ),
      })
      .partial(),
    requestId,
  });
  server.registerTool(
    "update_task",
    {
      title: "Изменить задачу",
      description:
        "Меняет поля задачи. Через parentTaskId можно перенести подзадачу или сделать её самостоятельной. При включённой автоматизации меняйте статус кнопками через task_action.",
      inputSchema: updateTask.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ taskId, changes, requestId }: z.infer<typeof updateTask>) =>
      call(
        "codex_update_task",
        {
          p_request_id: requestId,
          p_task_id: taskId,
          p_changes: taskChanges(changes),
        },
        withTaskLink,
      ),
  );

  const taskAction = z.object({
    taskId: z.string().min(1),
    automationTaskId: z
      .string()
      .min(1)
      .describe("actions[].automationTaskId из get_task"),
    outcomeId: z.string().min(1).describe("buttons[].outcomeId из get_task"),
    values: z
      .record(z.string(), z.string())
      .optional()
      .describe("Поля кнопки: { id поля из buttons[].fields: текст }"),
    requestId,
  });
  server.registerTool(
    "task_action",
    {
      title: "Действие по задаче",
      description:
        "Нажимает кнопку этапа задачи (взять в работу, отправить на проверку, принять, вернуть на доработку, отменить) — как в CRM.",
      inputSchema: taskAction.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input: z.infer<typeof taskAction>) =>
      call(
        "codex_task_action",
        {
          p_request_id: input.requestId,
          p_task_id: input.taskId,
          p_automation_task_id: input.automationTaskId,
          p_outcome_id: input.outcomeId,
          p_values: input.values ?? {},
        },
        withTaskLink,
      ),
  );

  const addComment = z.object({
    taskId: z.string().min(1),
    text: z.string().trim().max(5000).optional(),
    mentionUserIds: ids
      .max(20)
      .optional()
      .describe(
        "ID сотрудников из find_users. Упоминания добавляются в конец. Чтобы указать место в тексте, вставьте @[ID] и включите этот ID в список.",
      ),
    links: z
      .array(
        z.object({
          url: z
            .string()
            .trim()
            .max(2048)
            .url()
            .regex(/^https?:\/\//i),
          title: z.string().trim().max(200).optional(),
        }),
      )
      .max(10)
      .optional(),
    ...taskFiles,
    requestId,
  });

  type TaskCommentInput = z.infer<typeof addComment> & {
    commentId?: string;
    removeAttachmentIds?: string[];
  };

  function writeTaskComment(
    action: "add" | "edit" | "remove",
    input: TaskCommentInput,
  ) {
    return respond(async () => {
      const replay = z
        .object({ result: z.record(z.unknown()).nullable() })
        .parse(
          await rpc("codex_task_write_result", {
            p_request_id: input.requestId,
            p_kind: action === "add" ? "add_comment" : `task_comment_${action}`,
          }),
        ).result;
      const { paths, ...result } = z
        .object({ paths: z.array(z.string()).optional() })
        .passthrough()
        .parse(
          replay ??
            (await rpc("codex_task_comment_write", {
              p_task_id: input.taskId,
              p_request_id: input.requestId,
              p_comment_id: input.commentId ?? null,
              p_action: action,
              p_text: input.text ?? null,
              p_mention_user_ids: input.mentionUserIds ?? null,
              p_links: input.links ?? null,
              p_files: await taskUploads(input, input.requestId, input.taskId),
              p_remove_attachment_ids: input.removeAttachmentIds ?? [],
            })),
        );
      await removeTaskObjects(paths ?? []);
      return withTaskLink(result);
    });
  }

  server.registerTool(
    "add_task_comment",
    {
      title: "Комментарий к задаче",
      description:
        "Добавляет комментарий с текстом, ссылками, файлами и упоминаниями. Для упоминаний найдите сотрудников через find_users и передайте их ID в mentionUserIds.",
      inputSchema: addComment.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: openAiFiles,
    },
    (input: z.infer<typeof addComment>) => writeTaskComment("add", input),
  );

  const editTaskComment = addComment.extend({
    commentId: z.string().min(1),
    removeAttachmentIds: ids.optional(),
  });
  server.registerTool(
    "edit_task_comment",
    {
      title: "Изменить комментарий к задаче",
      description:
        "Изменяет собственный комментарий. Передайте новых упомянутых через mentionUserIds. При замене всего текста передайте ID всех упоминаний, которые нужны в новом тексте. Переданные ссылки заменяют список ссылок, новые файлы добавляются к существующим.",
      inputSchema: editTaskComment.shape,
      annotations: destructiveTaskWrite,
      _meta: openAiFiles,
    },
    (input: z.infer<typeof editTaskComment>) => writeTaskComment("edit", input),
  );

  server.registerTool(
    "delete_task_comment",
    {
      title: "Удалить комментарий к задаче",
      description:
        "Удаляет собственный комментарий из задачи. Используйте ID из карточки.",
      inputSchema: {
        taskId: z.string().min(1),
        commentId: z.string().min(1),
        requestId,
      },
      annotations: destructiveTaskWrite,
    },
    (input: { taskId: string; commentId: string; requestId: string }) =>
      writeTaskComment("remove", input),
  );

  const prepareTaskUpload = z.object({
    taskId: z
      .string()
      .min(1)
      .optional()
      .describe("ID существующей задачи. Для новой задачи не указывайте"),
    parentTaskId: parentTaskId
      .optional()
      .describe("ID родителя при загрузке файла для новой подзадачи"),
    requestId,
  });
  server.registerTool(
    "prepare_task_upload",
    {
      title: "Получить ссылку для загрузки файла задачи",
      description:
        "Для новой подзадачи укажите parentTaskId. Отправьте байты методом PUT на uploadUrl и передайте uploadId, имя и тот же requestId.",
      inputSchema: prepareTaskUpload.shape,
      annotations: { ...feedWrite, idempotentHint: false },
    },
    ({ taskId, parentTaskId, requestId }: z.infer<typeof prepareTaskUpload>) =>
      respond(async () => {
        const prefix = await getTaskUploadPrefix(
          requestId,
          taskId,
          parentTaskId,
        );
        const uploadId = crypto.randomUUID();
        const { data, error } = await taskStorage.createSignedUploadUrl(
          prefix + uploadId,
          { upsert: false },
        );
        if (error) throw new CrmError("Не удалось создать ссылку для загрузки");
        return {
          uploadId,
          uploadUrl: publicStorageLink(data.signedUrl, request),
          method: "PUT",
          maxBytes: feedMaxFileBytes,
        };
      }),
  );

  const uploadTaskFile = prepareTaskUpload.extend(inlineFileFields);
  server.registerTool(
    "upload_task_file",
    {
      title: "Загрузить небольшой файл для задачи",
      description:
        "Принимает реальные байты файла в Base64 до 128 КиБ. Передайте результат в uploadedFiles с тем же requestId.",
      inputSchema: uploadTaskFile.shape,
      annotations: feedWrite,
    },
    ({
      taskId,
      parentTaskId,
      requestId,
      fileName,
      mimeType,
      contentBase64,
    }: z.infer<typeof uploadTaskFile>) =>
      respond(async () => {
        const prefix = await getTaskUploadPrefix(
          requestId,
          taskId,
          parentTaskId,
        );
        const uploadId = await fileUploadId(
          JSON.stringify([fileName, mimeType, contentBase64]),
        );
        const contentType =
          feedImageExtensions[mimeType] || mimeType === "application/pdf"
            ? mimeType
            : "application/octet-stream";
        await storeFile(
          taskStorage,
          prefix + uploadId,
          inlineBytes(contentBase64),
          contentType,
        );
        return { uploadId, fileName };
      }),
  );

  const addTaskFiles = z.object({
    taskId: z.string().min(1),
    requestId,
    ...taskFileLocation,
    ...taskFiles,
  });
  server.registerTool(
    "add_task_files",
    {
      title: "Прикрепить файлы к задаче",
      description:
        "Добавляет файлы в карточку задачи. Для обязательного вложения используйте tabId и folderId из uploadTarget кнопки этапа.",
      inputSchema: addTaskFiles.shape,
      annotations: feedWrite,
      _meta: openAiFiles,
    },
    (input: z.infer<typeof addTaskFiles>) =>
      respond(() => attachTaskFiles(input, input.taskId)),
  );

  const downloadTaskFile = z.object({
    taskId: z.string().min(1),
    attachmentId: z.string().min(1),
    commentId: z.string().min(1).optional(),
  });
  server.registerTool(
    "download_task_attachment",
    {
      title: "Скачать вложение задачи",
      description:
        "Выдаёт временную ссылку на файл из карточки задачи или комментария. Для комментария укажите commentId.",
      inputSchema: downloadTaskFile.shape,
      annotations: readOnly,
    },
    ({ taskId, attachmentId, commentId }: z.infer<typeof downloadTaskFile>) =>
      respond(async () => {
        const { path, fileName } = fileResult.parse(
          await rpc("codex_task_file_path", {
            p_task_id: taskId,
            p_entry_id: attachmentId,
            p_comment_id: commentId ?? null,
          }),
        );
        const { data, error } = await taskStorage.createSignedUrl(path, 600, {
          download: fileName,
        });
        if (error)
          throw new CrmError("Не удалось создать ссылку для скачивания");
        return {
          fileName,
          downloadUrl: publicStorageLink(data.signedUrl, request),
          expiresIn: 600,
        };
      }),
  );

  const changeTaskFile = z.object({
    taskId: z.string().min(1),
    tabId: z.string().min(1),
    requestId,
    action: z.enum(["create_folder", "rename", "remove"]),
    entryId: z.string().min(1).optional(),
    name: fileName.optional(),
    parentId: z.string().min(1).optional(),
  });
  server.registerTool(
    "change_task_file",
    {
      title: "Управлять файлами и папками задачи",
      description:
        "Создаёт папку, переименовывает файл или папку, удаляет файл или пустую папку. ID вкладки и записи берите из карточки задачи.",
      inputSchema: changeTaskFile.shape,
      annotations: destructiveTaskWrite,
    },
    ({
      taskId,
      tabId,
      requestId,
      action,
      entryId,
      name,
      parentId,
    }: z.infer<typeof changeTaskFile>) =>
      respond(async () => {
        const { path, ...result } = z
          .object({ path: z.string().nullable() })
          .passthrough()
          .parse(
            await rpc("codex_task_file_change", {
              p_task_id: taskId,
              p_tab_id: tabId,
              p_request_id: requestId,
              p_action: action,
              p_entry_id: entryId ?? null,
              p_name: name ?? null,
              p_parent_id: parentId ?? null,
            }),
          );
        if (path) await removeTaskObjects([path]);
        return withTaskLink(result);
      }),
  );

  const taskTimeQuery = z.object({
    taskId: z.string().min(1),
    automationTaskId: z.string().min(1).optional(),
  });
  server.registerTool(
    "list_task_time",
    {
      title: "Посмотреть учёт времени по задаче",
      description:
        "Показывает учёт времени карточки в journal и время этапов в sessions. С automationTaskId показывает время только этого этапа.",
      inputSchema: taskTimeQuery.shape,
      annotations: readOnly,
    },
    ({ taskId, automationTaskId }: z.infer<typeof taskTimeQuery>) =>
      respond(async () => {
        const stepTime = await rpc("codex_task_time", {
          p_task_id: taskId,
          p_step_id: automationTaskId ?? null,
          p_action: "list",
          p_request_id: null,
          p_seconds: null,
        });
        if (automationTaskId) return stepTime;
        const journal = await rpc("codex_task_journal_time", {
          p_task_id: taskId,
          p_action: "list",
          p_request_id: null,
          p_input: {},
        });
        return { ...(stepTime as Record<string, unknown>), journal };
      }),
  );

  const taskTimeChange = taskTimeQuery.extend({
    action: z.enum(["start", "stop", "add", "update", "remove"]),
    seconds: z.number().int().min(1).max(86400).optional(),
    startedAt: z.string().datetime({ offset: true }).optional(),
    endedAt: z.string().datetime({ offset: true }).optional(),
    comment: z.string().trim().max(5000).optional(),
    entryId: z
      .string()
      .min(1)
      .optional()
      .describe("ID своей записи из журнала времени карточки"),
    requestId,
  });
  server.registerTool(
    "record_task_time",
    {
      title: "Записать время по задаче",
      description:
        "Без automationTaskId работает с журналом «Учёт времени» карточки. С ним — с таймером этапа (start, stop, add). Для журнала можно указать интервал или длительность, а также изменить или удалить свою запись по entryId.",
      inputSchema: taskTimeChange.shape,
      annotations: feedWrite,
    },
    ({
      taskId,
      automationTaskId,
      action,
      requestId,
      ...entry
    }: z.infer<typeof taskTimeChange>) =>
      respond(async () => {
        if (!automationTaskId) {
          return rpc("codex_task_journal_time", {
            p_task_id: taskId,
            p_action: action,
            p_request_id: requestId,
            p_input: entry,
          });
        }
        if (action === "update" || action === "remove") {
          throw new CrmError(
            "Изменение и удаление доступны для записей журнала карточки. Передайте entryId без automationTaskId",
          );
        }
        if (
          entry.startedAt ||
          entry.endedAt ||
          entry.comment ||
          entry.entryId
        ) {
          throw new CrmError(
            "Для таймера этапа доступна только длительность. Уберите automationTaskId для записи в журнал карточки",
          );
        }
        return rpc("codex_task_time", {
          p_task_id: taskId,
          p_step_id: automationTaskId,
          p_action: action,
          p_request_id: requestId,
          p_seconds: entry.seconds ?? null,
        });
      }),
  );

  const taskHistory = z.object({
    taskId: z.string().min(1),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  });
  server.registerTool(
    "get_task_history",
    {
      title: "История изменений задачи",
      description:
        "Показывает историю изменений полей задачи, автора и дату изменения.",
      inputSchema: taskHistory.shape,
      annotations: readOnly,
    },
    ({ taskId, limit, offset }: z.infer<typeof taskHistory>) =>
      call("codex_task_history", {
        p_task_id: taskId,
        p_limit: limit,
        p_offset: offset,
      }),
  );

  server.registerTool(
    "list_legal_entities",
    {
      title: "Юрлица",
      description:
        "Юрлица компании: компании-заказчики задач и аудитория публикаций в ленте.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () => call("codex_list_legal_entities", {}),
  );

  const crmSection = z
    .string()
    .trim()
    .min(1)
    .max(128)
    .describe("Код раздела (section) из list_crm_sections");
  const crmRecordId = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("ID карточки из list_crm_records");
  const crmPage = z.object({
    limit: z.number().int().min(1).max(50).default(20),
    offset: z
      .number()
      .int()
      .min(0)
      .max(1_000_000)
      .default(0)
      .describe("Для следующей страницы передайте nextOffset"),
  });

  server.registerTool(
    "list_crm_sections",
    {
      title: "Доступные разделы CRM",
      description:
        "Список всех разделов CRM, доступных роли владельца токена для чтения (лиды, отделы, контрагенты, сделки, проекты, договоры, финансовые записи и др.). Возвращает код section, название, путь в меню menuPath и доступные финансовые отчёты.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => respond(() => readRpc("codex_list_crm_sections", {})),
  );

  const listCrmRecords = crmPage.extend({
    section: crmSection,
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Часть названия карточки"),
  });
  server.registerTool(
    "list_crm_records",
    {
      title: "Найти записи CRM",
      description:
        "Ищет записи выбранного раздела CRM по названию. Код раздела берите из list_crm_sections. Для полной карточки передайте её id в get_crm_record. Возвращает nextOffset, если есть следующая страница.",
      inputSchema: listCrmRecords.shape,
      annotations: readOnly,
    },
    ({ section, query, limit, offset }: z.infer<typeof listCrmRecords>) =>
      respond(() =>
        readRpc("codex_list_crm_records", {
          p_section: section,
          p_query: query ?? null,
          p_limit: limit,
          p_offset: offset,
        }),
      ),
  );

  server.registerTool(
    "get_crm_record",
    {
      title: "Открыть карточку CRM",
      description:
        "Возвращает доступные сохранённые поля карточки выбранного раздела CRM. Связанные значения содержат ID, а при доступе — название. Для итогов ДДС используйте get_finance_data.",
      inputSchema: { section: crmSection, recordId: crmRecordId },
      annotations: readOnly,
    },
    ({ section, recordId }: { section: string; recordId: string }) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_get_crm_record", {
            p_section: section,
            p_record_id: recordId,
          }),
        );
        return {
          ...data,
          url: data.directAccess
            ? recordLink(data.entityId, data.id)
            : undefined,
        };
      }),
  );

  const financeData = crmPage.extend({
    report: z
      .enum(["dds", "opiu"])
      .describe("dds — ДДС, opiu — источники ОПиУ"),
    from: date.describe("Первый день периода, включительно"),
    to: date.describe("Последний день периода, включительно"),
  });
  server.registerTool(
    "get_finance_data",
    {
      title: "Данные ДДС и ОПиУ за период",
      description:
        "ДДС — операции и суммы проведённых поступлений и выбытий. ОПиУ — операции для отчёта, в том числе месяцы РБП, и выручка по актам без НДС. Период до 366 дней. Для следующей страницы используйте nextOffset.",
      inputSchema: financeData.shape,
      annotations: readOnly,
    },
    ({ report, from, to, limit, offset }: z.infer<typeof financeData>) =>
      respond(() =>
        readRpc("codex_get_finance_data", {
          p_report: report,
          p_from: from,
          p_to: to,
          p_limit: limit,
          p_offset: offset,
        }),
      ),
  );

  const paymentAllocations = crmPage.extend({
    recordId: crmRecordId.describe("ID операции ДДС или этапа договора"),
  });
  server.registerTool(
    "list_payment_allocations",
    {
      title: "Распределения платежей",
      description:
        "Читает сохранённые распределения платежей по операции ДДС или этапу договора: ID операции и этапа, аванс или постоплата, сумма.",
      inputSchema: paymentAllocations.shape,
      annotations: readOnly,
    },
    ({ recordId, limit, offset }: z.infer<typeof paymentAllocations>) =>
      respond(() =>
        readRpc("codex_list_payment_allocations", {
          p_record_id: recordId,
          p_limit: limit,
          p_offset: offset,
        }),
      ),
  );

  server.registerTool(
    "get_dev_request_form",
    {
      title: "Форма обращения «Разработчикам»",
      description:
        "Показывает актуальные поля создания и варианты списков раздела «Разработчикам» («Сущность», «Тип проблемы» и др.) и проверяет право создания. Вызовите перед create_dev_request.",
      inputSchema: {},
      annotations: readOnly,
    },
    () => respond(() => readRpc("codex_dev_request_form", {})),
  );

  const createDevRequest = z.object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .describe("Короткое название обращения"),
    description: z
      .string()
      .trim()
      .min(1)
      .max(10_000)
      .describe("Подробное описание вопроса, бага или доработки"),
    area: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Значение поля «Сущность» из get_dev_request_form (название варианта или ID)",
      ),
    problemType: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Значение поля «Тип проблемы» из get_dev_request_form (Баг, Повторный баг, Доработка, Новый функционал). Если не указано, используется значение по умолчанию",
      ),
    fields: z
      .record(z.union([z.string(), z.boolean(), z.array(z.string()), z.null()]))
      .optional()
      .describe(
        "Дополнительные поля формы создания (ключ — название или ID поля из get_dev_request_form)",
      ),
    requestId,
  });
  server.registerTool(
    "create_dev_request",
    {
      title: "Создать обращение «Разработчикам»",
      description:
        "Создаёт заявку в разделе «Разработчикам» (типы: Баг, Повторный баг, Доработка, Новый функционал) со статусом «Новое» от имени владельца токена и возвращает ссылку url на созданную карточку. Перед вызовом запросите get_dev_request_form, чтобы узнать актуальные обязательные поля и варианты. При отсутствии прав сообщите ошибку пользователю и не создавайте обычную задачу через create_task. Только по явной просьбе пользователя.",
      inputSchema: createDevRequest.shape,
      annotations: feedWrite,
    },
    ({
      title,
      description,
      area,
      problemType,
      fields,
      requestId,
    }: z.infer<typeof createDevRequest>) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_create_dev_request", {
            p_request_id: requestId,
            p_title: title,
            p_description: description,
            p_area: area ?? null,
            p_problem_type: problemType ?? null,
            p_fields: fields ?? null,
          }),
        );
        return {
          ...data,
          url: recordLink(data.entityId, data.recordId),
        };
      }),
  );

  // ─── HR Employee Cards & Documents (SCRUM-165) ─────────────────────────────────

  async function sha256Hex(buffer: ArrayBuffer) {
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }

  const employeeId = z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe("ID карточки сотрудника (employeeId из search_employees)");

  const searchEmployees = z.object({
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Часть ФИО, email или номера трудового договора"),
    legalEntity: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Юрлицо-работодатель (ID записи или часть названия)"),
    status: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Фильтр по статусу сотрудника (например, Работаю, Уволен)"),
    limit: z.number().int().min(1).max(50).default(20),
  });
  server.registerTool(
    "search_employees",
    {
      title: "Найти карточку сотрудника (кадры)",
      description:
        "Ищет карточки сотрудников по ФИО, юрлицу-работодателю, номеру трудового договора или email с учётом прав роли. Возвращает ambiguous: true, если найдено несколько совпадений — в этом случае уточните у пользователя перед любыми правками или загрузкой документов.",
      inputSchema: searchEmployees.shape,
      annotations: readOnly,
    },
    ({ query, legalEntity, status, limit }: z.infer<typeof searchEmployees>) =>
      respond(async () => {
        const data = z
          .object({
            entityId: z.string(),
            employees: z.array(z.record(z.unknown())),
          })
          .passthrough()
          .parse(
            await readRpc("codex_employee_search", {
              p_query: query ?? null,
              p_legal_entity: legalEntity ?? null,
              p_status: status ?? null,
              p_limit: limit,
            }),
          );
        return {
          ...data,
          employees: data.employees.map((item: Record<string, unknown>) => ({
            ...item,
            url: recordLink(data.entityId, item.employeeId),
          })),
        };
      }),
  );

  server.registerTool(
    "get_employee_card",
    {
      title: "Открыть карточку сотрудника и кадровые документы",
      description:
        "Возвращает доступные вашей роли поля карточки сотрудника (с флагом editable и вариантами списков), дерево вкладки «Документы» (включая список трудовых договоров contracts и привязанных к ним допсоглашений) и справочники юрлиц/отделов.",
      inputSchema: { employeeId },
      annotations: readOnly,
    },
    ({ employeeId }: { employeeId: string }) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_employee_get", {
            p_employee_id: employeeId,
          }),
        );
        return {
          ...data,
          url: recordLink(data.entityId, data.employeeId),
        };
      }),
  );

  const employeeFieldValue = z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    z.null(),
  ]);
  const updateEmployeeCard = z.object({
    employeeId,
    fields: z
      .record(employeeFieldValue)
      .describe(
        "Поля для обновления: ключ — точное название поля (например, «Паспорт (серия, номер)», «Номер трудового договора», «Дата приема на работу») или его ID из get_employee_card. Поле «Роль» и вычисляемые поля изменять нельзя",
      ),
    dryRun: z
      .boolean()
      .default(true)
      .describe(
        "true (по умолчанию) — только предпросмотр изменений (было → станет) без сохранения; false — применить изменения после подтверждения пользователя",
      ),
    requestId: requestId
      .optional()
      .describe("Обязателен при dryRun: false (новый UUID для сохранения)"),
  });
  server.registerTool(
    "update_employee_card",
    {
      title: "Заполнить или изменить поля карточки сотрудника",
      description:
        "Проверяет права роли на каждое поле и либо возвращает предпросмотр изменений (dryRun: true — ничего не сохраняет), либо сохраняет правки (dryRun: false с requestId) с записью в историю карточки. Всегда сначала вызывайте dryRun: true и показывайте пользователю, какие поля будут изменены. Структуру карточки и роль/права не меняет.",
      inputSchema: updateEmployeeCard.shape,
      annotations: feedWrite,
    },
    ({
      employeeId,
      fields,
      dryRun,
      requestId,
    }: z.infer<typeof updateEmployeeCard>) =>
      respond(async () => {
        const data = z.record(z.unknown()).parse(
          await readRpc("codex_employee_update", {
            p_employee_id: employeeId,
            p_fields: fields,
            p_dry_run: dryRun,
            p_request_id: requestId ?? null,
          }),
        );
        return {
          ...data,
          url: recordLink(data.entityId, data.employeeId),
        };
      }),
  );

  server.registerTool(
    "prepare_employee_document_upload",
    {
      title: "Получить ссылку для загрузки кадрового документа",
      description:
        "Выдаёт подписанную ссылку PUT для загрузки исходного PDF/скана сотрудника (до 25 МБ) без изменений. После PUT передайте uploadId, fileName и тот же requestId в attach_employee_documents(dryRun: false).",
      inputSchema: { employeeId, requestId },
      annotations: { ...feedWrite, idempotentHint: false },
    },
    ({ employeeId, requestId }: { employeeId: string; requestId: string }) =>
      respond(async () => {
        const { prefix } = z.object({ prefix: z.string() }).parse(
          await readRpc("codex_employee_file_target", {
            p_employee_id: employeeId,
            p_request_id: requestId,
          }),
        );
        const uploadId = crypto.randomUUID();
        const { data, error } = await taskStorage.createSignedUploadUrl(
          prefix + uploadId,
          { upsert: false },
        );
        if (error) throw new CrmError("Не удалось создать ссылку для загрузки");
        return {
          uploadId,
          uploadUrl: publicStorageLink(data.signedUrl, request),
          method: "PUT",
          maxBytes: feedMaxFileBytes,
        };
      }),
  );

  const uploadEmployeeDocument = z.object({
    employeeId,
    requestId,
    ...inlineFileFields,
  });
  server.registerTool(
    "upload_employee_document",
    {
      title: "Загрузить небольшой кадровый документ (до 128 КиБ)",
      description:
        "Принимает исходные байты файла в Base64 (до 128 КиБ), сохраняет в хранилище и возвращает uploadId + contentSha256 для attach_employee_documents(dryRun: false) с тем же requestId.",
      inputSchema: uploadEmployeeDocument.shape,
      annotations: feedWrite,
    },
    ({
      employeeId,
      requestId,
      fileName,
      mimeType,
      contentBase64,
    }: z.infer<typeof uploadEmployeeDocument>) =>
      respond(async () => {
        const { prefix } = z.object({ prefix: z.string() }).parse(
          await readRpc("codex_employee_file_target", {
            p_employee_id: employeeId,
            p_request_id: requestId,
          }),
        );
        const bytes = inlineBytes(contentBase64);
        const contentSha256 = await sha256Hex(bytes);
        const uploadId = await fileUploadId(
          JSON.stringify([employeeId, fileName, contentSha256]),
        );
        const contentType =
          feedImageExtensions[mimeType] || mimeType === "application/pdf"
            ? mimeType
            : "application/octet-stream";
        await storeFile(taskStorage, prefix + uploadId, bytes, contentType);
        return {
          uploadId,
          fileName,
          contentSha256,
          size: bytes.byteLength,
          mimeType: contentType,
        };
      }),
  );

  const employeeDocumentSpec = z.object({
    fileName: fileName.describe(
      "Исходное имя файла (например, «ТД №12 Иванов.pdf»)",
    ),
    documentKind: z
      .enum(["employment_contract", "addendum", "other"])
      .describe(
        "employment_contract — трудовой договор; addendum — допсоглашение (привязывается к своему договору и не заменяет его); other — прочий кадровый документ (Паспорт, СНИЛС, Приказы и т.д.)",
      ),
    contractKey: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Название/ключ трудового договора (например, «ТД №12 от 01.03.2026»). Обязателен для employment_contract; для addendum может использоваться для привязки к договору из карточки или из этого же пакета",
      ),
    contractFolderId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для addendum: ID папки договора (folderId из documentsTab.contracts в get_employee_card)",
      ),
    contractEntryId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для addendum: ID файла трудового договора (entryId из documentsTab.contracts)",
      ),
    addendumNumber: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe("Номер допсоглашения (опционально)"),
    addendumDate: date
      .optional()
      .describe("Дата допсоглашения YYYY-MM-DD (опционально)"),
    folderId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для documentKind: other — ID целевой папки во вкладке «Документы»",
      ),
    folderName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "Для documentKind: other — название папки из вкладки «Документы» (например, «Паспорт», «Приказы», «СНИЛС»)",
      ),
    uploadId: z
      .string()
      .uuid()
      .optional()
      .describe(
        "uploadId из prepare_employee_document_upload или upload_employee_document (при dryRun: false, если файл не передан в files)",
      ),
    fileIndex: z
      .number()
      .int()
      .min(0)
      .max(19)
      .optional()
      .describe(
        "Индекс соответствующего файла в массиве files (если файлы переданы как вложения ChatGPT)",
      ),
    contentSha256: z
      .string()
      .trim()
      .regex(/^[0-9a-f]{64}$/i)
      .optional()
      .describe("SHA-256 содержимого файла в hex для точной дедупликации"),
    size: z.number().int().min(1).max(feedMaxFileBytes).optional(),
    mimeType: z.string().trim().max(200).optional(),
  });

  const attachEmployeeDocuments = z.object({
    employeeId,
    documents: z
      .array(employeeDocumentSpec)
      .min(1)
      .max(20)
      .describe(
        "Один документ или пакет до 20 документов (можно передавать трудовой договор и его допсоглашения в одном пакете)",
      ),
    files: z
      .array(receivedFile)
      .max(20)
      .optional()
      .describe(
        "Исходные вложения ChatGPT с file_id и download_url (сопоставляются с documents по fileIndex или порядку)",
      ),
    dryRun: z
      .boolean()
      .default(true)
      .describe(
        "true (по умолчанию) — предпросмотр без загрузки (покажет целевые папки, привязку ДС к договору, дубли и неоднозначности); false — прикрепить файлы после подтверждения",
      ),
    requestId: requestId
      .optional()
      .describe(
        "Обязателен при dryRun: false (тот же UUID, что при upload/prepare)",
      ),
  });

  server.registerTool(
    "attach_employee_documents",
    {
      title: "Прикрепить кадровые документы в карточку сотрудника",
      description:
        "Прикрепляет исходные PDF/сканы (трудовой договор, допсоглашения, прочие кадровые файлы) во вкладку «Документы» карточки сотрудника, а не в комментарии. Поддерживает один документ и пакет (до 20 файлов). При dryRun: true показывает план загрузки, дубли и блокировки без записи; при dryRun: false сохраняет файлы, привязывает ДС к своему договору без замены и пропускает дубли.",
      inputSchema: attachEmployeeDocuments.shape,
      annotations: feedWrite,
      _meta: openAiFiles,
    },
    ({
      employeeId,
      documents,
      files = [],
      dryRun,
      requestId,
    }: z.infer<typeof attachEmployeeDocuments>) =>
      respond(async () => {
        const preparedDocs: Array<Record<string, unknown>> = documents.map(
          (doc: z.infer<typeof employeeDocumentSpec>) => ({ ...doc }),
        );

        if (!dryRun && files.length > 0) {
          if (!requestId) {
            throw new CrmError(
              "Для загрузки документов передайте requestId (UUID)",
            );
          }
          const { prefix } = z.object({ prefix: z.string() }).parse(
            await readRpc("codex_employee_file_target", {
              p_employee_id: employeeId,
              p_request_id: requestId,
            }),
          );

          let totalBytes = 0;
          for (let i = 0; i < preparedDocs.length; i += 1) {
            const doc = preparedDocs[i]!;
            if (typeof doc.uploadId === "string" && doc.uploadId) continue;
            const idx = typeof doc.fileIndex === "number" ? doc.fileIndex : i;
            const chatFile = files[idx];
            if (!chatFile) continue;

            const downloaded = await downloadChatFile(chatFile, true);
            const buffer = await downloaded.content.arrayBuffer();
            totalBytes += buffer.byteLength;
            if (totalBytes > 100 * 1024 * 1024) {
              throw new CrmError(
                "Суммарный размер пакета файлов превышает 100 МБ",
              );
            }
            const sha = await sha256Hex(buffer);
            const uploadId = await fileUploadId(
              `${employeeId}:${requestId}:${chatFile.file_id}:${i}`,
            );
            await storeFile(
              taskStorage,
              prefix + uploadId,
              buffer,
              downloaded.content.type,
            );
            doc.uploadId = uploadId;
            doc.contentSha256 = doc.contentSha256 ?? sha;
            doc.size = buffer.byteLength;
            doc.mimeType = doc.mimeType ?? downloaded.content.type;
            if (!doc.fileName) doc.fileName = downloaded.fileName;
          }
        }

        const raw = z
          .object({
            cleanupPaths: z.array(z.string()).optional(),
          })
          .passthrough()
          .parse(
            await readRpc("codex_employee_attach_documents", {
              p_employee_id: employeeId,
              p_documents: preparedDocs,
              p_dry_run: dryRun,
              p_request_id: requestId ?? null,
            }),
          );

        const { cleanupPaths = [], ...result } = raw;
        if (cleanupPaths.length > 0) {
          // Best-effort cleanup of duplicate staged objects so Storage stays tidy.
          await taskStorage.remove(cleanupPaths).catch(() => {});
        }
        return {
          ...result,
          url: recordLink(result.entityId, result.employeeId),
        };
      }),
  );

  server.registerTool(
    "download_employee_document",
    {
      title: "Скачать кадровый документ сотрудника",
      description:
        "Выдаёт временную ссылку на скачивание файла из вкладки «Документы» карточки сотрудника по правам роли.",
      inputSchema: {
        employeeId,
        entryId: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe("entryId документа из get_employee_card"),
      },
      annotations: readOnly,
    },
    ({ employeeId, entryId }: { employeeId: string; entryId: string }) =>
      respond(async () => {
        const { path, fileName } = fileResult.parse(
          await readRpc("codex_employee_document_path", {
            p_employee_id: employeeId,
            p_entry_id: entryId,
          }),
        );
        const { data, error } = await taskStorage.createSignedUrl(path, 600, {
          download: fileName,
        });
        if (error) {
          throw new CrmError("Не удалось создать ссылку для скачивания");
        }
        return {
          fileName,
          downloadUrl: publicStorageLink(data.signedUrl, request),
          expiresIn: 600,
        };
      }),
  );

  const storage = db.storage.from(feedBucket);
  const withPostLink = (data: Record<string, unknown>) => ({
    ...data,
    url: link(`/feed/${encodeURIComponent(String(data.postId ?? data.id))}`),
  });

  async function getUploadTarget(requestId: string, postId: string | null) {
    return uploadTarget.parse(
      await rpc("codex_feed_upload_target", {
        p_request_id: requestId,
        p_post_id: postId,
      }),
    );
  }

  async function requireUploadTarget(requestId: string, postId: string | null) {
    const target = await getUploadTarget(requestId, postId);
    if ("result" in target) {
      throw new CrmError(
        "Публикация или правка уже сохранена. Укажите новый requestId",
      );
    }
    if (!target.remaining) {
      throw new CrmError("Не более 10 вложений на публикацию");
    }
    return target;
  }

  function writePost(
    id: string | null,
    requestId: string,
    changes: z.infer<typeof feedChanges>,
    files: z.infer<typeof receivedFile>[] = [],
    uploadedFiles: z.infer<typeof uploadedFile>[] = [],
  ) {
    return respond(async () => {
      const fileCount = files.length + uploadedFiles.length;
      if (id && !fileCount && !Object.keys(changes).length) {
        throw new CrmError("Укажите изменения или прикрепите файлы");
      }
      if (fileCount > feedMaxAttachments) {
        throw new CrmError("Не более 10 вложений на публикацию");
      }

      const attachments = [...uploadedFiles];
      if (fileCount) {
        const target = await getUploadTarget(requestId, id);
        if ("result" in target) return withPostLink(target.result);
        if (fileCount > target.remaining) {
          throw new CrmError("Не более 10 вложений на публикацию");
        }

        for (const file of files) {
          const uploadId = await fileUploadId(file.file_id);
          const path = target.prefix + uploadId;
          const stored = await storage.exists(path);
          let name = file.file_name ?? "file";
          if (!stored.data) {
            const downloaded = await downloadChatFile(file);
            name = downloaded.fileName;
            await storeFile(
              storage,
              path,
              downloaded.content,
              downloaded.content.type,
            );
          }
          attachments.push({ uploadId, fileName: name });
        }
      }

      return withPostLink(
        z.record(z.unknown()).parse(
          await rpc("codex_feed_write", {
            p_request_id: requestId,
            p_post_id: id,
            p_changes: feedPostChanges(changes),
            p_files: attachments,
          }),
        ),
      );
    });
  }

  const publishPost = z.object({
    ...feedFields,
    legalEntityIds: feedFields.legalEntityIds.optional(),
    links: feedFields.links.optional(),
    poll: feedFields.poll.optional(),
    ...feedFiles,
    requestId,
  });
  server.registerTool(
    "publish_post",
    {
      title: "Опубликовать в ленте",
      description:
        "Публикует новость с файлами, ссылками или опросом. По умолчанию для всех юрлиц. Только по явной просьбе, текст согласуйте с пользователем.",
      inputSchema: publishPost.shape,
      annotations: feedWrite,
      _meta: openAiFiles,
    },
    ({
      requestId,
      files,
      uploadedFiles,
      ...changes
    }: z.infer<typeof publishPost>) =>
      writePost(null, requestId, changes, files, uploadedFiles),
  );

  const listPosts = z.object({
    limit: z.number().int().min(1).max(30).default(10),
    before: z
      .object({
        createdAt: z.string().datetime({ offset: true }),
        postId,
      })
      .optional()
      .describe(
        "Для следующей страницы передайте createdAt и id последнего поста",
      ),
  });
  server.registerTool(
    "list_posts",
    {
      title: "Лента",
      description:
        "Публикации от новых к старым. Для полного текста используйте get_post.",
      inputSchema: listPosts.shape,
      annotations: readOnly,
    },
    ({ limit, before }: z.infer<typeof listPosts>) =>
      call("codex_feed_list_page", {
        p_limit: limit,
        p_before: before?.createdAt ?? null,
        p_before_id: before?.postId ?? null,
      }),
  );

  server.registerTool(
    "get_post",
    {
      title: "Открыть публикацию",
      description:
        "Полный текст, автор, аудитория, файлы, ссылки, комментарии и опрос.",
      inputSchema: { postId },
      annotations: readOnly,
    },
    ({ postId }: { postId: string }) =>
      call("codex_feed_get", { p_post_id: postId }, withPostLink),
  );

  const updatePost = z.object({
    postId,
    changes: feedChanges.default({}),
    ...feedFiles,
    requestId,
  });
  server.registerTool(
    "update_post",
    {
      title: "Изменить публикацию",
      description:
        "Обновляет только переданные поля или добавляет файлы к существующей публикации.",
      inputSchema: updatePost.shape,
      annotations: { ...feedWrite, destructiveHint: true },
      _meta: { ...openAiFiles, ...widgetAccessible },
    },
    ({
      postId,
      requestId,
      changes,
      files,
      uploadedFiles,
    }: z.infer<typeof updatePost>) =>
      writePost(postId, requestId, changes, files, uploadedFiles),
  );

  async function feedAction(
    action:
      | "add_comment"
      | "edit_comment"
      | "delete_comment"
      | "vote"
      | "remove_attachment",
    id: string,
    requestId: string,
    options: { body?: string; optionIds?: string[] } = {},
  ) {
    return rpc("codex_feed_action", {
      p_action: action,
      p_id: id,
      p_request_id: requestId,
      p_body: options.body ?? null,
      p_option_ids: options.optionIds ?? null,
    });
  }

  const commentId = z.string().min(1).describe("id комментария из get_post");
  const commentBody = z.string().trim().min(1).max(5000);
  server.registerTool(
    "add_post_comment",
    {
      title: "Прокомментировать публикацию",
      description: "Добавляет комментарий от имени владельца токена.",
      inputSchema: { postId, body: commentBody, requestId },
      annotations: feedWrite,
    },
    ({
      postId,
      body,
      requestId,
    }: {
      postId: string;
      body: string;
      requestId: string;
    }) => respond(() => feedAction("add_comment", postId, requestId, { body })),
  );
  server.registerTool(
    "edit_post_comment",
    {
      title: "Изменить комментарий к публикации",
      description: "Заменяет текст комментария по правам CRM.",
      inputSchema: { commentId, body: commentBody, requestId },
      annotations: { ...feedWrite, destructiveHint: true },
    },
    ({
      commentId,
      body,
      requestId,
    }: {
      commentId: string;
      body: string;
      requestId: string;
    }) =>
      respond(() => feedAction("edit_comment", commentId, requestId, { body })),
  );
  server.registerTool(
    "delete_post_comment",
    {
      title: "Удалить комментарий к публикации",
      description: "Удаляет комментарий по правам CRM.",
      inputSchema: { commentId, requestId },
      annotations: { ...feedWrite, destructiveHint: true },
    },
    ({ commentId, requestId }: { commentId: string; requestId: string }) =>
      respond(() => feedAction("delete_comment", commentId, requestId)),
  );
  server.registerTool(
    "vote_post_poll",
    {
      title: "Проголосовать в опросе",
      description: "Голосует за выбранные варианты от имени владельца токена.",
      inputSchema: {
        pollId: z.string().min(1).describe("id опроса из get_post"),
        optionIds: ids.min(1).describe("id вариантов ответа из get_post"),
        requestId,
      },
      annotations: feedWrite,
    },
    ({
      pollId,
      optionIds,
      requestId,
    }: {
      pollId: string;
      optionIds: string[];
      requestId: string;
    }) => respond(() => feedAction("vote", pollId, requestId, { optionIds })),
  );

  server.registerResource(
    "post-file-picker",
    postFilePickerUri,
    { mimeType: mcpAppMimeType },
    () => {
      const origin = publicStorageOrigin(request);
      return {
        contents: [
          {
            uri: postFilePickerUri,
            mimeType: mcpAppMimeType,
            text: postFilePickerHtml,
            _meta: {
              ui: {
                prefersBorder: true,
                csp: { connectDomains: origin ? [origin] : [] },
              },
            },
          },
        ],
      };
    },
  );

  const choosePostFiles = z.object({
    postId: postId.optional().describe("Укажите для существующего поста"),
    requestId: requestId
      .optional()
      .describe("UUID будущей публикации или правки"),
  });
  server.registerTool(
    "choose_post_files",
    {
      title: "Прикрепить файлы к публикации",
      description:
        "Открывает форму выбора файлов в ChatGPT. Укажите postId для существующей публикации. Для новой используйте requestId и uploadedFiles из формы.",
      inputSchema: choosePostFiles.shape,
      outputSchema: {
        requestId,
        postId: postId.nullable(),
        remaining: z.number().int().min(1).max(feedMaxAttachments),
      },
      annotations: readOnly,
      _meta: {
        ui: { resourceUri: postFilePickerUri },
        "openai/outputTemplate": postFilePickerUri,
      },
    },
    async ({
      postId,
      requestId = crypto.randomUUID(),
    }: z.infer<typeof choosePostFiles>) => {
      try {
        const target = await requireUploadTarget(requestId, postId ?? null);
        return {
          ...text("Выберите файлы в форме IPK CRM."),
          structuredContent: {
            requestId,
            postId: postId ?? null,
            remaining: target.remaining,
          },
        };
      } catch (error) {
        return text(
          error instanceof CrmError
            ? error.message
            : "Не удалось открыть форму загрузки.",
          true,
        );
      }
    },
  );

  const uploadPostFile = z.object({
    postId: postId
      .optional()
      .describe("Укажите при добавлении файла к существующему посту"),
    requestId: requestId.describe("requestId будущей публикации или правки"),
    ...inlineFileFields,
  });
  server.registerTool(
    "upload_post_file",
    {
      title: "Загрузить небольшой файл для публикации",
      description:
        "Загружает файл до 128 КиБ прямо через MCP. Передайте возвращённые uploadId и fileName в uploadedFiles публикации или правки с тем же requestId.",
      inputSchema: uploadPostFile.shape,
      annotations: feedWrite,
      _meta: widgetAccessible,
    },
    ({
      postId,
      requestId,
      fileName,
      mimeType,
      contentBase64,
    }: z.infer<typeof uploadPostFile>) =>
      respond(async () => {
        const { prefix } = await requireUploadTarget(requestId, postId ?? null);
        const uploadId = await fileUploadId(
          JSON.stringify([fileName, mimeType, contentBase64]),
        );
        const path = prefix + uploadId;
        if (!(await storage.exists(path)).data) {
          const type = feedImageExtensions[mimeType]
            ? mimeType
            : "application/octet-stream";
          await storeFile(storage, path, inlineBytes(contentBase64), type);
        }
        return { uploadId, fileName };
      }),
  );

  server.registerTool(
    "prepare_post_upload",
    {
      title: "Получить ссылку для загрузки файла",
      description:
        "Для локального файла. Загрузите файл методом PUT на uploadUrl, затем передайте uploadId и имя в uploadedFiles публикации или правки с тем же requestId.",
      inputSchema: {
        postId: postId
          .optional()
          .describe(
            "Для нового поста не указывайте; для правки укажите id поста",
          ),
        requestId: requestId.describe(
          "requestId будущей публикации или правки",
        ),
      },
      annotations: { ...feedWrite, idempotentHint: false },
      _meta: widgetAccessible,
    },
    ({ postId, requestId }: { postId?: string; requestId: string }) =>
      respond(async () => {
        const { prefix } = await requireUploadTarget(requestId, postId ?? null);
        const uploadId = crypto.randomUUID();
        const { data, error } = await storage.createSignedUploadUrl(
          prefix + uploadId,
          {
            upsert: false,
          },
        );
        if (error) throw new CrmError("Не удалось создать ссылку для загрузки");
        return {
          uploadId,
          uploadUrl: publicStorageLink(data.signedUrl, request),
          method: "PUT",
          maxBytes: feedMaxFileBytes,
        };
      }),
  );

  const attachmentId = z.string().min(1).describe("id вложения из get_post");
  server.registerTool(
    "download_post_attachment",
    {
      title: "Скачать вложение публикации",
      description: "Выдаёт временную ссылку на вложение доступной публикации.",
      inputSchema: { attachmentId },
      annotations: readOnly,
    },
    ({ attachmentId }: { attachmentId: string }) =>
      respond(async () => {
        const { path, fileName } = fileResult.parse(
          await rpc("codex_feed_attachment", { p_id: attachmentId }),
        );
        const expiresIn = 600;
        const { data, error } = await storage.createSignedUrl(path, expiresIn, {
          download: fileName,
        });
        if (error)
          throw new CrmError(
            "Не удалось получить ссылку. Возможно, файл удалён",
          );
        return {
          fileName,
          url: publicStorageLink(data.signedUrl, request),
          expiresIn,
        };
      }),
  );

  server.registerTool(
    "remove_post_attachment",
    {
      title: "Удалить вложение публикации",
      description: "Удаляет файл из публикации по правам CRM.",
      inputSchema: { attachmentId, requestId },
      annotations: { ...feedWrite, destructiveHint: true },
    },
    ({
      attachmentId,
      requestId,
    }: {
      attachmentId: string;
      requestId: string;
    }) =>
      respond(async () => {
        const { path, ...result } = z
          .object({
            path: z.string().nullable(),
            attachmentId: z.string(),
            deleted: z.boolean(),
          })
          .parse(
            await feedAction("remove_attachment", attachmentId, requestId),
          );
        if (path) {
          const { error } = await storage.remove([path]);
          if (error) {
            throw new CrmError(
              "Вложение убрано из поста. Для удаления файла из хранилища повторите запрос с тем же requestId",
            );
          }
        }
        return result;
      }),
  );

  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
});
