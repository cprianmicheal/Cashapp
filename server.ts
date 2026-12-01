import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  db,
  calculateUserBalances,
  createNotification,
  getAdminChartSeries,
  getAdminNotesForUser,
  getAdminOverviewStats,
  getAdminStatusBreakdown,
  getAllClientsWithBalances,
  getClientById,
  getDemoActivities,
  getRecentAdminLogs,
  mapLoadingRow,
  mapNotificationRow,
  mapTransactionRow,
  mapUserRow,
  mapWithdrawalRow,
  recordAdminAction,
} from './server/db.ts';
import {
  constantTimeEqual,
  createRateLimiter,
  generateNumericCode,
  generateSessionToken,
  generateUniqueRef,
  hashPassword,
  hashToken,
  verifyPassword,
} from './server/security.ts';
import { attachWebSocketServer, broadcastAllClients, notifyAdminSockets, notifyClientSocket } from './server/realtime.ts';
import type { ClientUser, PayoutAccountType, RequestStatus } from './src/shared/types.ts';

import crypto from 'node:crypto';
dotenv.config();

function resolveListenPort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === '--port' || arg === '-p') && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) return envPort;
  return 3000;
}

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = resolveListenPort();
const AVATARS_DIR = path.resolve(ROOT_DIR, 'data', 'avatars');
fs.mkdirSync(AVATARS_DIR, { recursive: true });
const app = express();

app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

interface AuthedClientRequest extends Request {
  clientUser?: ClientUser;
  sessionTokenHash?: string;
}

interface AuthedAdminRequest extends Request {
  adminUser?: { id: number | null; email: string; role: string };
  sessionTokenHash?: string;
}

const authLimiter = createRateLimiter(5 * 60 * 1000, 25, 'auth');
const mutationLimiter = createRateLimiter(60 * 1000, 45, 'mutation');

const adminLockouts = new Map<string, { fails: number; lockedUntil: number }>();

function getClientIp(req: Request): string {
  return (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function createSession(subjectType: 'client' | 'admin', subjectId: number, subjectEmail: string, ttlHours: number): string {
  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const now = new Date();
  const expires = new Date(now.getTime() + ttlHours * 60 * 60 * 1000);
  db.prepare(
    `INSERT INTO sessions (token_hash, subject_type, subject_id, subject_email, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, subjectType, subjectId, subjectEmail, expires.toISOString(), now.toISOString());
  return rawToken;
}

function requireClient(req: AuthedClientRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  const tokenHash = hashToken(token);
  const nowIso = new Date().toISOString();
  const session = db
    .prepare(
      `SELECT subject_id FROM sessions
       WHERE token_hash = ? AND subject_type = 'client' AND expires_at > ?`
    )
    .get(tokenHash, nowIso) as { subject_id: number } | undefined;

  if (!session) {
    return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
  }

  const user = getClientById(Number(session.subject_id));
  if (!user) {
    return res.status(401).json({ error: 'Account not found.' });
  }

  req.clientUser = user;
  req.sessionTokenHash = tokenHash;
  return next();
}

function requireActiveClient(req: AuthedClientRequest, res: Response, next: NextFunction) {
  if (!req.clientUser) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (req.clientUser.accountStatus === 'suspended') {
    return res.status(403).json({ error: 'Your account is currently suspended. Contact an administrator.' });
  }
  return next();
}

function requireAdmin(req: AuthedAdminRequest, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required.' });
  }
  const tokenHash = hashToken(token);
  const nowIso = new Date().toISOString();
  const session = db
    .prepare(
      `SELECT subject_id, subject_email FROM sessions
       WHERE token_hash = ? AND subject_type = 'admin' AND expires_at > ?`
    )
    .get(tokenHash, nowIso) as { subject_id: number; subject_email: string } | undefined;

  if (!session) {
    return res.status(401).json({ error: 'Admin session expired or invalid.' });
  }

  req.adminUser = {
    id: session.subject_id > 0 ? Number(session.subject_id) : null,
    email: session.subject_email,
    role: 'super_admin',
  };
  req.sessionTokenHash = tokenHash;
  return next();
}

function getClientDashboardPayload(userId: number) {
  const user = getClientById(userId);
  const balances = calculateUserBalances(userId);

  const transactions = (
    db
      .prepare(
        `SELECT t.*, u.full_name AS client_name, u.client_code, u.email AS client_email
         FROM transactions t
         JOIN users u ON t.user_id = u.id
         WHERE t.user_id = ?
         ORDER BY t.created_at DESC LIMIT 100`
      )
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapTransactionRow);

  const loadingRequests = (
    db
      .prepare(`SELECT * FROM loading_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`)
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapLoadingRow);

  const withdrawalRequests = (
    db
      .prepare(`SELECT * FROM withdrawal_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`)
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapWithdrawalRow);

  const notifications = (
    db
      .prepare(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`)
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapNotificationRow);

  return {
    user,
    balances,
    transactions,
    loadingRequests,
    withdrawalRequests,
    notifications,
  };
}

// ---------- CLIENT AUTHENTICATION ----------

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(100),
  country: z.string().trim().min(2, 'Please select a country.').max(100),
  countryCode: z.string().trim().min(1).max(12),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9\-\s()]{6,18}$/, 'Please enter a valid phone number.'),
  email: z.string().trim().email('Please enter a valid email address.').max(160),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters long.')
    .max(128)
    .regex(/[A-Za-z]/, 'Password must contain at least one letter.')
    .regex(/[0-9]/, 'Password must contain at least one number.'),
});

app.post('/api/auth/register', authLimiter, (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
  }

  const { fullName, country, countryCode, phone, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();
  const normalizedDigits = phone.replace(/\D/g, '');
  if (normalizedDigits.length < 6 || normalizedDigits.length > 15) {
    return res.status(400).json({ error: 'Phone number must contain between 6 and 15 digits.' });
  }
  const fullPhone = `${countryCode} ${phone.replace(/\s+/g, ' ').trim()}`;

  const existingEmail = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .get(normalizedEmail);
  if (existingEmail) {
    return res.status(409).json({ error: 'An account with this email address already exists.' });
  }

  const existingPhone = db.prepare(`SELECT id FROM users WHERE phone = ?`).get(fullPhone);
  if (existingPhone) {
    return res.status(409).json({ error: 'An account with this phone number already exists.' });
  }

  const passwordHash = hashPassword(password);
  const now = new Date().toISOString();
  const clientCode = `CL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  try {
    db.exec('BEGIN IMMEDIATE');
    const inserted = db
      .prepare(
        `INSERT INTO users (client_code, full_name, email, phone, country, country_code, password_hash, account_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
         RETURNING id, client_code, full_name, email, phone, country, country_code, avatar_url, account_status, notify_email, notify_in_app, notify_security, dollar_account, bitcoin_account, transfer_account, preferred_payout_account, payout_choice_requested, payout_choice_prompt, payout_choice_updated_at, created_at`
      )
      .get(clientCode, fullName, normalizedEmail, fullPhone, country, countryCode, passwordHash, now) as Record<
      string,
      unknown
    >;

    const user = mapUserRow(inserted);
    createNotification(
      user.id,
      'Welcome to CASH',
      `Your Cash App Loading Program account (${user.clientCode}) is active. You can submit loading requests and track transactions anytime.`,
      'account'
    );
    db.exec('COMMIT');

    const token = createSession('client', user.id, user.email, 24);
    notifyAdminSockets('admin:sync', { type: 'client:registered', userId: user.id });

    return res.status(201).json({
      token,
      ...getClientDashboardPayload(user.id),
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    console.error('Registration error:', err);
    return res.status(500).json({ error: 'Unable to complete registration right now.' });
  }
});

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
  password: z.string().min(1, 'Please enter your password.'),
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid sign-in details.' });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const row = db
    .prepare(`SELECT * FROM users WHERE LOWER(email) = ?`)
    .get(normalizedEmail) as Record<string, unknown> | undefined;

  if (!row) {
    return res.status(401).json({ error: 'Account not found. Please check your email address or create a new account.' });
  }

  const valid = verifyPassword(parsed.data.password, String(row.password_hash));
  if (!valid) {
    return res.status(401).json({ error: 'Incorrect password. Please verify your password or use password recovery.' });
  }

  if (String(row.account_status) === 'suspended') {
    return res.status(403).json({ error: 'This account has been suspended. Please contact an administrator for assistance.' });
  }

  const user = mapUserRow(row);
  const token = createSession('client', user.id, user.email, 24);
  return res.json({
    token,
    ...getClientDashboardPayload(user.id),
  });
});

app.post('/api/auth/logout', (req: AuthedClientRequest, res) => {
  const token = extractBearerToken(req);
  if (token) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(hashToken(token));
  }
  return res.json({ ok: true });
});

const recoveryRequestSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.'),
});

app.post('/api/auth/recovery/request', authLimiter, (req, res) => {
  const parsed = recoveryRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid email is required.' });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const userRow = db
    .prepare(`SELECT id, email FROM users WHERE LOWER(email) = ?`)
    .get(normalizedEmail) as { id: number; email: string } | undefined;

  if (userRow) {
    const now = new Date().toISOString();
    const existingPending = db
      .prepare(
        `SELECT id FROM password_recovery_requests
         WHERE user_id = ? AND status IN ('pending', 'code_sent')
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(userRow.id) as { id: number } | undefined;

    if (existingPending) {
      db.prepare(
        `UPDATE password_recovery_requests SET status = 'pending', updated_at = ? WHERE id = ?`
      ).run(now, existingPending.id);
    } else {
      db.prepare(
        `INSERT INTO password_recovery_requests (user_id, email, status, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, ?)`
      ).run(userRow.id, userRow.email, now, now);
    }

    notifyAdminSockets('admin:sync', { type: 'recovery:requested', userId: userRow.id });
  }

  return res.json({
    message:
      'If an account is registered with that email address, your recovery request has been sent to the administrator to dispatch a verification code to your email.',
  });
});

