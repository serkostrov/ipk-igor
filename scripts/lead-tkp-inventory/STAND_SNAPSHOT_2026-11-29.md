# Stand snapshot — 2026-11-29

Export: `automation-export.json` (`exportedAt: 2026-11-29T16:18:29.658Z`).

## Processes

| Id               | Name                       | Enabled        |
| ---------------- | -------------------------- | -------------- |
| aproc-41184a46-… | Лид · автоматизация        | yes            |
| aproc-3f6245f2-… | Разбор ТКП · автоматизация | yes            |
| aproc-8ec100a8-… | Лид · автоматизация        | no (duplicate) |

## Templates vs ТЗ 1–13

| Step  | Template id                  | Present | Notes                                     |
| ----- | ---------------------------- | ------- | ----------------------------------------- |
| 2     | atpl-lead-fill-required      | yes     | field → менеджер                          |
| 3     | atpl-lead-chief-decision     | yes     | step_order 1                              |
| 4     | atpl-lead-choose-lead-dept   | yes     |                                           |
| 5     | atpl-lead-dept-head-tz       | yes     | step_order 1                              |
| 6     | atpl-tkp-select-dept-heads   | yes     | relatedField, fanOut false                |
| 7     | atpl-tkp-dept-calc           | yes     | **fanOut:true, completeWhen:all**         |
| 7→8   | atpl-tkp-after-depts-advance | yes     | kind=`actions` (silent, browser/server)   |
| 8     | atpl-tkp-gip-final           | yes     |                                           |
| 9     | atpl-tkp-chief-approve       | yes     |                                           |
| 10–11 | atpl-tkp-form-commercial     | yes     |                                           |
| 12.1  | atpl-tkp-approve-gip         | yes     |                                           |
| 12.2  | atpl-tkp-approve-rko         | yes     | «Руководитель отдела менеджера» (не ЛИНК) |
| 12.3  | atpl-tkp-approve-gd          | yes     | role GD                                   |
| 13    | atpl-tkp-send-customer       | yes     |                                           |

## Null-assignee probe

```
pending/returned + assignee_user_id is null + interactive = 0
```

## Gaps for implementation (code, not config)

1. spawn_on_record_change still gates on `completed` (migration 191500 regression).
2. Silent `actions` completed only in browser.
3. Approval soft-key patches not wired.
4. Timer assert UI-only.
5. submitTkpDocumentForApproval unused.
