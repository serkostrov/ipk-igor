/**
 * Проверочный режим рефакторинга записей (`VITE_ER_COLD_START=1`):
 * при старте и возврате на вкладку записи не выгружаются в локальный стор
 * (кроме системного справочника «Пользователи»), глобальный realtime-канал
 * `entity-records-changes` не открывается.
 */
export const ER_COLD_START = import.meta.env.VITE_ER_COLD_START === "1";
