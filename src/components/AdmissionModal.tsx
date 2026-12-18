import React, { useEffect, useState } from 'react';
import { X, MessageCircle, CheckCircle2, Send } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface AdmissionModalProps {
  isOpen: boolean;
  onClose: () => void;
  whatsappNumber: string;
}

const ENTRY_CLASSES = ['JSS1', 'JSS2', 'SS1', 'SS2'];

export const AdmissionModal: React.FC<AdmissionModalProps> = ({
  isOpen,
  onClose,
  whatsappNumber,
}) => {
  const [selectedClass, setSelectedClass] = useState('JSS1');
  const [parentName, setParentName] = useState('');
  const [phone, setPhone] = useState('');
  const [websiteHoneypot, setWebsiteHoneypot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const cleanWaDigits = (whatsappNumber || '').replace(/[^\d]/g, '');
  const prefilledMessage = `Good day, Al-Ameen Comprehensive High School.\n\nI am interested in enrolling my child/ward into your school.\n\nKindly provide me with the admission requirements, available spaces and other relevant information.\n\nClass of interest: ${selectedClass}\n\nThank you.`;

  const whatsappHref = cleanWaDigits
    ? `https://wa.me/${cleanWaDigits}?text=${encodeURIComponent(prefilledMessage)}`
    : '';

  const handleLogEnquiry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      await apiRequest('/api/public/enquiries', {
        method: 'POST',
        body: JSON.stringify({
          parent_name: parentName.trim(),
          phone: phone.trim(),
          class_of_interest: selectedClass,
          message: prefilledMessage,
          channel: cleanWaDigits ? 'whatsapp' : 'web',
          website: websiteHoneypot,
        }),
      });
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit enquiry.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="admission-modal-title"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="admission-modal-title" className="font-serif text-xl font-semibold text-slate-900">
              Admission Enquiry
            </h2>
            <p className="text-xs text-slate-500">
              Al-Ameen Comprehensive High School · Agbogangan Area, Oyo
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
            aria-label="Close admission modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-6">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3.5 text-sm text-emerald-950">
            Admissions are open for <strong>JSS1, JSS2, SS1, and SS2</strong>. Note that JSS3 and SS3 are non-entry examination classes.
          </div>

          <div>
            <p className="mb-2 block text-xs font-semibold tracking-wide text-slate-700 uppercase">
              Select Class of Interest
            </p>
            <div className="grid grid-cols-4 gap-2">
              {ENTRY_CLASSES.map((cls) => (
                <button
                  key={cls}
                  type="button"
                  aria-pressed={selectedClass === cls}
                  onClick={() => setSelectedClass(cls)}
                  className={`min-h-[44px] rounded-lg border py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 ${
                    selectedClass === cls
                      ? 'border-emerald-800 bg-emerald-800 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-700 hover:text-emerald-900'
                  }`}
                >
                  {cls}
                </button>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1.5 block text-xs font-semibold tracking-wide text-slate-700 uppercase">
              Prepared Enquiry Message
            </p>
            <pre className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-700">
              {prefilledMessage}
            </pre>
          </div>

          {whatsappHref ? (
            <div className="space-y-3 border-t border-slate-200 pt-4">
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  // Record enquiry quietly if name was entered
                  if (parentName.trim()) {
                    apiRequest('/api/public/enquiries', {
                      method: 'POST',
                      body: JSON.stringify({
                        parent_name: parentName.trim(),
                        phone: phone.trim(),
                        class_of_interest: selectedClass,
                        message: prefilledMessage,
                        channel: 'whatsapp',
                        website: websiteHoneypot,
                      }),
                    }).catch(() => {});
                  }
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                <MessageCircle className="h-4 w-4" />
                <span>Open Official WhatsApp Admission Desk</span>
              </a>
              <p className="text-center text-xs text-slate-500">
                Opens WhatsApp directly with your selected class ({selectedClass}) pre-filled.
              </p>
            </div>
          ) : submitted ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-center">
              <CheckCircle2 className="mx-auto mb-2 h-7 w-7 text-emerald-700" />
              <p className="text-sm font-semibold text-emerald-950">Enquiry Received</p>
              <p className="mt-1 text-xs text-emerald-800">
                Thank you. Your admission enquiry for {selectedClass} has been logged for the School Administration.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="mt-4 inline-flex items-center justify-center rounded-lg border border-emerald-300 bg-white px-4 py-2 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
              >
                Done & Return
              </button>
            </div>
          ) : (
            <form onSubmit={handleLogEnquiry} className="space-y-3 border-t border-slate-200 pt-4">
              <p className="text-xs text-slate-600">
                Submit your contact details below to log your admission enquiry directly with the School Administration:
              </p>
              {error && (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
                  {error}
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="admission-parent-name" className="mb-1 block text-xs font-medium text-slate-700">
                    Parent / Guardian Full Name
                  </label>
                  <input
                    id="admission-parent-name"
                    type="text"
                    required
                    placeholder="Full Name"
                    value={parentName}
                    onChange={(e) => setParentName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-800 focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="admission-parent-phone" className="mb-1 block text-xs font-medium text-slate-700">
                    Phone / WhatsApp Number
                  </label>
                  <input
                    id="admission-parent-phone"
                    type="tel"
                    required
                    placeholder="e.g. 09150669306"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-800 focus:outline-none"
                  />
                </div>
              </div>
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                value={websiteHoneypot}
                onChange={(e) => setWebsiteHoneypot(e.target.value)}
                className="sr-only"
              />
              <button
                type="submit"
                disabled={submitting}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800 disabled:opacity-60"
              >
                <Send className="h-4 w-4" />
                <span>{submitting ? 'Submitting...' : `Submit Admission Enquiry (${selectedClass})`}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
