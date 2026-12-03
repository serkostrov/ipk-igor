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

  async function call(
    fn: string,
    args: Record<string, unknown>,
    present: (data: Record<string, unknown>) => unknown = (data) => data,
  ): Promise<ToolResult> {
    const { data, error } = await db.rpc(fn, { p_token: token, ...args });
    if (error) {
      return text(
        error.code && USER_ERROR_CODES.has(error.code)
          ? error.message
          : "CRM не ответила. Повторите запрос позже.",
        true,
      );
    }
    return text(present(data as Record<string, unknown>));
  }

  const withTaskLink = (data: Record<string, unknown>) => ({
    ...data,
    url: recordLink(data.entityId, data.id ?? data.taskId),
  });

  const server = new McpServer(
    { name: "ipk-crm", version: "2.0.0" },
    {
      instructions: [
        "Работа с общими задачами CRM и лентой новостей от имени владельца токена.",
        "Изменения (создание, правка, действия, комментарии, публикации) — только по явной просьбе пользователя.",
        "Сотрудников ищи через find_users; если найдено несколько — уточни у пользователя.",
        "Статус задачи меняется только кнопками из actions в get_task (task_action), как в CRM.",
        "Для каждого изменения передавай новый requestId; при повторе того же запроса — тот же.",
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

  const publishPost = z.object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().min(1).max(20000),
    legalEntityIds: ids
      .optional()
      .describe("Аудитория — id из list_legal_entities; не указано — для всех"),
    links: z
      .array(
        z.object({
          url: z.string().url(),
          title: z.string().trim().max(200).default(""),
        }),
      )
      .max(10)
      .optional(),
    requestId,
  });
  server.registerTool(
    "publish_post",
    {
      title: "Опубликовать в ленте",
      description:
        "Публикует новость в ленте CRM от имени владельца токена. Только по явной просьбе, текст согласуйте с пользователем.",
      inputSchema: publishPost.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (input: z.infer<typeof publishPost>) =>
      call(
        "codex_feed_publish",
        {
          p_request_id: input.requestId,
          p_title: input.title,
          p_body: input.body,
          p_targets_all: !input.legalEntityIds?.length,
          p_legal_entity_ids: input.legalEntityIds ?? [],
          p_links: (input.links ?? []).map((item) => ({
            kind: "external",
            url: item.url,
            title: item.title,
          })),
        },
        (data) => ({
          ...data,
          url: link(`/feed/${encodeURIComponent(String(data.postId))}`),
        }),
      ),
  );

  const listPosts = z.object({
    limit: z.number().int().min(1).max(30).default(10),
  });
  server.registerTool(
    "list_posts",
    {
      title: "Лента",
      description: "Последние публикации ленты.",
      inputSchema: listPosts.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ limit }: z.infer<typeof listPosts>) =>
      call("codex_feed_list", { p_limit: limit }),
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
