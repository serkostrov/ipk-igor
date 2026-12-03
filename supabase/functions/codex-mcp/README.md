# codex-mcp

MCP-сервер для Codex. Работает от имени владельца токена (роль из
`private.codex_settings`, сейчас «Системный администратор»).

| Команда                      | Что делает                                                                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `find_users`                 | поиск сотрудника по ФИО/почте                                                                                              |
| `list_tasks`, `get_task`     | общие «Задачи»: список с фильтрами, карточка с комментариями и кнопками этапа                                              |
| `create_task`, `update_task` | создание и правка полей; значения по умолчанию — из настроек сущности                                                      |
| `task_action`                | кнопка этапа автоматизации (взять в работу, на проверку, принять, на доработку, отменить) через `complete_automation_task` |
| `add_task_comment`           | комментарий во вкладку «Комментарии»                                                                                       |
| `list_legal_entities`        | юрлица (заказчики задач, аудитория ленты)                                                                                  |
| `publish_post`, `list_posts` | лента через `feed_create_post` / `feed_list_posts`                                                                         |

SQL: `20261203170000_codex_tasks.sql`, `20261203190000_codex_task_management.sql`.
Привязки сущностей и полей — по id в `private.codex_settings`; миграции сверяют их
со схемой и останавливаются, если на базе другие id. Статус задачи напрямую не
пишется: только кнопками этапа, как в CRM. Кнопки с файлами, таймером или
клиентскими действиями помечаются `onlyInCrm`.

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
- `CODEX_CRM_URL` (адрес сайта CRM) необязателен: без него ссылки относительные.
- Deploy compose пересоздаёт все контейнеры Supabase. Перед этим убедитесь, что
  `POSTGRES_PASSWORD` в окружении совпадает с паролем базы.

## Подключение

- Codex: заголовок `Authorization: Bearer <токен>` (`http_headers` в `~/.codex/config.toml`).
- ChatGPT (веб): свои заголовки он не передаёт, только OAuth или «без
  авторизации». Поэтому функция принимает и `?token=<токен>` в адресе; кнопка
  «Адрес для ChatGPT» в настройках копирует готовый URL. Токен в адресе может
  попасть в логи прокси — при утечке отзовите его в настройках.

Проверка: `POST <SUPABASE_URL>/functions/v1/codex-mcp` без токена отвечает `401`,
а не `worker boot error`.
