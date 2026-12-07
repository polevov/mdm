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

  return null;
}

function queueCommandIfNotPending(deviceId: string, command: 'START_REMOTE_CONTROL' | 'STOP_REMOTE_CONTROL'): void {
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

  const agentSockets = new Map<string, WebSocket>();
  const agentLastStatus = new Map<string, AgentStatusPayload>();
  const adminWatchers = new Map<string, Set<WebSocket>>();

  function sendJson(ws: WebSocket, data: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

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
      // Drop frame for slow admin browser sockets to keep latency minimal
      if (adminWs.readyState === WebSocket.OPEN && adminWs.bufferedAmount < 1024 * 1024) {
        adminWs.send(frameBuffer, { binary: true });
      }
    }
  }

  function handleAgentConnection(ws: WebSocket, deviceId: string): void {
    const prev = agentSockets.get(deviceId);
    if (prev && prev !== ws) {
      try {
        prev.close(1000, 'Replaced by new agent session');
      } catch {
        // ignore
      }
    }

    agentSockets.set(deviceId, ws);
    broadcastToAdmins(deviceId, { type: 'session', agentConnected: true, deviceId });

    // If admins are already waiting for this device, start stream immediately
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
      if (agentSockets.get(deviceId) === ws) {
        agentSockets.delete(deviceId);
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
        if (parsed.type === 'auth' && typeof parsed.token === 'string' && verifySessionToken(parsed.token)) {
          authenticated = true;
          clearTimeout(authTimeout);

          let watchers = adminWatchers.get(deviceId);
          if (!watchers) {
            watchers = new Set();
            adminWatchers.set(deviceId, watchers);
          }
          watchers.add(ws);

          const agentWs = agentSockets.get(deviceId);
          const agentConnected = Boolean(agentWs && agentWs.readyState === WebSocket.OPEN);
          sendJson(ws, { type: 'auth_ok', deviceId, agentConnected });

          const lastStatus = agentLastStatus.get(deviceId);
          if (lastStatus) {
            sendJson(ws, lastStatus as unknown as Record<string, unknown>);
          }

          if (!agentConnected) {
            queueCommandIfNotPending(deviceId, 'START_REMOTE_CONTROL');
          }
        } else {
          ws.close(4003, 'Unauthorized');
        }
        return;
      }

      const sanitized = sanitizeInputCommand(parsed);
      if (!sanitized) return;

      const agentWs = agentSockets.get(deviceId);
      if (agentWs && agentWs.readyState === WebSocket.OPEN) {
        sendJson(agentWs, sanitized);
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
          const agentWs = agentSockets.get(deviceId);
          if (agentWs && agentWs.readyState === WebSocket.OPEN) {
            sendJson(agentWs, { type: 'stop' });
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

  // Keepalive ping every 20s to prune broken mobile Wi-Fi sockets cleanly
  const pingInterval = setInterval(() => {
    for (const ws of agentSockets.values()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }
    for (const set of adminWatchers.values()) {
      for (const ws of set) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.ping();
        }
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

    if (url.pathname === '/ws/remote/agent') {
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
        handleAgentConnection(ws, deviceIdHeader);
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

    // Do not touch other upgrade paths
  });
}
