import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  KeyRound,
  Lock,
  ShieldCheck,
  Stethoscope,
  UserPlus,
} from 'lucide-react';
import type { AuthUserContext, Locale } from '../../shared/types.ts';
import { ApiClientError, apiFetch, setClientCsrfToken } from '../lib/api.ts';
import { getDict } from '../lib/i18n.ts';
import { BrandMark } from '../components/BrandMark.tsx';

interface PublicClinicPayload {
  clinic: {
    id: string;
    slug: string;
    name: string;
    phone: string | null;
    email: string | null;
    address: string | null;
    defaultLocale: Locale;
  };
  doctors?: Array<{
    id: string;
    doctorCode: string;
    fullName: string;
    specialtyAr: string;
    specialtyEn: string;
    slotDurationMinutes: number;
  }>;
  doctor?: {
    id: string;
    doctorCode: string;
    fullName: string;
    specialtyAr: string;
    specialtyEn: string;
    workScheduleJson: string;
    slotDurationMinutes: number;
  };
}

interface AuthViewProps {
  locale: Locale;
  routePath: string;
  onNavigate: (path: string) => void;
  onAuthenticated: (user: AuthUserContext) => void;
  bootstrapStatus: {
    hasPlatformOwner: boolean;
    requiresSetupToken: boolean;
  };
  onReloadBootstrap: () => Promise<void>;
}

