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

async function downloadChatFile(file: z.infer<typeof receivedFile>) {
  const signal = AbortSignal.timeout(25_000);
  let url = new URL(file.download_url);
  for (let redirects = 0; redirects < 4; redirects += 1) {
    if (!trustedFileUrl(url)) {
      throw new CrmError(
        `CRM не может получить вложение из источника ${url.host || url.protocol}. Откройте форму выбора файла через choose_post_files.`,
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
        type: imageExtension ? imageMimeType : "application/octet-stream",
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
  deadline?: string;
  startBefore?: string;
  watcherIds?: string[];
  customerIds?: string[];
  result?: string;
}) {
  const changes: Record<string, unknown> = {
    title: input.title,
    description: input.description,
    priority: input.priority,
    assignee: input.assigneeId,
    deadline: input.deadline,
    startBefore: input.startBefore,
    watchers: input.watcherIds,
    customers: input.customerIds,
    result: input.result,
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

  const form = await db.rpc("codex_task_form", { p_token: token });
  if (form.error?.code === "42501") return unauthorized();
  const parsedForm = taskForm.safeParse(form.data);
  if (form.error || !parsedForm.success) {
    return new Response("Service unavailable", { status: 503 });
  }
  const priorities = parsedForm.data.priorities as [string, ...string[]];
  const statuses = parsedForm.data.statuses as [string, ...string[]];

  async function rpc(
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

  const withTaskLink = (data: Record<string, unknown>) => ({
    ...data,
    url: recordLink(data.entityId, data.id ?? data.taskId),
  });

  const server = new McpServer(
    { name: "ipk-crm", version: "2.3.2" },
    {
      instructions: [
        "Работа с общими задачами CRM и лентой новостей от имени владельца токена.",
        "Изменения (создание, правка, действия, комментарии, публикации) — только по явной просьбе пользователя.",
        "Сотрудников ищи через find_users; если найдено несколько — уточни у пользователя.",
        "Статус задачи меняется только кнопками из actions в get_task (task_action), как в CRM.",
        "Для каждого изменения передавай новый requestId; при повторе того же запроса — тот же.",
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

  const listTasks = z.object({
    role: z
      .enum(["any", "assignee", "setter", "watcher", "all"])
      .default("any")
      .describe(
        "any — где сотрудник исполнитель, постановщик или наблюдатель; all — все задачи",
      ),
    userId: z
      .string()
      .optional()
      .describe("id сотрудника из find_users; по умолчанию — вы"),
    statuses: z.array(z.enum(statuses)).optional(),
    query: z.string().trim().max(100).optional(),
    deadlineTo: date.optional().describe("Срок не позже, YYYY-MM-DD"),
    limit: z.number().int().min(1).max(50).default(20),
    offset: z.number().int().min(0).default(0),
  });
  server.registerTool(
    "list_tasks",
    {
      title: "Список задач",
      description:
        "Задачи с фильтрами по участнику, статусу, тексту и сроку. Сортировка по сроку. hasMore — есть следующая страница.",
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
        "Поля, комментарии и доступные действия (кнопки этапа) задачи. Кнопки с onlyInCrm выполняются только в CRM.",
      inputSchema: getTask.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ taskId }: z.infer<typeof getTask>) =>
      call("codex_get_task", { p_task_id: taskId }, withTaskLink),
  );

  const taskFields = {
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1),
    priority: z.enum(priorities),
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
    deadline: taskFields.deadline,
    startBefore: taskFields.startBefore.optional(),
    watcherIds: taskFields.watcherIds.optional(),
    customerIds: taskFields.customerIds.optional(),
    requestId,
  });
  server.registerTool(
    "create_task",
    {
      title: "Создать задачу",
      description:
        "Создаёт задачу от имени владельца токена: он постановщик, статус и дата постановки — из настроек CRM.",
      inputSchema: createTask.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ requestId, ...fields }: z.infer<typeof createTask>) =>
      call(
        "codex_create_task",
        { p_request_id: requestId, p_fields: taskChanges(fields) },
        withTaskLink,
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
        deadline: taskFields.deadline,
        startBefore: taskFields.startBefore,
        watcherIds: taskFields.watcherIds.describe(
          "Полный новый список наблюдателей",
        ),
        customerIds: taskFields.customerIds.describe(
          "Полный новый список компаний-заказчиков",
        ),
        result: z.string().trim(),
      })
      .partial(),
    requestId,
  });
  server.registerTool(
    "update_task",
    {
      title: "Изменить задачу",
      description:
        "Меняет поля задачи. Статус так не меняется — используйте task_action.",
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
    text: z.string().trim().min(1).max(5000),
    requestId,
  });
  server.registerTool(
    "add_task_comment",
    {
      title: "Комментарий к задаче",
      description: "Добавляет комментарий во вкладку «Комментарии» задачи.",
      inputSchema: addComment.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    ({ taskId, text: body, requestId }: z.infer<typeof addComment>) =>
      call(
        "codex_add_task_comment",
        { p_request_id: requestId, p_task_id: taskId, p_text: body },
        withTaskLink,
      ),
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

  const storage = db.storage.from(feedBucket);
  const openAiFiles = { "openai/fileParams": ["files"] };
  const widgetAccessible = { "openai/widgetAccessible": true };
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

  async function storeFeedFile(
    path: string,
    content: Blob | ArrayBuffer,
    contentType: string,
  ) {
    const { error } = await storage.upload(path, content, {
      upsert: false,
      contentType,
    });
    if (error && !(await storage.exists(path)).data) {
      throw new CrmError(
        "Не удалось загрузить файл в CRM. Повторите запрос с тем же requestId",
      );
    }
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
            await storeFeedFile(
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
      | "delete_post"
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

  server.registerTool(
    "delete_post",
    {
      title: "Удалить публикацию",
      description: "Удаляет публикацию из ленты CRM.",
      inputSchema: { postId, requestId },
      annotations: { ...feedWrite, destructiveHint: true },
    },
    ({ postId, requestId }: { postId: string; requestId: string }) =>
      respond(() => feedAction("delete_post", postId, requestId)),
  );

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
        const decoded = atob(contentBase64);
        if (decoded.length > feedMaxInlineFileBytes) {
          throw new CrmError("Файл превышает лимит 128 КиБ");
        }

        const { prefix } = await requireUploadTarget(requestId, postId ?? null);
        const uploadId = await fileUploadId(
          JSON.stringify([fileName, mimeType, contentBase64]),
        );
        const path = prefix + uploadId;
        if (!(await storage.exists(path)).data) {
          const bytes = Uint8Array.from(decoded, (value) =>
            value.charCodeAt(0),
          );
          const type = feedImageExtensions[mimeType]
            ? mimeType
            : "application/octet-stream";
          await storeFeedFile(path, bytes.buffer, type);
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
