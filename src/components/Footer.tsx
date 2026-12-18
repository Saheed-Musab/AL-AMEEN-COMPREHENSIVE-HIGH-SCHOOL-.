import React from 'react';
import { Facebook, Mail, MapPin, Phone, ArrowUpRight } from 'lucide-react';
import { SchoolCrest } from './SchoolCrest';
import type { ContactInfo, SchoolProfileContent } from '../types/school';
import type { PublicPage } from './Navbar';

interface FooterProps {
  schoolProfile: SchoolProfileContent;
  contactInfo: ContactInfo;
  onNavigate: (page: PublicPage) => void;
  onOpenAdmission: () => void;
  onOpenPortal: () => void;
}

export const Footer: React.FC<FooterProps> = ({
  schoolProfile,
  contactInfo,
  onNavigate,
  onOpenAdmission,
  onOpenPortal,
}) => {
  const facebookUrl = contactInfo.facebook_url || 'https://www.facebook.com/profile.php?id=61567707095355';
  const mapUrl = contactInfo.map_url || 'https://maps.app.goo.gl/mL9on3KP9MDHkeBa6';
  const schoolPhone = (contactInfo.phone || '').trim() || '09150669306';

  const go = (page: PublicPage) => {
    onNavigate(page);
  };

  return (
    <footer className="border-t border-slate-200 bg-slate-950 text-slate-300">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid gap-10 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => go('home')}
              aria-label={`${schoolProfile.name} — Return to Homepage`}
              className="flex items-center gap-3 rounded-lg text-left transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
            >
              <SchoolCrest className="h-11 w-11 shrink-0" />
              <div>
                <p className="font-serif text-base font-semibold text-white">
                  {schoolProfile.name}
                </p>
                <p className="text-xs text-amber-400">
                  Motto: {schoolProfile.motto}
                </p>
              </div>
            </button>
            <p className="text-sm leading-relaxed text-slate-400">
              Junior and Senior Secondary education committed to academic rigour, moral discipline, and creative growth in Oyo State.
            </p>
            <a
              href={facebookUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:border-slate-500 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
            >
              <Facebook className="h-4 w-4 text-blue-400" />
              <span>Official Facebook Page</span>
              <ArrowUpRight className="h-3.5 w-3.5 text-slate-400" />
            </a>
          </div>

          <div>
            <h3 className="text-xs font-semibold tracking-wider text-white uppercase">
              School Navigation
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <button
                  type="button"
                  onClick={() => go('home')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Home
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => go('about')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  About Us & Leadership
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => go('academics')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Academics & Departments
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => go('gallery')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  School Photo Gallery
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => go('news')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  News & Announcements
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={() => go('contact')}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Contact & Campus Map
                </button>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold tracking-wider text-white uppercase">
              Portals & Admissions
            </h3>
            <ul className="mt-4 space-y-2.5 text-sm">
              <li>
                <button
                  type="button"
                  onClick={onOpenAdmission}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Apply for Admission (JSS1, JSS2, SS1, SS2)
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={onOpenPortal}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Student & Parent Portal
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={onOpenPortal}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Staff & Teacher Portal
                </button>
              </li>
              <li>
                <button
                  type="button"
                  onClick={onOpenPortal}
                  className="rounded py-0.5 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  Principal & Admin Portal
                </button>
              </li>
            </ul>
          </div>

          <div>
            <h3 className="text-xs font-semibold tracking-wider text-white uppercase">
              Contact Information
            </h3>
            <ul className="mt-4 space-y-3 text-sm">
              <li className="flex items-start gap-2.5">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>{contactInfo.address || schoolProfile.location}</span>
              </li>
              <li className="flex items-center gap-2.5">
                <Phone className="h-4 w-4 shrink-0 text-amber-400" />
                <a
                  href={`tel:${schoolPhone}`}
                  className="rounded transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  {schoolPhone}
                </a>
              </li>
              {contactInfo.email && (
                <li className="flex items-center gap-2.5">
                  <Mail className="h-4 w-4 shrink-0 text-amber-400" />
                  <a
                    href={`mailto:${contactInfo.email}`}
                    className="rounded transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                  >
                    {contactInfo.email}
                  </a>
                </li>
              )}
              <li className="flex flex-wrap items-center gap-3 pt-1">
                <a
                  href={mapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded text-xs font-medium text-amber-400 transition-colors hover:text-amber-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400"
                >
                  <span>Open Google Maps</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </a>
                <button
                  type="button"
                  onClick={() => go('contact')}
                  className="rounded text-xs font-medium text-emerald-400 transition-colors hover:text-emerald-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  Send Enquiry →
                </button>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col items-start justify-between gap-4 border-t border-slate-800 pt-8 text-xs text-slate-400 sm:flex-row sm:items-center">
          <p>
            © {new Date().getFullYear()} {schoolProfile.name}. All rights reserved.
          </p>
          <p>Agbogangan Area, Oyo, Oyo State, Nigeria</p>
        </div>
      </div>
    </footer>
  );
};
