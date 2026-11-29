# ТК-01…ТК-18 — чеклист после внедрения

Перед прогоном (2026-11-29):

1. Применить `APPLY_LEAD_TKP_PARITY_HARDENING.sql` /
   `supabase/migrations/20261129180000_lead_tkp_parity_hardening.sql` на стенд.
2. Конфиг сверен: `STAND_SNAPSHOT_2026-11-29.md` + `automation-export.json`
   (14 шаблонов, fanOut:true на шаге 7).
3. После кейсов расчёта: 0 interactive-заданий с `assignee_user_id is null`.

| №     | Статус | Заметки                                                 |
| ----- | ------ | ------------------------------------------------------- |
| ТК-01 | ⬜     | createRecord → Создано; задание 4 после 5               |
| ТК-02 | ⬜     | отказ ГИ → Черновик; respawn 2–3 (completed-gate fix)   |
| ТК-03 | ⬜     | задание 5 у рук. ведущего; выбор отделов после 5        |
| ТК-04 | ⬜     | N руководителей + ГИП; fanOut                           |
| ТК-05 | ⬜     | complete без Workspace → after-hook ГИП                 |
| ТК-06 | ⬜     | ручной перенос / AUTOMATION_ASSIGNEE_MISSING / blocking |
| ТК-07 | ⬜     | «Нет объёмов» + banner + highlight «Есть объёмы»        |
| ТК-08 | ⬜     | недостающие исходные → lock                             |
| ТК-09 | ⬜     | completeWhen=all → silent server advance → шаг 8        |
| ТК-10 | ⬜     | возврат 9→8                                             |
| ТК-11 | ⬜     | пересчёт / без completed-dedupe                         |
| ТК-12 | ⬜     | отдел ГИП → ГИП лида                                    |
| ТК-13 | ⬜     | текст «гип» ≠ отдел ГИП                                 |
| ТК-14 | ⬜     | submit document / assertTkpDocumentApprovalReady        |
| ТК-15 | ⬜     | RKO + return-to-step + approval soft keys               |
| ТК-16 | ⬜     | TkpSendToCustomerPanel                                  |
| ТК-17 | ⬜     | blocking stage (SQL trigger + UI)                       |
| ТК-18 | ⬜     | fanOut флагом                                           |

Доп.:

| №    | Статус | Заметки                                                    |
| ---- | ------ | ---------------------------------------------------------- |
| D-01 | ⬜     | Silent advance без открытого браузера                      |
| D-02 | ⬜     | Timer required через completeAutomationTask (не только UI) |
| D-03 | ⬜     | 0 / >1 GD → ошибка назначения                              |
| D-04 | ⬜     | Double-click complete идемпотентен                         |

```sql
select t.id, t.name, t.record_id, t.template_id, t.trigger_option_id, t.created_at
from public.automation_tasks t
where t.status in ('pending', 'returned')
  and t.assignee_user_id is null
  and coalesce(t.config->>'kind', '') not in ('autofill', 'actions')
order by t.created_at desc;
```
