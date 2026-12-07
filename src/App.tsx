import { useCallback, useEffect, useState } from 'react';
import {
  FileCode,
  LogOut,
  Package,
  QrCode,
  Shield,
  Sliders,
  Smartphone,
} from 'lucide-react';
import { AppsView, FilesView } from './components/AppsFilesView';
import { AuthGate } from './components/AuthGate';
import { ConfigsView } from './components/ConfigsView';
import { DevicesView } from './components/DevicesView';
import { EnrollView } from './components/EnrollView';
import { apiRequest } from './lib/api';
import type {
  AppCatalogItem,
  ConfigurationProfile,
  DeviceRecord,
  ManagedFileItem,
  OverviewStats,
} from './shared/types';

type TabId = 'devices' | 'configs' | 'apps' | 'files' | 'enroll';

const NAV_ITEMS: Array<{ id: TabId; label: string; icon: typeof Smartphone }> = [
  { id: 'devices', label: 'Терминалы (ТСД)', icon: Smartphone },
  { id: 'configs', label: 'Конфигурации и киоск', icon: Sliders },
  { id: 'apps', label: 'Приложения и APK', icon: Package },
  { id: 'files', label: 'Файлы для ТСД', icon: FileCode },
  { id: 'enroll', label: 'Подключение и сборка APK', icon: QrCode },
];

export function App() {
  const [authStatus, setAuthStatus] = useState<{
    loading: boolean;
    initialized: boolean;
    envManaged: boolean;
  }>({ loading: true, initialized: true, envManaged: false });

  // Restored from HttpOnly session cookie on reload via /api/auth/status
  const [token, setToken] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>('devices');

  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [configurations, setConfigurations] = useState<ConfigurationProfile[]>([]);
  const [apps, setApps] = useState<AppCatalogItem[]>([]);
  const [files, setFiles] = useState<ManagedFileItem[]>([]);

  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);

  const notify = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
    }, 3500);
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', token, { method: 'POST' });
    } catch {
      // ignore
    } finally {
      setToken(null);
    }
  }, [token]);

  useEffect(() => {
    apiRequest<{
      initialized: boolean;
      envManaged: boolean;
      authenticated?: boolean;
      token?: string | null;
    }>('/api/auth/status', null)
      .then((res) => {
        if (res.authenticated && res.token) {
          setToken(res.token);
        }
        setAuthStatus({
          loading: false,
          initialized: res.initialized,
          envManaged: res.envManaged,
        });
      })
      .catch(() =>
        setAuthStatus({ loading: false, initialized: true, envManaged: false })
      );
  }, []);

  const refreshAll = useCallback(async () => {
    if (!token) return;
    try {
      const [ov, dev, cfg, appList, fileList] = await Promise.all([
        apiRequest<OverviewStats>('/api/overview', token),
        apiRequest<DeviceRecord[]>('/api/devices', token),
        apiRequest<ConfigurationProfile[]>('/api/configurations', token),
        apiRequest<AppCatalogItem[]>('/api/apps', token),
        apiRequest<ManagedFileItem[]>('/api/files', token),
      ]);
      setOverview(ov);
      setDevices(dev);
      setConfigurations(cfg);
      setApps(appList);
      setFiles(fileList);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Ошибка загрузки данных';
      if (message.includes('авторизация') || message.includes('401')) {
        setToken(null);
      } else {
        notify(message, 'err');
      }
    }
  }, [token, notify]);

  useEffect(() => {
    if (token) {
      refreshAll();
    }
  }, [token, refreshAll]);

  if (authStatus.loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Загрузка OpenMDM...
      </div>
    );
  }

  if (!token) {
    return (
      <AuthGate
        initialized={authStatus.initialized}
        envManaged={authStatus.envManaged}
        onAuthenticated={(newToken) => {
          setAuthStatus((prev) => ({ ...prev, initialized: true }));
          setToken(newToken);
        }}
      />
    );
  }

  const currentNav = NAV_ITEMS.find((item) => item.id === activeTab) || NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-r border-slate-200 bg-white flex flex-col">
        <div className="px-5 py-5 border-b border-slate-200 flex items-center justify-between lg:block">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900 text-white shrink-0">
              <Shield className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <div className="text-sm font-bold tracking-tight text-slate-900">OpenMDM</div>
              <div className="text-[11px] text-slate-500">Unrestricted EMM</div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="lg:hidden inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Выйти</span>
          </button>
        </div>

        <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto flex-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`inline-flex items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block border-t border-slate-200 p-4 space-y-3">
          <div className="text-[11px] leading-relaxed text-slate-500">
            Без платных ограничений: Lock Task Mode, WPA3-Enterprise Wi-Fi, удалённые файлы и
            скриншоты.
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Выйти из панели</span>
          </button>
        </div>
      </aside>

      <main className="flex-1 min-w-0">
        <header className="border-b border-slate-200 bg-white px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">{currentNav.label}</h1>
            <p className="text-xs text-slate-500">
              Централизованное управление корпоративными Android-устройствами
            </p>
          </div>
          {overview && (
            <div className="font-mono text-xs text-slate-500 truncate max-w-xs sm:max-w-md">
              {overview.publicUrl}
            </div>
          )}
        </header>

        <div className="mx-auto max-w-7xl px-6 py-6 space-y-6">
          {overview && (
            <section
              aria-label="Сводка"
              className="grid grid-cols-2 gap-4 lg:grid-cols-4"
            >
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Всего ТСД / Онлайн</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">
                  {overview.totalDevices}{' '}
                  <span className="text-sm font-medium text-emerald-700">
                    / {overview.onlineDevices} онлайн
                  </span>
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Профили киоска</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">
                  {overview.configurationsCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Приложений в каталоге</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">
                  {overview.appsCount}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Файлов для доставки</div>
                <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-slate-900">
                  {overview.filesCount}
                </div>
              </div>
            </section>
          )}

          {activeTab === 'devices' && (
            <DevicesView
              token={token}
              devices={devices}
              configurations={configurations}
              onRefresh={refreshAll}
              onNotify={notify}
            />
          )}

          {activeTab === 'configs' && (
            <ConfigsView
              token={token}
              configurations={configurations}
              apps={apps}
              files={files}
              onRefresh={refreshAll}
              onNotify={notify}
            />
          )}

          {activeTab === 'apps' && (
            <AppsView
              token={token}
              apps={apps}
              onRefresh={refreshAll}
              onNotify={notify}
            />
          )}

          {activeTab === 'files' && (
            <FilesView
              token={token}
              files={files}
              onRefresh={refreshAll}
              onNotify={notify}
            />
          )}

          {activeTab === 'enroll' && overview && (
            <EnrollView
              token={token}
              overview={overview}
              onRefresh={refreshAll}
              onNotify={notify}
            />
          )}
        </div>
      </main>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-sm ${
            toast.type === 'err'
              ? 'border-red-200 bg-red-50 text-red-800'
              : 'border-slate-800 bg-slate-900 text-white'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default App;
