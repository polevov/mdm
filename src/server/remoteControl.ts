import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { verifyEnrollmentTokenValue, verifySessionToken } from './auth.ts';
import { db } from './db.ts';

interface AgentStatusPayload {
  type: 'status';
  accessibilityEnabled: boolean;
  mediaProjectionReady: boolean;
  width: number;
  height: number;
  streaming: boolean;
}

const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const ALLOWED_KEYS = new Set(['BACK', 'HOME', 'RECENTS', 'NOTIFICATIONS', 'POWER_DIALOG']);

interface PendingFsRpc {
  deviceId: string;
  resolve: (value: Record<string, unknown> | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

// Module-level socket registries so HTTP routes can trigger instant pushes to connected TSDs
const controlSockets = new Map<string, WebSocket>();
const agentStreamSockets = new Map<string, WebSocket>();
const agentLastStatus = new Map<string, AgentStatusPayload>();
const adminWatchers = new Map<string, Set<WebSocket>>();
const pendingFsRpcs = new Map<string, PendingFsRpc>();

function sendJson(ws: WebSocket | undefined, data: Record<string, unknown>): boolean {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
    return true;
  }
  return false;
}

export function isDeviceControlConnected(deviceId: string): boolean {
  const ws = controlSockets.get(deviceId);
  return Boolean(ws && ws.readyState === WebSocket.OPEN);
}

export function sendControlMessage(deviceId: string, data: Record<string, unknown>): boolean {
  return sendJson(controlSockets.get(deviceId), data);
}

export function pushSyncToDevice(deviceId: string): boolean {
  return sendJson(controlSockets.get(deviceId), { type: 'sync' });
}

export function pushSyncToDevices(deviceIds: string[]): number {
  let sent = 0;
  for (const id of deviceIds) {
    if (pushSyncToDevice(id)) sent++;
  }
  return sent;
}

export function pushCommandToDevice(deviceId: string, command: string): boolean {
  const ws = controlSockets.get(deviceId);
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (command === 'START_REMOTE_CONTROL') {
    return sendJson(ws, { type: 'start_remote' });
  }
  if (command === 'STOP_REMOTE_CONTROL') {
    sendJson(agentStreamSockets.get(deviceId), { type: 'stop' });
    return sendJson(ws, { type: 'stop_remote' });
  }
  if (command === 'SYNC_TIME') {
    return sendJson(ws, {
      type: 'sync_time',
      serverTimeMs: Date.now(),
      serverTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
      force: true,
    });
  }
  return sendJson(ws, { type: 'command', command });
}

export function requestDeviceFsRpc(
  deviceId: string,
  op: 'LIST_DIR' | 'PULL_FILE' | 'DELETE_FILE',
  remotePath: string,
  timeoutMs = 15000
): Promise<Record<string, unknown> | null> {
  const ws = controlSockets.get(deviceId);
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return Promise.resolve(null);
  }

  const requestId = crypto.randomBytes(8).toString('hex');
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingFsRpcs.delete(requestId);
      resolve(null);
    }, timeoutMs);

    pendingFsRpcs.set(requestId, { deviceId, resolve, timer });
    const sent = sendJson(ws, {
      type: 'fs_rpc',
      requestId,
      op,
      path: remotePath,
    });
    if (!sent) {
      clearTimeout(timer);
      pendingFsRpcs.delete(requestId);
      resolve(null);
    }
  });
}

function clampUnit(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(1, value));
}

function sanitizeInputCommand(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const type = obj.type;

  if (type === 'tap') {
    const x = clampUnit(obj.x);
    const y = clampUnit(obj.y);
    if (x === null || y === null) return null;
    return { type: 'tap', x, y };
  }

  if (type === 'longPress') {
    const x = clampUnit(obj.x);
    const y = clampUnit(obj.y);
    if (x === null || y === null) return null;
    const rawDuration = typeof obj.durationMs === 'number' ? obj.durationMs : 650;
    const durationMs = Math.max(250, Math.min(3000, Math.round(rawDuration)));
    return { type: 'longPress', x, y, durationMs };
  }

  if (type === 'swipe') {
    const x1 = clampUnit(obj.x1);
    const y1 = clampUnit(obj.y1);
    const x2 = clampUnit(obj.x2);
    const y2 = clampUnit(obj.y2);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    const rawDuration = typeof obj.durationMs === 'number' ? obj.durationMs : 280;
    const durationMs = Math.max(60, Math.min(2000, Math.round(rawDuration)));
    return { type: 'swipe', x1, y1, x2, y2, durationMs };
  }

  if (type === 'key') {
    if (typeof obj.action !== 'string' || !ALLOWED_KEYS.has(obj.action)) return null;
    return { type: 'key', action: obj.action };
  }

  if (type === 'text') {
    if (typeof obj.text !== 'string') return null;
    const text = obj.text.slice(0, 500);
    if (!text) return null;
    return { type: 'text', text };
  }

  if (type === 'quality') {
    const fps = typeof obj.fps === 'number' ? Math.max(1, Math.min(10, Math.round(obj.fps))) : 4;
    const jpegQuality =
      typeof obj.jpegQuality === 'number'
        ? Math.max(25, Math.min(90, Math.round(obj.jpegQuality)))
        : 65;
    const maxWidth =
      typeof obj.maxWidth === 'number'
        ? Math.max(320, Math.min(1080, Math.round(obj.maxWidth)))
        : 720;
    return { type: 'quality', fps, jpegQuality, maxWidth };
  }

  if (type === 'openAccessibility') {
    return { type: 'openAccessibility' };
  }

  return null;
}

