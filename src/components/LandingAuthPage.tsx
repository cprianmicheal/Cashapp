import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  DollarSign,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Moon,
  Shield,
  Sun,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { COUNTRIES } from '../shared/countries';
import { apiRequest, ApiError } from '../lib/api';
import { CountryFlag } from './CountryFlag';
import { CountrySelect } from './CountrySelect';
import type {
  ClientUser,
  DemoActivityRecord,
  LoadingRequestRecord,
  NotificationRecord,
  TransactionRecord,
  UserBalances,
  WithdrawalRequestRecord,
} from '../shared/types';

export interface ClientAuthPayload {
  token: string;
  user: ClientUser;
  balances: UserBalances;
  transactions: TransactionRecord[];
  loadingRequests: LoadingRequestRecord[];
  withdrawalRequests: WithdrawalRequestRecord[];
  notifications: NotificationRecord[];
}

interface LandingAuthPageProps {
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenAdminModal: () => void;
  onClientAuthenticated: (payload: ClientAuthPayload) => void;
}

const FALLBACK_DEMOS: DemoActivityRecord[] = [
  {
    id: 1,
    clientName: 'David Johnson',
    avatarUrl: '/src/assets/images/demo_client_david_1796140184345.jpg',
    message: 'David Johnson submitted a $500 loading request.',
    activityDate: new Date().toISOString().slice(0, 10),
    active: true,
    sortOrder: 0,
    updatedAt: new Date().toISOString(),
  },
  {
    id: 2,
    clientName: 'Sarah Williams',
    avatarUrl: '/src/assets/images/demo_client_sarah_1796140185469.jpg',
    message: 'Sarah Williams requested a verified withdrawal.',
    activityDate: new Date().toISOString().slice(0, 10),
    active: true,
    sortOrder: 1,
    updatedAt: new Date().toISOString(),
  },
];

type AuthTab = 'signup' | 'signin' | 'recovery';

