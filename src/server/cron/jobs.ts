import type { ServerRuntimeEnv } from '../../shared/d1.ts';
import { createNotification, writeAuditLog } from '../core/auth.ts';

export interface CronRunSummary {
  expiredSubscriptions: number;
  appointmentRemindersSent: number;
  installmentAlertsSent: number;
}

export async function runScheduledJobs(env: ServerRuntimeEnv): Promise<CronRunSummary> {
  const nowIso = new Date().toISOString();
  const todayDate = nowIso.slice(0, 10);
  const tomorrowDate = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);

  // 1. Suspend expired subscriptions according to policy (never deleting clinic/patient/medical/invoice data)
  const expiredSubs = await env.DB.prepare(
    `SELECT id, tenant_id
     FROM subscriptions
     WHERE status IN ('active', 'trialing')
       AND auto_suspend_on_expiry = 1
       AND ends_at < ?`,
  )
    .bind(nowIso)
    .all<{ id: string; tenant_id: string }>();

  for (const sub of expiredSubs.results) {
    await env.DB.batch([
      env.DB.prepare("UPDATE subscriptions SET status = 'expired', updated_at = ? WHERE id = ?").bind(
        nowIso,
        sub.id,
      ),
      env.DB.prepare("UPDATE tenants SET status = 'suspended', updated_at = ? WHERE id = ?").bind(
        nowIso,
        sub.tenant_id,
      ),
    ]);

    await writeAuditLog(env.DB, {
      tenantId: sub.tenant_id,
      actorUserId: null,
      actorRole: 'system',
      action: 'subscription.auto_expired',
      entityType: 'subscription',
      entityId: sub.id,
      metadata: { reason: 'Subscription end date passed' },
    });
  }

  // 2. Upcoming appointment reminders (today or tomorrow)
  const upcomingAppts = await env.DB.prepare(
    `SELECT a.id, a.tenant_id, a.appointment_date, a.start_time, p.user_id AS patient_user_id, d.full_name AS doctor_name
     FROM appointments a
     JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
     JOIN doctors d ON d.tenant_id = a.tenant_id AND d.id = a.doctor_id
     WHERE a.status IN ('scheduled', 'confirmed')
       AND a.appointment_date IN (?, ?)
       AND p.user_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.related_entity_type = 'appointment'
           AND n.related_entity_id = a.id
           AND n.type = 'appointment_reminder'
       )
     LIMIT 100`,
  )
    .bind(todayDate, tomorrowDate)
    .all<{
      id: string;
      tenant_id: string;
      appointment_date: string;
      start_time: string;
      patient_user_id: string;
      doctor_name: string;
    }>();

  let appointmentRemindersSent = 0;
  for (const appt of upcomingAppts.results) {
    await createNotification(env.DB, env, {
      tenantId: appt.tenant_id,
      userId: appt.patient_user_id,
      type: 'appointment_reminder',
      titleAr: 'تذكير بموعد قادم',
      titleEn: 'Upcoming Appointment Reminder',
      bodyAr: `نذكرك بموعدك مع د. ${appt.doctor_name} بتاريخ ${appt.appointment_date} الساعة ${appt.start_time}.`,
      bodyEn: `Reminder: your appointment with Dr. ${appt.doctor_name} is on ${appt.appointment_date} at ${appt.start_time}.`,
      pushSafeTitleAr: 'تذكير بموعد العيادة',
      pushSafeTitleEn: 'Clinic appointment reminder',
      pushSafeBodyAr: 'لديك موعد قادم في العيادة. افتح التطبيق للمراجعة.',
      pushSafeBodyEn: 'You have an upcoming clinic appointment.',
      relatedEntityType: 'appointment',
      relatedEntityId: appt.id,
    });
    appointmentRemindersSent += 1;
  }

  // 3. Installment / overdue due-date alerts
  const dueInvoices = await env.DB.prepare(
    `SELECT i.id, i.tenant_id, i.invoice_number, i.due_date, p.user_id AS patient_user_id
     FROM invoices i
     JOIN patients p ON p.tenant_id = i.tenant_id AND p.id = i.patient_id
     WHERE i.status IN ('unpaid', 'partial')
       AND i.due_date IS NOT NULL
       AND i.due_date <= ?
       AND p.user_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM notifications n
         WHERE n.related_entity_type = 'invoice'
           AND n.related_entity_id = i.id
           AND n.type = 'installment_due'
       )
     LIMIT 100`,
  )
    .bind(tomorrowDate)
    .all<{
      id: string;
      tenant_id: string;
      invoice_number: string;
      due_date: string;
      patient_user_id: string;
    }>();

  let installmentAlertsSent = 0;
  for (const inv of dueInvoices.results) {
    await createNotification(env.DB, env, {
      tenantId: inv.tenant_id,
      userId: inv.patient_user_id,
      type: 'installment_due',
      titleAr: 'تنبيه استحقاق قسط',
      titleEn: 'Installment Payment Reminder',
      bodyAr: `يرجى مراجعة جدول الاستحقاق للفاتورة رقم ${inv.invoice_number} (تاريخ الاستحقاق ${inv.due_date}).`,
      bodyEn: `Please review the due schedule for invoice ${inv.invoice_number} (due ${inv.due_date}).`,
      pushSafeTitleAr: 'تذكير من العيادة',
      pushSafeTitleEn: 'Clinic account reminder',
      pushSafeBodyAr: 'لديك تحديث في جدول الفواتير والأقساط داخل التطبيق.',
      pushSafeBodyEn: 'You have an installment schedule update in the app.',
      relatedEntityType: 'invoice',
      relatedEntityId: inv.id,
    });
    installmentAlertsSent += 1;
  }

  return {
    expiredSubscriptions: expiredSubs.results.length,
    appointmentRemindersSent,
    installmentAlertsSent,
  };
}
