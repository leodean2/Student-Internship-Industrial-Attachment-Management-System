-- Structural verification. Run against the database AFTER all migrations have been applied.
-- Every row should read PASS. Expected values come from schema.prisma / constraints.sql / Decisions #71-73 / Batch B (#83-#87).
--
-- CHECK constraint baseline (34 after C1-D3), plus 3 organization lifecycle
-- checks and 2 reporting schedule checks (44 after this migration batch):
--   23  from 20261014171000_constraints
--    1  ck_users_email_lowercase          (20261104090000, Decision #88)
--    3  ck_user_name_length, ck_supervisor_staff_id_length, ck_supervisor_title_length
--                                         (20261106090000, Batch B Decision #85)
--    2  ck_registration_reviewers_department_code, ck_registration_reviewers_revocation_consistent
--    2  ck_roster_entries_number_normalized, ck_roster_imports_counts
--    3  ck_student_profiles_confirmed_complete, ck_student_profiles_rejected_complete,
--       ck_student_profiles_pending_has_number
--   34  baseline
--    3  organization lifecycle metadata
--    2  reporting schedule singleton and submission offset
--   39  subtotal
--    5  application lifecycle integrity (20261116090000)
--   44  through Phase 7
--    2  ck_weekly_log_reviewer_required, ck_weekly_log_submitted_content  (20261127100000)
--   49  total after Phase 10 + notification pair CHECK
WITH checks(label, expected, actual) AS (VALUES
 ('1. base tables',                         35, (SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name NOT LIKE '\_%' AND table_name <> '_prisma_migrations')),
 ('5. ordinary unique indexes (non-pk)',    30, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexdef LIKE 'CREATE UNIQUE%' AND indexdef NOT LIKE '%WHERE%' AND indexname NOT LIKE '%pkey')),
 ('6. partial unique indexes',               8, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND indexdef LIKE 'CREATE UNIQUE%' AND indexdef LIKE '%WHERE%')),
 ('7. CHECK constraints',                   49, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND connamespace='public'::regnamespace)),
 ('7. weekly reviewer required check',       1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='weekly_logs'::regclass AND conname='ck_weekly_log_reviewer_required')),
 ('7. weekly submitted content check',       1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='weekly_logs'::regclass AND conname='ck_weekly_log_submitted_content')),
 ('7. organization approval metadata check',  1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='organizations'::regclass AND conname='organizations_approval_metadata_check')),
 ('7. organization rejection metadata check', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='organizations'::regclass AND conname='organizations_rejection_metadata_check')),
 ('7. organization suspension metadata check',1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='organizations'::regclass AND conname='organizations_suspension_metadata_check')),
 ('7. reporting singleton migration check',   1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='reporting_schedule_config'::regclass AND conname='reporting_schedule_config_singleton_check')),
 ('7. reporting offset nonnegative check',     1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='reporting_schedule_config'::regclass AND conname='reporting_schedule_config_offset_nonnegative_check')),
 ('4. FKs with ON DELETE CASCADE',           3, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND confdeltype='c')),
 ('4. FKs with ON DELETE RESTRICT',         65, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND confdeltype='r')),
 ('4. FKs with ON UPDATE <> NO ACTION',      0, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND confupdtype<>'a')),
 ('4. new lifecycle/config user FKs use RESTRICT/NO ACTION', 6, (
   SELECT count(*) FROM pg_constraint
   WHERE contype='f'
     AND conname IN (
       'organizations_rejectedByUserId_fkey',
       'organizations_suspendedByUserId_fkey',
       'termination_reason_categories_createdByUserId_fkey',
       'document_type_configs_createdByUserId_fkey',
       'reporting_schedule_config_updatedByUserId_fkey',
       'evaluation_criteria_createdByUserId_fkey'
     )
     AND confdeltype='r' AND confupdtype='a'
 )),
 ('8. singleton config rows',                1, (SELECT count(*) FROM reporting_schedule_config WHERE id=1)),
 ('9. SYSTEM user rows',                     1, (SELECT count(*) FROM users WHERE id='00000000-0000-0000-0000-000000000001' AND name='SYSTEM')),
 ('9. SYSTEM role rows (must be none)',      0, (SELECT count(*) FROM user_roles WHERE "userId"='00000000-0000-0000-0000-000000000001')),
 ('2. attachments.organizationSupervisorId NOT NULL', 1, (SELECT count(*) FROM information_schema.columns WHERE table_name='attachments' AND column_name='organizationSupervisorId' AND is_nullable='NO')),
 ('2. attachments.universitySupervisorId nullable',   1, (SELECT count(*) FROM information_schema.columns WHERE table_name='attachments' AND column_name='universitySupervisorId' AND is_nullable='YES')),
 ('3. claimedBySupervisorId -> organization_supervisor_profiles', 1, (SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] WHERE contype='f' AND conrelid='attachment_applications'::regclass AND a.attname='claimedBySupervisorId' AND confrelid='organization_supervisor_profiles'::regclass)),
 ('10. refresh-token chains whose sessionExpiresAt differs between a token and its successor (must be 0, Decision #77)', 0, (SELECT count(*) FROM refresh_tokens a JOIN refresh_tokens b ON a."replacedById" = b.id WHERE a."sessionExpiresAt" <> b."sessionExpiresAt")),
 ('3. audit_logs has FK only on actorUserId',         1, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND conrelid='audit_logs'::regclass)),
 -- Batch B structural checks (Decisions #83-#87)
 ('B1. invitations.createdAt column exists (NOT NULL)', 1, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='invitations' AND column_name='createdAt' AND is_nullable='NO')),
 ('B2. invitations.acceptedAt column exists (nullable)', 1, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='invitations' AND column_name='acceptedAt' AND is_nullable='YES')),
 ('B3. invitations.revokedAt column exists (nullable)',  1, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='invitations' AND column_name='revokedAt'  AND is_nullable='YES')),
 ('B4. no stored status column on invitations',          0, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='invitations' AND column_name='status')),
 ('B5. invitations.tokenHash unique index exists',       1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='invitations' AND indexname='invitations_tokenHash_key')),
 ('B6. invitations.acceptedByUserId unique index exists',1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='invitations' AND indexname='invitations_acceptedByUserId_key')),
 ('B7. invitations composite listing index exists',      1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='invitations' AND indexname='invitations_createdAt_id_idx')),
 ('B8. ck_user_name_length constraint exists',           1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='users'::regclass AND conname='ck_user_name_length')),
 ('B9. ck_supervisor_staff_id_length constraint exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='university_supervisor_profiles'::regclass AND conname='ck_supervisor_staff_id_length')),
 ('B10. ck_supervisor_title_length constraint exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='university_supervisor_profiles'::regclass AND conname='ck_supervisor_title_length')),
 ('C1-D1. reviewer active unique index exists', 1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='registration_reviewers' AND indexname='uq_registration_reviewers_active')),
 ('C1-D1. reviewer department code check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='registration_reviewers'::regclass AND conname='ck_registration_reviewers_department_code')),
 ('C1-D1. reviewer revocation consistency check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='registration_reviewers'::regclass AND conname='ck_registration_reviewers_revocation_consistent')),
 ('C1-D2. registration number unique index exists', 1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='student_roster_entries' AND indexname='student_roster_entries_registrationNumber_key')),
 ('C1-D2. normalized number check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='student_roster_entries'::regclass AND conname='ck_roster_entries_number_normalized')),
 ('C1-D2. import counts check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='student_roster_imports'::regclass AND conname='ck_roster_imports_counts')),
 ('C1-D3. registration review index exists', 1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='student_profiles' AND indexname='student_profiles_registrationStatus_registrationDepartmentC_idx')),
 ('C1-D3. decision reviewer FK is RESTRICT', 1, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND conrelid='student_profiles'::regclass AND conname='student_profiles_registrationDecidedByUserId_fkey' AND confdeltype='r')),
 ('C1-D3. confirmed registration check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='student_profiles'::regclass AND conname='ck_student_profiles_confirmed_complete')),
 ('C1-D3. rejected registration check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='student_profiles'::regclass AND conname='ck_student_profiles_rejected_complete')),
 ('C1-D3. pending registration check exists', 1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='student_profiles'::regclass AND conname='ck_student_profiles_pending_has_number')),
 -- 20261116090000 + 20261116230000 application lifecycle integrity checks
 ('E1. cancelledById FK exists and is RESTRICT/NO ACTION',  1, (SELECT count(*) FROM pg_constraint WHERE contype='f' AND conrelid='attachment_applications'::regclass AND conname='attachment_applications_cancelledById_fkey' AND confdeltype='r' AND confupdtype='a')),
 ('E2. ck_application_claim_required exists',               1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='attachment_applications'::regclass AND conname='ck_application_claim_required')),
 ('E3. ck_application_review_required exists',              1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='attachment_applications'::regclass AND conname='ck_application_review_required')),
 ('E4. ck_application_ack_pending exists',                  1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='attachment_applications'::regclass AND conname='ck_application_ack_pending')),
 ('E5. ck_application_decline_recorded exists',             1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='attachment_applications'::regclass AND conname='ck_application_decline_recorded')),
 ('E6. ck_application_cancel_recorded exists',              1, (SELECT count(*) FROM pg_constraint WHERE contype='c' AND conrelid='attachment_applications'::regclass AND conname='ck_application_cancel_recorded')),
 ('E7. index assertion: uq_application_one_unresolved_per_student present', 1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='attachment_applications' AND indexname='uq_application_one_unresolved_per_student')),
 ('E8. cancelledById column is nullable',                   1, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='attachment_applications' AND column_name='cancelledById' AND is_nullable='YES')),
 ('E9. declinedAt column is nullable',                      1, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='attachment_applications' AND column_name='declinedAt' AND is_nullable='YES')),
 ('E10. cancelledByType column absent',                     0, (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='attachment_applications' AND column_name='cancelledByType')),
 ('12-A. one document per application/type index exists', 1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='documents' AND indexname='uq_document_one_per_application_type')),
 ('12-A. one document per attachment/type index exists',  1, (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='documents' AND indexname='uq_document_one_per_attachment_type')),
 ('12-A. document version update trigger exists',         1, (SELECT count(*) FROM pg_trigger WHERE tgrelid='document_versions'::regclass AND tgname='trg_document_versions_guard_update' AND NOT tgisinternal))
)
SELECT label, expected, actual, CASE WHEN expected=actual THEN 'PASS' ELSE 'FAIL' END AS result FROM checks;
-- The introspection round-trip is done outside SQL:  npx prisma db pull --print   then diff against schema.prisma
