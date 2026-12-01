export type AccountStatus = 'active' | 'suspended';

export type RequestStatus = 'pending' | 'processing' | 'successful' | 'on_hold' | 'rejected';

export type TransactionType = 'funds_loaded' | 'withdrawal' | 'adjustment' | 'refund';

export type PayoutAccountType = 'dollar' | 'bitcoin' | 'transfer';

export type PayoutMethod =
  | 'Dollar Account'
  | 'Bitcoin Account'
  | 'Transfer Account'
  | 'Cash App'
  | 'Bank Transfer (ACH)'
  | 'Wire Transfer'
  | 'Instant Debit';

export interface UserBalances {
  availableBalance: number;
  pendingBalance: number;
  pendingWithdrawals: number;
  totalLoaded: number;
  totalWithdrawn: number;
  dollarBalance: number;
  bitcoinBalance: number;
  transferBalance: number;
}

export interface ClientUser {
  id: number;
  clientCode: string;
  fullName: string;
  email: string;
  phone: string;
  country: string;
  countryCode: string;
  avatarUrl: string | null;
  accountStatus: AccountStatus;
  notifyEmail: boolean;
  notifyInApp: boolean;
  notifySecurity: boolean;
  dollarAccount: string;
  bitcoinAccount: string;
  transferAccount: string;
  preferredPayoutAccount: PayoutAccountType | null;
  payoutChoiceRequested: boolean;
  payoutChoicePrompt: string | null;
  payoutChoiceUpdatedAt: string | null;
  createdAt: string;
}

export interface PasswordRecoveryRequestRecord {
  id: number;
  userId: number;
  clientName: string;
  clientCode: string;
  email: string;
  status: 'pending' | 'code_sent' | 'completed';
  dispatchedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DemoActivityRecord {
  id: number;
  clientName: string;
  avatarUrl: string;
  message: string;
  activityDate: string;
  active: boolean;
  sortOrder: number;
  updatedAt: string;
}

export interface DailyChartPoint {
  date: string;
  label: string;
  loaded: number;
  withdrawn: number;
  requests: number;
}

export interface StatusBreakdown {
  pending: number;
  processing: number;
  successful: number;
  on_hold: number;
  rejected: number;
}

export interface TransactionRecord {
  id: number;
  userId: number;
  clientName?: string;
  clientCode?: string;
  clientEmail?: string;
  transactionType: TransactionType;
  channel: string;
  targetAccount?: PayoutAccountType | null;
  amount: number;
  status: RequestStatus;
  reference: string;
  description: string | null;
  holdReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LoadingRequestRecord {
  id: number;
  userId: number;
  clientName?: string;
  clientCode?: string;
  clientEmail?: string;
  clientPhone?: string;
  amount: number;
  cashTag: string | null;
  paymentReference: string | null;
  targetAccount?: PayoutAccountType | null;
  reference: string;
  status: RequestStatus;
  description: string | null;
  holdReason: string | null;
  reviewedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WithdrawalRequestRecord {
  id: number;
  userId: number;
  clientName?: string;
  clientCode?: string;
  clientEmail?: string;
  clientPhone?: string;
  amount: number;
  payoutMethod: string;
  payoutDetails: string;
  reference: string;
  status: RequestStatus;
  holdReason: string | null;
  reviewedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: number;
  userId: number;
  title: string;
  message: string;
  category: string;
  readStatus: boolean;
  createdAt: string;
}

export interface AdminUser {
  id: number;
  email: string;
  role: string;
  createdAt: string;
}

export interface AdminActivityLogRecord {
  id: number;
  adminId: number | null;
  adminEmail: string;
  action: string;
  targetUserId: number | null;
  targetUserName?: string | null;
  details: string;
  createdAt: string;
}

export interface AccountNoteRecord {
  id: number;
  userId: number;
  adminId: number | null;
  adminEmail: string;
  note: string;
  createdAt: string;
}

export interface ClientWithBalances extends ClientUser {
  balances: UserBalances;
  loadingCount: number;
  withdrawalCount: number;
  transactionCount: number;
}

export interface AdminOverviewStats {
  totalClients: number;
  activeClients: number;
  totalLoadingRequests: number;
  pendingRequests: number;
  successfulTransactions: number;
  pendingWithdrawals: number;
  totalLoaded: number;
  totalWithdrawn: number;
}
