import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react';
import { signInStaffWithEmailPassword } from '../../services/auth';

interface StaffAuthScreenProps {
  portalLabel: string;
  cafeName?: string;
  theme?: 'light' | 'dark';
}

export function StaffAuthScreen({
  portalLabel,
  cafeName,
  theme = 'light',
}: StaffAuthScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const isDark = theme === 'dark';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const res = await signInStaffWithEmailPassword(email, password);
      if (!res.ok) {
        setError(res.error);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={`min-h-screen flex items-center justify-center p-4 ${
        isDark ? 'bg-[#0E1013] text-[#F4F5F7]' : 'bg-[#FAF8F4] text-[#1C1613]'
      }`}
    >
      <div
        className={`w-full max-w-md rounded-2xl border p-6 sm:p-7 space-y-6 ${
          isDark
            ? 'bg-[#14171C] border-[#262B33]'
            : 'bg-white border-[#E7E2D8]'
        }`}
      >
        <div className="space-y-2 text-center">
          <div
            className={`mx-auto w-12 h-12 rounded-2xl flex items-center justify-center ${
              isDark
                ? 'bg-[#1E2229] border border-[#2E343E] text-[#F4F5F7]'
                : 'bg-[#FAF8F4] border border-[#E7E2D8] text-brand-accent'
            }`}
          >
            <ShieldCheck className="w-6 h-6" />
          </div>
          {cafeName && (
            <p
              className={`text-xs font-semibold tracking-wide ${
                isDark ? 'text-[#9CA3AF]' : 'text-[#6E6359]'
              }`}
            >
              {cafeName} · {portalLabel}
            </p>
          )}
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight">
            Authorize Cafe Device
          </h1>
          <p
            className={`text-xs sm:text-sm leading-relaxed ${
              isDark ? 'text-[#9CA3AF]' : 'text-[#6E6359]'
            }`}
          >
            One-time device sign-in with your Firebase staff account. Once
            authorized, daily shifts unlock with your fast 4–6 digit Role PIN.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="staff-auth-email"
              className={`block text-xs font-semibold ${
                isDark ? 'text-[#D1D5DB]' : 'text-[#3F362E]'
              }`}
            >
              Staff Email
            </label>
            <div className="relative">
              <Mail
                className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${
                  isDark ? 'text-[#6B7280]' : 'text-[#8C7E71]'
                }`}
              />
              <input
                id="staff-auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError('');
                }}
                placeholder="manager@yourcafe.com"
                className={`w-full min-h-[46px] pl-10 pr-4 rounded-xl border text-sm outline-none transition-colors ${
                  isDark
                    ? 'bg-[#0E1013] border-[#2B3038] text-white placeholder-[#6B7280] focus:border-[#EA580C]'
                    : 'bg-[#FAF8F4] border-[#DED7CB] text-[#1C1613] placeholder-[#9B8F82] focus:border-brand-accent'
                }`}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="staff-auth-password"
              className={`block text-xs font-semibold ${
                isDark ? 'text-[#D1D5DB]' : 'text-[#3F362E]'
              }`}
            >
              Password
            </label>
            <div className="relative">
              <Lock
                className={`w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 ${
                  isDark ? 'text-[#6B7280]' : 'text-[#8C7E71]'
                }`}
              />
              <input
                id="staff-auth-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (error) setError('');
                }}
                placeholder="Enter staff password"
                className={`w-full min-h-[46px] pl-10 pr-12 rounded-xl border text-sm outline-none transition-colors ${
                  isDark
                    ? 'bg-[#0E1013] border-[#2B3038] text-white placeholder-[#6B7280] focus:border-[#EA580C]'
                    : 'bg-[#FAF8F4] border-[#DED7CB] text-[#1C1613] placeholder-[#9B8F82] focus:border-brand-accent'
                }`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className={`absolute right-1 top-1/2 -translate-y-1/2 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg ${
                  isDark
                    ? 'text-[#9CA3AF] hover:text-white'
                    : 'text-[#6E6359] hover:text-[#1C1613]'
                }`}
              >
                {showPassword ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
                isDark
                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-200'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className={`w-full min-h-[48px] rounded-xl font-bold text-sm text-white transition-colors disabled:opacity-50 ${
              isDark
                ? 'bg-[#EA580C] hover:bg-[#C2410C]'
                : 'bg-brand-accent'
            }`}
          >
            {submitting ? 'Authorizing Device...' : 'Authorize This Device'}
          </button>
        </form>

        <p
          className={`text-xs text-center ${
            isDark ? 'text-[#6B7280]' : 'text-[#8C7E71]'
          }`}
        >
          Your device stays authorized until an Owner deauthorizes it in Settings.
        </p>
      </div>
    </div>
  );
}
