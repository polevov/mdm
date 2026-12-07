import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, Eye, EyeOff, RefreshCw, Save, Terminal } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { OverviewStats } from '../shared/types';

interface EnrollViewProps {
  token: string;
  overview: OverviewStats;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

function hexToBase64Url(hex: string): string {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function extractPemBody(pem: string): string {
  return pem
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '')
    .trim();
}

export function EnrollView({ token, overview, onRefresh, onNotify }: EnrollViewProps) {
  const [publicUrl, setPublicUrl] = useState(overview.publicUrl);
  const [savingUrl, setSavingUrl] = useState(false);
  const [deviceType, setDeviceType] = useState<'urovo' | 'sunmi'>('urovo');
  const [deviceId, setDeviceId] = useState('TSD-01');

  const [wifiMode, setWifiMode] = useState<'EAP' | 'WPA' | 'NONE'>('EAP');
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiIdentity, setWifiIdentity] = useState('');
  const [wifiPassword, setWifiPassword] = useState('');
  const [showWifiPassword, setShowWifiPassword] = useState(false);
  const [wifiEapMethod, setWifiEapMethod] = useState<'PEAP' | 'TTLS'>('PEAP');
  const [wifiPhase2, setWifiPhase2] = useState<'MSCHAPV2' | 'PAP' | 'GTC'>('MSCHAPV2');
  const [wifiDomain, setWifiDomain] = useState('');
  const [wifiCaPem, setWifiCaPem] = useState('');
  const [wifiHidden, setWifiHidden] = useState(false);

  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setPublicUrl(overview.publicUrl);
  }, [overview.publicUrl]);

  const effectiveUrl = (publicUrl || overview.publicUrl).replace(/\/+$/, '');
  const apkUrl = `${effectiveUrl}/files/openmdm-launcher.apk`;
  const checksumBase64Url = overview.launcherApkSha256
    ? hexToBase64Url(overview.launcherApkSha256)
    : 'ПОСЛЕ_СБОРКИ_APK_ПОДСТАВИТСЯ_АВТОМАТИЧЕСКИ';

  const qrPayload: Record<string, unknown> = {
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME':
      'com.openmdm.launcher/.AdminReceiver',
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION': apkUrl,
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_CHECKSUM': checksumBase64Url,
    'android.app.extra.PROVISIONING_SKIP_ENCRYPTION': true,
    'android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED': true,
    'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE': {
      serverUrl: effectiveUrl,
      enrollmentToken: overview.enrollmentToken,
      deviceId: deviceId.trim() || 'TSD-01',
    },
  };

  if (wifiMode !== 'NONE' && wifiSsid.trim()) {
    qrPayload['android.app.extra.PROVISIONING_WIFI_SSID'] = wifiSsid.trim();
    if (wifiHidden) {
      qrPayload['android.app.extra.PROVISIONING_WIFI_HIDDEN'] = true;
    }
    if (wifiMode === 'EAP') {
      qrPayload['android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE'] = 'EAP';
      qrPayload['android.app.extra.PROVISIONING_WIFI_EAP_METHOD'] = wifiEapMethod;
      qrPayload['android.app.extra.PROVISIONING_WIFI_PHASE2_AUTH'] = wifiPhase2;
      if (wifiIdentity.trim()) {
        qrPayload['android.app.extra.PROVISIONING_WIFI_IDENTITY'] = wifiIdentity.trim();
      }
      if (wifiPassword) {
        qrPayload['android.app.extra.PROVISIONING_WIFI_PASSWORD'] = wifiPassword;
      }
      if (wifiDomain.trim()) {
        qrPayload['android.app.extra.PROVISIONING_WIFI_DOMAIN'] = wifiDomain.trim();
      }
      const caBody = extractPemBody(wifiCaPem);
      if (caBody) {
        qrPayload['android.app.extra.PROVISIONING_WIFI_CA_CERTIFICATE'] = caBody;
      }
    } else if (wifiMode === 'WPA') {
      if (wifiPassword) {
        qrPayload['android.app.extra.PROVISIONING_WIFI_PASSWORD'] = wifiPassword;
        qrPayload['android.app.extra.PROVISIONING_WIFI_SECURITY_TYPE'] = 'WPA';
      }
    }
  }

  const qrJson = JSON.stringify(qrPayload, null, 2);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(JSON.stringify(qrPayload), {
      width: 280,
      margin: 2,
      errorCorrectionLevel: 'L',
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [qrJson]);

  const handleSaveServerSettings = async (rotate = false) => {
    setSavingUrl(true);
    try {
      await apiRequest('/api/settings/server', token, {
        method: 'PUT',
        body: JSON.stringify({
          publicUrl: publicUrl.trim(),
          rotateEnrollmentToken: rotate,
        }),
      });
      await onRefresh();
      onNotify(rotate ? 'Токен подключения перегенерирован' : 'Публичный адрес сервера сохранён');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка сохранения настроек', 'err');
    } finally {
      setSavingUrl(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      onNotify('Не удалось скопировать в буфер обмена', 'err');
    }
  };

  const cleanDeviceId = deviceId.trim() || 'TSD-01';

  const adbScript = [
    '# 1. Установка подписанного APK рабочего стола OpenMDM',
    'adb install -r -g ./data/files/openmdm-launcher.apk',
    '',
    '# 2. Назначение Device Owner (на чистом ТСД без Google-аккаунтов)',
    'adb shell dpm set-device-owner com.openmdm.launcher/.AdminReceiver',
    '',
    '# 3. Права для мгновенного удалённого экрана и управления (без диалогов на ТСД)',
    'adb shell appops set com.openmdm.launcher PROJECT_MEDIA allow',
    'adb shell appops set com.openmdm.launcher ACCESS_RESTRICTED_SETTINGS allow',
    'adb shell pm grant com.openmdm.launcher android.permission.WRITE_SECURE_SETTINGS',
    'adb shell settings put secure enabled_accessibility_services com.openmdm.launcher/com.openmdm.launcher.RemoteControlAccessibilityService',
    'adb shell settings put secure accessibility_enabled 1',
    '',
    ...(deviceType === 'sunmi'
      ? [
          '# 4. Обязательные команды для Sunmi L2s (SunmiOS), чтобы лаунчер не сбрасывался после перезагрузки',
          '#    ВНИМАНИЕ: com.android.settings и com.sunmi.usercenter НЕ отключаем (иначе bootloop)!',
          'adb shell pm disable-user --user 0 com.sunmi.remotecontrol.pro',
          'adb shell settings put global custom_launcher com.openmdm.launcher',
          'adb shell settings put secure sysui_qs_tiles ""',
          '',
        ]
      : [
          '# 4. Очистка плиток верхней шторки на Urovo i6300 / i6310 (опционально)',
          'adb shell settings put secure sysui_qs_tiles ""',
          '',
        ]),
    '# 5. Передача адреса сервера, токена и ID устройства без ручного ввода на экране',
    `adb shell am broadcast -n com.openmdm.launcher/.ConfigReceiver \\`,
    `  --es serverUrl "${effectiveUrl}" \\`,
    `  --es enrollmentToken "${overview.enrollmentToken}" \\`,
    `  --es deviceId "${cleanDeviceId}"`,
    '',
    '# 6. Запуск рабочего стола OpenMDM',
    'adb shell am start -n com.openmdm.launcher/.MainActivity',
  ].join('\n');

  const dockerBuildSnippet = [
    '# 1. Собрать и подписать Android APK рабочий стол прямо в Docker (Android Studio не нужен)',
    'docker compose --profile build-apk run --rm apk-builder',
    '',
    '# 2. Запустить MDM-сервер на порту 7000',
    'docker compose up -d --build',
  ].join('\n');

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Адрес сервера для ТСД и токен агента
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Укажите IP-адрес или домен сервера в корпоративной сети, по которому терминалы смогут
              скачивать APK, файлы и синхронизироваться.
            </p>
          </div>
          {overview.launcherApkPresent && overview.launcherApkUrl ? (
            <a
              href={overview.launcherApkUrl}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Скачать openmdm-launcher.apk</span>
            </a>
          ) : (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
              APK ещё не собран — выполните команду сборки Docker ниже
            </div>
          )}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600">
              Публичный URL MDM-сервера
            </label>
            <div className="flex gap-2">
              <input
                type="url"
                value={publicUrl}
                onChange={(e) => setPublicUrl(e.target.value)}
                placeholder="http://192.168.10.50:7000"
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
              <button
                type="button"
                disabled={savingUrl}
                onClick={() => handleSaveServerSettings(false)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                <span>Сохранить</span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-600">
              Токен подключения агентов (X-Enrollment-Token)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={overview.enrollmentToken}
                className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono text-slate-700"
              />
              <button
                type="button"
                onClick={() => copyText('token', overview.enrollmentToken)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === 'token' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Копировать</span>
              </button>
              <button
                type="button"
                onClick={() => handleSaveServerSettings(true)}
                title="Сгенерировать новый токен"
                className="rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Способ 1. Установка через USB / ADB (Sunmi L2s и Urovo)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Подключите ТСД по кабелю и выполните команды ниже. После первого подключения агент
              автоматически применит профиль (включая корпоративный Wi-Fi WPA3-Enterprise).
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">Модель ТСД</label>
              <div className="grid grid-cols-2 gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-1">
                <button
                  type="button"
                  onClick={() => setDeviceType('urovo')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    deviceType === 'urovo'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Urovo i6300 / i6310
                </button>
                <button
                  type="button"
                  onClick={() => setDeviceType('sunmi')}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    deviceType === 'sunmi'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Sunmi L2s
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">
                ID устройства (например TSD-01)
              </label>
              <input
                type="text"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="relative rounded-lg border border-slate-800 bg-slate-950 p-4">
            <button
              type="button"
              onClick={() => copyText('adb', adbScript)}
              className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              {copiedKey === 'adb' ? (
                <>
                  <Check className="h-3 w-3 text-emerald-400" />
                  <span>Скопировано</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Копировать</span>
                </>
              )}
            </button>
            <pre className="overflow-x-auto pr-24 font-mono text-xs leading-relaxed text-slate-200">
              {adbScript}
            </pre>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Способ 2. QR-код Android Enterprise (поддерживает WPA3-Enterprise / 802.1X)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              На экране приветствия чистого Android тапните 6 раз — откроется сканер QR, который
              подключит корпоративный Wi-Fi, скачает APK и назначит Device Owner.
            </p>
          </div>

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-semibold text-slate-700">
                Настройка Wi-Fi внутри QR-кода
              </label>
              <select
                value={wifiMode}
                onChange={(e) => setWifiMode(e.target.value as 'EAP' | 'WPA' | 'NONE')}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
              >
                <option value="EAP">WPA3-Enterprise / 802.1X (EAP)</option>
                <option value="WPA">WPA2 / WPA3 Personal (PSK)</option>
                <option value="NONE">Не включать Wi-Fi в QR</option>
              </select>
            </div>

            {wifiMode !== 'NONE' && (
              <div className="space-y-2.5">
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-slate-600">
                      Wi-Fi SSID
                    </label>
                    <input
                      type="text"
                      value={wifiSsid}
                      onChange={(e) => setWifiSsid(e.target.value)}
                      placeholder="Corp_TSD_WiFi"
                      className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  {wifiMode === 'EAP' ? (
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-600">
                        Пользователь (Identity)
                      </label>
                      <input
                        type="text"
                        value={wifiIdentity}
                        onChange={(e) => setWifiIdentity(e.target.value)}
                        placeholder="tsd-user@corp.local"
                        className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-600">
                        Пароль Wi-Fi
                      </label>
                      <div className="relative">
                        <input
                          type={showWifiPassword ? 'text' : 'password'}
                          value={wifiPassword}
                          onChange={(e) => setWifiPassword(e.target.value)}
                          placeholder="••••••••"
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 pr-8 font-mono text-xs focus:border-blue-600 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowWifiPassword((v) => !v)}
                          className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                          aria-label={showWifiPassword ? 'Скрыть пароль' : 'Показать пароль'}
                        >
                          {showWifiPassword ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {wifiMode === 'EAP' && (
                  <>
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">
                          Пароль
                        </label>
                        <div className="relative">
                          <input
                            type={showWifiPassword ? 'text' : 'password'}
                            value={wifiPassword}
                            onChange={(e) => setWifiPassword(e.target.value)}
                            placeholder="••••••••"
                            className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 pr-8 font-mono text-xs focus:border-blue-600 focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setShowWifiPassword((v) => !v)}
                            className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label={showWifiPassword ? 'Скрыть пароль' : 'Показать пароль'}
                          >
                            {showWifiPassword ? (
                              <EyeOff className="h-3.5 w-3.5" />
                            ) : (
                              <Eye className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">
                          Метод EAP
                        </label>
                        <select
                          value={wifiEapMethod}
                          onChange={(e) => setWifiEapMethod(e.target.value as 'PEAP' | 'TTLS')}
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                        >
                          <option value="PEAP">PEAP</option>
                          <option value="TTLS">TTLS</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">
                          Phase 2
                        </label>
                        <select
                          value={wifiPhase2}
                          onChange={(e) =>
                            setWifiPhase2(e.target.value as 'MSCHAPV2' | 'PAP' | 'GTC')
                          }
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                        >
                          <option value="MSCHAPV2">MSCHAPV2</option>
                          <option value="PAP">PAP</option>
                          <option value="GTC">GTC</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">
                          Домен RADIUS (опц.)
                        </label>
                        <input
                          type="text"
                          value={wifiDomain}
                          onChange={(e) => setWifiDomain(e.target.value)}
                          placeholder="radius.corp.local"
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-600">
                          CA-сертификат PEM (опц.)
                        </label>
                        <input
                          type="text"
                          value={wifiCaPem}
                          onChange={(e) => setWifiCaPem(e.target.value)}
                          placeholder="-----BEGIN CERTIFICATE-----..."
                          className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                        />
                      </div>
                    </div>
                  </>
                )}

                <label className="inline-flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={wifiHidden}
                    onChange={(e) => setWifiHidden(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                  />
                  <span>Скрытая сеть (Hidden SSID)</span>
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <div className="rounded-xl border border-slate-200 bg-white p-3 shrink-0">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt="QR-код для Android Device Owner"
                  className="h-52 w-52 object-contain"
                />
              ) : (
                <div className="flex h-52 w-52 items-center justify-center text-xs text-slate-400 text-center px-3">
                  Слишком большой сертификат для QR — укажите CA в профиле конфигурации
                </div>
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-2 text-xs text-slate-600">
              <p className="font-medium text-slate-800">Параметры внутри QR:</p>
              <ul className="space-y-1 font-mono text-[11px] text-slate-600 break-all">
                <li>Admin: com.openmdm.launcher/.AdminReceiver</li>
                <li>APK: {apkUrl}</li>
                <li>ID: {cleanDeviceId}</li>
                {wifiMode !== 'NONE' && wifiSsid.trim() && (
                  <li>
                    Wi-Fi: {wifiSsid.trim()} (
                    {wifiMode === 'EAP' ? `${wifiEapMethod}/${wifiPhase2}` : 'WPA-PSK'})
                  </li>
                )}
              </ul>
              <button
                type="button"
                onClick={() => copyText('qrjson', qrJson)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                {copiedKey === 'qrjson' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Скопировать JSON QR-кода</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-slate-700" />
          <h3 className="text-sm font-semibold text-slate-900">
            Сборка подписанного APK и запуск сервера через Docker Compose
          </h3>
        </div>
        <p className="text-xs text-slate-500">
          В проекте уже лежат готовые исходники Android-лаунчера (
          <code className="font-mono">android-agent/</code>) и{' '}
          <code className="font-mono">Dockerfile.apk</code>. Выполните две команды на Linux-сервере
          — подписанный <code className="font-mono">openmdm-launcher.apk</code> автоматически
          окажется в <code className="font-mono">./data/files/openmdm-launcher.apk</code> и станет
          доступен по кнопке скачивания и в QR-коде.
        </p>
        <div className="relative rounded-lg border border-slate-800 bg-slate-950 p-4">
          <button
            type="button"
            onClick={() => copyText('docker', dockerBuildSnippet)}
            className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 cursor-pointer"
          >
            {copiedKey === 'docker' ? (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span>Скопировано</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                <span>Копировать</span>
              </>
            )}
          </button>
          <pre className="overflow-x-auto pr-24 font-mono text-xs leading-relaxed text-slate-200">
            {dockerBuildSnippet}
          </pre>
        </div>
      </div>
    </div>
  );
}
