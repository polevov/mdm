import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import http from 'http';
import multer from 'multer';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  attachRemoteControlWs,
  isDeviceControlConnected,
  pushCommandToDevice,
  pushSyncToDevice,
  pushSyncToDevices,
  requestDeviceFsRpc,
  sendControlMessage,
} from './src/server/remoteControl.ts';
import { parseApkMetadata } from './src/server/apkParser.ts';
import {
  claimInitialAdminPassword,
  clearSessionCookie,
  createSessionToken,
  getEnrollmentToken,
  getSessionCookieToken,
  isAdminInitialized,
  isEnvPasswordConfigured,
  requireAdmin,
  setSessionCookie,
  verifyAdminPassword,
  verifyEnrollmentToken,
  verifySessionToken,
} from './src/server/auth.ts';
import {
  ARTIFACTS_DIR,
  DATA_DIR,
  db,
  FILES_DIR,
  getConfigurationById,
  getMeta,
  listApps,
  listConfigurations,
  listDeviceArtifacts,
  listDeviceCommands,
  listDeviceDirListings,
  listDeviceLogs,
  listDevices,
  listManagedFiles,
  normalizeWifiConfig,
  setMeta,
} from './src/server/db.ts';
import type { OverviewStats } from './src/shared/types.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '5mb' }));

function resolvePublicBaseUrl(req: express.Request): string {
  const saved = getMeta('public_url');
  if (saved && /^https?:\/\//i.test(saved)) {
    return saved.replace(/\/+$/, '');
  }
  if (process.env.MDM_PUBLIC_URL && /^https?:\/\//i.test(process.env.MDM_PUBLIC_URL)) {
    return process.env.MDM_PUBLIC_URL.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function resolveAgentBaseUrl(req: express.Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const reqHost = ((req.headers['x-forwarded-host'] as string) || req.get('host') || '').trim();
  if (reqHost && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqHost)) {
    return `${proto}://${reqHost}`.replace(/\/+$/, '');
  }
  return resolvePublicBaseUrl(req);
}

function sanitizeFileName(raw: string): string {
  const base = path.basename(raw).replace(/[^a-zA-Z0-9._-]/g, '_');
  if (!base || base === '.' || base === '..') {
    return `file_${Date.now()}`;
  }
  return base;
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function resolveConfinedFile(fileName: string): string | null {
  const safeBase = path.basename(fileName);
  const fullPath = path.resolve(FILES_DIR, safeBase);
  if (!fullPath.startsWith(FILES_DIR + path.sep)) {
    return null;
  }
  return fullPath;
}

function resolveConfinedArtifact(fileName: string): string | null {
  const safeBase = path.basename(fileName);
  const fullPath = path.resolve(ARTIFACTS_DIR, safeBase);
  if (!fullPath.startsWith(ARTIFACTS_DIR + path.sep)) {
    return null;
  }
  return fullPath;
}

function validateRemoteDevicePath(raw: unknown, allowRoot: boolean): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.length > 512) return null;
  if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes('\\')) return null;
  const normalized = trimmed.replace(/\/+/g, '/');
  if (!allowRoot && (normalized === '/' || normalized.length < 2)) return null;
  return normalized;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(FILES_DIR, { recursive: true });
    cb(null, FILES_DIR);
  },
  filename: (_req, file, cb) => {
    const clean = sanitizeFileName(file.originalname);
    const ext = path.extname(clean);
    const stem = path.basename(clean, ext);
    const finalName = `${stem}_${Date.now()}${ext}`;
    cb(null, finalName);
  },
});

const artifactStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
    cb(null, ARTIFACTS_DIR);
  },
  filename: (_req, file, cb) => {
    const clean = sanitizeFileName(file.originalname);
    const ext = path.extname(clean).slice(0, 12);
    const rand = crypto.randomBytes(6).toString('hex');
    cb(null, `${Date.now()}_${rand}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 500 * 1024 * 1024, // 500 MB
  },
});

const artifactUpload = multer({
  storage: artifactStorage,
  limits: {
    fileSize: 200 * 1024 * 1024, // 200 MB for pulled device files & screenshots
  },
});

// ---------------------------------------------------------------------------
// Public static file download for Android agents (/files/:filename)
// ---------------------------------------------------------------------------
app.get('/files/:filename', (req, res) => {
  const fullPath = resolveConfinedFile(req.params.filename);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Файл не найден' });
    return;
  }
  const safeBase = path.basename(fullPath);
  if (safeBase.startsWith('.') || /\.(jks|keystore|p12|pass|key)$/i.test(safeBase)) {
    res.status(403).json({ error: 'Доступ запрещён' });
    return;
  }
  if (safeBase.endsWith('.apk')) {
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
  }
  res.setHeader('Content-Disposition', `attachment; filename="${safeBase}"`);
  res.sendFile(fullPath);
});

// ---------------------------------------------------------------------------
// Admin Authentication (first-run setup + HttpOnly cookie + Bearer session token)
// ---------------------------------------------------------------------------
app.get('/api/auth/status', (req, res) => {
  const cookieToken = getSessionCookieToken(req);
  const valid = Boolean(cookieToken && verifySessionToken(cookieToken));
  if (cookieToken && !valid) {
    clearSessionCookie(req, res);
  }
  res.json({
    initialized: isAdminInitialized(),
    envManaged: isEnvPasswordConfigured(),
    authenticated: valid,
    token: valid ? cookieToken : null,
  });
});

app.post('/api/auth/setup', (req, res) => {
  const { password, rememberMe } = req.body as { password?: string; rememberMe?: boolean };
  if (typeof password !== 'string' || password.length < 6) {
    res.status(400).json({ error: 'Пароль администратора должен содержать минимум 6 символов' });
    return;
  }
  if (!claimInitialAdminPassword(password)) {
    res.status(409).json({ error: 'Пароль администратора уже задан' });
    return;
  }
  const remember = rememberMe !== false;
  const token = createSessionToken(remember);
  setSessionCookie(req, res, token, remember);
  res.status(201).json({ token });
});

app.post('/api/auth/login', (req, res) => {
  const { password, rememberMe } = req.body as { password?: string; rememberMe?: boolean };
  if (!isAdminInitialized()) {
    res.status(400).json({ error: 'Сначала задайте пароль администратора' });
    return;
  }
  if (typeof password !== 'string' || !verifyAdminPassword(password)) {
    res.status(401).json({ error: 'Неверный пароль администратора' });
    return;
  }
  const remember = rememberMe !== false;
  const token = createSessionToken(remember);
  setSessionCookie(req, res, token, remember);
  res.json({ token });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Protected Admin API
// ---------------------------------------------------------------------------
app.get('/api/overview', requireAdmin, async (req, res) => {
  const baseUrl = resolvePublicBaseUrl(req);
  const devices = listDevices();
  const fiveMinutesAgo = Date.now() - 5 * 60 * 1000;
  const onlineDevices = devices.filter(
    (d) => d.lastSeenAt && new Date(d.lastSeenAt + 'Z').getTime() >= fiveMinutesAgo
  ).length;

  const launcherPath = resolveConfinedFile('openmdm-launcher.apk');
  let launcherApkPresent = false;
  let launcherApkSha256: string | null = null;
  let launcherApkUrl: string | null = null;
  if (launcherPath && fs.existsSync(launcherPath)) {
    launcherApkPresent = true;
    launcherApkSha256 = await computeFileSha256(launcherPath);
    launcherApkUrl = `${baseUrl}/files/openmdm-launcher.apk`;
  }

  const stats: OverviewStats = {
    totalDevices: devices.length,
    onlineDevices,
    configurationsCount: (db.prepare('SELECT COUNT(*) AS c FROM configurations').get() as { c: number }).c,
    appsCount: (db.prepare('SELECT COUNT(*) AS c FROM apps').get() as { c: number }).c,
    filesCount: (db.prepare('SELECT COUNT(*) AS c FROM managed_files').get() as { c: number }).c,
    publicUrl: baseUrl,
    enrollmentToken: getEnrollmentToken(),
    launcherApkPresent,
    launcherApkSha256,
    launcherApkUrl,
  };
  res.json(stats);
});

app.put('/api/settings/server', requireAdmin, (req, res) => {
  const { publicUrl, rotateEnrollmentToken } = req.body as {
    publicUrl?: string;
    rotateEnrollmentToken?: boolean;
  };
  if (typeof publicUrl === 'string') {
    const trimmed = publicUrl.trim().replace(/\/+$/, '');
    if (trimmed && !/^https?:\/\/[a-zA-Z0-9.:-]+$/.test(trimmed)) {
      res.status(400).json({ error: 'Укажите корректный URL (например http://192.168.10.50:7000)' });
      return;
    }
    setMeta('public_url', trimmed);
  }
  if (rotateEnrollmentToken && !process.env.MDM_ENROLLMENT_TOKEN) {
    setMeta('enrollment_token', crypto.randomBytes(16).toString('hex'));
  }
  res.json({
    publicUrl: resolvePublicBaseUrl(req),
    enrollmentToken: getEnrollmentToken(),
  });
});

// ---- Devices ----
app.get('/api/devices', requireAdmin, (_req, res) => {
  res.json(listDevices());
});

app.post('/api/devices', requireAdmin, (req, res) => {
  const { id, label, configurationId } = req.body as {
    id?: string;
    label?: string;
    configurationId?: number | null;
  };
  const cleanId = typeof id === 'string' ? id.trim() : '';
  if (!cleanId || !/^[a-zA-Z0-9._-]{2,64}$/.test(cleanId)) {
    res.status(400).json({ error: 'ID устройства должен содержать 2–64 латинских символа, цифры, . _ -' });
    return;
  }
  try {
    db.prepare(
      'INSERT INTO devices (id, label, configuration_id) VALUES (?, ?, ?)'
    ).run(cleanId, (label || '').trim(), configurationId || null);
    res.status(201).json({ id: cleanId });
  } catch {
    res.status(409).json({ error: 'Устройство с таким ID уже существует' });
  }
});

app.put('/api/devices/:id', requireAdmin, (req, res) => {
  const { label, configurationId } = req.body as {
    label?: string;
    configurationId?: number | null;
  };
  const info = db
    .prepare('UPDATE devices SET label = ?, configuration_id = ? WHERE id = ?')
    .run((label || '').trim(), configurationId || null, req.params.id);
  if (info.changes === 0) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  // Automatically push updated profile assignment to the terminal
  const pushed = pushSyncToDevice(req.params.id);
  if (!pushed) {
    const hasPendingSync = db
      .prepare("SELECT id FROM device_commands WHERE device_id = ? AND command = 'SYNC' AND status = 'pending' LIMIT 1")
      .get(req.params.id);
    if (!hasPendingSync) {
      db.prepare('INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)').run(
        req.params.id,
        'SYNC',
        '{}'
      );
    }
  }
  res.json({ ok: true, instantPush: pushed });
});

app.delete('/api/devices/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM devices WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/devices/:id/command', requireAdmin, (req, res) => {
  const { command, payload } = req.body as {
    command?: string;
    payload?: Record<string, unknown>;
  };
  const allowed = [
    'SYNC',
    'SYNC_TIME',
    'REBOOT',
    'EXIT_KIOSK',
    'ENTER_KIOSK',
    'LIST_DIR',
    'PULL_FILE',
    'DELETE_FILE',
    'SCREENSHOT',
    'START_REMOTE_CONTROL',
    'STOP_REMOTE_CONTROL',
    'CLEAR_DEVICE_OWNER',
  ];
  if (!command || !allowed.includes(command)) {
    res.status(400).json({ error: 'Неизвестная команда' });
    return;
  }
  const exists = db.prepare('SELECT id FROM devices WHERE id = ?').get(req.params.id);
  if (!exists) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }

  let safePayload: Record<string, unknown> = {};
  if (command === 'LIST_DIR') {
    const validPath = validateRemoteDevicePath(payload?.path ?? '/', true);
    if (!validPath) {
      res.status(400).json({ error: 'Некорректный путь папки на терминале' });
      return;
    }
    safePayload = { path: validPath };
  } else if (command === 'PULL_FILE' || command === 'DELETE_FILE') {
    const validPath = validateRemoteDevicePath(payload?.path, false);
    if (!validPath) {
      res.status(400).json({ error: 'Укажите корректный путь к файлу относительно /sdcard (например /Download/report.txt)' });
      return;
    }
    safePayload = { path: validPath };
  }

  db.prepare(
    'INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)'
  ).run(req.params.id, command, JSON.stringify(safePayload));
  const instantPush = pushCommandToDevice(req.params.id, command);
  res.status(201).json({ ok: true, instantPush });
});

function sanitizeDirEntries(rawEntries: unknown[]): Array<{
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}> {
  return rawEntries.slice(0, 500).map((raw) => {
    const item = raw as Record<string, unknown>;
    return {
      name: String(item.name || '').slice(0, 255),
      path: String(item.path || '').slice(0, 512),
      isDirectory: Boolean(item.isDirectory),
      size: Math.max(0, Number(item.size || 0)),
      modifiedAt: Number(item.modifiedAt || 0),
    };
  });
}

function saveDirListing(deviceId: string, safePath: string, entries: ReturnType<typeof sanitizeDirEntries>): void {
  db.prepare(`
    INSERT INTO device_dir_listings (device_id, path, entries_json, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(device_id, path) DO UPDATE SET
      entries_json = excluded.entries_json,
      updated_at = datetime('now')
  `).run(deviceId, safePath, JSON.stringify(entries));
}

app.post('/api/devices/:id/fs/list', requireAdmin, async (req, res) => {
  const deviceId = req.params.id;
  if (!db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  const safePath = validateRemoteDevicePath((req.body as { path?: unknown })?.path ?? '/', true);
  if (!safePath) {
    res.status(400).json({ error: 'Некорректный путь папки на терминале' });
    return;
  }

  // Fast path: live RPC over persistent control WebSocket (~100ms, no full sync)
  const rpc = await requestDeviceFsRpc(deviceId, 'LIST_DIR', safePath, 10_000);
  if (rpc) {
    const storageGranted = rpc.storageGranted !== false;
    if (rpc.ok && Array.isArray(rpc.entries)) {
      const normalizedPath = validateRemoteDevicePath(rpc.path ?? safePath, true) || safePath;
      const sanitized = sanitizeDirEntries(rpc.entries);
      saveDirListing(deviceId, normalizedPath, sanitized);
      const listing =
        listDeviceDirListings(deviceId).find((l) => l.path === normalizedPath) || {
          path: normalizedPath,
          entries: sanitized,
          updatedAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
        };
      res.json({
        mode: 'live',
        ok: true,
        storageGranted,
        listing,
        dirListings: listDeviceDirListings(deviceId),
      });
      return;
    }
    res.json({
      mode: 'live',
      ok: false,
      storageGranted,
      error: String(rpc.error || 'Папка не найдена или нет доступа'),
      dirListings: listDeviceDirListings(deviceId),
    });
    return;
  }

  // Fallback for older agents or offline terminals: queue command + nudge via WS
  db.prepare('INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)').run(
    deviceId,
    'LIST_DIR',
    JSON.stringify({ path: safePath })
  );
  pushCommandToDevice(deviceId, 'LIST_DIR');
  res.json({
    mode: 'queued',
    ok: true,
    storageGranted: true,
    dirListings: listDeviceDirListings(deviceId),
  });
});

app.post('/api/devices/:id/fs/pull', requireAdmin, async (req, res) => {
  const deviceId = req.params.id;
  if (!db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  const safePath = validateRemoteDevicePath((req.body as { path?: unknown })?.path, false);
  if (!safePath) {
    res.status(400).json({ error: 'Укажите корректный путь к файлу относительно /sdcard' });
    return;
  }

  const rpc = await requestDeviceFsRpc(deviceId, 'PULL_FILE', safePath, 45_000);
  if (rpc) {
    res.json({
      mode: 'live',
      ok: Boolean(rpc.ok),
      message: String(rpc.message || rpc.error || (rpc.ok ? 'Файл загружен' : 'Ошибка загрузки файла')),
      artifacts: listDeviceArtifacts(deviceId),
    });
    return;
  }

  db.prepare('INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)').run(
    deviceId,
    'PULL_FILE',
    JSON.stringify({ path: safePath })
  );
  pushCommandToDevice(deviceId, 'PULL_FILE');
  res.json({
    mode: 'queued',
    ok: true,
    message: `Запрошено скачивание ${safePath} (ожидает связи с устройством)`,
    artifacts: listDeviceArtifacts(deviceId),
  });
});

app.post('/api/devices/:id/fs/delete', requireAdmin, async (req, res) => {
  const deviceId = req.params.id;
  if (!db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  const safePath = validateRemoteDevicePath((req.body as { path?: unknown })?.path, false);
  if (!safePath) {
    res.status(400).json({ error: 'Укажите корректный путь для удаления относительно /sdcard' });
    return;
  }

  const rpc = await requestDeviceFsRpc(deviceId, 'DELETE_FILE', safePath, 10_000);
  if (rpc) {
    if (rpc.ok && typeof rpc.parentPath === 'string' && Array.isArray(rpc.parentEntries)) {
      const safeParent = validateRemoteDevicePath(rpc.parentPath, true);
      if (safeParent) {
        saveDirListing(deviceId, safeParent, sanitizeDirEntries(rpc.parentEntries));
      }
    }
    res.json({
      mode: 'live',
      ok: Boolean(rpc.ok),
      message: String(rpc.message || rpc.error || (rpc.ok ? 'Удалено' : 'Ошибка удаления')),
      dirListings: listDeviceDirListings(deviceId),
    });
    return;
  }

  db.prepare('INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)').run(
    deviceId,
    'DELETE_FILE',
    JSON.stringify({ path: safePath })
  );
  pushCommandToDevice(deviceId, 'DELETE_FILE');
  res.json({
    mode: 'queued',
    ok: true,
    message: `Команда удаления ${safePath} поставлена в очередь`,
    dirListings: listDeviceDirListings(deviceId),
  });
});

app.post('/api/devices/:id/fs/open-storage-settings', requireAdmin, (req, res) => {
  const deviceId = req.params.id;
  if (!db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  const sent = sendControlMessage(deviceId, { type: 'openStorageSettings' });
  res.json({ ok: sent });
});

app.get('/api/devices/:id/details', requireAdmin, (req, res) => {
  const device = listDevices().find((d) => d.id === req.params.id);
  if (!device) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  res.json({
    device,
    controlConnected: isDeviceControlConnected(req.params.id),
    commands: listDeviceCommands(req.params.id),
    dirListings: listDeviceDirListings(req.params.id),
    artifacts: listDeviceArtifacts(req.params.id),
    logs: listDeviceLogs(req.params.id),
  });
});

app.get('/api/devices/:id/artifacts/:artifactId/download', requireAdmin, (req, res) => {
  const row = db
    .prepare(
      'SELECT stored_name, original_name, mime_type, kind FROM device_artifacts WHERE id = ? AND device_id = ?'
    )
    .get(Number(req.params.artifactId), req.params.id) as
    | { stored_name: string; original_name: string; mime_type: string; kind: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Файл не найден' });
    return;
  }
  const fullPath = resolveConfinedArtifact(row.stored_name);
  if (!fullPath || !fs.existsSync(fullPath)) {
    res.status(404).json({ error: 'Файл отсутствует на диске' });
    return;
  }
  const safeDownloadName = sanitizeFileName(row.original_name);
  const inline = req.query.inline === '1' && row.kind === 'screenshot' && row.mime_type.startsWith('image/');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', inline ? row.mime_type : 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename="${safeDownloadName}"`
  );
  res.sendFile(fullPath);
});

