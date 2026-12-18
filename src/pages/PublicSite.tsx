import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Facebook,
  GraduationCap,
  Home,
  Lock,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Send,
  ShieldCheck,
  UserCheck,
  Users,
  X,
  ZoomIn,
} from 'lucide-react';
import type { PublicPage } from '../components/Navbar';
import type { GalleryImageItem, ManagementProfile, PublicBootstrapData } from '../types/school';
import { apiRequest } from '../lib/api';
import { SchoolCrest } from '../components/SchoolCrest';
import { PUBLIC_PAGE_LABELS } from '../lib/navigation';

const DEFAULT_HERO_IMAGE = '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg';
const DEFAULT_PROPRIETOR_PHOTO = '/assets/aistudio/WhatsApp_Image_2026-07-19_at_1.04.33_PM_17c8bbbd.jpg';
const DEFAULT_PRINCIPAL_PHOTO = '/assets/aistudio/IMG-20261208-WA0003_a1ea03cc.jpg';
const DEFAULT_VICE_PRINCIPAL_PHOTO = '/assets/aistudio/FB_IMG_1796882621251_a63fb461.jpg';
const DEFAULT_SCHOOL_PHONE = '09150669306';

function normalizePublicImageUrl(raw?: string | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('public/assets/')) return `/${trimmed.slice('public/'.length)}`;
  if (trimmed.startsWith('assets/') || trimmed.startsWith('uploads/')) return `/${trimmed}`;
  return trimmed;
}

const PORTRAIT_OR_ARCHIVE_PATTERNS = [
  'images_3061cf35',
  '09d3b10d',
  'c58bdc62',
  'dfb1566a',
  '21bc41e9',
  '6a73dd81',
  '76531fbc',
  '41a47b32',
];

function getCardImageFitClass(url: string): string {
  if (url.includes('images_3061cf35')) {
    return 'bg-white object-contain p-2';
  }
  if (PORTRAIT_OR_ARCHIVE_PATTERNS.some((token) => url.includes(token))) {
    return 'bg-slate-100 object-contain';
  }
  return 'object-cover';
}

const CANONICAL_LEADERSHIP_DEFAULTS: ManagementProfile[] = [
  {
    role: 'Proprietor',
    name: 'Alhaji Proprietor',
    qualifications: 'Proprietor, Al-Ameen Comprehensive High School',
    message:
      'Welcome to Al-Ameen Comprehensive High School, Agbogangan, Oyo. We are committed to fostering academic excellence, sound moral discipline, and creative development in every student.',
    photo_url: DEFAULT_PROPRIETOR_PHOTO,
  },
  {
    role: 'Principal',
    name: 'To be updated by School Administration',
    qualifications: 'Academic Head & Chief Administrator',
    message:
      'Education is the passport to the future, for tomorrow belongs to those who prepare for it today. Committed to fostering academic excellence, integrity, and lifelong learning.',
    photo_url: DEFAULT_PRINCIPAL_PHOTO,
  },
  {
    role: 'Vice Principal',
    name: 'To be updated by School Administration',
    qualifications: 'Academic Operations & Student Welfare',
    message:
      'Discipline is the bridge between goals and accomplishment. Dedicated to cultivating sound moral character, diligence, and holistic student development.',
    photo_url: DEFAULT_VICE_PRINCIPAL_PHOTO,
  },
];

function normalizeManagementProfiles(profiles: ManagementProfile[] | undefined): ManagementProfile[] {
  const list = Array.isArray(profiles) ? profiles : [];
  const usedRoles = new Set<string>();
  const normalized = CANONICAL_LEADERSHIP_DEFAULTS.map((fallback) => {
    const match = list.find((item) => item?.role?.trim().toLowerCase() === fallback.role.toLowerCase());
    usedRoles.add(fallback.role.toLowerCase());
    if (!match) return fallback;
    const rawPhoto = normalizePublicImageUrl(match.photo_url);
    const resolvedPhoto = rawPhoto || fallback.photo_url;
    const rawName = (match.name || '').trim();
    const rawQual = (match.qualifications || '').trim();
    const rawMsg = (match.message || '').trim();
    const resolvedMsg =
      !rawMsg || rawMsg.includes('uploaded directly') || rawMsg.includes('Official')
        ? fallback.message
        : rawMsg;
    return {
      role: fallback.role,
      name:
        (!rawName || rawName === 'To be updated by School Administration') && fallback.role !== 'Proprietor'
          ? fallback.name
          : rawName || fallback.name,
      qualifications: rawQual || fallback.qualifications,
      message: resolvedMsg,
      photo_url: resolvedPhoto,
    };
  });
  for (const extra of list) {
    if (extra?.role && !usedRoles.has(extra.role.trim().toLowerCase())) {
      normalized.push({
        ...extra,
        photo_url: normalizePublicImageUrl(extra.photo_url),
      });
    }
  }
  return normalized;
}

interface PublicSiteProps {
  page: PublicPage;
  previousPage?: PublicPage | null;
  data: PublicBootstrapData;
  onNavigate: (page: PublicPage) => void;
  onGoBack?: () => void;
  onOpenAdmission: () => void;
  onOpenPortal: (hintRole?: 'student' | 'staff') => void;
}

const GALLERY_CATEGORIES = [
  'All',
  'Science Laboratory',
  'Computer Laboratory',
  'School Buildings and Environment',
  'Administrative Block',
  'Classrooms and Learning Facilities',
  'School Activities and Events',
  'Other School Facilities',
];

