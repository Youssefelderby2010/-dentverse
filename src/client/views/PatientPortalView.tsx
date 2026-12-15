import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  Clock,
  CreditCard,
  FileText,
  LayoutDashboard,
  RefreshCw,
  ShieldAlert,
  Stethoscope,
  XCircle,
} from 'lucide-react';
import type {
  AppointmentRow,
  AuthUserContext,
  DentalChartRow,
  DentalRecordRow,
  InvoiceRow,
  Locale,
  PaymentRow,
  TreatmentPlanRow,
} from '../../shared/types.ts';
import { DentalChart } from '../components/DentalChart.tsx';
import { ApiClientError, apiFetch, formatMoneyCents } from '../lib/api.ts';
import { getDict } from '../lib/i18n.ts';

type PortalTab = 'overview' | 'appointments' | 'records' | 'plans' | 'billing';

interface PortalPayload {
  clinic: {
    id: string;
    slug: string;
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
  } | null;
  patient: {
    id: string;
    full_name: string;
    phone: string;
    email: string | null;
    approval_status: 'pending_approval' | 'approved' | 'rejected';
    rejection_reason: string | null;
    patient_code: string | null;
    doctor_name: string | null;
    doctor_code: string | null;
    doctor_specialty_ar: string | null;
    doctor_specialty_en: string | null;
    doctor_schedule_json: string | null;
  };
  approved: boolean;
  appointments: AppointmentRow[];
  dentalRecords: DentalRecordRow[];
  dentalChart: DentalChartRow[];
  treatmentPlans: TreatmentPlanRow[];
  invoices: InvoiceRow[];
  payments: PaymentRow[];
}