const recoveryResetSchema = z.object({
  email: z.string().trim().email('Valid email address is required.'),
  code: z.string().trim().regex(/^\d{6}$/, 'Verification code must be 6 digits.'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters.')
    .max(128)
    .regex(/[A-Za-z]/, 'New password must include a letter.')
    .regex(/[0-9]/, 'New password must include a number.'),
});

app.post('/api/auth/recovery/reset', authLimiter, (req, res) => {
  const parsed = recoveryResetSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset details.' });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const codeHash = hashToken(parsed.data.code);
  const nowIso = new Date().toISOString();

  const userRow = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = ?`)
    .get(normalizedEmail) as { id: number } | undefined;

  if (!userRow) {
    return res.status(400).json({ error: 'Invalid or expired verification code.' });
  }

  const tokenRow = db
    .prepare(
      `SELECT id FROM password_reset_tokens
       WHERE user_id = ? AND token_hash = ? AND used = 0 AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(userRow.id, codeHash, nowIso) as { id: number } | undefined;

  if (!tokenRow) {
    return res.status(400).json({ error: 'Invalid or expired verification code.' });
  }

  const newHash = hashPassword(parsed.data.newPassword);
  db.exec('BEGIN IMMEDIATE');
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, userRow.id);
  db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE id = ?`).run(tokenRow.id);
  db.prepare(
    `UPDATE password_recovery_requests SET status = 'completed', updated_at = ?
     WHERE user_id = ? AND status != 'completed'`
  ).run(nowIso, userRow.id);
  db.prepare(`DELETE FROM sessions WHERE subject_type = 'client' AND subject_id = ?`).run(userRow.id);
  createNotification(
    userRow.id,
    'Password Reset Completed',
    'Your account password was securely updated via password recovery.',
    'security'
  );
  db.exec('COMMIT');

  notifyAdminSockets('admin:sync', { type: 'recovery:completed', userId: userRow.id });
  return res.json({ message: 'Your password has been updated. You can now sign in with your new password.' });
});

// ---------- CLIENT DASHBOARD & ACTIONS ----------

app.get('/api/client/dashboard', requireClient, (req: AuthedClientRequest, res) => {
  const userId = req.clientUser!.id;
  return res.json(getClientDashboardPayload(userId));
});

const loadingRequestSchema = z.object({
  amount: z.number().finite().min(1, 'Minimum loading amount is $1.00.').max(100000, 'Maximum single request is $100,000.00.'),
  cashTag: z.string().trim().max(64).optional().default(''),
  paymentReference: z.string().trim().max(80).optional().default(''),
  description: z.string().trim().max(240).optional().default(''),
  targetAccount: z.enum(['dollar', 'bitcoin', 'transfer']).optional(),
});

app.post('/api/client/loading-requests', requireClient, requireActiveClient, mutationLimiter, (req: AuthedClientRequest, res) => {
  const parsed = loadingRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid loading request.' });
  }

  const user = req.clientUser!;
  const amountCents = Math.round(parsed.data.amount * 100);
  if (amountCents < 100) {
    return res.status(400).json({ error: 'Minimum loading amount is $1.00.' });
  }

  const cashTag = parsed.data.cashTag || null;
  const paymentReference = parsed.data.paymentReference || null;
  const targetAccount: PayoutAccountType | null = parsed.data.targetAccount || null;
  const description = parsed.data.description || 'Cash App loading request';

  // Duplicate request protection (within 20s for identical amount + paymentRef)
  const cutoffIso = new Date(Date.now() - 20_000).toISOString();
  const duplicateRecent = db
    .prepare(
      `SELECT id FROM loading_requests
       WHERE user_id = ? AND amount = ? AND COALESCE(payment_reference, '') = ? AND created_at > ?`
    )
    .get(user.id, amountCents, paymentReference || '', cutoffIso);

  if (duplicateRecent) {
    return res.status(409).json({
      error: 'A matching loading request was just submitted. Please wait a moment before submitting again.',
    });
  }

  if (paymentReference) {
    const existingRef = db
      .prepare(
        `SELECT id FROM loading_requests
         WHERE user_id = ? AND LOWER(payment_reference) = LOWER(?) AND status != 'rejected'`
      )
      .get(user.id, paymentReference);
    if (existingRef) {
      return res.status(409).json({ error: 'This payment reference has already been submitted.' });
    }
  }

  const reference = generateUniqueRef('LD');
  const now = new Date().toISOString();
  const formattedDollars = (amountCents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  try {
    db.exec('BEGIN IMMEDIATE');
    const lrRow = db
      .prepare(
        `INSERT INTO loading_requests (user_id, amount, cash_tag, payment_reference, target_account, reference, status, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)
         RETURNING *`
      )
      .get(user.id, amountCents, cashTag, paymentReference, targetAccount, reference, description, now, now) as Record<
      string,
      unknown
    >;

    db.prepare(
      `INSERT INTO transactions (user_id, transaction_type, channel, target_account, amount, status, reference, description, created_at, updated_at)
       VALUES (?, 'funds_loaded', 'Cash App Loading Program', ?, ?, 'pending', ?, ?, ?, ?)`
    ).run(user.id, targetAccount, amountCents, reference, description, now, now);

    createNotification(
      user.id,
      'Loading Request Submitted',
      `Your loading request of ${formattedDollars} (${reference}) has been received and is awaiting review.`,
      'loading'
    );
    db.exec('COMMIT');

    notifyClientSocket(user.id, 'client:sync', { type: 'loading:created', reference });
    notifyAdminSockets('admin:sync', { type: 'loading:created', userId: user.id, reference });

    return res.status(201).json({
      loadingRequest: mapLoadingRow(lrRow),
      dashboard: getClientDashboardPayload(user.id),
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    console.error('Create loading request error:', err);
    return res.status(500).json({ error: 'Failed to submit loading request.' });
  }
});

const withdrawalRequestSchema = z.object({
  amount: z.number().finite().min(1, 'Minimum withdrawal amount is $1.00.').max(100000),
  payoutMethod: z.enum([
    'Dollar Account',
    'Bitcoin Account',
    'Transfer Account',
    'Cash App',
    'Bank Transfer (ACH)',
    'Wire Transfer',
    'Instant Debit',
  ]),
  payoutDetails: z.string().trim().min(3, 'Please provide your payout destination details.').max(180),
});

app.post('/api/client/withdrawals', requireClient, requireActiveClient, mutationLimiter, (req: AuthedClientRequest, res) => {
  const parsed = withdrawalRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid withdrawal request.' });
  }

  const user = req.clientUser!;
  const amountCents = Math.round(parsed.data.amount * 100);
  if (amountCents < 100) {
    return res.status(400).json({ error: 'Minimum withdrawal amount is $1.00.' });
  }

  const cutoffIso = new Date(Date.now() - 20_000).toISOString();
  const duplicateRecent = db
    .prepare(
      `SELECT id FROM withdrawal_requests
       WHERE user_id = ? AND amount = ? AND payout_method = ? AND created_at > ?`
    )
    .get(user.id, amountCents, parsed.data.payoutMethod, cutoffIso);

  if (duplicateRecent) {
    return res.status(409).json({
      error: 'A matching withdrawal request was just submitted. Please wait before submitting again.',
    });
  }

  const reference = generateUniqueRef('WD');
  const now = new Date().toISOString();
  const formattedDollars = (amountCents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  try {
    db.exec('BEGIN IMMEDIATE');
    const balances = calculateUserBalances(user.id);
    if (amountCents > balances.availableBalance) {
      db.exec('ROLLBACK');
      return res.status(400).json({
        error: `Insufficient available balance. Available: ${(balances.availableBalance / 100).toLocaleString('en-US', {
          style: 'currency',
          currency: 'USD',
        })}.`,
      });
    }

    const wrRow = db
      .prepare(
        `INSERT INTO withdrawal_requests (user_id, amount, payout_method, payout_details, reference, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)
         RETURNING *`
      )
      .get(
        user.id,
        amountCents,
        parsed.data.payoutMethod,
        parsed.data.payoutDetails,
        reference,
        now,
        now
      ) as Record<string, unknown>;

    const targetAccount: PayoutAccountType | null =
      parsed.data.payoutMethod === 'Dollar Account'
        ? 'dollar'
        : parsed.data.payoutMethod === 'Bitcoin Account'
          ? 'bitcoin'
          : parsed.data.payoutMethod === 'Transfer Account'
            ? 'transfer'
            : null;

    db.prepare(
      `INSERT INTO transactions (user_id, transaction_type, channel, target_account, amount, status, reference, description, created_at, updated_at)
       VALUES (?, 'withdrawal', 'Cash App Loading Program', ?, ?, 'pending', ?, ?, ?, ?)`
    ).run(
      user.id,
      targetAccount,
      amountCents,
      reference,
      `Withdrawal via ${parsed.data.payoutMethod}`,
      now,
      now
    );

    createNotification(
      user.id,
      'Withdrawal Request Submitted',
      `Your withdrawal request of ${formattedDollars} (${reference}) via ${parsed.data.payoutMethod} is pending review.`,
      'withdrawal'
    );
    db.exec('COMMIT');

    notifyClientSocket(user.id, 'client:sync', { type: 'withdrawal:created', reference });
    notifyAdminSockets('admin:sync', { type: 'withdrawal:created', userId: user.id, reference });

    return res.status(201).json({
      withdrawalRequest: mapWithdrawalRow(wrRow),
      dashboard: getClientDashboardPayload(user.id),
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    console.error('Create withdrawal error:', err);
    return res.status(500).json({ error: 'Failed to submit withdrawal request.' });
  }
});

app.post('/api/client/notifications/read', requireClient, (req: AuthedClientRequest, res) => {
  const userId = req.clientUser!.id;
  const notificationId = typeof req.body?.notificationId === 'number' ? req.body.notificationId : null;

  if (notificationId !== null) {
    db.prepare(`UPDATE notifications SET read_status = 1 WHERE id = ? AND user_id = ?`).run(notificationId, userId);
  } else {
    db.prepare(`UPDATE notifications SET read_status = 1 WHERE user_id = ?`).run(userId);
  }

  return res.json(getClientDashboardPayload(userId));
});

const updateSettingsSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().min(6).max(30),
  country: z.string().trim().min(2).max(100),
  countryCode: z.string().trim().min(1).max(12),
  notifyEmail: z.boolean(),
  notifyInApp: z.boolean(),
  notifySecurity: z.boolean(),
  currentPassword: z.string().optional(),
});

app.patch('/api/client/settings', requireClient, requireActiveClient, (req: AuthedClientRequest, res) => {
  const parsed = updateSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings data.' });
  }

  const currentUser = req.clientUser!;
  const data = parsed.data;
  const normalizedEmail = data.email.toLowerCase();

  const sensitiveChanged =
    normalizedEmail !== currentUser.email.toLowerCase() ||
    data.phone !== currentUser.phone ||
    data.fullName !== currentUser.fullName ||
    data.country !== currentUser.country;

  if (sensitiveChanged) {
    if (!data.currentPassword) {
      return res.status(400).json({
        error: 'Current password verification is required when changing profile or contact details.',
      });
    }
    const row = db
      .prepare(`SELECT password_hash FROM users WHERE id = ?`)
      .get(currentUser.id) as { password_hash: string } | undefined;
    if (!row || !verifyPassword(data.currentPassword, row.password_hash)) {
      return res.status(401).json({ error: 'Current password verification failed.' });
    }
  }

  if (normalizedEmail !== currentUser.email.toLowerCase()) {
    const duplicate = db
      .prepare(`SELECT id FROM users WHERE LOWER(email) = ? AND id != ?`)
      .get(normalizedEmail, currentUser.id);
    if (duplicate) {
      return res.status(409).json({ error: 'That email address is already registered to another account.' });
    }
  }

  db.prepare(
    `UPDATE users
     SET full_name = ?, email = ?, phone = ?, country = ?, country_code = ?,
         notify_email = ?, notify_in_app = ?, notify_security = ?
     WHERE id = ?`
  ).run(
    data.fullName,
    normalizedEmail,
    data.phone,
    data.country,
    data.countryCode,
    data.notifyEmail ? 1 : 0,
    data.notifyInApp ? 1 : 0,
    data.notifySecurity ? 1 : 0,
    currentUser.id
  );

  if (sensitiveChanged) {
    createNotification(
      currentUser.id,
      'Account Details Updated',
      'Your verified profile or contact information was updated in Account Settings.',
      'security'
    );
  }

  notifyAdminSockets('admin:sync', { type: 'client:updated', userId: currentUser.id });
  return res.json(getClientDashboardPayload(currentUser.id));
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters.')
    .max(128)
    .regex(/[A-Za-z]/, 'New password must include a letter.')
    .regex(/[0-9]/, 'New password must include a number.'),
});

app.post('/api/client/settings/password', requireClient, requireActiveClient, (req: AuthedClientRequest, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password payload.' });
  }

  const userId = req.clientUser!.id;
  const row = db
    .prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .get(userId) as { password_hash: string } | undefined;

  if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const newHash = hashPassword(parsed.data.newPassword);
  db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(newHash, userId);
  createNotification(
    userId,
    'Password Changed',
    'Your account password was changed successfully.',
    'security'
  );

  return res.json({
    message: 'Password updated successfully.',
    dashboard: getClientDashboardPayload(userId),
  });
});

const payoutAccountsSchema = z.object({
  dollarAccount: z.string().trim().max(160).optional(),
  bitcoinAccount: z.string().trim().max(160).optional(),
  transferAccount: z.string().trim().max(160).optional(),
  preferredPayoutAccount: z.enum(['dollar', 'bitcoin', 'transfer']).nullable().optional(),
});

app.post('/api/client/payout-accounts', requireClient, requireActiveClient, mutationLimiter, (req: AuthedClientRequest, res) => {
  const parsed = payoutAccountsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid receiving account details.' });
  }

  const user = req.clientUser!;
  const nextDollar = parsed.data.dollarAccount !== undefined ? parsed.data.dollarAccount : user.dollarAccount;
  const nextBitcoin = parsed.data.bitcoinAccount !== undefined ? parsed.data.bitcoinAccount : user.bitcoinAccount;
  const nextTransfer = parsed.data.transferAccount !== undefined ? parsed.data.transferAccount : user.transferAccount;
  const nextPref =
    parsed.data.preferredPayoutAccount !== undefined
      ? parsed.data.preferredPayoutAccount
      : user.preferredPayoutAccount;

  const nowIso = new Date().toISOString();
  const resolvedRequest = nextPref ? 0 : user.payoutChoiceRequested ? 1 : 0;

  db.prepare(
    `UPDATE users
     SET dollar_account = ?,
         bitcoin_account = ?,
         transfer_account = ?,
         preferred_payout_account = ?,
         payout_choice_requested = ?,
         payout_choice_updated_at = ?
     WHERE id = ?`
  ).run(nextDollar, nextBitcoin, nextTransfer, nextPref, resolvedRequest, nowIso, user.id);

  if (nextPref && user.payoutChoiceRequested) {
    const labelMap: Record<'dollar' | 'bitcoin' | 'transfer', string> = {
      dollar: 'Dollar Account',
      bitcoin: 'Bitcoin Account',
      transfer: 'Transfer Account',
    };
    createNotification(
      user.id,
      'Receiving Account Selected',
      `You selected ${labelMap[nextPref]} to receive your payment. Our admin team has received your selection.`,
      'account'
    );
  }

  notifyClientSocket(user.id, 'client:sync', { type: 'payout_accounts:updated' });
  notifyAdminSockets('admin:sync', { type: 'client:payout_selected', userId: user.id });

  return res.json(getClientDashboardPayload(user.id));
});

const avatarUploadSchema = z.object({
  imageDataUrl: z.string().min(30).max(1_800_000),
});

function verifyImageMagicBytes(buffer: Buffer, mimeSubtype: string): boolean {
  if (mimeSubtype === 'jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeSubtype === 'png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeSubtype === 'webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function removeAvatarFileIfLocal(avatarUrl: string | null) {
  if (!avatarUrl || !avatarUrl.startsWith('/api/avatars/')) return;
  const filename = avatarUrl.slice('/api/avatars/'.length);
  if (!/^avatar-\d+-[a-f0-9]+\.(jpg|png|webp)$/.test(filename)) return;
  const target = path.resolve(AVATARS_DIR, filename);
  if (target.startsWith(AVATARS_DIR + path.sep) && fs.existsSync(target)) {
    try {
      fs.unlinkSync(target);
    } catch {
      // ignore
    }
  }
}

function saveValidatedAvatarDataUrl(imageDataUrl: string, prefix: string): string | null {
  const match = imageDataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return null;

  const subtype = match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 1_200_000 || !verifyImageMagicBytes(buffer, subtype)) {
    return null;
  }

  const ext = subtype === 'jpeg' ? 'jpg' : subtype;
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `avatar-${safePrefix}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const targetPath = path.resolve(AVATARS_DIR, filename);

  if (!targetPath.startsWith(AVATARS_DIR + path.sep)) {
    return null;
  }

  fs.writeFileSync(targetPath, buffer);
  return `/api/avatars/${filename}`;
}

app.post('/api/client/avatar', requireClient, requireActiveClient, (req: AuthedClientRequest, res) => {
  const parsed = avatarUploadSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid profile image payload.' });
  }

  const userId = req.clientUser!.id;
  const avatarUrl = saveValidatedAvatarDataUrl(parsed.data.imageDataUrl, String(userId));
  if (!avatarUrl) {
    return res.status(400).json({ error: 'Image must be a valid PNG, JPEG, or WebP under 1.2MB.' });
  }

  removeAvatarFileIfLocal(req.clientUser!.avatarUrl);
  db.prepare(`UPDATE users SET avatar_url = ? WHERE id = ?`).run(avatarUrl, userId);
  notifyAdminSockets('admin:sync', { type: 'client:updated', userId });

  return res.json(getClientDashboardPayload(userId));
});

