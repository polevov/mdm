export type AppAction = 'install' | 'allow' | 'hide' | 'uninstall';

export interface AppCatalogItem {
  id: number;
  name: string;
  pkg: string;
  versionName: string;
  versionCode: number;
  isSystem: boolean;
  fileName: string | null;
  fileSize: number;
  sha256: string | null;
  downloadUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ManagedFileItem {
  id: number;
  name: string;
  fileName: string;
  fileSize: number;
  sha256: string;
  devicePath: string;
  overwrite: boolean;
  description: string;
  downloadUrl: string;
  createdAt: string;
}

export interface ConfigAppAssignment {
  appId: number;
  pkg: string;
  name: string;
  versionName: string;
  versionCode: number;
  isSystem: boolean;
  fileName: string | null;
  sha256: string | null;
  downloadUrl: string | null;
  action: AppAction;
  showIcon: boolean;
  autoStart: boolean;
}

export interface ConfigFileAssignment {
  fileId: number;
  name: string;
  fileName: string;
  sha256: string;
  devicePath: string;
  overwrite: boolean;
  downloadUrl: string;
}

export interface WifiEnterpriseProfile {
  enabled: boolean;
  ssid: string;
  securityType: 'WPA3_EAP' | 'WPA2_EAP' | 'WPA2_PSK';
  eapMethod: 'PEAP' | 'TTLS';
  phase2Auth: 'MSCHAPV2' | 'PAP' | 'GTC' | 'NONE';
  identity: string;
  anonymousIdentity: string;
  password: string;
  domainSuffixMatch: string;
  caCertPem: string;
  hiddenSsid: boolean;
}

export interface ConfigurationProfile {
  id: number;
  name: string;
  description: string;
  lockTaskMode: boolean;
  disableStatusBar: boolean;
  blockSettings: boolean;
  kioskHome: boolean;
  kioskRecents: boolean;
  kioskNotifications: boolean;
  kioskSystemInfo: boolean;
  kioskGlobalActions: boolean;
  sunmiCustomLauncher: boolean;
  clearQuickSettingsTiles: boolean;
  disableSunmiRemoteControl: boolean;
  keepScreenOn: boolean;
  syncTimeWithServer: boolean;
  timeZone: string;
  syncIntervalSec: number;
  adminPin: string;
  restrictions: string[];
  wifiConfig: WifiEnterpriseProfile;
  apps: ConfigAppAssignment[];
  files: ConfigFileAssignment[];
  deviceCount: number;
  updatedAt: string;
}

export interface DeviceRecord {
  id: string;
  label: string;
  configurationId: number | null;
  configurationName: string | null;
  model: string;
  manufacturer: string;
  androidVersion: string;
  agentVersion: string;
  batteryLevel: number | null;
  wifiSsid: string;
  ipAddress: string;
  serialNumber: string;
  isDeviceOwner: boolean;
  lockTaskActive: boolean;
  statusBarDisabled: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  installedApps: Record<string, string>;
}

export type DeviceCommandType =
  | 'SYNC'
  | 'SYNC_TIME'
  | 'REBOOT'
  | 'EXIT_KIOSK'
  | 'ENTER_KIOSK'
  | 'LIST_DIR'
  | 'PULL_FILE'
  | 'DELETE_FILE'
  | 'SCREENSHOT'
  | 'START_REMOTE_CONTROL'
  | 'STOP_REMOTE_CONTROL'
  | 'CLEAR_DEVICE_OWNER';

export type RemoteControlInputEvent =
  | { type: 'tap'; x: number; y: number }
  | { type: 'longPress'; x: number; y: number; durationMs?: number }
  | { type: 'swipe'; x1: number; y1: number; x2: number; y2: number; durationMs?: number }
  | { type: 'key'; action: 'BACK' | 'HOME' | 'RECENTS' | 'NOTIFICATIONS' | 'POWER_DIALOG' }
  | { type: 'text'; text: string }
  | { type: 'quality'; fps: number; jpegQuality: number; maxWidth: number }
  | { type: 'openAccessibility' };

export interface DeviceCommand {
  id: number;
  deviceId: string;
  command: DeviceCommandType;
  payload: Record<string, unknown>;
  status: 'pending' | 'executed' | 'failed';
  resultMessage: string;
  createdAt: string;
  executedAt: string | null;
}

export interface DeviceDirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modifiedAt: number;
}

export interface DeviceDirListing {
  path: string;
  entries: DeviceDirEntry[];
  updatedAt: string;
}

export interface DeviceArtifact {
  id: number;
  deviceId: string;
  kind: 'file' | 'screenshot';
  remotePath: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  createdAt: string;
}

export interface DeviceLogEntry {
  id: number;
  deviceId: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  createdAt: string;
}

export interface OverviewStats {
  totalDevices: number;
  onlineDevices: number;
  configurationsCount: number;
  appsCount: number;
  filesCount: number;
  publicUrl: string;
  enrollmentToken: string;
  launcherApkPresent: boolean;
  launcherApkSha256: string | null;
  launcherApkUrl: string | null;
}

export const ANDROID_RESTRICTIONS: Array<{ key: string; label: string; group: string }> = [
  { key: 'no_safe_boot', label: 'Запретить безопасный режим (Safe Boot)', group: 'Система' },
  { key: 'no_factory_reset', label: 'Запретить сброс к заводским настройкам', group: 'Система' },
  { key: 'no_add_user', label: 'Запретить добавление пользователей', group: 'Система' },
  { key: 'no_modify_accounts', label: 'Запретить изменение Google-аккаунтов', group: 'Система' },
  { key: 'no_config_date_time', label: 'Запретить изменение даты и времени', group: 'Система' },
  { key: 'no_config_wifi', label: 'Запретить изменение настроек Wi-Fi', group: 'Сеть' },
  { key: 'no_config_bluetooth', label: 'Запретить изменение Bluetooth', group: 'Сеть' },
  { key: 'no_config_tethering', label: 'Запретить точку доступа / модем', group: 'Сеть' },
  { key: 'no_config_vpn', label: 'Запретить настройку VPN', group: 'Сеть' },
  { key: 'no_config_mobile_networks', label: 'Запретить изменение мобильных сетей', group: 'Сеть' },
  { key: 'no_usb_file_transfer', label: 'Запретить передачу файлов по USB (MTP)', group: 'Оборудование' },
  { key: 'no_mount_physical_media', label: 'Запретить внешние SD-карты / флешки', group: 'Оборудование' },
  { key: 'no_uninstall_apps', label: 'Запретить ручное удаление приложений', group: 'Приложения' },
  { key: 'no_install_unknown_sources', label: 'Запретить установку APK из неизвестных источников', group: 'Приложения' },
  { key: 'no_debugging_features', label: 'Отключить USB-отладку (включать только после настройки!)', group: 'Опасные' },
];
