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

/** Errors raised by the CRM for bad input or access; safe to show as is. */
const USER_ERROR_CODES = new Set(["22023", "23505", "42501"]);

const taskForm = z.object({ priorities: z.array(z.string()) });
const taskResult = z.object({
  recordId: z.string(),
  entityId: z.string(),
  title: z.string(),
});
const users = z.array(
  z.object({
    id: z.string(),
    name: z.string().nullable(),
    email: z.string().nullable(),
  }),
);

function unauthorized() {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "WWW-Authenticate": 'Bearer realm="IPK CRM"' },
  });
}

function text(value: unknown, isError = false) {
  return {
    isError,
    content: [
      {
        type: "text" as const,
        text: typeof value === "string" ? value : JSON.stringify(value),
      },
    ],
  };
}

function failure(error: { code?: string; message: string } | null) {
  return text(
    error?.code && USER_ERROR_CODES.has(error.code)
      ? error.message
      : "CRM не ответила. Повторите запрос позже.",
    true,
  );
}

function recordUrl(entityId: string, recordId: string) {
  const path = `/e/${encodeURIComponent(entityId)}/r/${encodeURIComponent(recordId)}`;
  return crmUrl ? new URL(path, crmUrl).href : path;
}

Deno.serve(async (request) => {
  // Codex runs outside the browser; pages must not call this endpoint.
  if (request.headers.has("Origin")) {
    return new Response("Forbidden origin", { status: 403 });
  }
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  const token = /^Bearer (ipk_codex_[0-9a-f]{64})$/i.exec(
    request.headers.get("Authorization") ?? "",
  )?.[1];
  if (!token) return unauthorized();
  if (!database) return new Response("Service unavailable", { status: 503 });

  const form = await database.rpc("codex_task_form", { p_token: token });
  if (form.error?.code === "42501") return unauthorized();
  const parsedForm = taskForm.safeParse(form.data);
  if (form.error || !parsedForm.success || !parsedForm.data.priorities.length) {
    return new Response("Service unavailable", { status: 503 });
  }
  const priorities = parsedForm.data.priorities as [string, ...string[]];

  const server = new McpServer(
    { name: "ipk-crm", version: "1.0.0" },
    {
      instructions:
        "Создавай задачи в CRM только по явной просьбе пользователя. Исполнителя находи через find_users и уточняй у пользователя, если найдено несколько. Для повтора того же создания используй тот же requestId.",
    },
  );

  const findUsers = z.object({ query: z.string().trim().max(100) });
  const createTask = z.object({
    title: z.string().trim().min(1).max(300),
    description: z.string().trim().min(1),
    priority: z.enum(priorities),
    assigneeId: z.string().describe("id сотрудника из find_users"),
    deadline: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .describe("Срок, YYYY-MM-DD"),
    requestId: z
      .string()
      .uuid()
      .describe("Новый UUID для каждой задачи; тот же при повторе запроса"),
  });

  server.registerTool(
    "find_users",
    {
      title: "Найти сотрудника",
      description:
        "Ищет сотрудников CRM по части ФИО или почты. Возвращает id для назначения исполнителя.",
      inputSchema: findUsers.shape,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query }: z.infer<typeof findUsers>) => {
      const { data, error } = await database.rpc("codex_find_users", {
        p_token: token,
        p_query: query,
      });
      const found = users.safeParse(data);
      return error || !found.success ? failure(error) : text(found.data);
    },
  );

  server.registerTool(
    "create_task",
    {
      title: "Создать задачу",
      description:
        "Создаёт задачу в CRM от имени владельца токена: он становится постановщиком, статус и дата постановки берутся из настроек сущности. Возвращает ссылку на карточку.",
      inputSchema: createTask.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input: z.infer<typeof createTask>) => {
      const { data, error } = await database.rpc("codex_create_task", {
        p_token: token,
        p_request_id: input.requestId,
        p_title: input.title,
        p_description: input.description,
        p_priority: input.priority,
        p_assignee_id: input.assigneeId,
        p_deadline: input.deadline,
      });
      const task = taskResult.safeParse(data);
      if (error || !task.success) return failure(error);
      const { recordId, entityId, title } = task.data;
      return text({ recordId, title, url: recordUrl(entityId, recordId) });
    },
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