app.delete('/api/client/avatar', requireClient, requireActiveClient, (req: AuthedClientRequest, res) => {
  const userId = req.clientUser!.id;
  removeAvatarFileIfLocal(req.clientUser!.avatarUrl);
  db.prepare(`UPDATE users SET avatar_url = NULL WHERE id = ?`).run(userId);
  notifyAdminSockets('admin:sync', { type: 'client:updated', userId });
  return res.json(getClientDashboardPayload(userId));
});

app.get('/api/public/demo-activities', (_req, res) => {
  res.json({ activities: getDemoActivities(true) });
});

app.get('/api/avatars/:filename', (req, res) => {
  const filename = req.params.filename;
  if (!/^avatar-[a-zA-Z0-9_-]+-[a-f0-9]+\.(jpg|png|webp)$/.test(filename)) {
    return res.status(404).end();
  }
  const resolved = path.resolve(AVATARS_DIR, filename);
  if (!resolved.startsWith(AVATARS_DIR + path.sep) || !fs.existsSync(resolved)) {
    return res.status(404).end();
  }
  const ext = path.extname(filename).slice(1);
  const contentType = ext === 'jpg' ? 'image/jpeg' : ext === 'png' ? 'image/png' : 'image/webp';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.sendFile(resolved);
});

// ---------- ADMIN AUTHENTICATION & SETUP (PASSWORD-ONLY) ----------