app.delete('/api/devices/:id/artifacts/:artifactId', requireAdmin, (req, res) => {
  const row = db
    .prepare('SELECT stored_name FROM device_artifacts WHERE id = ? AND device_id = ?')
    .get(Number(req.params.artifactId), req.params.id) as { stored_name: string } | undefined;
  db.prepare('DELETE FROM device_artifacts WHERE id = ? AND device_id = ?').run(
    Number(req.params.artifactId),
    req.params.id
  );
  if (row?.stored_name) {
    const fullPath = resolveConfinedArtifact(row.stored_name);
    if (fullPath && fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  }
  res.json({ ok: true });
});

app.delete('/api/devices/:id/artifacts', requireAdmin, (req, res) => {
  const kind = req.query.kind === 'screenshot' || req.query.kind === 'file' ? req.query.kind : null;
  const rows = (
    kind
      ? db
          .prepare('SELECT id, stored_name FROM device_artifacts WHERE device_id = ? AND kind = ?')
          .all(req.params.id, kind)
      : db
          .prepare('SELECT id, stored_name FROM device_artifacts WHERE device_id = ?')
          .all(req.params.id)
  ) as Array<{ id: number; stored_name: string }>;

  if (kind) {
    db.prepare('DELETE FROM device_artifacts WHERE device_id = ? AND kind = ?').run(
      req.params.id,
      kind
    );
  } else {
    db.prepare('DELETE FROM device_artifacts WHERE device_id = ?').run(req.params.id);
  }

  for (const row of rows) {
    const fullPath = resolveConfinedArtifact(row.stored_name);
    if (fullPath && fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  }
  res.json({ ok: true, deleted: rows.length });
});

// ---- Configurations ----
app.get('/api/configurations', requireAdmin, (req, res) => {
  res.json(listConfigurations(resolvePublicBaseUrl(req)));
});

app.post('/api/configurations', requireAdmin, (req, res) => {
  const body = req.body as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'Укажите название конфигурации' });
    return;
  }
  const safeTimeZone =
    typeof body.timeZone === 'string' && /^[A-Za-z0-9_/+.-]{0,64}$/.test(body.timeZone.trim())
      ? body.timeZone.trim()
      : '';
  try {
    const result = db
      .prepare(`
        INSERT INTO configurations (
          name, description, lock_task_mode, disable_status_bar, block_settings,
          kiosk_home, kiosk_recents, kiosk_notifications, kiosk_system_info, kiosk_global_actions,
          sunmi_custom_launcher, clear_quick_settings_tiles, disable_sunmi_remote_control,
          keep_screen_on, sync_time_with_server, time_zone, sync_interval_sec, admin_pin,
          restrictions_json, wifi_config_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        name,
        String(body.description || ''),
        body.lockTaskMode ? 1 : 0,
        body.disableStatusBar ? 1 : 0,
        body.blockSettings ? 1 : 0,
        body.kioskHome ? 1 : 0,
        body.kioskRecents ? 1 : 0,
        body.kioskNotifications ? 1 : 0,
        body.kioskSystemInfo ? 1 : 0,
        body.kioskGlobalActions ? 1 : 0,
        body.sunmiCustomLauncher ? 1 : 0,
        body.clearQuickSettingsTiles ? 1 : 0,
        body.disableSunmiRemoteControl ? 1 : 0,
        body.keepScreenOn ? 1 : 0,
        body.syncTimeWithServer === false ? 0 : 1,
        safeTimeZone,
        Math.max(15, Math.min(3600, Number(body.syncIntervalSec || 120))),
        String(body.adminPin || '2580').slice(0, 32),
        JSON.stringify(Array.isArray(body.restrictions) ? body.restrictions.map(String) : []),
        JSON.stringify(normalizeWifiConfig(body.wifiConfig))
      );
    const id = Number(result.lastInsertRowid);
    res.status(201).json(getConfigurationById(id, resolvePublicBaseUrl(req)));
  } catch {
    res.status(409).json({ error: 'Конфигурация с таким именем уже существует' });
  }
});

app.put('/api/configurations/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const body = req.body as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    res.status(400).json({ error: 'Название конфигурации обязательно' });
    return;
  }

  const safeTimeZone =
    typeof body.timeZone === 'string' && /^[A-Za-z0-9_/+.-]{0,64}$/.test(body.timeZone.trim())
      ? body.timeZone.trim()
      : '';

  const updateTx = db.transaction(() => {
    const info = db
      .prepare(`
        UPDATE configurations SET
          name = ?,
          description = ?,
          lock_task_mode = ?,
          disable_status_bar = ?,
          block_settings = ?,
          kiosk_home = ?,
          kiosk_recents = ?,
          kiosk_notifications = ?,
          kiosk_system_info = ?,
          kiosk_global_actions = ?,
          sunmi_custom_launcher = ?,
          clear_quick_settings_tiles = ?,
          disable_sunmi_remote_control = ?,
          keep_screen_on = ?,
          sync_time_with_server = ?,
          time_zone = ?,
          sync_interval_sec = ?,
          admin_pin = ?,
          restrictions_json = ?,
          wifi_config_json = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `)
      .run(
        name,
        String(body.description || ''),
        body.lockTaskMode ? 1 : 0,
        body.disableStatusBar ? 1 : 0,
        body.blockSettings ? 1 : 0,
        body.kioskHome ? 1 : 0,
        body.kioskRecents ? 1 : 0,
        body.kioskNotifications ? 1 : 0,
        body.kioskSystemInfo ? 1 : 0,
        body.kioskGlobalActions ? 1 : 0,
        body.sunmiCustomLauncher ? 1 : 0,
        body.clearQuickSettingsTiles ? 1 : 0,
        body.disableSunmiRemoteControl ? 1 : 0,
        body.keepScreenOn ? 1 : 0,
        body.syncTimeWithServer === false ? 0 : 1,
        safeTimeZone,
        Math.max(15, Math.min(3600, Number(body.syncIntervalSec || 120))),
        String(body.adminPin || '2580').slice(0, 32),
        JSON.stringify(Array.isArray(body.restrictions) ? body.restrictions.map(String) : []),
        JSON.stringify(normalizeWifiConfig(body.wifiConfig)),
        id
      );

    if (info.changes === 0) return false;

    if (Array.isArray(body.apps)) {
      db.prepare('DELETE FROM config_apps WHERE config_id = ?').run(id);
      const insertApp = db.prepare(
        'INSERT INTO config_apps (config_id, app_id, action, show_icon, auto_start) VALUES (?, ?, ?, ?, ?)'
      );
      for (const a of body.apps as Array<Record<string, unknown>>) {
        const action = ['install', 'allow', 'hide', 'uninstall'].includes(String(a.action))
          ? String(a.action)
          : 'allow';
        insertApp.run(id, Number(a.appId), action, a.showIcon ? 1 : 0, a.autoStart ? 1 : 0);
      }
    }

    if (Array.isArray(body.files)) {
      db.prepare('DELETE FROM config_files WHERE config_id = ?').run(id);
      const insertFile = db.prepare(
        'INSERT INTO config_files (config_id, file_id, device_path, overwrite) VALUES (?, ?, ?, ?)'
      );
      for (const f of body.files as Array<Record<string, unknown>>) {
        const devicePath = String(f.devicePath || '/Download/').trim();
        if (!devicePath.startsWith('/')) continue;
        insertFile.run(id, Number(f.fileId), devicePath, f.overwrite ? 1 : 0);
      }
    }

    return true;
  });

  try {
    const ok = updateTx();
    if (!ok) {
      res.status(404).json({ error: 'Конфигурация не найдена' });
      return;
    }

    // Automatically push saved configuration to all terminals assigned to this profile
    const assignedDevices = db
      .prepare('SELECT id FROM devices WHERE configuration_id = ?')
      .all(id) as Array<{ id: string }>;
    const deviceIds = assignedDevices.map((d) => d.id);
    const instantPushCount = pushSyncToDevices(deviceIds);
    for (const devId of deviceIds) {
      const hasPending = db
        .prepare("SELECT id FROM device_commands WHERE device_id = ? AND command = 'SYNC' AND status = 'pending' LIMIT 1")
        .get(devId);
      if (!hasPending) {
        db.prepare('INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)').run(
          devId,
          'SYNC',
          '{}'
        );
      }
    }

    const updated = getConfigurationById(id, resolvePublicBaseUrl(req));
    res.json({
      ...updated,
      pushedDevices: deviceIds.length,
      instantPushCount,
    });
  } catch {
    res.status(409).json({ error: 'Не удалось сохранить конфигурацию (проверьте уникальность имени)' });
  }
});

app.post('/api/configurations/:id/clone', requireAdmin, (req, res) => {
  const sourceId = Number(req.params.id);
  const src = db.prepare('SELECT * FROM configurations WHERE id = ?').get(sourceId) as
    | Record<string, unknown>
    | undefined;
  if (!src) {
    res.status(404).json({ error: 'Исходный профиль не найден' });
    return;
  }

  const baseName = `${String(src.name)} (копия)`;
  let candidateName = baseName;
  let suffix = 2;
  while (db.prepare('SELECT id FROM configurations WHERE name = ?').get(candidateName)) {
    candidateName = `${baseName} ${suffix++}`;
  }

  const cloneTx = db.transaction(() => {
    const result = db
      .prepare(`
        INSERT INTO configurations (
          name, description, lock_task_mode, disable_status_bar, block_settings,
          kiosk_home, kiosk_recents, kiosk_notifications, kiosk_system_info, kiosk_global_actions,
          sunmi_custom_launcher, clear_quick_settings_tiles, disable_sunmi_remote_control,
          keep_screen_on, sync_time_with_server, time_zone, sync_interval_sec, admin_pin,
          restrictions_json, wifi_config_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        candidateName,
        src.description,
        src.lock_task_mode,
        src.disable_status_bar,
        src.block_settings,
        src.kiosk_home,
        src.kiosk_recents,
        src.kiosk_notifications,
        src.kiosk_system_info,
        src.kiosk_global_actions,
        src.sunmi_custom_launcher,
        src.clear_quick_settings_tiles,
        src.disable_sunmi_remote_control,
        src.keep_screen_on,
        src.sync_time_with_server ?? 1,
        src.time_zone ?? '',
        src.sync_interval_sec,
        src.admin_pin,
        src.restrictions_json,
        src.wifi_config_json || '{}'
      );
    const newId = Number(result.lastInsertRowid);

    db.prepare(`
      INSERT INTO config_apps (config_id, app_id, action, show_icon, auto_start)
      SELECT ?, app_id, action, show_icon, auto_start FROM config_apps WHERE config_id = ?
    `).run(newId, sourceId);

    db.prepare(`
      INSERT INTO config_files (config_id, file_id, device_path, overwrite)
      SELECT ?, file_id, device_path, overwrite FROM config_files WHERE config_id = ?
    `).run(newId, sourceId);

    return newId;
  });

  const newId = cloneTx();
  res.status(201).json(getConfigurationById(newId, resolvePublicBaseUrl(req)));
});

