import { useState, type FormEvent } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode,
  Loader2,
  Package,
  Pencil,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest, formatBytes } from '../lib/api';
import type { AppCatalogItem, ManagedFileItem } from '../shared/types';

interface AppsViewProps {
  token: string;
  apps: AppCatalogItem[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

export function AppsView({ token, apps, onRefresh, onNotify }: AppsViewProps) {
  const [editingApp, setEditingApp] = useState<AppCatalogItem | null>(null);
  const [name, setName] = useState('');
  const [pkg, setPkg] = useState('');
  const [versionName, setVersionName] = useState('1.0');
  const [versionCode, setVersionCode] = useState('1');
  const [apkFile, setApkFile] = useState<File | null>(null);
  const [apkInspecting, setApkInspecting] = useState(false);
  const [apkInspectNote, setApkInspectNote] = useState<string | null>(null);
  const [removeApk, setRemoveApk] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const resetForm = () => {
    setEditingApp(null);
    setName('');
    setPkg('');
    setVersionName('1.0');
    setVersionCode('1');
    setApkFile(null);
    setApkInspectNote(null);
    setRemoveApk(false);
    setFileInputKey((k) => k + 1);
  };

  const startEdit = (app: AppCatalogItem) => {
    setEditingApp(app);
    setName(app.name);
    setPkg(app.pkg);
    setVersionName(app.versionName || '1.0');
    setVersionCode(String(app.versionCode || 1));
    setApkFile(null);
    setApkInspectNote(null);
    setRemoveApk(false);
    setFileInputKey((k) => k + 1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleApkSelected = async (file: File | null) => {
    setApkFile(file);
    setApkInspectNote(null);
    if (!file) return;
    setRemoveApk(false);

    setApkInspecting(true);
    try {
      const fd = new FormData();
      fd.append('apk', file);
      const meta = await apiRequest<{
        pkg: string | null;
        name: string | null;
        versionName: string | null;
        versionCode: number | null;
      }>('/api/apps/inspect-apk', token, {
        method: 'POST',
        body: fd,
      });

      const fileStem = file.name.replace(/\.apk$/i, '').replace(/[_-]+/g, ' ').trim();
      const extractedName = (meta.name || '').trim() || fileStem;
      const extractedPkg = (meta.pkg || '').trim();
      const extractedVerName = (meta.versionName || '').trim();
      const extractedVerCode = meta.versionCode ? String(meta.versionCode) : '';

      if (editingApp) {
        if (extractedVerName) setVersionName(extractedVerName);
        if (extractedVerCode) setVersionCode(extractedVerCode);
        if (extractedPkg && !pkg.trim()) setPkg(extractedPkg);
        if (extractedName && !name.trim()) setName(extractedName);
        if (extractedPkg && pkg.trim() && extractedPkg !== pkg.trim()) {
          setApkInspectNote(
            `Внимание: в APK указан пакет ${extractedPkg}, а в карточке — ${pkg.trim()}`
          );
        } else {
          setApkInspectNote(
            `Считано из APK: v${extractedVerName || versionName} (${extractedVerCode || versionCode})`
          );
        }
      } else {
        if (extractedName) setName(extractedName);
        if (extractedPkg) setPkg(extractedPkg);
        if (extractedVerName) setVersionName(extractedVerName);
        if (extractedVerCode) setVersionCode(extractedVerCode);
        setApkInspectNote(
          `Автозаполнено из APK: ${extractedPkg || 'пакет не найден'}${
            extractedVerName ? ` · v${extractedVerName}` : ''
          }${extractedVerCode ? ` (${extractedVerCode})` : ''}`
        );
      }

      onNotify(`Данные считаны из APK${extractedPkg ? `: ${extractedPkg}` : ''}`);
    } catch (err) {
      const fileStem = file.name.replace(/\.apk$/i, '').replace(/[_-]+/g, ' ').trim();
      if (!editingApp && !name.trim() && fileStem) {
        setName(fileStem);
      }
      setApkInspectNote('Не удалось автоматически прочитать манифест — заполните поля вручную');
      onNotify(
        err instanceof Error ? err.message : 'Не удалось прочитать метаданные APK',
        'err'
      );
    } finally {
      setApkInspecting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('name', name.trim());
      fd.append('pkg', pkg.trim());
      fd.append('versionName', versionName.trim() || '1.0');
      fd.append('versionCode', versionCode.trim() || '1');

      if (editingApp) {
        if (removeApk && !apkFile) {
          fd.append('removeApk', 'true');
        }
        if (apkFile) {
          fd.append('apk', apkFile);
        }

        const result = await apiRequest<
          AppCatalogItem & { pushedDevices?: number; instantPushCount?: number }
        >(`/api/apps/${editingApp.id}`, token, {
          method: 'PUT',
          body: fd,
        });

        resetForm();
        await onRefresh();
        if ((result.instantPushCount ?? 0) > 0) {
          onNotify(
            `Приложение обновлено и отправлено на ${result.instantPushCount} подключ. ТСД`
          );
        } else if ((result.pushedDevices ?? 0) > 0) {
          onNotify(
            `Приложение обновлено (поставлено в очередь синхронизации для ${result.pushedDevices} ТСД)`
          );
        } else {
          onNotify('Изменения приложения сохранены');
        }
      } else {
        fd.append('isSystem', apkFile ? 'false' : 'true');
        if (apkFile) {
          fd.append('apk', apkFile);
        }

        await apiRequest('/api/apps', token, {
          method: 'POST',
          body: fd,
        });

        resetForm();
        await onRefresh();
        onNotify('Приложение сохранено в каталоге');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка сохранения приложения', 'err');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (app: AppCatalogItem) => {
    try {
      await apiRequest(`/api/apps/${app.id}`, token, { method: 'DELETE' });
      if (editingApp?.id === app.id) {
        resetForm();
      }
      await onRefresh();
      onNotify(`Удалено приложение ${app.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления', 'err');
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSubmit}
        className={`rounded-xl border bg-white p-6 space-y-5 ${
          editingApp ? 'border-blue-300 ring-1 ring-blue-100' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              {editingApp
                ? `Редактирование приложения: ${editingApp.name}`
                : 'Добавить APK-пакет или системное приложение'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {editingApp
                ? 'Измените название, пакет, версию или прикрепите новый APK. После сохранения обновление автоматически отправится на подключённые ТСД с этим приложением.'
                : 'Укажите название, ID пакета и при необходимости прикрепите .apk — агент тихо установит или обновит его на всех ТСД в выбранных профилях.'}
            </p>
          </div>
          {editingApp && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
              <span>Отменить редактирование</span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50/70 px-4 py-3">
          <label className="inline-flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium hover:bg-slate-100">
              {apkInspecting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600" />
              ) : (
                <Upload className="h-3.5 w-3.5 text-slate-600" />
              )}
              <span>
                {apkInspecting
                  ? 'Чтение манифеста APK...'
                  : apkFile
                    ? apkFile.name
                    : editingApp?.fileName
                      ? 'Заменить .apk (автообновление версии)'
                      : 'Выбрать .apk — поля заполнятся автоматически'}
              </span>
            </span>
            <input
              key={fileInputKey}
              type="file"
              accept=".apk,application/vnd.android.package-archive"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0] || null;
                void handleApkSelected(file);
              }}
            />
            {apkFile && (
              <span className="font-mono text-slate-500 tabular-nums">
                {formatBytes(apkFile.size)}
              </span>
            )}
          </label>

          {apkInspectNote && (
            <span className="text-xs font-medium text-slate-700">{apkInspectNote}</span>
          )}

          {editingApp?.fileName && !apkFile && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={removeApk}
                onChange={(e) => setRemoveApk(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span>Открепить текущий APK ({formatBytes(editingApp.fileSize)})</span>
            </label>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">Название</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Мобильный клиент / WMS"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">
              ID пакета (Package ID)
            </label>
            <input
              type="text"
              required
              value={pkg}
              onChange={(e) => setPkg(e.target.value)}
              placeholder="com.example.wms"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">
              Версия (versionName)
            </label>
            <input
              type="text"
              value={versionName}
              onChange={(e) => setVersionName(e.target.value)}
              placeholder="2.4.0"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">
              Код версии (versionCode)
            </label>
            <input
              type="number"
              min={1}
              value={versionCode}
              onChange={(e) => setVersionCode(e.target.value)}
              placeholder="24"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {editingApp && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Отмена
            </button>
          )}
          <button
            type="submit"
            disabled={submitting || apkInspecting}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {editingApp ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
            <span>
              {submitting
                ? 'Сохранение...'
                : editingApp
                  ? 'Сохранить изменения'
                  : 'Сохранить в каталог'}
            </span>
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="px-4 py-3">Приложение</th>
              <th className="px-4 py-3">Пакет</th>
              <th className="px-4 py-3">Версия</th>
              <th className="px-4 py-3">Источник</th>
              <th className="px-4 py-3 text-right">Размер</th>
              <th className="px-4 py-3 text-right">Действия</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {apps.map((app) => {
              const isEditing = editingApp?.id === app.id;
              return (
                <tr
                  key={app.id}
                  className={isEditing ? 'bg-blue-50/50' : 'hover:bg-slate-50/60'}
                >
                  <td className="px-4 py-3 font-medium text-slate-900 text-xs">
                    <div className="flex items-center gap-2">
                      <Package className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      <span>{app.name}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-600">{app.pkg}</td>
                  <td className="px-4 py-3 font-mono text-xs tabular-nums text-slate-600">
                    {app.versionName} <span className="text-slate-400">({app.versionCode})</span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">
                    {app.fileName ? 'APK на сервере' : 'Системное / предустановлено'}
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-500">
                    {formatBytes(app.fileSize)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => startEdit(app)}
                        title="Редактировать приложение"
                        className={`rounded-md border p-1.5 cursor-pointer ${
                          isEditing
                            ? 'border-blue-300 bg-blue-100 text-blue-800'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      {app.downloadUrl && (
                        <a
                          href={app.downloadUrl}
                          className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          title="Скачать APK"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => handleDelete(app)}
                        title="Удалить из каталога"
                        className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

interface FilesViewProps {
  token: string;
  files: ManagedFileItem[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

export function FilesView({ token, files, onRefresh, onNotify }: FilesViewProps) {
  const [name, setName] = useState('');
  const [devicePath, setDevicePath] = useState('/Download/');
  const [description, setDescription] = useState('');
  const [overwrite, setOverwrite] = useState(true);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      onNotify('Выберите файл для загрузки', 'err');
      return;
    }
    setSubmitting(true);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('name', name.trim() || selectedFile.name);
      fd.append('devicePath', devicePath.trim());
      fd.append('description', description.trim());
      fd.append('overwrite', overwrite ? 'true' : 'false');

      await apiRequest('/api/files', token, {
        method: 'POST',
        body: fd,
      });

      setName('');
      setDevicePath('/Download/');
      setDescription('');
      setSelectedFile(null);
      await onRefresh();
      onNotify('Файл загружен. Теперь привяжите его в нужном профиле конфигурации.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка загрузки файла', 'err');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (file: ManagedFileItem) => {
    try {
      await apiRequest(`/api/files/${file.id}`, token, { method: 'DELETE' });
      await onRefresh();
      onNotify(`Файл ${file.name} удалён`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка удаления', 'err');
    }
  };

  const copyUrl = async (file: ManagedFileItem) => {
    try {
      await navigator.clipboard.writeText(file.downloadUrl);
      setCopiedId(file.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      onNotify('Не удалось скопировать ссылку', 'err');
    }
  };

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleUpload}
        className="rounded-xl border border-slate-200 bg-white p-6 space-y-5"
      >
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Загрузить файл для автоматической доставки на ТСД
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Агент OpenMDM сравнивает SHA-256 файла на сервере и на терминале и автоматически кладёт
            свежую копию в{' '}
            <code className="font-mono text-slate-700">/sdcard{devicePath || '/Download/...'}</code>.
            Подходит для любых XML/JSON/INI-конфигураций, профилей сканера и сертификатов.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">Название</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Конфигурация терминала"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">
              Путь на ТСД (относительно /sdcard)
            </label>
            <input
              type="text"
              required
              value={devicePath}
              onChange={(e) => setDevicePath(e.target.value)}
              placeholder="/Download/config.xml"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono focus:border-blue-600 focus:outline-none"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-xs font-medium text-slate-600">Комментарий</label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Настройки сканера или рабочего ПО"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-medium hover:bg-slate-100">
                <Upload className="h-3.5 w-3.5 text-slate-600" />
                <span>{selectedFile ? selectedFile.name : 'Выбрать файл (XML, JSON, PEM и др.)'}</span>
              </span>
              <input
                type="file"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  setSelectedFile(f);
                  if (f) {
                    if (!name.trim()) setName(f.name);
                    if (!devicePath.trim() || devicePath === '/Download/') {
                      setDevicePath(`/Download/${f.name}`);
                    }
                  }
                }}
              />
            </label>

            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={overwrite}
                onChange={(e) => setOverwrite(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <span>Перезаписывать на ТСД при изменении SHA-256</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={submitting || !selectedFile}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{submitting ? 'Загрузка...' : 'Загрузить файл'}</span>
          </button>
        </div>
      </form>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        {files.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-slate-900">Файлов пока нет</p>
            <p className="text-xs text-slate-500">
              Загрузите любые файлы настроек выше — после привязки к профилю терминалы
              автоматически скачают их в указанную папку.
            </p>
          </div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="px-4 py-3">Файл</th>
                <th className="px-4 py-3">Путь на ТСД</th>
                <th className="px-4 py-3">SHA-256</th>
                <th className="px-4 py-3 text-right">Размер</th>
                <th className="px-4 py-3 text-right">Действия</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {files.map((file) => (
                <tr key={file.id} className="hover:bg-slate-50/60">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 text-xs font-medium text-slate-900">
                      <FileCode className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                      <span>{file.name}</span>
                    </div>
                    {file.description && (
                      <div className="text-[11px] text-slate-500 pl-5">{file.description}</div>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-700">
                    /sdcard{file.devicePath}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                    {file.sha256.slice(0, 16)}…
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-500">
                    {formatBytes(file.fileSize)}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => copyUrl(file)}
                        title="Скопировать прямую HTTP-ссылку"
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                      >
                        {copiedId === file.id ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span>Скопировано</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>URL</span>
                          </>
                        )}
                      </button>
                      <a
                        href={file.downloadUrl}
                        className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        title="Скачать файл"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </a>
                      <button
                        type="button"
                        onClick={() => handleDelete(file)}
                        title="Удалить файл"
                        className="rounded-md border border-slate-200 p-1.5 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