function getEnvAdminCredentials() {
  const envPass = process.env.ADMIN_PASSWORD?.trim() || '';
  const envEmail = process.env.ADMIN_EMAIL?.trim() || 'Admin';
  return { envPass, envEmail };
}

app.get('/api/admin/status', (_req, res) => {
  const { envPass } = getEnvAdminCredentials();
  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM admin_users`).get() as { cnt: number };
  const configured = envPass.length > 0 || Number(countRow.cnt) > 0;
  res.json({
    configured,
    envManaged: envPass.length > 0,
  });
});

const adminSetupSchema = z.object({
  password: z.string().min(4, 'Admin passcode must be at least 4 characters.').max(128),
});

app.post('/api/admin/setup', authLimiter, (req, res) => {
  const { envPass } = getEnvAdminCredentials();
  if (envPass.length > 0) {
    return res.status(403).json({ error: 'Administrator credentials are managed by environment secrets.' });
  }

  const parsed = adminSetupSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup input.' });
  }

  const passwordHash = hashPassword(parsed.data.password);
  const now = new Date().toISOString();

  try {
    db.exec('BEGIN IMMEDIATE');
    const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM admin_users`).get() as { cnt: number };
    if (Number(countRow.cnt) > 0) {
      db.exec('ROLLBACK');
      return res.status(409).json({ error: 'Administrator passcode has already been initialized.' });
    }

    const adminRow = db
      .prepare(
        `INSERT INTO admin_users (email, password_hash, role, created_at)
         VALUES ('Administrator', ?, 'super_admin', ?)
         RETURNING id, email, role, created_at`
      )
      .get(passwordHash, now) as { id: number; email: string; role: string; created_at: string };

    recordAdminAction(adminRow.id, 'Administrator', 'ADMIN_INITIAL_SETUP', null, 'Initial administrator passcode claimed');
    db.exec('COMMIT');

    const token = createSession('admin', adminRow.id, 'Administrator', 12);
    return res.status(201).json({
      token,
      admin: { id: adminRow.id, email: 'Administrator', role: adminRow.role },
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    console.error('Admin setup error:', err);
    return res.status(500).json({ error: 'Failed to configure administrator passcode.' });
  }
});

const adminLoginSchema = z.object({
  password: z.string().min(1, 'Admin password is required.'),
});

app.post('/api/admin/login', authLimiter, (req, res) => {
  const ip = getClientIp(req);
  const lockEntry = adminLockouts.get(ip);
  if (lockEntry && lockEntry.lockedUntil > Date.now()) {
    const secs = Math.ceil((lockEntry.lockedUntil - Date.now()) / 1000);
    return res.status(429).json({
      error: `Too many failed administrator sign-in attempts. Locked for ${secs}s.`,
    });
  }

  const parsed = adminLoginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Password is required.' });
  }

  const recordFailedAdminAttempt = () => {
    const current = adminLockouts.get(ip) || { fails: 0, lockedUntil: 0 };
    current.fails += 1;
    if (current.fails >= 5) {
      current.lockedUntil = Date.now() + 5 * 60 * 1000;
      current.fails = 0;
      recordAdminAction(null, 'Security', 'ADMIN_LOCKOUT_TRIGGERED', null, `Temporary 5-minute lockout on IP ${ip}`);
    }
    adminLockouts.set(ip, current);
  };

  const password = parsed.data.password;
  const { envPass, envEmail } = getEnvAdminCredentials();

  // Environment-configured admin credential takes precedence
  if (envPass.length > 0) {
    if (!constantTimeEqual(password, envPass)) {
      recordFailedAdminAttempt();
      return res.status(401).json({ error: 'Incorrect administrator password.' });
    }

    adminLockouts.delete(ip);
    const token = createSession('admin', 0, envEmail, 12);
    recordAdminAction(null, envEmail, 'ADMIN_LOGIN', null, 'Administrator signed in');
    return res.json({
      token,
      admin: { id: null, email: envEmail, role: 'super_admin' },
    });
  }

  const adminRow = db
    .prepare(`SELECT * FROM admin_users ORDER BY id ASC LIMIT 1`)
    .get() as
    | { id: number; email: string; password_hash: string; role: string }
    | undefined;

  if (!adminRow || !verifyPassword(password, adminRow.password_hash)) {
    recordFailedAdminAttempt();
    return res.status(401).json({ error: 'Incorrect administrator password.' });
  }

  adminLockouts.delete(ip);
  const token = createSession('admin', adminRow.id, adminRow.email, 12);
  recordAdminAction(adminRow.id, adminRow.email, 'ADMIN_LOGIN', null, 'Administrator signed in');
  return res.json({
    token,
    admin: { id: adminRow.id, email: adminRow.email, role: adminRow.role },
  });
});

app.post('/api/admin/logout', requireAdmin, (req: AuthedAdminRequest, res) => {
  if (req.sessionTokenHash) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(req.sessionTokenHash);
  }
  return res.json({ ok: true });
});

