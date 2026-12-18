-- Server-side лимит выполнения запросов для API-ролей: платформенные 8s
-- не вмещают журнал ДДС на выросшей базе (ошибка 57014, query_canceled).
-- Поднимаем до 30s; применяется к новым сессиям сразу, рестарт не нужен.
alter role anon          set statement_timeout = '30s';
alter role authenticated set statement_timeout = '30s';
alter role service_role  set statement_timeout = '30s';
