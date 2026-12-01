import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import type {
  AccountNoteRecord,
  AccountStatus,
  AdminActivityLogRecord,
  AdminOverviewStats,
  ClientUser,
  ClientWithBalances,
  DailyChartPoint,
  DemoActivityRecord,
  LoadingRequestRecord,
  NotificationRecord,
  PayoutAccountType,
  RequestStatus,
  StatusBreakdown,
  TransactionRecord,
  TransactionType,
  UserBalances,
  WithdrawalRequestRecord,
} from '../src/shared/types.ts';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.resolve(ROOT_DIR, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, 'cash.db');

export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_code TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL,
    country TEXT NOT NULL,
    country_code TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    account_status TEXT NOT NULL DEFAULT 'active',
    avatar_url TEXT,
    notify_email INTEGER NOT NULL DEFAULT 1,
    notify_in_app INTEGER NOT NULL DEFAULT 1,
    notify_security INTEGER NOT NULL DEFAULT 1,
    dollar_account TEXT NOT NULL DEFAULT '',
    bitcoin_account TEXT NOT NULL DEFAULT '',
    transfer_account TEXT NOT NULL DEFAULT '',
    preferred_payout_account TEXT,
    payout_choice_requested INTEGER NOT NULL DEFAULT 0,
    payout_choice_prompt TEXT,
    payout_choice_updated_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    transaction_type TEXT NOT NULL,
    channel TEXT NOT NULL DEFAULT 'Cash App Loading Program',
    target_account TEXT,
    amount INTEGER NOT NULL,
    status TEXT NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    description TEXT,
    hold_reason TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS loading_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    cash_tag TEXT,
    payment_reference TEXT,
    target_account TEXT,
    reference TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    description TEXT,
    hold_reason TEXT,
    reviewed_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS withdrawal_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount INTEGER NOT NULL,
    payout_method TEXT NOT NULL,
    payout_details TEXT NOT NULL,
    reference TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending',
    hold_reason TEXT,
    reviewed_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    read_status INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'super_admin',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS admin_activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER,
    admin_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target_user_id INTEGER,
    details TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS account_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    admin_id INTEGER,
    admin_email TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS password_recovery_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    dispatched_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    subject_type TEXT NOT NULL,
    subject_id INTEGER NOT NULL,
    subject_email TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS demo_activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_name TEXT NOT NULL,
    avatar_url TEXT NOT NULL,
    message TEXT NOT NULL,
    activity_date TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON transactions(user_id);
  CREATE INDEX IF NOT EXISTS idx_loading_user_id ON loading_requests(user_id);
  CREATE INDEX IF NOT EXISTS idx_withdrawal_user_id ON withdrawal_requests(user_id);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_token_hash ON sessions(token_hash);
`);

const migrationStatements = [
  `ALTER TABLE users ADD COLUMN avatar_url TEXT`,
  `ALTER TABLE users ADD COLUMN dollar_account TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN bitcoin_account TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN transfer_account TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE users ADD COLUMN preferred_payout_account TEXT`,
  `ALTER TABLE users ADD COLUMN payout_choice_requested INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN payout_choice_prompt TEXT`,
  `ALTER TABLE users ADD COLUMN payout_choice_updated_at TEXT`,
  `ALTER TABLE transactions ADD COLUMN channel TEXT NOT NULL DEFAULT 'Cash App Loading Program'`,
  `ALTER TABLE transactions ADD COLUMN target_account TEXT`,
  `ALTER TABLE loading_requests ADD COLUMN target_account TEXT`,
];
for (const sql of migrationStatements) {
  try {
    db.exec(sql);
  } catch {
    // Column already exists
  }
}

// Seed initial daily demo activities only once when empty
const demoCount = db.prepare(`SELECT COUNT(*) AS cnt FROM demo_activities`).get() as { cnt: number };
if (Number(demoCount.cnt) === 0) {
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();
  const seedRows = [
    {
      clientName: 'David Johnson',
      avatarUrl: '/src/assets/images/demo_client_david_1796140184345.jpg',
      message: 'David Johnson submitted a $500 loading request.',
      sortOrder: 0,
    },
    {
      clientName: 'Sarah Williams',
      avatarUrl: '/src/assets/images/demo_client_sarah_1796140185469.jpg',
      message: 'Sarah Williams requested a verified withdrawal.',
      sortOrder: 1,
    },
    {
      clientName: 'Michael Brown',
      avatarUrl: '/src/assets/images/demo_client_michael_1796140186893.jpg',
      message: "Michael Brown's transaction is being processed.",
      sortOrder: 2,
    },
    {
      clientName: 'James Wilson',
      avatarUrl: '/src/assets/images/demo_client_james_1796140185970.jpg',
      message: 'James Wilson completed a verified transaction.',
      sortOrder: 3,
    },
  ];
  const insertDemo = db.prepare(
    `INSERT INTO demo_activities (client_name, avatar_url, message, activity_date, active, sort_order, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  );
  for (const row of seedRows) {
    insertDemo.run(row.clientName, row.avatarUrl, row.message, today, row.sortOrder, nowIso);
  }
}