// ---------- ADMIN DASHBOARD & OPERATIONS ----------

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const stats = getAdminOverviewStats();
  const recentClients = getAllClientsWithBalances().slice(0, 6);

  const recentLoading = (
    db
      .prepare(
        `SELECT lr.*, u.full_name AS client_name, u.client_code, u.email AS client_email, u.phone AS client_phone
         FROM loading_requests lr
         JOIN users u ON lr.user_id = u.id
         ORDER BY lr.created_at DESC LIMIT 8`
      )
      .all() as Array<Record<string, unknown>>
  ).map(mapLoadingRow);

  const recentWithdrawals = (
    db
      .prepare(
        `SELECT wr.*, u.full_name AS client_name, u.client_code, u.email AS client_email, u.phone AS client_phone
         FROM withdrawal_requests wr
         JOIN users u ON wr.user_id = u.id
         ORDER BY wr.created_at DESC LIMIT 8`
      )
      .all() as Array<Record<string, unknown>>
  ).map(mapWithdrawalRow);

  const recentTransactions = (
    db
      .prepare(
        `SELECT t.*, u.full_name AS client_name, u.client_code, u.email AS client_email
         FROM transactions t
         JOIN users u ON t.user_id = u.id
         ORDER BY t.created_at DESC LIMIT 10`
      )
      .all() as Array<Record<string, unknown>>
  ).map(mapTransactionRow);

  const recentLogs = getRecentAdminLogs(12);
  const dailyChart = getAdminChartSeries(7);
  const statusBreakdown = getAdminStatusBreakdown();

  return res.json({
    stats,
    recentClients,
    recentLoading,
    recentWithdrawals,
    recentTransactions,
    recentLogs,
    dailyChart,
    statusBreakdown,
  });
});

app.get('/api/admin/clients', requireAdmin, (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const clients = getAllClientsWithBalances(search);
  return res.json({ clients });
});

app.get('/api/admin/clients/:id', requireAdmin, (req, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid client ID.' });
  }

  const client = getClientById(userId);
  if (!client) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const balances = calculateUserBalances(userId);
  const transactions = (
    db
      .prepare(
        `SELECT t.*, u.full_name AS client_name, u.client_code, u.email AS client_email
         FROM transactions t
         JOIN users u ON t.user_id = u.id
         WHERE t.user_id = ?
         ORDER BY t.created_at DESC`
      )
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapTransactionRow);
  const loadingRequests = (
    db
      .prepare(`SELECT * FROM loading_requests WHERE user_id = ? ORDER BY created_at DESC`)
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapLoadingRow);
  const withdrawalRequests = (
    db
      .prepare(`SELECT * FROM withdrawal_requests WHERE user_id = ? ORDER BY created_at DESC`)
      .all(userId) as Array<Record<string, unknown>>
  ).map(mapWithdrawalRow);
  const notes = getAdminNotesForUser(userId);

  return res.json({
    client,
    balances,
    transactions,
    loadingRequests,
    withdrawalRequests,
    notes,
  });
});

const editClientSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160),
  phone: z.string().trim().min(6).max(30),
  country: z.string().trim().min(2).max(100),
  countryCode: z.string().trim().min(1).max(12),
});

app.patch('/api/admin/clients/:id', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = editClientSchema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid client update payload.' });
  }

  const existing = getClientById(userId);
  if (!existing) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const normalizedEmail = parsed.data.email.toLowerCase();
  const duplicateEmail = db
    .prepare(`SELECT id FROM users WHERE LOWER(email) = ? AND id != ?`)
    .get(normalizedEmail, userId);
  if (duplicateEmail) {
    return res.status(409).json({ error: 'Another client already uses this email address.' });
  }

  db.prepare(
    `UPDATE users
     SET full_name = ?, email = ?, phone = ?, country = ?, country_code = ?
     WHERE id = ?`
  ).run(parsed.data.fullName, normalizedEmail, parsed.data.phone, parsed.data.country, parsed.data.countryCode, userId);

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'CLIENT_PROFILE_UPDATED',
    userId,
    `Updated profile details for ${parsed.data.fullName} (${existing.clientCode})`
  );

  notifyClientSocket(userId, 'client:sync', { type: 'profile:updated' });
  notifyAdminSockets('admin:sync', { type: 'client:updated', userId });
  return res.json({ client: getClientById(userId) });
});

const accountStatusSchema = z.object({
  accountStatus: z.enum(['active', 'suspended']),
  reason: z.string().trim().max(240).optional(),
});

app.post('/api/admin/clients/:id/status', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = accountStatusSchema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid status update request.' });
  }

  const existing = getClientById(userId);
  if (!existing) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const nextStatus = parsed.data.accountStatus;
  db.exec('BEGIN IMMEDIATE');
  db.prepare(`UPDATE users SET account_status = ? WHERE id = ?`).run(nextStatus, userId);

  if (nextStatus === 'suspended') {
    db.prepare(`DELETE FROM sessions WHERE subject_type = 'client' AND subject_id = ?`).run(userId);
  }

  createNotification(
    userId,
    nextStatus === 'active' ? 'Account Activated' : 'Account Suspended',
    nextStatus === 'active'
      ? 'Your account status has been restored to active by an administrator.'
      : `Your account has been suspended.${parsed.data.reason ? ` Reason: ${parsed.data.reason}` : ''}`,
    'account'
  );

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    nextStatus === 'active' ? 'CLIENT_ACTIVATED' : 'CLIENT_SUSPENDED',
    userId,
    `Set account status to ${nextStatus} for ${existing.fullName}${parsed.data.reason ? ` (${parsed.data.reason})` : ''}`
  );
  db.exec('COMMIT');

  notifyClientSocket(userId, 'client:sync', { type: 'account:status', accountStatus: nextStatus });
  notifyAdminSockets('admin:sync', { type: 'client:status', userId, accountStatus: nextStatus });
  return res.json({ client: getClientById(userId) });
});

const noteSchema = z.object({
  note: z.string().trim().min(2, 'Note cannot be empty.').max(1000),
});

app.post('/api/admin/clients/:id/notes', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = noteSchema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid note payload.' });
  }

  const existing = getClientById(userId);
  if (!existing) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO account_notes (user_id, admin_id, admin_email, note, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(userId, req.adminUser!.id, req.adminUser!.email, parsed.data.note, now);

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'CLIENT_NOTE_ADDED',
    userId,
    `Added administrative note on ${existing.fullName}`
  );

  return res.status(201).json({ notes: getAdminNotesForUser(userId) });
});

const adjustmentSchema = z.object({
  transactionType: z.enum(['adjustment', 'refund']),
  amount: z.number().finite().refine((v) => Math.abs(v) >= 0.01 && Math.abs(v) <= 100000, {
    message: 'Amount must be between $0.01 and $100,000.00.',
  }),
  description: z.string().trim().min(3, 'Please provide a clear description.').max(240),
});

app.post('/api/admin/clients/:id/adjustment', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = adjustmentSchema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid adjustment payload.' });
  }

  const client = getClientById(userId);
  if (!client) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const amountCents = Math.round(parsed.data.amount * 100);
  const refPrefix = parsed.data.transactionType === 'refund' ? 'RF' : 'AJ';
  const reference = generateUniqueRef(refPrefix);
  const now = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    `INSERT INTO transactions (user_id, transaction_type, channel, amount, status, reference, description, created_at, updated_at)
     VALUES (?, ?, 'Cash App Loading Program', ?, 'successful', ?, ?, ?, ?)`
  ).run(userId, parsed.data.transactionType, amountCents, reference, parsed.data.description, now, now);

  const formattedDollars = (Math.abs(amountCents) / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
  const label = parsed.data.transactionType === 'refund' ? 'Refund Issued' : 'Balance Adjustment';
  createNotification(
    userId,
    label,
    `${label} of ${amountCents < 0 ? '-' : '+'}${formattedDollars} (${reference}): ${parsed.data.description}`,
    'transaction'
  );

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    parsed.data.transactionType === 'refund' ? 'REFUND_ISSUED' : 'BALANCE_ADJUSTMENT',
    userId,
    `${label} ${amountCents < 0 ? '-' : '+'}${formattedDollars} for ${client.fullName} (${reference})`
  );
  db.exec('COMMIT');

  notifyClientSocket(userId, 'client:sync', { type: 'transaction:created', reference });
  notifyAdminSockets('admin:sync', { type: 'transaction:created', userId, reference });

  return res.status(201).json({
    balances: calculateUserBalances(userId),
  });
});

const requestPayoutAccountSchema = z.object({
  prompt: z.string().trim().max(260).optional(),
});

app.post('/api/admin/clients/:id/request-payout-account', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = requestPayoutAccountSchema.safeParse(req.body || {});
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid client ID or prompt.' });
  }

  const client = getClientById(userId);
  if (!client) {
    return res.status(404).json({ error: 'Client not found.' });
  }

  const promptText =
    parsed.data.prompt?.trim() ||
    'Please choose which receiving account you would like to use for your payment: Dollar Account, Bitcoin Account, or Transfer Account.';
  const nowIso = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    `UPDATE users
     SET payout_choice_requested = 1,
         payout_choice_prompt = ?,
         payout_choice_updated_at = ?
     WHERE id = ?`
  ).run(promptText, nowIso, userId);

  createNotification(
    userId,
    'Choose Payment Receiving Account',
    promptText,
    'account'
  );

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'PAYOUT_ACCOUNT_REQUESTED',
    userId,
    `Asked ${client.fullName} (${client.clientCode}) to choose Dollar Account, Bitcoin Account, or Transfer Account`
  );
  db.exec('COMMIT');

  notifyClientSocket(userId, 'client:sync', { type: 'payout_account:requested' });
  notifyAdminSockets('admin:sync', { type: 'payout_account:requested', userId });
  return res.json({ client: getClientById(userId) });
});

