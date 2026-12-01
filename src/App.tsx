import { useEffect, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { AdminLoginModal } from './components/AdminLoginModal';
import { AdminPortal } from './components/AdminPortal';
import { ClientPortal } from './components/ClientPortal';
import { CurrencySplashLoader } from './components/CurrencySplashLoader';
import { LandingAuthPage, type ClientAuthPayload } from './components/LandingAuthPage';
import { apiRequest } from './lib/api';

type ThemeMode = 'dark' | 'light';

interface AdminSession {
  token: string;
  admin: { id: number | null; email: string; role: string };
}

export default function App() {
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [showSplash, setShowSplash] = useState(true);

  // Auth tokens kept strictly in React memory (never localStorage/sessionStorage)
  const [clientSession, setClientSession] = useState<ClientAuthPayload | null>(null);
  const [adminSession, setAdminSession] = useState<AdminSession | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const handleClientLogout = () => {
    if (clientSession) {
      void apiRequest('/api/auth/logout', { method: 'POST', token: clientSession.token }).catch(() => {});
    }
    setClientSession(null);
  };

  const handleAdminLogout = () => {
    if (adminSession) {
      void apiRequest('/api/admin/logout', { method: 'POST', token: adminSession.token }).catch(() => {});
    }
    setAdminSession(null);
  };

  return (
    <>
      <AnimatePresence>
        {showSplash && <CurrencySplashLoader onComplete={() => setShowSplash(false)} />}
      </AnimatePresence>

      {adminSession ? (
        <AdminPortal
          token={adminSession.token}
          admin={adminSession.admin}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLogout={handleAdminLogout}
        />
      ) : clientSession ? (
        <ClientPortal
          token={clientSession.token}
          initialData={{
            user: clientSession.user,
            balances: clientSession.balances,
            transactions: clientSession.transactions,
            loadingRequests: clientSession.loadingRequests,
            withdrawalRequests: clientSession.withdrawalRequests,
            notifications: clientSession.notifications,
          }}
          theme={theme}
          onToggleTheme={toggleTheme}
          onLogout={handleClientLogout}
        />
      ) : (
        <>
          <LandingAuthPage
            theme={theme}
            onToggleTheme={toggleTheme}
            onOpenAdminModal={() => setAdminModalOpen(true)}
            onClientAuthenticated={(payload) => setClientSession(payload)}
          />
          <AdminLoginModal
            open={adminModalOpen}
            onClose={() => setAdminModalOpen(false)}
            onAuthenticated={(token, admin) => {
              setAdminSession({ token, admin });
            }}
          />
        </>
      )}
    </>
  );
}
