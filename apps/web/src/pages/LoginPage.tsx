import React, { useState } from 'react';
import { Sparkles, ShieldCheck, ArrowRight, Database } from 'lucide-react';
import type { BrandingSettings, User } from '@wondertech/shared';
import { apiFetch, setToken } from '../api';

interface LoginPageProps {
  branding: BrandingSettings;
  onAuthenticated: (user: User) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ branding, onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('admin@wondertech.bi');
  const [password, setPassword] = useState('admin123');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const endpoint = mode === 'login' ? '/api/v1/auth/login' : '/api/v1/auth/register';
      const res = await apiFetch<{ token: string; user: User }>(endpoint, {
        method: 'POST',
        body: JSON.stringify(mode === 'login' ? { email, password } : { email, password, name })
      });
      setToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-slate-900 to-blue-950 p-6">
      <div className="w-full max-w-4xl grid md:grid-cols-2 rounded-2xl overflow-hidden border border-slate-800 shadow-2xl bg-slate-900/90">
        {/* Left Brand Showcase */}
        <div className="p-8 md:p-10 bg-gradient-to-br from-blue-600/20 via-slate-900 to-cyan-600/10 border-b md:border-b-0 md:border-r border-slate-800 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-3 mb-6">
              <div
                className="w-11 h-11 rounded-xl flex items-center justify-center font-black text-white shadow-lg"
                style={{ background: `linear-gradient(135deg, ${branding.primaryColor}, ${branding.accentColor})` }}
              >
                {branding.logoText}
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-white tracking-tight">{branding.appName}</h1>
                <p className="text-xs text-cyan-300">{branding.tagline}</p>
              </div>
            </div>
            <h2 className="text-2xl font-bold text-white leading-snug">
              Power BI &amp; Tableau Power.
              <span className="block text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-cyan-300">
                100% Free &amp; Autonomous.
              </span>
            </h2>
            <ul className="mt-6 space-y-3 text-sm text-slate-300">
              <li className="flex items-start gap-2.5">
                <Database className="w-4 h-4 text-blue-400 mt-0.5 shrink-0" />
                <span>Embedded DuckDB OLAP engine handles 10+ merged files &amp; 10M+ rows natively on Windows.</span>
              </li>
              <li className="flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-cyan-400 mt-0.5 shrink-0" />
                <span>5-Stage Human-in-the-Loop Agentic Analyst + Ask Anything Q&amp;A (Groq, NVIDIA NIM, OpenRouter, Offline).</span>
              </li>
              <li className="flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                <span>Deliver 100% Offline Interactive HTML Dashboards, Branded PDFs, Excel Packs &amp; Live Share Links.</span>
              </li>
            </ul>
          </div>
          <p className="mt-8 text-xs text-slate-500">{branding.footerText}</p>
        </div>

        {/* Right Auth Form */}
        <div className="p-8 md:p-10 flex flex-col justify-center">
          <h3 className="text-xl font-bold text-white mb-1">
            {mode === 'login' ? 'Sign in to your Studio' : 'Create Analyst Account'}
          </h3>
          <p className="text-xs text-slate-400 mb-6">
            {mode === 'login'
              ? 'Default local admin credentials are pre-filled for instant access.'
              : 'All enterprise features unlocked free.'}
          </p>

          <form onSubmit={submit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Full Name</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="Alex Rivera"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1">Password</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-blue-500"
              />
            </div>
            {error && <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg p-2.5">{error}</div>}
            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Signing in...' : mode === 'login' ? 'Launch WonderTech BI' : 'Create Account'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={() => {
                setMode(mode === 'login' ? 'register' : 'login');
                setError('');
              }}
              className="text-xs text-slate-400 hover:text-blue-400 cursor-pointer"
            >
              {mode === 'login' ? 'Need another analyst account? Register here' : 'Already have an account? Sign in'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
