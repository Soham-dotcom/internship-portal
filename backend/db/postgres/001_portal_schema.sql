-- SPIT Internship Portal — Upgraded Relational PostgreSQL Schema (v1)
-- Pure SQL executed via node-postgres (pg); zero psql CLI dependency.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE SCHEMA IF NOT EXISTS portal;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'portal' AND t.typname = 'object_id'
  ) THEN
    CREATE DOMAIN portal.object_id AS text CHECK (VALUE ~ '^[0-9a-f]{24}$');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS portal.schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portal.academic_years (
  year text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- Shared / Cross-Year Tables (replaces spit-common)
-- ============================================================================

CREATE TABLE IF NOT EXISTS portal.users (
  id portal.object_id PRIMARY KEY,
  username text UNIQUE,
  password_hash text NOT NULL DEFAULT '',
  legacy_password text,
  role text NOT NULL DEFAULT 'staff'
    CHECK (role IN ('admin', 'staff', 'student', 'internal_examiner', 'external_evaluator')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'disabled')),
  all_years boolean NOT NULL DEFAULT true,
  name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  link_uid text,
  link_email text,
  must_change_password boolean NOT NULL DEFAULT false,
  reset_token_hash text,
  reset_expires_at timestamptz,
  failed_login_attempts integer NOT NULL DEFAULT 0,
  lock_until timestamptz,
  last_login_at timestamptz,
  token_version integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_users_lower_username ON portal.users (lower(username)) WHERE username IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_username_trgm ON portal.users USING gin (username gin_trgm_ops) WHERE username IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_name_trgm ON portal.users USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_users_role_username ON portal.users (role, username) WHERE username IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_reset_token ON portal.users (reset_token_hash) WHERE reset_token_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS portal.user_years (
  user_id portal.object_id NOT NULL REFERENCES portal.users(id) ON DELETE CASCADE,
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  PRIMARY KEY (user_id, year)
);

CREATE TABLE IF NOT EXISTS portal.sender_emails (
  id portal.object_id PRIMARY KEY,
  email text NOT NULL UNIQUE,
  password_encrypted jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portal.audit_logs (
  id portal.object_id PRIMARY KEY,
  actor_id text,
  actor_username text NOT NULL DEFAULT 'unknown',
  actor_role text NOT NULL DEFAULT 'unknown',
  action text NOT NULL,
  method text NOT NULL DEFAULT '',
  path text NOT NULL DEFAULT '',
  year text NOT NULL DEFAULT '',
  status_code integer NOT NULL DEFAULT 0,
  success boolean NOT NULL DEFAULT false,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  target_uids text[] NOT NULL DEFAULT '{}',
  target_internship_id text,
  ip text NOT NULL DEFAULT '',
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_created_at ON portal.audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_year_created ON portal.audit_logs (year, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor_created ON portal.audit_logs (actor_username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor_trgm ON portal.audit_logs USING gin (actor_username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_audit_action_created ON portal.audit_logs (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_action_trgm ON portal.audit_logs USING gin (action gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_audit_target_uids ON portal.audit_logs USING gin (target_uids);
CREATE INDEX IF NOT EXISTS idx_audit_target_internship ON portal.audit_logs (year, target_internship_id, created_at DESC)
  WHERE target_internship_id IS NOT NULL;

-- ============================================================================
-- Academic-Year Scoped Tables (replaces spit-internships-<year>)
-- ============================================================================

CREATE TABLE IF NOT EXISTS portal.internships (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  uid text NOT NULL,
  name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  branch text NOT NULL DEFAULT ''
    CHECK (branch IN ('COMPS', 'EXTC', 'CSE', 'MCA', 'AIML', 'IT', 'MECH', 'ETRX', 'CSE - AIML', 'CSE - DS', '')),
  phone text NOT NULL DEFAULT '',
  gender text NOT NULL DEFAULT ''
    CHECK (gender IN ('Male', 'Female', 'Other', '')),
  internship_type text NOT NULL DEFAULT ''
    CHECK (internship_type IN ('Off-Campus', 'On-Campus', 'College-Arranged', 'Self-Arranged', '8th Sem', '')),
  company_name text NOT NULL DEFAULT '',
  standardized_company_name text NOT NULL DEFAULT '',
  external_mentor_name text NOT NULL DEFAULT '',
  profile text NOT NULL DEFAULT ''
    CHECK (profile IN ('Tech', 'Non Tech', 'tech', 'non tech', '')),
  start_date timestamptz,
  end_date timestamptz,
  document_link text NOT NULL DEFAULT '',
  company_location text NOT NULL DEFAULT '',
  internship_title text NOT NULL DEFAULT '',
  duration double precision NOT NULL DEFAULT 0,
  remarks text NOT NULL DEFAULT '',
  stipend text NOT NULL DEFAULT '',
  ctc text NOT NULL DEFAULT '',
  placement_offer text NOT NULL DEFAULT '',

  -- Nullable evaluation marks: NULL = pending / not entered, 0 = genuine score of 0.
  -- weekly_reports_completed defaults to 0 and tracks submitted weekly reports.
  meeting_attended integer CHECK (meeting_attended BETWEEN 0 AND 1),
  weekly_reports_completed integer NOT NULL DEFAULT 0 CHECK (weekly_reports_completed >= 0),
  final_report_submitted integer CHECK (final_report_submitted BETWEEN 0 AND 1),
  external_marks double precision CHECK (external_marks >= 0 AND external_marks <= 100),
  viva_marks double precision,
  external_viva_marks double precision CHECK (external_viva_marks >= 0 AND external_viva_marks <= 40),
  internal_viva_marks double precision CHECK (internal_viva_marks >= 0 AND internal_viva_marks <= 40),

  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (year, id),
  UNIQUE (year, uid)
);

CREATE INDEX IF NOT EXISTS idx_internships_active_submitted ON portal.internships (year, submitted_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_active_branch ON portal.internships (year, branch, uid)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_active_company ON portal.internships (year, standardized_company_name, branch, uid)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_deleted ON portal.internships (year, deleted_at DESC)
  WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_internships_uid_trgm ON portal.internships USING gin (uid gin_trgm_ops)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_name_trgm ON portal.internships USING gin (name gin_trgm_ops)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_company_trgm ON portal.internships USING gin (company_name gin_trgm_ops)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_internships_mentor_trgm ON portal.internships USING gin (external_mentor_name gin_trgm_ops)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS portal.weekly_reports (
  year text NOT NULL,
  student_id portal.object_id NOT NULL,
  week integer NOT NULL CHECK (week > 0),
  summary text NOT NULL DEFAULT '',
  link text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, student_id, week),
  FOREIGN KEY (year, student_id) REFERENCES portal.internships(year, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS portal.internship_documents (
  year text NOT NULL,
  student_id portal.object_id NOT NULL,
  kind text NOT NULL CHECK (kind IN ('offerLetter', 'joiningLetter', 'completionCertificate', 'finalReport')),
  link text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'verified', 'rejected')),
  submitted_at timestamptz,
  note text NOT NULL DEFAULT '',
  reviewed_by text,
  reviewed_at timestamptz,
  PRIMARY KEY (year, student_id, kind),
  FOREIGN KEY (year, student_id) REFERENCES portal.internships(year, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_internship_docs_status ON portal.internship_documents (year, status, student_id);

CREATE TABLE IF NOT EXISTS portal.examiners (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('internal', 'external')),
  id portal.object_id NOT NULL,
  name text NOT NULL,
  email text NOT NULL,
  phone text,
  manual_assigned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, kind, id),
  UNIQUE (year, kind, email)
);

CREATE INDEX IF NOT EXISTS idx_examiners_lower_email ON portal.examiners (year, kind, lower(email));
CREATE INDEX IF NOT EXISTS idx_examiners_any_email ON portal.examiners (year, lower(email));

CREATE TABLE IF NOT EXISTS portal.evaluation_groups (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  name text NOT NULL,
  mail_sent boolean NOT NULL DEFAULT false,
  mail_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, id),
  UNIQUE (year, name)
);

CREATE TABLE IF NOT EXISTS portal.group_examiners (
  year text NOT NULL,
  group_id portal.object_id NOT NULL,
  kind text NOT NULL CHECK (kind IN ('internal', 'external')),
  examiner_id portal.object_id NOT NULL,
  PRIMARY KEY (year, group_id, kind),
  FOREIGN KEY (year, group_id) REFERENCES portal.evaluation_groups(year, id) ON DELETE CASCADE,
  FOREIGN KEY (year, kind, examiner_id) REFERENCES portal.examiners(year, kind, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_group_examiners_lookup ON portal.group_examiners (year, kind, examiner_id);

CREATE TABLE IF NOT EXISTS portal.group_members (
  year text NOT NULL,
  group_id portal.object_id NOT NULL,
  student_id portal.object_id NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  PRIMARY KEY (year, student_id),
  UNIQUE (year, group_id, position),
  FOREIGN KEY (year, group_id) REFERENCES portal.evaluation_groups(year, id) ON DELETE CASCADE,
  FOREIGN KEY (year, student_id) REFERENCES portal.internships(year, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_group_members_group ON portal.group_members (year, group_id, position);

CREATE TABLE IF NOT EXISTS portal.marks_submissions (
  year text NOT NULL,
  group_id portal.object_id NOT NULL,
  field text NOT NULL,
  submitted_by text NOT NULL,
  submitted_at timestamptz NOT NULL,
  PRIMARY KEY (year, group_id, field),
  FOREIGN KEY (year, group_id) REFERENCES portal.evaluation_groups(year, id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS portal.change_requests (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  student_id portal.object_id NOT NULL,
  uid text NOT NULL,
  student_name text NOT NULL DEFAULT '',
  fields jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  submitted_by text NOT NULL DEFAULT '',
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by text,
  decided_at timestamptz,
  note text NOT NULL DEFAULT '',
  applied text[] NOT NULL DEFAULT '{}',
  conflicts text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pending_change_per_student
  ON portal.change_requests (year, student_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_change_requests_queue
  ON portal.change_requests (year, status, submitted_at ASC);
CREATE INDEX IF NOT EXISTS idx_change_requests_student
  ON portal.change_requests (year, student_id, submitted_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS portal.import_batches (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  created_by text NOT NULL DEFAULT 'unknown',
  mode text NOT NULL CHECK (mode IN ('add-only', 'update')),
  counts jsonb NOT NULL DEFAULT '{"inserted":0,"updated":0,"unchanged":0,"skipped":0}'::jsonb,
  undone_at timestamptz,
  undone_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, id)
);

CREATE INDEX IF NOT EXISTS idx_import_batches_latest ON portal.import_batches (year, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS portal.import_changes (
  year text NOT NULL,
  batch_id portal.object_id NOT NULL,
  position integer NOT NULL,
  student_id portal.object_id NOT NULL,
  uid text NOT NULL DEFAULT '',
  change_type text NOT NULL CHECK (change_type IN ('insert', 'update')),
  diffs jsonb,
  PRIMARY KEY (year, batch_id, change_type, position),
  FOREIGN KEY (year, batch_id) REFERENCES portal.import_batches(year, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_import_changes_student ON portal.import_changes (year, student_id);
CREATE INDEX IF NOT EXISTS idx_import_changes_uid ON portal.import_changes (year, uid) WHERE uid <> '';

CREATE TABLE IF NOT EXISTS portal.notices (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  audience text NOT NULL CHECK (audience IN ('all', 'students', 'evaluators')),
  branch text,
  created_by text NOT NULL,
  archived_at timestamptz,
  archived_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, id)
);

CREATE INDEX IF NOT EXISTS idx_notices_year_created ON portal.notices (year, created_at DESC);

CREATE TABLE IF NOT EXISTS portal.reminder_batches (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  groups text[] NOT NULL DEFAULT '{}',
  created_by text NOT NULL,
  total integer NOT NULL,
  sent integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  failures jsonb NOT NULL DEFAULT '[]'::jsonb,
  reminded_emails text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'done')),
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, id)
);

CREATE INDEX IF NOT EXISTS idx_reminder_batches_recent ON portal.reminder_batches (year, created_at DESC);

CREATE TABLE IF NOT EXISTS portal.year_settings (
  year text PRIMARY KEY REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  locked boolean NOT NULL DEFAULT false,
  locked_at timestamptz,
  locked_by text,
  lock_reason text NOT NULL DEFAULT '',
  results_published_at timestamptz,
  results_published_by text,
  deadlines jsonb NOT NULL DEFAULT '{}'::jsonb,
  open_weeks integer[] NOT NULL DEFAULT '{}',
  marks_locks jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portal.evaluation_settings (
  year text PRIMARY KEY REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  id portal.object_id NOT NULL,
  total_weeks integer NOT NULL DEFAULT 8,
  weights jsonb NOT NULL DEFAULT '{"meeting":10,"weekly":30,"final":10,"external":25,"external_viva":12.5,"internal_viva":12.5}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS portal.mail_drafts (
  year text NOT NULL REFERENCES portal.academic_years(year) ON DELETE CASCADE,
  key text NOT NULL DEFAULT 'global',
  id portal.object_id NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  evaluation_link text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (year, key)
);

-- Archive table for any unmodeled legacy collections encountered during Mongo snapshot import
CREATE TABLE IF NOT EXISTS portal.legacy_unmodeled_documents (
  id bigserial PRIMARY KEY,
  database_name text NOT NULL,
  collection_name text NOT NULL,
  doc_id text,
  payload jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

-- Zero-drift active-students view: excludes soft-deleted rows and derives group assignment live via JOINs
CREATE OR REPLACE VIEW portal.active_internships WITH (security_invoker = true) AS
SELECT
  i.*,
  gm.group_id AS assigned_group,
  eg.name AS assigned_group_name
FROM portal.internships i
LEFT JOIN portal.group_members gm
  ON gm.year = i.year AND gm.student_id = i.id
LEFT JOIN portal.evaluation_groups eg
  ON eg.year = gm.year AND eg.id = gm.group_id
WHERE i.deleted_at IS NULL;

-- Row-Level Security (defense-in-depth when using a non-owner runtime role)
DO $rls$
DECLARE
  tenant_table text;
BEGIN
  FOREACH tenant_table IN ARRAY ARRAY[
    'internships', 'weekly_reports', 'internship_documents', 'examiners',
    'evaluation_groups', 'group_examiners', 'group_members', 'marks_submissions',
    'change_requests', 'import_batches', 'import_changes', 'notices',
    'reminder_batches', 'year_settings', 'evaluation_settings', 'mail_drafts'
  ]
  LOOP
    EXECUTE format('ALTER TABLE portal.%I ENABLE ROW LEVEL SECURITY', tenant_table);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'portal' AND tablename = tenant_table AND policyname = 'academic_year_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY academic_year_isolation ON portal.%I '
        'USING (current_setting(''portal.year'', true) IS NULL OR current_setting(''portal.year'', true) = '''' OR year = current_setting(''portal.year'', true)) '
        'WITH CHECK (current_setting(''portal.year'', true) IS NULL OR current_setting(''portal.year'', true) = '''' OR year = current_setting(''portal.year'', true))',
        tenant_table
      );
    END IF;
  END LOOP;
END $rls$;

