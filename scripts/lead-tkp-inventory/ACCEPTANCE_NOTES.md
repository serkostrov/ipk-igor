# Acceptance notes — Lead→TKP parity (2026-11-29)

## Done in repo

1. **Export** `automation-export.json` + `STAND_SNAPSHOT_2026-11-29.md` (14 templates, fanOut on step 7, null-assignee=0).
2. **Migration** `supabase/migrations/20261129180000_lead_tkp_parity_hardening.sql` (+ APPLY copy):
   - spawn skip-gates without `completed`
   - interactive spawn never null assignee
   - silent autofill/actions auto-complete on spawn
   - SQL blocking on stage leave
3. **Client**
   - timer assert inside `completeAutomationTask`
   - approval soft-key hook (`register-tkp-approval-hook`)
   - «Сформировать документ и на согласование» → `submitTkpDocumentForApproval`
   - no-volume real department labels + highlight on «Есть объёмы»
4. **Unit** `register-tkp-approval-hook.test.ts` (vite-node).
5. **Step 4 asks restore** (2026-11-29): optional protocol fields that existed on
   stand (field defs in backup `ipknew-supabase-mot74f_27-11-2026_11-27`, ask list
   from `automation-export.json`) re-merged into `atpl-lead-choose-lead-dept` +
   open tasks. Planned dates stay view-only. Script:
   `restore-choose-dept-optional-asks.mjs` (idempotent).
6. **Step 5 dept-head tabs** (2026-11-29): task `viewTabs` must show even when the
   role has Lead `read: false` (browse denied). Client no longer re-checks entity
   tab ACL inside `TaskViewTabsPreview`. Seed + stand restore GIP description as
   read-only `viewField`; folders «ТЗ» / «Тех. исходные данные» via Files filter.

## Required on stand before ТК-01…18

Apply the migration (service role / SQL editor):

```bash
# or paste scripts/lead-tkp-inventory/APPLY_LEAD_TKP_PARITY_HARDENING.sql
```

Then run `TEST_CHECKLIST.md` under real role accounts.

## Open business decisions (ТЗ §12)

- 12.2 remains **RKO** («Руководитель отдела менеджера»), not commercial group «ЛИНК».
- Step 8 kept.
- «Нет объёмов» / missing source shipped in code — confirm with customer if in scope for this release.