function queueCommandIfNotPending(
  deviceId: string,
  command: 'START_REMOTE_CONTROL' | 'STOP_REMOTE_CONTROL'
): void {
  const existing = db
    .prepare(
      "SELECT id FROM device_commands WHERE device_id = ? AND command = ? AND status = 'pending' LIMIT 1"
    )
    .get(deviceId, command);
  if (!existing) {
    db.prepare(
      'INSERT INTO device_commands (device_id, command, payload_json) VALUES (?, ?, ?)'
    ).run(deviceId, command, '{}');
  }
}

export function attachRemoteControlWs(httpServer: HttpServer): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
  });

  function broadcastToAdmins(deviceId: string, data: Record<string, unknown>): void {
    const watchers = adminWatchers.get(deviceId);
    if (!watchers) return;
    const text = JSON.stringify(data);
    for (const adminWs of watchers) {
      if (adminWs.readyState === WebSocket.OPEN) {
        adminWs.send(text);
      }
    }
  }

  function broadcastFrameToAdmins(deviceId: string, frameBuffer: Buffer): void {
    const watchers = adminWatchers.get(deviceId);
    if (!watchers || watchers.size === 0) return;
    for (const adminWs of watchers) {
      if (adminWs.readyState === WebSocket.OPEN && adminWs.bufferedAmount < 1024 * 1024) {
        adminWs.send(frameBuffer, { binary: true });
      }
    }
  }

  // Always-on lightweight control channel: server pushes sync/commands/remote-start instantly to TSD
  function handleAgentControlConnection(ws: WebSocket, deviceId: string): void {
    const prev = controlSockets.get(deviceId);
    if (prev && prev !== ws) {
      try {
        prev.close(1000, 'Replaced by new control socket');
      } catch {
        // ignore
      }
    }

    controlSockets.set(deviceId, ws);
    try {
      db.prepare("UPDATE devices SET last_seen_at = datetime('now') WHERE id = ?").run(deviceId);
    } catch {
      // ignore
    }

    // If an admin is already waiting for remote screen of this device, start immediately
    const watchers = adminWatchers.get(deviceId);
    if (watchers && watchers.size > 0 && !agentStreamSockets.has(deviceId)) {
      sendJson(ws, { type: 'start_remote' });
    }

    ws.on('pong', () => {
      try {
        db.prepare("UPDATE devices SET last_seen_at = datetime('now') WHERE id = ?").run(deviceId);
      } catch {
        // ignore
      }
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      try {
        const msg = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        if (msg.type === 'ping') {
          sendJson(ws, { type: 'pong' });
          db.prepare("UPDATE devices SET last_seen_at = datetime('now') WHERE id = ?").run(deviceId);
        } else if (msg.type === 'fs_rpc_res' && typeof msg.requestId === 'string') {
          const pending = pendingFsRpcs.get(msg.requestId);
          if (pending && pending.deviceId === deviceId) {
            clearTimeout(pending.timer);
            pendingFsRpcs.delete(msg.requestId);
            pending.resolve(msg);
          }
        }
      } catch {
        // ignore
      }
    });

    ws.on('close', () => {
      if (controlSockets.get(deviceId) === ws) {
        controlSockets.delete(deviceId);
        for (const [reqId, pending] of pendingFsRpcs.entries()) {
          if (pending.deviceId === deviceId) {
            clearTimeout(pending.timer);
            pendingFsRpcs.delete(reqId);
            pending.resolve(null);
          }
        }
      }
    });

    ws.on('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  }

  function handleAgentStreamConnection(ws: WebSocket, deviceId: string): void {
    const prev = agentStreamSockets.get(deviceId);
    if (prev && prev !== ws) {
      try {
        prev.close(1000, 'Replaced by new agent session');
      } catch {
        // ignore
      }
    }

    agentStreamSockets.set(deviceId, ws);
    broadcastToAdmins(deviceId, { type: 'session', agentConnected: true, deviceId });

    const watchers = adminWatchers.get(deviceId);
    if (watchers && watchers.size > 0) {
      sendJson(ws, { type: 'quality', fps: 4, jpegQuality: 65, maxWidth: 720 });
    }

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data)
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data)
            : Buffer.from(data);
        if (buf.length > 0 && buf.length <= MAX_FRAME_BYTES) {
          broadcastFrameToAdmins(deviceId, buf);
        }
        return;
      }

      try {
        const parsed = JSON.parse(data.toString('utf8')) as Partial<AgentStatusPayload>;
        if (parsed.type === 'status') {
          const status: AgentStatusPayload = {
            type: 'status',
            accessibilityEnabled: Boolean(parsed.accessibilityEnabled),
            mediaProjectionReady: Boolean(parsed.mediaProjectionReady),
            width: typeof parsed.width === 'number' ? parsed.width : 0,
            height: typeof parsed.height === 'number' ? parsed.height : 0,
            streaming: Boolean(parsed.streaming),
          };
          agentLastStatus.set(deviceId, status);
          broadcastToAdmins(deviceId, status as unknown as Record<string, unknown>);
        }
      } catch {
        // ignore malformed control packets
      }
    });

    ws.on('close', () => {
      if (agentStreamSockets.get(deviceId) === ws) {
        agentStreamSockets.delete(deviceId);
        agentLastStatus.delete(deviceId);
        broadcastToAdmins(deviceId, { type: 'session', agentConnected: false, deviceId });
      }
    });

    ws.on('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  }

  function handleAdminConnection(ws: WebSocket, deviceId: string): void {
    let authenticated = false;

    const authTimeout = setTimeout(() => {
      if (!authenticated) {
        ws.close(4001, 'Auth timeout');
      }
    }, 5000);

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;

      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      if (!authenticated) {
        if (
          parsed.type === 'auth' &&
          typeof parsed.token === 'string' &&
          verifySessionToken(parsed.token)
        ) {
          authenticated = true;
          clearTimeout(authTimeout);

          let watchers = adminWatchers.get(deviceId);
          if (!watchers) {
            watchers = new Set();
            adminWatchers.set(deviceId, watchers);
          }
          watchers.add(ws);

          const agentWs = agentStreamSockets.get(deviceId);
          const agentConnected = Boolean(agentWs && agentWs.readyState === WebSocket.OPEN);
          const controlConnected = Boolean(
            controlSockets.get(deviceId)?.readyState === WebSocket.OPEN
          );
          sendJson(ws, { type: 'auth_ok', deviceId, agentConnected, controlConnected });

          const lastStatus = agentLastStatus.get(deviceId);
          if (lastStatus) {
            sendJson(ws, lastStatus as unknown as Record<string, unknown>);
          }

          if (!agentConnected) {
            // Try instant push over persistent control channel first; also queue fallback command
            const pushed = sendJson(controlSockets.get(deviceId), { type: 'start_remote' });
            if (!pushed) {
              queueCommandIfNotPending(deviceId, 'START_REMOTE_CONTROL');
            }
          }
        } else {
          ws.close(4003, 'Unauthorized');
        }
        return;
      }

      const sanitized = sanitizeInputCommand(parsed);
      if (!sanitized) return;

      const agentWs = agentStreamSockets.get(deviceId);
      if (agentWs && agentWs.readyState === WebSocket.OPEN) {
        sendJson(agentWs, sanitized);
      } else if (sanitized.type === 'openAccessibility') {
        sendJson(controlSockets.get(deviceId), sanitized);
      }
    });

    ws.on('close', () => {
      clearTimeout(authTimeout);
      if (!authenticated) return;
      const watchers = adminWatchers.get(deviceId);
      if (watchers) {
        watchers.delete(ws);
        if (watchers.size === 0) {
          adminWatchers.delete(deviceId);
          const agentWs = agentStreamSockets.get(deviceId);
          if (agentWs && agentWs.readyState === WebSocket.OPEN) {
            sendJson(agentWs, { type: 'stop' });
          }
          sendJson(controlSockets.get(deviceId), { type: 'stop_remote' });
        }
      }
    });

    ws.on('error', () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });
  }

  // Keepalive ping every 20s to prune broken mobile Wi-Fi sockets cleanly
  const pingInterval = setInterval(() => {
    for (const ws of controlSockets.values()) {
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
    for (const ws of agentStreamSockets.values()) {
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }
    for (const set of adminWatchers.values()) {
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }
    }
  }, 20_000);

  httpServer.on('close', () => clearInterval(pingInterval));

  httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname === '/ws/agent/control' || url.pathname === '/ws/remote/agent') {
      const tokenHeader =
        typeof req.headers['x-enrollment-token'] === 'string'
          ? req.headers['x-enrollment-token']
          : '';
      const deviceIdHeader =
        typeof req.headers['x-device-id'] === 'string' ? req.headers['x-device-id'].trim() : '';

      if (!verifyEnrollmentTokenValue(tokenHeader)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      if (
        !deviceIdHeader ||
        !/^[a-zA-Z0-9._-]{2,64}$/.test(deviceIdHeader) ||
        !db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceIdHeader)
      ) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        if (url.pathname === '/ws/agent/control') {
          handleAgentControlConnection(ws, deviceIdHeader);
        } else {
          handleAgentStreamConnection(ws, deviceIdHeader);
        }
      });
      return;
    }

    if (url.pathname === '/ws/remote/admin') {
      const deviceId = (url.searchParams.get('deviceId') || '').trim();
      if (
        !deviceId ||
        !/^[a-zA-Z0-9._-]{2,64}$/.test(deviceId) ||
        !db.prepare('SELECT id FROM devices WHERE id = ?').get(deviceId)
      ) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        handleAdminConnection(ws, deviceId);
      });
      return;
    }
  });
}
