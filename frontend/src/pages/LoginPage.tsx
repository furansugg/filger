import { useState } from 'react';
import { Folder } from 'lucide-react';
import { api, setCsrfToken } from '../api/client';
import type { User } from '../api/types';

interface LoginPageProps {
  onSuccess: (user: User) => void;
}

export function LoginPage({ onSuccess }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api.login({ username, password });
      setCsrfToken(res.csrfToken);
      onSuccess(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090C12] flex items-center justify-center p-4 relative overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_30%,rgba(59,130,246,0.16),transparent_60%)] pointer-events-none" />
      <div className="relative w-full max-w-md rounded-2xl border border-[#2E3952] bg-[#131722] p-8 shadow-2xl space-y-6">
        <div className="flex flex-col items-center text-center gap-3">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center shadow-lg">
            <Folder className="w-6 h-6 text-white fill-white" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-slate-100">Sign in to Filger</h1>
            <p className="text-xs text-slate-400 mt-1">
              Sandboxed OS File Manager • {window.location.host}
            </p>
          </div>
        </div>

        <form onSubmit={submit} className="space-y-4">
          {error && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-500/40 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Username</label>
            <input
              required
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="w-full h-10 px-3.5 rounded-xl bg-[#0D1017] border border-[#2E3952] focus:border-blue-500 text-sm text-white focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-300">Password</label>
            <input
              required
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full h-10 px-3.5 rounded-xl bg-[#0D1017] border border-[#2E3952] focus:border-blue-500 text-sm text-white focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full h-11 rounded-xl bg-gradient-to-r from-blue-600 to-blue-500 hover:brightness-110 text-white text-sm font-bold shadow-lg transition-all disabled:opacity-50"
          >
            {loading ? 'Signing in...' : 'Sign In Securely'}
          </button>
        </form>

        <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-center text-[11px] font-semibold text-emerald-300">
          Argon2id • HttpOnly CSRF • Rate-Limited (5/min)
        </div>
      </div>
    </div>
  );
}