const adminLoadAccountSchema = z.object({
  targetAccount: z.enum(['dollar', 'bitcoin', 'transfer']),
  amount: z.number().finite().min(1, 'Minimum load amount is $1.00.').max(500000, 'Maximum load amount is $500,000.00.'),
  destinationDetails: z.string().trim().max(160).optional().default(''),
  description: z.string().trim().max(240).optional().default(''),
});

app.post('/api/admin/clients/:id/load-account', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  const parsed = adminLoadAccountSchema.safeParse(req.body);
  if (!Number.isInteger(userId) || userId <= 0 || !parsed.success) {
    return res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid account load payload.' });
  }

  const amountCents = Math.round(parsed.data.amount * 100);
  if (amountCents < 100) {
    return res.status(400).json({ error: 'Minimum load amount is $1.00.' });
  }

  const labelMap: Record<PayoutAccountType, string> = {
    dollar: 'Dollar Account',
    bitcoin: 'Bitcoin Account',
    transfer: 'Transfer Account',
  };
  const targetAccount: PayoutAccountType = parsed.data.targetAccount;
  const accountLabel = labelMap[targetAccount];
  const reference = generateUniqueRef('LD');
  const now = new Date().toISOString();
  const formattedDollars = (amountCents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  try {
    db.exec('BEGIN IMMEDIATE');
    const client = getClientById(userId);
    if (!client) {
      db.exec('ROLLBACK');
      return res.status(404).json({ error: 'Client not found.' });
    }

    const existingSaved =
      targetAccount === 'dollar'
        ? client.dollarAccount
        : targetAccount === 'bitcoin'
          ? client.bitcoinAccount
          : client.transferAccount;

    const customDest = parsed.data.destinationDetails.trim();
    const resolvedDest = customDest || existingSaved || accountLabel;

    if (customDest && !existingSaved) {
      if (targetAccount === 'dollar') {
        db.prepare(`UPDATE users SET dollar_account = ? WHERE id = ?`).run(customDest, userId);
      } else if (targetAccount === 'bitcoin') {
        db.prepare(`UPDATE users SET bitcoin_account = ? WHERE id = ?`).run(customDest, userId);
      } else {
        db.prepare(`UPDATE users SET transfer_account = ? WHERE id = ?`).run(customDest, userId);
      }
    }

    const description = parsed.data.description.trim() || `Loaded to ${accountLabel} (${resolvedDest})`;

    db.prepare(
      `INSERT INTO loading_requests (
        user_id, amount, cash_tag, payment_reference, target_account, reference, status, description, reviewed_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'successful', ?, ?, ?, ?)`
    ).run(
      userId,
      amountCents,
      accountLabel,
      resolvedDest,
      targetAccount,
      reference,
      description,
      req.adminUser!.email,
      now,
      now
    );

    db.prepare(
      `INSERT INTO transactions (
        user_id, transaction_type, channel, target_account, amount, status, reference, description, created_at, updated_at
      ) VALUES (?, 'funds_loaded', 'Cash App Loading Program', ?, ?, 'successful', ?, ?, ?, ?)`
    ).run(userId, targetAccount, amountCents, reference, description, now, now);

    createNotification(
      userId,
      `Funds Loaded to ${accountLabel}`,
      `${formattedDollars} (${reference}) has been loaded to your ${accountLabel} (${resolvedDest}) via Cash App Loading Program.`,
      'loading'
    );

    recordAdminAction(
      req.adminUser!.id,
      req.adminUser!.email,
      'ADMIN_ACCOUNT_LOADED',
      userId,
      `Loaded ${formattedDollars} to ${client.fullName}'s ${accountLabel} (${reference})`
    );
    db.exec('COMMIT');

    notifyClientSocket(userId, 'client:sync', { type: 'account:loaded', reference, targetAccount });
    notifyAdminSockets('admin:sync', { type: 'account:loaded', userId, reference, targetAccount });

    return res.status(201).json({
      ok: true,
      reference,
      targetAccount,
      client: getClientById(userId),
      balances: calculateUserBalances(userId),
    });
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    console.error('Admin account load error:', err);
    return res.status(500).json({ error: 'Failed to load funds to client account.' });
  }
});

app.get('/api/admin/loading-requests', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT lr.*, u.full_name AS client_name, u.client_code, u.email AS client_email, u.phone AS client_phone
       FROM loading_requests lr
       JOIN users u ON lr.user_id = u.id
       ORDER BY lr.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return res.json({ loadingRequests: rows.map(mapLoadingRow) });
});

const statusChangeSchema = z.object({
  status: z.enum(['pending', 'processing', 'successful', 'on_hold', 'rejected']),
  reason: z.string().trim().max(300).optional().default(''),
});

function formatStatusLabel(status: RequestStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending';
    case 'processing':
      return 'Processing';
    case 'successful':
      return 'Successful';
    case 'on_hold':
      return 'On Hold';
    case 'rejected':
      return 'Rejected';
  }
}

app.post('/api/admin/loading-requests/:id/status', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const reqId = Number(req.params.id);
  const parsed = statusChangeSchema.safeParse(req.body);
  if (!Number.isInteger(reqId) || reqId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid status update.' });
  }

  const existing = db
    .prepare(
      `SELECT lr.*, u.full_name AS client_name
       FROM loading_requests lr
       JOIN users u ON lr.user_id = u.id
       WHERE lr.id = ?`
    )
    .get(reqId) as Record<string, unknown> | undefined;

  if (!existing) {
    return res.status(404).json({ error: 'Loading request not found.' });
  }

  const nextStatus = parsed.data.status;
  const reason = parsed.data.reason.trim();
  if ((nextStatus === 'on_hold' || nextStatus === 'rejected') && !reason) {
    return res.status(400).json({
      error: `Please provide a clear reason when marking a request as ${formatStatusLabel(nextStatus)}.`,
    });
  }

  const now = new Date().toISOString();
  const userId = Number(existing.user_id);
  const reference = String(existing.reference);
  const amountDollars = (Number(existing.amount) / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    `UPDATE loading_requests
     SET status = ?, hold_reason = ?, reviewed_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextStatus, reason || null, req.adminUser!.email, now, reqId);

  db.prepare(
    `UPDATE transactions
     SET status = ?, hold_reason = ?, updated_at = ?
     WHERE reference = ?`
  ).run(nextStatus, reason || null, now, reference);

  let notifTitle = `Loading Request ${formatStatusLabel(nextStatus)}`;
  let notifMessage = `Your loading request ${reference} (${amountDollars}) is now ${formatStatusLabel(nextStatus)}.`;
  if (nextStatus === 'successful') {
    notifTitle = 'Loading Request Completed';
    notifMessage = `Your loading request ${reference} for ${amountDollars} has been verified and credited to your available balance.`;
  } else if (nextStatus === 'processing') {
    notifTitle = 'Loading Request Approved & Processing';
    notifMessage = `Your loading request ${reference} for ${amountDollars} has been approved and is currently processing.`;
  } else if (nextStatus === 'on_hold') {
    notifTitle = 'Loading Request On Hold';
    notifMessage = `Your loading request ${reference} (${amountDollars}) was placed on hold. Reason: ${reason}`;
  } else if (nextStatus === 'rejected') {
    notifTitle = 'Loading Request Rejected';
    notifMessage = `Your loading request ${reference} (${amountDollars}) was rejected. Reason: ${reason}`;
  }

  createNotification(userId, notifTitle, notifMessage, 'loading');
  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    `LOADING_${nextStatus.toUpperCase()}`,
    userId,
    `Set loading request ${reference} (${amountDollars}) for ${String(existing.client_name)} to ${nextStatus}${
      reason ? ` — Reason: ${reason}` : ''
    }`
  );
  db.exec('COMMIT');

  notifyClientSocket(userId, 'client:sync', { type: 'loading:updated', reference, status: nextStatus });
  notifyAdminSockets('admin:sync', { type: 'loading:updated', reference, status: nextStatus });

  return res.json({ ok: true });
});

app.get('/api/admin/withdrawal-requests', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT wr.*, u.full_name AS client_name, u.client_code, u.email AS client_email, u.phone AS client_phone
       FROM withdrawal_requests wr
       JOIN users u ON wr.user_id = u.id
       ORDER BY wr.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return res.json({ withdrawalRequests: rows.map(mapWithdrawalRow) });
});

app.post('/api/admin/withdrawal-requests/:id/status', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const reqId = Number(req.params.id);
  const parsed = statusChangeSchema.safeParse(req.body);
  if (!Number.isInteger(reqId) || reqId <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid status update.' });
  }

  const existing = db
    .prepare(
      `SELECT wr.*, u.full_name AS client_name
       FROM withdrawal_requests wr
       JOIN users u ON wr.user_id = u.id
       WHERE wr.id = ?`
    )
    .get(reqId) as Record<string, unknown> | undefined;

  if (!existing) {
    return res.status(404).json({ error: 'Withdrawal request not found.' });
  }

  const nextStatus = parsed.data.status;
  const reason = parsed.data.reason.trim();
  if ((nextStatus === 'on_hold' || nextStatus === 'rejected') && !reason) {
    return res.status(400).json({
      error: `Please provide a clear explanation when marking a withdrawal as ${formatStatusLabel(nextStatus)}.`,
    });
  }

  const now = new Date().toISOString();
  const userId = Number(existing.user_id);
  const reference = String(existing.reference);
  const amountDollars = (Number(existing.amount) / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });

  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    `UPDATE withdrawal_requests
     SET status = ?, hold_reason = ?, reviewed_by = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextStatus, reason || null, req.adminUser!.email, now, reqId);

  db.prepare(
    `UPDATE transactions
     SET status = ?, hold_reason = ?, updated_at = ?
     WHERE reference = ?`
  ).run(nextStatus, reason || null, now, reference);

  let notifTitle = `Withdrawal ${formatStatusLabel(nextStatus)}`;
  let notifMessage = `Your withdrawal request ${reference} (${amountDollars}) is now ${formatStatusLabel(nextStatus)}.`;
  if (nextStatus === 'successful') {
    notifTitle = 'Withdrawal Completed';
    notifMessage = `Your payout of ${amountDollars} (${reference}) via ${String(existing.payout_method)} has been completed and verified.`;
  } else if (nextStatus === 'processing') {
    notifTitle = 'Withdrawal Processing';
    notifMessage = `Your withdrawal request ${reference} (${amountDollars}) has been approved and is currently being processed.`;
  } else if (nextStatus === 'on_hold') {
    notifTitle = 'Withdrawal Placed On Hold';
    notifMessage = `Your withdrawal ${reference} (${amountDollars}) has been placed on hold. Explanation: ${reason}`;
  } else if (nextStatus === 'rejected') {
    notifTitle = 'Withdrawal Rejected';
    notifMessage = `Your withdrawal ${reference} (${amountDollars}) was rejected and reserved funds returned to your available balance. Reason: ${reason}`;
  }

  createNotification(userId, notifTitle, notifMessage, 'withdrawal');
  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    `WITHDRAWAL_${nextStatus.toUpperCase()}`,
    userId,
    `Set withdrawal ${reference} (${amountDollars}) for ${String(existing.client_name)} to ${nextStatus}${
      reason ? ` — Reason: ${reason}` : ''
    }`
  );
  db.exec('COMMIT');

  notifyClientSocket(userId, 'client:sync', { type: 'withdrawal:updated', reference, status: nextStatus });
  notifyAdminSockets('admin:sync', { type: 'withdrawal:updated', reference, status: nextStatus });

  return res.json({ ok: true });
});

