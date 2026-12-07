import { useEffect, useState } from 'react';
import { Copy, Eye, EyeOff, Plus, Save, Trash2, Wifi } from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  ANDROID_RESTRICTIONS,
  type AppAction,
  type AppCatalogItem,
  type ConfigurationProfile,
  type ManagedFileItem,
  type WifiEnterpriseProfile,
} from '../shared/types';

interface ConfigsViewProps {
  token: string;
  configurations: ConfigurationProfile[];
  apps: AppCatalogItem[];
  files: ManagedFileItem[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

const DEFAULT_WIFI: WifiEnterpriseProfile = {
  enabled: false,
  ssid: '',
  securityType: 'WPA3_EAP',
  eapMethod: 'PEAP',
  phase2Auth: 'MSCHAPV2',
  identity: '',
  anonymousIdentity: '',
  password: '',
  domainSuffixMatch: '',
  caCertPem: '',
  hiddenSsid: false,
};

function withWifiDefaults(profile: ConfigurationProfile): ConfigurationProfile {
  return {
    ...structuredClone(profile),
    wifiConfig: {
      ...DEFAULT_WIFI,
      ...(profile.wifiConfig || {}),
    },
  };
}

export function ConfigsView({
  token,
  configurations,
  apps,
  files,
  onRefresh,
  onNotify,
}: ConfigsViewProps) {
  const [selectedId, setSelectedId] = useState<number | null>(
    configurations[0] ? configurations[0].id : null
  );
  const [draft, setDraft] = useState<ConfigurationProfile | null>(
    configurations[0] ? withWifiDefaults(configurations[0]) : null
  );
  const [saving, setSaving] = useState(false);
  const [cloning, setCloning] = useState(false);
  const [newName, setNewName] = useState('');
  const [showWifiPassword, setShowWifiPassword] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setConfirmDelete(false);
    setShowWifiPassword(false);
    if (!selectedId && configurations[0]) {
      setSelectedId(configurations[0].id);
      setDraft(withWifiDefaults(configurations[0]));
      return;
    }
    const found = configurations.find((c) => c.id === selectedId);
    if (found) {
      setDraft(withWifiDefaults(found));
    } else if (configurations[0]) {
      setSelectedId(configurations[0].id);
      setDraft(withWifiDefaults(configurations[0]));
    } else {
      setDraft(null);
    }
  }, [configurations, selectedId]);

