# codex-mcp

MCP-сервер для Codex: команды `find_users` и `create_task` в сущности CRM «Задачи».
Доступ и привязки полей хранятся в базе (`20261203170000_codex_tasks.sql`).

## Выкладка на self-hosted Supabase

`supabase functions deploy` до своего сервера не достаёт. На сервере:

1. Скопировать эту папку в `volumes/functions/codex-mcp/` стека Supabase.
2. Контейнер `functions` должен запускаться со стандартным маршрутизатором `main`
   (`volumes/functions/main/index.ts`, `--main-service /home/deno/functions/main`).
3. Codex передаёт свой токен, а не JWT Supabase. Если маршрутизатор проверяет JWT
   (`VERIFY_JWT=true`), для `codex-mcp` проверку нужно пропустить — функция
   проверяет токен сама.
4. В окружение сервиса `functions` добавить `CODEX_CRM_URL` — адрес сайта CRM
   для ссылок на карточки. `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` стек
   передаёт сам.
5. Перезапустить контейнер `functions`.

Проверка: `POST <SUPABASE_URL>/functions/v1/codex-mcp` без токена отвечает `401`,
а не ошибкой запуска воркера.