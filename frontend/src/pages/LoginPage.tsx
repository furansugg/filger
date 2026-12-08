import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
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
    <div className="min-h-screen bg-[#050507] flex items-center justify-center p-4 relative overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_20%,rgba(0,229,153,0.08),transparent_55%)] pointer-events-none" />
      <div className="relative w-full max-w-[360px] rounded-xl border border-[#26262E] bg-[#0C0C0E] shadow-2xl overflow-hidden">
        <div className="h-px w-full bg-[#00E599]/60" />
        <div className="p-6 space-y-5">
          <div className="space-y-3">
            <div className="w-8 h-8 rounded-[7px] bg-[#111114] border border-[#00E599]/40 flex items-center justify-center">
              <span className="font-mono-code text-[13px] font-bold text-[#00E599]">F/</span>
            </div>
            <div>
              <h1 className="text-[16px] font-semibold tracking-tight text-zinc-100">Sign in to Filger</h1>
              <p className="font-mono-code text-[10.5px] text-zinc-500 mt-0.5 truncate">
                {window.location.host} · Sandboxed OS
              </p>
            </div>
          </div>

          <form onSubmit={submit} className="space-y-3.5">
            {error && (
              <div className="rounded-md bg-rose-500/10 border border-rose-500/35 px-3 py-2 text-[11.5px] text-rose-300">
                {error}
              </div>
            )}

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-400">Username</label>
              <input
                required
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="admin"
                className="w-full h-8.5 px-2.5 rounded-md bg-[#09090B] border border-[#26262E] focus:border-[#00E599] text-[12.5px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none transition-colors"
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-zinc-400">Password</label>
              <input
                required
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full h-8.5 px-2.5 rounded-md bg-[#09090B] border border-[#26262E] focus:border-[#00E599] text-[12.5px] text-zinc-100 placeholder:text-zinc-600 focus:outline-none transition-colors"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full h-9 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B] text-[12.5px] font-semibold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 mt-1"
            >
              {loading ? 'Signing in...' : 'Sign In'}
              {!loading && <ArrowRight className="w-3.5 h-3.5" />}
            </button>
          </form>

          <div className="pt-3 border-t border-[#1D1D22] font-mono-code text-[9.5px] text-[#00E599]/80 text-center">
            ● Argon2id · HttpOnly CSRF · Rate-Limited (5/m)
          </div>
        </div>
      </div>
    </div>
  );
}
