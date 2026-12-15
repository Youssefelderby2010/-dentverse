import React, { useCallback, useEffect, useState } from 'react';
import { Globe, LogOut, Moon, Sun } from 'lucide-react';
import type { AuthUserContext, Locale } from './shared/types.ts';
import { BrandMark } from './client/components/BrandMark.tsx';
import { NotificationCenter } from './client/components/NotificationCenter.tsx';
import { OfflineIndicator, PWAInstallButton } from './client/components/PWAInstallButton.tsx';
import { apiFetch, setClientCsrfToken } from './client/lib/api.ts';
import { getDict } from './client/lib/i18n.ts';
import { AuthView } from './client/views/AuthView.tsx';
import { ClinicWorkspaceView } from './client/views/ClinicWorkspaceView.tsx';
import { PatientPortalView } from './client/views/PatientPortalView.tsx';
import { PlatformOwnerView } from './client/views/PlatformOwnerView.tsx';

export default function App() {
  const [locale, setLocale] = useState<Locale>(() => {
    try {
      return localStorage.getItem('dentverse_locale') === 'en' ? 'en' : 'ar';
    } catch {
      return 'ar';
    }
  });

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('dentverse_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [routePath, setRoutePath] = useState<string>(() => window.location.pathname || '/');
  const [user, setUser] = useState<AuthUserContext | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [bootstrapStatus, setBootstrapStatus] = useState({
    hasPlatformOwner: true,
    requiresSetupToken: false,
  });

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem('dentverse_locale', locale);
    } catch {
      // ignore storage failure
    }
  }, [locale]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('dentverse_theme', theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  useEffect(() => {
    const onPopState = () => setRoutePath(window.location.pathname || '/');
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
      setRoutePath(path);
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const status = await apiFetch<{
        hasPlatformOwner: boolean;
        requiresSetupToken: boolean;
      }>('/api/auth/bootstrap-status');
      setBootstrapStatus({
        hasPlatformOwner: status.hasPlatformOwner,
        requiresSetupToken: status.requiresSetupToken,
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const init = async () => {
      await loadBootstrap();
      try {
        const me = await apiFetch<{ csrfToken: string; user: AuthUserContext }>('/api/auth/me');
        setClientCsrfToken(me.csrfToken);
        setUser(me.user);
      } catch {
        setUser(null);
      } finally {
        setLoadingAuth(false);
      }
    };
    void init();
  }, [loadBootstrap]);

  const toggleLocale = async () => {
    const next: Locale = locale === 'ar' ? 'en' : 'ar';
    setLocale(next);
    if (user) {
      try {
        await apiFetch('/api/auth/preferences', {
          method: 'PATCH',
          body: JSON.stringify({ locale: next }),
        });
      } catch {
        // ignore preference persist failure
      }
    }
  };

  const handleLogout = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', body: '{}' });
    } finally {
      setClientCsrfToken(null);
      setUser(null);
      navigate('/');
    }
  };

  const t = getDict(locale);
  const isPublicDeepLink =
    routePath.startsWith('/clinic/') || routePath.startsWith('/invite/');

  return (
    <div className="min-h-screen bg-[#f8fafc] dark:bg-[#0b1220] text-slate-900 dark:text-slate-100 transition-colors">
      {/* Top Bar */}
      <header className="sticky top-0 z-40 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#0b1220]/90 backdrop-blur-md">
        <div className="mx-auto max-w-7xl px-4 h-14 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-2.5 text-start cursor-pointer"
          >
            <BrandMark className="w-8 h-8" />
            <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
              {t.brand}
            </span>
          </button>

          <div className="flex items-center gap-2">
            <PWAInstallButton locale={locale} />

            <button
              type="button"
              onClick={() => void toggleLocale()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title={t.language}
            >
              <Globe className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span>{locale === 'ar' ? 'EN' : 'عربي'}</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              className="inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              title={t.theme}
              aria-label={t.theme}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>

            {user && !isPublicDeepLink && (
              <>
                <NotificationCenter locale={locale} />
                <div className="hidden sm:flex items-center gap-2 px-2 text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-medium">{user.fullName}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t.signOut}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Main View */}
      {loadingAuth ? (
        <div className="mx-auto max-w-4xl px-4 py-16 text-center text-sm text-slate-500">
          {t.loading}
        </div>
      ) : isPublicDeepLink || !user ? (
        <AuthView
          locale={locale}
          routePath={routePath}
          onNavigate={navigate}
          onAuthenticated={(u) => {
            setUser(u);
            navigate('/');
          }}
          bootstrapStatus={bootstrapStatus}
          onReloadBootstrap={loadBootstrap}
        />
      ) : user.role === 'platform_owner' ? (
        <PlatformOwnerView locale={locale} user={user} />
      ) : user.role === 'patient' ? (
        <PatientPortalView locale={locale} user={user} />
      ) : (
        <ClinicWorkspaceView locale={locale} user={user} />
      )}

      <OfflineIndicator locale={locale} />
    </div>
  );
}
