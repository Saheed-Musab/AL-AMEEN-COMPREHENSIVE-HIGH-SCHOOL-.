import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Navbar, type PublicPage } from './components/Navbar';
import { Footer } from './components/Footer';
import { AdmissionModal } from './components/AdmissionModal';
import { SchoolCrest } from './components/SchoolCrest';
import { PublicSite } from './pages/PublicSite';
import { PortalAuth } from './pages/PortalAuth';
import { AdminDashboard } from './pages/dashboards/AdminDashboard';
import { PrincipalDashboard } from './pages/dashboards/PrincipalDashboard';
import { TeacherDashboard } from './pages/dashboards/TeacherDashboard';
import { StudentDashboard } from './pages/dashboards/StudentDashboard';
import { ParentDashboard } from './pages/dashboards/ParentDashboard';
import { apiRequest, setInMemoryToken, useVisibilityPolling } from './lib/api';
import {
  getDocumentTitleForPage,
  getPageFromPathname,
  getPathForPage,
} from './lib/navigation';
import type { AuthUser, PublicBootstrapData } from './types/school';

export default function App() {
  const [bootstrap, setBootstrap] = useState<PublicBootstrapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'public' | 'portal_auth' | 'dashboard'>('public');
  const [publicPage, setPublicPage] = useState<PublicPage>(() => {
    if (typeof window === 'undefined') return 'home';
    return getPageFromPathname(window.location.pathname);
  });
  const [previousPage, setPreviousPage] = useState<PublicPage | null>(null);
  const [portalHint, setPortalHint] = useState<'student' | 'staff' | undefined>(undefined);
  const [admissionOpen, setAdmissionOpen] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const publicVersionRef = useRef<string | null>(null);

  const loadBootstrap = useCallback(() => {
    setBootstrapError(null);
    apiRequest<PublicBootstrapData>('/api/public/bootstrap')
      .then((res) => {
        setBootstrap(res);
        setBootstrapError(null);
      })
      .catch((err) => {
        setBootstrapError(err instanceof Error ? err.message : 'Unable to connect to school database.');
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    loadBootstrap();
    apiRequest<{ version: string }>('/api/public/version')
      .then((v) => {
        publicVersionRef.current = v.version;
      })
      .catch(() => {});
  }, [loadBootstrap]);

  useVisibilityPolling(
    async () => {
      const res = await apiRequest<{ version: string }>('/api/public/version');
      if (publicVersionRef.current !== null && res.version !== publicVersionRef.current) {
        publicVersionRef.current = res.version;
        loadBootstrap();
      } else {
        publicVersionRef.current = res.version;
      }
    },
    30_000,
    viewMode === 'public'
  );

  // Synchronize initial history state and browser Back/Forward buttons
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const initialPage = getPageFromPathname(window.location.pathname);
    if (!window.history.state || !window.history.state.publicPage) {
      window.history.replaceState(
        { publicPage: initialPage, prevPage: null },
        '',
        getPathForPage(initialPage)
      );
    }

    const onPopState = (event: PopStateEvent) => {
      const statePage = event.state?.publicPage as PublicPage | undefined;
      const targetPage = statePage || getPageFromPathname(window.location.pathname);
      const prev = (event.state?.prevPage as PublicPage | null | undefined) ?? null;
      setPublicPage(targetPage);
      setPreviousPage(prev);
      setAdmissionOpen(false);
      setViewMode((current) => (current === 'dashboard' ? current : 'public'));
      window.scrollTo({ top: 0, behavior: 'auto' });
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (viewMode === 'public') {
      document.title = getDocumentTitleForPage(publicPage);
    } else {
      document.title = 'School Portal | Al-Ameen Comprehensive High School';
    }
  }, [publicPage, viewMode]);

  const navigatePublicPage = useCallback(
    (nextPage: PublicPage) => {
      if (viewMode !== 'public') {
        setViewMode('public');
      }
      if (nextPage === publicPage) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      const prev = publicPage;
      setPreviousPage(prev);
      setPublicPage(nextPage);
      if (typeof window !== 'undefined') {
        window.history.pushState(
          { publicPage: nextPage, prevPage: prev },
          '',
          getPathForPage(nextPage)
        );
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [publicPage, viewMode]
  );

  const handleGoBack = useCallback(() => {
    if (previousPage && typeof window !== 'undefined' && window.history.length > 1) {
      window.history.back();
      return;
    }
    navigatePublicPage('home');
  }, [navigatePublicPage, previousPage]);

  const handleOpenPortal = (hint?: 'student' | 'staff') => {
    setPortalHint(hint);
    if (user) {
      setViewMode('dashboard');
    } else {
      setViewMode('portal_auth');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSignOut = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setInMemoryToken(null);
    setUser(null);
    setViewMode('public');
  };

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[#FBFBF9] px-6 text-center"
      >
        <SchoolCrest className="h-12 w-12" />
        <div>
          <p className="font-serif text-lg font-semibold text-slate-900">
            Al-Ameen Comprehensive High School
          </p>
          <p className="mt-1 text-sm text-slate-600">Loading school website...</p>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FBFBF9] p-6">
        <div
          role="alert"
          className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-8 text-center shadow-sm"
        >
          <SchoolCrest className="mx-auto h-12 w-12" />
          <h1 className="mt-4 font-serif text-xl font-semibold text-slate-900">
            Al-Ameen Comprehensive High School
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            {bootstrapError || 'School website data is currently unavailable. Please try again.'}
          </p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              loadBootstrap();
            }}
            className="mt-5 inline-flex items-center justify-center rounded-lg bg-emerald-800 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  if (viewMode === 'portal_auth') {
    return (
      <PortalAuth
        initialHint={portalHint}
        onBackToSite={() => setViewMode('public')}
        onAuthenticated={(loggedInUser) => {
          setUser(loggedInUser);
          setViewMode('dashboard');
        }}
      />
    );
  }

  if (viewMode === 'dashboard' && user) {
    if (user.role === 'super_admin' || user.role === 'admin') {
      return (
        <AdminDashboard
          user={user}
          onSignOut={handleSignOut}
          onReturnWebsite={() => setViewMode('public')}
          onContentChanged={loadBootstrap}
        />
      );
    }
    if (user.role === 'principal') {
      return (
        <PrincipalDashboard
          user={user}
          onSignOut={handleSignOut}
          onReturnWebsite={() => setViewMode('public')}
        />
      );
    }
    if (user.role === 'teacher') {
      return (
        <TeacherDashboard
          user={user}
          onSignOut={handleSignOut}
          onReturnWebsite={() => setViewMode('public')}
        />
      );
    }
    if (user.role === 'parent') {
      return (
        <ParentDashboard
          user={user}
          onSignOut={handleSignOut}
          onReturnWebsite={() => setViewMode('public')}
        />
      );
    }
    return (
      <StudentDashboard
        user={user}
        onSignOut={handleSignOut}
        onReturnWebsite={() => setViewMode('public')}
      />
    );
  }

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-[#FBFBF9]">
      <Navbar
        currentPage={publicPage}
        onNavigate={navigatePublicPage}
        onOpenAdmission={() => setAdmissionOpen(true)}
        onOpenPortal={() => handleOpenPortal()}
      />
      <div className="flex-1">
        <PublicSite
          page={publicPage}
          previousPage={previousPage}
          data={bootstrap}
          onNavigate={navigatePublicPage}
          onGoBack={handleGoBack}
          onOpenAdmission={() => setAdmissionOpen(true)}
          onOpenPortal={handleOpenPortal}
        />
      </div>
      <Footer
        schoolProfile={bootstrap?.content?.school_profile || {
          name: 'Al-Ameen Comprehensive High School',
          location: 'Oyo',
          motto: 'Knowledge and Creativity',
          welcome_headline: '',
          welcome_message: '',
          hero_image_url: '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg',
          hero_image_caption: 'Al-Ameen Comprehensive High School Campus & Main Building',
        }}
        contactInfo={bootstrap?.content?.contact_info || { address: 'Oyo', phone: '', email: '', whatsapp_number: '', facebook_url: '', map_query: '' }}
        onNavigate={navigatePublicPage}
        onOpenAdmission={() => setAdmissionOpen(true)}
        onOpenPortal={() => handleOpenPortal()}
      />
      <AdmissionModal
        isOpen={admissionOpen}
        onClose={() => setAdmissionOpen(false)}
        whatsappNumber={bootstrap.content?.contact_info?.whatsapp_number || ''}
      />
    </div>
  );
}