export function mapUserRow(row: Record<string, unknown>): ClientUser {
  const pref = row.preferred_payout_account ? String(row.preferred_payout_account) : null;
  const preferredPayoutAccount: PayoutAccountType | null =
    pref === 'dollar' || pref === 'bitcoin' || pref === 'transfer' ? pref : null;

  return {
    id: Number(row.id),
    clientCode: String(row.client_code),
    fullName: String(row.full_name),
    email: String(row.email),
    phone: String(row.phone),
    country: String(row.country),
    countryCode: String(row.country_code),
    avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
    accountStatus: String(row.account_status) as AccountStatus,
    notifyEmail: Boolean(row.notify_email),
    notifyInApp: Boolean(row.notify_in_app),
    notifySecurity: Boolean(row.notify_security),
    dollarAccount: row.dollar_account ? String(row.dollar_account) : '',
    bitcoinAccount: row.bitcoin_account ? String(row.bitcoin_account) : '',
    transferAccount: row.transfer_account ? String(row.transfer_account) : '',
    preferredPayoutAccount,
    payoutChoiceRequested: Boolean(row.payout_choice_requested),
    payoutChoicePrompt: row.payout_choice_prompt ? String(row.payout_choice_prompt) : null,
    payoutChoiceUpdatedAt: row.payout_choice_updated_at ? String(row.payout_choice_updated_at) : null,
    createdAt: String(row.created_at),
  };
}