export const PublicSite: React.FC<PublicSiteProps> = ({
  page,
  previousPage = null,
  data,
  onNavigate,
  onGoBack,
  onOpenAdmission,
  onOpenPortal,
}) => {
  const content = data?.content || {};
  const {
    school_profile = {
      name: 'Al-Ameen Comprehensive High School',
      location: 'Oyo',
      motto: 'Knowledge and Creativity',
      welcome_headline: '',
      welcome_message: '',
      hero_image_url: '/assets/aistudio/471571484_1145155980548330_6812021025783415484_n_ca1eb8ed.jpg',
      hero_image_caption: 'Al-Ameen Comprehensive High School Campus & Main Building',
    },
    about_content = { history: '', philosophy: '', mission: '', vision: '', values: [], academic_standards: '', discipline_policy: '', extracurricular: '' },
    management_profiles = [],
    facilities = [],
    contact_info = { address: 'Oyo', phone: '', email: '', whatsapp_number: '', facebook_url: '', map_query: '' },
  } = content;

  const [failedImageKeys, setFailedImageKeys] = useState<Record<string, boolean>>({});
  const markImageFailed = (key: string) =>
    setFailedImageKeys((prev) => (prev[key] ? prev : { ...prev, [key]: true }));

  const rawHeroUrl = normalizePublicImageUrl(school_profile?.hero_image_url);
  const heroImageUrl =
    rawHeroUrl && !failedImageKeys['hero'] ? rawHeroUrl : DEFAULT_HERO_IMAGE;

  const leadershipProfiles = normalizeManagementProfiles(management_profiles);
  const announcements = data?.announcements || [];
  const gallery = data?.gallery || [];
  const classes = data?.classes || [];
  const departments = data?.departments || [];
  const classSubjects = data?.classSubjects || [];
  const currentSession = data?.currentSession || null;
  const currentTerm = data?.currentTerm || null;

  const [galleryCategory, setGalleryCategory] = useState('All');
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [selectedClassId, setSelectedClassId] = useState<string>(classes[0]?.id || 'cls-jss1');
  const [selectedDeptId, setSelectedDeptId] = useState<string>(departments[0]?.id || 'dept-science');
  const [newsCategory, setNewsCategory] = useState('All');
  const [expandedNewsId, setExpandedNewsId] = useState<string | null>(null);
  const [activeStatement, setActiveStatement] = useState<'mission' | 'vision'>('mission');
  const [selectedLeader, setSelectedLeader] = useState<ManagementProfile | null>(null);

  // Contact page form
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactTopic, setContactTopic] = useState('General Enquiry');
  const [contactMsg, setContactMsg] = useState('');
  const [contactWebsite, setContactWebsite] = useState('');
  const [contactSubmitting, setContactSubmitting] = useState(false);
  const [contactSent, setContactSent] = useState(false);
  const [contactError, setContactError] = useState('');

  const lastTriggerRef = useRef<HTMLElement | null>(null);

  const featuredPool = gallery.filter((img) => Number(img.is_featured) === 1);
  const featuredPhotos = (featuredPool.length > 0 ? featuredPool : gallery).slice(0, 9);
  const filteredGallery =
    galleryCategory === 'All'
      ? gallery
      : gallery.filter((img) => img.category.toLowerCase() === galleryCategory.toLowerCase());
  const activeLightboxList = page === 'gallery' ? filteredGallery : featuredPhotos;

  // Keyboard controls for Gallery Lightbox
  useEffect(() => {
    if (lightboxIndex === null || activeLightboxList.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
        lastTriggerRef.current?.focus();
      }
      if (e.key === 'ArrowRight') {
        setLightboxIndex((prev) => (prev === null ? null : (prev + 1) % activeLightboxList.length));
      }
      if (e.key === 'ArrowLeft') {
        setLightboxIndex((prev) => (prev === null ? null : (prev - 1 + activeLightboxList.length) % activeLightboxList.length));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxIndex, activeLightboxList.length]);

  // Escape key handler for Leadership Profile Modal
  useEffect(() => {
    if (!selectedLeader) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedLeader(null);
        lastTriggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedLeader]);

  const closeLeaderModal = () => {
    setSelectedLeader(null);
    lastTriggerRef.current?.focus();
  };

  const closeLightbox = () => {
    setLightboxIndex(null);
    lastTriggerRef.current?.focus();
  };

  const openLightboxForItem = (item: GalleryImageItem, list: GalleryImageItem[]) => {
    if (typeof document !== 'undefined') {
      lastTriggerRef.current = document.activeElement as HTMLElement | null;
    }
    const idx = list.findIndex((x) => x.id === item.id);
    setLightboxIndex(idx >= 0 ? idx : 0);
  };

  const handleContactSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (contactSubmitting) return;
    setContactError('');
    setContactSubmitting(true);
    try {
      await apiRequest('/api/public/enquiries', {
        method: 'POST',
        body: JSON.stringify({
          parent_name: contactName.trim(),
          phone: contactPhone.trim(),
          class_of_interest: contactTopic,
          message: contactMsg.trim(),
          channel: 'web',
          website: contactWebsite,
        }),
      });
      setContactSent(true);
      setContactName('');
      setContactPhone('');
      setContactMsg('');
      setContactWebsite('');
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setContactSubmitting(false);
    }
  };

  const facebookUrl = contact_info.facebook_url || 'https://www.facebook.com/profile.php?id=61567707095355';
  const mapUrl = contact_info.map_url || 'https://maps.app.goo.gl/mL9on3KP9MDHkeBa6';
  const cleanWa = (contact_info.whatsapp_number || '').replace(/[^\d]/g, '');
  const schoolPhone = (contact_info.phone || '').trim() || DEFAULT_SCHOOL_PHONE;

  const scrollToPageTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const renderInternalPageHeaderNav = (currentLabel: string) => {
    const showContextualBack = Boolean(previousPage && previousPage !== 'home' && previousPage !== page && onGoBack);
    return (
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 transition-colors hover:border-emerald-800 hover:bg-emerald-50/60 hover:text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to Home</span>
          </button>
          {showContextualBack && previousPage && (
            <button
              type="button"
              onClick={onGoBack}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <span>Back to {PUBLIC_PAGE_LABELS[previousPage]}</span>
            </button>
          )}
        </div>

        <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-slate-500">
          <button
            type="button"
            onClick={() => onNavigate('home')}
            className="inline-flex items-center gap-1 rounded py-1 font-medium text-slate-600 transition-colors hover:text-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
          >
            <Home className="h-3.5 w-3.5" />
            <span>Home</span>
          </button>
          <span aria-hidden="true">/</span>
          <span className="font-medium text-slate-900" aria-current="page">
            {currentLabel}
          </span>
        </nav>
      </div>
    );
  };

  const renderInternalPageFooterNav = (nextPage?: { id: PublicPage; label: string }) => (
    <div className="mt-14 flex flex-wrap items-center justify-between gap-4 border-t border-slate-200 pt-8">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => onNavigate('home')}
          className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:border-emerald-800 hover:bg-emerald-50/60 hover:text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Home</span>
        </button>
        <button
          type="button"
          onClick={scrollToPageTop}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <ArrowUp className="h-3.5 w-3.5" />
          <span>Back to Top</span>
        </button>
      </div>

      {nextPage && (
        <button
          type="button"
          onClick={() => onNavigate(nextPage.id)}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <span>{nextPage.label}</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );

  const renderLightbox = (list: GalleryImageItem[]) => {
    if (lightboxIndex === null || !list[lightboxIndex]) return null;
    const item = list[lightboxIndex];
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Gallery full-size preview"
        onClick={closeLightbox}
      >
        <button
          type="button"
          onClick={closeLightbox}
          className="absolute top-4 right-4 z-10 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-slate-900/90 text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          aria-label="Close preview"
        >
          <X className="h-5 w-5" />
        </button>

        {list.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxIndex((lightboxIndex - 1 + list.length) % list.length);
            }}
            className="absolute left-3 z-10 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-slate-900/90 text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:left-6"
            aria-label="Previous image"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <div
          className="max-h-[90vh] w-full max-w-4xl overflow-hidden rounded-xl border border-slate-800 bg-slate-900"
          onClick={(e) => e.stopPropagation()}
        >
          {normalizePublicImageUrl(item?.image_url) && !failedImageKeys[`lightbox:${item.id}`] ? (
            <img
              src={normalizePublicImageUrl(item.image_url)}
              alt={item.title}
              className="max-h-[70vh] w-full bg-black object-contain"
              referrerPolicy="no-referrer"
              onError={() => markImageFailed(`lightbox:${item.id}`)}
            />
          ) : (
            <div className="flex h-64 items-center justify-center bg-black text-sm text-slate-400">
              Image unavailable
            </div>
          )}
          <div className="border-t border-slate-800 px-6 py-4 text-white">
            <div className="flex flex-wrap items-center gap-2 text-xs text-amber-400">
              <span>{item.category}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {lightboxIndex + 1} of {list.length}
              </span>
            </div>
            <h3 className="mt-1 font-serif text-lg font-semibold">{item.title}</h3>
            <p className="mt-1 text-sm text-slate-300">{item.description}</p>
          </div>
        </div>

        {list.length > 1 && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxIndex((lightboxIndex + 1) % list.length);
            }}
            className="absolute right-3 z-10 inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-slate-900/90 text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:right-6"
            aria-label="Next image"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>
    );
  };

  const missionText =
    (about_content.mission || '').trim() ||
    'To deliver accessible, high-standard secondary education that equips students with sound knowledge, moral integrity, and creative problem-solving skills.';
  const visionText =
    (about_content.vision || '').trim() ||
    'To stand as a trusted centre of secondary learning in Oyo State, producing disciplined, confident, and well-rounded graduates.';

  const renderMissionVisionPanel = () => (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3" role="tablist" aria-label="Mission and Vision">
        <button
          type="button"
          role="tab"
          aria-selected={activeStatement === 'mission'}
          aria-pressed={activeStatement === 'mission'}
          onClick={() => setActiveStatement('mission')}
          className={`rounded-lg border px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${
            activeStatement === 'mission'
              ? 'border-emerald-800 bg-emerald-800 text-white shadow-sm'
              : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-700 hover:text-emerald-900'
          }`}
        >
          Our Mission
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeStatement === 'vision'}
          aria-pressed={activeStatement === 'vision'}
          onClick={() => setActiveStatement('vision')}
          className={`rounded-lg border px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${
            activeStatement === 'vision'
              ? 'border-emerald-800 bg-emerald-800 text-white shadow-sm'
              : 'border-slate-300 bg-white text-slate-700 hover:border-emerald-700 hover:text-emerald-900'
          }`}
        >
          Our Vision
        </button>
      </div>

      <div
        role="tabpanel"
        aria-label={activeStatement === 'mission' ? 'Our Mission' : 'Our Vision'}
        className="rounded-xl border border-slate-200 bg-white p-6"
      >
        {activeStatement === 'mission' ? (
          <>
            <p className="text-xs font-semibold tracking-wider text-emerald-800 uppercase">Our Mission</p>
            <h3 className="mt-2 font-serif text-xl font-semibold text-slate-900">Academic & Moral Purpose</h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">{missionText}</p>
          </>
        ) : (
          <>
            <p className="text-xs font-semibold tracking-wider text-amber-700 uppercase">Our Vision</p>
            <h3 className="mt-2 font-serif text-xl font-semibold text-slate-900">Long-Term Aspiration</h3>
            <p className="mt-3 text-sm leading-relaxed text-slate-600">{visionText}</p>
          </>
        )}
      </div>
    </div>
  );

  const renderLeadershipGrid = (cardBgClass: string) => (
    <div className="mt-8 grid gap-6 md:grid-cols-3">
      {leadershipProfiles.map((leader) => {
        const imgKey = `leader:${leader.role}`;
        const photoUrl = normalizePublicImageUrl(leader.photo_url);
        const showPhoto = Boolean(photoUrl && !failedImageKeys[imgKey]);
        return (
          <button
            key={leader.role}
            type="button"
            onClick={(e) => {
              lastTriggerRef.current = e.currentTarget;
              setSelectedLeader(leader);
            }}
            className={`group flex flex-col overflow-hidden rounded-xl border border-slate-200 ${cardBgClass} cursor-pointer text-left transition-all hover:border-emerald-700 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800`}
          >
            <div className="aspect-[3/4] w-full shrink-0 overflow-hidden bg-slate-100">
              {showPhoto ? (
                <img
                  src={photoUrl}
                  alt={`${leader.role} — ${leader.name}`}
                  className="h-full w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]"
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => markImageFailed(imgKey)}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center bg-gradient-to-b from-slate-100 to-slate-200/70 px-6 text-center">
                  <SchoolCrest className="h-14 w-14 opacity-80" />
                  <span className="mt-3 text-xs font-medium text-slate-600">
                    Official {leader.role} Portrait Placeholder
                  </span>
                </div>
              )}
            </div>
            <div className="flex flex-1 flex-col p-5">
              <p className="text-xs font-semibold tracking-wider text-emerald-800 uppercase">{leader.role}</p>
              <h3 className="mt-1 font-serif text-lg font-semibold text-slate-900">{leader.name}</h3>
              <p className="text-xs text-slate-500">{leader.qualifications}</p>
              <p className="mt-3 flex-1 text-sm leading-relaxed text-slate-600">{leader.message}</p>
              <span className="mt-4 inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 group-hover:text-emerald-950">
                <span>View Profile</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );

  const renderLeaderModal = () => {
    if (!selectedLeader) return null;
    const imgKey = `leader-modal:${selectedLeader.role}`;
    const photoUrl = normalizePublicImageUrl(selectedLeader.photo_url);
    const showPhoto = Boolean(photoUrl && !failedImageKeys[imgKey]);
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-[2px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="leader-modal-title"
        onClick={closeLeaderModal}
      >
        <div
          className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
            <div>
              <p className="text-xs font-semibold tracking-wider text-emerald-800 uppercase">
                {selectedLeader.role}
              </p>
              <h2 id="leader-modal-title" className="font-serif text-xl font-semibold text-slate-900">
                {selectedLeader.name}
              </h2>
            </div>
            <button
              type="button"
              onClick={closeLeaderModal}
              className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              aria-label="Close leadership profile"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="overflow-y-auto">
            <div className="bg-slate-50 px-6 pt-5 pb-1">
              <div className="aspect-[3/4] mx-auto w-full max-w-[300px] overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
                {showPhoto ? (
                  <img
                    src={photoUrl}
                    alt={`${selectedLeader.role} — ${selectedLeader.name}`}
                    className="h-full w-full object-cover object-top"
                    referrerPolicy="no-referrer"
                    onError={() => markImageFailed(imgKey)}
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center bg-gradient-to-b from-slate-100 to-slate-200/70 px-6 text-center">
                    <SchoolCrest className="h-16 w-16 opacity-80" />
                    <span className="mt-3 text-xs font-medium text-slate-600">
                      Official {selectedLeader.role} Portrait Placeholder
                    </span>
                  </div>
                )}
              </div>
            </div>
            <div className="space-y-3 p-6">
              <p className="text-xs font-medium text-slate-500">{selectedLeader.qualifications}</p>
              <p className="text-sm leading-relaxed text-slate-700">{selectedLeader.message}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between border-t border-slate-200 bg-slate-50 px-6 py-3.5">
            <span className="text-xs text-slate-500">Press Esc or return below</span>
            <button
              type="button"
              onClick={closeLeaderModal}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Back to Administration</span>
            </button>
          </div>
        </div>
      </div>
    );
  };

  // --- ABOUT PAGE ---
  if (page === 'about') {
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        {renderInternalPageHeaderNav('About Us')}
        <div className="max-w-3xl border-b border-slate-200 pb-8">
          <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
            About the Institution · {school_profile.location}
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            {school_profile.name}
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            Motto: <strong className="text-slate-900">{school_profile.motto}</strong> — {about_content.history}
          </p>
        </div>

        <div className="mt-12 grid gap-10 lg:grid-cols-12">
          <div className="space-y-8 lg:col-span-7">
            <section className="space-y-3">
              <h2 className="font-serif text-2xl font-semibold text-slate-900">Educational Philosophy</h2>
              <p className="max-w-prose text-base leading-relaxed text-slate-700">{about_content.philosophy}</p>
            </section>

            {renderMissionVisionPanel()}

            <section className="space-y-3">
              <h2 className="font-serif text-2xl font-semibold text-slate-900">Academic Standards & Discipline</h2>
              <p className="max-w-prose text-base leading-relaxed text-slate-700">{about_content.academic_standards}</p>
              <p className="max-w-prose text-base leading-relaxed text-slate-700">{about_content.discipline_policy}</p>
            </section>

            <section className="space-y-3">
              <h2 className="font-serif text-2xl font-semibold text-slate-900">Extracurricular & Student Life</h2>
              <p className="max-w-prose text-base leading-relaxed text-slate-700">{about_content.extracurricular}</p>
            </section>
          </div>

          <aside className="space-y-6 lg:col-span-5">
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              {heroImageUrl ? (
                <img
                  src={heroImageUrl}
                  alt={school_profile.hero_image_caption || 'Al-Ameen Comprehensive High School building'}
                  className="aspect-[16/9] w-full object-cover"
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  onError={() => markImageFailed('hero')}
                />
              ) : null}
              {school_profile.hero_image_caption ? (
                <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-600">
                  {school_profile.hero_image_caption}
                </p>
              ) : null}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h3 className="font-serif text-lg font-semibold text-slate-900">Core School Values</h3>
              <ul className="mt-4 space-y-2.5">
                {(about_content.values || []).map((val) => (
                  <li key={val} className="flex items-center gap-2.5 text-sm text-slate-700">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-700" />
                    <span>{val}</span>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>

        <section className="mt-16 border-t border-slate-200 pt-12">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
                Meet Our Administration
              </p>
              <h2 className="mt-1 font-serif text-2xl font-semibold text-slate-900">School Management Profiles</h2>
              <p className="mt-1 text-sm text-slate-600">
                Leadership profiles managed through the School Administration portal. Select a card to view full details.
              </p>
            </div>
          </div>

          {renderLeadershipGrid('bg-white')}
        </section>
        {renderInternalPageFooterNav({ id: 'academics', label: 'Explore Academics' })}
        {renderLeaderModal()}
      </main>
    );
  }

  // --- ACADEMICS PAGE ---
  if (page === 'academics') {
    const selectedClass = classes.find((c) => c.id === selectedClassId) || classes[0];
    const isSenior = selectedClass?.level === 'Senior';
    const subjectsForSelection = classSubjects.filter((cs) => {
      if (cs.class_id !== selectedClass?.id) return false;
      if (isSenior) return cs.department_id === selectedDeptId;
      return cs.department_id === null;
    });

    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        {renderInternalPageHeaderNav('Academics')}
        <div className="max-w-3xl border-b border-slate-200 pb-8">
          <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
            Academic Structure · {currentSession ? `${currentSession.name} Session` : 'Secondary Curriculum'}
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            Classes, Departments & Subjects
          </h1>
          <p className="mt-3 text-base text-slate-600">
            Explore our six-year Junior and Senior Secondary structure. Subject combinations are dynamically managed by the School Administration.
          </p>
        </div>

        <div className="mt-10 grid gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <h2 className="font-serif text-xl font-semibold text-slate-900">Select Class</h2>
              <div className="mt-4 grid grid-cols-3 gap-2.5">
                {classes.map((cls) => (
                  <button
                    key={cls.id}
                    type="button"
                    onClick={() => setSelectedClassId(cls.id)}
                    className={`rounded-lg border px-3 py-3 text-left transition-colors ${
                      selectedClass?.id === cls.id
                        ? 'border-emerald-800 bg-emerald-800 text-white'
                        : 'border-slate-200 bg-slate-50 text-slate-800 hover:border-emerald-700'
                    }`}
                  >
                    <div className="text-sm font-semibold">{cls.name}</div>
                    <div
                      className={`mt-0.5 text-[11px] ${
                        selectedClass?.id === cls.id ? 'text-emerald-100' : 'text-slate-500'
                      }`}
                    >
                      {cls.level}
                    </div>
                  </button>
                ))}
              </div>
              <p className="mt-4 text-xs text-slate-500">
                Admission entry classes: <strong>JSS1, JSS2, SS1, SS2</strong>. JSS3 and SS3 are continuing examination classes.
              </p>
            </div>

            {isSenior && (
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <h2 className="font-serif text-xl font-semibold text-slate-900">Senior Secondary Departments</h2>
                <div className="mt-4 space-y-2.5">
                  {departments.map((dept) => (
                    <button
                      key={dept.id}
                      type="button"
                      onClick={() => setSelectedDeptId(dept.id)}
                      className={`w-full rounded-lg border p-4 text-left transition-colors ${
                        selectedDeptId === dept.id
                          ? 'border-emerald-800 bg-emerald-50/70'
                          : 'border-slate-200 bg-white hover:border-slate-300'
                      }`}
                    >
                      <div className="text-sm font-semibold text-slate-900">{dept.name} Department</div>
                      <p className="mt-1 text-xs leading-relaxed text-slate-600">{dept.description}</p>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="lg:col-span-7">
            <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
                <div>
                  <p className="text-xs font-medium text-emerald-800">
                    {selectedClass?.level} Secondary ·{' '}
                    {selectedClass?.accepts_admission ? 'Open for Admission Enquiry' : 'Non-Entry Examination Class'}
                  </p>
                  <h2 className="mt-1 font-serif text-2xl font-semibold text-slate-900">
                    {selectedClass?.name}
                    {isSenior
                      ? ` — ${departments.find((d) => d.id === selectedDeptId)?.name || 'Department'} Subjects`
                      : ' Subject Curriculum'}
                  </h2>
                </div>
                {selectedClass?.accepts_admission ? (
                  <button
                    type="button"
                    onClick={onOpenAdmission}
                    className="rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
                  >
                    Enquire for {selectedClass.name}
                  </button>
                ) : null}
              </div>

              {subjectsForSelection.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-500">
                  No subjects have been mapped to this class combination yet.
                </p>
              ) : (
                <div className="mt-6 grid gap-3 sm:grid-cols-2">
                  {subjectsForSelection.map((sub) => (
                    <div
                      key={sub.subject_id}
                      className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/60 px-4 py-3"
                    >
                      <span className="text-sm font-medium text-slate-900">{sub.subject_name}</span>
                      <span className="font-mono text-xs text-slate-500">{sub.code}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-8 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-600">
                <strong>Assessment Structure:</strong> Every subject is graded out of <span className="tabular-nums">100</span> marks comprising First Continuous Assessment (<span className="tabular-nums">15</span> marks), Second Continuous Assessment (<span className="tabular-nums">15</span> marks), and Term Examination (<span className="tabular-nums">70</span> marks).
              </div>
            </div>
          </div>
        </div>
        {renderInternalPageFooterNav({ id: 'contact', label: 'Contact & Admissions' })}
      </main>
    );
  }

  // --- GALLERY PAGE ---
  if (page === 'gallery') {
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        {renderInternalPageHeaderNav('Photo Gallery')}
        <div className="max-w-3xl border-b border-slate-200 pb-8">
          <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
            Campus & Activities Archive
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            School Photo Gallery
          </h1>
          <p className="mt-3 text-base text-slate-600">
            Authentic photographs of Al-Ameen Comprehensive High School science and computer laboratories, classrooms, administrative block, school compound, sports outings, and student celebrations.
          </p>
        </div>

        <div className="mt-8 flex flex-wrap gap-2" role="tablist" aria-label="Gallery Categories">
          {GALLERY_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                setGalleryCategory(cat);
                setLightboxIndex(null);
              }}
              className={`rounded-lg px-3.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                galleryCategory === cat
                  ? 'bg-emerald-800 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {filteredGallery.length === 0 ? (
          <div className="mt-10 rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
            <p className="text-sm font-medium text-slate-700">
              No photographs uploaded under “{galleryCategory}” yet.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              School administrators can upload photographs directly from the Admin Dashboard Gallery section.
            </p>
          </div>
        ) : (
          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {filteredGallery.map((img) => (
              <figure
                key={img.id}
                className="group overflow-hidden rounded-xl border border-slate-200 bg-white transition-shadow hover:shadow-md"
              >
                <button
                  type="button"
                  onClick={() => openLightboxForItem(img, filteredGallery)}
                  className="relative block w-full overflow-hidden bg-slate-100 text-left"
                >
                  {normalizePublicImageUrl(img.image_url) && !failedImageKeys[`gal:${img.id}`] ? (
                    <img
                      src={normalizePublicImageUrl(img.image_url)}
                      alt={img.title}
                      className={`aspect-[4/3] w-full transition-transform duration-300 group-hover:scale-[1.03] ${getCardImageFitClass(
                        img.image_url
                      )}`}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={() => markImageFailed(`gal:${img.id}`)}
                    />
                  ) : (
                    <div className="aspect-[4/3] w-full bg-slate-200 flex items-center justify-center text-xs text-slate-500">
                      Photo unavailable
                    </div>
                  )}
                  <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-md bg-slate-950/75 px-2.5 py-1 text-[11px] font-medium text-white opacity-90 transition-opacity group-hover:opacity-100">
                    <ZoomIn className="h-3.5 w-3.5" />
                    <span>Preview</span>
                  </span>
                </button>
                <figcaption className="p-4">
                  <div className="text-xs font-medium text-emerald-800">{img.category}</div>
                  <h2 className="mt-1 font-serif text-base font-semibold text-slate-900">{img.title}</h2>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{img.description}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        )}

        {renderInternalPageFooterNav({ id: 'news', label: 'News & Notices' })}
        {renderLightbox(filteredGallery)}
      </main>
    );
  }

  // --- NEWS & ANNOUNCEMENTS PAGE ---
  if (page === 'news') {
    const categories = ['All', 'Admissions', 'Academic', 'Events', 'General', 'Important Dates'];
    const filteredNews =
      newsCategory === 'All' ? announcements : announcements.filter((a) => a.category === newsCategory);

    return (
      <main className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        {renderInternalPageHeaderNav('News & Notices')}
        <div className="border-b border-slate-200 pb-8">
          <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
            Official Notices & Events
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            News & Announcements
          </h1>
          <p className="mt-3 text-base text-slate-600">
            Academic notices, admissions information, and school event updates published by the School Administration.
          </p>
        </div>

        <div className="mt-6 flex flex-wrap gap-2" role="tablist" aria-label="Announcement Categories">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setNewsCategory(cat)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
                newsCategory === cat
                  ? 'bg-emerald-800 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="mt-8 space-y-5">
          {filteredNews.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No announcements in this category at the moment.
            </div>
          ) : (
            filteredNews.map((item) => {
              const isOpen = expandedNewsId === item.id;
              return (
                <article key={item.id} className="rounded-xl border border-slate-200 bg-white p-6">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-emerald-800">{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <time className="tabular-nums">{item.publish_date}</time>
                  </div>
                  <h2 className="mt-2 font-serif text-xl font-semibold text-slate-900">{item.title}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600">{item.summary}</p>
                  {isOpen && (
                    <div className="mt-4 border-t border-slate-100 pt-4 text-sm leading-relaxed text-slate-700">
                      {item.body}
                    </div>
                  )}
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedNewsId(isOpen ? null : item.id)}
                    className="mt-4 inline-flex items-center gap-1 rounded py-1 text-xs font-semibold text-emerald-800 hover:text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
                  >
                    <span>{isOpen ? 'Show less' : 'Read full notice'}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </article>
              );
            })
          )}
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-4 rounded-xl border border-slate-200 bg-slate-900 p-6 text-white sm:flex-row sm:items-center">
          <div>
            <h3 className="font-serif text-lg font-semibold">Official Facebook Community Page</h3>
            <p className="mt-1 text-xs text-slate-300">
              Visit our official Facebook profile for school community posts and event updates.
            </p>
          </div>
          <a
            href={facebookUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <Facebook className="h-4 w-4" />
            <span>Visit Facebook Page</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        </div>
        {renderInternalPageFooterNav({ id: 'contact', label: 'Contact School' })}
      </main>
    );
  }

  // --- CONTACT PAGE ---
  if (page === 'contact') {
    const mapQuery = encodeURIComponent(contact_info.map_query || 'Agbogangan Area, Oyo, Oyo State, Nigeria');
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-12 lg:px-8">
        {renderInternalPageHeaderNav('Contact Us')}
        <div className="max-w-3xl border-b border-slate-200 pb-8">
          <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
            Contact & Campus Location
          </p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            Reach Al-Ameen Comprehensive High School
          </h1>
          <p className="mt-3 text-base text-slate-600">
            Visit us at Agbogangan Area, Oyo, or send an enquiry to the School Administration.
          </p>
        </div>

        <div className="mt-10 grid gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-5">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex items-start gap-3">
                <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-emerald-800" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Physical Address</h2>
                  <p className="mt-1 text-sm text-slate-600">{contact_info.address || school_profile.location}</p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Phone className="mt-0.5 h-5 w-5 shrink-0 text-emerald-800" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Official Telephone</h2>
                  <a href={`tel:${schoolPhone}`} className="mt-1 block text-sm font-medium text-emerald-800 hover:underline">
                    {schoolPhone}
                  </a>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <Mail className="mt-0.5 h-5 w-5 shrink-0 text-emerald-800" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">School Email</h2>
                  {contact_info.email ? (
                    <a href={`mailto:${contact_info.email}`} className="mt-1 block text-sm font-medium text-emerald-800 hover:underline">
                      {contact_info.email}
                    </a>
                  ) : (
                    <p className="mt-1 text-xs text-slate-500">
                      Enquiries sent via the Direct Enquiry form are routed privately to School Administration.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap gap-3 border-t border-slate-100 pt-4">
                <a
                  href={facebookUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Facebook className="h-4 w-4 text-blue-600" />
                  <span>Official Facebook</span>
                </a>
                <a
                  href={mapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <MapPin className="h-4 w-4 text-emerald-800" />
                  <span>Google Maps Directions</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-slate-500" />
                </a>
                {cleanWa ? (
                  <a
                    href={`https://wa.me/${cleanWa}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>WhatsApp Desk</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={onOpenAdmission}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-800 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-900"
                  >
                    <MessageCircle className="h-4 w-4" />
                    <span>Admission Enquiry</span>
                  </button>
                )}
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <iframe
                title="Al-Ameen Comprehensive High School Location Map"
                src={`https://maps.google.com/maps?q=${mapQuery}&t=&z=14&ie=UTF8&iwloc=&output=embed`}
                className="h-64 w-full border-0"
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="rounded-xl border border-slate-200 bg-white p-6 sm:p-8">
              <h2 className="font-serif text-2xl font-semibold text-slate-900">Send a Direct Enquiry</h2>
              <p className="mt-1 text-sm text-slate-600">
                Messages submitted here are delivered directly to the School Administration dashboard.
              </p>

              {contactSent ? (
                <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center">
                  <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700" />
                  <h3 className="mt-2 font-serif text-lg font-semibold text-emerald-950">Enquiry Submitted</h3>
                  <p className="mt-1 text-sm text-emerald-800">
                    Thank you for contacting Al-Ameen Comprehensive High School. Our administration team will follow up shortly.
                  </p>
                  <button
                    type="button"
                    onClick={() => setContactSent(false)}
                    className="mt-4 rounded-lg border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900"
                  >
                    Send Another Enquiry
                  </button>
                </div>
              ) : (
                <form onSubmit={handleContactSubmit} className="mt-6 space-y-4">
                  {contactError && (
                    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700">
                      {contactError}
                    </p>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="contact-name" className="mb-1 block text-xs font-semibold text-slate-700">
                        Full Name
                      </label>
                      <input
                        id="contact-name"
                        type="text"
                        required
                        value={contactName}
                        onChange={(e) => setContactName(e.target.value)}
                        placeholder="Parent / Guardian or Visitor Name"
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="contact-phone" className="mb-1 block text-xs font-semibold text-slate-700">
                        Phone Number
                      </label>
                      <input
                        id="contact-phone"
                        type="tel"
                        required
                        value={contactPhone}
                        onChange={(e) => setContactPhone(e.target.value)}
                        placeholder="e.g. 09150669306"
                        className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="contact-topic" className="mb-1 block text-xs font-semibold text-slate-700">
                      Subject / Class of Interest
                    </label>
                    <select
                      id="contact-topic"
                      value={contactTopic}
                      onChange={(e) => setContactTopic(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    >
                      <option value="General Enquiry">General School Enquiry</option>
                      <option value="JSS1 Admission">JSS1 Admission Enquiry</option>
                      <option value="JSS2 Admission">JSS2 Admission Enquiry</option>
                      <option value="SS1 Admission">SS1 Admission Enquiry</option>
                      <option value="SS2 Admission">SS2 Admission Enquiry</option>
                      <option value="Academics & Results">Academics & Result Portal</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="contact-message" className="mb-1 block text-xs font-semibold text-slate-700">
                      Message
                    </label>
                    <textarea
                      id="contact-message"
                      rows={5}
                      required
                      value={contactMsg}
                      onChange={(e) => setContactMsg(e.target.value)}
                      placeholder="Write your question or enquiry..."
                      className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 text-sm focus:border-emerald-800 focus:outline-none"
                    />
                  </div>
                  <input
                    type="text"
                    name="website"
                    tabIndex={-1}
                    autoComplete="off"
                    aria-hidden="true"
                    value={contactWebsite}
                    onChange={(e) => setContactWebsite(e.target.value)}
                    className="sr-only"
                  />
                  <button
                    type="submit"
                    disabled={contactSubmitting}
                    className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-emerald-800 px-6 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:opacity-60"
                  >
                    <Send className="h-4 w-4" />
                    <span>{contactSubmitting ? 'Sending Message...' : 'Send Message'}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
        {renderInternalPageFooterNav({ id: 'about', label: 'About Our School' })}
      </main>
    );
  }

  // --- HOME PAGE ---
  return (
    <main>
      {/* 1. HERO SECTION WITH ACTUAL SCHOOL BUILDING PHOTOGRAPH */}
      <section className="relative overflow-hidden border-b border-slate-200 bg-slate-950 text-white">
        <div className="mx-auto grid max-w-7xl items-stretch lg:grid-cols-12">
          <div className="flex flex-col justify-center px-4 py-14 sm:px-6 lg:col-span-6 lg:px-8 lg:py-20">
            <p className="text-xs font-semibold tracking-widest text-amber-400 uppercase">
              {school_profile.location}
            </p>
            <h1 className="mt-3 font-serif text-3xl leading-tight font-semibold tracking-tight text-white sm:text-5xl">
              {school_profile.name}
            </h1>
            <p className="mt-3 font-serif text-lg italic text-emerald-200">
              Motto: “{school_profile.motto}”
            </p>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-200">
              {school_profile.welcome_message}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onOpenAdmission}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-amber-500 px-5 py-3 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
              >
                <span>Apply for Admission</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => onOpenPortal('student')}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/25 bg-white/10 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <GraduationCap className="h-4 w-4" />
                <span>Student Portal</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenPortal('staff')}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-white/25 bg-transparent px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <Lock className="h-4 w-4" />
                <span>Staff Portal</span>
              </button>
            </div>
          </div>

          <div className="relative min-h-[280px] lg:col-span-6 lg:min-h-[480px]">
            {heroImageUrl ? (
              <img
                src={heroImageUrl}
                alt={school_profile.hero_image_caption || 'Al-Ameen Comprehensive High School Main Building and Compound'}
                className="h-full w-full object-cover"
                loading="eager"
                fetchPriority="high"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => markImageFailed('hero')}
              />
            ) : null}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/75 via-transparent to-transparent lg:bg-gradient-to-r lg:from-slate-950/60 lg:via-transparent" />
            {school_profile.hero_image_caption ? (
              <p className="absolute right-4 bottom-4 left-4 text-xs text-slate-100 drop-shadow">
                {school_profile.hero_image_caption}
              </p>
            ) : null}
          </div>
        </div>

        {/* Institutional Operational Strip */}
        <div className="border-t border-slate-800 bg-slate-900">
          <div className="mx-auto grid max-w-7xl divide-y divide-slate-800 px-4 text-xs sm:grid-cols-2 sm:divide-x sm:divide-y-0 sm:px-6 lg:grid-cols-4 lg:px-8">
            <div className="flex items-center gap-3 py-3.5 sm:pr-4">
              <Calendar className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Active Session:{' '}
                <strong className="text-white">
                  {currentSession?.name || '2026/2027'}
                  {currentTerm?.name ? ` · ${currentTerm.name}` : ' Session'}
                </strong>
              </span>
            </div>
            <div className="flex items-center gap-3 py-3.5 sm:px-4">
              <BookOpen className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Levels: <strong className="text-white">Junior (JSS1–JSS3) & Senior (SS1–SS3)</strong>
              </span>
            </div>
            <div className="flex items-center gap-3 py-3.5 sm:px-4">
              <UserCheck className="h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Admissions Open: <strong className="text-white">JSS1, JSS2, SS1, SS2</strong>
              </span>
            </div>
            <div className="flex items-center gap-3 py-3.5 sm:pl-4">
              <Facebook className="h-4 w-4 shrink-0 text-blue-400" />
              <a
                href={facebookUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-white underline-offset-4 hover:underline"
              >
                Official Facebook Page →
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 2. ABOUT & MISSION / VISION */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid items-start gap-10 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
              About Our School
            </p>
            <h2 className="mt-2 font-serif text-3xl font-semibold text-slate-900">
              Disciplined Learning Grounded in Knowledge and Creativity
            </h2>
            <p className="mt-4 max-w-prose text-base leading-relaxed text-slate-600">
              {about_content.history}
            </p>
            <p className="mt-3 max-w-prose text-base leading-relaxed text-slate-600">
              {about_content.philosophy}
            </p>
            <button
              type="button"
              onClick={() => onNavigate('about')}
              className="mt-6 inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <span>Read Full School Profile</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>

          <div className="lg:col-span-6">{renderMissionVisionPanel()}</div>
        </div>
      </section>

      {/* 3. MEET OUR ADMINISTRATION (Proprietor, Principal, Vice Principal) */}
      <section className="border-y border-slate-200 bg-white py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
                Meet Our Administration
              </p>
              <h2 className="mt-2 font-serif text-3xl font-semibold text-slate-900">
                Proprietor, Principal & Vice Principal
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => onNavigate('about')}
                className="inline-flex items-center gap-1.5 rounded text-sm font-semibold text-emerald-800 hover:text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <span>Meet School Management</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={scrollToPageTop}
                className="inline-flex items-center gap-1 rounded text-xs font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>Top</span>
              </button>
            </div>
          </div>

          {renderLeadershipGrid('bg-[#FBFBF9]')}
        </div>
      </section>

      {/* 4. ACADEMIC DEPARTMENTS & SCHOOL FACILITIES (REAL PHOTOGRAPHS) */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
          <div>
            <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
              Learning Environment & Departments
            </p>
            <h2 className="mt-2 font-serif text-3xl font-semibold text-slate-900">
              Academic Pathways & School Facilities
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => onNavigate('academics')}
              className="inline-flex items-center gap-1.5 rounded text-sm font-semibold text-emerald-800 hover:text-emerald-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <span>Explore Classes & Subjects</span>
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={scrollToPageTop}
              className="inline-flex items-center gap-1 rounded text-xs font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            >
              <ArrowUp className="h-3.5 w-3.5" />
              <span>Top</span>
            </button>
          </div>
        </div>

        {/* Senior Departments */}
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {departments.map((dept) => (
            <div key={dept.id} className="rounded-xl border border-slate-200 bg-white p-6">
              <p className="text-xs font-semibold tracking-wider text-amber-700 uppercase">Senior Secondary</p>
              <h3 className="mt-1 font-serif text-xl font-semibold text-slate-900">{dept.name} Department</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{dept.description}</p>
              <button
                type="button"
                onClick={() => {
                  setSelectedClassId('cls-ss1');
                  setSelectedDeptId(dept.id);
                  onNavigate('academics');
                }}
                className="mt-4 inline-flex items-center gap-1 rounded text-xs font-semibold text-emerald-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <span>View {dept.name} Subjects</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {/* Facilities using actual Administrative Block, Building, ICT, and CBT photos */}
        <div className="mt-10 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {facilities.map((fac) => (
            <article key={fac.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100">
                {normalizePublicImageUrl(fac.image_url) && !failedImageKeys[`fac:${fac.id}`] ? (
                  <img
                    src={normalizePublicImageUrl(fac.image_url)}
                    alt={`${fac.title} — ${fac.category}`}
                    className={`h-full w-full ${getCardImageFitClass(fac.image_url)}`}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() => markImageFailed(`fac:${fac.id}`)}
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center bg-slate-100 px-5 text-center">
                    <ShieldCheck className="h-9 w-9 text-emerald-800/50" />
                    <span className="mt-2 text-xs font-medium text-slate-600">
                      Official {fac.title} Photo Pending Admin Upload
                    </span>
                  </div>
                )}
              </div>
              <div className="p-5">
                <p className="text-xs font-medium text-emerald-800">{fac.category}</p>
                <h3 className="mt-1 font-serif text-base font-semibold text-slate-900">{fac.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-slate-600">{fac.description}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* 5. GALLERY PREVIEW & RECENT ACTIVITIES */}
      <section className="border-y border-slate-200 bg-white py-16">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
                Campus Life & Student Events
              </p>
              <h2 className="mt-2 font-serif text-3xl font-semibold text-slate-900">
                Recent Activities & Gallery Preview
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('gallery')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <span>Open Full Gallery</span>
                <ArrowRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={scrollToPageTop}
                className="inline-flex items-center gap-1 rounded text-xs font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <ArrowUp className="h-3.5 w-3.5" />
                <span>Top</span>
              </button>
            </div>
          </div>

          <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {featuredPhotos.map((img) => (
              <figure key={img.id} className="group overflow-hidden rounded-xl border border-slate-200 bg-[#FBFBF9]">
                <button
                  type="button"
                  onClick={() => openLightboxForItem(img, featuredPhotos)}
                  className="relative block w-full overflow-hidden bg-slate-100 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
                >
                  {normalizePublicImageUrl(img.image_url) && !failedImageKeys[`gal-home:${img.id}`] ? (
                    <>
                      <img
                        src={normalizePublicImageUrl(img.image_url)}
                        alt={img.title}
                        className={`aspect-[4/3] w-full transition-transform duration-300 group-hover:scale-[1.03] ${getCardImageFitClass(
                          img.image_url
                        )}`}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        onError={() => markImageFailed(`gal-home:${img.id}`)}
                      />
                      <span className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-md bg-slate-950/75 px-2.5 py-1 text-[11px] font-medium text-white opacity-90 transition-opacity group-hover:opacity-100">
                        <ZoomIn className="h-3.5 w-3.5" />
                        <span>Preview</span>
                      </span>
                    </>
                  ) : (
                    <div className="aspect-[4/3] w-full bg-slate-200 flex items-center justify-center text-xs text-slate-500">
                      Photo unavailable
                    </div>
                  )}
                </button>
                <figcaption className="p-4">
                  <div className="text-xs font-medium text-emerald-800">{img.category}</div>
                  <h3 className="mt-1 font-serif text-base font-semibold text-slate-900">{img.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">{img.description}</p>
                </figcaption>
              </figure>
            ))}
          </div>
        </div>
        {renderLightbox(featuredPhotos)}
      </section>

      {/* 6. LATEST ANNOUNCEMENTS & FACEBOOK CONNECTION */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid gap-8 lg:grid-cols-12">
          <div className="lg:col-span-8">
            <div className="flex items-end justify-between gap-4">
              <div>
                <p className="text-xs font-semibold tracking-widest text-emerald-800 uppercase">
                  Official Bulletins
                </p>
                <h2 className="mt-2 font-serif text-3xl font-semibold text-slate-900">
                  Latest Announcements
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onNavigate('news')}
                  className="inline-flex items-center gap-1 rounded text-sm font-semibold text-emerald-800 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
                >
                  <span>All Notices</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={scrollToPageTop}
                  className="inline-flex items-center gap-1 rounded text-xs font-medium text-slate-500 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                  <span>Top</span>
                </button>
              </div>
            </div>

            <div className="mt-6 space-y-4">
              {announcements.slice(0, 3).map((ann) => (
                <article key={ann.id} className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-emerald-800">{ann.category}</span>
                    <span aria-hidden="true">·</span>
                    <time className="tabular-nums">{ann.publish_date}</time>
                  </div>
                  <h3 className="mt-1.5 font-serif text-lg font-semibold text-slate-900">{ann.title}</h3>
                  <p className="mt-1.5 text-sm text-slate-600">{ann.summary}</p>
                </article>
              ))}
            </div>
          </div>

          <aside className="space-y-6 lg:col-span-4">
            <div className="rounded-xl border border-slate-200 bg-slate-900 p-6 text-white">
              <div className="flex items-center gap-2.5 text-blue-400">
                <Facebook className="h-5 w-5" />
                <span className="text-xs font-semibold tracking-wider uppercase">Official Facebook Page</span>
              </div>
              <h3 className="mt-3 font-serif text-xl font-semibold">
                Follow Al-Ameen Comprehensive High School
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">
                Stay updated with school events, community celebrations, and public notices posted on our official Facebook profile.
              </p>
              <a
                href={facebookUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
              >
                <span>Open Facebook Profile</span>
                <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center gap-2 text-emerald-800">
                <Users className="h-4 w-4" />
                <span className="text-xs font-semibold tracking-wider uppercase">Admissions Desk</span>
              </div>
              <h3 className="mt-2 font-serif text-lg font-semibold text-slate-900">
                Enrol Into JSS1, JSS2, SS1 or SS2
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-600">
                Reach the School Administration directly to request admission requirements and available class spaces.
              </p>
              <button
                type="button"
                onClick={onOpenAdmission}
                className="mt-4 w-full rounded-lg bg-emerald-800 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900"
              >
                Apply for Admission
              </button>
            </div>
          </aside>
        </div>
      </section>
      {renderLeaderModal()}
    </main>
  );
};
