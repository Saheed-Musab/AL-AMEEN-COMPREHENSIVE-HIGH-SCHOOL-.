import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, CheckCircle2, KeyRound, Lock, ShieldCheck, UserPlus } from 'lucide-react';
import { ApiError, apiRequest, setInMemoryToken } from '../lib/api';
import type { AuthUser } from '../types/school';
import { SchoolCrest } from '../components/SchoolCrest';

interface PortalAuthProps {
  initialHint?: 'student' | 'staff';
  initialNotice?: string;
  onBackToSite: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onBootstrapAlreadyCompleted?: () => void;
}

function isBootstrapAlreadyCompletedError(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.details?.bootstrapCompleted === true) return true;
    if (err.details?.code === 'BOOTSTRAP_ALREADY_COMPLETED') return true;
    if (err.details?.code === 'BOOTSTRAP_SIGNIN_FAILED') return true;
    const lower = err.message.toLowerCase();
    return (
      lower.includes('already been configured') ||
      lower.includes('already completed') ||
      lower.includes('bootstrap lock is not active')
    );
  }
  if (err instanceof Error) {
    const lower = err.message.toLowerCase();
    return (
      lower.includes('already been configured') ||
      lower.includes('already completed') ||
      lower.includes('bootstrap lock is not active')
    );
  }
  return false;
}