export function LandingAuthPage({
  theme,
  onToggleTheme,
  onOpenAdminModal,
  onClientAuthenticated,
}: LandingAuthPageProps) {
  const [activeTab, setActiveTab] = useState<AuthTab>('signup');

  // Sign Up state
  const [fullName, setFullName] = useState('');
  const [selectedCountryCode, setSelectedCountryCode] = useState('US');
  const [phone, setPhone] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showSignupPass, setShowSignupPass] = useState(false);
  const [signupLoading, setSignupLoading] = useState(false);
  const [signupError, setSignupError] = useState<string | null>(null);
  const [signupSuccess, setSignupSuccess] = useState<string | null>(null);

  // Sign In state
  const [signinEmail, setSigninEmail] = useState('');
  const [signinPassword, setSigninPassword] = useState('');
  const [showSigninPass, setShowSigninPass] = useState(false);
  const [signinLoading, setSigninLoading] = useState(false);
  const [signinError, setSigninError] = useState<string | null>(null);

  // Recovery state
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryNewPass, setRecoveryNewPass] = useState('');
  const [recoveryConfirmPass, setRecoveryConfirmPass] = useState('');
  const [recoveryStage, setRecoveryStage] = useState<'request' | 'reset'>('request');
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  // Daily Demo Activity Pop-up (synced from Admin Panel, 45s cycle, dismissible)
  const [demoItems, setDemoItems] = useState<DemoActivityRecord[]>(FALLBACK_DEMOS);
  const [demoIndex, setDemoIndex] = useState(0);
  const [demoDismissed, setDemoDismissed] = useState(false);

  const loadDemoActivities = async () => {
    try {
      const res = await apiRequest<{ activities: DemoActivityRecord[] }>('/api/public/demo-activities');
      if (res.activities && res.activities.length > 0) {
        setDemoItems(res.activities);
      }
    } catch {
      // Keep fallback demo items
    }
  };

  useEffect(() => {
    void loadDemoActivities();
  }, []);

  useEffect(() => {
    if (demoDismissed) return;
    const timer = window.setInterval(() => {
      setDemoIndex((prev) => (prev + 1) % Math.max(1, demoItems.length));
      void loadDemoActivities();
    }, 45_000);
    return () => window.clearInterval(timer);
  }, [demoDismissed, demoItems.length]);

  const activeDemo = demoItems[demoIndex % Math.max(1, demoItems.length)] || FALLBACK_DEMOS[0];

  const selectedCountry = useMemo(
    () => COUNTRIES.find((c) => c.code === selectedCountryCode) || COUNTRIES[0],
    [selectedCountryCode]
  );

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSignupError(null);
    setSignupSuccess(null);

    if (fullName.trim().length < 2) {
      setSignupError('Please enter your full name.');
      return;
    }
    if (phone.replace(/\D/g, '').length < 6) {
      setSignupError('Please enter a valid phone number.');
      return;
    }
    if (signupPassword.length < 8 || !/[A-Za-z]/.test(signupPassword) || !/[0-9]/.test(signupPassword)) {
      setSignupError('Password must be at least 8 characters and include both letters and numbers.');
      return;
    }
    if (signupPassword !== confirmPassword) {
      setSignupError('Passwords do not match.');
      return;
    }

    setSignupLoading(true);
    try {
      const payload = await apiRequest<ClientAuthPayload>('/api/auth/register', {
        method: 'POST',
        body: {
          fullName: fullName.trim(),
          country: selectedCountry.name,
          countryCode: selectedCountry.dialCode,
          phone: phone.trim(),
          email: signupEmail.trim(),
          password: signupPassword,
        },
      });
      setSignupSuccess('Account created successfully. Opening your dashboard...');
      window.setTimeout(() => {
        onClientAuthenticated(payload);
      }, 450);
    } catch (err) {
      setSignupError(err instanceof ApiError ? err.message : 'Unable to create account.');
    } finally {
      setSignupLoading(false);
    }
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSigninError(null);
    setSigninLoading(true);
    try {
      const payload = await apiRequest<ClientAuthPayload>('/api/auth/login', {
        method: 'POST',
        body: {
          email: signinEmail.trim(),
          password: signinPassword,
        },
      });
      onClientAuthenticated(payload);
    } catch (err) {
      setSigninError(err instanceof ApiError ? err.message : 'Authentication failed.');
    } finally {
      setSigninLoading(false);
    }
  };

  const handleRecoveryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError(null);
    setRecoveryMessage(null);
    setRecoveryLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/recovery/request', {
        method: 'POST',
        body: { email: recoveryEmail.trim() },
      });
      setRecoveryMessage(res.message);
      setRecoveryStage('reset');
    } catch (err) {
      setRecoveryError(err instanceof ApiError ? err.message : 'Unable to process recovery request.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleRecoveryReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setRecoveryError(null);
    setRecoveryMessage(null);
    if (recoveryNewPass !== recoveryConfirmPass) {
      setRecoveryError('New passwords do not match.');
      return;
    }
    setRecoveryLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/recovery/reset', {
        method: 'POST',
        body: {
          email: recoveryEmail.trim(),
          code: recoveryCode.trim(),
          newPassword: recoveryNewPass,
        },
      });
      setRecoveryMessage(res.message);
      setRecoveryCode('');
      setRecoveryNewPass('');
      setRecoveryConfirmPass('');
      setRecoveryStage('request');
    } catch (err) {
      setRecoveryError(err instanceof ApiError ? err.message : 'Password reset failed.');
    } finally {
      setRecoveryLoading(false);
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col bg-neutral-50 dark:bg-black text-neutral-950 dark:text-white transition-colors duration-200 overflow-x-hidden">
      {/* Currency Background Image Layer */}
      <div className="pointer-events-none fixed inset-0 z-0" aria-hidden="true">
        <img
          src="/src/assets/images/currency_auth_backdrop_1796140184363.jpg"
          alt=""
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover opacity-35 dark:opacity-35 scale-105"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-white/90 via-white/80 to-neutral-100/95 dark:from-black/80 dark:via-black/72 dark:to-black/95" />
      </div>

      {/* Header */}
      <header className="relative z-20 w-full border-b border-neutral-200/80 dark:border-[#222222] bg-white/85 dark:bg-black/80 backdrop-blur-md sticky top-0">
        <div className="max-w-6xl mx-auto px-3 sm:px-6 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <div className="w-9 h-9 rounded-xl bg-[#00D632] flex items-center justify-center shadow-[0_0_20px_rgba(0,214,50,0.3)]">
              <DollarSign className="w-5 h-5 text-black stroke-[2.75]" />
            </div>
            <span className="font-display font-extrabold text-base sm:text-lg tracking-tight whitespace-nowrap">
              CASH
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              className="p-2 sm:p-2.5 rounded-xl bg-neutral-100 dark:bg-[#151515] border border-neutral-200 dark:border-[#222222] text-neutral-700 dark:text-[#A1A1A1] hover:text-neutral-950 dark:hover:text-white transition-colors cursor-pointer"
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onOpenAdminModal}
              className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-2 rounded-xl bg-neutral-100 dark:bg-[#151515] border border-neutral-200 dark:border-[#222222] hover:border-[#00D632]/50 text-xs sm:text-sm font-medium text-neutral-900 dark:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Shield className="w-4 h-4 text-[#00B92B] dark:text-[#00D632] shrink-0" />
              <span>Admin Access</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main
        className={`relative z-10 flex-1 flex flex-col items-center px-3.5 sm:px-6 pt-8 sm:pt-14 ${
          !demoDismissed && activeDemo ? 'pb-28 sm:pb-24' : 'pb-12 sm:pb-16'
        }`}
      >
        {/* Hero Section */}
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3 }}
          className="w-full max-w-2xl text-center flex flex-col items-center mb-7 sm:mb-9"
        >
          <div className="w-22 h-22 sm:w-28 sm:h-28 rounded-full bg-[#00D632] flex items-center justify-center shadow-[0_0_64px_rgba(0,214,50,0.38)] mb-5 sm:mb-6">
            <span className="font-display font-extrabold text-xl sm:text-3xl tracking-tight text-black">
              CASH
            </span>
          </div>

          <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight leading-tight text-neutral-950 dark:text-white [text-wrap:balance] mb-2.5 sm:mb-3 px-1">
            Cash App Loading Program
          </h1>
          <p className="text-sm sm:text-base text-neutral-700 dark:text-[#A1A1A1] max-w-lg leading-relaxed px-1">
            Sign up or sign in to access your account balance, loading requests, transaction history and withdrawals.
          </p>
        </motion.section>

        {/* Authentication Card */}
        <motion.section
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.05 }}
          className="w-full max-w-md rounded-2xl bg-white/95 dark:bg-[#0A0A0A]/95 backdrop-blur-md border border-neutral-200 dark:border-[#222222] shadow-2xl p-5 sm:p-7"
        >
          {/* Three Navigation Tabs */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-neutral-100 dark:bg-[#151515] border border-neutral-200 dark:border-[#222222] mb-6">
            {(
              [
                { id: 'signup', label: 'Sign Up' },
                { id: 'signin', label: 'Sign In' },
                { id: 'recovery', label: 'Recovery' },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSignupError(null);
                    setSigninError(null);
                    setRecoveryError(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#00D632] text-black shadow-sm'
                      : 'text-neutral-600 dark:text-[#A1A1A1] hover:text-neutral-950 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <AnimatePresence mode="wait">
            {activeTab === 'signup' && (
              <motion.form
                key="signup-form"
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={{ duration: 0.16 }}
                onSubmit={handleSignUp}
                className="space-y-4"
              >
                {signupError && (
                  <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-[#FF4545]">
                    {signupError}
                  </div>
                )}
                {signupSuccess && (
                  <div className="rounded-xl p-3 bg-[#00D632]/15 border border-[#00D632]/40 text-xs text-[#009924] dark:text-[#00D632] flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{signupSuccess}</span>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Enter your full name"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Select Country
                  </label>
                  <CountrySelect
                    value={selectedCountryCode}
                    matchBy="code"
                    onChange={(country) => setSelectedCountryCode(country.code)}
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Phone Number
                  </label>
                  <div className="flex items-stretch rounded-xl overflow-hidden border border-neutral-300 dark:border-[#222222] focus-within:border-[#00D632] bg-neutral-50 dark:bg-[#151515]">
                    <div className="px-3 flex items-center gap-2 bg-neutral-100 dark:bg-[#1D1D1D] border-r border-neutral-300 dark:border-[#222222] text-xs font-mono font-medium text-neutral-800 dark:text-white shrink-0">
                      <CountryFlag country={selectedCountry.code} size="sm" />
                      <span>{selectedCountry.dialCode}</span>
                    </div>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="Enter phone number"
                      className="flex-1 min-w-0 px-3.5 py-2.5 bg-transparent text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={signupEmail}
                    onChange={(e) => setSignupEmail(e.target.value)}
                    placeholder="Enter your email address"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showSignupPass ? 'text' : 'password'}
                      required
                      value={signupPassword}
                      onChange={(e) => setSignupPassword(e.target.value)}
                      placeholder="Create a strong password"
                      className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignupPass((p) => !p)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 dark:text-[#A1A1A1] dark:hover:text-white cursor-pointer"
                      aria-label={showSignupPass ? 'Hide password' : 'Show password'}
                    >
                      {showSignupPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#A1A1A1]">
                    Use at least 8 characters with both letters and numbers.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Confirm Password
                  </label>
                  <input
                    type={showSignupPass ? 'text' : 'password'}
                    required
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={signupLoading}
                  className="w-full py-3 px-4 rounded-xl bg-[#00D632] hover:bg-[#00B92B] text-black font-semibold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {signupLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ArrowRight className="w-4 h-4" />
                  )}
                  <span>{signupLoading ? 'Creating Account...' : 'Create Account'}</span>
                </button>
              </motion.form>
            )}

            {activeTab === 'signin' && (
              <motion.form
                key="signin-form"
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={{ duration: 0.16 }}
                onSubmit={handleSignIn}
                className="space-y-4"
              >
                {signinError && (
                  <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-[#FF4545]">
                    {signinError}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Email Address
                  </label>
                  <input
                    type="email"
                    required
                    value={signinEmail}
                    onChange={(e) => setSigninEmail(e.target.value)}
                    placeholder="Enter your email address"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <input
                      type={showSigninPass ? 'text' : 'password'}
                      required
                      value={signinPassword}
                      onChange={(e) => setSigninPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSigninPass((p) => !p)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-neutral-800 dark:text-[#A1A1A1] dark:hover:text-white cursor-pointer"
                      aria-label={showSigninPass ? 'Hide password' : 'Show password'}
                    >
                      {showSigninPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('recovery');
                      setRecoveryEmail(signinEmail);
                    }}
                    className="text-xs font-medium text-[#009924] dark:text-[#00D632] hover:underline cursor-pointer"
                  >
                    Forgot Password?
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={signinLoading}
                  className="w-full py-3 px-4 rounded-xl bg-[#00D632] hover:bg-[#00B92B] text-black font-semibold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {signinLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
                  <span>{signinLoading ? 'Signing In...' : 'Sign In'}</span>
                </button>
              </motion.form>
            )}

            {activeTab === 'recovery' && (
              <motion.div
                key="recovery-form"
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 6 }}
                transition={{ duration: 0.16 }}
                className="space-y-4"
              >
                {recoveryError && (
                  <div className="rounded-xl p-3 bg-red-500/10 border border-red-500/30 text-xs text-red-600 dark:text-[#FF4545]">
                    {recoveryError}
                  </div>
                )}
                {recoveryMessage && (
                  <div className="rounded-xl p-3 bg-[#00D632]/15 border border-[#00D632]/40 text-xs text-[#009924] dark:text-[#00D632]">
                    {recoveryMessage}
                  </div>
                )}

                {recoveryStage === 'request' ? (
                  <form onSubmit={handleRecoveryRequest} className="space-y-4">
                    <p className="text-xs text-neutral-600 dark:text-[#A1A1A1] leading-relaxed">
                      Enter your registered email address to request a 6-digit verification code. Our administrator will generate and send the verification code directly to your email.
                    </p>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                        Registered Email Address
                      </label>
                      <input
                        type="email"
                        required
                        value={recoveryEmail}
                        onChange={(e) => setRecoveryEmail(e.target.value)}
                        placeholder="Enter your email address"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white placeholder:text-neutral-400 dark:placeholder:text-neutral-600 focus:outline-none focus:border-[#00D632]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={recoveryLoading}
                      className="w-full py-3 px-4 rounded-xl bg-[#00D632] hover:bg-[#00B92B] text-black font-semibold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {recoveryLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{recoveryLoading ? 'Submitting Request...' : 'Request Verification Code'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecoveryStage('reset')}
                      className="w-full text-xs text-neutral-600 dark:text-[#A1A1A1] hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                    >
                      Already have a verification code? Enter it here
                    </button>
                  </form>
                ) : (
                  <form onSubmit={handleRecoveryReset} className="space-y-4">
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                        Email Address
                      </label>
                      <input
                        type="email"
                        required
                        value={recoveryEmail}
                        onChange={(e) => setRecoveryEmail(e.target.value)}
                        placeholder="Enter your email address"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white focus:outline-none focus:border-[#00D632]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                        6-Digit Verification Code
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={6}
                        value={recoveryCode}
                        onChange={(e) => setRecoveryCode(e.target.value.replace(/\D/g, ''))}
                        placeholder="000000"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm font-mono tracking-widest text-neutral-950 dark:text-white focus:outline-none focus:border-[#00D632]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                        New Password
                      </label>
                      <input
                        type="password"
                        required
                        value={recoveryNewPass}
                        onChange={(e) => setRecoveryNewPass(e.target.value)}
                        placeholder="Minimum 8 characters with letters & numbers"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white focus:outline-none focus:border-[#00D632]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-neutral-700 dark:text-[#A1A1A1] mb-1.5">
                        Confirm New Password
                      </label>
                      <input
                        type="password"
                        required
                        value={recoveryConfirmPass}
                        onChange={(e) => setRecoveryConfirmPass(e.target.value)}
                        placeholder="Re-enter new password"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-[#151515] border border-neutral-300 dark:border-[#222222] text-sm text-neutral-950 dark:text-white focus:outline-none focus:border-[#00D632]"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={recoveryLoading}
                      className="w-full py-3 px-4 rounded-xl bg-[#00D632] hover:bg-[#00B92B] text-black font-semibold text-sm transition-colors disabled:opacity-60 flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {recoveryLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>{recoveryLoading ? 'Updating Password...' : 'Reset Password'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRecoveryStage('request')}
                      className="w-full text-xs text-neutral-600 dark:text-[#A1A1A1] hover:text-neutral-900 dark:hover:text-white cursor-pointer"
                    >
                      Request a new code
                    </button>
                  </form>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.section>
      </main>

      {/* Daily Demo Activity Pop-up (with Client Portrait Image Icon, synced from Admin Panel, 45s cycle) */}
      <AnimatePresence mode="wait">
        {!demoDismissed && activeDemo && (
          <motion.div
            key={`${activeDemo.id}-${demoIndex}`}
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.28 }}
            className="fixed bottom-4 right-4 left-4 sm:left-auto sm:w-96 z-20 rounded-2xl bg-white/95 dark:bg-[#0A0A0A]/95 backdrop-blur-md border border-neutral-200 dark:border-[#222222] shadow-2xl p-3.5 flex items-center gap-3.5"
          >
            <div className="relative w-11 h-11 rounded-xl overflow-hidden bg-[#00D632]/15 border border-[#00D632]/30 shrink-0">
              <img
                src={activeDemo.avatarUrl}
                alt={activeDemo.clientName}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-[11px] font-mono text-neutral-500 dark:text-[#A1A1A1] truncate">
                Demo activity · {activeDemo.activityDate}
              </p>
              <p className="text-xs leading-snug text-neutral-800 dark:text-[#E5E5E5] mt-0.5 break-words">
                {activeDemo.message}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDemoDismissed(true)}
              className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-800 dark:text-[#A1A1A1] dark:hover:text-white transition-colors shrink-0 cursor-pointer"
              aria-label="Dismiss activity notification"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