  const handleCreate = async () => {
    const clean = newName.trim();
    if (!clean) return;
    try {
      const created = await apiRequest<ConfigurationProfile>('/api/configurations', token, {
        method: 'POST',
        body: JSON.stringify({
          name: clean,
          lockTaskMode: true,
          disableStatusBar: true,
          blockSettings: true,
          kioskHome: true,
          kioskSystemInfo: true,
          kioskGlobalActions: true,
          clearQuickSettingsTiles: true,
          syncTimeWithServer: true,
          timeZone: 'SERVER',
          adminPin: '2580',
          syncIntervalSec: 120,
          restrictions: ['no_safe_boot', 'no_factory_reset', 'no_add_user', 'no_modify_accounts'],
          wifiConfig: DEFAULT_WIFI,
        }),
      });
      setNewName('');
      await onRefresh();
      setSelectedId(created.id);
      onNotify(`Создан профиль «${clean}»`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка создания профиля', 'err');
    }
  };

  const handleClone = async (id: number) => {
    setCloning(true);
    try {
      const cloned = await apiRequest<ConfigurationProfile>(
        `/api/configurations/${id}/clone`,
        token,
        { method: 'POST', body: JSON.stringify({}) }
      );
      await onRefresh();
      setSelectedId(cloned.id);
      onNotify(`Создана копия профиля «${cloned.name}»`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка копирования профиля', 'err');
    } finally {
      setCloning(false);
    }
  };

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const saved = await apiRequest<
        ConfigurationProfile & { pushedDevices?: number; instantPushCount?: number }
      >(`/api/configurations/${draft.id}`, token, {
        method: 'PUT',
        body: JSON.stringify({
          name: draft.name,
          description: draft.description,
          lockTaskMode: draft.lockTaskMode,
          disableStatusBar: draft.disableStatusBar,
          blockSettings: draft.blockSettings,
          kioskHome: draft.kioskHome,
          kioskRecents: draft.kioskRecents,
          kioskNotifications: draft.kioskNotifications,
          kioskSystemInfo: draft.kioskSystemInfo,
          kioskGlobalActions: draft.kioskGlobalActions,
          sunmiCustomLauncher: draft.sunmiCustomLauncher,
          clearQuickSettingsTiles: draft.clearQuickSettingsTiles,
          disableSunmiRemoteControl: draft.disableSunmiRemoteControl,
          keepScreenOn: draft.keepScreenOn,
          syncTimeWithServer: draft.syncTimeWithServer,
          timeZone: draft.timeZone,
          syncIntervalSec: draft.syncIntervalSec,
          adminPin: draft.adminPin,
          restrictions: draft.restrictions,
          wifiConfig: draft.wifiConfig,
          apps: draft.apps.map((a) => ({
            appId: a.appId,
            action: a.action,
            showIcon: a.showIcon,
            autoStart: a.autoStart,
          })),
          files: draft.files.map((f) => ({
            fileId: f.fileId,
            devicePath: f.devicePath,
            overwrite: f.overwrite,
          })),
        }),
      });
      await onRefresh();
      const total = saved.pushedDevices ?? 0;
      const instant = saved.instantPushCount ?? 0;
      if (instant > 0) {
        onNotify(`Профиль сохранён и мгновенно отправлен на ${instant} из ${total} ТСД`);
      } else if (total > 0) {
        onNotify(`Профиль сохранён и поставлен в очередь на ${total} ТСД`);
      } else {
        onNotify('Профиль сохранён');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка сохранения', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await apiRequest(`/api/configurations/${id}`, token, { method: 'DELETE' });
      setConfirmDelete(false);
      await onRefresh();
      onNotify('Конфигурация удалена');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления', 'err');
    }
  };

  const updateWifi = (patch: Partial<WifiEnterpriseProfile>) => {
    if (!draft) return;
    setDraft({
      ...draft,
      wifiConfig: {
        ...draft.wifiConfig,
        ...patch,
      },
    });
  };

  const toggleRestriction = (key: string) => {
    if (!draft) return;
    const exists = draft.restrictions.includes(key);
    setDraft({
      ...draft,
      restrictions: exists
        ? draft.restrictions.filter((r) => r !== key)
        : [...draft.restrictions, key],
    });
  };

  const toggleAppInProfile = (app: AppCatalogItem) => {
    if (!draft) return;
    const exists = draft.apps.some((a) => a.appId === app.id);
    if (exists) {
      setDraft({ ...draft, apps: draft.apps.filter((a) => a.appId !== app.id) });
    } else {
      setDraft({
        ...draft,
        apps: [
          ...draft.apps,
          {
            appId: app.id,
            pkg: app.pkg,
            name: app.name,
            versionName: app.versionName,
            versionCode: app.versionCode,
            isSystem: app.isSystem,
            fileName: app.fileName,
            sha256: app.sha256,
            downloadUrl: app.downloadUrl,
            action: app.fileName ? 'install' : 'allow',
            showIcon: true,
            autoStart: false,
          },
        ],
      });
    }
  };

  const updateAppAssignment = (
    appId: number,
    patch: Partial<{ action: AppAction; showIcon: boolean; autoStart: boolean }>
  ) => {
    if (!draft) return;
    setDraft({
      ...draft,
      apps: draft.apps.map((a) => (a.appId === appId ? { ...a, ...patch } : a)),
    });
  };

  const toggleFileInProfile = (file: ManagedFileItem) => {
    if (!draft) return;
    const exists = draft.files.some((f) => f.fileId === file.id);
    if (exists) {
      setDraft({ ...draft, files: draft.files.filter((f) => f.fileId !== file.id) });
    } else {
      setDraft({
        ...draft,
        files: [
          ...draft.files,
          {
            fileId: file.id,
            name: file.name,
            fileName: file.fileName,
            sha256: file.sha256,
            devicePath: file.devicePath,
            overwrite: file.overwrite,
            downloadUrl: file.downloadUrl,
          },
        ],
      });
    }
  };

  const isEapMode =
    draft?.wifiConfig.securityType === 'WPA3_EAP' || draft?.wifiConfig.securityType === 'WPA2_EAP';

  return (
    <div className="grid gap-6 lg:grid-cols-[280px_1fr] items-start">
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-slate-900">Профили устройств</h2>
          <p className="text-xs text-slate-500">
            Создавайте отдельные профили для разных моделей ТСД и зон работы
          </p>
        </div>

        <ul className="space-y-1">
          {configurations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={`w-full rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer ${
                  selectedId === c.id
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <div className="text-xs font-semibold truncate">{c.name}</div>
                <div
                  className={`mt-0.5 text-[11px] tabular-nums ${
                    selectedId === c.id ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {c.deviceCount} ТСД · {c.apps.length} прил. · {c.files.length} файл.
                  {c.wifiConfig?.enabled && c.wifiConfig?.ssid ? ' · Wi-Fi' : ''}
                </div>
              </button>
            </li>
          ))}
        </ul>

        <div className="border-t border-slate-100 pt-3 space-y-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Название нового профиля..."
            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-blue-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleCreate}
            disabled={!newName.trim()}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Создать профиль</span>
          </button>
        </div>
      </div>

      {draft ? (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="flex-1 min-w-[240px] space-y-2">
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="w-full text-lg font-bold tracking-tight text-slate-900 border-b border-transparent focus:border-blue-600 focus:outline-none pb-0.5"
                />
                <input
                  type="text"
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  placeholder="Краткое описание профиля..."
                  className="w-full text-xs text-slate-600 border-b border-transparent focus:border-blue-600 focus:outline-none pb-0.5"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={cloning}
                  onClick={() => handleClone(draft.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>{cloning ? 'Копирование...' : 'Дублировать'}</span>
                </button>
                {confirmDelete ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleDelete(draft.id)}
                      className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer whitespace-nowrap"
                    >
                      Подтвердить удаление
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-lg border border-slate-300 px-2.5 py-2 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                    >
                      Отмена
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Удалить</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleSave}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                >
                  <Save className="h-3.5 w-3.5" />
                  <span>{saving ? 'Сохранение...' : 'Сохранить профиль'}</span>
                </button>
              </div>
            </div>

            <div className="space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">
                Киоск-режим и блокировка интерфейса (без ограничений)
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  {
                    key: 'lockTaskMode' as const,
                    label: 'Мульти-киоск (Android Lock Task Mode)',
                    hint: 'Запирает ТСД внутри рабочего стола OpenMDM и разрешённых приложений',
                  },
                  {
                    key: 'disableStatusBar' as const,
                    label: 'Физически отключить шторку уведомлений',
                    hint: 'Вызывает DevicePolicyManager.setStatusBarDisabled(true)',
                  },
                  {
                    key: 'blockSettings' as const,
                    label: 'Блокировать системные Настройки',
                    hint: 'Запрещает вход в com.android.settings (без отключения пакета и без бутлупа)',
                  },
                  {
                    key: 'kioskHome' as const,
                    label: 'Разрешить кнопку «Домой» в киоске',
                    hint: 'Возвращает из запущенных рабочих программ обратно на рабочий стол OpenMDM',
                  },
                  {
                    key: 'kioskRecents' as const,
                    label: 'Разрешить кнопку «Недавние»',
                    hint: 'Обычно выключено, чтобы не переключаться на посторонние окна',
                  },
                  {
                    key: 'kioskSystemInfo' as const,
                    label: 'Показывать часы, Wi-Fi и батарею сверху',
                    hint: 'LOCK_TASK_FEATURE_SYSTEM_INFO (информация без вытягивания шторки)',
                  },
                  {
                    key: 'kioskNotifications' as const,
                    label: 'Показывать уведомления в киоске',
                    hint: 'Отключите для полной тишины на рабочем месте',
                  },
                  {
                    key: 'keepScreenOn' as const,
                    label: 'Не гасить экран при работе от зарядки',
                    hint: 'Полезно для стационарных стоек и погрузчиков',
                  },
                  {
                    key: 'syncTimeWithServer' as const,
                    label: 'Синхронизировать время с MDM-сервером',
                    hint: 'Автоматически выставляет системные часы устройства по серверу (Android 9+)',
                  },
                ].map((opt) => (
                  <label
                    key={opt.key}
                    className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 cursor-pointer hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={draft[opt.key]}
                      onChange={(e) => setDraft({ ...draft, [opt.key]: e.target.checked })}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                    />
                    <span className="space-y-0.5">
                      <span className="block text-xs font-semibold text-slate-800">{opt.label}</span>
                      <span className="block text-[11px] text-slate-500">{opt.hint}</span>
                    </span>
                  </label>
                ))}
              </div>

              <div className="grid gap-4 pt-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Пароль / PIN разблокировки ТСД
                  </label>
                  <input
                    type="text"
                    maxLength={32}
                    value={draft.adminPin}
                    onChange={(e) => setDraft({ ...draft, adminPin: e.target.value })}
                    placeholder="2580 или буквенный пароль"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                  />
                  <p className="text-[11px] text-slate-500">
                    5 тапов или долгое удержание заголовка на ТСД открывают Настройки и все
                    приложения.
                  </p>
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Интервал синхронизации (сек.)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={3600}
                    value={draft.syncIntervalSec}
                    onChange={(e) =>
                      setDraft({ ...draft, syncIntervalSec: Number(e.target.value || 120) })
                    }
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Часовой пояс устройства
                  </label>
                  <select
                    value={draft.timeZone || ''}
                    onChange={(e) => setDraft({ ...draft, timeZone: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                  >
                    <option value="">Не менять (оставить как на ТСД)</option>
                    <option value="SERVER">Как на MDM-сервере</option>
                    <option value="Europe/Kaliningrad">Europe/Kaliningrad (UTC+2)</option>
                    <option value="Europe/Moscow">Europe/Moscow (UTC+3)</option>
                    <option value="Europe/Samara">Europe/Samara (UTC+4)</option>
                    <option value="Asia/Yekaterinburg">Asia/Yekaterinburg (UTC+5)</option>
                    <option value="Asia/Omsk">Asia/Omsk (UTC+6)</option>
                    <option value="Asia/Novosibirsk">Asia/Novosibirsk (UTC+7)</option>
                    <option value="Asia/Krasnoyarsk">Asia/Krasnoyarsk (UTC+7)</option>
                    <option value="Asia/Irkutsk">Asia/Irkutsk (UTC+8)</option>
                    <option value="Asia/Yakutsk">Asia/Yakutsk (UTC+9)</option>
                    <option value="Asia/Vladivostok">Asia/Vladivostok (UTC+10)</option>
                    <option value="UTC">UTC</option>
                  </select>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-6 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.sunmiCustomLauncher}
                    onChange={(e) =>
                      setDraft({ ...draft, sunmiCustomLauncher: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>Патч SunmiOS (custom_launcher)</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.clearQuickSettingsTiles}
                    onChange={(e) =>
                      setDraft({ ...draft, clearQuickSettingsTiles: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>Очистить плитки шторки (sysui_qs_tiles)</span>
                </label>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Wifi className="h-4 w-4 text-slate-700" />
                  <h3 className="text-sm font-semibold text-slate-900">
                    Корпоративный Wi-Fi (WPA3-Enterprise / 802.1X EAP)
                  </h3>
                </div>
                <p className="text-xs text-slate-500">
                  Агент OpenMDM автоматически применяет корпоративный профиль Wi-Fi на терминалах
                  (устанавливает CA-сертификат через Device Owner, добавляет WPA3-Enterprise /
                  WPA2-Enterprise сеть с логином и паролем).
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={draft.wifiConfig.enabled}
                  onChange={(e) => updateWifi({ enabled: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600"
                />
                <span>Настраивать Wi-Fi из профиля</span>
              </label>
            </div>

            {draft.wifiConfig.enabled && (
              <div className="space-y-4 border-t border-slate-100 pt-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Имя сети (SSID)
                    </label>
                    <input
                      type="text"
                      value={draft.wifiConfig.ssid}
                      onChange={(e) => updateWifi({ ssid: e.target.value })}
                      placeholder="Corp_TSD_WiFi"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-slate-700">Тип защиты</label>
                    <select
                      value={draft.wifiConfig.securityType}
                      onChange={(e) =>
                        updateWifi({
                          securityType: e.target.value as WifiEnterpriseProfile['securityType'],
                        })
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
                    >
                      <option value="WPA3_EAP">WPA3-Enterprise (802.1X EAP)</option>
                      <option value="WPA2_EAP">WPA2-Enterprise (802.1X EAP)</option>
                      <option value="WPA2_PSK">WPA2 / WPA3 Personal (PSK)</option>
                    </select>
                  </div>

                  <div className="flex items-end pb-2">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.wifiConfig.hiddenSsid}
                        onChange={(e) => updateWifi({ hiddenSsid: e.target.checked })}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600"
                      />
                      <span>Скрытая сеть (Hidden SSID)</span>
                    </label>
                  </div>
                </div>

                {isEapMode ? (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Метод EAP
                        </label>
                        <select
                          value={draft.wifiConfig.eapMethod}
                          onChange={(e) =>
                            updateWifi({
                              eapMethod: e.target.value as WifiEnterpriseProfile['eapMethod'],
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        >
                          <option value="PEAP">PEAP</option>
                          <option value="TTLS">TTLS</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Аутентификация Phase 2
                        </label>
                        <select
                          value={draft.wifiConfig.phase2Auth}
                          onChange={(e) =>
                            updateWifi({
                              phase2Auth: e.target.value as WifiEnterpriseProfile['phase2Auth'],
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        >
                          <option value="MSCHAPV2">MSCHAPV2</option>
                          <option value="PAP">PAP</option>
                          <option value="GTC">GTC</option>
                          <option value="NONE">NONE</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Пользователь (Identity)
                        </label>
                        <input
                          type="text"
                          value={draft.wifiConfig.identity}
                          onChange={(e) => updateWifi({ identity: e.target.value })}
                          placeholder="tsd-user@corp.local"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">Пароль</label>
                        <div className="relative">
                          <input
                            type={showWifiPassword ? 'text' : 'password'}
                            value={draft.wifiConfig.password}
                            onChange={(e) => updateWifi({ password: e.target.value })}
                            placeholder="••••••••"
                            className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-9 text-sm font-mono focus:border-blue-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowWifiPassword((v) => !v)}
                            className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label={showWifiPassword ? 'Скрыть пароль' : 'Показать пароль'}
                          >
                            {showWifiPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Домен RADIUS-сервера (Domain Suffix Match, рек. для Android 11+)
                        </label>
                        <input
                          type="text"
                          value={draft.wifiConfig.domainSuffixMatch}
                          onChange={(e) => updateWifi({ domainSuffixMatch: e.target.value })}
                          placeholder="radius.corp.local"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Анонимный идентификатор (Anonymous Identity, опц.)
                        </label>
                        <input
                          type="text"
                          value={draft.wifiConfig.anonymousIdentity}
                          onChange={(e) => updateWifi({ anonymousIdentity: e.target.value })}
                          placeholder="anonymous@corp.local"
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-xs font-medium text-slate-700">
                        Корневой CA-сертификат RADIUS в формате PEM (опц., устанавливается тихо
                        через Device Owner)
                      </label>
                      <textarea
                        rows={4}
                        value={draft.wifiConfig.caCertPem}
                        onChange={(e) => updateWifi({ caCertPem: e.target.value })}
                        placeholder={'-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----'}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="max-w-sm space-y-1">
                    <label className="block text-xs font-medium text-slate-700">
                      Пароль Wi-Fi (PSK)
                    </label>
                    <div className="relative">
                      <input
                        type={showWifiPassword ? 'text' : 'password'}
                        value={draft.wifiConfig.password}
                        onChange={(e) => updateWifi({ password: e.target.value })}
                        placeholder="••••••••"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 pr-9 text-sm font-mono focus:border-blue-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowWifiPassword((v) => !v)}
                        className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                        aria-label={showWifiPassword ? 'Скрыть пароль' : 'Показать пароль'}
                      >
                        {showWifiPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Разрешённые и устанавливаемые приложения
              </h3>
              <p className="text-xs text-slate-500">
                Все отмеченные приложения автоматически попадают в белый список Lock Task Mode.
              </p>
            </div>

            <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
              {apps.map((app) => {
                const assigned = draft.apps.find((a) => a.appId === app.id);
                return (
                  <div
                    key={app.id}
                    className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <label className="flex items-start gap-3 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={Boolean(assigned)}
                        onChange={() => toggleAppInProfile(app)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                      />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-slate-900 truncate">
                          {app.name}
                        </span>
                        <span className="block font-mono text-[11px] text-slate-500 truncate">
                          {app.pkg} · v{app.versionName}
                          {app.fileName ? ' · APK на сервере' : ' · системное / предустановлено'}
                        </span>
                        {assigned && app.fileName && assigned.action === 'allow' && (
                          <span className="block text-[11px] text-amber-700 mt-0.5">
                            APK загружен — выберите «Тихая установка / обновление», чтобы установить его на устройство
                          </span>
                        )}
                        {assigned && !app.fileName && assigned.action === 'install' && (
                          <span className="block text-[11px] text-amber-700 mt-0.5">
                            Для установки загрузите APK-файл в разделе «Приложения»
                          </span>
                        )}
                      </span>
                    </label>

                    {assigned && (
                      <div className="flex flex-wrap items-center gap-3 pl-7 sm:pl-0 shrink-0">
                        <select
                          value={assigned.action}
                          onChange={(e) =>
                            updateAppAssignment(app.id, { action: e.target.value as AppAction })
                          }
                          className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800"
                        >
                          <option value="allow">Разрешить</option>
                          <option value="install">Тихая установка / обновление</option>
                          <option value="hide">Скрыть пакет (hide)</option>
                          <option value="uninstall">Удалить с ТСД</option>
                        </select>
                        <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={assigned.showIcon}
                            onChange={(e) =>
                              updateAppAssignment(app.id, { showIcon: e.target.checked })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                          />
                          <span>Иконка</span>
                        </label>
                        <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap">
                          <input
                            type="checkbox"
                            checked={assigned.autoStart}
                            onChange={(e) =>
                              updateAppAssignment(app.id, { autoStart: e.target.checked })
                            }
                            className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                          />
                          <span>Автозапуск</span>
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Автоматическая доставка файлов на ТСД
              </h3>
              <p className="text-xs text-slate-500">
                Агент сверяет SHA-256 и автоматически скачивает свежую версию выбранных файлов в
                указанный путь относительно /sdcard.
              </p>
            </div>

            {files.length === 0 ? (
              <p className="text-xs text-slate-500">
                Загрузите нужные конфигурации, профили сканера или сертификаты в разделе «Файлы»,
                чтобы привязать их к профилю.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                {files.map((file) => {
                  const assigned = draft.files.find((f) => f.fileId === file.id);
                  return (
                    <div
                      key={file.id}
                      className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <label className="flex items-start gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(assigned)}
                          onChange={() => toggleFileInProfile(file)}
                          className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
                        />
                        <span>
                          <span className="block text-xs font-semibold text-slate-900">
                            {file.name}
                          </span>
                          <span className="block font-mono text-[11px] text-slate-500">
                            {file.fileName}
                          </span>
                        </span>
                      </label>

                      {assigned && (
                        <div className="flex items-center gap-3 pl-7 sm:pl-0">
                          <input
                            type="text"
                            value={assigned.devicePath}
                            onChange={(e) =>
                              setDraft({
                                ...draft,
                                files: draft.files.map((f) =>
                                  f.fileId === file.id ? { ...f, devicePath: e.target.value } : f
                                ),
                              })
                            }
                            className="w-56 rounded-md border border-slate-200 px-2.5 py-1 font-mono text-xs text-slate-800"
                          />
                          <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer whitespace-nowrap">
                            <input
                              type="checkbox"
                              checked={assigned.overwrite}
                              onChange={(e) =>
                                setDraft({
                                  ...draft,
                                  files: draft.files.map((f) =>
                                    f.fileId === file.id
                                      ? { ...f, overwrite: e.target.checked }
                                      : f
                                  ),
                                })
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                            />
                            <span>Перезапись</span>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Системные ограничения Android (UserManager)
              </h3>
              <p className="text-xs text-slate-500">
                Применяются напрямую через DevicePolicyManager.addUserRestriction().
              </p>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {ANDROID_RESTRICTIONS.map((r) => (
                <label
                  key={r.key}
                  className="flex items-start gap-2.5 rounded-lg border border-slate-100 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={draft.restrictions.includes(r.key)}
                    onChange={() => toggleRestriction(r.key)}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                  />
                  <span>
                    <span className="block font-medium text-slate-800">{r.label}</span>
                    <span className="block font-mono text-[11px] text-slate-400">
                      {r.key} · {r.group}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-sm text-slate-500">
          Создайте первую конфигурацию слева.
        </div>
      )}
    </div>
  );
}
