export type PublicPage = 'home' | 'about' | 'academics' | 'gallery' | 'news' | 'contact';

export const PUBLIC_PAGE_PATHS: Record<PublicPage, string> = {
  home: '/',
  about: '/about',
  academics: '/academics',
  gallery: '/gallery',
  news: '/news',
  contact: '/contact',
};

export const PUBLIC_PAGE_LABELS: Record<PublicPage, string> = {
  home: 'Home',
  about: 'About Us',
  academics: 'Academics',
  gallery: 'Photo Gallery',
  news: 'News & Notices',
  contact: 'Contact Us',
};

const SCHOOL_BASE_TITLE = 'Al-Ameen Comprehensive High School — Knowledge and Creativity';

export function getPathForPage(page: PublicPage): string {
  return PUBLIC_PAGE_PATHS[page] || '/';
}

export function getPageFromPathname(pathname: string): PublicPage {
  const normalized = (pathname || '/').trim().toLowerCase().replace(/\/+$/, '') || '/';
  switch (normalized) {
    case '/about':
      return 'about';
    case '/academics':
      return 'academics';
    case '/gallery':
      return 'gallery';
    case '/news':
      return 'news';
    case '/contact':
      return 'contact';
    default:
      return 'home';
  }
}

export function getDocumentTitleForPage(page: PublicPage): string {
  if (page === 'home') return SCHOOL_BASE_TITLE;
  return `${PUBLIC_PAGE_LABELS[page]} | Al-Ameen Comprehensive High School`;
}

const PORTAL_PATH_SET = new Set(['/portal', '/login', '/signin', '/setup', '/dashboard', '/admin']);

export function isPortalPathname(pathname: string): boolean {
  const normalized = (pathname || '/').trim().toLowerCase().replace(/\/+$/, '') || '/';
  return PORTAL_PATH_SET.has(normalized) || normalized.startsWith('/admin/') || normalized.startsWith('/portal/');
}

export function isAdminPathname(pathname: string): boolean {
  const normalized = (pathname || '/').trim().toLowerCase().replace(/\/+$/, '') || '/';
  return normalized === '/admin' || normalized.startsWith('/admin/');
}

export function getDashboardPathForRole(role: string): string {
  return role === 'super_admin' || role === 'admin' ? '/admin' : '/portal';
}
