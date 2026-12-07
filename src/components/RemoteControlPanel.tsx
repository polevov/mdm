import { useCallback, useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import {
  ArrowLeft,
  Bell,
  Camera,
  Check,
  Copy,
  Download,
  Home,
  Monitor,
  Power,
  Send,
  Settings,
  ShieldAlert,
  Square,
  Unplug,
} from 'lucide-react';
import type { RemoteControlInputEvent } from '../shared/types';

interface RemoteControlPanelProps {
  deviceId: string;
  token: string;
  autoConnect?: boolean;
  onSaveArchiveScreenshot: () => void;
  onNotify: (msg: string, type?: 'ok' | 'err') => void;
}

interface AgentStatus {
  accessibilityEnabled: boolean;
  mediaProjectionReady: boolean;
  width: number;
  height: number;
  streaming: boolean;
}

type QualityPresetKey = 'low' | 'medium' | 'high';

const QUALITY_PRESETS: Record<
  QualityPresetKey,
  { label: string; fps: number; jpegQuality: number; maxWidth: number }
> = {
  low: { label: 'Эконом (2 FPS)', fps: 2, jpegQuality: 50, maxWidth: 480 },
  medium: { label: 'Стандарт (4 FPS)', fps: 4, jpegQuality: 65, maxWidth: 720 },
  high: { label: 'Плавно (7 FPS)', fps: 7, jpegQuality: 78, maxWidth: 960 },
};

const ADB_ACCESSIBILITY_CMD =
  'adb shell pm grant com.openmdm.launcher android.permission.WRITE_SECURE_SETTINGS';

export function RemoteControlPanel({
  deviceId,
  token,
  autoConnect = false,
  onSaveArchiveScreenshot,
  onNotify,
}: RemoteControlPanelProps) {
  const [connected, setConnected] = useState(false);
  const [agentConnected, setAgentConnected] = useState(false);
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const [frameUrl, setFrameUrl] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [qualityKey, setQualityKey] = useState<QualityPresetKey>('medium');
  const [textInput, setTextInput] = useState('');
  const [copiedAdb, setCopiedAdb] = useState(false);
  const [gestureFeedback, setGestureFeedback] = useState<{
    x: number;
    y: number;
    kind: 'tap' | 'long' | 'swipe';
  } | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const frameUrlRef = useRef<string | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const frameCounterRef = useRef(0);
  const lastViewOnlyWarnRef = useRef(0);
  const pointerStartRef = useRef<{
    x: number;
    y: number;
    clientX: number;
    clientY: number;
    time: number;
  } | null>(null);

  const controlEnabled = Boolean(agentConnected && agentStatus?.accessibilityEnabled);

  const sendEvent = useCallback((event: RemoteControlInputEvent) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }, []);

  const disconnect = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        ws.close(1000, 'Closed by admin');
      } catch {
        // ignore
      }
    }
    setConnected(false);
    setAgentConnected(false);
    setAgentStatus(null);
    setFps(0);
  }, []);

  const connect = useCallback(() => {
    disconnect();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/remote/admin?deviceId=${encodeURIComponent(deviceId)}`;
    const ws = new WebSocket(wsUrl);
    ws.binaryType = 'blob';
    wsRef.current = ws;

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'auth', token }));
      setConnected(true);
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof Blob) {
        frameCounterRef.current += 1;
        const nextUrl = URL.createObjectURL(ev.data);
        const prevUrl = frameUrlRef.current;
        frameUrlRef.current = nextUrl;
        setFrameUrl(nextUrl);
        if (prevUrl) {
          URL.revokeObjectURL(prevUrl);
        }
        return;
      }

      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as Record<string, unknown>;
          if (msg.type === 'auth_ok' || msg.type === 'session') {
            setAgentConnected(Boolean(msg.agentConnected));
            if (msg.agentConnected) {
              const preset = QUALITY_PRESETS[qualityKey];
              ws.send(
                JSON.stringify({
                  type: 'quality',
                  fps: preset.fps,
                  jpegQuality: preset.jpegQuality,
                  maxWidth: preset.maxWidth,
                })
              );
            }
          } else if (msg.type === 'status') {
            setAgentStatus({
              accessibilityEnabled: Boolean(msg.accessibilityEnabled),
              mediaProjectionReady: Boolean(msg.mediaProjectionReady),
              width: typeof msg.width === 'number' ? msg.width : 0,
              height: typeof msg.height === 'number' ? msg.height : 0,
              streaming: Boolean(msg.streaming),
            });
          }
        } catch {
          // ignore
        }
      }
    };

    ws.onclose = (ev) => {
      if (wsRef.current === ws) {
        wsRef.current = null;
        setConnected(false);
        setAgentConnected(false);
        setFps(0);
        if (ev.code === 4003) {
          onNotify('Сессия авторизации истекла — войдите заново', 'err');
        }
      }
    };

    ws.onerror = () => {
      onNotify('Ошибка WebSocket-соединения с сервером', 'err');
    };
  }, [deviceId, token, qualityKey, disconnect, onNotify]);

  useEffect(() => {
    if (autoConnect) {
      connect();
    }
    return () => {
      disconnect();
      if (frameUrlRef.current) {
        URL.revokeObjectURL(frameUrlRef.current);
        frameUrlRef.current = null;
      }
    };
  }, [deviceId, autoConnect]);

  useEffect(() => {
    if (!connected) return;
    const timer = setInterval(() => {
      setFps(frameCounterRef.current);
      frameCounterRef.current = 0;
    }, 1000);
    return () => clearInterval(timer);
  }, [connected]);

  const handleQualityChange = (nextKey: QualityPresetKey) => {
    setQualityKey(nextKey);
    const preset = QUALITY_PRESETS[nextKey];
    sendEvent({
      type: 'quality',
      fps: preset.fps,
      jpegQuality: preset.jpegQuality,
      maxWidth: preset.maxWidth,
    });
  };

  const handleOpenAccessibility = () => {
    sendEvent({ type: 'openAccessibility' });
    onNotify(
      'На терминале открыт раздел «Спец. возможности» — включите службу OpenMDM для режима управления'
    );
  };

  const handleCopyAdb = async () => {
    try {
      await navigator.clipboard.writeText(ADB_ACCESSIBILITY_CMD);
      setCopiedAdb(true);
      setTimeout(() => setCopiedAdb(false), 1800);
    } catch {
      onNotify('Не удалось скопировать команду', 'err');
    }
  };

  const getNormalizedCoords = (e: PointerEvent<HTMLImageElement>): { x: number; y: number } | null => {
    const img = imgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const flashFeedback = (x: number, y: number, kind: 'tap' | 'long' | 'swipe') => {
    setGestureFeedback({ x, y, kind });
    setTimeout(() => {
      setGestureFeedback((prev) => (prev && prev.x === x && prev.y === y ? null : prev));
    }, 320);
  };

  const handlePointerDown = (e: PointerEvent<HTMLImageElement>) => {
    if (!agentConnected) return;
    const coords = getNormalizedCoords(e);
    if (!coords) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointerStartRef.current = {
      x: coords.x,
      y: coords.y,
      clientX: e.clientX,
      clientY: e.clientY,
      time: Date.now(),
    };
  };

  const handlePointerUp = (e: PointerEvent<HTMLImageElement>) => {
    const start = pointerStartRef.current;
    pointerStartRef.current = null;
    if (!start || !agentConnected) return;

    if (agentStatus && !agentStatus.accessibilityEnabled) {
      const now = Date.now();
      if (now - lastViewOnlyWarnRef.current > 2500) {
        lastViewOnlyWarnRef.current = now;
        onNotify(
          'Сейчас активен режим просмотра. Включите службу Accessibility на ТСД, чтобы передавать нажатия.',
          'err'
        );
      }
      return;
    }

    const end = getNormalizedCoords(e);
    if (!end) return;

    const dx = e.clientX - start.clientX;
    const dy = e.clientY - start.clientY;
    const dist = Math.hypot(dx, dy);
    const elapsed = Date.now() - start.time;

    if (dist >= 18) {
      sendEvent({
        type: 'swipe',
        x1: start.x,
        y1: start.y,
        x2: end.x,
        y2: end.y,
        durationMs: Math.max(120, Math.min(1000, elapsed)),
      });
      flashFeedback(end.x, end.y, 'swipe');
    } else if (elapsed >= 500) {
      sendEvent({
        type: 'longPress',
        x: start.x,
        y: start.y,
        durationMs: Math.min(1500, elapsed),
      });
      flashFeedback(start.x, start.y, 'long');
    } else {
      sendEvent({
        type: 'tap',
        x: start.x,
        y: start.y,
      });
      flashFeedback(start.x, start.y, 'tap');
    }
  };

  const handleSendText = (e: FormEvent) => {
    e.preventDefault();
    const val = textInput;
    if (!val || !agentConnected) return;
    if (agentStatus && !agentStatus.accessibilityEnabled) {
      onNotify('Ввод текста доступен после включения службы Accessibility на ТСД', 'err');
      return;
    }
    sendEvent({ type: 'text', text: val });
    setTextInput('');
  };

  const handleDownloadLiveFrame = () => {
    if (!frameUrl) return;
    const a = document.createElement('a');
    a.href = frameUrl;
    a.download = `${deviceId}_live_${Date.now()}.jpg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-slate-900">Удалённое управление экраном</span>
            <span aria-hidden="true" className="text-slate-300">
              ·
            </span>
            <span
              className={
                agentConnected
                  ? 'font-semibold text-emerald-700'
                  : connected
                    ? 'font-medium text-amber-700'
                    : 'text-slate-500'
              }
            >
              {agentConnected
                ? 'Терминал подключён'
                : connected
                  ? 'Ожидание подключения ТСД...'
                  : 'Сеанс не запущен'}
            </span>
            {agentConnected && (
              <>
                <span aria-hidden="true" className="text-slate-300">
                  ·
                </span>
                <span className="font-mono text-slate-600 tabular-nums">{fps} FPS</span>
                {agentStatus && agentStatus.width > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span className="font-mono text-slate-600 tabular-nums">
                      {agentStatus.width}×{agentStatus.height}
                    </span>
                  </>
                )}
                {agentStatus && (
                  <>
                    <span aria-hidden="true" className="text-slate-300">
                      ·
                    </span>
                    <span
                      className={
                        agentStatus.accessibilityEnabled
                          ? 'font-semibold text-emerald-700'
                          : 'font-semibold text-amber-700'
                      }
                    >
                      {agentStatus.accessibilityEnabled
                        ? 'Режим управления активен'
                        : 'Только просмотр (Accessibility выкл.)'}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            Клик — нажатие, удержание 0.5 с — долгое нажатие, перетягивание — свайп. Подключение
            запускается мгновенно по постоянному каналу связи.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <select
            value={qualityKey}
            onChange={(e) => handleQualityChange(e.target.value as QualityPresetKey)}
            aria-label="Качество трансляции"
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-blue-600 focus:outline-none"
          >
            {Object.entries(QUALITY_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>

          {connected ? (
            <button
              type="button"
              onClick={disconnect}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 cursor-pointer whitespace-nowrap"
            >
              <Unplug className="h-3.5 w-3.5" />
              <span>Отключиться</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={connect}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <Monitor className="h-3.5 w-3.5" />
              <span>Подключиться к экрану</span>
            </button>
          )}
        </div>
      </div>

      {agentConnected && agentStatus && !agentStatus.accessibilityEnabled && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/90 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="text-xs font-semibold text-amber-950">
                  Режим управления недоступен — на ТСД не включена служба Accessibility
                </p>
                <p className="text-[11px] leading-relaxed text-amber-900">
                  Android 8–14 запрещает MDM включать Accessibility без разового разрешения.
                  Нажмите кнопку справа, чтобы открыть «Специальные возможности» прямо на терминале
                  и включить «OpenMDM», после чего управление заработает автоматически.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleOpenAccessibility}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>Открыть настройки Accessibility на ТСД</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200/80 bg-white px-2.5 py-1.5">
            <div className="min-w-0">
              <span className="text-[11px] text-slate-500 mr-2">
                Или выдайте право 1 раз по ADB (дальше включается само):
              </span>
              <code className="font-mono text-[11px] text-slate-800 break-all">
                {ADB_ACCESSIBILITY_CMD}
              </code>
            </div>
            <button
              type="button"
              onClick={handleCopyAdb}
              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
            >
              {copiedAdb ? (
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

      <div className="grid gap-4 lg:grid-cols-[minmax(0,360px)_1fr] items-start">
        <div className="relative mx-auto w-full max-w-[360px] rounded-xl border border-slate-300 bg-slate-950 p-2 select-none">
          {frameUrl ? (
            <div className="relative overflow-hidden rounded-lg bg-black">
              <img
                ref={imgRef}
                src={frameUrl}
                alt={`Экран ${deviceId}`}
                draggable={false}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
                onPointerCancel={() => {
                  pointerStartRef.current = null;
                }}
                className={`block w-full h-auto max-h-[600px] object-contain touch-none ${
                  controlEnabled
                    ? 'cursor-crosshair'
                    : agentConnected
                      ? 'cursor-not-allowed'
                      : 'cursor-default opacity-80'
                }`}
              />
              {gestureFeedback && (
                <div
                  style={{
                    left: `${gestureFeedback.x * 100}%`,
                    top: `${gestureFeedback.y * 100}%`,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 h-7 w-7 rounded-full border-2 border-blue-400 bg-blue-500/25"
                />
              )}
            </div>
          ) : (
            <div className="flex aspect-[9/16] max-h-[520px] w-full flex-col items-center justify-center gap-2 rounded-lg bg-slate-900 px-6 text-center text-xs text-slate-400">
              <Monitor className="h-7 w-7 text-slate-600" />
              {connected ? (
                <>
                  <div className="font-medium text-slate-200">
                    Запрос трансляции отправлен на {deviceId}
                  </div>
                  <p className="text-[11px] leading-relaxed text-slate-400">
                    Если агент обновлён и в сети, видеопоток подключится автоматически за 1–2
                    секунды без нажатия «Обновить» на ТСД. При первом запуске без команды{' '}
                    <code className="font-mono">appops PROJECT_MEDIA</code> подтвердите диалог
                    записи экрана на терминале.
                  </p>
                </>
              ) : (
                <p>Нажмите «Подключиться к экрану», чтобы начать интерактивный сеанс управления.</p>
              )}
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
            <h4 className="text-xs font-semibold text-slate-800">Системные кнопки Android</h4>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(
                [
                  { action: 'BACK', label: 'Назад', icon: ArrowLeft },
                  { action: 'HOME', label: 'Домой', icon: Home },
                  { action: 'RECENTS', label: 'Недавние', icon: Square },
                  { action: 'NOTIFICATIONS', label: 'Шторка', icon: Bell },
                  { action: 'POWER_DIALOG', label: 'Питание', icon: Power },
                ] as const
              ).map((btn) => {
                const Icon = btn.icon;
                return (
                  <button
                    key={btn.action}
                    type="button"
                    disabled={!controlEnabled}
                    onClick={() => sendEvent({ type: 'key', action: btn.action })}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 cursor-pointer disabled:cursor-default"
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{btn.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleSendText}
            className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5"
          >
            <h4 className="text-xs font-semibold text-slate-800">
              Удалённый ввод текста в активное поле на ТСД
            </h4>
            <div className="flex gap-2">
              <input
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                disabled={!controlEnabled}
                placeholder={
                  controlEnabled
                    ? 'Сначала кликните в поле ввода на экране ТСД...'
                    : 'Доступно после включения Accessibility на ТСД'
                }
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-blue-600 focus:outline-none disabled:bg-slate-50"
              />
              <button
                type="submit"
                disabled={!controlEnabled || !textInput}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-45 cursor-pointer disabled:cursor-default whitespace-nowrap"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Ввести</span>
              </button>
            </div>
          </form>

          <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-2.5">
            <h4 className="text-xs font-semibold text-slate-800">Снимки экрана</h4>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!frameUrl}
                onClick={handleDownloadLiveFrame}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-45 cursor-pointer disabled:cursor-default"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Сохранить текущий кадр</span>
              </button>
              <button
                type="button"
                onClick={onSaveArchiveScreenshot}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Camera className="h-3.5 w-3.5" />
                <span>Сделать скриншот в архив</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
