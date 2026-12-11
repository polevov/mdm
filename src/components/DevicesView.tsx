import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Camera,
  Check,
  Clock,
  Copy,
  Download,
  File as FileIcon,
  Folder,
  FolderUp,
  Loader2,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  RotateCw,
  Settings,
  ShieldAlert,
  Terminal,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { RemoteControlPanel } from './RemoteControlPanel';
import { apiRequest, formatBytes, formatDateTime, isDeviceOnline } from '../lib/api';
import type {
  ConfigurationProfile,
  DeviceArtifact,
  DeviceCommand,
  DeviceCommandType,
  DeviceDirListing,
  DeviceLogEntry,
  DeviceRecord,
} from '../shared/types';

interface DevicesViewProps {
  token: string;
  devices: DeviceRecord[];
  configurations: ConfigurationProfile[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

interface DeviceDetailsState {
  device: DeviceRecord;
  controlConnected?: boolean;
  commands: DeviceCommand[];
  dirListings: DeviceDirListing[];
  artifacts: DeviceArtifact[];
  logs: DeviceLogEntry[];
}

const ADB_STORAGE_CMD =
  'adb shell appops set com.openmdm.launcher MANAGE_EXTERNAL_STORAGE allow';

type DetailTab = 'files' | 'screenshots' | 'logs';

function ScreenshotThumb({
  deviceId,
  artifact,
  token,
  onClick,
}: {
  deviceId: string;
  artifact: DeviceArtifact;
  token: string;
  onClick: (blobUrl: string) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    fetch(
      `/api/devices/${encodeURIComponent(deviceId)}/artifacts/${artifact.id}/download?inline=1`,
      {
        headers: { Authorization: `Bearer ${token}` },
      }
    )
      .then((res) => {
        if (!res.ok) throw new Error('HTTP error');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [deviceId, artifact.id, token]);

  return (
    <button
      type="button"
      onClick={() => src && onClick(src)}
      disabled={!src}
      className="group relative aspect-[9/16] w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-100 text-left cursor-pointer disabled:cursor-default"
    >
      {src ? (
        <img
          src={src}
          alt={`Скриншот ${formatDateTime(artifact.createdAt)}`}
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
        />
      ) : (
        <div className="flex h-full items-center justify-center text-xs text-slate-400">
          {failed ? 'Ошибка загрузки' : 'Загрузка...'}
        </div>
      )}
    </button>
  );
}

export function DevicesView({
  token,
  devices,
  configurations,
  onRefresh,
  onNotify,
}: DevicesViewProps) {
  const [search, setSearch] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [newId, setNewId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newConfigId, setNewConfigId] = useState<string>(
    configurations[0] ? String(configurations[0].id) : ''
  );

  const [selectedDetails, setSelectedDetails] = useState<DeviceDetailsState | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>('files');
  const [autoConnectRemote, setAutoConnectRemote] = useState(false);
  const [loadingDetails, setLoadingDetails] = useState(false);

  const [browsePath, setBrowsePath] = useState('/Download');
  const [manualFilePath, setManualFilePath] = useState('/Download/');
  const [loadingDir, setLoadingDir] = useState(false);
  const [busyFilePath, setBusyFilePath] = useState<string | null>(null);
  const [storageGranted, setStorageGranted] = useState<boolean>(true);
  const [copiedStorageAdb, setCopiedStorageAdb] = useState(false);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const [confirmDeleteDeviceId, setConfirmDeleteDeviceId] = useState<string | null>(null);
  const [confirmClearScreenshots, setConfirmClearScreenshots] = useState(false);
  const [confirmClearOwner, setConfirmClearOwner] = useState(false);
  const [lightbox, setLightbox] = useState<{
    artifact: DeviceArtifact;
    src: string;
  } | null>(null);

  const filtered = devices.filter((d) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      d.id.toLowerCase().includes(q) ||
      d.label.toLowerCase().includes(q) ||
      d.model.toLowerCase().includes(q) ||
      (d.configurationName || '').toLowerCase().includes(q)
    );
  });

  const fetchDetails = useCallback(
    async (deviceId: string, silent = false): Promise<DeviceDetailsState | null> => {
      if (!silent) setLoadingDetails(true);
      try {
        const data = await apiRequest<DeviceDetailsState>(
          `/api/devices/${encodeURIComponent(deviceId)}/details`,
          token
        );
        setSelectedDetails(data);
        return data;
      } catch (err) {
        if (!silent) {
          onNotify(err instanceof Error ? err.message : 'Ошибка загрузки карточки устройства', 'err');
        }
        return null;
      } finally {
        if (!silent) setLoadingDetails(false);
      }
    },
    [token, onNotify]
  );

  const selectedDeviceId = selectedDetails?.device.id ?? null;
  const hasPendingCommands = Boolean(
    selectedDetails?.commands.some((cmd) => cmd.status === 'pending')
  );

  // Fast auto-poll every 1.5s while queued fallback commands are pending
  useEffect(() => {
    if (!selectedDeviceId || !hasPendingCommands) return;
    const timer = setInterval(() => {
      fetchDetails(selectedDeviceId, true);
    }, 1500);
    return () => clearInterval(timer);
  }, [selectedDeviceId, hasPendingCommands, fetchDetails]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/api/devices', token, {
        method: 'POST',
        body: JSON.stringify({
          id: newId.trim(),
          label: newLabel.trim(),
          configurationId: newConfigId ? Number(newConfigId) : null,
        }),
      });
      setNewId('');
      setNewLabel('');
      setShowAdd(false);
      await onRefresh();
      onNotify('Устройство добавлено');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка добавления', 'err');
    }
  };

  const handleAssignConfig = async (device: DeviceRecord, configId: string) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(device.id)}`, token, {
        method: 'PUT',
        body: JSON.stringify({
          label: device.label,
          configurationId: configId ? Number(configId) : null,
        }),
      });
      await onRefresh();
      onNotify(`Профиль обновлён для ${device.id}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка обновления', 'err');
    }
  };

  const sendCommand = async (
    deviceId: string,
    command: DeviceCommandType,
    payload?: Record<string, unknown>,
    customNotice?: string
  ) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(deviceId)}/command`, token, {
        method: 'POST',
        body: JSON.stringify({ command, payload: payload || {} }),
      });
      onNotify(customNotice || `Команда ${command} поставлена в очередь для ${deviceId}`);
      if (selectedDetails?.device.id === deviceId) {
        await fetchDetails(deviceId, true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка отправки команды', 'err');
    }
  };

  const handleDeleteDevice = async (deviceId: string) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(deviceId)}`, token, {
        method: 'DELETE',
      });
      if (selectedDetails?.device.id === deviceId) setSelectedDetails(null);
      setConfirmDeleteDeviceId(null);
      await onRefresh();
      onNotify(`Устройство ${deviceId} удалено`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления', 'err');
    }
  };

  const loadDirLive = useCallback(
    async (deviceId: string, targetPath: string, quiet = false) => {
      const normalized = targetPath.trim().startsWith('/')
        ? targetPath.trim()
        : `/${targetPath.trim()}`;
      setBrowsePath(normalized);
      setLoadingDir(true);
      try {
        const res = await apiRequest<{
          mode: 'live' | 'queued';
          ok: boolean;
          storageGranted?: boolean;
          error?: string;
          dirListings?: DeviceDirListing[];
        }>(`/api/devices/${encodeURIComponent(deviceId)}/fs/list`, token, {
          method: 'POST',
          body: JSON.stringify({ path: normalized }),
        });

        if (typeof res.storageGranted === 'boolean') {
          setStorageGranted(res.storageGranted);
        }
        if (res.dirListings) {
          setSelectedDetails((prev) =>
            prev && prev.device.id === deviceId ? { ...prev, dirListings: res.dirListings! } : prev
          );
        }

        if (res.mode === 'live') {
          if (!res.ok) {
            onNotify(res.error || 'Папка не найдена или нет доступа', 'err');
          }
        } else if (!quiet) {
          onNotify(
            `Запрошен список /sdcard${normalized === '/' ? '' : normalized} (ожидает связи с устройством)`
          );
          await fetchDetails(deviceId, true);
        }
      } catch (err) {
        if (!quiet) {
          onNotify(err instanceof Error ? err.message : 'Ошибка чтения папки', 'err');
        }
      } finally {
        setLoadingDir(false);
      }
    },
    [token, onNotify, fetchDetails]
  );

  const handleOpenDetails = async (
    deviceId: string,
    tab: DetailTab = 'files',
    startRemote = false
  ) => {
    setDetailTab(tab);
    setAutoConnectRemote(startRemote);
    setConfirmDeletePath(null);
    setConfirmClearScreenshots(false);
    setStorageGranted(true);
    const data = await fetchDetails(deviceId, false);
    if (tab === 'files' && data?.controlConnected) {
      void loadDirLive(deviceId, browsePath, true);
    }
  };

  const handleRequestDir = async (targetPath: string) => {
    if (!selectedDetails) return;
    await loadDirLive(selectedDetails.device.id, targetPath, false);
  };

  const handleParentDir = () => {
    const clean = browsePath.replace(/\/+$/, '');
    if (!clean || clean === '/') {
      void handleRequestDir('/');
      return;
    }
    const idx = clean.lastIndexOf('/');
    const parent = idx <= 0 ? '/' : clean.slice(0, idx);
    void handleRequestDir(parent);
  };

  const handlePullFile = async (remotePath: string) => {
    if (!selectedDetails) return;
    const deviceId = selectedDetails.device.id;
    setBusyFilePath(remotePath);
    try {
      const res = await apiRequest<{
        mode: 'live' | 'queued';
        ok: boolean;
        message?: string;
        artifacts?: DeviceArtifact[];
      }>(`/api/devices/${encodeURIComponent(deviceId)}/fs/pull`, token, {
        method: 'POST',
        body: JSON.stringify({ path: remotePath }),
      });

      if (res.artifacts) {
        setSelectedDetails((prev) =>
          prev && prev.device.id === deviceId ? { ...prev, artifacts: res.artifacts! } : prev
        );
      }
      if (res.mode === 'live') {
        onNotify(
          res.message || (res.ok ? `Файл ${remotePath} загружен на сервер` : 'Ошибка скачивания'),
          res.ok ? 'ok' : 'err'
        );
      } else {
        onNotify(res.message || `Запрошено скачивание ${remotePath}`);
        await fetchDetails(deviceId, true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка скачивания файла', 'err');
    } finally {
      setBusyFilePath(null);
    }
  };

  const handleDeleteRemotePath = async (remotePath: string) => {
    if (!selectedDetails) return;
    const deviceId = selectedDetails.device.id;
    setConfirmDeletePath(null);
    setBusyFilePath(remotePath);
    try {
      const res = await apiRequest<{
        mode: 'live' | 'queued';
        ok: boolean;
        message?: string;
        dirListings?: DeviceDirListing[];
      }>(`/api/devices/${encodeURIComponent(deviceId)}/fs/delete`, token, {
        method: 'POST',
        body: JSON.stringify({ path: remotePath }),
      });

      if (res.dirListings) {
        setSelectedDetails((prev) =>
          prev && prev.device.id === deviceId ? { ...prev, dirListings: res.dirListings! } : prev
        );
      }
      if (res.mode === 'live') {
        onNotify(
          res.message || (res.ok ? `Удалено: ${remotePath}` : 'Ошибка удаления'),
          res.ok ? 'ok' : 'err'
        );
      } else {
        onNotify(res.message || `Команда удаления ${remotePath} поставлена в очередь`);
        await fetchDetails(deviceId, true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления файла', 'err');
    } finally {
      setBusyFilePath(null);
    }
  };

  const handleOpenStorageSettings = async () => {
    if (!selectedDetails) return;
    try {
      const res = await apiRequest<{ ok: boolean }>(
        `/api/devices/${encodeURIComponent(selectedDetails.device.id)}/fs/open-storage-settings`,
        token,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (res.ok) {
        onNotify(
          'На устройстве открыт экран «Доступ ко всем файлам» — включите тумблер для OpenMDM'
        );
      } else {
        onNotify('Устройство не подключено к каналу управления', 'err');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка отправки запроса', 'err');
    }
  };

  const handleCopyStorageAdb = async () => {
    try {
      await navigator.clipboard.writeText(ADB_STORAGE_CMD);
      setCopiedStorageAdb(true);
      setTimeout(() => setCopiedStorageAdb(false), 1800);
    } catch {
      onNotify('Не удалось скопировать команду', 'err');
    }
  };

  const handleDownloadArtifact = async (deviceId: string, artifact: DeviceArtifact) => {
    try {
      const res = await fetch(
        `/api/devices/${encodeURIComponent(deviceId)}/artifacts/${artifact.id}/download`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = artifact.originalName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Не удалось скачать файл', 'err');
    }
  };

  const handleDeleteArtifact = async (deviceId: string, artifactId: number) => {
    try {
      await apiRequest(
        `/api/devices/${encodeURIComponent(deviceId)}/artifacts/${artifactId}`,
        token,
        { method: 'DELETE' }
      );
      if (lightbox?.artifact.id === artifactId) setLightbox(null);
      await fetchDetails(deviceId, true);
      onNotify('Файл удалён с сервера');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления файла', 'err');
    }
  };

  const handleClearAllScreenshots = async (deviceId: string) => {
    try {
      const res = await apiRequest<{ deleted: number }>(
        `/api/devices/${encodeURIComponent(deviceId)}/artifacts?kind=screenshot`,
        token,
        { method: 'DELETE' }
      );
      setConfirmClearScreenshots(false);
      setLightbox(null);
      await fetchDetails(deviceId, true);
      onNotify(`Удалено скриншотов: ${res.deleted}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка очистки скриншотов', 'err');
    }
  };

  const currentListing =
    selectedDetails?.dirListings.find((l) => l.path === browsePath) ||
    selectedDetails?.dirListings[0] ||
    null;

  const pulledFiles = selectedDetails?.artifacts.filter((a) => a.kind === 'file') || [];
  const screenshots = selectedDetails?.artifacts.filter((a) => a.kind === 'screenshot') || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1 min-w-[240px] max-w-md">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск по ID, названию, модели или профилю..."
            className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
          />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onRefresh()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Обновить</span>
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Добавить ТСД</span>
          </button>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={handleCreate}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">Предварительная регистрация ТСД</h3>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="text-slate-400 hover:text-slate-700 cursor-pointer"
              aria-label="Закрыть форму"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">ID терминала</label>
              <input
                type="text"
                required
                value={newId}
                onChange={(e) => setNewId(e.target.value)}
                placeholder="например TSD-01"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">Описание / Зона</label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Зона приёмки, Склад №1"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-600">Конфигурация</label>
              <select
                value={newConfigId}
                onChange={(e) => setNewConfigId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="">Без профиля</option>
                {configurations.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer"
            >
              Сохранить
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900">Терминалы ещё не подключены</p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              Добавьте ТСД вручную выше или установите APK-агент из раздела «Подключение и сборка
              APK» — устройство зарегистрируется автоматически при первой синхронизации.
            </p>
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Устройство</th>
                <th className="px-4 py-3">Профиль</th>
                <th className="px-4 py-3">Статус защиты</th>
                <th className="px-4 py-3 text-right">Заряд</th>
                <th className="px-4 py-3">Последняя связь</th>
                <th className="px-4 py-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filtered.map((d) => {
                const online = isDeviceOnline(d.lastSeenAt);
                const isSelected = selectedDetails?.device.id === d.id;
                return (
                  <tr
                    key={d.id}
                    className={`transition-colors ${isSelected ? 'bg-slate-50' : 'hover:bg-slate-50/60'}`}
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => handleOpenDetails(d.id, 'files')}
                        className="text-left cursor-pointer group"
                      >
                        <div className="font-mono text-xs font-semibold text-slate-900 group-hover:text-blue-700">
                          {d.id}
                        </div>
                        <div className="text-xs text-slate-500">
                          {d.label || d.model || 'Ожидает первого подключения'}
                          {d.androidVersion ? ` · Android ${d.androidVersion}` : ''}
                        </div>
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <select
                        value={d.configurationId ? String(d.configurationId) : ''}
                        onChange={(e) => handleAssignConfig(d, e.target.value)}
                        aria-label={`Профиль для ${d.id}`}
                        className="max-w-[220px] truncate rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-600 focus:outline-none"
                      >
                        <option value="">Не назначен</option>
                        {configurations.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5 text-slate-600">
                        <span className={online ? 'font-semibold text-emerald-700' : 'text-slate-500'}>
                          {online ? 'Онлайн' : 'Оффлайн'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{d.isDeviceOwner ? 'DO' : 'Нет DO'}</span>
                        <span aria-hidden="true">·</span>
                        <span>{d.lockTaskActive ? 'Киоск ВКЛ' : 'Киоск ВЫКЛ'}</span>
                        {d.statusBarDisabled && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Шторка забл.</span>
                          </>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-700">
                      {d.batteryLevel !== null ? `${d.batteryLevel}%` : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-500">
                      {formatDateTime(d.lastSeenAt)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleOpenDetails(d.id, 'screenshots', true)}
                          title="Удалённое управление экраном"
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        >
                          <Monitor className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            handleOpenDetails(d.id, 'screenshots', false);
                            sendCommand(d.id, 'SCREENSHOT', {}, `Запрошен скриншот экрана ${d.id}`);
                          }}
                          title="Сделать скриншот экрана"
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        >
                          <Camera className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenDetails(d.id, 'files')}
                          title="Файлы, скриншоты и журнал"
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        >
                          <Terminal className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => sendCommand(d.id, 'SYNC')}
                          title="Принудительная синхронизация"
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => sendCommand(d.id, 'REBOOT')}
                          title="Перезагрузить ТСД"
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                        >
                          <RotateCw className="h-3.5 w-3.5" />
                        </button>
                        {confirmDeleteDeviceId === d.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDeleteDevice(d.id)}
                              className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-700 cursor-pointer"
                            >
                              Да
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteDeviceId(null)}
                              className="rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              Нет
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteDeviceId(d.id)}
                            title="Удалить устройство"
                            className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {selectedDetails && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Управление ТСД: <span className="font-mono">{selectedDetails.device.id}</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {selectedDetails.device.manufacturer} {selectedDetails.device.model} · IP{' '}
                {selectedDetails.device.ipAddress || '—'} · Wi-Fi{' '}
                {selectedDetails.device.wifiSsid || '—'} · Агент v
                {selectedDetails.device.agentVersion || '—'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDetailTab('screenshots');
                  setAutoConnectRemote(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <Monitor className="h-3.5 w-3.5" />
                <span>Удалённое управление</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDetailTab('screenshots');
                  sendCommand(
                    selectedDetails.device.id,
                    'SCREENSHOT',
                    {},
                    'Запрос на скриншот отправлен на терминал'
                  );
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>Скриншот</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  sendCommand(
                    selectedDetails.device.id,
                    'SYNC_TIME',
                    {},
                    'Запрос синхронизации времени отправлен на устройство'
                  )
                }
                title="Синхронизировать системное время устройства с сервером"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Clock className="h-3.5 w-3.5" />
                <span>Время</span>
              </button>
              <button
                type="button"
                onClick={() => sendCommand(selectedDetails.device.id, 'EXIT_KIOSK')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Unlock className="h-3.5 w-3.5" />
                <span>Разблокировать</span>
              </button>
              <button
                type="button"
                onClick={() => sendCommand(selectedDetails.device.id, 'ENTER_KIOSK')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>Включить киоск</span>
              </button>
              {selectedDetails.device.isDeviceOwner &&
                (confirmClearOwner ? (
                  <div className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs">
                    <span className="font-medium text-red-800 whitespace-nowrap">
                      Снять Device Owner?
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClearOwner(false);
                        sendCommand(
                          selectedDetails.device.id,
                          'CLEAR_DEVICE_OWNER',
                          {},
                          'Команда снятия Device Owner отправлена — после выполнения агент можно удалить'
                        );
                      }}
                      className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-700 cursor-pointer"
                    >
                      Да
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearOwner(false)}
                      className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      Нет
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearOwner(true)}
                    title="Снять права Device Owner, чтобы удалить OpenMDM без сброса устройства"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer whitespace-nowrap"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    <span>Снять Device Owner</span>
                  </button>
                ))}
              <button
                type="button"
                onClick={() => fetchDetails(selectedDetails.device.id, false)}
                title="Обновить данные карточки"
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClearOwner(false);
                  setSelectedDetails(null);
                }}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="Закрыть панель"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'files', label: `Файлы на ТСД (${pulledFiles.length})` },
                  { id: 'screenshots', label: `Экран и управление (${screenshots.length})` },
                  {
                    id: 'logs',
                    label: `Команды и журнал (${selectedDetails.commands.length})`,
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDetailTab(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    detailTab === tab.id
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            {hasPendingCommands && (
              <span className="text-xs text-slate-500">
                Ожидание выполнения команд на терминале (автообновление)...
              </span>
            )}
          </div>

          {loadingDetails ? (
            <p className="text-xs text-slate-500">Обновление данных...</p>
          ) : detailTab === 'files' ? (
            <div className="space-y-6">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-semibold text-slate-800">
                      Проводник памяти устройства (/sdcard)
                    </h4>
                    <span
                      className={`text-[11px] font-medium ${
                        selectedDetails.controlConnected ? 'text-emerald-700' : 'text-slate-400'
                      }`}
                    >
                      {selectedDetails.controlConnected ? '· прямой доступ' : '· через очередь'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {['/', '/Download', '/Documents', '/DCIM'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={loadingDir}
                        onClick={() => handleRequestDir(preset)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                {!storageGranted && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/90 p-3 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0">
                        <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <p className="text-xs font-semibold text-amber-950">
                            На Android 11+ не выдано право «Доступ ко всем файлам»
                          </p>
                          <p className="text-[11px] text-amber-900">
                            Без этого права Android скрывает не-медиа файлы (XML, JSON, CSV, APK) и
                            блокирует удаление. Откройте настройки на устройстве или выполните
                            команду ADB ниже.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={handleOpenStorageSettings}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Settings className="h-3.5 w-3.5" />
                        <span>Открыть доступ к файлам на ТСД</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200/80 bg-white px-2.5 py-1.5">
                      <code className="font-mono text-[11px] text-slate-800 break-all">
                        {ADB_STORAGE_CMD}
                      </code>
                      <button
                        type="button"
                        onClick={handleCopyStorageAdb}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
                      >
                        {copiedStorageAdb ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span>Скопировано</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Копировать</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRequestDir(browsePath);
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <button
                    type="button"
                    disabled={loadingDir}
                    onClick={handleParentDir}
                    title="На уровень выше"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                  >
                    <FolderUp className="h-3.5 w-3.5" />
                    <span>Вверх</span>
                  </button>
                  <input
                    type="text"
                    value={browsePath}
                    onChange={(e) => setBrowsePath(e.target.value)}
                    placeholder="/Download"
                    className="flex-1 min-w-[180px] rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={loadingDir}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 cursor-pointer whitespace-nowrap"
                  >
                    {loadingDir ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    <span>{loadingDir ? 'Чтение...' : 'Открыть'}</span>
                  </button>
                </form>

                {selectedDetails.dirListings.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                    <span>Недавние папки:</span>
                    {selectedDetails.dirListings.map((l) => (
                      <button
                        key={l.path}
                        type="button"
                        onClick={() => handleRequestDir(l.path)}
                        className={`rounded-md border px-2 py-0.5 font-mono cursor-pointer ${
                          currentListing?.path === l.path
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {l.path}
                      </button>
                    ))}
                  </div>
                )}

                {currentListing ? (
                  <div className="rounded-lg border border-slate-200 overflow-hidden">
                    <div className="flex items-center justify-between bg-slate-50 px-3 py-2 text-[11px] text-slate-500 border-b border-slate-200">
                      <span className="font-mono text-slate-700">
                        /sdcard{currentListing.path === '/' ? '' : currentListing.path}
                      </span>
                      <span className="font-mono tabular-nums">
                        {loadingDir
                          ? 'Обновление...'
                          : `Обновлено: ${formatDateTime(currentListing.updatedAt)}`}
                      </span>
                    </div>
                    {currentListing.entries.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">Папка пуста</div>
                    ) : (
                      <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                        {currentListing.entries.map((entry) => {
                          const isBusy = busyFilePath === entry.path;
                          return (
                            <div
                              key={entry.path}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-slate-50/70"
                            >
                              <div className="flex items-center gap-2 min-w-0 flex-1">
                                {entry.isDirectory ? (
                                  <button
                                    type="button"
                                    disabled={loadingDir}
                                    onClick={() => handleRequestDir(entry.path)}
                                    className="inline-flex items-center gap-2 font-medium text-slate-900 hover:text-blue-700 truncate cursor-pointer disabled:opacity-50"
                                  >
                                    <Folder className="h-4 w-4 text-slate-500 shrink-0" />
                                    <span className="truncate">{entry.name}</span>
                                  </button>
                                ) : (
                                  <div className="inline-flex items-center gap-2 text-slate-800 truncate">
                                    <FileIcon className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                                    <span className="truncate font-mono">{entry.name}</span>
                                  </div>
                                )}
                              </div>

                              <div className="flex items-center gap-3 shrink-0">
                                <span className="font-mono text-[11px] tabular-nums text-slate-500">
                                  {entry.isDirectory ? 'папка' : formatBytes(entry.size)}
                                </span>
                                {!entry.isDirectory && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handlePullFile(entry.path)}
                                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                                  >
                                    {isBusy ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Download className="h-3 w-3" />
                                    )}
                                    <span>{isBusy ? 'Загрузка...' : 'Забрать'}</span>
                                  </button>
                                )}
                                {confirmDeletePath === entry.path ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleDeleteRemotePath(entry.path)}
                                      className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50 cursor-pointer"
                                    >
                                      Удалить
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeletePath(null)}
                                      className="rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-100 cursor-pointer"
                                    >
                                      Отмена
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => setConfirmDeletePath(entry.path)}
                                    title="Удалить с устройства"
                                    className="rounded-md border border-slate-200 p-1 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50 cursor-pointer"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 text-xs text-slate-600">
                    {loadingDir
                      ? 'Чтение списка файлов с устройства...'
                      : 'Нажмите «Открыть» или выберите папку выше, чтобы мгновенно просмотреть файлы на устройстве.'}
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-3.5 space-y-2">
                  <div className="text-xs font-medium text-slate-700">
                    Прямое действие по точному пути (относительно /sdcard)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={manualFilePath}
                      onChange={(e) => setManualFilePath(e.target.value)}
                      placeholder="/Download/export.csv"
                      className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-blue-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handlePullFile(manualFilePath.trim())}
                      disabled={!manualFilePath.trim() || manualFilePath.trim() === '/'}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Скачать с ТСД</span>
                    </button>
                    {confirmDeletePath === `manual:${manualFilePath}` ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDeleteRemotePath(manualFilePath.trim())}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer"
                        >
                          Подтвердить удаление
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePath(null)}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                        >
                          Отмена
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeletePath(`manual:${manualFilePath}`)}
                        disabled={!manualFilePath.trim() || manualFilePath.trim() === '/'}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Удалить на ТСД</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <h4 className="text-xs font-semibold text-slate-800">
                  Файлы, скачанные с этого ТСД на сервер
                </h4>
                {pulledFiles.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Скачанных файлов с этого устройства пока нет. Нажмите «Забрать» рядом с нужным
                    файлом в проводнике выше.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {pulledFiles.map((art) => (
                      <div
                        key={art.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono font-semibold text-slate-900 truncate">
                            {art.originalName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500 truncate">
                            /sdcard{art.remotePath} · {formatBytes(art.fileSize)} ·{' '}
                            {formatDateTime(art.createdAt)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleDownloadArtifact(selectedDetails.device.id, art)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Скачать на ПК</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteArtifact(selectedDetails.device.id, art.id)}
                            title="Удалить копию с сервера"
                            className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : detailTab === 'screenshots' ? (
            <div className="space-y-6">
              <RemoteControlPanel
                deviceId={selectedDetails.device.id}
                token={token}
                autoConnect={autoConnectRemote}
                onSaveArchiveScreenshot={() =>
                  sendCommand(
                    selectedDetails.device.id,
                    'SCREENSHOT',
                    {},
                    'Команда создания скриншота поставлена в очередь'
                  )
                }
                onNotify={onNotify}
              />

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h4 className="text-xs font-semibold text-slate-800">
                    Архив скриншотов ({screenshots.length})
                  </h4>
                  <div className="flex flex-wrap items-center gap-2">
                    {screenshots.length > 0 &&
                      (confirmClearScreenshots ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleClearAllScreenshots(selectedDetails.device.id)}
                            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 cursor-pointer"
                          >
                            Удалить все ({screenshots.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmClearScreenshots(false)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                          >
                            Отмена
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmClearScreenshots(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Удалить все скриншоты</span>
                        </button>
                      ))}
                    <button
                      type="button"
                      onClick={() =>
                        sendCommand(
                          selectedDetails.device.id,
                          'SCREENSHOT',
                          {},
                          'Команда создания скриншота поставлена в очередь'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>Сделать скриншот</span>
                    </button>
                  </div>
                </div>

                {screenshots.length === 0 ? (
                  <div className="rounded-lg border border-slate-200 p-6 text-center text-xs text-slate-500">
                    Сохранённых скриншотов пока нет.
                  </div>
                ) : (
                  <div className="grid gap-4 grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
                    {screenshots.map((shot) => (
                      <div key={shot.id} className="space-y-1.5">
                        <ScreenshotThumb
                          deviceId={selectedDetails.device.id}
                          artifact={shot}
                          token={token}
                          onClick={(src) => setLightbox({ artifact: shot, src })}
                        />
                        <div className="flex items-center justify-between gap-1 text-[11px] text-slate-500">
                          <span className="font-mono tabular-nums truncate">
                            {formatDateTime(shot.createdAt)}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleDownloadArtifact(selectedDetails.device.id, shot)}
                              title="Скачать"
                              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer"
                            >
                              <Download className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteArtifact(selectedDetails.device.id, shot.id)}
                              title="Удалить"
                              className="rounded p-1 text-slate-500 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-2">
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-slate-700">Очередь команд</h4>
                {selectedDetails.commands.length === 0 ? (
                  <p className="text-xs text-slate-500">Команд пока не отправлялось.</p>
                ) : (
                  <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                    {selectedDetails.commands.map((cmd) => {
                      const pathArg =
                        typeof cmd.payload?.path === 'string' ? cmd.payload.path : null;
                      return (
                        <li key={cmd.id} className="px-3 py-2 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-medium text-slate-800 truncate">
                              {cmd.command}
                              {pathArg ? ` ${pathArg}` : ''}
                            </span>
                            <span
                              className={`font-mono text-[11px] tabular-nums shrink-0 ${
                                cmd.status === 'failed'
                                  ? 'text-red-600 font-semibold'
                                  : cmd.status === 'executed'
                                    ? 'text-emerald-700'
                                    : 'text-amber-700 font-semibold'
                              }`}
                            >
                              {cmd.status} · {formatDateTime(cmd.createdAt)}
                            </span>
                          </div>
                          {cmd.resultMessage && (
                            <p className="text-[11px] text-slate-500">{cmd.resultMessage}</p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-slate-700">Журнал агента</h4>
                {selectedDetails.logs.length === 0 ? (
                  <p className="text-xs text-slate-500">Записей в журнале пока нет.</p>
                ) : (
                  <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 rounded-lg border border-slate-200 text-xs">
                    {selectedDetails.logs.map((log) => (
                      <li key={log.id} className="px-3 py-2 space-y-0.5">
                        <div className="flex items-center justify-between text-[11px] text-slate-400">
                          <span
                            className={
                              log.level === 'ERROR'
                                ? 'font-semibold text-red-600'
                                : log.level === 'WARN'
                                  ? 'font-semibold text-amber-600'
                                  : 'font-medium text-slate-600'
                            }
                          >
                            {log.level}
                          </span>
                          <span className="font-mono tabular-nums">
                            {formatDateTime(log.createdAt)}
                          </span>
                        </div>
                        <p className="text-slate-700">{log.message}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {lightbox && selectedDetails && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="max-h-[92vh] max-w-3xl w-full rounded-xl border border-slate-200 bg-white p-4 space-y-3 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
              <div className="text-xs">
                <div className="font-semibold text-slate-900">
                  Скриншот {selectedDetails.device.id}
                </div>
                <div className="font-mono text-slate-500">
                  {formatDateTime(lightbox.artifact.createdAt)} ·{' '}
                  {formatBytes(lightbox.artifact.fileSize)}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handleDownloadArtifact(selectedDetails.device.id, lightbox.artifact)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Скачать</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleDeleteArtifact(selectedDetails.device.id, lightbox.artifact.id)
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Удалить</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLightbox(null)}
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                  aria-label="Закрыть просмотр"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto flex items-center justify-center bg-slate-100 rounded-lg p-2">
              <img
                src={lightbox.src}
                alt="Полноразмерный скриншот экрана ТСД"
                className="max-h-[75vh] w-auto object-contain rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
