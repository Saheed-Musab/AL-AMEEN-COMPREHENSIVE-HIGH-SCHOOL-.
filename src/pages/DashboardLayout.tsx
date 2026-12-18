import React, { useEffect, useState } from 'react';
import { Bell, KeyRound, LogOut, Menu, X } from 'lucide-react';
import type { AuthUser } from '../types/school';
import { apiRequest } from '../lib/api';
import { SchoolCrest } from '../components/SchoolCrest';

export interface NavSection {
  id: string;
  label: string;
  icon: React.ReactNode;
}

interface NotificationRow {
  id: string;
  title: string;
  message: string;
  is_read: number;
  created_at: string;
}

interface DashboardLayoutProps {
  user: AuthUser;
  sections: NavSection[];
  activeSection: string;
  onSelectSection: (id: string) => void;
  onSignOut: () => void;
  onReturnWebsite: () => void;
  children: React.ReactNode;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  user,
  sections,
  activeSection,
  onSelectSection,
  onSignOut,
  onReturnWebsite,
  children,
}) => {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[]>([]);
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [pwCurrent, setPwCurrent] = useState('');
  const [pwNext, setPwNext] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState('');
  const [pwSuccess, setPwSuccess] = useState('');

  const loadNotifications = () => {
    apiRequest<{ notifications: NotificationRow[] }>('/api/portal/notifications')
      .then((res) => setNotifications(res.notifications || []))
      .catch(() => {});
  };

  useEffect(() => {
    loadNotifications();
  }, [activeSection]);

  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const activeTitle = sections.find((s) => s.id === activeSection)?.label || 'Dashboard';

  const markAllRead = async () => {
    await apiRequest('/api/portal/notifications/mark-read', { method: 'POST' }).catch(() => {});
    loadNotifications();
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError('');
    setPwSuccess('');
    setPwSaving(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password: pwCurrent, new_password: pwNext }),
      });
      setPwSuccess(res.message || 'Password updated successfully.');
      setPwCurrent('');
      setPwNext('');
    } catch (err) {
      setPwError(err instanceof Error ? err.message : 'Unable to update password.');
    } finally {
      setPwSaving(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Desktop Sidebar */}
      <aside className="no-print fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex items-center gap-3 border-b border-slate-200 px-5 py-4">
          <SchoolCrest className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <p className="truncate font-serif text-sm font-semibold text-slate-900">Al-Ameen High</p>
            <p className="truncate text-[11px] font-medium text-emerald-800 capitalize">
              {user.role.replace('_', ' ')} Portal
            </p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4">
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => onSelectSection(sec.id)}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
                activeSection === sec.id
                  ? 'bg-emerald-800 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              <span className="shrink-0">{sec.icon}</span>
              <span className="truncate">{sec.label}</span>
            </button>
          ))}
        </nav>

        <div className="border-t border-slate-200 p-4 space-y-2">
          <button
            type="button"
            onClick={() => {
              setPwError('');
              setPwSuccess('');
              setPwModalOpen(true);
            }}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <KeyRound className="h-3.5 w-3.5" />
            <span>Change Password</span>
          </button>
          <button
            type="button"
            onClick={onReturnWebsite}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            View Public Website
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-950/50" onClick={() => setSidebarOpen(false)} />
          <aside className="relative z-10 flex w-72 flex-col bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="font-serif text-sm font-semibold">Portal Menu</span>
              <button type="button" onClick={() => setSidebarOpen(false)} className="p-1.5">
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 space-y-1 overflow-y-auto p-3">
              {sections.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    onSelectSection(sec.id);
                    setSidebarOpen(false);
                  }}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-xs font-medium ${
                    activeSection === sec.id ? 'bg-emerald-800 text-white' : 'text-slate-700'
                  }`}
                >
                  {sec.icon}
                  <span>{sec.label}</span>
                </button>
              ))}
            </nav>
            <div className="border-t border-slate-200 p-3 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  setPwError('');
                  setPwSuccess('');
                  setPwModalOpen(true);
                }}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 py-2 text-xs font-medium text-slate-700"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span>Change Password</span>
              </button>
              <button
                type="button"
                onClick={onReturnWebsite}
                className="w-full rounded-lg border border-slate-200 py-2 text-xs font-medium"
              >
                Public Website
              </button>
              <button
                type="button"
                onClick={onSignOut}
                className="w-full rounded-lg bg-red-50 py-2 text-xs font-semibold text-red-700"
              >
                Sign Out
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="lg:pl-64">
        <header className="no-print sticky top-0 z-20 flex items-center justify-between border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-700 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div>
              <p className="text-[11px] font-medium text-slate-500">
                Portal / {activeTitle}
              </p>
              <h1 className="font-serif text-lg font-semibold text-slate-900">{activeTitle}</h1>
            </div>
          </div>

          <div className="relative flex items-center gap-4">
            <button
              type="button"
              onClick={() => setNotifOpen((v) => !v)}
              className="relative rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-50"
              aria-label="Notifications"
            >
              <Bell className="h-4 w-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-amber-600 font-mono text-[10px] font-bold text-white">
                  {unreadCount}
                </span>
              )}
            </button>

            <div className="hidden text-right sm:block">
              <p className="text-xs font-semibold text-slate-900">{user.full_name}</p>
              <p className="text-[11px] text-slate-500">{user.reg_number || user.email}</p>
            </div>

            {notifOpen && (
              <div className="absolute top-12 right-0 z-30 w-80 rounded-xl border border-slate-200 bg-white shadow-lg">
                <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
                  <span className="text-xs font-semibold text-slate-900">Notifications</span>
                  <button
                    type="button"
                    onClick={markAllRead}
                    className="text-[11px] font-medium text-emerald-800 hover:underline"
                  >
                    Mark all read
                  </button>
                </div>
                <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto">
                  {notifications.length === 0 ? (
                    <p className="p-4 text-center text-xs text-slate-500">No notifications yet.</p>
                  ) : (
                    notifications.map((n) => (
                      <div key={n.id} className={`p-3 ${n.is_read ? 'bg-white' : 'bg-emerald-50/40'}`}>
                        <p className="text-xs font-semibold text-slate-900">{n.title}</p>
                        <p className="mt-0.5 text-[11px] text-slate-600">{n.message}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </header>

        <main className="mx-auto max-w-6xl p-4 sm:p-6">{children}</main>
      </div>

      {pwModalOpen && (
        <div
          className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="portal-change-password-title"
          onClick={() => setPwModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 id="portal-change-password-title" className="font-serif text-base font-semibold text-slate-900">
                Change Portal Password
              </h2>
              <button
                type="button"
                onClick={() => setPwModalOpen(false)}
                className="rounded p-1 text-slate-500 hover:bg-slate-100"
                aria-label="Close password dialog"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleChangePassword} className="mt-4 space-y-3 text-xs">
              {pwError && <p className="rounded-lg bg-red-50 p-2.5 text-red-700 font-medium">{pwError}</p>}
              {pwSuccess && <p className="rounded-lg bg-emerald-50 p-2.5 text-emerald-900 font-medium">{pwSuccess}</p>}
              <div>
                <label className="mb-1 block font-semibold text-slate-700">Current Password</label>
                <input
                  type="password"
                  required
                  value={pwCurrent}
                  onChange={(e) => setPwCurrent(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700">New Password (min 8 characters)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={pwNext}
                  onChange={(e) => setPwNext(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPwModalOpen(false)}
                  className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={pwSaving}
                  className="rounded-lg bg-emerald-800 px-4 py-2 font-semibold text-white hover:bg-emerald-900 disabled:opacity-60"
                >
                  {pwSaving ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
