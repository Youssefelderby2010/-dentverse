import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  ClipboardList,
  Copy,
  CreditCard,
  FileText,
  History,
  LayoutDashboard,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  Stethoscope,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type {
  AppointmentRow,
  AuditLogRow,
  AuthUserContext,
  DentalChartRow,
  DentalRecordRow,
  DoctorRow,
  InvoiceRow,
  Locale,
  PatientRow,
  ToothCondition,
  TreatmentPlanRow,
} from '../../shared/types.ts';
import { DentalChart } from '../components/DentalChart.tsx';
import { ApiClientError, apiFetch, formatMoneyCents } from '../lib/api.ts';
import { getDict } from '../lib/i18n.ts';

type ClinicTab =
  | 'overview'
  | 'doctors'
  | 'staff'
  | 'patients'
  | 'appointments'
  | 'records'
  | 'plans'
  | 'billing'
  | 'settings'
  | 'audit';

interface DashboardData {
  clinic: {
    id: string;
    slug: string;
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    default_locale: Locale;
    timezone: string;
    subscription_status: string | null;
    subscription_ends_at: string | null;
    plan_name_ar: string | null;
    plan_name_en: string | null;
  } | null;
  metrics: {
    activeDoctors: number;
    approvedPatients: number;
    pendingApprovals: number;
    todayAppointments: number;
    activeTreatmentPlans: number;
    collectedCents: number;
    outstandingCents: number;
    overdueInvoicesCount: number;
  };
  storageNotice: {
    mode: string;
    r2Enabled: boolean;
  };
}

interface StaffRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role_code: 'clinic_admin' | 'receptionist';
  role_active: number;
  created_at: string;
}

