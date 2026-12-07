import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getMeta, setMeta } from './db.ts';

const SESSION_COOKIE_NAME = 'openmdm_session';
const SESSION_TTL_SHORT_MS = 1000 * 60 * 60 * 24; // 24 hours
const SESSION_TTL_REMEMBER_MS = 1000 * 60 * 60 * 24 * 30; // 30 days

let cachedSessionSecret: string | null = null;

function getSessionSecret(): string {
  if (process.env.MDM_SESSION_SECRET && process.env.MDM_SESSION_SECRET.length >= 16) {
    return process.env.MDM_SESSION_SECRET;
  }
  if (cachedSessionSecret) return cachedSessionSecret;

  let stored = getMeta('session_secret');
  if (!stored || stored.length < 32) {
    stored = crypto.randomBytes(32).toString('hex');
    setMeta('session_secret', stored);
  }
  cachedSessionSecret = stored;
  return stored;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function isEnvPasswordConfigured(): boolean {
  return Boolean(process.env.MDM_ADMIN_PASSWORD && process.env.MDM_ADMIN_PASSWORD.trim().length > 0);
}

export function isAdminInitialized(): boolean {
  if (isEnvPasswordConfigured()) return true;
  return Boolean(getMeta('admin_password_hash'));
}

export function verifyAdminPassword(password: string): boolean {
  if (!password || typeof password !== 'string') return false;
  if (isEnvPasswordConfigured()) {
    const envPass = process.env.MDM_ADMIN_PASSWORD!.trim();
    const a = crypto.createHash('sha256').update(password).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }
  const stored = getMeta('admin_password_hash');
  if (!stored) return false;
  return verifyPasswordHash(password, stored);
}

export function claimInitialAdminPassword(password: string): boolean {
  if (isAdminInitialized()) return false;
  const hash = hashPassword(password);
  setMeta('admin_password_hash', hash);
  return true;
}

export function createSessionToken(rememberMe = true): string {
  const ttlMs = rememberMe ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_SHORT_MS;
  const payload = JSON.stringify({
    role: 'admin',
    exp: Date.now() + ttlMs,
    nonce: crypto.randomBytes(12).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'admin' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

export function parseCookieHeader(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const part of pairs) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function getSessionCookieToken(req: Request): string | null {
  return parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
}

function isHttpsRequest(req: Request): boolean {
  const forwarded = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  return req.secure || forwarded.split(',')[0].trim() === 'https';
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  rememberMe: boolean
): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  if (rememberMe) {
    parts.push(`Max-Age=${Math.floor(SESSION_TTL_REMEMBER_MS / 1000)}`);
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const isHttps = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    isHttps ? 'SameSite=None' : 'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttps) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  let token = header && header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  if (!token) {
    token = getSessionCookieToken(req) || '';
  }
  if (!token) {
    res.status(401).json({ error: 'Требуется авторизация администратора' });
    return;
  }
  if (!verifySessionToken(token)) {
    res.status(401).json({ error: 'Сессия недействительна или истекла' });
    return;
  }
  next();
}

export function getEnrollmentToken(): string {
  if (process.env.MDM_ENROLLMENT_TOKEN && process.env.MDM_ENROLLMENT_TOKEN.trim().length > 0) {
    return process.env.MDM_ENROLLMENT_TOKEN.trim();
  }
  let token = getMeta('enrollment_token');
  if (!token) {
    token = crypto.randomBytes(16).toString('hex');
    setMeta('enrollment_token', token);
  }
  return token;
}

export function verifyEnrollmentTokenValue(provided: string): boolean {
  if (!provided || typeof provided !== 'string') return false;
  const expected = getEnrollmentToken();
  const a = crypto.createHash('sha256').update(provided).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function verifyEnrollmentToken(req: Request): boolean {
  const provided =
    (typeof req.headers['x-enrollment-token'] === 'string' && req.headers['x-enrollment-token']) ||
    (typeof req.query.token === 'string' && req.query.token) ||
    '';
  return verifyEnrollmentTokenValue(provided);
}
