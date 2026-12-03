# codex-mcp

MCP-сервер для Codex: команды `find_users` и `create_task` в сущности CRM «Задачи».
Доступ и привязки полей хранятся в базе (`20261203170000_codex_tasks.sql`).

## Выкладка на self-hosted Supabase (Dokploy)

`supabase functions deploy` до своего сервера не достаёт. В Dokploy у compose
Supabase: **Advanced → Volumes → File Mount**

- File Path: `/volumes/functions/codex-mcp/index.ts`
- Content: этот `index.ts`

Затем **Deploy** compose. Маршрутизатор `volumes/functions/main/index.ts` из
шаблона подхватывает папку сам.

- Токен Codex — не JWT Supabase. Если в окружении `functions` включён
  `VERIFY_JWT=true`, маршрутизатор отклонит запрос; на тестовом стенде он выключен.
- Ключ: функция берёт `SUPABASE_SERVICE_ROLE_KEY`, а если его нет —
  `SUPABASE_SECRET_KEY`; стек передаёт их сам.
- `CODEX_CRM_URL` (адрес сайта CRM) необязателен: без него Codex получит
  относительную ссылку на карточку.

Проверка: `POST <SUPABASE_URL>/functions/v1/codex-mcp` без токена отвечает `401`,
а не `worker boot error`.