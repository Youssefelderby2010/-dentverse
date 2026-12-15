import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Building2,
  ClipboardList,
  CreditCard,
  LayoutDashboard,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
} from 'lucide-react';
import type {
  AuditLogRow,
  AuthUserContext,
  ClinicRow,
  Locale,
  SubscriptionPlanRow,
} from '../../shared/types.ts';
import { ApiClientError, apiFetch, formatMoneyCents } from '../lib/api.ts';
import { getDict } from '../lib/i18n.ts';

type PlatformTab = 'overview' | 'clinics' | 'plans' | 'audit';

interface PlatformOverview {
  totalClinics: number;
  activeClinics: number;
  suspendedClinics: number;
  trialClinics: number;
  totalDoctors: number;
  totalPatients: number;
  activeSubscriptions: number;
  inactiveSubscriptions: number;
}

export const PlatformOwnerView: React.FC<{
  locale: Locale;
  user: AuthUserContext;
}> = ({ locale }) => {
  const t = getDict(locale);
  const [tab, setTab] = useState<PlatformTab>('overview');
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [clinics, setClinics] = useState<ClinicRow[]>([]);
  const [plans, setPlans] = useState<SubscriptionPlanRow[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Create Clinic form
  const [showNewClinic, setShowNewClinic] = useState(false);
  const [clinicName, setClinicName] = useState('');
  const [clinicSlug, setClinicSlug] = useState('');
  const [clinicPhone, setClinicPhone] = useState('');
  const [clinicEmail, setClinicEmail] = useState('');
  const [clinicAddress, setClinicAddress] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [subMode, setSubMode] = useState<'trial' | 'active'>('trial');
  const [trialDays, setTrialDays] = useState(14);
  const [durationDays, setDurationDays] = useState(30);

  // Create Plan form
  const [showNewPlan, setShowNewPlan] = useState(false);
  const [planCode, setPlanCode] = useState('');
  const [planNameAr, setPlanNameAr] = useState('');
  const [planNameEn, setPlanNameEn] = useState('');
  const [planCycle, setPlanCycle] = useState<'trial' | 'monthly' | 'yearly'>('monthly');
  const [planPriceEgp, setPlanPriceEgp] = useState('0');
  const [planTrialDays, setPlanTrialDays] = useState(14);
  const [planMaxDoctors, setPlanMaxDoctors] = useState(10);
  const [planMaxPatients, setPlanMaxPatients] = useState(1000);

  // Manage Subscription modal state
  const [managingClinic, setManagingClinic] = useState<ClinicRow | null>(null);
  const [subAction, setSubAction] = useState<'renew' | 'set_trial' | 'activate' | 'suspend'>('renew');
  const [subDays, setSubDays] = useState(30);
  const [subPlanId, setSubPlanId] = useState('');
  const [subNotes, setSubNotes] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, cl, pl, lg] = await Promise.all([
        apiFetch<PlatformOverview>('/api/platform/overview'),
        apiFetch<{ clinics: ClinicRow[] }>('/api/platform/clinics'),
        apiFetch<{ plans: SubscriptionPlanRow[] }>('/api/platform/plans'),
        apiFetch<{ logs: AuditLogRow[] }>('/api/platform/audit-logs'),
      ]);
      setOverview(ov);
      setClinics(cl.clinics);
      setPlans(pl.plans);
      setLogs(lg.logs);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    } finally {
      setLoading(false);
    }
  }, [locale]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleCreateClinic = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch('/api/platform/clinics', {
        method: 'POST',
        body: JSON.stringify({
          name: clinicName,
          slug: clinicSlug,
          phone: clinicPhone || undefined,
          email: clinicEmail || undefined,
          address: clinicAddress || undefined,
          defaultLocale: locale,
          adminFullName: adminName,
          adminEmail,
          adminPassword,
          planId: selectedPlanId || undefined,
          mode: subMode,
          trialDays,
          durationDays,
        }),
      });
      setShowNewClinic(false);
      setClinicName('');
      setClinicSlug('');
      setClinicPhone('');
      setClinicEmail('');
      setClinicAddress('');
      setAdminName('');
      setAdminEmail('');
      setAdminPassword('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم إنشاء العيادة وحساب المدير والاشتراك بنجاح.' : 'Clinic, admin, and subscription created.',
      });
      await loadAll();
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
      await apiFetch('/api/platform/plans', {
        method: 'POST',
        body: JSON.stringify({
          code: planCode,
          nameAr: planNameAr,
          nameEn: planNameEn,
          billingCycle: planCycle,
          priceCents: Math.round(Number(planPriceEgp || '0') * 100),
          currency: 'EGP',
          trialDays: planTrialDays,
          maxDoctors: planMaxDoctors,
          maxPatients: planMaxPatients,
        }),
      });
      setShowNewPlan(false);
      setPlanCode('');
      setPlanNameAr('');
      setPlanNameEn('');
      setPlanPriceEgp('0');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم إنشاء خطة الاشتراك بنجاح.' : 'Subscription plan created.',
      });
      await loadAll();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleToggleClinic = async (clinic: ClinicRow) => {
    setFeedback(null);
    try {
      await apiFetch(`/api/platform/clinics/${clinic.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          isActive: clinic.is_active !== 1,
          tenantStatus: clinic.is_active === 1 ? 'suspended' : 'active',
        }),
      });
      await loadAll();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const handleManageSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managingClinic) return;
    setFeedback(null);
    try {
      await apiFetch(`/api/platform/clinics/${managingClinic.id}/subscription`, {
        method: 'POST',
        body: JSON.stringify({
          action: subAction,
          planId: subPlanId || managingClinic.plan_id || undefined,
          days: subDays,
          notes: subNotes || undefined,
        }),
      });
      setManagingClinic(null);
      setSubNotes('');
      setFeedback({
        type: 'ok',
        text: locale === 'ar' ? 'تم تحديث اشتراك العيادة بنجاح.' : 'Clinic subscription updated.',
      });
      await loadAll();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFeedback({ type: 'err', text: locale === 'ar' ? err.messageAr : err.messageEn });
      }
    }
  };

  const navItems: Array<{ id: PlatformTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: t.navOverview, icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'clinics', label: t.navClinics, icon: <Building2 className="w-4 h-4" /> },
    { id: 'plans', label: t.navPlans, icon: <CreditCard className="w-4 h-4" /> },
    { id: 'audit', label: t.navAudit, icon: <ClipboardList className="w-4 h-4" /> },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 flex flex-col lg:flex-row gap-6">
      {/* Sidebar */}
      <aside className="lg:w-64 shrink-0">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-3 space-y-1">
          <div className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {locale === 'ar' ? 'إدارة المنصة' : 'Platform Console'}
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

      {/* Main Content */}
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

        {tab === 'overview' && (
          <div className="space-y-5">
            <div className="flex items-center justify-between">
              <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                {locale === 'ar' ? 'لوحة مالك المنصة' : 'Platform Owner Overview'}
              </h1>
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>{t.refresh}</span>
              </button>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                {
                  label: locale === 'ar' ? 'إجمالي العيادات' : 'Total Clinics',
                  val: overview?.totalClinics ?? 0,
                },
                {
                  label: locale === 'ar' ? 'عيادات نشطة' : 'Active Clinics',
                  val: overview?.activeClinics ?? 0,
                },
                {
                  label: locale === 'ar' ? 'عيادات تجريبية' : 'Trial Clinics',
                  val: overview?.trialClinics ?? 0,
                },
                {
                  label: locale === 'ar' ? 'عيادات موقوفة' : 'Suspended Clinics',
                  val: overview?.suspendedClinics ?? 0,
                },
                {
                  label: locale === 'ar' ? 'إجمالي الأطباء' : 'Total Doctors',
                  val: overview?.totalDoctors ?? 0,
                },
                {
                  label: locale === 'ar' ? 'إجمالي المرضى' : 'Total Patients',
                  val: overview?.totalPatients ?? 0,
                },
                {
                  label: locale === 'ar' ? 'اشتراكات سارية' : 'Active Subscriptions',
                  val: overview?.activeSubscriptions ?? 0,
                },
                {
                  label: locale === 'ar' ? 'اشتراكات منتهية/موقوفة' : 'Inactive Subscriptions',
                  val: overview?.inactiveSubscriptions ?? 0,
                },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-4"
                >
                  <div className="text-xs text-slate-500 dark:text-slate-400">{stat.label}</div>
                  <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
                    {stat.val}
                  </div>
                </div>
              ))}
            </div>

            {clinics.length === 0 && !loading && (
              <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white/60 dark:bg-[#111a2e]/60 p-8 text-center">
                <Activity className="w-8 h-8 mx-auto text-teal-600 dark:text-teal-400 mb-2" />
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {locale === 'ar' ? 'المنصة جاهزة للعمل بدون بيانات وهمية' : 'Clean Production Database Ready'}
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {locale === 'ar'
                    ? 'ابدأ بإنشاء أول خطة اشتراك وأول عيادة من تبويب العيادات.'
                    : 'Create your first subscription plan and first dental clinic from the Clinics tab.'}
                </p>
              </div>
            )}
          </div>
        )}

        {tab === 'clinics' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                {locale === 'ar' ? 'العيادات والاشتراكات' : 'Clinics & Tenants'}
              </h2>
              <button
                type="button"
                onClick={() => setShowNewClinic((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{locale === 'ar' ? 'إضافة عيادة جديدة' : 'New Clinic'}</span>
              </button>
            </div>

            {showNewClinic && (
              <form
                onSubmit={(e) => void handleCreateClinic(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'اسم العيادة' : 'Clinic Name'}
                  </label>
                  <input
                    required
                    value={clinicName}
                    onChange={(e) => setClinicName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'معرف الرابط (Slug)' : 'Clinic Slug'}
                  </label>
                  <input
                    required
                    value={clinicSlug}
                    onChange={(e) => setClinicSlug(e.target.value.toLowerCase())}
                    placeholder="al-noor-dental"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'اسم مدير العيادة' : 'Clinic Admin Full Name'}
                  </label>
                  <input
                    required
                    value={adminName}
                    onChange={(e) => setAdminName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'بريد مدير العيادة' : 'Clinic Admin Email'}
                  </label>
                  <input
                    type="email"
                    required
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'كلمة مرور المدير (8 أحرف+)' : 'Admin Password (8+ chars)'}
                  </label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'هاتف العيادة' : 'Clinic Phone'}
                  </label>
                  <input
                    value={clinicPhone}
                    onChange={(e) => setClinicPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'وضع الاشتراك الابتدائي' : 'Initial Subscription Mode'}
                  </label>
                  <select
                    value={subMode}
                    onChange={(e) => setSubMode(e.target.value as 'trial' | 'active')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="trial">{locale === 'ar' ? 'فترة تجريبية' : 'Trial Period'}</option>
                    <option value="active">{locale === 'ar' ? 'اشتراك مفعل' : 'Active Paid Period'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {subMode === 'trial'
                      ? locale === 'ar'
                        ? 'أيام التجربة'
                        : 'Trial Days'
                      : locale === 'ar'
                        ? 'مدة التفعيل بالأيام'
                        : 'Active Days'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={1095}
                    value={subMode === 'trial' ? trialDays : durationDays}
                    onChange={(e) =>
                      subMode === 'trial'
                        ? setTrialDays(Number(e.target.value))
                        : setDurationDays(Number(e.target.value))
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                {plans.length > 0 && (
                  <div className="md:col-span-2">
                    <label className="block text-xs font-medium mb-1">
                      {locale === 'ar' ? 'خطة الاشتراك' : 'Subscription Plan'}
                    </label>
                    <select
                      value={selectedPlanId}
                      onChange={(e) => setSelectedPlanId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    >
                      <option value="">{locale === 'ar' ? 'الخطة الافتراضية' : 'Default Plan'}</option>
                      {plans.map((pl) => (
                        <option key={pl.id} value={pl.id}>
                          {locale === 'ar' ? pl.name_ar : pl.name_en} ({formatMoneyCents(pl.price_cents, pl.currency)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <div className="md:col-span-2 flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowNewClinic(false)}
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
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'العيادة' : 'Clinic'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'الرابط' : 'Slug'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'الأطباء / المرضى' : 'Doctors / Patients'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'الاشتراك والانتهاء' : 'Subscription'}</th>
                    <th className="p-3 font-medium text-start">{t.actions}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {clinics.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-6 text-center text-slate-500">
                        {t.emptyStateDefault}
                      </td>
                    </tr>
                  ) : (
                    clinics.map((cl) => (
                      <tr key={cl.id}>
                        <td className="p-3">
                          <div className="font-semibold text-slate-900 dark:text-slate-100">{cl.name}</div>
                          <div className="text-[11px] text-slate-500">{cl.phone || cl.email || '—'}</div>
                        </td>
                        <td className="p-3 font-mono text-teal-600 dark:text-teal-400">/clinic/{cl.slug}</td>
                        <td className="p-3 tabular-nums">
                          {cl.doctor_count ?? 0} / {cl.patient_count ?? 0}
                        </td>
                        <td className="p-3">
                          <div className="font-medium">
                            {cl.subscription_status || cl.tenant_status}
                          </div>
                          {cl.ends_at && (
                            <div className="text-[11px] text-slate-500 tabular-nums">
                              {cl.ends_at.slice(0, 10)}
                            </div>
                          )}
                        </td>
                        <td className="p-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setManagingClinic(cl);
                                setSubPlanId(cl.plan_id || '');
                                setSubAction('renew');
                              }}
                              className="rounded-md bg-teal-600/15 px-2.5 py-1 text-[11px] font-medium text-teal-700 dark:text-teal-300 hover:bg-teal-600/25 cursor-pointer"
                            >
                              {locale === 'ar' ? 'إدارة الاشتراك' : 'Manage Sub'}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleClinic(cl)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              {cl.is_active === 1 ? (
                                <>
                                  <PauseCircle className="w-3.5 h-3.5 text-amber-500" />
                                  <span>{locale === 'ar' ? 'تعطيل' : 'Suspend'}</span>
                                </>
                              ) : (
                                <>
                                  <PlayCircle className="w-3.5 h-3.5 text-teal-500" />
                                  <span>{locale === 'ar' ? 'تفعيل' : 'Enable'}</span>
                                </>
                              )}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {managingClinic && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
                <form
                  onSubmit={(e) => void handleManageSubscription(e)}
                  className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 space-y-4 shadow-2xl"
                >
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                    {locale === 'ar' ? 'إدارة اشتراك:' : 'Subscription:'} {managingClinic.name}
                  </h3>
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {locale === 'ar' ? 'الإجراء' : 'Action'}
                    </label>
                    <select
                      value={subAction}
                      onChange={(e) =>
                        setSubAction(e.target.value as 'renew' | 'set_trial' | 'activate' | 'suspend')
                      }
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    >
                      <option value="renew">{locale === 'ar' ? 'تجديد الاشتراك' : 'Renew Subscription'}</option>
                      <option value="set_trial">{locale === 'ar' ? 'تمديد/تعيين فترة تجريبية' : 'Set Trial Period'}</option>
                      <option value="activate">{locale === 'ar' ? 'إعادة تفعيل' : 'Reactivate'}</option>
                      <option value="suspend">{locale === 'ar' ? 'إيقاف الاشتراك مؤقتًا' : 'Suspend Subscription'}</option>
                    </select>
                  </div>
                  {subAction !== 'suspend' && (
                    <>
                      {plans.length > 0 && (
                        <div>
                          <label className="block text-xs font-medium mb-1">
                            {locale === 'ar' ? 'الخطة' : 'Plan'}
                          </label>
                          <select
                            value={subPlanId}
                            onChange={(e) => setSubPlanId(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                          >
                            {plans.map((pl) => (
                              <option key={pl.id} value={pl.id}>
                                {locale === 'ar' ? pl.name_ar : pl.name_en}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-medium mb-1">
                          {locale === 'ar' ? 'عدد الأيام' : 'Duration (days)'}
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={1095}
                          value={subDays}
                          onChange={(e) => setSubDays(Number(e.target.value))}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                        />
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-xs font-medium mb-1">
                      {locale === 'ar' ? 'ملاحظات إدارية' : 'Admin Notes'}
                    </label>
                    <input
                      value={subNotes}
                      onChange={(e) => setSubNotes(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setManagingClinic(null)}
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
          </div>
        )}

        {tab === 'plans' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">
                {locale === 'ar' ? 'خطط الاشتراك' : 'Subscription Plans'}
              </h2>
              <button
                type="button"
                onClick={() => setShowNewPlan((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>{locale === 'ar' ? 'إضافة خطة' : 'New Plan'}</span>
              </button>
            </div>

            {showNewPlan && (
              <form
                onSubmit={(e) => void handleCreatePlan(e)}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 grid grid-cols-1 md:grid-cols-3 gap-4"
              >
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'رمز الخطة (slug)' : 'Plan Code'}
                  </label>
                  <input
                    required
                    value={planCode}
                    onChange={(e) => setPlanCode(e.target.value.toLowerCase())}
                    placeholder="pro-monthly"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الاسم بالعربية' : 'Arabic Name'}
                  </label>
                  <input
                    required
                    value={planNameAr}
                    onChange={(e) => setPlanNameAr(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الاسم بالإنجليزية' : 'English Name'}
                  </label>
                  <input
                    required
                    value={planNameEn}
                    onChange={(e) => setPlanNameEn(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الدورة' : 'Cycle'}
                  </label>
                  <select
                    value={planCycle}
                    onChange={(e) => setPlanCycle(e.target.value as 'trial' | 'monthly' | 'yearly')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm"
                  >
                    <option value="trial">trial</option>
                    <option value="monthly">monthly</option>
                    <option value="yearly">yearly</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'السعر (EGP)' : 'Price (EGP)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={planPriceEgp}
                    onChange={(e) => setPlanPriceEgp(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'أيام التجربة' : 'Trial Days'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={planTrialDays}
                    onChange={(e) => setPlanTrialDays(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الحد الأقصى للأطباء' : 'Max Doctors'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={planMaxDoctors}
                    onChange={(e) => setPlanMaxDoctors(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1">
                    {locale === 'ar' ? 'الحد الأقصى للمرضى' : 'Max Patients'}
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={planMaxPatients}
                    onChange={(e) => setPlanMaxPatients(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0b1220] px-3 py-2 text-sm tabular-nums"
                  />
                </div>
                <div className="md:col-span-3 flex justify-end gap-2">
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

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {plans.length === 0 ? (
                <div className="md:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-6 text-center text-xs text-slate-500">
                  {t.emptyStateDefault}
                </div>
              ) : (
                plans.map((pl) => (
                  <div
                    key={pl.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] p-5 space-y-2"
                  >
                    <div className="text-xs font-mono text-teal-600 dark:text-teal-400">{pl.code}</div>
                    <div className="text-base font-bold text-slate-900 dark:text-white">
                      {locale === 'ar' ? pl.name_ar : pl.name_en}
                    </div>
                    <div className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatMoneyCents(pl.price_cents, pl.currency)}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {pl.billing_cycle} • {pl.max_doctors} {locale === 'ar' ? 'طبيب' : 'doctors'} •{' '}
                      {pl.max_patients} {locale === 'ar' ? 'مريض' : 'patients'}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">{t.navAudit}</h2>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] overflow-x-auto">
              <table className="w-full text-xs text-start">
                <thead className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'العملية' : 'Action'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'المنفذ' : 'Actor'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'الكيان' : 'Entity'}</th>
                    <th className="p-3 font-medium text-start">{locale === 'ar' ? 'التوقيت' : 'Timestamp'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="p-6 text-center text-slate-500">
                        {t.emptyStateDefault}
                      </td>
                    </tr>
                  ) : (
                    logs.map((lg) => (
                      <tr key={lg.id}>
                        <td className="p-3 font-mono text-teal-600 dark:text-teal-400">{lg.action}</td>
                        <td className="p-3">
                          {lg.actor_name || 'System'} ({lg.actor_role || '—'})
                        </td>
                        <td className="p-3 font-mono">{lg.entity_type}</td>
                        <td className="p-3 tabular-nums text-slate-500">
                          {lg.created_at.slice(0, 19).replace('T', ' ')}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
