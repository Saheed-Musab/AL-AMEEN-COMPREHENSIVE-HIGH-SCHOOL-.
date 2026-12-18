import React, { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { SchoolCrest } from './SchoolCrest';
import type { PublicPage } from '../lib/navigation';

export type { PublicPage };

interface NavbarProps {
  currentPage: PublicPage;
  onNavigate: (page: PublicPage) => void;
  onOpenAdmission: () => void;
  onOpenPortal: () => void;
}

type NavEntry =
  | { kind: 'page'; id: PublicPage; label: string }
  | { kind: 'admission'; id: 'admissions'; label: string };

const NAV_ENTRIES: NavEntry[] = [
  { kind: 'page', id: 'home', label: 'Home' },
  { kind: 'page', id: 'about', label: 'About' },
  { kind: 'page', id: 'academics', label: 'Academics' },
  { kind: 'admission', id: 'admissions', label: 'Admissions' },
  { kind: 'page', id: 'gallery', label: 'Gallery' },
  { kind: 'page', id: 'news', label: 'News' },
  { kind: 'page', id: 'contact', label: 'Contact' },
];

export const Navbar: React.FC<NavbarProps> = ({
  currentPage,
  onNavigate,
  onOpenAdmission,
  onOpenPortal,
}) => {
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen]);

  const handleSelectPage = (page: PublicPage) => {
    onNavigate(page);
    setMobileOpen(false);
  };

  const handleEntryClick = (entry: NavEntry) => {
    setMobileOpen(false);
    if (entry.kind === 'admission') {
      onOpenAdmission();
      return;
    }
    handleSelectPage(entry.id);
  };

  return (
    <header className="sticky top-0 z-40 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:gap-6 lg:px-8">
        {/* Zone 1: Clickable School Crest & Brand Wordmark returning to Homepage */}
        <button
          type="button"
          onClick={() => handleSelectPage('home')}
          aria-label="Al-Ameen Comprehensive High School — Go to Homepage"
          className="flex min-w-0 shrink-0 items-center gap-2.5 rounded-lg py-0.5 text-left transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 sm:gap-3"
        >
          <SchoolCrest className="h-9 w-9 shrink-0" />
          <span className="max-w-[205px] truncate font-serif text-sm font-semibold tracking-tight text-slate-900 sm:max-w-none sm:text-base xl:text-lg">
            Al-Ameen Comprehensive High School
          </span>
        </button>

        {/* Zone 2: Primary Single-Line Navigation Links */}
        <nav className="hidden items-center gap-4 lg:flex xl:gap-6" aria-label="Primary Navigation">
          {NAV_ENTRIES.map((entry) => {
            const isActive = entry.kind === 'page' && currentPage === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => handleEntryClick(entry)}
                aria-current={isActive ? 'page' : undefined}
                className={`shrink-0 whitespace-nowrap border-b-2 py-1 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-800 ${
                  isActive
                    ? 'border-emerald-800 text-emerald-900'
                    : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
                }`}
              >
                {entry.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action + Mobile/Tablet Drawer Toggle */}
        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenPortal}
            className="hidden shrink-0 whitespace-nowrap rounded-lg bg-emerald-800 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 lg:inline-flex"
          >
            School Portal
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-slate-200 text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 lg:hidden"
            aria-expanded={mobileOpen}
            aria-controls="mobile-primary-nav"
            aria-label={mobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {mobileOpen && (
        <nav
          id="mobile-primary-nav"
          aria-label="Mobile Navigation"
          className="border-t border-slate-200 bg-white px-4 py-4 shadow-md lg:hidden"
        >
          <div className="mx-auto flex max-w-7xl flex-col space-y-1">
            {NAV_ENTRIES.map((entry) => {
              const isActive = entry.kind === 'page' && currentPage === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => handleEntryClick(entry)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex min-h-[44px] items-center justify-between rounded-lg px-3.5 py-2.5 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${
                    isActive
                      ? 'bg-emerald-50 font-semibold text-emerald-900'
                      : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                  }`}
                >
                  <span>{entry.label}</span>
                  {isActive && (
                    <span className="text-xs font-medium text-emerald-800">Current</span>
                  )}
                </button>
              );
            })}
            <div className="border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onOpenPortal();
                }}
                className="min-h-[44px] w-full rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                School Portal
              </button>
            </div>
          </div>
        </nav>
      )}
    </header>
  );
};