app.get('/api/admin/transactions', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT t.*, u.full_name AS client_name, u.client_code, u.email AS client_email
       FROM transactions t
       JOIN users u ON t.user_id = u.id
       ORDER BY t.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return res.json({ transactions: rows.map(mapTransactionRow) });
});

const adminSendNotificationSchema = z.object({
  target: z.enum(['all', 'user']),
  userId: z.number().int().positive().optional(),
  title: z.string().trim().min(2, 'Title is required.').max(120),
  message: z.string().trim().min(3, 'Message is required.').max(800),
});

app.post('/api/admin/notifications/send', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const parsed = adminSendNotificationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid notification payload.' });
  }

  const { target, userId, title, message } = parsed.data;
  if (target === 'user') {
    if (!userId) {
      return res.status(400).json({ error: 'Please select a target client.' });
    }
    const client = getClientById(userId);
    if (!client) {
      return res.status(404).json({ error: 'Client not found.' });
    }
    createNotification(userId, title, message, 'admin_message');
    recordAdminAction(
      req.adminUser!.id,
      req.adminUser!.email,
      'NOTIFICATION_SENT',
      userId,
      `Sent message "${title}" to ${client.fullName}`
    );
    notifyClientSocket(userId, 'client:sync', { type: 'notification:new' });
    return res.json({ sentCount: 1 });
  }

  const allUsers = db.prepare(`SELECT id FROM users`).all() as Array<{ id: number }>;
  db.exec('BEGIN IMMEDIATE');
  for (const row of allUsers) {
    createNotification(Number(row.id), title, message, 'announcement');
  }
  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'ANNOUNCEMENT_BROADCAST',
    null,
    `Broadcast "${title}" to ${allUsers.length} clients`
  );
  db.exec('COMMIT');

  broadcastAllClients('client:sync', { type: 'notification:new' });
  return res.json({ sentCount: allUsers.length });
});

app.get('/api/admin/recovery-requests', requireAdmin, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT pr.*, u.full_name AS client_name, u.client_code
       FROM password_recovery_requests pr
       JOIN users u ON pr.user_id = u.id
       ORDER BY pr.updated_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  return res.json({
    recoveryRequests: rows.map((row) => ({
      id: Number(row.id),
      userId: Number(row.user_id),
      clientName: String(row.client_name),
      clientCode: String(row.client_code),
      email: String(row.email),
      status: String(row.status),
      dispatchedBy: row.dispatched_by ? String(row.dispatched_by) : null,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    })),
  });
});

function issueAdminRecoveryCode(userId: number, adminId: number | null, adminEmail: string, recoveryRequestId?: number) {
  const client = getClientById(userId);
  if (!client) return null;

  const code = generateNumericCode(6);
  const codeHash = hashToken(code);
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 60 * 1000);
  const nowIso = now.toISOString();

  db.exec('BEGIN IMMEDIATE');
  db.prepare(`UPDATE password_reset_tokens SET used = 1 WHERE user_id = ? AND used = 0`).run(userId);
  db.prepare(
    `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at, used, created_at)
     VALUES (?, ?, ?, 0, ?)`
  ).run(userId, codeHash, expires.toISOString(), nowIso);

  if (recoveryRequestId) {
    db.prepare(
      `UPDATE password_recovery_requests SET status = 'code_sent', dispatched_by = ?, updated_at = ? WHERE id = ?`
    ).run(adminEmail, nowIso, recoveryRequestId);
  } else {
    db.prepare(
      `INSERT INTO password_recovery_requests (user_id, email, status, dispatched_by, created_at, updated_at)
       VALUES (?, ?, 'code_sent', ?, ?, ?)`
    ).run(userId, client.email, adminEmail, nowIso, nowIso);
  }

  createNotification(
    userId,
    'Recovery Code Issued',
    `An administrator generated a 6-digit password recovery code for dispatch to ${client.email}.`,
    'security'
  );
  recordAdminAction(
    adminId,
    adminEmail,
    'RECOVERY_CODE_DISPATCHED',
    userId,
    `Issued 6-digit recovery code for ${client.fullName} (${client.email})`
  );
  db.exec('COMMIT');

  notifyAdminSockets('admin:sync', { type: 'recovery:code_sent', userId });
  return {
    code,
    email: client.email,
    clientName: client.fullName,
    expiresAt: expires.toISOString(),
  };
}

async function trySendRecoveryEmail(toEmail: string, clientName: string, code: string): Promise<boolean> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !fromEmail) return false;
  try {
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        subject: 'CASH Account Password Recovery Code',
        text: `Hello ${clientName},\n\nYour 6-digit CASH password recovery verification code is: ${code}\n\nEnter this code in the Recovery tab on CASH to reset your password. This code expires in 30 minutes.\n`,
      }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

app.post('/api/admin/recovery-requests/:id/send-code', requireAdmin, mutationLimiter, async (req: AuthedAdminRequest, res) => {
  const reqId = Number(req.params.id);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    return res.status(400).json({ error: 'Invalid recovery request ID.' });
  }
  const row = db
    .prepare(`SELECT id, user_id FROM password_recovery_requests WHERE id = ?`)
    .get(reqId) as { id: number; user_id: number } | undefined;
  if (!row) {
    return res.status(404).json({ error: 'Recovery request not found.' });
  }
  const result = issueAdminRecoveryCode(Number(row.user_id), req.adminUser!.id, req.adminUser!.email, reqId);
  if (!result) {
    return res.status(404).json({ error: 'Client account not found.' });
  }
  const emailDelivered = await trySendRecoveryEmail(result.email, result.clientName, result.code);
  return res.json({ ...result, emailDelivered });
});

