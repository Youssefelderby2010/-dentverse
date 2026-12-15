import React, { useCallback, useEffect, useState } from 'react';
import { Bell, BellRing, CheckCheck, X } from 'lucide-react';
import type { Locale, NotificationRow } from '../../shared/types.ts';
import { ApiClientError, apiFetch } from '../lib/api.ts';
import { getDict } from '../lib/i18n.ts';

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export const NotificationCenter: React.FC<{ locale: Locale }> = ({ locale }) => {
  const t = getDict(locale);
  const [open, setOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [pushConfigured, setPushConfigured] = useState(false);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiFetch<{ notifications: NotificationRow[]; unreadCount: number }>(
        '/api/notifications',
      );
      setNotifications(data.notifications);
      setUnreadCount(data.unreadCount);
    } catch {
      // ignore background poll failures
    }
  }, []);

  const loadPushState = useCallback(async () => {
    try {
      const keyData = await apiFetch<{ configured: boolean; publicKey: string | null }>(
        '/api/push/vapid-public-key',
      );
      setPushConfigured(keyData.configured);
      setVapidPublicKey(keyData.publicKey);

      if ('serviceWorker' in navigator && 'PushManager' in window) {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        setPushSubscribed(Boolean(sub));
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
    void loadPushState();
    const timer = window.setInterval(() => {
      void loadNotifications();
    }, 30000);
    return () => window.clearInterval(timer);
  }, [loadNotifications, loadPushState]);

  const markRead = async (id: string) => {
    await apiFetch(`/api/notifications/${id}/read`, { method: 'POST', body: '{}' });
    await loadNotifications();
  };

  const markAllRead = async () => {
    await apiFetch('/api/notifications/read-all', { method: 'POST', body: '{}' });
    await loadNotifications();
  };

  const enableWebPush = async () => {
    setStatusMessage(null);
    if (!pushConfigured || !vapidPublicKey) {
      setStatusMessage(t.pushNotConfigured);
      return;
    }
    if (!('Notification' in window) || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      setStatusMessage(
        locale === 'ar'
          ? 'المتصفح الحالي لا يدعم إشعارات Web Push.'
          : 'Web Push is not supported in this browser.',
      );
      return;
    }

    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setStatusMessage(
          locale === 'ar' ? 'تم رفض إذن الإشعارات في المتصفح.' : 'Notification permission denied.',
        );
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      });
      const json = sub.toJSON();
      await apiFetch('/api/push/subscribe', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: json.endpoint,
          keys: json.keys,
        }),
      });
      setPushSubscribed(true);
      setStatusMessage(t.pushEnabled);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setStatusMessage(locale === 'ar' ? err.messageAr : err.messageEn);
      } else {
        setStatusMessage(locale === 'ar' ? 'تعذر تفعيل Web Push.' : 'Failed to enable Web Push.');
      }
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void loadNotifications();
        }}
        className="relative inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111a2e] p-2 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
        aria-label={t.notifications}
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -end-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-teal-600 px-1 text-[10px] font-bold text-white tabular-nums">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:end-0 top-16 sm:top-11 z-50 sm:w-96 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111a2e] shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <BellRing className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {t.notifications}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{t.markAllRead}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="border-b border-slate-200 dark:border-slate-800 px-4 py-2.5 bg-slate-50 dark:bg-[#0b1220]/70">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-slate-600 dark:text-slate-300">
                {pushSubscribed ? t.pushEnabled : t.enablePush}
              </span>
              {!pushSubscribed && (
                <button
                  type="button"
                  onClick={() => void enableWebPush()}
                  className="rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-teal-500 cursor-pointer shrink-0"
                >
                  {locale === 'ar' ? 'تفعيل' : 'Enable'}
                </button>
              )}
            </div>
            {(!pushConfigured || statusMessage) && (
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                {statusMessage || t.pushNotConfigured}
              </p>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                {t.noNotifications}
              </div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-3.5 transition-colors ${
                    n.is_read === 0 ? 'bg-teal-500/5' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {locale === 'ar' ? n.title_ar : n.title_en}
                    </div>
                    {n.is_read === 0 && (
                      <button
                        type="button"
                        onClick={() => void markRead(n.id)}
                        className="text-[11px] text-teal-600 dark:text-teal-400 hover:underline shrink-0 cursor-pointer"
                      >
                        {locale === 'ar' ? 'مقروء' : 'Read'}
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {locale === 'ar' ? n.body_ar : n.body_en}
                  </p>
                  <div className="mt-1.5 text-[10px] text-slate-400 tabular-nums">
                    {n.created_at.slice(0, 16).replace('T', ' ')}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