export function mapTransactionRow(row: Record<string, unknown>): TransactionRecord {
  const ta = row.target_account ? String(row.target_account) : null;
  const targetAccount: PayoutAccountType | null =
    ta === 'dollar' || ta === 'bitcoin' || ta === 'transfer' ? ta : null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    clientName: row.client_name ? String(row.client_name) : undefined,
    clientCode: row.client_code ? String(row.client_code) : undefined,
    clientEmail: row.client_email ? String(row.client_email) : undefined,
    transactionType: String(row.transaction_type) as TransactionType,
    channel: row.channel ? String(row.channel) : 'Cash App Loading Program',
    targetAccount,
    amount: Number(row.amount),
    status: String(row.status) as RequestStatus,
    reference: String(row.reference),
    description: row.description ? String(row.description) : null,
    holdReason: row.hold_reason ? String(row.hold_reason) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapLoadingRow(row: Record<string, unknown>): LoadingRequestRecord {
  const ta = row.target_account ? String(row.target_account) : null;
  const targetAccount: PayoutAccountType | null =
    ta === 'dollar' || ta === 'bitcoin' || ta === 'transfer' ? ta : null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    clientName: row.client_name ? String(row.client_name) : undefined,
    clientCode: row.client_code ? String(row.client_code) : undefined,
    clientEmail: row.client_email ? String(row.client_email) : undefined,
    clientPhone: row.client_phone ? String(row.client_phone) : undefined,
    amount: Number(row.amount),
    cashTag: row.cash_tag ? String(row.cash_tag) : null,
    paymentReference: row.payment_reference ? String(row.payment_reference) : null,
    targetAccount,
    reference: String(row.reference),
    status: String(row.status) as RequestStatus,
    description: row.description ? String(row.description) : null,
    holdReason: row.hold_reason ? String(row.hold_reason) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapWithdrawalRow(row: Record<string, unknown>): WithdrawalRequestRecord {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    clientName: row.client_name ? String(row.client_name) : undefined,
    clientCode: row.client_code ? String(row.client_code) : undefined,
    clientEmail: row.client_email ? String(row.client_email) : undefined,
    clientPhone: row.client_phone ? String(row.client_phone) : undefined,
    amount: Number(row.amount),
    payoutMethod: String(row.payout_method),
    payoutDetails: String(row.payout_details),
    reference: String(row.reference),
    status: String(row.status) as RequestStatus,
    holdReason: row.hold_reason ? String(row.hold_reason) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapNotificationRow(row: Record<string, unknown>): NotificationRecord {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    title: String(row.title),
    message: String(row.message),
    category: String(row.category),
    readStatus: Boolean(row.read_status),
    createdAt: String(row.created_at),
  };
}

export function calculateUserBalances(userId: number): UserBalances {
  const rows = db
    .prepare(
      `SELECT transaction_type, status, target_account, COALESCE(SUM(amount), 0) AS total
       FROM transactions
       WHERE user_id = ?
       GROUP BY transaction_type, status, target_account`
    )
    .all(userId) as Array<{
    transaction_type: string;
    status: string;
    target_account: string | null;
    total: number;
  }>;

  let totalLoaded = 0;
  let totalWithdrawn = 0;
  let pendingBalance = 0;
  let pendingWithdrawals = 0;
  let netAdjustments = 0;
  let dollarNet = 0;
  let bitcoinNet = 0;
  let transferNet = 0;

  for (const row of rows) {
    const total = Number(row.total) || 0;
    const acct = row.target_account;
    if (row.transaction_type === 'funds_loaded') {
      if (row.status === 'successful') {
        totalLoaded += total;
        if (acct === 'dollar') dollarNet += total;
        else if (acct === 'bitcoin') bitcoinNet += total;
        else if (acct === 'transfer') transferNet += total;
      } else if (row.status === 'pending' || row.status === 'processing' || row.status === 'on_hold') {
        pendingBalance += total;
      }
    } else if (row.transaction_type === 'withdrawal') {
      if (row.status === 'successful') {
        totalWithdrawn += total;
        if (acct === 'dollar') dollarNet -= total;
        else if (acct === 'bitcoin') bitcoinNet -= total;
        else if (acct === 'transfer') transferNet -= total;
      } else if (row.status === 'pending' || row.status === 'processing' || row.status === 'on_hold') {
        pendingWithdrawals += total;
        if (acct === 'dollar') dollarNet -= total;
        else if (acct === 'bitcoin') bitcoinNet -= total;
        else if (acct === 'transfer') transferNet -= total;
      }
    } else if (row.transaction_type === 'adjustment' || row.transaction_type === 'refund') {
      if (row.status === 'successful') {
        netAdjustments += total;
        if (acct === 'dollar') dollarNet += total;
        else if (acct === 'bitcoin') bitcoinNet += total;
        else if (acct === 'transfer') transferNet += total;
      }
    }
  }

  const availableBalance = Math.max(0, totalLoaded + netAdjustments - totalWithdrawn - pendingWithdrawals);

  return {
    availableBalance,
    pendingBalance,
    pendingWithdrawals,
    totalLoaded: totalLoaded + Math.max(0, netAdjustments),
    totalWithdrawn,
    dollarBalance: Math.max(0, dollarNet),
    bitcoinBalance: Math.max(0, bitcoinNet),
    transferBalance: Math.max(0, transferNet),
  };
}

export function createNotification(
  userId: number,
  title: string,
  message: string,
  category = 'general'
): NotificationRecord {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO notifications (user_id, title, message, category, read_status, created_at)
     VALUES (?, ?, ?, ?, 0, ?)
     RETURNING *`
  );
  const row = stmt.get(userId, title, message, category, now) as Record<string, unknown>;
  return mapNotificationRow(row);
}

export function recordAdminAction(
  adminId: number | null,
  adminEmail: string,
  action: string,
  targetUserId: number | null,
  details: string
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO admin_activity_logs (admin_id, admin_email, action, target_user_id, details, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(adminId, adminEmail, action, targetUserId, details, now);
}

const USER_PUBLIC_COLUMNS = `id, client_code, full_name, email, phone, country, country_code, avatar_url,
  account_status, notify_email, notify_in_app, notify_security,
  dollar_account, bitcoin_account, transfer_account, preferred_payout_account,
  payout_choice_requested, payout_choice_prompt, payout_choice_updated_at, created_at`;

export function getClientById(userId: number): ClientUser | null {
  const row = db
    .prepare(`SELECT ${USER_PUBLIC_COLUMNS} FROM users WHERE id = ?`)
    .get(userId) as Record<string, unknown> | undefined;
  return row ? mapUserRow(row) : null;
}

export function getAllClientsWithBalances(search?: string): ClientWithBalances[] {
  const query = search?.trim() ? `%${search.trim().toLowerCase()}%` : null;
  const rows = (query
    ? db
        .prepare(
          `SELECT ${USER_PUBLIC_COLUMNS}
           FROM users
           WHERE LOWER(full_name) LIKE ? OR LOWER(email) LIKE ? OR LOWER(phone) LIKE ? OR LOWER(client_code) LIKE ?
           ORDER BY created_at DESC`
        )
        .all(query, query, query, query)
    : db
        .prepare(
          `SELECT ${USER_PUBLIC_COLUMNS}
           FROM users
           ORDER BY created_at DESC`
        )
        .all()) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const user = mapUserRow(row);
    const balances = calculateUserBalances(user.id);
    const counts = db
      .prepare(
        `SELECT
          (SELECT COUNT(*) FROM loading_requests WHERE user_id = ?) AS loading_count,
          (SELECT COUNT(*) FROM withdrawal_requests WHERE user_id = ?) AS withdrawal_count,
          (SELECT COUNT(*) FROM transactions WHERE user_id = ?) AS transaction_count`
      )
      .get(user.id, user.id, user.id) as {
      loading_count: number;
      withdrawal_count: number;
      transaction_count: number;
    };

    return {
      ...user,
      balances,
      loadingCount: Number(counts.loading_count),
      withdrawalCount: Number(counts.withdrawal_count),
      transactionCount: Number(counts.transaction_count),
    };
  });
}

export function getAdminOverviewStats(): AdminOverviewStats {
  const stats = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM users) AS total_clients,
        (SELECT COUNT(*) FROM users WHERE account_status = 'active') AS active_clients,
        (SELECT COUNT(*) FROM loading_requests) AS total_loading_requests,
        (SELECT COUNT(*) FROM loading_requests WHERE status IN ('pending', 'processing', 'on_hold')) AS pending_requests,
        (SELECT COUNT(*) FROM transactions WHERE status = 'successful') AS successful_transactions,
        (SELECT COUNT(*) FROM withdrawal_requests WHERE status IN ('pending', 'processing', 'on_hold')) AS pending_withdrawals,
        (SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE transaction_type IN ('funds_loaded', 'adjustment', 'refund') AND status = 'successful' AND amount > 0) AS total_loaded,
        (SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE transaction_type = 'withdrawal' AND status = 'successful') AS total_withdrawn`
    )
    .get() as Record<string, unknown>;

  return {
    totalClients: Number(stats.total_clients),
    activeClients: Number(stats.active_clients),
    totalLoadingRequests: Number(stats.total_loading_requests),
    pendingRequests: Number(stats.pending_requests),
    successfulTransactions: Number(stats.successful_transactions),
    pendingWithdrawals: Number(stats.pending_withdrawals),
    totalLoaded: Number(stats.total_loaded),
    totalWithdrawn: Number(stats.total_withdrawn),
  };
}

export function getAdminNotesForUser(userId: number): AccountNoteRecord[] {
  const rows = db
    .prepare(`SELECT * FROM account_notes WHERE user_id = ? ORDER BY created_at DESC`)
    .all(userId) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: Number(row.id),
    userId: Number(row.user_id),
    adminId: row.admin_id !== null ? Number(row.admin_id) : null,
    adminEmail: String(row.admin_email),
    note: String(row.note),
    createdAt: String(row.created_at),
  }));
}

