import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { getMeta, setMeta } from './db.ts';

const SESSION_SECRET =
  process.env.MDM_SESSION_SECRET && process.env.MDM_SESSION_SECRET.length >= 16
    ? process.env.MDM_SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours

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

export function createSessionToken(): string {
  const payload = JSON.stringify({
    role: 'admin',
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(12).toString('hex'),
  });
  const encoded = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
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

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Требуется авторизация администратора' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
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
