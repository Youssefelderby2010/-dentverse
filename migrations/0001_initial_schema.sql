-- DENTVERSE Initial Normalized Multi-Tenant Schema (Cloudflare D1 / SQLite)
-- Zero DROP statements; safe, additive, tenant-isolated schema.

CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL UNIQUE,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'trial')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS clinics (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id),
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  logo_url TEXT,
  default_locale TEXT NOT NULL DEFAULT 'ar' CHECK (default_locale IN ('ar', 'en')),
  timezone TEXT NOT NULL DEFAULT 'Africa/Cairo',
  settings_json TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_clinics_slug ON clinics(slug);
CREATE INDEX IF NOT EXISTS idx_clinics_tenant ON clinics(tenant_id);

CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  billing_cycle TEXT NOT NULL CHECK (billing_cycle IN ('trial', 'monthly', 'yearly')),
  price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  trial_days INTEGER NOT NULL DEFAULT 14 CHECK (trial_days >= 0),
  max_doctors INTEGER NOT NULL DEFAULT 5 CHECK (max_doctors > 0),
  max_patients INTEGER NOT NULL DEFAULT 500 CHECK (max_patients > 0),
  features_json TEXT NOT NULL DEFAULT '{}',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  plan_id TEXT NOT NULL REFERENCES subscription_plans(id),
  status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'expired', 'suspended', 'cancelled')),
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  trial_ends_at TEXT,
  auto_suspend_on_expiry INTEGER NOT NULL DEFAULT 1 CHECK (auto_suspend_on_expiry IN (0, 1)),
  notes TEXT,
  updated_by_user_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_status ON subscriptions(tenant_id, status, ends_at);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT,
  locale TEXT NOT NULL DEFAULT 'ar' CHECK (locale IN ('ar', 'en')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  last_login_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

CREATE TABLE IF NOT EXISTS roles (
  code TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL
);

INSERT OR IGNORE INTO roles (code, name_ar, name_en) VALUES
  ('platform_owner', 'مالك المنصة', 'Platform Owner'),
  ('clinic_admin', 'مدير العيادة', 'Clinic Admin'),
  ('doctor', 'طبيب', 'Doctor'),
  ('receptionist', 'موظف استقبال', 'Receptionist'),
  ('patient', 'مريض', 'Patient');

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role_code TEXT NOT NULL REFERENCES roles(code),
  tenant_id TEXT REFERENCES tenants(id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, role_code, tenant_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_roles_global_unique
  ON user_roles(user_id, role_code)
  WHERE tenant_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_user_roles_tenant_role
  ON user_roles(tenant_id, role_code, is_active);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  active_tenant_id TEXT REFERENCES tenants(id),
  active_role TEXT NOT NULL REFERENCES roles(code),
  ip_address TEXT,
  user_agent TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires_at);

CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  ip_address TEXT NOT NULL,
  attempted_at TEXT NOT NULL DEFAULT (datetime('now')),
  success INTEGER NOT NULL DEFAULT 0 CHECK (success IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_lookup
  ON login_attempts(identifier, ip_address, attempted_at);

CREATE TABLE IF NOT EXISTS doctors (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  doctor_code TEXT NOT NULL,
  full_name TEXT NOT NULL,
  specialty_ar TEXT NOT NULL,
  specialty_en TEXT NOT NULL,
  phone TEXT,
  license_number TEXT,
  work_schedule_json TEXT NOT NULL DEFAULT '{}',
  slot_duration_minutes INTEGER NOT NULL DEFAULT 30 CHECK (slot_duration_minutes BETWEEN 10 AND 240),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  UNIQUE(tenant_id, doctor_code),
  UNIQUE(tenant_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_doctors_tenant_active ON doctors(tenant_id, is_active);

CREATE TABLE IF NOT EXISTS patients (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  user_id TEXT REFERENCES users(id),
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  date_of_birth TEXT,
  gender TEXT CHECK (gender IN ('male', 'female', 'other') OR gender IS NULL),
  national_id TEXT,
  address TEXT,
  emergency_contact TEXT,
  medical_history_summary TEXT NOT NULL DEFAULT '',
  allergies_summary TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'pending_approval'
    CHECK (approval_status IN ('pending_approval', 'approved', 'rejected')),
  registration_source TEXT NOT NULL DEFAULT 'staff'
    CHECK (registration_source IN ('staff', 'clinic_link', 'doctor_link')),
  requested_doctor_id TEXT,
  rejection_reason TEXT,
  approved_by_user_id TEXT REFERENCES users(id),
  approved_at TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  UNIQUE(tenant_id, user_id),
  FOREIGN KEY(tenant_id, requested_doctor_id) REFERENCES doctors(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_patients_tenant_approval
  ON patients(tenant_id, approval_status, is_active);
CREATE INDEX IF NOT EXISTS idx_patients_user ON patients(user_id);

CREATE TABLE IF NOT EXISTS patient_doctor_links (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  patient_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'transferred', 'archived')),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, patient_code),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_doctor_per_patient
  ON patient_doctor_links(tenant_id, patient_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_patient_doctor_links_doctor
  ON patient_doctor_links(tenant_id, doctor_id, status);

CREATE TABLE IF NOT EXISTS patient_invitations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  appointment_date TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')),
  visit_type TEXT NOT NULL DEFAULT 'consultation',
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointments_no_exact_slot_conflict
  ON appointments(tenant_id, doctor_id, appointment_date, start_time)
  WHERE status IN ('scheduled', 'confirmed');

CREATE INDEX IF NOT EXISTS idx_appointments_doctor_date
  ON appointments(tenant_id, doctor_id, appointment_date, status);
CREATE INDEX IF NOT EXISTS idx_appointments_patient_date
  ON appointments(tenant_id, patient_id, appointment_date);

CREATE TABLE IF NOT EXISTS appointment_history (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  appointment_id TEXT NOT NULL,
  changed_by_user_id TEXT NOT NULL REFERENCES users(id),
  previous_status TEXT,
  new_status TEXT NOT NULL,
  previous_date TEXT,
  new_date TEXT,
  previous_start_time TEXT,
  new_start_time TEXT,
  change_reason TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, appointment_id) REFERENCES appointments(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_appointment_history_appt
  ON appointment_history(tenant_id, appointment_id, created_at);

CREATE TABLE IF NOT EXISTS dental_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  appointment_id TEXT,
  medical_history TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  medications TEXT NOT NULL DEFAULT '',
  chief_complaint TEXT NOT NULL DEFAULT '',
  diagnosis TEXT NOT NULL DEFAULT '',
  procedures_performed TEXT NOT NULL DEFAULT '',
  doctor_notes TEXT NOT NULL DEFAULT '',
  visit_date TEXT NOT NULL,
  visible_to_patient INTEGER NOT NULL DEFAULT 1 CHECK (visible_to_patient IN (0, 1)),
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  updated_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id),
  FOREIGN KEY(tenant_id, appointment_id) REFERENCES appointments(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_dental_records_patient
  ON dental_records(tenant_id, patient_id, visit_date DESC);

CREATE TABLE IF NOT EXISTS dental_charts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  tooth_number INTEGER NOT NULL CHECK (tooth_number BETWEEN 11 AND 48),
  condition TEXT NOT NULL CHECK (
    condition IN ('healthy', 'caries', 'filled', 'crown', 'root_canal', 'extraction_needed', 'missing', 'implant', 'bridge')
  ),
  surface TEXT,
  needs_treatment INTEGER NOT NULL DEFAULT 0 CHECK (needs_treatment IN (0, 1)),
  notes TEXT NOT NULL DEFAULT '',
  updated_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, patient_id, tooth_number),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS dental_record_revisions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  dental_record_id TEXT,
  tooth_number INTEGER,
  changed_by_user_id TEXT NOT NULL REFERENCES users(id),
  change_type TEXT NOT NULL,
  previous_snapshot_json TEXT NOT NULL,
  new_snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_dental_revisions_patient
  ON dental_record_revisions(tenant_id, patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS treatment_plans (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'in_progress', 'completed', 'cancelled')),
  estimated_total_cents INTEGER NOT NULL DEFAULT 0 CHECK (estimated_total_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  updated_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_treatment_plans_patient
  ON treatment_plans(tenant_id, patient_id, created_at DESC);

CREATE TABLE IF NOT EXISTS treatment_sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  treatment_plan_id TEXT NOT NULL,
  session_number INTEGER NOT NULL CHECK (session_number > 0),
  title TEXT NOT NULL,
  tooth_number INTEGER,
  planned_procedure TEXT NOT NULL DEFAULT '',
  performed_procedure TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'scheduled', 'completed', 'cancelled')),
  session_date TEXT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, treatment_plan_id, session_number),
  FOREIGN KEY(tenant_id, treatment_plan_id) REFERENCES treatment_plans(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  doctor_id TEXT,
  treatment_plan_id TEXT,
  invoice_number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (status IN ('draft', 'unpaid', 'partial', 'paid', 'void')),
  subtotal_cents INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_cents >= 0),
  discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  paid_cents INTEGER NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
  remaining_cents INTEGER NOT NULL DEFAULT 0 CHECK (remaining_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  due_date TEXT,
  is_installment INTEGER NOT NULL DEFAULT 0 CHECK (is_installment IN (0, 1)),
  installment_count INTEGER NOT NULL DEFAULT 1 CHECK (installment_count >= 1),
  notes TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  UNIQUE(tenant_id, invoice_number),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id),
  FOREIGN KEY(tenant_id, doctor_id) REFERENCES doctors(tenant_id, id),
  FOREIGN KEY(tenant_id, treatment_plan_id) REFERENCES treatment_plans(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_invoices_tenant_patient
  ON invoices(tenant_id, patient_id, status, due_date);

CREATE TABLE IF NOT EXISTS invoice_items (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  description TEXT NOT NULL,
  tooth_number INTEGER,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL DEFAULT 0 CHECK (unit_price_cents >= 0),
  line_total_cents INTEGER NOT NULL DEFAULT 0 CHECK (line_total_cents >= 0),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, invoice_id) REFERENCES invoices(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  patient_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  method TEXT NOT NULL CHECK (method IN ('cash', 'bank_transfer')),
  payment_type TEXT NOT NULL DEFAULT 'full' CHECK (payment_type IN ('full', 'partial', 'installment')),
  reference_number TEXT,
  installment_number INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  recorded_by_user_id TEXT NOT NULL REFERENCES users(id),
  paid_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tenant_id, id),
  FOREIGN KEY(tenant_id, invoice_id) REFERENCES invoices(tenant_id, id),
  FOREIGN KEY(tenant_id, patient_id) REFERENCES patients(tenant_id, id)
);

CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(tenant_id, invoice_id, status);

CREATE TABLE IF NOT EXISTS payment_reversals (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  payment_id TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  reason TEXT NOT NULL,
  reversed_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, payment_id) REFERENCES payments(tenant_id, id),
  FOREIGN KEY(tenant_id, invoice_id) REFERENCES invoices(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS invoice_corrections (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  previous_total_cents INTEGER NOT NULL,
  new_total_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  corrected_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY(tenant_id, invoice_id) REFERENCES invoices(tenant_id, id)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  title_ar TEXT NOT NULL,
  title_en TEXT NOT NULL,
  body_ar TEXT NOT NULL,
  body_en TEXT NOT NULL,
  push_safe_title_ar TEXT NOT NULL,
  push_safe_title_en TEXT NOT NULL,
  push_safe_body_ar TEXT NOT NULL,
  push_safe_body_en TEXT NOT NULL,
  related_entity_type TEXT,
  related_entity_id TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_at TEXT,
  sent_push_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_read
  ON notifications(user_id, is_read, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
  ON push_subscriptions(user_id, is_active);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT REFERENCES tenants(id),
  actor_user_id TEXT REFERENCES users(id),
  actor_role TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  ip_address TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_time
  ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_time
  ON audit_logs(created_at DESC);