app.post('/api/admin/clients/:id/recovery-code', requireAdmin, mutationLimiter, async (req: AuthedAdminRequest, res) => {
  const userId = Number(req.params.id);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid client ID.' });
  }
  const result = issueAdminRecoveryCode(userId, req.adminUser!.id, req.adminUser!.email);
  if (!result) {
    return res.status(404).json({ error: 'Client account not found.' });
  }
  const emailDelivered = await trySendRecoveryEmail(result.email, result.clientName, result.code);
  return res.json({ ...result, emailDelivered });
});

// ---------- ADMIN DEMO ACTIVITY MANAGEMENT ----------

const demoActivitySchema = z.object({
  clientName: z.string().trim().min(2, 'Client name is required.').max(80),
  message: z.string().trim().min(4, 'Activity message is required.').max(220),
  avatarUrl: z.string().trim().optional(),
  avatarDataUrl: z.string().optional(),
  active: z.boolean().optional().default(true),
});

app.get('/api/admin/demo-activities', requireAdmin, (_req, res) => {
  return res.json({ activities: getDemoActivities(false) });
});

app.post('/api/admin/demo-activities', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const parsed = demoActivitySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid demo activity payload.' });
  }

  let resolvedAvatar = '/src/assets/images/demo_client_david_1796140184345.jpg';
  if (parsed.data.avatarDataUrl) {
    const saved = saveValidatedAvatarDataUrl(parsed.data.avatarDataUrl, 'demo');
    if (!saved) {
      return res.status(400).json({ error: 'Uploaded image must be a valid PNG, JPEG, or WebP under 1.2MB.' });
    }
    resolvedAvatar = saved;
  } else if (
    parsed.data.avatarUrl &&
    (parsed.data.avatarUrl.startsWith('/src/assets/images/') || parsed.data.avatarUrl.startsWith('/api/avatars/'))
  ) {
    resolvedAvatar = parsed.data.avatarUrl;
  }

  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const maxRow = db.prepare(`SELECT COALESCE(MAX(sort_order), 0) AS m FROM demo_activities`).get() as { m: number };

  db.prepare(
    `INSERT INTO demo_activities (client_name, avatar_url, message, activity_date, active, sort_order, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    parsed.data.clientName,
    resolvedAvatar,
    parsed.data.message,
    today,
    parsed.data.active ? 1 : 0,
    Number(maxRow.m) + 1,
    nowIso
  );

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'DEMO_ACTIVITY_CREATED',
    null,
    `Added daily demo activity for ${parsed.data.clientName}`
  );
  notifyAdminSockets('admin:sync', { type: 'demo:updated' });
  return res.status(201).json({ activities: getDemoActivities(false) });
});

app.patch('/api/admin/demo-activities/:id', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const id = Number(req.params.id);
  const parsed = demoActivitySchema.partial().safeParse(req.body);
  if (!Number.isInteger(id) || id <= 0 || !parsed.success) {
    return res.status(400).json({ error: 'Invalid demo activity update.' });
  }

  const existing = db.prepare(`SELECT * FROM demo_activities WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    return res.status(404).json({ error: 'Demo activity item not found.' });
  }

  let nextAvatar = String(existing.avatar_url);
  if (parsed.data.avatarDataUrl) {
    const saved = saveValidatedAvatarDataUrl(parsed.data.avatarDataUrl, 'demo');
    if (!saved) {
      return res.status(400).json({ error: 'Invalid uploaded image.' });
    }
    nextAvatar = saved;
  } else if (
    parsed.data.avatarUrl &&
    (parsed.data.avatarUrl.startsWith('/src/assets/images/') || parsed.data.avatarUrl.startsWith('/api/avatars/'))
  ) {
    nextAvatar = parsed.data.avatarUrl;
  }

  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  db.prepare(
    `UPDATE demo_activities
     SET client_name = ?, avatar_url = ?, message = ?, active = ?, activity_date = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    parsed.data.clientName ?? String(existing.client_name),
    nextAvatar,
    parsed.data.message ?? String(existing.message),
    parsed.data.active !== undefined ? (parsed.data.active ? 1 : 0) : Number(existing.active),
    today,
    nowIso,
    id
  );

  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'DEMO_ACTIVITY_UPDATED',
    null,
    `Updated daily demo activity #${id}`
  );
  notifyAdminSockets('admin:sync', { type: 'demo:updated' });
  return res.json({ activities: getDemoActivities(false) });
});

app.delete('/api/admin/demo-activities/:id', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid demo activity ID.' });
  }
  db.prepare(`DELETE FROM demo_activities WHERE id = ?`).run(id);
  recordAdminAction(req.adminUser!.id, req.adminUser!.email, 'DEMO_ACTIVITY_DELETED', null, `Deleted demo activity #${id}`);
  notifyAdminSockets('admin:sync', { type: 'demo:updated' });
  return res.json({ activities: getDemoActivities(false) });
});

app.post('/api/admin/demo-activities/refresh-daily', requireAdmin, mutationLimiter, (req: AuthedAdminRequest, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  db.prepare(`UPDATE demo_activities SET activity_date = ?, updated_at = ?`).run(today, nowIso);
  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'DEMO_ACTIVITY_DAILY_REFRESH',
    null,
    `Refreshed daily demo activity feed for ${today}`
  );
  notifyAdminSockets('admin:sync', { type: 'demo:updated' });
  return res.json({ activities: getDemoActivities(false) });
});

// ---------- ADMIN SECURITY CONTROLS ----------

app.get('/api/admin/security-summary', requireAdmin, (_req, res) => {
  const nowIso = new Date().toISOString();
  const activeSessions = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sessions WHERE subject_type = 'admin' AND expires_at > ?`)
    .get(nowIso) as { cnt: number };
  const clientSessions = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sessions WHERE subject_type = 'client' AND expires_at > ?`)
    .get(nowIso) as { cnt: number };
  res.json({
    activeAdminSessions: Number(activeSessions.cnt),
    activeClientSessions: Number(clientSessions.cnt),
    lockoutsActive: Array.from(adminLockouts.values()).filter((v) => v.lockedUntil > Date.now()).length,
  });
});

app.post('/api/admin/sessions/revoke-all', requireAdmin, (req: AuthedAdminRequest, res) => {
  db.prepare(`DELETE FROM sessions WHERE subject_type = 'admin' AND token_hash != ?`).run(req.sessionTokenHash || '');
  recordAdminAction(
    req.adminUser!.id,
    req.adminUser!.email,
    'ADMIN_SESSIONS_REVOKED',
    null,
    'Revoked all other active administrator sessions'
  );
  return res.json({ message: 'All other administrator sessions have been signed out.' });
});

app.get('/api/admin/audit-logs', requireAdmin, (_req, res) => {
  return res.json({ logs: getRecentAdminLogs(150) });
});

app.post('/api/admin/settings/password', requireAdmin, (req: AuthedAdminRequest, res) => {
  const { envPass } = getEnvAdminCredentials();
  if (envPass.length > 0) {
    return res.status(400).json({
      error: 'Admin password is managed by environment configuration (ADMIN_PASSWORD).',
    });
  }

  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
  }

  const adminId = req.adminUser!.id;
  if (!adminId) {
    return res.status(400).json({ error: 'Unable to resolve admin record.' });
  }

  const adminRow = db
    .prepare(`SELECT password_hash FROM admin_users WHERE id = ?`)
    .get(adminId) as { password_hash: string } | undefined;

  if (!adminRow || !verifyPassword(parsed.data.currentPassword, adminRow.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const newHash = hashPassword(parsed.data.newPassword);
  db.prepare(`UPDATE admin_users SET password_hash = ? WHERE id = ?`).run(newHash, adminId);
  recordAdminAction(adminId, req.adminUser!.email, 'ADMIN_PASSWORD_CHANGED', null, 'Administrator rotated login password');

  return res.json({ message: 'Administrator password updated successfully.' });
});

// ---------- VITE / STATIC SERVING ----------

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
});

app.get('/favicon.ico', (_req, res) => {
  const distFavicon = path.join(ROOT_DIR, 'dist', 'favicon.ico');
  if (fs.existsSync(distFavicon)) {
    return res.sendFile(distFavicon);
  }
  return res.status(204).end();
});

async function startServer() {
  const server = http.createServer(app);
  attachWebSocketServer(server);

  const distDir = path.resolve(ROOT_DIR, 'dist');
  const isProd = process.env.NODE_ENV !== 'development' && fs.existsSync(distDir);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      root: ROOT_DIR,
      server: { middlewareMode: true, hmr: false, ws: false, allowedHosts: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`CASH server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start CASH server:', err);
  process.exit(1);
});
