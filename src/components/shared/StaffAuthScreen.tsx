import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react';
import {
  sendStaffPasswordResetEmail,
  signInStaffWithEmailPassword,
  signInStaffWithGoogle,
} from '../../services/auth';
import { BrewOSWatermark } from '../BrewOSWatermark';

interface StaffAuthScreenProps {
  portalLabel: string;
  cafeName?: string;
  theme?: 'light' | 'dark';
  mode?: 'staff' | 'superadmin';
}

export function StaffAuthScreen({
  portalLabel,
  cafeName,
  theme = 'light',
  mode = 'staff',
}: StaffAuthScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [resetSending, setResetSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const isDark = theme === 'dark';
  const isSuperAdmin = mode === 'superadmin';
  const busy = submitting || googleSubmitting || resetSending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setNotice('');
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

  const handleGoogleSignIn = async () => {
    if (busy) return;
    setError('');
    setNotice('');
    setGoogleSubmitting(true);
    try {
      const res = await signInStaffWithGoogle();
      if (!res.ok) {
        setError(res.error);
      }
    } finally {
      setGoogleSubmitting(false);
    }
  };

  const handleResetPassword = async () => {
    if (busy) return;
    setError('');
    setNotice('');
    setResetSending(true);
    try {
      const res = await sendStaffPasswordResetEmail(email);
      if (!res.ok) {
        setError(res.error);
      } else {
        setNotice(
          `Password reset email sent to ${email.trim()}. Check your inbox to set or change your password.`
        );
      }
    } finally {
      setResetSending(false);
    }
  };

  return (
    <div
      className={`min-h-screen flex flex-col items-center justify-center gap-5 p-4 ${
        isDark ? 'bg-[#0E1013] text-[#F4F5F7]' : 'bg-[#FAF8F4] text-[#1C1613]'
      }`}
    >
      <div
        className={`w-full max-w-md rounded-2xl border p-6 sm:p-7 space-y-5 ${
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
            {isSuperAdmin ? 'Super-Admin Sign In' : 'Authorize Cafe Device'}
          </h1>
          <p
            className={`text-xs sm:text-sm leading-relaxed ${
              isDark ? 'text-[#9CA3AF]' : 'text-[#6E6359]'
            }`}
          >
            {isSuperAdmin
              ? 'VITE_SUPERADMIN_EMAILS only sets which email is allowed—no password is stored there. Sign in with Google or use your Firebase Authentication email & password.'
              : 'One-time device sign-in with your Firebase staff account. Once authorized, daily shifts unlock with your fast 4–6 digit Role PIN.'}
          </p>
        </div>

        {/* Google Sign-In Option (Zero extra password needed when Google provider is enabled) */}
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleGoogleSignIn()}
          className={`w-full min-h-[46px] px-4 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50 ${
            isDark
              ? 'bg-[#1B2028] hover:bg-[#232A35] border-[#2F3643] text-white'
              : 'bg-[#FAF8F4] hover:bg-[#F2ECE1] border-[#DDD5C7] text-[#1C1613]'
          }`}
        >
          <svg
            className="w-4 h-4 shrink-0"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              fill="#EA4335"
              d="M12 10.2v3.9h5.4c-.2 1.2-1.5 3.6-5.4 3.6-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.1 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12z"
            />
          </svg>
          <span>
            {googleSubmitting ? 'Signing in with Google...' : 'Continue with Google'}
          </span>
        </button>

        <div className="flex items-center gap-3">
          <div
            className={`flex-1 h-px ${
              isDark ? 'bg-[#262B33]' : 'bg-[#E7E2D8]'
            }`}
          />
          <span
            className={`text-[11px] font-medium uppercase tracking-wider ${
              isDark ? 'text-[#6B7280]' : 'text-[#8C7E71]'
            }`}
          >
            or email &amp; password
          </span>
          <div
            className={`flex-1 h-px ${
              isDark ? 'bg-[#262B33]' : 'bg-[#E7E2D8]'
            }`}
          />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="staff-auth-email"
              className={`block text-xs font-semibold ${
                isDark ? 'text-[#D1D5DB]' : 'text-[#3F362E]'
              }`}
            >
              {isSuperAdmin ? 'Super-Admin Email' : 'Staff Email'}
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
                  if (notice) setNotice('');
                }}
                placeholder={
                  isSuperAdmin ? 'owner@gmail.com' : 'manager@yourcafe.com'
                }
                className={`w-full min-h-[46px] pl-10 pr-4 rounded-xl border text-sm outline-none transition-colors ${
                  isDark
                    ? 'bg-[#0E1013] border-[#2B3038] text-white placeholder-[#6B7280] focus:border-[#EA580C]'
                    : 'bg-[#FAF8F4] border-[#DED7CB] text-[#1C1613] placeholder-[#9B8F82] focus:border-brand-accent'
                }`}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="staff-auth-password"
                className={`block text-xs font-semibold ${
                  isDark ? 'text-[#D1D5DB]' : 'text-[#3F362E]'
                }`}
              >
                Password
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleResetPassword()}
                className={`text-xs font-medium underline-offset-2 hover:underline disabled:opacity-50 ${
                  isDark
                    ? 'text-[#FDBA74] hover:text-white'
                    : 'text-brand-accent'
                }`}
              >
                {resetSending ? 'Sending...' : 'Forgot / set password?'}
              </button>
            </div>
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
                placeholder="Firebase Auth account password"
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

          {notice && (
            <div
              role="status"
              className={`rounded-xl px-3.5 py-2.5 text-xs font-medium border ${
                isDark
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}
            >
              {notice}
            </div>
          )}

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
            disabled={busy}
            className={`w-full min-h-[48px] rounded-xl font-bold text-sm text-white transition-colors disabled:opacity-50 ${
              isDark
                ? 'bg-[#EA580C] hover:bg-[#C2410C]'
                : 'bg-brand-accent'
            }`}
          >
            {submitting
              ? 'Signing In...'
              : isSuperAdmin
              ? 'Sign In with Email & Password'
              : 'Authorize This Device'}
          </button>
        </form>

        <p
          className={`text-xs text-center leading-relaxed ${
            isDark ? 'text-[#6B7280]' : 'text-[#8C7E71]'
          }`}
        >
          {isSuperAdmin
            ? 'Requires an existing user in Firebase Console → Authentication → Users (or Google provider enabled).'
            : 'Your device stays authorized until an Owner deauthorizes it in Settings.'}
        </p>
      </div>
      <BrewOSWatermark variant={isDark ? 'dark' : 'light'} />
    </div>
  );
}
