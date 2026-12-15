export type RoleCode =
  | 'platform_owner'
  | 'clinic_admin'
  | 'doctor'
  | 'receptionist'
  | 'patient';

export type Locale = 'ar' | 'en';

export type ToothCondition =
  | 'healthy'
  | 'caries'
  | 'filled'
  | 'crown'
  | 'root_canal'
  | 'extraction_needed'
  | 'missing'
  | 'implant'
  | 'bridge';

export interface AuthUserContext {
  userId: string;
  email: string;
  fullName: string;
  phone: string | null;
  locale: Locale;
  role: RoleCode;
  tenantId: string | null;
  clinicSlug: string | null;
  clinicName: string | null;
  doctorId: string | null;
  doctorCode: string | null;
  patientId: string | null;
  patientApprovalStatus: 'pending_approval' | 'approved' | 'rejected' | null;
  subscriptionStatus: string | null;
  subscriptionEndsAt: string | null;
}

export interface ApiErrorBody {
  ok: false;
  error: {
    code: string;
    messageAr: string;
    messageEn: string;
    details?: unknown;
  };
}

export interface ApiSuccessBody<T> {
  ok: true;
  data: T;
}

export interface SubscriptionPlanRow {
  id: string;
  code: string;
  name_ar: string;
  name_en: string;
  billing_cycle: 'trial' | 'monthly' | 'yearly';
  price_cents: number;
  currency: string;
  trial_days: number;
  max_doctors: number;
  max_patients: number;
  features_json: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface ClinicRow {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  logo_url: string | null;
  default_locale: Locale;
  timezone: string;
  settings_json: string;
  is_active: number;
  tenant_status: 'active' | 'suspended' | 'trial';
  subscription_id: string | null;
  subscription_status: string | null;
  plan_id: string | null;
  plan_name_ar: string | null;
  plan_name_en: string | null;
  starts_at: string | null;
  ends_at: string | null;
  trial_ends_at: string | null;
  doctor_count?: number;
  patient_count?: number;
  created_at: string;
  updated_at: string;
}

export interface DoctorRow {
  id: string;
  tenant_id: string;
  user_id: string;
  doctor_code: string;
  full_name: string;
  email: string;
  specialty_ar: string;
  specialty_en: string;
  phone: string | null;
  license_number: string | null;
  work_schedule_json: string;
  slot_duration_minutes: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface PatientRow {
  id: string;
  tenant_id: string;
  user_id: string | null;
  full_name: string;
  phone: string;
  email: string | null;
  date_of_birth: string | null;
  gender: 'male' | 'female' | 'other' | null;
  national_id: string | null;
  address: string | null;
  emergency_contact: string | null;
  medical_history_summary: string;
  allergies_summary: string;
  approval_status: 'pending_approval' | 'approved' | 'rejected';
  registration_source: 'staff' | 'clinic_link' | 'doctor_link';
  requested_doctor_id: string | null;
  rejection_reason: string | null;
  doctor_id: string | null;
  doctor_name: string | null;
  doctor_code: string | null;
  patient_code: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface AppointmentRow {
  id: string;
  tenant_id: string;
  patient_id: string;
  patient_name: string;
  patient_code: string | null;
  doctor_id: string;
  doctor_name: string;
  appointment_date: string;
  start_time: string;
  end_time: string;
  status: 'scheduled' | 'confirmed' | 'completed' | 'cancelled' | 'no_show';
  visit_type: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface DentalRecordRow {
  id: string;
  tenant_id: string;
  patient_id: string;
  doctor_id: string;
  doctor_name: string;
  appointment_id: string | null;
  medical_history: string;
  allergies: string;
  medications: string;
  chief_complaint: string;
  diagnosis: string;
  procedures_performed: string;
  doctor_notes: string;
  visit_date: string;
  visible_to_patient: number;
  created_at: string;
  updated_at: string;
}

export interface DentalChartRow {
  id: string;
  tenant_id: string;
  patient_id: string;
  tooth_number: number;
  condition: ToothCondition;
  surface: string | null;
  needs_treatment: number;
  notes: string;
  updated_at: string;
}

export interface TreatmentSessionRow {
  id: string;
  tenant_id: string;
  treatment_plan_id: string;
  session_number: number;
  title: string;
  tooth_number: number | null;
  planned_procedure: string;
  performed_procedure: string;
  status: 'pending' | 'scheduled' | 'completed' | 'cancelled';
  session_date: string | null;
  notes: string;
  updated_at: string;
}

export interface TreatmentPlanRow {
  id: string;
  tenant_id: string;
  patient_id: string;
  patient_name: string;
  doctor_id: string;
  doctor_name: string;
  title: string;
  description: string;
  status: 'proposed' | 'in_progress' | 'completed' | 'cancelled';
  estimated_total_cents: number;
  currency: string;
  sessions: TreatmentSessionRow[];
  created_at: string;
  updated_at: string;
}

export interface InvoiceItemRow {
  id: string;
  description: string;
  tooth_number: number | null;
  quantity: number;
  unit_price_cents: number;
  line_total_cents: number;
}

export interface PaymentRow {
  id: string;
  invoice_id: string;
  patient_id: string;
  amount_cents: number;
  method: 'cash' | 'bank_transfer';
  payment_type: 'full' | 'partial' | 'installment';
  reference_number: string | null;
  installment_number: number | null;
  notes: string;
  status: 'posted' | 'reversed';
  paid_at: string;
  reversal_reason?: string | null;
  reversed_at?: string | null;
}

export interface InvoiceRow {
  id: string;
  tenant_id: string;
  patient_id: string;
  patient_name: string;
  patient_code: string | null;
  doctor_id: string | null;
  doctor_name: string | null;
  treatment_plan_id: string | null;
  invoice_number: string;
  status: 'draft' | 'unpaid' | 'partial' | 'paid' | 'void';
  subtotal_cents: number;
  discount_cents: number;
  total_cents: number;
  paid_cents: number;
  remaining_cents: number;
  currency: string;
  due_date: string | null;
  is_installment: number;
  installment_count: number;
  notes: string;
  items?: InvoiceItemRow[];
  payments?: PaymentRow[];
  created_at: string;
  updated_at: string;
}

export interface NotificationRow {
  id: string;
  tenant_id: string | null;
  user_id: string;
  type: string;
  title_ar: string;
  title_en: string;
  body_ar: string;
  body_en: string;
  related_entity_type: string | null;
  related_entity_id: string | null;
  is_read: number;
  read_at: string | null;
  created_at: string;
}

export interface AuditLogRow {
  id: string;
  tenant_id: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata_json: string;
  ip_address: string | null;
  created_at: string;
}