export function getRecentAdminLogs(limit = 50): AdminActivityLogRecord[] {
  const rows = db
    .prepare(
      `SELECT l.*, u.full_name AS target_user_name
       FROM admin_activity_logs l
       LEFT JOIN users u ON l.target_user_id = u.id
       ORDER BY l.created_at DESC
       LIMIT ?`
    )
    .all(limit) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: Number(row.id),
    adminId: row.admin_id !== null ? Number(row.admin_id) : null,
    adminEmail: String(row.admin_email),
    action: String(row.action),
    targetUserId: row.target_user_id !== null ? Number(row.target_user_id) : null,
    targetUserName: row.target_user_name ? String(row.target_user_name) : null,
    details: String(row.details),
    createdAt: String(row.created_at),
  }));
}

export function getDemoActivities(onlyActive = false): DemoActivityRecord[] {
  const today = new Date().toISOString().slice(0, 10);
  // Keep demo activity feed dated for today when calendar day rolls over
  db.prepare(`UPDATE demo_activities SET activity_date = ? WHERE activity_date < ?`).run(today, today);

  const sql = onlyActive
    ? `SELECT * FROM demo_activities WHERE active = 1 ORDER BY sort_order ASC, id ASC`
    : `SELECT * FROM demo_activities ORDER BY sort_order ASC, id ASC`;
  const rows = db.prepare(sql).all() as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    id: Number(row.id),
    clientName: String(row.client_name),
    avatarUrl: String(row.avatar_url),
    message: String(row.message),
    activityDate: String(row.activity_date),
    active: Boolean(row.active),
    sortOrder: Number(row.sort_order),
    updatedAt: String(row.updated_at),
  }));
}