app.delete('/api/configurations/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM configurations WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// ---- Apps Catalog (with real APK upload + automatic manifest parsing + SHA-256) ----
app.get('/api/apps', requireAdmin, (req, res) => {
  res.json(listApps(resolvePublicBaseUrl(req)));
});

app.post('/api/apps/inspect-apk', requireAdmin, upload.single('apk'), (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'APK-файл не передан' });
    return;
  }
  try {
    const parsed = parseApkMetadata(req.file.path);
    if (!parsed.pkg) {
      res.status(422).json({ error: 'Не удалось прочитать AndroidManifest.xml из APK' });
      return;
    }
    res.json({
      ...parsed,
      fileSize: req.file.size,
    });
  } finally {
    if (fs.existsSync(req.file.path)) {
      try {
        fs.unlinkSync(req.file.path);
      } catch {
        // ignore
      }
    }
  }
});

app.post('/api/apps', requireAdmin, upload.single('apk'), async (req, res) => {
  const { name, pkg, versionName, versionCode, isSystem } = req.body as Record<string, string>;
  const parsedApk = req.file ? parseApkMetadata(req.file.path) : null;

  const fallbackStem = req.file
    ? path.basename(req.file.originalname, path.extname(req.file.originalname)).trim()
    : '';
  const cleanPkg = (pkg || parsedApk?.pkg || '').trim();
  const cleanName = (name || parsedApk?.name || fallbackStem || cleanPkg).trim();
  const cleanVersionName = (versionName || parsedApk?.versionName || '1.0').trim();
  const cleanVersionCode = Number(versionCode || parsedApk?.versionCode || 1);

  if (!cleanName || !cleanPkg || !/^[a-zA-Z0-9._-]+$/.test(cleanPkg)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(400).json({ error: 'Укажите название и корректный ID пакета (например com.example.wms)' });
    return;
  }

  let fileName: string | null = null;
  let fileSize = 0;
  let sha256: string | null = null;

  if (req.file) {
    fileName = req.file.filename;
    fileSize = req.file.size;
    sha256 = await computeFileSha256(req.file.path);
  }

  const systemFlag = req.file ? 0 : isSystem === 'false' ? 0 : 1;

  try {
    db.prepare(`
      INSERT INTO apps (name, pkg, version_name, version_code, is_system, file_name, file_size, sha256)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(pkg) DO UPDATE SET
        name = excluded.name,
        version_name = excluded.version_name,
        version_code = excluded.version_code,
        is_system = excluded.is_system,
        file_name = COALESCE(excluded.file_name, apps.file_name),
        file_size = CASE WHEN excluded.file_name IS NOT NULL THEN excluded.file_size ELSE apps.file_size END,
        sha256 = COALESCE(excluded.sha256, apps.sha256),
        updated_at = datetime('now')
    `).run(
      cleanName,
      cleanPkg,
      cleanVersionName,
      cleanVersionCode,
      systemFlag,
      fileName,
      fileSize,
      sha256
    );
    const linkedDevices = db
      .prepare(`
        SELECT DISTINCT d.id FROM devices d
        JOIN config_apps ca ON ca.config_id = d.configuration_id
        JOIN apps a ON a.id = ca.app_id
        WHERE a.pkg = ?
      `)
      .all(cleanPkg) as Array<{ id: string }>;
    pushSyncToDevices(linkedDevices.map((d) => d.id));

    res.status(201).json(listApps(resolvePublicBaseUrl(req)));
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Ошибка сохранения приложения' });
  }
});

