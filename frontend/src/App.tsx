import { useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { api, setCsrfToken } from './api/client';
import type { User } from './api/types';
import { ToastStack } from './components/common/ToastStack';
import { AdminPage } from './pages/AdminPage';
import { ExplorerPage } from './pages/ExplorerPage';
import { LoginPage } from './pages/LoginPage';
import { PublicSharePage } from './pages/PublicSharePage';
import { SetupPage } from './pages/SetupPage';
import { applyThemeClass, useExplorerStore } from './stores/explorerStore';

export function App() {
  const theme = useExplorerStore((s) => s.theme);
  const [booting, setBooting] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    applyThemeClass(theme);
  }, [theme]);

  useEffect(() => {
    let alive = true;
    async function boot() {
      try {
        const st = await api.setupStatus();
        if (!alive) return;
        setNeedsSetup(st.needsSetup);
        if (!st.needsSetup) {
          try {
            const me = await api.me();
            if (!alive) return;
            setCsrfToken(me.csrfToken);
            setUser(me.user);
          } catch {
            // not signed in
          }
        }
      } finally {
        if (alive) setBooting(false);
      }
    }
    boot();
    return () => {
      alive = false;
    };
  }, []);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setUser(null);
  };

  if (booting) {
    return (
      <div className="min-h-screen bg-[var(--bg-shell)] flex items-center justify-center text-xs text-[var(--text-muted)]">
        Starting Filger...
      </div>
    );
  }

  return (
    <>
      <ToastStack />
      <Routes>
        {/* Standalone unauthenticated Public Share route */}
        <Route path="/s/:token" element={<PublicSharePage />} />

        {needsSetup ? (
          <>
            <Route
              path="/setup"
              element={
                <SetupPage
                  onSuccess={(u) => {
                    setNeedsSetup(false);
                    setUser(u);
                  }}
                />
              }
            />
            <Route path="*" element={<Navigate to="/setup" replace />} />
          </>
        ) : !user ? (
          <>
            <Route path="/login" element={<LoginPage onSuccess={(u) => setUser(u)} />} />
            <Route path="*" element={<Navigate to="/login" replace />} />
          </>
        ) : (
          <>
            <Route path="/" element={<ExplorerPage user={user} onLogout={handleLogout} />} />
            <Route
              path="/admin"
              element={user.role === 'admin' ? <AdminPage /> : <Navigate to="/" replace />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </>
        )}
      </Routes>
    </>
  );
}
