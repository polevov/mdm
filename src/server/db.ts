import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import type {
  AppAction,
  AppCatalogItem,
  ConfigAppAssignment,
  ConfigFileAssignment,
  ConfigurationProfile,
  DeviceArtifact,
  DeviceCommand,
  DeviceCommandType,
  DeviceDirEntry,
  DeviceDirListing,
  DeviceLogEntry,
  DeviceRecord,
  ManagedFileItem,
  WifiEnterpriseProfile,
} from '../shared/types.ts';

export const DATA_DIR = path.resolve(process.env.MDM_DATA_DIR || './data');
export const FILES_DIR = path.join(DATA_DIR, 'files');
export const ARTIFACTS_DIR = path.join(DATA_DIR, 'artifacts');

fs.mkdirSync(FILES_DIR, { recursive: true });
fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'mdm.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS apps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    pkg TEXT NOT NULL UNIQUE,
    version_name TEXT NOT NULL DEFAULT '1.0',
    version_code INTEGER NOT NULL DEFAULT 1,
    is_system INTEGER NOT NULL DEFAULT 1,
    file_name TEXT,
    file_size INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS managed_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    file_name TEXT NOT NULL UNIQUE,
    file_size INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL,
    device_path TEXT NOT NULL DEFAULT '/Download/',
    overwrite INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS configurations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    lock_task_mode INTEGER NOT NULL DEFAULT 1,
    disable_status_bar INTEGER NOT NULL DEFAULT 1,
    block_settings INTEGER NOT NULL DEFAULT 1,
    kiosk_home INTEGER NOT NULL DEFAULT 1,
    kiosk_recents INTEGER NOT NULL DEFAULT 0,
    kiosk_notifications INTEGER NOT NULL DEFAULT 0,
    kiosk_system_info INTEGER NOT NULL DEFAULT 1,
    kiosk_global_actions INTEGER NOT NULL DEFAULT 1,
    sunmi_custom_launcher INTEGER NOT NULL DEFAULT 0,
    clear_quick_settings_tiles INTEGER NOT NULL DEFAULT 1,
    disable_sunmi_remote_control INTEGER NOT NULL DEFAULT 0,
    keep_screen_on INTEGER NOT NULL DEFAULT 0,
    sync_time_with_server INTEGER NOT NULL DEFAULT 1,
    time_zone TEXT NOT NULL DEFAULT '',
    sync_interval_sec INTEGER NOT NULL DEFAULT 120,
    admin_pin TEXT NOT NULL DEFAULT '1234',
    restrictions_json TEXT NOT NULL DEFAULT '[]',
    wifi_config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS config_apps (
    config_id INTEGER NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
    app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    action TEXT NOT NULL DEFAULT 'allow',
    show_icon INTEGER NOT NULL DEFAULT 1,
    auto_start INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (config_id, app_id)
  );

  CREATE TABLE IF NOT EXISTS config_files (
    config_id INTEGER NOT NULL REFERENCES configurations(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES managed_files(id) ON DELETE CASCADE,
    device_path TEXT NOT NULL,
    overwrite INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (config_id, file_id)
  );

  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    configuration_id INTEGER REFERENCES configurations(id) ON DELETE SET NULL,
    model TEXT NOT NULL DEFAULT '',
    manufacturer TEXT NOT NULL DEFAULT '',
    android_version TEXT NOT NULL DEFAULT '',
    agent_version TEXT NOT NULL DEFAULT '',
    battery_level INTEGER,
    wifi_ssid TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    serial_number TEXT NOT NULL DEFAULT '',
    is_device_owner INTEGER NOT NULL DEFAULT 0,
    lock_task_active INTEGER NOT NULL DEFAULT 0,
    status_bar_disabled INTEGER NOT NULL DEFAULT 0,
    installed_apps_json TEXT NOT NULL DEFAULT '{}',
    last_seen_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS device_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    command TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status TEXT NOT NULL DEFAULT 'pending',
    result_message TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    executed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS device_dir_listings (
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    entries_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (device_id, path)
  );

  CREATE TABLE IF NOT EXISTS device_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    remote_path TEXT NOT NULL DEFAULT '',
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    file_size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS device_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    level TEXT NOT NULL DEFAULT 'INFO',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Safe forward-compatible column migration for existing SQLite databases
const cmdColumns = (
  db.prepare('PRAGMA table_info(device_commands)').all() as Array<{ name: string }>
).map((c) => c.name);
if (!cmdColumns.includes('payload_json')) {
  db.exec("ALTER TABLE device_commands ADD COLUMN payload_json TEXT NOT NULL DEFAULT '{}'");
}
if (!cmdColumns.includes('result_message')) {
  db.exec("ALTER TABLE device_commands ADD COLUMN result_message TEXT NOT NULL DEFAULT ''");
}
const cfgColumns = (
  db.prepare('PRAGMA table_info(configurations)').all() as Array<{ name: string }>
).map((c) => c.name);
if (!cfgColumns.includes('wifi_config_json')) {
  db.exec("ALTER TABLE configurations ADD COLUMN wifi_config_json TEXT NOT NULL DEFAULT '{}'");
}
if (!cfgColumns.includes('sync_time_with_server')) {
  db.exec('ALTER TABLE configurations ADD COLUMN sync_time_with_server INTEGER NOT NULL DEFAULT 1');
}
if (!cfgColumns.includes('time_zone')) {
  db.exec("ALTER TABLE configurations ADD COLUMN time_zone TEXT NOT NULL DEFAULT ''");
}

export const DEFAULT_WIFI_CONFIG: WifiEnterpriseProfile = {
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

export function normalizeWifiConfig(raw: unknown): WifiEnterpriseProfile {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const sec = String(obj.securityType || 'WPA3_EAP');
  const eap = String(obj.eapMethod || 'PEAP');
  const p2 = String(obj.phase2Auth || 'MSCHAPV2');
  return {
    enabled: Boolean(obj.enabled),
    ssid: String(obj.ssid || '').trim().slice(0, 64),
    securityType: sec === 'WPA2_EAP' || sec === 'WPA2_PSK' ? sec : 'WPA3_EAP',
    eapMethod: eap === 'TTLS' ? 'TTLS' : 'PEAP',
    phase2Auth: p2 === 'PAP' || p2 === 'GTC' || p2 === 'NONE' ? p2 : 'MSCHAPV2',
    identity: String(obj.identity || '').trim().slice(0, 128),
    anonymousIdentity: String(obj.anonymousIdentity || '').trim().slice(0, 128),
    password: String(obj.password || '').slice(0, 256),
    domainSuffixMatch: String(obj.domainSuffixMatch || '').trim().slice(0, 255),
    caCertPem: String(obj.caCertPem || '').trim().slice(0, 16384),
    hiddenSsid: Boolean(obj.hiddenSsid),
  };
}

export function getMeta(key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setMeta(key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

// Seed universal baseline presets once on empty database
function seedDefaults(): void {
  const count = (db.prepare('SELECT COUNT(*) AS c FROM configurations').get() as { c: number }).c;
  if (count > 0) return;

  const insertApp = db.prepare(`
    INSERT OR IGNORE INTO apps (name, pkg, version_name, version_code, is_system)
    VALUES (?, ?, ?, ?, ?)
  `);

  const presetApps: Array<[string, string, string, number, number]> = [
    ['Камера (Sunmi / MediaTek)', 'com.mediatek.camera', '1.1', 100, 1],
    ['Камера (Urovo / Snapcam)', 'org.codeaurora.snapcam', '2.0', 200, 1],
    ['WiFi Analyzer', 'com.farproc.wifi.analyzer', '3.11.2', 3112, 1],
    ['Сканер штрихкодов (UrovoScan)', 'com.example.urovoscan', '2.00', 200, 1],
  ];

  for (const app of presetApps) {
    insertApp.run(...app);
  }

  const defaultRestrictions = JSON.stringify([
    'no_safe_boot',
    'no_factory_reset',
    'no_add_user',
    'no_modify_accounts',
    'no_config_date_time',
    'no_config_bluetooth',
    'no_config_tethering',
    'no_config_vpn',
    'no_uninstall_apps',
  ]);

  const insertConfig = db.prepare(`
    INSERT INTO configurations (
      name, description, lock_task_mode, disable_status_bar, block_settings,
      kiosk_home, kiosk_recents, kiosk_notifications, kiosk_system_info, kiosk_global_actions,
      sunmi_custom_launcher, clear_quick_settings_tiles, disable_sunmi_remote_control,
      keep_screen_on, sync_interval_sec, admin_pin, restrictions_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sunmiRes = insertConfig.run(
    'Sunmi L2s — Стандартный киоск',
    'Мульти-киоск Lock Task Mode с отключённой шторкой уведомлений и защитой от сброса рабочего стола SunmiOS.',
    1,
    1,
    1,
    1,
    0,
    0,
    1,
    1,
    1,
    1,
    1,
    0,
    120,
    '2580',
    defaultRestrictions
  );
  const sunmiId = Number(sunmiRes.lastInsertRowid);

  const urovoRes = insertConfig.run(
    'Urovo i6300 / i6310 — Стандартный киоск',
    'Мульти-киоск для ТСД Urovo (Android 7.1/8.1+): разрешённые рабочие приложения, сканер и Wi-Fi диагностика.',
    1,
    1,
    1,
    1,
    0,
    0,
    1,
    1,
    0,
    1,
    0,
    0,
    120,
    '2580',
    defaultRestrictions
  );
  const urovoId = Number(urovoRes.lastInsertRowid);

  const getAppId = (pkg: string): number | null => {
    const row = db.prepare('SELECT id FROM apps WHERE pkg = ?').get(pkg) as { id: number } | undefined;
    return row ? row.id : null;
  };

  const assignApp = db.prepare(`
    INSERT OR IGNORE INTO config_apps (config_id, app_id, action, show_icon, auto_start)
    VALUES (?, ?, ?, ?, ?)
  `);

  for (const pkg of ['com.mediatek.camera', 'com.farproc.wifi.analyzer']) {
    const appId = getAppId(pkg);
    if (appId) assignApp.run(sunmiId, appId, 'allow', 1, 0);
  }

  for (const pkg of [
    'org.codeaurora.snapcam',
    'com.farproc.wifi.analyzer',
    'com.example.urovoscan',
  ]) {
    const appId = getAppId(pkg);
    if (appId) assignApp.run(urovoId, appId, 'allow', 1, 0);
  }
}

seedDefaults();

function fileUrl(baseUrl: string, fileName: string | null): string | null {
  if (!fileName) return null;
  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/files/${encodeURIComponent(fileName)}`;
}

export function listApps(baseUrl: string): AppCatalogItem[] {
  const rows = db
    .prepare('SELECT * FROM apps ORDER BY is_system ASC, name ASC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    pkg: String(r.pkg),
    versionName: String(r.version_name),
    versionCode: Number(r.version_code),
    isSystem: Boolean(r.is_system),
    fileName: r.file_name ? String(r.file_name) : null,
    fileSize: Number(r.file_size || 0),
    sha256: r.sha256 ? String(r.sha256) : null,
    downloadUrl: fileUrl(baseUrl, r.file_name ? String(r.file_name) : null),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}

export function listManagedFiles(baseUrl: string): ManagedFileItem[] {
  const rows = db
    .prepare('SELECT * FROM managed_files ORDER BY created_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    fileName: String(r.file_name),
    fileSize: Number(r.file_size || 0),
    sha256: String(r.sha256),
    devicePath: String(r.device_path),
    overwrite: Boolean(r.overwrite),
    description: String(r.description || ''),
    downloadUrl: fileUrl(baseUrl, String(r.file_name))!,
    createdAt: String(r.created_at),
  }));
}

export function getConfigurationById(id: number, baseUrl: string): ConfigurationProfile | null {
  const row = db
    .prepare('SELECT * FROM configurations WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  if (!row) return null;

  const appRows = db
    .prepare(`
      SELECT ca.app_id, ca.action, ca.show_icon, ca.auto_start,
             a.pkg, a.name, a.version_name, a.version_code, a.is_system, a.file_name, a.sha256
      FROM config_apps ca
      JOIN apps a ON a.id = ca.app_id
      WHERE ca.config_id = ?
      ORDER BY a.name ASC
    `)
    .all(id) as Array<Record<string, unknown>>;

  const apps: ConfigAppAssignment[] = appRows.map((a) => ({
    appId: Number(a.app_id),
    pkg: String(a.pkg),
    name: String(a.name),
    versionName: String(a.version_name),
    versionCode: Number(a.version_code),
    isSystem: Boolean(a.is_system),
    fileName: a.file_name ? String(a.file_name) : null,
    sha256: a.sha256 ? String(a.sha256) : null,
    downloadUrl: fileUrl(baseUrl, a.file_name ? String(a.file_name) : null),
    action: String(a.action) as AppAction,
    showIcon: Boolean(a.show_icon),
    autoStart: Boolean(a.auto_start),
  }));

  const fileRows = db
    .prepare(`
      SELECT cf.file_id, cf.device_path, cf.overwrite,
             f.name, f.file_name, f.sha256
      FROM config_files cf
      JOIN managed_files f ON f.id = cf.file_id
      WHERE cf.config_id = ?
      ORDER BY f.name ASC
    `)
    .all(id) as Array<Record<string, unknown>>;

  const files: ConfigFileAssignment[] = fileRows.map((f) => ({
    fileId: Number(f.file_id),
    name: String(f.name),
    fileName: String(f.file_name),
    sha256: String(f.sha256),
    devicePath: String(f.device_path),
    overwrite: Boolean(f.overwrite),
    downloadUrl: fileUrl(baseUrl, String(f.file_name))!,
  }));

  const deviceCount = (
    db.prepare('SELECT COUNT(*) AS c FROM devices WHERE configuration_id = ?').get(id) as { c: number }
  ).c;

  let restrictions: string[] = [];
  try {
    const parsed = JSON.parse(String(row.restrictions_json || '[]'));
    if (Array.isArray(parsed)) restrictions = parsed.map(String);
  } catch {
    restrictions = [];
  }

  let wifiConfig: WifiEnterpriseProfile = { ...DEFAULT_WIFI_CONFIG };
  try {
    wifiConfig = normalizeWifiConfig(JSON.parse(String(row.wifi_config_json || '{}')));
  } catch {
    wifiConfig = { ...DEFAULT_WIFI_CONFIG };
  }

  return {
    id: Number(row.id),
    name: String(row.name),
    description: String(row.description || ''),
    lockTaskMode: Boolean(row.lock_task_mode),
    disableStatusBar: Boolean(row.disable_status_bar),
    blockSettings: Boolean(row.block_settings),
    kioskHome: Boolean(row.kiosk_home),
    kioskRecents: Boolean(row.kiosk_recents),
    kioskNotifications: Boolean(row.kiosk_notifications),
    kioskSystemInfo: Boolean(row.kiosk_system_info),
    kioskGlobalActions: Boolean(row.kiosk_global_actions),
    sunmiCustomLauncher: Boolean(row.sunmi_custom_launcher),
    clearQuickSettingsTiles: Boolean(row.clear_quick_settings_tiles),
    disableSunmiRemoteControl: Boolean(row.disable_sunmi_remote_control),
    keepScreenOn: Boolean(row.keep_screen_on),
    syncTimeWithServer:
      row.sync_time_with_server !== undefined ? Boolean(row.sync_time_with_server) : true,
    timeZone: String(row.time_zone || ''),
    syncIntervalSec: Number(row.sync_interval_sec || 120),
    adminPin: String(row.admin_pin || '1234'),
    restrictions,
    wifiConfig,
    apps,
    files,
    deviceCount,
    updatedAt: String(row.updated_at),
  };
}

export function listConfigurations(baseUrl: string): ConfigurationProfile[] {
  const ids = db
    .prepare('SELECT id FROM configurations ORDER BY id ASC')
    .all() as Array<{ id: number }>;
  return ids
    .map((r) => getConfigurationById(r.id, baseUrl))
    .filter((c): c is ConfigurationProfile => c !== null);
}

export function listDevices(): DeviceRecord[] {
  const rows = db
    .prepare(`
      SELECT d.*, c.name AS configuration_name
      FROM devices d
      LEFT JOIN configurations c ON c.id = d.configuration_id
      ORDER BY d.last_seen_at DESC, d.created_at DESC
    `)
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => {
    let installedApps: Record<string, string> = {};
    try {
      const parsed = JSON.parse(String(r.installed_apps_json || '{}'));
      if (parsed && typeof parsed === 'object') installedApps = parsed as Record<string, string>;
    } catch {
      installedApps = {};
    }
    return {
      id: String(r.id),
      label: String(r.label || ''),
      configurationId: r.configuration_id ? Number(r.configuration_id) : null,
      configurationName: r.configuration_name ? String(r.configuration_name) : null,
      model: String(r.model || ''),
      manufacturer: String(r.manufacturer || ''),
      androidVersion: String(r.android_version || ''),
      agentVersion: String(r.agent_version || ''),
      batteryLevel: r.battery_level !== null && r.battery_level !== undefined ? Number(r.battery_level) : null,
      wifiSsid: String(r.wifi_ssid || ''),
      ipAddress: String(r.ip_address || ''),
      serialNumber: String(r.serial_number || ''),
      isDeviceOwner: Boolean(r.is_device_owner),
      lockTaskActive: Boolean(r.lock_task_active),
      statusBarDisabled: Boolean(r.status_bar_disabled),
      lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
      createdAt: String(r.created_at),
      installedApps,
    };
  });
}

export function listDeviceCommands(deviceId: string): DeviceCommand[] {
  const rows = db
    .prepare('SELECT * FROM device_commands WHERE device_id = ? ORDER BY id DESC LIMIT 30')
    .all(deviceId) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let payload: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(String(r.payload_json || '{}'));
      if (parsed && typeof parsed === 'object') payload = parsed as Record<string, unknown>;
    } catch {
      payload = {};
    }
    return {
      id: Number(r.id),
      deviceId: String(r.device_id),
      command: String(r.command) as DeviceCommandType,
      payload,
      status: String(r.status) as DeviceCommand['status'],
      resultMessage: String(r.result_message || ''),
      createdAt: String(r.created_at),
      executedAt: r.executed_at ? String(r.executed_at) : null,
    };
  });
}

export function listDeviceDirListings(deviceId: string): DeviceDirListing[] {
  const rows = db
    .prepare(
      'SELECT path, entries_json, updated_at FROM device_dir_listings WHERE device_id = ? ORDER BY updated_at DESC'
    )
    .all(deviceId) as Array<Record<string, unknown>>;
  return rows.map((r) => {
    let entries: DeviceDirEntry[] = [];
    try {
      const parsed = JSON.parse(String(r.entries_json || '[]'));
      if (Array.isArray(parsed)) entries = parsed as DeviceDirEntry[];
    } catch {
      entries = [];
    }
    return {
      path: String(r.path),
      entries,
      updatedAt: String(r.updated_at),
    };
  });
}

export function listDeviceArtifacts(deviceId: string): DeviceArtifact[] {
  const rows = db
    .prepare('SELECT * FROM device_artifacts WHERE device_id = ? ORDER BY id DESC LIMIT 60')
    .all(deviceId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    deviceId: String(r.device_id),
    kind: (String(r.kind) === 'screenshot' ? 'screenshot' : 'file') as DeviceArtifact['kind'],
    remotePath: String(r.remote_path || ''),
    originalName: String(r.original_name),
    mimeType: String(r.mime_type || 'application/octet-stream'),
    fileSize: Number(r.file_size || 0),
    createdAt: String(r.created_at),
  }));
}

export function listDeviceLogs(deviceId: string): DeviceLogEntry[] {
  const rows = db
    .prepare('SELECT * FROM device_logs WHERE device_id = ? ORDER BY id DESC LIMIT 50')
    .all(deviceId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: Number(r.id),
    deviceId: String(r.device_id),
    level: String(r.level) as DeviceLogEntry['level'],
    message: String(r.message),
    createdAt: String(r.created_at),
  }));
}