app.put('/api/apps/:id', requireAdmin, upload.single('apk'), async (req, res) => {
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT id, file_name, is_system FROM apps WHERE id = ?')
    .get(id) as { id: number; file_name: string | null; is_system: number } | undefined;

  if (!existing) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(404).json({ error: 'Приложение не найдено' });
    return;
  }

  const { name, pkg, versionName, versionCode, isSystem, removeApk } = req.body as Record<
    string,
    string
  >;
  const cleanName = (name || '').trim();
  const cleanPkg = (pkg || '').trim();

  if (!cleanName || !cleanPkg || !/^[a-zA-Z0-9._-]+$/.test(cleanPkg)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(400).json({ error: 'Укажите название и корректный ID пакета (например com.example.wms)' });
    return;
  }

  let newFileName: string | null = existing.file_name;
  let newFileSize: number | null = null;
  let newSha256: string | null = null;

  if (req.file) {
    newFileName = req.file.filename;
    newFileSize = req.file.size;
    newSha256 = await computeFileSha256(req.file.path);
  } else if (removeApk === 'true') {
    newFileName = null;
    newFileSize = 0;
    newSha256 = null;
  }

  const systemFlag = newFileName ? 0 : isSystem === 'false' ? 0 : 1;

  try {
    if (req.file || removeApk === 'true') {
      db.prepare(`
        UPDATE apps SET
          name = ?,
          pkg = ?,
          version_name = ?,
          version_code = ?,
          is_system = ?,
          file_name = ?,
          file_size = ?,
          sha256 = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        cleanName,
        cleanPkg,
        (versionName || '1.0').trim(),
        Number(versionCode || 1),
        systemFlag,
        newFileName,
        newFileSize ?? 0,
        newSha256,
        id
      );

      if (existing.file_name && existing.file_name !== newFileName) {
        const oldFull = resolveConfinedFile(existing.file_name);
        if (oldFull && fs.existsSync(oldFull)) fs.unlinkSync(oldFull);
      }
    } else {
      db.prepare(`
        UPDATE apps SET
          name = ?,
          pkg = ?,
          version_name = ?,
          version_code = ?,
          is_system = ?,
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        cleanName,
        cleanPkg,
        (versionName || '1.0').trim(),
        Number(versionCode || 1),
        systemFlag,
        id
      );
    }

    const linkedDevices = db
      .prepare(`
        SELECT DISTINCT d.id FROM devices d
        JOIN config_apps ca ON ca.config_id = d.configuration_id
        WHERE ca.app_id = ?
      `)
      .all(id) as Array<{ id: string }>;
    pushSyncToDevices(linkedDevices.map((d) => d.id));

    res.json(listApps(resolvePublicBaseUrl(req)));
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(409).json({
      error:
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'Приложение с таким ID пакета уже существует'
          : 'Ошибка обновления приложения',
    });
  }
});

