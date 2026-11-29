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