export const PatientPortalView: React.FC<{
  locale: Locale;
  user: AuthUserContext;
}> = ({ locale }) => {
  const t = getDict(locale);
  const [tab, setTab] = useState<PortalTab>('overview');
  const [data, setData] = useState<PortalPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPortal = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const payload = await apiFetch<PortalPayload>('/api/patient/portal');
      setData(payload);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setErrorMsg(locale === 'ar' ? 'تعذر تحميل بيانات البوابة.' : 'Failed to load portal.');
      }
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12 text-center text-sm text-slate-500">
        {t.loading}
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-6 text-sm text-rose-700 dark:text-rose-300">
          {errorMsg}
        </div>
      </div>
    );
  }

  if (!data) return null;

  // Strict approval gate before showing any medical/financial records
  if (!data.approved) {
    const isRejected = data.patient.approval_status === 'rejected';
    return (
      <div className="mx-auto max-w-2xl px-4 py-12">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-8 shadow-sm">
          <div className="flex items-center gap-3">
            {isRejected ? (
              <XCircle className="w-8 h-8 text-rose-500" />
            ) : (
              <Clock className="w-8 h-8 text-amber-500" />
            )}
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                {isRejected
                  ? locale === 'ar'
                    ? 'تم رفض طلب التسجيل'
                    : 'Registration Request Declined'
                  : locale === 'ar'
                    ? 'حسابك قيد مراجعة العيادة'
                    : 'Account Pending Clinic Approval'}
              </h1>
              <div className="text-xs text-slate-500">{data.clinic?.name}</div>
            </div>
          </div>
          <p className="mt-4 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {isRejected
              ? `${locale === 'ar' ? 'السبب:' : 'Reason:'} ${data.patient.rejection_reason || '—'}`
              : locale === 'ar'
                ? 'طلب انضمامك مسجل لدى العيادة وبانتظار موافقة موظف الاستقبال أو المدير وتعيين الطبيب المتابع. لا تظهر أي بيانات طبية أو فواتير قبل الاعتماد.'
                : 'Your registration request is waiting for clinic review and doctor assignment. Clinical and billing data remain locked until approved.'}
          </p>
          <button
            type="button"
            onClick={() => void loadPortal()}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{t.refresh}</span>
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: PortalTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: t.navPortalOverview, icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'appointments', label: t.navPortalAppointments, icon: <Calendar className="w-4 h-4" /> },
    { id: 'records', label: t.navPortalRecords, icon: <FileText className="w-4 h-4" /> },
    { id: 'plans', label: t.navPortalPlans, icon: <Stethoscope className="w-4 h-4" /> },
    { id: 'billing', label: t.navPortalBilling, icon: <CreditCard className="w-4 h-4" /> },
  ];

  const totalRemaining = data.invoices.reduce(
    (sum, inv) => sum + (inv.status !== 'void' ? inv.remaining_cents : 0),
    0,
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 flex flex-col lg:flex-row gap-6">
      <aside className="lg:w-64 shrink-0">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-3 space-y-1">
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 mb-2">
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
              {data.clinic?.name}
            </div>
            <div className="mt-0.5 text-[11px] font-mono text-teal-600 dark:text-teal-400">
              {data.patient.patient_code || '—'}
            </div>
          </div>
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                tab === item.id
                  ? 'bg-teal-600 text-white'
                  : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </aside>

      <main className="flex-1 min-w-0 space-y-5">
        {tab === 'overview' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {locale === 'ar' ? 'الطبيب المتابع' : 'Assigned Doctor'}
                </div>
                <div className="mt-1.5 text-base font-bold text-slate-900 dark:text-white">
                  {data.patient.doctor_name || '—'}
                </div>
                <div className="text-xs text-teal-600 dark:text-teal-400">
                  {locale === 'ar' ? data.patient.doctor_specialty_ar : data.patient.doctor_specialty_en}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {locale === 'ar' ? 'المواعيد المسجلة' : 'Total Appointments'}
                </div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {data.appointments.length}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {locale === 'ar' ? 'الرصيد المتبقي' : 'Outstanding Balance'}
                </div>
                <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatMoneyCents(totalRemaining)}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5">
              <div className="flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300">
                <ShieldAlert className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold text-slate-900 dark:text-slate-100">
                    {locale === 'ar' ? 'رقم ملف المتابعة الخاص بك' : 'Your Permanent Patient Code'}
                  </div>
                  <p className="mt-1">
                    {locale === 'ar'
                      ? `رقمك الدائم في العيادة هو ${data.patient.patient_code || '—'} لدى الطبيب ${data.patient.doctor_name || '—'}.`
                      : `Your permanent clinic code is ${data.patient.patient_code || '—'} with Dr. ${data.patient.doctor_name || '—'}.`}
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'appointments' && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
            <table className="w-full text-xs text-start">
              <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="p-3 text-start">{locale === 'ar' ? 'التاريخ والوقت' : 'Date & Time'}</th>
                  <th className="p-3 text-start">{locale === 'ar' ? 'الطبيب' : 'Doctor'}</th>
                  <th className="p-3 text-start">{locale === 'ar' ? 'نوع الزيارة' : 'Visit Type'}</th>
                  <th className="p-3 text-start">{t.status}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {data.appointments.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-6 text-center text-slate-500">
                      {t.emptyStateDefault}
                    </td>
                  </tr>
                ) : (
                  data.appointments.map((a) => (
                    <tr key={a.id}>
                      <td className="p-3 tabular-nums">
                        {a.appointment_date} • {a.start_time}–{a.end_time}
                      </td>
                      <td className="p-3">{a.doctor_name}</td>
                      <td className="p-3">{a.visit_type}</td>
                      <td className="p-3 font-medium">{a.status}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'records' && (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5">
              <h2 className="text-sm font-bold mb-4 text-slate-900 dark:text-slate-100">
                {locale === 'ar' ? 'مخطط الأسنان (للقراءة فقط)' : 'Dental Tooth Chart (Read-only)'}
              </h2>
              <DentalChart teeth={data.dentalChart} locale={locale} editable={false} />
            </div>

            <div className="space-y-3">
              {data.dentalRecords.length === 0 ? (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                  {t.emptyStateDefault}
                </div>
              ) : (
                data.dentalRecords.map((rec) => (
                  <div
                    key={rec.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {rec.doctor_name}
                      </span>
                      <span className="tabular-nums text-slate-500">{rec.visit_date}</span>
                    </div>
                    {rec.chief_complaint && (
                      <div>
                        <span className="text-slate-500">{locale === 'ar' ? 'الشكوى:' : 'Complaint:'}</span>{' '}
                        {rec.chief_complaint}
                      </div>
                    )}
                    {rec.diagnosis && (
                      <div>
                        <span className="text-slate-500">{locale === 'ar' ? 'التشخيص:' : 'Diagnosis:'}</span>{' '}
                        {rec.diagnosis}
                      </div>
                    )}
                    {rec.procedures_performed && (
                      <div>
                        <span className="text-slate-500">{locale === 'ar' ? 'الإجراءات:' : 'Procedures:'}</span>{' '}
                        {rec.procedures_performed}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'plans' && (
          <div className="space-y-4">
            {data.treatmentPlans.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                {t.emptyStateDefault}
              </div>
            ) : (
              data.treatmentPlans.map((tp) => (
                <div
                  key={tp.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-sm font-bold text-slate-900 dark:text-slate-100">{tp.title}</div>
                      <div className="text-xs text-slate-500">{tp.doctor_name}</div>
                    </div>
                    <div className="text-xs font-semibold tabular-nums text-teal-600 dark:text-teal-400">
                      {tp.status} • {formatMoneyCents(tp.estimated_total_cents, tp.currency)}
                    </div>
                  </div>
                  {tp.sessions.length > 0 && (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
                      {tp.sessions.map((s) => (
                        <div key={s.id} className="py-2 flex items-center justify-between text-xs">
                          <span>
                            #{s.session_number} {s.title}
                            {s.tooth_number ? ` (#${s.tooth_number})` : ''}
                          </span>
                          <span className="font-medium text-slate-500">{s.status}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'billing' && (
          <div className="space-y-4">
            {data.invoices.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                {t.emptyStateDefault}
              </div>
            ) : (
              data.invoices.map((inv) => (
                <div
                  key={inv.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 space-y-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
                    <div>
                      <span className="font-mono font-bold text-teal-600 dark:text-teal-400">
                        {inv.invoice_number}
                      </span>
                      <span className="ms-3 text-slate-500">{inv.status}</span>
                    </div>
                    <div className="tabular-nums font-semibold">
                      {locale === 'ar' ? 'الإجمالي:' : 'Total:'} {formatMoneyCents(inv.total_cents, inv.currency)} •{' '}
                      {locale === 'ar' ? 'المدفوع:' : 'Paid:'} {formatMoneyCents(inv.paid_cents, inv.currency)} •{' '}
                      {locale === 'ar' ? 'المتبقي:' : 'Remaining:'}{' '}
                      <span className="text-amber-500">{formatMoneyCents(inv.remaining_cents, inv.currency)}</span>
                    </div>
                  </div>
                  {inv.payments && inv.payments.length > 0 && (
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-600 dark:text-slate-300">
                        {locale === 'ar' ? 'المدفوعات المسجلة:' : 'Recorded Payments:'}
                      </div>
                      {inv.payments.map((p) => (
                        <div key={p.id} className="flex justify-between tabular-nums text-slate-500">
                          <span>
                            {p.method} ({p.payment_type}) {p.status === 'reversed' ? '[REVERSED]' : ''}
                          </span>
                          <span>{formatMoneyCents(p.amount_cents, inv.currency)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}
      </main>
    </div>
  );
};