app.delete('/api/apps/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT file_name FROM apps WHERE id = ?').get(Number(req.params.id)) as
    | { file_name: string | null }
    | undefined;
  db.prepare('DELETE FROM apps WHERE id = ?').run(Number(req.params.id));
  if (row?.file_name) {
    const full = resolveConfinedFile(row.file_name);
    if (full && fs.existsSync(full)) fs.unlinkSync(full);
  }
  res.json({ ok: true });
});

// ---- Managed Files (XML/JSON configs, certificates, etc.) ----
app.get('/api/files', requireAdmin, (req, res) => {
  res.json(listManagedFiles(resolvePublicBaseUrl(req)));
});

app.post('/api/files', requireAdmin, upload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: 'Выберите файл для загрузки' });
    return;
  }
  const { name, devicePath, overwrite, description } = req.body as Record<string, string>;
  const cleanDevicePath = (devicePath || `/Download/${req.file.originalname}`).trim();
  if (!cleanDevicePath.startsWith('/') || cleanDevicePath.includes('..')) {
    fs.unlinkSync(req.file.path);
    res.status(400).json({ error: 'Путь на устройстве должен начинаться с / и не содержать ..' });
    return;
  }
  const sha256 = await computeFileSha256(req.file.path);
  db.prepare(`
    INSERT INTO managed_files (name, file_name, file_size, sha256, device_path, overwrite, description)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    (name || req.file.originalname).trim(),
    req.file.filename,
    req.file.size,
    sha256,
    cleanDevicePath,
    overwrite === 'false' ? 0 : 1,
    (description || '').trim()
  );
  res.status(201).json(listManagedFiles(resolvePublicBaseUrl(req)));
});

app.delete('/api/files/:id', requireAdmin, (req, res) => {
  const row = db
    .prepare('SELECT file_name FROM managed_files WHERE id = ?')
    .get(Number(req.params.id)) as { file_name: string } | undefined;
  db.prepare('DELETE FROM managed_files WHERE id = ?').run(Number(req.params.id));
  if (row?.file_name) {
    const full = resolveConfinedFile(row.file_name);
    if (full && fs.existsSync(full)) fs.unlinkSync(full);
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Android Agent Sync API (/api/agent/*)
// ---------------------------------------------------------------------------
app.post('/api/agent/sync', (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }

  const body = req.body as {
    deviceId?: string;
    model?: string;
    manufacturer?: string;
    androidVersion?: string;
    agentVersion?: string;
    batteryLevel?: number;
    wifiSsid?: string;
    serialNumber?: string;
    isDeviceOwner?: boolean;
    lockTaskActive?: boolean;
    statusBarDisabled?: boolean;
    installedApps?: Record<string, string>;
  };

  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  if (!deviceId || !/^[a-zA-Z0-9._-]{2,64}$/.test(deviceId)) {
    res.status(400).json({ error: 'Некорректный deviceId' });
    return;
  }

  const ipAddress =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0].trim()
      : req.socket.remoteAddress) || '';

  const existing = db.prepare('SELECT id, configuration_id FROM devices WHERE id = ?').get(deviceId) as
    | { id: string; configuration_id: number | null }
    | undefined;

  if (!existing) {
    const firstConfig = db.prepare('SELECT id FROM configurations ORDER BY id ASC LIMIT 1').get() as
      | { id: number }
      | undefined;
    db.prepare(`
      INSERT INTO devices (
        id, label, configuration_id, model, manufacturer, android_version, agent_version,
        battery_level, wifi_ssid, ip_address, serial_number, is_device_owner,
        lock_task_active, status_bar_disabled, installed_apps_json, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `).run(
      deviceId,
      `${body.manufacturer || ''} ${body.model || ''}`.trim() || deviceId,
      firstConfig ? firstConfig.id : null,
      String(body.model || ''),
      String(body.manufacturer || ''),
      String(body.androidVersion || ''),
      String(body.agentVersion || ''),
      typeof body.batteryLevel === 'number' ? body.batteryLevel : null,
      String(body.wifiSsid || ''),
      ipAddress,
      String(body.serialNumber || ''),
      body.isDeviceOwner ? 1 : 0,
      body.lockTaskActive ? 1 : 0,
      body.statusBarDisabled ? 1 : 0,
      JSON.stringify(body.installedApps || {})
    );
  } else {
    db.prepare(`
      UPDATE devices SET
        model = ?,
        manufacturer = ?,
        android_version = ?,
        agent_version = ?,
        battery_level = ?,
        wifi_ssid = ?,
        ip_address = ?,
        serial_number = ?,
        is_device_owner = ?,
        lock_task_active = ?,
        status_bar_disabled = ?,
        installed_apps_json = ?,
        last_seen_at = datetime('now')
      WHERE id = ?
    `).run(
      String(body.model || ''),
      String(body.manufacturer || ''),
      String(body.androidVersion || ''),
      String(body.agentVersion || ''),
      typeof body.batteryLevel === 'number' ? body.batteryLevel : null,
      String(body.wifiSsid || ''),
      ipAddress,
      String(body.serialNumber || ''),
      body.isDeviceOwner ? 1 : 0,
      body.lockTaskActive ? 1 : 0,
      body.statusBarDisabled ? 1 : 0,
      JSON.stringify(body.installedApps || {}),
      deviceId
    );
  }

  const deviceRow = db.prepare('SELECT configuration_id FROM devices WHERE id = ?').get(deviceId) as {
    configuration_id: number | null;
  };
  const config = deviceRow.configuration_id
    ? getConfigurationById(deviceRow.configuration_id, resolveAgentBaseUrl(req))
    : null;

  const pendingRows = db
    .prepare(
      "SELECT id, command, payload_json FROM device_commands WHERE device_id = ? AND status = 'pending' ORDER BY id ASC"
    )
    .all(deviceId) as Array<{ id: number; command: string; payload_json: string }>;

  const pendingCommands = pendingRows.map((row) => {
    let payload: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.payload_json || '{}');
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return { id: row.id, command: row.command, payload };
  });

  res.json({
    status: 'OK',
    serverTime: new Date().toISOString(),
    serverTimeMs: Date.now(),
    serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    deviceId,
    configuration: config,
    commands: pendingCommands,
  });
});

app.get('/api/agent/time', (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  res.json({
    serverTime: new Date().toISOString(),
    serverTimeMs: Date.now(),
    serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  });
});

app.post('/api/agent/command-ack', (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  const { commandId, status, message } = req.body as {
    commandId?: number;
    status?: string;
    message?: string;
  };
  const safeStatus = status === 'failed' ? 'failed' : 'executed';
  db.prepare(
    "UPDATE device_commands SET status = ?, result_message = ?, executed_at = datetime('now') WHERE id = ?"
  ).run(safeStatus, String(message || '').slice(0, 500), Number(commandId));
  res.json({ ok: true });
});

app.post('/api/agent/dir-listing', (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  const { deviceId, path: dirPath, entries } = req.body as {
    deviceId?: string;
    path?: string;
    entries?: unknown[];
  };
  const safePath = validateRemoteDevicePath(dirPath ?? '/', true);
  if (!deviceId || !safePath || !Array.isArray(entries)) {
    res.status(400).json({ error: 'Некорректные данные списка файлов' });
    return;
  }
  const exists = db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId);
  if (!exists) {
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }

  const sanitized = entries.slice(0, 500).map((raw) => {
    const item = raw as Record<string, unknown>;
    return {
      name: String(item.name || '').slice(0, 255),
      path: String(item.path || '').slice(0, 512),
      isDirectory: Boolean(item.isDirectory),
      size: Math.max(0, Number(item.size || 0)),
      modifiedAt: Number(item.modifiedAt || 0),
    };
  });

  db.prepare(`
    INSERT INTO device_dir_listings (device_id, path, entries_json, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(device_id, path) DO UPDATE SET
      entries_json = excluded.entries_json,
      updated_at = datetime('now')
  `).run(deviceId, safePath, JSON.stringify(sanitized));

  res.json({ ok: true });
});

app.post('/api/agent/file-upload', artifactUpload.single('file'), (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Файл не передан' });
    return;
  }
  const { deviceId, remotePath } = req.body as { deviceId?: string; remotePath?: string };
  if (!deviceId || !db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    fs.unlinkSync(req.file.path);
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }
  const safeRemotePath =
    validateRemoteDevicePath(remotePath || `/${req.file.originalname}`, false) ||
    `/${sanitizeFileName(req.file.originalname)}`;
  db.prepare(`
    INSERT INTO device_artifacts (device_id, kind, remote_path, original_name, stored_name, mime_type, file_size)
    VALUES (?, 'file', ?, ?, ?, ?, ?)
  `).run(
    deviceId,
    safeRemotePath,
    sanitizeFileName(req.file.originalname),
    req.file.filename,
    req.file.mimetype || 'application/octet-stream',
    req.file.size
  );
  res.status(201).json({ ok: true });
});

app.post('/api/agent/screenshot', artifactUpload.single('file'), (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  if (!req.file) {
    res.status(400).json({ error: 'Изображение не передано' });
    return;
  }
  const { deviceId } = req.body as { deviceId?: string };
  if (!deviceId || !db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)) {
    fs.unlinkSync(req.file.path);
    res.status(404).json({ error: 'Устройство не найдено' });
    return;
  }

  const ext = path.extname(req.file.originalname).toLowerCase();
  const mime =
    ext === '.png' || req.file.mimetype === 'image/png'
      ? 'image/png'
      : ext === '.webp' || req.file.mimetype === 'image/webp'
        ? 'image/webp'
        : 'image/jpeg';

  db.prepare(`
    INSERT INTO device_artifacts (device_id, kind, remote_path, original_name, stored_name, mime_type, file_size)
    VALUES (?, 'screenshot', '', ?, ?, ?, ?)
  `).run(
    deviceId,
    sanitizeFileName(req.file.originalname || `screenshot_${Date.now()}.jpg`),
    req.file.filename,
    mime,
    req.file.size
  );

  // Keep latest 30 screenshots per device
  const overflow = db
    .prepare(
      "SELECT id, stored_name FROM device_artifacts WHERE device_id = ? AND kind = 'screenshot' ORDER BY id DESC LIMIT -1 OFFSET 30"
    )
    .all(deviceId) as Array<{ id: number; stored_name: string }>;
  for (const old of overflow) {
    db.prepare('DELETE FROM device_artifacts WHERE id = ?').run(old.id);
    const full = resolveConfinedArtifact(old.stored_name);
    if (full && fs.existsSync(full)) fs.unlinkSync(full);
  }

  res.status(201).json({ ok: true });
});

app.post('/api/agent/logs', (req, res) => {
  if (!verifyEnrollmentToken(req)) {
    res.status(401).json({ error: 'Неверный X-Enrollment-Token' });
    return;
  }
  const { deviceId, level, message } = req.body as {
    deviceId?: string;
    level?: string;
    message?: string;
  };
  if (!deviceId || !message) {
    res.status(400).json({ error: 'deviceId и message обязательны' });
    return;
  }
  const safeLevel = level === 'ERROR' || level === 'WARN' ? level : 'INFO';
  db.prepare('INSERT INTO device_logs (device_id, level, message) VALUES (?, ?, ?)').run(
    deviceId,
    safeLevel,
    String(message).slice(0, 1000)
  );
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Vite Dev Middleware or Static Production Build
// ---------------------------------------------------------------------------
async function start(): Promise<void> {
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  attachRemoteControlWs(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[OpenMDM] Server listening on http://0.0.0.0:${PORT} (data: ${DATA_DIR})`);
  });
}

start();