export const ClinicWorkspaceView: React.FC<{
  locale: Locale;
  user: AuthUserContext;
}> = ({ locale, user }) => {
  const t = getDict(locale);
  const isAdmin = user.role === 'clinic_admin';
  const isDoctor = user.role === 'doctor';
  const isReception = user.role === 'receptionist';
  const canClinicalWrite = isAdmin || isDoctor;
  const canBillingWrite = isAdmin || isReception;

  const [tab, setTab] = useState<ClinicTab>('overview');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [doctors, setDoctors] = useState<DoctorRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [patients, setPatients] = useState<PatientRow[]>([]);
  const [appointments, setAppointments] = useState<AppointmentRow[]>([]);
  const [treatmentPlans, setTreatmentPlans] = useState<TreatmentPlanRow[]>([]);
  const [invoices, setInvoices] = useState<InvoiceRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Doctor form
  const [showNewDoctor, setShowNewDoctor] = useState(false);
  const [docName, setDocName] = useState('');
  const [docEmail, setDocEmail] = useState('');
  const [docPassword, setDocPassword] = useState('');
  const [docSpecAr, setDocSpecAr] = useState('');
  const [docSpecEn, setDocSpecEn] = useState('');
  const [docPhone, setDocPhone] = useState('');
  const [docSlotMins, setDocSlotMins] = useState(30);

  // Staff form
  const [showNewStaff, setShowNewStaff] = useState(false);
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const [staffPhone, setStaffPhone] = useState('');
  const [staffRole, setStaffRole] = useState<'receptionist' | 'clinic_admin'>('receptionist');

  // Patient form + Approval modal
  const [showNewPatient, setShowNewPatient] = useState(false);
  const [patName, setPatName] = useState('');
  const [patPhone, setPatPhone] = useState('');
  const [patEmail, setPatEmail] = useState('');
  const [patPassword, setPatPassword] = useState('');
  const [patDoctorId, setPatDoctorId] = useState('');
  const [patDob, setPatDob] = useState('');
  const [patAllergies, setPatAllergies] = useState('');
  const [lastInviteToken, setLastInviteToken] = useState<string | null>(null);
  const [approvalDoctors, setApprovalDoctors] = useState<Record<string, string>>({});

  // Appointment form & history
  const [showNewAppt, setShowNewAppt] = useState(false);
  const [apptPatientId, setApptPatientId] = useState('');
  const [apptDoctorId, setApptDoctorId] = useState(user.doctorId || '');
  const [apptDate, setApptDate] = useState(new Date().toISOString().slice(0, 10));
  const [apptStart, setApptStart] = useState('10:00');
  const [apptEnd, setApptEnd] = useState('10:30');
  const [apptType, setApptType] = useState('consultation');
  const [apptNotes, setApptNotes] = useState('');
  const [apptHistory, setApptHistory] = useState<{
    appointmentId: string;
    items: Array<{
      id: string;
      previous_status: string | null;
      new_status: string;
      new_date: string | null;
      new_start_time: string | null;
      change_reason: string | null;
      changed_by_name: string | null;
      created_at: string;
    }>;
  } | null>(null);

  // Clinical Records & Chart state
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [patientRecords, setPatientRecords] = useState<DentalRecordRow[]>([]);
  const [recordRevisions, setRecordRevisions] = useState<
    Array<{ id: string; change_type: string; tooth_number: number | null; changed_by_name: string | null; created_at: string }>
  >([]);
  const [patientChart, setPatientChart] = useState<DentalChartRow[]>([]);
  const [recComplaint, setRecComplaint] = useState('');
  const [recDiagnosis, setRecDiagnosis] = useState('');
  const [recProcedures, setRecProcedures] = useState('');
  const [recMedications, setRecMedications] = useState('');
  const [recAllergies, setRecAllergies] = useState('');
  const [recNotes, setRecNotes] = useState('');
  const [recVisible, setRecVisible] = useState(true);

  // Treatment Plan form
  const [showNewPlan, setShowNewPlan] = useState(false);
  const [txPatientId, setTxPatientId] = useState('');
  const [txTitle, setTxTitle] = useState('');
  const [txDesc, setTxDesc] = useState('');
  const [txEstimatedEgp, setTxEstimatedEgp] = useState('0');
  const [txSessionTitle, setTxSessionTitle] = useState('');
  const [txSessionTooth, setTxSessionTooth] = useState('');

  // Invoices & Payments
  const [showNewInvoice, setShowNewInvoice] = useState(false);
  const [invPatientId, setInvPatientId] = useState('');
  const [invItemDesc, setInvItemDesc] = useState('');
  const [invItemQty, setInvItemQty] = useState(1);
  const [invItemPriceEgp, setInvItemPriceEgp] = useState('0');
  const [invDiscountEgp, setInvDiscountEgp] = useState('0');
  const [invDueDate, setInvDueDate] = useState('');
  const [invIsInstallment, setInvIsInstallment] = useState(false);
  const [invInstallmentCount, setInvInstallmentCount] = useState(2);

  const [payingInvoice, setPayingInvoice] = useState<InvoiceRow | null>(null);
  const [payAmountEgp, setPayAmountEgp] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'bank_transfer'>('cash');
  const [payType, setPayType] = useState<'full' | 'partial' | 'installment'>('full');
  const [payRef, setPayRef] = useState('');
  const [payInstallmentNum, setPayInstallmentNum] = useState('1');

  const [reversingPaymentId, setReversingPaymentId] = useState<string | null>(null);
  const [reversalReason, setReversalReason] = useState('');

  // Settings form
  const [setName, setSetName] = useState('');
  const [setPhone, setSetPhone] = useState('');
  const [setEmail, setSetEmail] = useState('');
  const [setAddress, setSetAddress] = useState('');
  const [setTimezone, setSetTimezone] = useState('Africa/Cairo');

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const [dash, docs, pats, appts, txs, invs] = await Promise.all([
        apiFetch<DashboardData>('/api/clinic/dashboard'),
        apiFetch<{ doctors: DoctorRow[] }>('/api/clinic/doctors'),
        apiFetch<{ patients: PatientRow[] }>('/api/clinic/patients'),
        apiFetch<{ appointments: AppointmentRow[] }>('/api/clinic/appointments'),
        apiFetch<{ treatmentPlans: TreatmentPlanRow[] }>('/api/clinic/treatment-plans'),
        apiFetch<{ invoices: InvoiceRow[] }>('/api/clinic/invoices'),
      ]);

      setDashboard(dash);
      setDoctors(docs.doctors);
      setPatients(pats.patients);
      setAppointments(appts.appointments);
      setTreatmentPlans(txs.treatmentPlans);
      setInvoices(invs.invoices);

      if (dash.clinic) {
        setSetName(dash.clinic.name);
        setSetPhone(dash.clinic.phone || '');
        setSetEmail(dash.clinic.email || '');
        setSetAddress(dash.clinic.address || '');
        setSetTimezone(dash.clinic.timezone || 'Africa/Cairo');
      }

      if (isAdmin) {
        const [stf, aud] = await Promise.all([
          apiFetch<{ staff: StaffRow[] }>('/api/clinic/staff'),
          apiFetch<{ logs: AuditLogRow[] }>('/api/clinic/audit-logs'),
        ]);
        setStaff(stf.staff);
        setAuditLogs(aud.logs);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    } finally {
      setLoading(false);
    }
  }, [isAdmin, locale]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const loadPatientClinical = useCallback(async (patientId: string) => {
    if (!patientId) return;
    try {
      const [recRes, chartRes] = await Promise.all([
        apiFetch<{
          records: DentalRecordRow[];
          revisions: Array<{
            id: string;
            change_type: string;
            tooth_number: number | null;
            changed_by_name: string | null;
            created_at: string;
          }>;
        }>(`/api/clinic/patients/${patientId}/records`),
        apiFetch<{ teeth: DentalChartRow[] }>(`/api/clinic/patients/${patientId}/chart`),
      ]);
      setPatientRecords(recRes.records);
      setRecordRevisions(recRes.revisions);
      setPatientChart(chartRes.teeth);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  }, [locale]);

  useEffect(() => {
    if (selectedPatientId) {
      void loadPatientClinical(selectedPatientId);
    }
  }, [selectedPatientId, loadPatientClinical]);

  const copyLink = async (path: string) => {
    const full = `${window.location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(full);
      setCopiedText(full);
      window.setTimeout(() => setCopiedText(null), 2500);
    } catch {
      setCopiedText(full);
    }
  };

  const approvedPatients = patients.filter((p) => p.approval_status === 'approved');
  const pendingPatients = patients.filter((p) => p.approval_status === 'pending_approval');

  const handleCreateDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiFetch<{ doctorCode: string }>('/api/clinic/doctors', {
        method: 'POST',
        body: JSON.stringify({
          fullName: docName,
          email: docEmail,
          password: docPassword,
          specialtyAr: docSpecAr,
          specialtyEn: docSpecEn || docSpecAr,
          phone: docPhone || undefined,
          slotDurationMinutes: docSlotMins,
        }),
      });
      setShowNewDoctor(false);
      setDocName('');
      setDocEmail('');
      setDocPassword('');
      setDocSpecAr('');
      setDocSpecEn('');
      setDocPhone('');
      setFeedback({
        type: 'ok',
        text:
          locale === 'ar'
            ? `تمت إضافة الطبيب بكود ${res.doctorCode}.`
            : `Doctor created with code ${res.doctorCode}.`,
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/clinic/staff', {
        method: 'POST',
        body: JSON.stringify({
          fullName: staffName,
          email: staffEmail,
          password: staffPassword,
          phone: staffPhone || undefined,
          role: staffRole,
        }),
      });
      setShowNewStaff(false);
      setStaffName('');
      setStaffEmail('');
      setStaffPassword('');
      setStaffPhone('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تمت إضافة الموظف بنجاح.' : 'Staff member added.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleCreatePatient = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setLastInviteToken(null);
    try {
      const res = await apiFetch<{ patientCode: string; invitationToken: string | null }>(
        '/api/clinic/patients',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: patName,
            phone: patPhone,
            email: patEmail || undefined,
            password: patPassword || undefined,
            doctorId: patDoctorId,
            dateOfBirth: patDob || undefined,
            allergiesSummary: patAllergies,
          }),
        },
      );
      setShowNewPatient(false);
      setPatName('');
      setPatPhone('');
      setPatEmail('');
      setPatPassword('');
      setPatAllergies('');
      setLastInviteToken(res.invitationToken);
      setFeedback({
        type: 'ok',
        text:
          locale === 'ar'
            ? `تم إنشاء ملف المريض بكود ${res.patientCode}.`
            : `Patient created with code ${res.patientCode}.`,
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handlePatientDecision = async (patient: PatientRow, decision: 'approve' | 'reject') => {
    setFeedback(null);
    try {
      const chosenDoctorId =
        approvalDoctors[patient.id] || patient.requested_doctor_id || doctors[0]?.id || '';
      await apiFetch(`/api/clinic/patients/${patient.id}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          doctorId: decision === 'approve' ? chosenDoctorId : undefined,
        }),
      });
      setFeedback({
        type: 'ok',
        text:
          decision === 'approve'
            ? locale === 'ar'
              ? 'تم قبول المريض وربطه بالطبيب.'
              : 'Patient approved and assigned.'
            : locale === 'ar'
              ? 'تم رفض طلب المريض.'
              : 'Patient request rejected.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleCreateAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/clinic/appointments', {
        method: 'POST',
        body: JSON.stringify({
          patientId: apptPatientId,
          doctorId: isDoctor && user.doctorId ? user.doctorId : apptDoctorId,
          appointmentDate: apptDate,
          startTime: apptStart,
          endTime: apptEnd,
          visitType: apptType,
          notes: apptNotes,
        }),
      });
      setShowNewAppt(false);
      setApptNotes('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم حجز الموعد بنجاح.' : 'Appointment scheduled.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleUpdateApptStatus = async (
    appointmentId: string,
    status: 'confirmed' | 'completed' | 'cancelled' | 'no_show',
  ) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/clinic/appointments/${appointmentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const viewApptHistory = async (appointmentId: string) => {
    const res = await apiFetch<{
      history: Array<{
        id: string;
        previous_status: string | null;
        new_status: string;
        new_date: string | null;
        new_start_time: string | null;
        change_reason: string | null;
        changed_by_name: string | null;
        created_at: string;
      }>;
    }>(`/api/clinic/appointments/${appointmentId}/history`);
    setApptHistory({ appointmentId, items: res.history });
  };

  const handleCreateRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatientId) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/clinic/patients/${selectedPatientId}/records`, {
        method: 'POST',
        body: JSON.stringify({
          chiefComplaint: recComplaint,
          diagnosis: recDiagnosis,
          proceduresPerformed: recProcedures,
          medications: recMedications,
          allergies: recAllergies,
          doctorNotes: recNotes,
          visibleToPatient: recVisible,
        }),
      });
      setRecComplaint('');
      setRecDiagnosis('');
      setRecProcedures('');
      setRecMedications('');
      setRecAllergies('');
      setRecNotes('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم حفظ السجل الطبي وتوثيق التعديل.' : 'Clinical record saved.',
      });
      await loadPatientClinical(selectedPatientId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleSaveTooth = async (payload: {
    toothNumber: number;
    condition: ToothCondition;
    surface?: string;
    needsTreatment: boolean;
    notes: string;
  }) => {
    if (!selectedPatientId) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/clinic/patients/${selectedPatientId}/chart`, {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
      setFeedback({
        type: 'ok',
        text:
          locale === 'ar'
            ? `تم تحديث السن #${payload.toothNumber}.`
            : `Tooth #${payload.toothNumber} updated.`,
      });
      await loadPatientClinical(selectedPatientId);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/clinic/treatment-plans', {
        method: 'POST',
        body: JSON.stringify({
          patientId: txPatientId,
          title: txTitle,
          description: txDesc,
          estimatedTotalCents: Math.round(Number(txEstimatedEgp || '0') * 100),
          sessions: txSessionTitle
            ? [
                {
                  title: txSessionTitle,
                  toothNumber: txSessionTooth ? Number(txSessionTooth) : null,
                },
              ]
            : [],
        }),
      });
      setShowNewPlan(false);
      setTxTitle('');
      setTxDesc('');
      setTxSessionTitle('');
      setTxSessionTooth('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم إنشاء خطة العلاج.' : 'Treatment plan created.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleSessionStatus = async (
    sessionId: string,
    status: 'scheduled' | 'completed' | 'cancelled',
  ) => {
    await apiFetch(`/api/clinic/treatment-sessions/${sessionId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await loadWorkspace();
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/clinic/invoices', {
        method: 'POST',
        body: JSON.stringify({
          patientId: invPatientId,
          discountCents: Math.round(Number(invDiscountEgp || '0') * 100),
          dueDate: invDueDate || undefined,
          isInstallment: invIsInstallment,
          installmentCount: invInstallmentCount,
          items: [
            {
              description: invItemDesc,
              quantity: invItemQty,
              unitPriceCents: Math.round(Number(invItemPriceEgp || '0') * 100),
            },
          ],
        }),
      });
      setShowNewInvoice(false);
      setInvItemDesc('');
      setInvItemPriceEgp('0');
      setInvDiscountEgp('0');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم إصدار الفاتورة بنجاح.' : 'Invoice issued.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingInvoice) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/clinic/invoices/${payingInvoice.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amountCents: Math.round(Number(payAmountEgp || '0') * 100),
          method: payMethod,
          paymentType: payType,
          referenceNumber: payRef || undefined,
          installmentNumber: payType === 'installment' ? Number(payInstallmentNum || '1') : null,
        }),
      });
      setPayingInvoice(null);
      setPayAmountEgp('');
      setPayRef('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم تسجيل الدفعة وتحديث رصيد الفاتورة.' : 'Payment recorded.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reversingPaymentId) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/clinic/payments/${reversingPaymentId}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reversalReason }),
      });
      setReversingPaymentId(null);
      setReversalReason('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم عكس الدفعة وإعادة احتساب رصيد الفاتورة.' : 'Payment reversed.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/clinic/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          name: setName,
          phone: setPhone,
          email: setEmail,
          address: setAddress,
          timezone: setTimezone,
        }),
      });
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم حفظ إعدادات العيادة.' : 'Clinic settings updated.',
      });
      await loadWorkspace();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const navItems: Array<{ id: ClinicTab; label: string; icon: React.ReactNode; show: boolean }> = [
    { id: 'overview', label: t.navOverview, icon: <LayoutDashboard className="w-4 h-4" />, show: true },
    { id: 'doctors', label: t.navDoctors, icon: <Stethoscope className="w-4 h-4" />, show: true },
    { id: 'staff', label: t.navStaff, icon: <UserCheck className="w-4 h-4" />, show: isAdmin },
    { id: 'patients', label: t.navPatients, icon: <Users className="w-4 h-4" />, show: true },
    { id: 'appointments', label: t.navAppointments, icon: <Calendar className="w-4 h-4" />, show: true },
    { id: 'records', label: t.navRecords, icon: <FileText className="w-4 h-4" />, show: true },
    { id: 'plans', label: t.navPlansTx, icon: <Stethoscope className="w-4 h-4" />, show: true },
    { id: 'billing', label: t.navBilling, icon: <CreditCard className="w-4 h-4" />, show: true },
    { id: 'settings', label: t.navSettings, icon: <Settings className="w-4 h-4" />, show: isAdmin },
    { id: 'audit', label: t.navAudit, icon: <ClipboardList className="w-4 h-4" />, show: isAdmin },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 flex flex-col lg:flex-row gap-6">
      <aside className="lg:w-64 shrink-0">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-3 space-y-1">
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 mb-2">
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
              {dashboard?.clinic?.name || user.clinicName}
            </div>
            <div className="text-[11px] font-mono text-teal-600 dark:text-teal-400">
              {dashboard?.clinic?.slug || user.clinicSlug} • {user.role}
            </div>
          </div>

          {navItems
            .filter((n) => n.show)
            .map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center justify-between rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'bg-teal-600 text-white'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.id === 'patients' && pendingPatients.length > 0 && (
                  <span className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950 tabular-nums">
                    {pendingPatients.length}
                  </span>
                )}
              </button>
            ))}
        </div>
      </aside>

      <main className="flex-1 min-w-0 space-y-5">
        {feedback && (
          <div
            className={`rounded-lg border px-4 py-3 text-xs font-medium ${
              feedback.type === 'ok'
                ? 'border-teal-500/40 bg-teal-500/10 text-teal-700 dark:text-teal-300'
                : 'border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {copiedText && (
          <div className="rounded-lg border border-teal-500/40 bg-teal-500/10 px-4 py-2 text-xs text-teal-700 dark:text-teal-300 font-mono">
            {locale === 'ar' ? 'تم نسخ الرابط:' : 'Copied link:'} {copiedText}
          </div>
        )}

        {/* OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {dashboard?.clinic?.name || t.navOverview}
                </h1>
                {dashboard?.clinic?.slug && (
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                    <span>{locale === 'ar' ? 'رابط تسجيل المرضى العام:' : 'Public Clinic Link:'}</span>
                    <button
                      type="button"
                      onClick={() => void copyLink(`/clinic/${dashboard.clinic!.slug}`)}
                      className="inline-flex items-center gap-1 font-mono text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                    >
                      <span>/clinic/{dashboard.clinic.slug}</span>
                      <Copy className="w-3 h-3" />
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void loadWorkspace()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{t.refresh}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                { label: locale === 'ar' ? 'الأطباء النشطون' : 'Active Doctors', val: dashboard?.metrics.activeDoctors ?? 0 },
                { label: locale === 'ar' ? 'المرضى المعتمدون' : 'Approved Patients', val: dashboard?.metrics.approvedPatients ?? 0 },
                { label: locale === 'ar' ? 'طلبات قيد المراجعة' : 'Pending Approvals', val: dashboard?.metrics.pendingApprovals ?? 0 },
                { label: locale === 'ar' ? 'مواعيد اليوم' : "Today's Appointments", val: dashboard?.metrics.todayAppointments ?? 0 },
                { label: locale === 'ar' ? 'خطط العلاج النشطة' : 'Active Tx Plans', val: dashboard?.metrics.activeTreatmentPlans ?? 0 },
                { label: locale === 'ar' ? 'المحصل المالي' : 'Collected Revenue', val: formatMoneyCents(dashboard?.metrics.collectedCents ?? 0) },
                { label: locale === 'ar' ? 'المتبقي للتحصيل' : 'Outstanding Balance', val: formatMoneyCents(dashboard?.metrics.outstandingCents ?? 0) },
                { label: locale === 'ar' ? 'فواتير متأخرة' : 'Overdue Invoices', val: dashboard?.metrics.overdueInvoicesCount ?? 0 },
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4"
                >
                  <div className="text-xs text-slate-500 dark:text-slate-400">{m.label}</div>
                  <div className="mt-2 text-xl font-bold tabular-nums text-slate-900 dark:text-white">
                    {m.val}
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 flex items-start gap-3 text-xs">
              <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {t.storageWarningTitle}
                </div>
                <p className="mt-1 text-slate-600 dark:text-slate-300 leading-relaxed">
                  {t.storageWarningBody}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* DOCTORS */}
        {tab === 'doctors' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navDoctors}</h2>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowNewDoctor((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{locale === 'ar' ? 'إضافة طبيب' : 'Add Doctor'}</span>
                </button>
              )}
            </div>

            {showNewDoctor && isAdmin && (
              <form
                onSubmit={(e) => void handleCreateDoctor(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{t.fullName}</label>
                  <input
                    required
                    value={docName}
                    onChange={(e) => setDocName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{t.email}</label>
                  <input
                    type="email"
                    required
                    value={docEmail}
                    onChange={(e) => setDocEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{t.password}</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={docPassword}
                    onChange={(e) => setDocPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'التخصص (عربي)' : 'Specialty (Arabic)'}
                  </label>
                  <input
                    required
                    value={docSpecAr}
                    onChange={(e) => setDocSpecAr(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'التخصص (إنجليزي)' : 'Specialty (English)'}
                  </label>
                  <input
                    value={docSpecEn}
                    onChange={(e) => setDocSpecEn(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'مدة الكشف (دقيقة)' : 'Slot Duration (min)'}
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={180}
                    value={docSlotMins}
                    onChange={(e) => setDocSlotMins(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewDoctor(false)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                  >
                    {t.create}
                  </button>
                </div>
              </form>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {doctors.length === 0 ? (
                <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                  {t.emptyStateDefault}
                </div>
              ) : (
                doctors.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {d.full_name}
                      </div>
                      <span className="font-mono text-teal-600 dark:text-teal-400">{d.doctor_code}</span>
                    </div>
                    <div className="text-slate-500">
                      {locale === 'ar' ? d.specialty_ar : d.specialty_en} • {d.slot_duration_minutes}{' '}
                      {locale === 'ar' ? 'دقيقة' : 'min'}
                    </div>
                    {dashboard?.clinic?.slug && (
                      <button
                        type="button"
                        onClick={() =>
                          void copyLink(`/clinic/${dashboard.clinic!.slug}/doctor/${d.doctor_code}`)
                        }
                        className="inline-flex items-center gap-1.5 text-[11px] font-mono text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                      >
                        <Copy className="w-3 h-3" />
                        <span>/clinic/{dashboard.clinic.slug}/doctor/{d.doctor_code}</span>
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* STAFF */}
        {tab === 'staff' && isAdmin && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navStaff}</h2>
              <button
                type="button"
                onClick={() => setShowNewStaff((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{locale === 'ar' ? 'إضافة موظف' : 'Add Staff'}</span>
              </button>
            </div>

            {showNewStaff && (
              <form
                onSubmit={(e) => void handleCreateStaff(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{t.fullName}</label>
                  <input
                    required
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{t.email}</label>
                  <input
                    type="email"
                    required
                    value={staffEmail}
                    onChange={(e) => setStaffEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{t.password}</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الدور الوظيفي' : 'Role'}
                  </label>
                  <select
                    value={staffRole}
                    onChange={(e) => setStaffRole(e.target.value as 'receptionist' | 'clinic_admin')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="receptionist">{locale === 'ar' ? 'استقبال' : 'Receptionist'}</option>
                    <option value="clinic_admin">{locale === 'ar' ? 'مدير عيادة' : 'Clinic Admin'}</option>
                  </select>
                </div>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewStaff(false)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                  >
                    {t.create}
                  </button>
                </div>
              </form>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="p-3 text-start">{t.fullName}</th>
                    <th className="p-3 text-start">{t.email}</th>
                    <th className="p-3 text-start">{locale === 'ar' ? 'الدور' : 'Role'}</th>
                    <th className="p-3 text-start">{t.status}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {staff.map((st) => (
                    <tr key={st.id}>
                      <td className="p-3 font-medium">{st.full_name}</td>
                      <td className="p-3">{st.email}</td>
                      <td className="p-3 font-mono">{st.role_code}</td>
                      <td className="p-3">{st.role_active === 1 ? t.active : t.inactive}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* PATIENTS & APPROVAL QUEUE */}
        {tab === 'patients' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navPatients}</h2>
              {canBillingWrite && (
                <button
                  type="button"
                  onClick={() => setShowNewPatient((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{locale === 'ar' ? 'تسجيل مريض من العيادة' : 'New Staff Patient'}</span>
                </button>
              )}
            </div>

            {lastInviteToken && (
              <div className="rounded-xl border border-teal-500/40 bg-teal-500/10 p-4 text-xs flex flex-wrap items-center justify-between gap-3">
                <div>
                  <span className="font-semibold">
                    {locale === 'ar' ? 'رابط تفعيل حساب المريض:' : 'Patient Invite Link:'}
                  </span>{' '}
                  <span className="font-mono">/invite/{lastInviteToken}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void copyLink(`/invite/${lastInviteToken}`)}
                  className="inline-flex items-center gap-1 rounded bg-teal-600 px-3 py-1 text-white cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>{locale === 'ar' ? 'نسخ' : 'Copy'}</span>
                </button>
              </div>
            )}

            {showNewPatient && canBillingWrite && (
              <form
                onSubmit={(e) => void handleCreatePatient(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{t.fullName}</label>
                  <input
                    required
                    value={patName}
                    onChange={(e) => setPatName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{t.phone}</label>
                  <input
                    required
                    value={patPhone}
                    onChange={(e) => setPatPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'البريد الإلكتروني (اختياري لبوابة المريض)' : 'Email (optional for portal)'}
                  </label>
                  <input
                    type="email"
                    value={patEmail}
                    onChange={(e) => setPatEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'كلمة مرور الحساب (أو اتركه لرابط دعوة)' : 'Portal Password (optional)'}
                  </label>
                  <input
                    type="password"
                    minLength={8}
                    value={patPassword}
                    onChange={(e) => setPatPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الطبيب المتابع' : 'Assigned Doctor'}
                  </label>
                  <select
                    required
                    value={patDoctorId}
                    onChange={(e) => setPatDoctorId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="">{locale === 'ar' ? 'اختر الطبيب...' : 'Select doctor...'}</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.full_name} ({d.doctor_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'تاريخ الميلاد' : 'Date of Birth'}
                  </label>
                  <input
                    type="date"
                    value={patDob}
                    onChange={(e) => setPatDob(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الحساسية الطبية' : 'Allergies Summary'}
                  </label>
                  <input
                    value={patAllergies}
                    onChange={(e) => setPatAllergies(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewPatient(false)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                  >
                    {t.create}
                  </button>
                </div>
              </form>
            )}

            {canBillingWrite && pendingPatients.length > 0 && (
              <div className="rounded-xl border border-amber-500/40 bg-white dark:bg-[#111a2e] p-4 space-y-3">
                <h3 className="text-sm font-bold text-amber-600 dark:text-amber-400">
                  {locale === 'ar' ? 'طلبات التسجيل بانتظار الموافقة' : 'Pending Approval Requests'}
                </h3>
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {pendingPatients.map((p) => (
                    <div key={p.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-slate-100">{p.full_name}</div>
                        <div className="text-slate-500">
                          {p.phone} • {p.email || '—'} • {p.registration_source}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={approvalDoctors[p.id] || p.requested_doctor_id || doctors[0]?.id || ''}
                          onChange={(e) =>
                            setApprovalDoctors((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-2.5 py-1.5 text-xs"
                        >
                          {doctors.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.full_name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => void handlePatientDecision(p, 'approve')}
                          className="inline-flex items-center gap-1 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{locale === 'ar' ? 'موافقة' : 'Approve'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handlePatientDecision(p, 'reject')}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{locale === 'ar' ? 'رفض' : 'Reject'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="p-3 text-start">{locale === 'ar' ? 'الكود' : 'Code'}</th>
                    <th className="p-3 text-start">{t.fullName}</th>
                    <th className="p-3 text-start">{t.phone}</th>
                    <th className="p-3 text-start">{locale === 'ar' ? 'الطبيب المتابع' : 'Doctor'}</th>
                    <th className="p-3 text-start">{t.status}</th>
                    <th className="p-3 text-start">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {patients.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="p-6 text-center text-slate-500">
                        {t.emptyStateDefault}
                      </td>
                    </tr>
                  ) : (
                    patients.map((p) => (
                      <tr key={p.id}>
                        <td className="p-3 font-mono text-teal-600 dark:text-teal-400">
                          {p.patient_code || '—'}
                        </td>
                        <td className="p-3 font-medium">{p.full_name}</td>
                        <td className="p-3 tabular-nums">{p.phone}</td>
                        <td className="p-3">{p.doctor_name || '—'}</td>
                        <td className="p-3">{p.approval_status}</td>
                        <td className="p-3">
                          {p.approval_status === 'approved' && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedPatientId(p.id);
                                setTab('records');
                              }}
                              className="text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {locale === 'ar' ? 'الملف ومخطط الأسنان' : 'Chart & Records'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* APPOINTMENTS */}
        {tab === 'appointments' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navAppointments}</h2>
              <button
                type="button"
                onClick={() => setShowNewAppt((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{locale === 'ar' ? 'حجز موعد' : 'Book Appointment'}</span>
              </button>
            </div>

            {showNewAppt && (
              <form
                onSubmit={(e) => void handleCreateAppointment(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-3 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'المريض' : 'Patient'}</label>
                  <select
                    required
                    value={apptPatientId}
                    onChange={(e) => {
                      const pid = e.target.value;
                      setApptPatientId(pid);
                      const pat = approvedPatients.find((p) => p.id === pid);
                      if (pat?.doctor_id) setApptDoctorId(pat.doctor_id);
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="">{locale === 'ar' ? 'اختر المريض...' : 'Select patient...'}</option>
                    {approvedPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.patient_code})
                      </option>
                    ))}
                  </select>
                </div>
                {!isDoctor && (
                  <div>
                    <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'الطبيب' : 'Doctor'}</label>
                    <select
                      required
                      value={apptDoctorId}
                      onChange={(e) => setApptDoctorId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    >
                      <option value="">{locale === 'ar' ? 'اختر الطبيب...' : 'Select doctor...'}</option>
                      {doctors.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.full_name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'التاريخ' : 'Date'}</label>
                  <input
                    type="date"
                    required
                    value={apptDate}
                    onChange={(e) => setApptDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'من' : 'Start Time'}</label>
                  <input
                    type="time"
                    required
                    value={apptStart}
                    onChange={(e) => setApptStart(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'إلى' : 'End Time'}</label>
                  <input
                    type="time"
                    required
                    value={apptEnd}
                    onChange={(e) => setApptEnd(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'نوع الزيارة' : 'Visit Type'}</label>
                  <input
                    value={apptType}
                    onChange={(e) => setApptType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-3 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewAppt(false)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                  >
                    {t.save}
                  </button>
                </div>
              </form>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <tr>
                    <th className="p-3 text-start">{locale === 'ar' ? 'التاريخ والوقت' : 'Date & Time'}</th>
                    <th className="p-3 text-start">{locale === 'ar' ? 'المريض' : 'Patient'}</th>
                    <th className="p-3 text-start">{locale === 'ar' ? 'الطبيب' : 'Doctor'}</th>
                    <th className="p-3 text-start">{t.status}</th>
                    <th className="p-3 text-start">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {appointments.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-500">
                        {t.emptyStateDefault}
                      </td>
                    </tr>
                  ) : (
                    appointments.map((a) => (
                      <tr key={a.id}>
                        <td className="p-3 tabular-nums">
                          {a.appointment_date} • {a.start_time}–{a.end_time}
                        </td>
                        <td className="p-3">
                          {a.patient_name} <span className="font-mono text-slate-400">{a.patient_code}</span>
                        </td>
                        <td className="p-3">{a.doctor_name}</td>
                        <td className="p-3 font-medium">{a.status}</td>
                        <td className="p-3">
                          <div className="flex flex-wrap gap-1.5">
                            {a.status === 'scheduled' && (
                              <button
                                type="button"
                                onClick={() => void handleUpdateApptStatus(a.id, 'confirmed')}
                                className="rounded bg-teal-600/15 px-2 py-1 text-[11px] text-teal-600 dark:text-teal-400 cursor-pointer"
                              >
                                {locale === 'ar' ? 'تأكيد' : 'Confirm'}
                              </button>
                            )}
                            {(a.status === 'scheduled' || a.status === 'confirmed') && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateApptStatus(a.id, 'completed')}
                                  className="rounded bg-emerald-600/15 px-2 py-1 text-[11px] text-emerald-600 dark:text-emerald-400 cursor-pointer"
                                >
                                  {locale === 'ar' ? 'مكتمل' : 'Complete'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateApptStatus(a.id, 'cancelled')}
                                  className="rounded bg-rose-600/15 px-2 py-1 text-[11px] text-rose-600 dark:text-rose-400 cursor-pointer"
                                >
                                  {locale === 'ar' ? 'إلغاء' : 'Cancel'}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => void viewApptHistory(a.id)}
                              className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] cursor-pointer"
                            >
                              <History className="w-3 h-3" />
                              <span>{locale === 'ar' ? 'السجل' : 'History'}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {apptHistory && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold">{locale === 'ar' ? 'تاريخ تغييرات الموعد' : 'Appointment History'}</span>
                  <button type="button" onClick={() => setApptHistory(null)} className="text-slate-500 cursor-pointer">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {apptHistory.items.map((h) => (
                  <div key={h.id} className="flex justify-between border-t border-slate-200 dark:border-slate-800 pt-2">
                    <span>
                      {h.previous_status || '—'} → <strong>{h.new_status}</strong> ({h.new_date} {h.new_start_time})
                    </span>
                    <span className="tabular-nums text-slate-500">
                      {h.changed_by_name} • {h.created_at.slice(0, 16)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* MEDICAL RECORDS & FDI DENTAL CHART */}
        {tab === 'records' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navRecords}</h2>
              <select
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] px-3 py-2 text-xs"
              >
                <option value="">{locale === 'ar' ? 'اختر مريضًا لعرض الملف...' : 'Select patient...'}</option>
                {approvedPatients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name} ({p.patient_code})
                  </option>
                ))}
              </select>
            </div>

            {!selectedPatientId ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-8 text-center text-xs text-slate-500">
                {locale === 'ar'
                  ? 'اختر مريضًا من القائمة لعرض مخطط الأسنان والسجل الطبي.'
                  : 'Select an approved patient to inspect dental chart and records.'}
              </div>
            ) : (
              <>
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5">
                  <h3 className="text-sm font-bold mb-4 text-slate-900 dark:text-slate-100">
                    {locale === 'ar'
                      ? 'مخطط الأسنان FDI (32 سنًا)'
                      : 'Interactive FDI Tooth Chart (32 Teeth)'}
                  </h3>
                  <DentalChart
                    teeth={patientChart}
                    locale={locale}
                    editable={canClinicalWrite}
                    onSaveTooth={handleSaveTooth}
                  />
                </div>

                {canClinicalWrite && (
                  <form
                    onSubmit={(e) => void handleCreateRecord(e)}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
                  >
                    <h3 className="md:col-span-2 text-sm font-bold text-slate-900 dark:text-slate-100">
                      {locale === 'ar' ? 'إضافة زيارة / تشخيص طبي جديد' : 'Add Clinical Dental Record'}
                    </h3>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'الشكوى الرئيسية' : 'Chief Complaint'}
                      </label>
                      <input
                        value={recComplaint}
                        onChange={(e) => setRecComplaint(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'التشخيص' : 'Diagnosis'}
                      </label>
                      <input
                        required
                        value={recDiagnosis}
                        onChange={(e) => setRecDiagnosis(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'الإجراءات المنفذة' : 'Procedures Performed'}
                      </label>
                      <input
                        value={recProcedures}
                        onChange={(e) => setRecProcedures(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'الأدوية الموصوفة' : 'Medications'}
                      </label>
                      <input
                        value={recMedications}
                        onChange={(e) => setRecMedications(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'الحساسية' : 'Allergies'}
                      </label>
                      <input
                        value={recAllergies}
                        onChange={(e) => setRecAllergies(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">
                        {locale === 'ar' ? 'ملاحظات الطبيب' : 'Doctor Notes'}
                      </label>
                      <input
                        value={recNotes}
                        onChange={(e) => setRecNotes(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      />
                    </div>
                    <div className="md:col-span-2 flex items-center justify-between">
                      <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          checked={recVisible}
                          onChange={(e) => setRecVisible(e.target.checked)}
                        />
                        <span>{locale === 'ar' ? 'إظهار هذا السجل في بوابة المريض' : 'Visible in Patient Portal'}</span>
                      </label>
                      <button
                        type="submit"
                        className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                      >
                        {t.save}
                      </button>
                    </div>
                  </form>
                )}

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4 space-y-3 text-xs">
                    <h3 className="font-bold text-sm">{locale === 'ar' ? 'الزيارات السابقة' : 'Clinical Visits'}</h3>
                    {patientRecords.length === 0 ? (
                      <div className="text-slate-500">{t.emptyStateDefault}</div>
                    ) : (
                      patientRecords.map((r) => (
                        <div key={r.id} className="border-t border-slate-200 dark:border-slate-800 pt-2 space-y-1">
                          <div className="flex justify-between font-semibold">
                            <span>{r.diagnosis || r.chief_complaint}</span>
                            <span className="tabular-nums text-slate-500">{r.visit_date}</span>
                          </div>
                          <div className="text-slate-500">{r.procedures_performed}</div>
                        </div>
                      ))
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4 space-y-3 text-xs">
                    <h3 className="font-bold text-sm">{locale === 'ar' ? 'سجل التعديلات السريرية' : 'Revision Audit'}</h3>
                    {recordRevisions.length === 0 ? (
                      <div className="text-slate-500">{t.emptyStateDefault}</div>
                    ) : (
                      recordRevisions.map((rev) => (
                        <div key={rev.id} className="border-t border-slate-200 dark:border-slate-800 pt-2 flex justify-between">
                          <span>
                            {rev.change_type} {rev.tooth_number ? `#${rev.tooth_number}` : ''} • {rev.changed_by_name}
                          </span>
                          <span className="tabular-nums text-slate-500">{rev.created_at.slice(0, 16)}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* TREATMENT PLANS */}
        {tab === 'plans' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navPlansTx}</h2>
              {canClinicalWrite && (
                <button
                  type="button"
                  onClick={() => setShowNewPlan((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{locale === 'ar' ? 'خطة علاج جديدة' : 'New Treatment Plan'}</span>
                </button>
              )}
            </div>

            {showNewPlan && canClinicalWrite && (
              <form
                onSubmit={(e) => void handleCreatePlan(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'المريض' : 'Patient'}</label>
                  <select
                    required
                    value={txPatientId}
                    onChange={(e) => setTxPatientId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="">{locale === 'ar' ? 'اختر المريض...' : 'Select patient...'}</option>
                    {approvedPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'عنوان الخطة' : 'Plan Title'}</label>
                  <input
                    required
                    value={txTitle}
                    onChange={(e) => setTxTitle(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'التكلفة التقديرية (EGP)' : 'Estimated Cost (EGP)'}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={txEstimatedEgp}
                    onChange={(e) => setTxEstimatedEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'الجلسة الأولى (اختياري)' : 'First Session (optional)'}</label>
                  <input
                    value={txSessionTitle}
                    onChange={(e) => setTxSessionTitle(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'رقم السن (FDI)' : 'Tooth # (FDI)'}</label>
                  <input
                    type="number"
                    value={txSessionTooth}
                    onChange={(e) => setTxSessionTooth(e.target.value)}
                    placeholder="16"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'وصف الخطة' : 'Description'}</label>
                  <input
                    value={txDesc}
                    onChange={(e) => setTxDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNewPlan(false)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                  >
                    {t.create}
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-4">
              {treatmentPlans.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                  {t.emptyStateDefault}
                </div>
              ) : (
                treatmentPlans.map((tp) => (
                  <div
                    key={tp.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-slate-900 dark:text-slate-100">{tp.title}</div>
                        <div className="text-slate-500">
                          {tp.patient_name} • {tp.doctor_name}
                        </div>
                      </div>
                      <div className="font-semibold tabular-nums text-teal-600 dark:text-teal-400">
                        {tp.status} • {formatMoneyCents(tp.estimated_total_cents, tp.currency)}
                      </div>
                    </div>
                    {tp.sessions.length > 0 && (
                      <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
                        {tp.sessions.map((s) => (
                          <div key={s.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                            <span>
                              #{s.session_number} {s.title} {s.tooth_number ? `(#${s.tooth_number})` : ''} —{' '}
                              <strong>{s.status}</strong>
                            </span>
                            {canClinicalWrite && s.status !== 'completed' && (
                              <button
                                type="button"
                                onClick={() => void handleSessionStatus(s.id, 'completed')}
                                className="rounded bg-teal-600/15 px-2.5 py-1 text-[11px] font-medium text-teal-600 dark:text-teal-400 cursor-pointer"
                              >
                                {locale === 'ar' ? 'إتمام الجلسة' : 'Mark Completed'}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* INVOICES & MANUAL PAYMENTS */}
        {tab === 'billing' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navBilling}</h2>
              {canBillingWrite && (
                <button
                  type="button"
                  onClick={() => setShowNewInvoice((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>{locale === 'ar' ? 'إصدار فاتورة' : 'Create Invoice'}</span>
                </button>
              )}
            </div>

            {showNewInvoice && canBillingWrite && (
              <form
                onSubmit={(e) => void handleCreateInvoice(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-3 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'المريض' : 'Patient'}</label>
                  <select
                    required
                    value={invPatientId}
                    onChange={(e) => setInvPatientId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="">{locale === 'ar' ? 'اختر المريض...' : 'Select patient...'}</option>
                    {approvedPatients.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.patient_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'البند / الخدمة' : 'Service Item'}</label>
                  <input
                    required
                    value={invItemDesc}
                    onChange={(e) => setInvItemDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'السعر (EGP)' : 'Unit Price (EGP)'}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    required
                    value={invItemPriceEgp}
                    onChange={(e) => setInvItemPriceEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'الكمية' : 'Qty'}</label>
                  <input
                    type="number"
                    min={1}
                    value={invItemQty}
                    onChange={(e) => setInvItemQty(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'الخصم (EGP)' : 'Discount (EGP)'}</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={invDiscountEgp}
                    onChange={(e) => setInvDiscountEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'تاريخ الاستحقاق' : 'Due Date'}</label>
                  <input
                    type="date"
                    value={invDueDate}
                    onChange={(e) => setInvDueDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 text-xs">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={invIsInstallment}
                        onChange={(e) => setInvIsInstallment(e.target.checked)}
                      />
                      <span>{locale === 'ar' ? 'نظام تقسيط' : 'Installment Plan'}</span>
                    </label>
                    {invIsInstallment && (
                      <input
                        type="number"
                        min={2}
                        max={48}
                        value={invInstallmentCount}
                        onChange={(e) => setInvInstallmentCount(Number(e.target.value))}
                        className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-2 py-1 tabular-nums"
                      />
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNewInvoice(false)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                    >
                      {t.cancel}
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                    >
                      {t.create}
                    </button>
                  </div>
                </div>
              </form>
            )}

            <div className="space-y-4">
              {invoices.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                  {t.emptyStateDefault}
                </div>
              ) : (
                invoices.map((inv) => (
                  <div
                    key={inv.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 space-y-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                      <div>
                        <span className="font-mono font-bold text-teal-600 dark:text-teal-400">
                          {inv.invoice_number}
                        </span>
                        <span className="ms-2 font-semibold">{inv.patient_name}</span>
                        <span className="ms-2 text-slate-500">({inv.status})</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 tabular-nums">
                        <span>
                          {locale === 'ar' ? 'الإجمالي:' : 'Total:'} {formatMoneyCents(inv.total_cents, inv.currency)}
                        </span>
                        <span>
                          {locale === 'ar' ? 'المدفوع:' : 'Paid:'} {formatMoneyCents(inv.paid_cents, inv.currency)}
                        </span>
                        <span className="font-bold text-amber-500">
                          {locale === 'ar' ? 'المتبقي:' : 'Remaining:'}{' '}
                          {formatMoneyCents(inv.remaining_cents, inv.currency)}
                        </span>
                        {canBillingWrite && inv.remaining_cents > 0 && inv.status !== 'void' && (
                          <button
                            type="button"
                            onClick={() => {
                              setPayingInvoice(inv);
                              setPayAmountEgp((inv.remaining_cents / 100).toFixed(2));
                              setPayType(inv.is_installment ? 'installment' : 'full');
                            }}
                            className="rounded-lg bg-teal-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-500 cursor-pointer"
                          >
                            {locale === 'ar' ? 'تسجيل دفعة' : 'Record Payment'}
                          </button>
                        )}
                      </div>
                    </div>

                    {inv.payments && inv.payments.length > 0 && (
                      <div className="space-y-1.5">
                        {inv.payments.map((p) => (
                          <div
                            key={p.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 dark:bg-[#0b1220]/70 px-3 py-2"
                          >
                            <div className="tabular-nums">
                              <span className="font-medium">{p.method === 'cash' ? (locale === 'ar' ? 'نقدي' : 'Cash') : (locale === 'ar' ? 'تحويل بنكي' : 'Bank Transfer')}</span>{' '}
                              • {p.payment_type} •{' '}
                              <strong>{formatMoneyCents(p.amount_cents, inv.currency)}</strong>
                              {p.reference_number ? ` • Ref: ${p.reference_number}` : ''}
                              {p.status === 'reversed' && (
                                <span className="ms-2 text-rose-500 font-semibold">
                                  [REVERSED: {p.reversal_reason}]
                                </span>
                              )}
                            </div>
                            {isAdmin && p.status === 'posted' && (
                              <button
                                type="button"
                                onClick={() => setReversingPaymentId(p.id)}
                                className="inline-flex items-center gap-1 text-rose-500 hover:underline cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>{locale === 'ar' ? 'عكس الدفعة' : 'Reverse'}</span>
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            {payingInvoice && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                <form
                  onSubmit={(e) => void handleRecordPayment(e)}
                  className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-4 shadow-2xl"
                >
                  <h3 className="text-base font-bold">
                    {locale === 'ar' ? 'تسجيل دفعة يدوية:' : 'Record Manual Payment:'}{' '}
                    <span className="font-mono text-teal-500">{payingInvoice.invoice_number}</span>
                  </h3>
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {locale === 'ar' ? 'المبلغ (EGP)' : 'Amount (EGP)'}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={payAmountEgp}
                      onChange={(e) => setPayAmountEgp(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'الوسيلة' : 'Method'}</label>
                      <select
                        value={payMethod}
                        onChange={(e) => setPayMethod(e.target.value as 'cash' | 'bank_transfer')}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      >
                        <option value="cash">{locale === 'ar' ? 'نقدي (Cash)' : 'Cash'}</option>
                        <option value="bank_transfer">{locale === 'ar' ? 'تحويل بنكي' : 'Bank Transfer'}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'نوع الدفعة' : 'Type'}</label>
                      <select
                        value={payType}
                        onChange={(e) => setPayType(e.target.value as 'full' | 'partial' | 'installment')}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                      >
                        <option value="full">{locale === 'ar' ? 'سداد كامل' : 'Full'}</option>
                        <option value="partial">{locale === 'ar' ? 'دفعة جزئية' : 'Partial'}</option>
                        <option value="installment">{locale === 'ar' ? 'قسط' : 'Installment'}</option>
                      </select>
                    </div>
                  </div>
                  {payType === 'installment' && (
                    <div>
                      <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'رقم القسط' : 'Installment #'}</label>
                      <input
                        type="number"
                        min={1}
                        value={payInstallmentNum}
                        onChange={(e) => setPayInstallmentNum(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'رقم المرجع (للتحويل البنكي)' : 'Reference Number'}</label>
                    <input
                      value={payRef}
                      onChange={(e) => setPayRef(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setPayingInvoice(null)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                    >
                      {t.cancel}
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                    >
                      {t.save}
                    </button>
                  </div>
                </form>
              </div>
            )}

            {reversingPaymentId && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                <form
                  onSubmit={(e) => void handleReversePayment(e)}
                  className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-4 shadow-2xl"
                >
                  <h3 className="text-base font-bold text-rose-500">
                    {locale === 'ar' ? 'تأكيد عكس الدفعة المالية' : 'Authorize Payment Reversal'}
                  </h3>
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {locale === 'ar' ? 'سبب العكس الإلزامي (4 أحرف+)' : 'Mandatory Reversal Reason'}
                    </label>
                    <input
                      required
                      minLength={4}
                      value={reversalReason}
                      onChange={(e) => setReversalReason(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setReversingPaymentId(null)}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-medium cursor-pointer"
                    >
                      {t.cancel}
                    </button>
                    <button
                      type="submit"
                      className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                    >
                      {locale === 'ar' ? 'تأكيد العكس' : 'Reverse Payment'}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}

        {/* SETTINGS */}
        {tab === 'settings' && isAdmin && (
          <form
            onSubmit={(e) => void handleSaveSettings(e)}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-4 max-w-2xl"
          >
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navSettings}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'اسم العيادة' : 'Clinic Name'}</label>
                <input
                  required
                  value={setName}
                  onChange={(e) => setSetName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.phone}</label>
                <input
                  value={setPhone}
                  onChange={(e) => setSetPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{t.email}</label>
                <input
                  type="email"
                  value={setEmail}
                  onChange={(e) => setSetEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'المنطقة الزمنية' : 'Timezone'}</label>
                <input
                  value={setTimezone}
                  onChange={(e) => setSetTimezone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1">{locale === 'ar' ? 'العنوان' : 'Address'}</label>
                <input
                  value={setAddress}
                  onChange={(e) => setSetAddress(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="rounded-lg bg-teal-600 px-5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
            >
              {t.save}
            </button>
          </form>
        )}

        {/* AUDIT LOGS */}
        {tab === 'audit' && isAdmin && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="p-3 text-start">{locale === 'ar' ? 'العملية' : 'Action'}</th>
                  <th className="p-3 text-start">{locale === 'ar' ? 'المنفذ' : 'Actor'}</th>
                  <th className="p-3 text-start">{locale === 'ar' ? 'الكيان' : 'Entity'}</th>
                  <th className="p-3 text-start">{locale === 'ar' ? 'التوقيت' : 'Time'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {auditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-6 text-center text-slate-500">
                      {t.emptyStateDefault}
                    </td>
                  </tr>
                ) : (
                  auditLogs.map((lg) => (
                    <tr key={lg.id}>
                      <td className="p-3 font-mono text-teal-600 dark:text-teal-400">{lg.action}</td>
                      <td className="p-3">{lg.actor_name || 'System'} ({lg.actor_role})</td>
                      <td className="p-3 font-mono">{lg.entity_type}</td>
                      <td className="p-3 tabular-nums text-slate-500">{lg.created_at.slice(0, 19).replace('T', ' ')}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
};