export function getAdminChartSeries(days = 7): DailyChartPoint[] {
  const points: DailyChartPoint[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const isoDay = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

    const txTotals = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN transaction_type IN ('funds_loaded', 'adjustment', 'refund') AND status = 'successful' AND amount > 0 THEN amount ELSE 0 END), 0) AS loaded,
           COALESCE(SUM(CASE WHEN transaction_type = 'withdrawal' AND status = 'successful' THEN amount ELSE 0 END), 0) AS withdrawn,
           COUNT(*) AS requests
         FROM transactions
         WHERE substr(created_at, 1, 10) = ?`
      )
      .get(isoDay) as { loaded: number; withdrawn: number; requests: number };

    points.push({
      date: isoDay,
      label,
      loaded: Number(txTotals.loaded) || 0,
      withdrawn: Number(txTotals.withdrawn) || 0,
      requests: Number(txTotals.requests) || 0,
    });
  }
  return points;
}

export function getAdminStatusBreakdown(): StatusBreakdown {
  const breakdown: StatusBreakdown = {
    pending: 0,
    processing: 0,
    successful: 0,
    on_hold: 0,
    rejected: 0,
  };

  const rows = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt FROM (
         SELECT status FROM loading_requests
         UNION ALL
         SELECT status FROM withdrawal_requests
       ) GROUP BY status`
    )
    .all() as Array<{ status: string; cnt: number }>;

  for (const row of rows) {
    const key = row.status as keyof StatusBreakdown;
    if (key in breakdown) {
      breakdown[key] = Number(row.cnt) || 0;
    }
  }
  return breakdown;
}