export const PortalAuth: React.FC<PortalAuthProps> = ({
  initialHint,
  initialNotice = '',
  onBackToSite,
  onAuthenticated,
  onBootstrapAlreadyCompleted,
}) => {
  const [mode, setMode] = useState<'login' | 'teacher_register'>('login');
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [requiresPasscode, setRequiresPasscode] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(true);

  // Login fields
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // Teacher request fields
  const [tName, setTName] = useState('');
  const [tEmail, setTEmail] = useState('');
  const [tPhone, setTPhone] = useState('');
  const [tPassword, setTPassword] = useState('');

  // Bootstrap admin fields
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPhone, setAdminPhone] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [bootstrapPasscode, setBootstrapPasscode] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState(initialNotice);
  const onBootstrapAlreadyCompletedRef = useRef(onBootstrapAlreadyCompleted);
  onBootstrapAlreadyCompletedRef.current = onBootstrapAlreadyCompleted;

  useEffect(() => {
    if (initialNotice) {
      setSuccessMsg(initialNotice);
    }
  }, [initialNotice]);

  const checkPortalStatus = useCallback(async (): Promise<{
    needsAdminSetup: boolean;
    requiresBootstrapPasscode: boolean;
    bootstrapCompleted?: boolean;
  } | null> => {
    try {
      const res = await apiRequest<{
        needsAdminSetup: boolean;
        requiresBootstrapPasscode: boolean;
        bootstrapCompleted?: boolean;
      }>('/api/auth/status');
      const setupOpen = Boolean(res.needsAdminSetup && !res.bootstrapCompleted);
      setNeedsAdminSetup(setupOpen);
      setRequiresPasscode(Boolean(res.requiresBootstrapPasscode));
      if (!setupOpen) {
        onBootstrapAlreadyCompletedRef.current?.();
      }
      return res;
    } catch (err) {
      setNeedsAdminSetup(false);
      setError(err instanceof Error ? err.message : 'Unable to check portal configuration status.');
      return null;
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void checkPortalStatus();
  }, [checkPortalStatus]);

  const switchToLogin = (prefillEmail?: string, notice?: string) => {
    setNeedsAdminSetup(false);
    setMode('login');
    setError('');
    if (prefillEmail) {
      setIdentifier(prefillEmail.trim().toLowerCase());
    }
    setAdminPassword('');
    setBootstrapPasscode('');
    if (notice) {
      setSuccessMsg(notice);
    }
    onBootstrapAlreadyCompletedRef.current?.();
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      setInMemoryToken(res.token);
      setPassword('');
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Please check your credentials and try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleTeacherRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/teacher-register', {
        method: 'POST',
        body: JSON.stringify({
          full_name: tName,
          email: tEmail,
          phone: tPhone,
          password: tPassword,
        }),
      });
      setSuccessMsg(res.message);
      setTName('');
      setTEmail('');
      setTPhone('');
      setTPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit teacher request.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrapAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/bootstrap-admin', {
        method: 'POST',
        body: JSON.stringify({
          full_name: adminName,
          email: adminEmail,
          phone: adminPhone,
          password: adminPassword,
          bootstrap_passcode: bootstrapPasscode,
        }),
      });
      setInMemoryToken(res.token);
      onBootstrapAlreadyCompleted?.();
      onAuthenticated(res.user);
    } catch (err) {
      if (isBootstrapAlreadyCompletedError(err)) {
        const isSignInFollowup =
          err instanceof ApiError && err.details?.code === 'BOOTSTRAP_SIGNIN_FAILED';
        switchToLogin(
          adminEmail,
          isSignInFollowup
            ? 'Your administrator account was created, but automatic sign-in did not complete. Please sign in below using your email and password.'
            : 'Initial administrator has already been configured. Please sign in below using your administrator email and password.'
        );
        return;
      }

      const latest = await checkPortalStatus();
      if (latest && (!latest.needsAdminSetup || latest.bootstrapCompleted)) {
        switchToLogin(
          adminEmail,
          'Initial administrator has already been configured. Please sign in below using your administrator email and password.'
        );
        return;
      }

      setError(err instanceof Error ? err.message : 'Initial setup failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FBFBF9] px-4 py-10 sm:px-6">
      <div className="mx-auto max-w-md">
        <button
          type="button"
          onClick={onBackToSite}
          className="mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to School Website</span>
        </button>

        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
          <div className="flex flex-col items-center text-center">
            <SchoolCrest className="h-14 w-14" />
            <h1 className="mt-3 font-serif text-xl font-semibold text-slate-900">
              Al-Ameen Comprehensive High School
            </h1>
            <p className="mt-0.5 text-xs text-slate-500">
              Official Academic & Administration Portal
            </p>
          </div>

          {checkingStatus ? (
            <div className="py-10 text-center text-sm text-slate-500">Checking portal readiness...</div>
          ) : needsAdminSetup ? (
            <form onSubmit={handleBootstrapAdmin} className="mt-6 space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-950">
                <div className="flex items-center gap-2 font-semibold">
                  <ShieldCheck className="h-4 w-4 text-amber-700" />
                  <span>First-Run Initial Administrator Setup</span>
                </div>
                <p className="mt-1">
                  No administrator account exists yet. Create the Super Administrator account below to initialize and lock setup.
                </p>
              </div>

              {error && <p className="rounded-lg bg-red-50 p-3 text-xs font-medium text-red-700">{error}</p>}

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name</label>
                <input
                  type="text"
                  required
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="School Administrator Full Name"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Email Address</label>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Phone Number</label>
                <input
                  type="tel"
                  value={adminPhone}
                  onChange={(e) => setAdminPhone(e.target.value)}
                  placeholder="Optional phone number"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Create a strong password"
                  className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                />
              </div>
              {requiresPasscode && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-700">Setup Passcode</label>
                  <input
                    type="password"
                    required
                    value={bootstrapPasscode}
                    onChange={(e) => setBootstrapPasscode(e.target.value)}
                    placeholder="Enter ADMIN_BOOTSTRAP_PASSCODE"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-900 disabled:opacity-60"
              >
                <KeyRound className="h-4 w-4" />
                <span>{loading ? 'Provisioning...' : 'Claim Administrator Account'}</span>
              </button>

              <button
                type="button"
                onClick={() => switchToLogin(adminEmail)}
                className="w-full pt-1 text-center text-xs font-medium text-emerald-800 hover:text-emerald-950 hover:underline"
              >
                Already configured? Sign In to Portal
              </button>
            </form>
          ) : (
            <>
              <div className="mt-6 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError('');
                    setSuccessMsg('');
                  }}
                  className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                    mode === 'login' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Portal Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('teacher_register');
                    setError('');
                    setSuccessMsg('');
                  }}
                  className={`rounded-md py-2 text-xs font-semibold transition-colors ${
                    mode === 'teacher_register' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Teacher Registration
                </button>
              </div>

              {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs font-medium text-red-700">{error}</p>}
              {successMsg && (
                <div className="mt-4 flex items-start gap-2 rounded-lg bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  <span>{successMsg}</span>
                </div>
              )}

              {mode === 'login' ? (
                <form onSubmit={handleLogin} className="mt-5 space-y-4">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      {initialHint === 'student'
                        ? 'Student Registration Number'
                        : 'Email Address or Student Registration Number'}
                    </label>
                    <input
                      type="text"
                      required
                      autoComplete="username"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder={
                        initialHint === 'student' ? 'e.g. ACHS/2026/0001' : 'Email or ACHS/2026/0001'
                      }
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Password</label>
                    <input
                      type="password"
                      required
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 disabled:opacity-60"
                  >
                    <Lock className="h-4 w-4" />
                    <span>{loading ? 'Signing in...' : 'Sign In to Portal'}</span>
                  </button>
                  <p className="text-center text-[11px] leading-relaxed text-slate-500">
                    Students sign in with their Registration Number and assigned password. Teachers, parents/guardians, and school management sign in with their registered email.
                  </p>
                </form>
              ) : (
                <form onSubmit={handleTeacherRegister} className="mt-5 space-y-4">
                  <p className="text-xs leading-relaxed text-slate-600">
                    Request a Teacher Portal account. Your account stays pending until approved by the School Administrator.
                  </p>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Full Name</label>
                    <input
                      type="text"
                      required
                      value={tName}
                      onChange={(e) => setTName(e.target.value)}
                      placeholder="Full Name"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Email Address</label>
                    <input
                      type="email"
                      required
                      autoComplete="email"
                      value={tEmail}
                      onChange={(e) => setTEmail(e.target.value)}
                      placeholder="name@example.com"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Phone Number</label>
                    <input
                      type="tel"
                      required
                      value={tPhone}
                      onChange={(e) => setTPhone(e.target.value)}
                      placeholder="080..."
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">Password (min 8 chars)</label>
                    <input
                      type="password"
                      required
                      minLength={8}
                      autoComplete="new-password"
                      value={tPassword}
                      onChange={(e) => setTPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 disabled:opacity-60"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>{loading ? 'Submitting Request...' : 'Request Teacher Account'}</span>
                  </button>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