export const AuthView: React.FC<AuthViewProps> = ({
  locale,
  routePath,
  onNavigate,
  onAuthenticated,
  bootstrapStatus,
  onReloadBootstrap,
}) => {
  const t = getDict(locale);

  const clinicDoctorMatch = routePath.match(/^\/clinic\/([a-z0-9-]+)\/doctor\/([A-Za-z0-9_-]+)\/?$/i);
  const clinicOnlyMatch = routePath.match(/^\/clinic\/([a-z0-9-]+)\/?$/i);
  const inviteMatch = routePath.match(/^\/invite\/([A-Za-z0-9_-]+)\/?$/i);

  const isPublicRegistration = Boolean(clinicDoctorMatch || clinicOnlyMatch);
  const isInvite = Boolean(inviteMatch);

  // Login state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [clinicSlug, setClinicSlug] = useState('');

  // Platform Owner claim state
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');

  // Public registration state
  const [publicInfo, setPublicInfo] = useState<PublicClinicPayload | null>(null);
  const [publicLoadError, setPublicLoadError] = useState<string | null>(null);
  const [selectedDoctorCode, setSelectedDoctorCode] = useState('');
  const [patientName, setPatientName] = useState('');
  const [patientEmail, setPatientEmail] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [patientPassword, setPatientPassword] = useState('');
  const [patientDob, setPatientDob] = useState('');
  const [patientGender, setPatientGender] = useState<'male' | 'female' | ''>('');
  const [patientAllergies, setPatientAllergies] = useState('');
  const [patientHistory, setPatientHistory] = useState('');
  const [regSubmitted, setRegSubmitted] = useState<{
    clinicName: string;
    approvalStatus: string;
  } | null>(null);

  // Invitation activation state
  const [invitePassword, setInvitePassword] = useState('');
  const [inviteActivated, setInviteActivated] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    setPublicLoadError(null);
    setRegSubmitted(null);

    if (clinicDoctorMatch) {
      const slug = clinicDoctorMatch[1]!.toLowerCase();
      const dCode = clinicDoctorMatch[2]!;
      setSelectedDoctorCode(dCode);
      void apiFetch<PublicClinicPayload>(`/api/public/clinic/${slug}/doctor/${dCode}`)
        .then((data) => setPublicInfo(data))
        .catch((err: unknown) => {
          if (err instanceof ApiClientError) {
            setPublicLoadError(locale === 'ar' ? err.messageAr : err.messageEn);
          } else {
            setPublicLoadError(locale === 'ar' ? 'تعذر تحميل بيانات الطبيب.' : 'Failed to load doctor details.');
          }
        });
    } else if (clinicOnlyMatch) {
      const slug = clinicOnlyMatch[1]!.toLowerCase();
      setSelectedDoctorCode('');
      void apiFetch<PublicClinicPayload>(`/api/public/clinic/${slug}`)
        .then((data) => setPublicInfo(data))
        .catch((err: unknown) => {
          if (err instanceof ApiClientError) {
            setPublicLoadError(locale === 'ar' ? err.messageAr : err.messageEn);
          } else {
            setPublicLoadError(locale === 'ar' ? 'تعذر تحميل بيانات العيادة.' : 'Failed to load clinic.');
          }
        });
    } else {
      setPublicInfo(null);
    }
  }, [routePath, locale]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{ csrfToken: string; user: AuthUserContext }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          email,
          password,
          clinicSlug: clinicSlug.trim() || undefined,
        }),
      });
      setClientCsrfToken(data.csrfToken);
      onAuthenticated(data.user);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setErrorMsg(locale === 'ar' ? 'فشل الاتصال بالخادم.' : 'Network error.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleClaimOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const data = await apiFetch<{ csrfToken: string; user: AuthUserContext }>(
        '/api/auth/setup-platform-owner',
        {
          method: 'POST',
          body: JSON.stringify({
            fullName: ownerName,
            email: ownerEmail,
            phone: ownerPhone || undefined,
            password: ownerPassword,
            setupToken: setupToken || undefined,
            locale,
          }),
        },
      );
      setClientCsrfToken(data.csrfToken);
      await onReloadBootstrap();
      onAuthenticated(data.user);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setErrorMsg(locale === 'ar' ? 'تعذر إنشاء حساب مالك المنصة.' : 'Setup failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublicRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!publicInfo) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ clinicName: string; approvalStatus: string }>(
        '/api/public/register-patient',
        {
          method: 'POST',
          body: JSON.stringify({
            clinicSlug: publicInfo.clinic.slug,
            doctorCode: publicInfo.doctor?.doctorCode || selectedDoctorCode || undefined,
            fullName: patientName,
            email: patientEmail,
            phone: patientPhone,
            password: patientPassword,
            dateOfBirth: patientDob || undefined,
            gender: patientGender || undefined,
            allergiesSummary: patientAllergies,
            medicalHistorySummary: patientHistory,
            locale,
          }),
        },
      );
      setRegSubmitted({
        clinicName: res.clinicName,
        approvalStatus: res.approvalStatus,
      });
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setErrorMsg(locale === 'ar' ? 'تعذر إرسال طلب التسجيل.' : 'Registration failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteMatch) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiFetch('/api/patient/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({
          token: inviteMatch[1],
          password: invitePassword,
        }),
      });
      setInviteActivated(true);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMsg(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setErrorMsg(locale === 'ar' ? 'تعذر تفعيل الدعوة.' : 'Failed to activate invite.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Public Clinic / Doctor Patient Self-Registration Screen
  if (isPublicRegistration) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <button
          type="button"
          onClick={() => onNavigate('/')}
          className="mb-6 inline-flex items-center gap-1.5 text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
        >
          <ArrowRight className="w-3.5 h-3.5" />
          <span>{locale === 'ar' ? 'العودة لتسجيل الدخول' : 'Back to Sign In'}</span>
        </button>

        {publicLoadError ? (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-6 text-sm text-rose-700 dark:text-rose-300">
            {publicLoadError}
          </div>
        ) : !publicInfo ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-8 text-center text-sm text-slate-500">
            {t.loading}
          </div>
        ) : regSubmitted ? (
          <div className="rounded-xl border border-teal-500/40 bg-white dark:bg-[#111a2e] p-8 shadow-sm">
            <div className="flex items-center gap-3 text-teal-600 dark:text-teal-400">
              <CheckCircle2 className="w-7 h-7" />
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {locale === 'ar' ? 'تم استلام طلب التسجيل بنجاح' : 'Registration Request Submitted'}
              </h2>
            </div>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {locale === 'ar'
                ? `حسابك في عيادة "${regSubmitted.clinicName}" الآن في حالة انتظار الموافقة (Pending Approval). بعد مراجعة الإدارة أو الاستقبال وربطك بالطبيب، ستتمكن من دخول بوابة المريض.`
                : `Your request at "${regSubmitted.clinicName}" is currently pending clinic approval. Once approved by reception/admin, your patient portal will unlock.`}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="mt-6 rounded-lg bg-teal-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
            >
              {locale === 'ar' ? 'الانتقال لتسجيل الدخول' : 'Go to Sign In'}
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 sm:p-8 shadow-sm">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5 mb-6">
              <div>
                <div className="inline-flex items-center gap-2 text-xs font-medium text-teal-600 dark:text-teal-400">
                  <Building2 className="w-4 h-4" />
                  <span>{publicInfo.clinic.name}</span>
                </div>
                <h1 className="mt-1.5 text-xl font-bold text-slate-900 dark:text-slate-100">
                  {locale === 'ar' ? 'تسجيل مريض جديد' : 'New Patient Registration'}
                </h1>
                {publicInfo.doctor && (
                  <div className="mt-2 inline-flex items-center gap-2 rounded-lg bg-teal-500/10 px-3 py-1.5 text-xs font-medium text-teal-700 dark:text-teal-300">
                    <Stethoscope className="w-3.5 h-3.5" />
                    <span>
                      {locale === 'ar' ? 'عبر رابط الطبيب:' : 'Doctor Link:'} {publicInfo.doctor.fullName} (
                      {locale === 'ar' ? publicInfo.doctor.specialtyAr : publicInfo.doctor.specialtyEn})
                    </span>
                  </div>
                )}
              </div>
              <BrandMark className="w-10 h-10 shrink-0" />
            </div>

            {errorMsg && (
              <div className="mb-5 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={(e) => void handlePublicRegister(e)} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t.fullName}
                </label>
                <input
                  type="text"
                  required
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t.email}
                </label>
                <input
                  type="email"
                  required
                  value={patientEmail}
                  onChange={(e) => setPatientEmail(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t.phone}
                </label>
                <input
                  type="tel"
                  required
                  value={patientPhone}
                  onChange={(e) => setPatientPhone(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {t.password}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={patientPassword}
                  onChange={(e) => setPatientPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              {!publicInfo.doctor && publicInfo.doctors && publicInfo.doctors.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {locale === 'ar' ? 'الطبيب المفضل (اختياري)' : 'Preferred Doctor (optional)'}
                  </label>
                  <select
                    value={selectedDoctorCode}
                    onChange={(e) => setSelectedDoctorCode(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  >
                    <option value="">{locale === 'ar' ? 'تحديد من الإدارة' : 'Assigned by clinic'}</option>
                    {publicInfo.doctors.map((d) => (
                      <option key={d.id} value={d.doctorCode}>
                        {d.fullName} — {locale === 'ar' ? d.specialtyAr : d.specialtyEn}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {locale === 'ar' ? 'تاريخ الميلاد' : 'Date of Birth'}
                </label>
                <input
                  type="date"
                  value={patientDob}
                  onChange={(e) => setPatientDob(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {locale === 'ar' ? 'النوع' : 'Gender'}
                </label>
                <select
                  value={patientGender}
                  onChange={(e) => setPatientGender(e.target.value as 'male' | 'female' | '')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="">—</option>
                  <option value="male">{locale === 'ar' ? 'ذكر' : 'Male'}</option>
                  <option value="female">{locale === 'ar' ? 'أنثى' : 'Female'}</option>
                </select>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {locale === 'ar' ? 'الحساسية أو الأدوية الحالية' : 'Allergies & Medications'}
                </label>
                <input
                  type="text"
                  value={patientAllergies}
                  onChange={(e) => setPatientAllergies(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {locale === 'ar' ? 'ملاحظات التاريخ المرضي' : 'Medical History Summary'}
                </label>
                <textarea
                  rows={2}
                  value={patientHistory}
                  onChange={(e) => setPatientHistory(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-2 pt-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
                >
                  <UserPlus className="w-4 h-4" />
                  <span>
                    {submitting
                      ? locale === 'ar'
                        ? 'جارٍ الإرسال...'
                        : 'Submitting...'
                      : locale === 'ar'
                        ? 'إرسال طلب التسجيل'
                        : 'Submit Registration Request'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  // Patient Invitation Activation Screen
  if (isInvite) {
    return (
      <div className="mx-auto max-w-md px-4 py-14">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 sm:p-8 shadow-sm">
          <div className="flex items-center gap-3 mb-5">
            <KeyRound className="w-6 h-6 text-teal-600 dark:text-teal-400" />
            <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
              {locale === 'ar' ? 'تفعيل حساب المريض' : 'Activate Patient Account'}
            </h1>
          </div>

          {inviteActivated ? (
            <div className="space-y-4">
              <p className="text-sm text-teal-700 dark:text-teal-300">
                {locale === 'ar'
                  ? 'تم تعيين كلمة المرور وتفعيل حسابك بنجاح. يمكنك تسجيل الدخول الآن.'
                  : 'Password set and account activated. You can now sign in.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate('/')}
                className="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 cursor-pointer"
              >
                {t.signIn}
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleAcceptInvite(e)} className="space-y-4">
              {errorMsg && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                  {errorMsg}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {locale === 'ar' ? 'كلمة المرور الجديدة (8 أحرف على الأقل)' : 'New Password (8+ characters)'}
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
              >
                {submitting
                  ? locale === 'ar'
                    ? 'جارٍ التفعيل...'
                    : 'Activating...'
                  : locale === 'ar'
                    ? 'تفعيل الحساب'
                    : 'Activate Account'}
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // Main Login + First-Run Platform Owner Bootstrap
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 lg:py-16">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Brand & Architectural Overview */}
        <div className="lg:col-span-6 space-y-6">
          <div className="flex items-center gap-3">
            <BrandMark className="w-11 h-11" />
            <div>
              <div className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                {t.brand}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">{t.tagline}</div>
            </div>
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold leading-snug text-slate-900 dark:text-slate-100">
            {locale === 'ar'
              ? 'إدارة متكاملة لعيادات الأسنان بعزل بيانات كامل لكل مستأجر'
              : 'Clinical Operations & Tenant-Isolated Dental SaaS'}
          </h1>

          <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {locale === 'ar'
              ? 'إدارة الأطباء والمرضى والمواعيد ومخطط الأسنان FDI وخطط العلاج والفواتير والمدفوعات اليدوية والاشتراكات عبر قاعدة بيانات Cloudflare D1 فعلية بدون أي بيانات وهمية.'
              : 'Manage doctors, patient approvals, conflict-free appointments, FDI dental charts, treatment sessions, manual payments, and clinic subscriptions directly backed by Cloudflare D1.'}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
              <div className="text-xs font-semibold text-teal-600 dark:text-teal-400">
                {locale === 'ar' ? 'روابط التسجيل الذكية' : 'Clinic & Doctor Links'}
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {locale === 'ar'
                  ? 'يمكن لأي مريض التسجيل عبر رابط العيادة /clinic/:slug أو رابط الطبيب المباشر مع مراجعة الاستقبال.'
                  : 'Patients register via /clinic/:slug or direct doctor links with mandatory clinic approval.'}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4">
              <div className="text-xs font-semibold text-teal-600 dark:text-teal-400">
                {locale === 'ar' ? 'خصوصية وأمان' : 'RBAC & Tenant Security'}
              </div>
              <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {locale === 'ar'
                  ? 'جلسات HttpOnly محمية بـ CSRF وسجل عمليات كامل وصلاحيات دقيقة لكل دور.'
                  : 'HttpOnly session cookies, CSRF validation, complete audit logs, and strict role guards.'}
              </p>
            </div>
          </div>
        </div>

        {/* Auth Form Card */}
        <div className="lg:col-span-6 space-y-5">
          {!bootstrapStatus.hasPlatformOwner && (
            <div className="rounded-xl border border-teal-500/50 bg-white dark:bg-[#111a2e] p-6 shadow-sm">
              <div className="flex items-center gap-2.5 text-teal-600 dark:text-teal-400 mb-2">
                <ShieldCheck className="w-5 h-5" />
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  {t.ownerSetupTitle}
                </h2>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mb-4 leading-relaxed">
                {t.ownerSetupSubtitle}
              </p>

              {errorMsg && (
                <div className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleClaimOwner(e)} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.fullName}
                  </label>
                  <input
                    type="text"
                    required
                    value={ownerName}
                    onChange={(e) => setOwnerName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.email}
                    </label>
                    <input
                      type="email"
                      required
                      value={ownerEmail}
                      onChange={(e) => setOwnerEmail(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.phone}
                    </label>
                    <input
                      type="tel"
                      value={ownerPhone}
                      onChange={(e) => setOwnerPhone(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {locale === 'ar'
                      ? 'كلمة المرور (10 أحرف على الأقل)'
                      : 'Password (10+ characters)'}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={10}
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                {bootstrapStatus.requiresSetupToken && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {t.setupToken}
                    </label>
                    <input
                      type="password"
                      required
                      value={setupToken}
                      onChange={(e) => setSetupToken(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? t.signingIn : t.claimOwnerBtn}
                </button>
              </form>
            </div>
          )}

          {bootstrapStatus.hasPlatformOwner && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 sm:p-8 shadow-sm">
              <div className="flex items-center gap-2.5 mb-2">
                <Lock className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                  {t.loginTitle}
                </h2>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">{t.loginSubtitle}</p>

              {errorMsg && (
                <div className="mb-4 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.email}
                  </label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.password}
                  </label>
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {t.clinicSlugOptional}
                  </label>
                  <input
                    type="text"
                    value={clinicSlug}
                    onChange={(e) => setClinicSlug(e.target.value)}
                    placeholder="al-noor-dental"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 font-mono"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-teal-600 py-2.5 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? t.signingIn : t.signIn}
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
