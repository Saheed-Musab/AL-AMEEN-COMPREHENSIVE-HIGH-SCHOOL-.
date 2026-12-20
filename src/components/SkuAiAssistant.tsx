import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Send,
  X,
  RotateCcw,
  Copy,
  Check,
  ExternalLink,
  ChevronRight,
  BookOpen,
  MapPin,
  GraduationCap,
  FileText,
  Phone,
  Lock,
  Sparkles
} from 'lucide-react';
import { SchoolCrest } from './SchoolCrest';
import type { PublicPage } from './Navbar';

export interface Message {
  id: string;
  role: 'user' | 'model';
  text: string;
  time: string;
}

interface SkuAiAssistantProps {
  onNavigate?: (page: PublicPage) => void;
  onOpenAdmission?: () => void;
  onOpenPortal?: (hintRole?: 'student' | 'staff') => void;
}

const QUICK_PROMPTS = [
  { label: 'Admission Process', icon: FileText, query: 'How do I apply for admission at Al-Ameen?' },
  { label: 'Available Classes', icon: GraduationCap, query: 'Which classes are currently open for admission?' },
  { label: 'School Fees', icon: BookOpen, query: 'What is the school fees structure?' },
  { label: 'Student Portal', icon: Lock, query: 'How can I access the student portal and view results?' },
  { label: 'School Location', icon: MapPin, query: 'Where is Al-Ameen Comprehensive High School located?' },
  { label: 'Contact School', icon: Phone, query: 'What are the official school contact numbers and address?' }
];

const INITIAL_MESSAGE: Message = {
  id: 'welcome',
  role: 'model',
  text: "Hello! I'm **SKU AI**, the official digital assistant for **Al-Ameen Comprehensive High School**, Agbogangan Area, Oyo.\n\nI can assist you with:\n• **Admissions & Requirements** (JSS1, JSS2, SS1, SS2)\n• **Academics & Curriculum** (Junior & Senior Science, Commercial, Arts)\n• **Student & Parent Portals** (Results, Attendance & Fee Invoices)\n• **School Details** (Location, Facilities, Motto & Leadership)\n\nHow can I help you today?",
  time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
};

export function SkuAiAssistant({ onNavigate, onOpenAdmission, onOpenPortal }: SkuAiAssistantProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(() => {
    try {
      const saved = sessionStorage.getItem('al_ameen_sku_ai_history');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore
    }
    return [INITIAL_MESSAGE];
  });
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Save conversation state within the browser session
  useEffect(() => {
    try {
      sessionStorage.setItem('al_ameen_sku_ai_history', JSON.stringify(messages));
    } catch {
      // ignore
    }
  }, [messages]);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      inputRef.current?.focus();
    }
  }, [isOpen, messages]);

  const createMsgId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);

  const handleClearChat = () => {
    setMessages([INITIAL_MESSAGE]);
    try {
      sessionStorage.removeItem('al_ameen_sku_ai_history');
    } catch {
      // ignore
    }
  };

  const handleCopy = (id: string, text: string) => {
    try {
      navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore
    }
  };

  const handleLinkClick = (url: string) => {
    const clean = url.trim().toLowerCase();
    if (clean.includes('contact') || clean.includes('admission') || clean === '#admission') {
      if (onOpenAdmission) {
        onOpenAdmission();
        return;
      }
      if (onNavigate) {
        onNavigate('contact');
        return;
      }
    }
    if (clean.includes('portal') || clean === '#portal') {
      if (onOpenPortal) {
        onOpenPortal();
        return;
      }
    }
    if (clean === '/about' || clean === '#about') {
      onNavigate?.('about');
      return;
    }
    if (clean === '/academics' || clean === '#academics') {
      onNavigate?.('academics');
      return;
    }
    if (clean === '/gallery' || clean === '#gallery') {
      onNavigate?.('gallery');
      return;
    }
    if (clean === '/news' || clean === '#news') {
      onNavigate?.('news');
      return;
    }
    if (clean.startsWith('http')) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
  };

  const handleSend = async (textToSend?: string) => {
    const text = textToSend || input;
    if (!text.trim() || loading) return;

    const userMsgText = text.trim();
    const userMsg: Message = {
      id: createMsgId(),
      role: 'user',
      text: userMsgText,
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInput('');
    setLoading(true);

    try {
      const history = messages.slice(-8).map((m) => ({ role: m.role, text: m.text }));
      const res = await fetch('/api/sku-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: userMsgText, history })
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to process question.');
      }

      const botMsg: Message = {
        id: createMsgId(),
        role: 'model',
        text: data.reply || "I am unable to answer right now. Please contact the front office at 09150669306.",
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch {
      const errorMsg: Message = {
        id: createMsgId(),
        role: 'model',
        text: "I am having temporary difficulty connecting. For urgent assistance, please contact the Al-Ameen front office directly at **09150669306** or visit our Administrative Block in Agbogangan Area, Oyo.",
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setLoading(false);
    }
  };

  // Safe formatting for bot responses with bold, headers, bullet points, and interactive action buttons
  const renderMessageContent = (text: string) => {
    const lines = text.split('\n');
    return (
      <div className="space-y-1.5 text-[13px] leading-relaxed text-slate-800">
        {lines.map((line, idx) => {
          const trimmed = line.trim();
          if (!trimmed) {
            return <div key={idx} className="h-1" />;
          }

          // Headers: ### Title or **Title**
          if (trimmed.startsWith('### ')) {
            return (
              <h4 key={idx} className="pt-1 font-serif text-[14px] font-bold text-emerald-950">
                {trimmed.replace('### ', '')}
              </h4>
            );
          }

          // Parse markdown links [Label](url)
          const linkRegex = /\[([^\]]+)\]\(([^)]+)\)/g;
          const hasLinks = linkRegex.test(trimmed);

          if (hasLinks) {
            const parts: React.ReactNode[] = [];
            let lastIndex = 0;
            const matches = Array.from(trimmed.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g));

            matches.forEach((m, mIdx) => {
              const start = m.index ?? 0;
              if (start > lastIndex) {
                parts.push(trimmed.substring(lastIndex, start));
              }
              const label = m[1];
              const target = m[2];

              // Render as attractive inline action pill
              parts.push(
                <button
                  key={`link-${idx}-${mIdx}`}
                  type="button"
                  onClick={() => handleLinkClick(target)}
                  className="mx-1 inline-flex items-center gap-1 rounded-md bg-emerald-100/80 px-2 py-0.5 text-xs font-semibold text-emerald-900 transition-colors hover:bg-emerald-200 focus:outline-none"
                >
                  <span>{label}</span>
                  {target.startsWith('http') ? (
                    <ExternalLink className="h-3 w-3 opacity-70" />
                  ) : (
                    <ChevronRight className="h-3 w-3 opacity-70" />
                  )}
                </button>
              );
              lastIndex = start + m[0].length;
            });

            if (lastIndex < trimmed.length) {
              parts.push(trimmed.substring(lastIndex));
            }

            return (
              <p key={idx} className="leading-relaxed">
                {parts}
              </p>
            );
          }

          // List item
          if (trimmed.startsWith('• ') || trimmed.startsWith('- ') || /^\d+\.\s/.test(trimmed)) {
            // parse bold **words**
            const boldParsed = trimmed.split(/(\*\*[^*]+\*\*)/g).map((chunk, cIdx) => {
              if (chunk.startsWith('**') && chunk.endsWith('**')) {
                return (
                  <strong key={cIdx} className="font-semibold text-slate-900">
                    {chunk.slice(2, -2)}
                  </strong>
                );
              }
              return chunk;
            });

            return (
              <div key={idx} className="flex items-start gap-1.5 pl-1">
                <span className="text-emerald-700 select-none">•</span>
                <span className="flex-1">{boldParsed}</span>
              </div>
            );
          }

          // Regular paragraph with bold support
          const boldParsed = trimmed.split(/(\*\*[^*]+\*\*)/g).map((chunk, cIdx) => {
            if (chunk.startsWith('**') && chunk.endsWith('**')) {
              return (
                <strong key={cIdx} className="font-semibold text-slate-900">
                  {chunk.slice(2, -2)}
                </strong>
              );
            }
            return chunk;
          });

          return (
            <p key={idx} className="leading-relaxed">
              {boldParsed}
            </p>
          );
        })}
      </div>
    );
  };

  return (
    <div className="fixed bottom-5 right-5 z-50 font-sans">
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Open SKU AI School Assistant"
          className="group relative flex items-center gap-3 rounded-full bg-emerald-900 px-5 py-3.5 text-white shadow-2xl transition-all duration-300 hover:bg-emerald-950 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <span className="absolute -top-1 -right-1 flex h-3.5 w-3.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75"></span>
            <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-amber-500 border-2 border-emerald-900"></span>
          </span>
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-800 text-amber-400 border border-amber-400/30">
            <Bot className="h-5 w-5" />
          </div>
          <div className="text-left">
            <div className="flex items-center gap-1.5">
              <p className="text-xs font-bold tracking-wider text-amber-300 uppercase">SKU AI</p>
              <span className="inline-flex items-center rounded-full bg-emerald-800 px-1.5 py-0.2 text-[9px] font-medium text-emerald-200">
                School Assistant
              </span>
            </div>
            <p className="text-xs font-medium text-slate-200">Ask about admission, portal, fees...</p>
          </div>
        </button>
      )}

      {isOpen && (
        <div className="flex h-[560px] w-[94vw] max-w-[420px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl transition-all sm:w-[410px]">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-emerald-800 bg-emerald-900 px-4 py-3 text-white">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-800 text-amber-400 border border-amber-500/40 shadow-sm">
                <SchoolCrest className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-serif text-base font-bold text-white">SKU AI</h3>
                  <span className="inline-flex items-center rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                    Al-Ameen Assistant
                  </span>
                </div>
                <p className="text-[11px] text-emerald-200">Knowledge and Creativity · Oyo, Nigeria</p>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleClearChat}
                title="Start new conversation"
                aria-label="Start new conversation"
                className="rounded-lg p-1.5 text-emerald-200 transition-colors hover:bg-emerald-800 hover:text-white"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                title="Close assistant"
                aria-label="Close assistant"
                className="rounded-lg p-1.5 text-emerald-200 transition-colors hover:bg-emerald-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Messages Body */}
          <div className="flex-1 overflow-y-auto bg-slate-50/70 p-4 space-y-3.5">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`group flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`relative max-w-[88%] rounded-2xl px-4 py-3 shadow-xs ${
                    msg.role === 'user'
                      ? 'rounded-br-xs bg-emerald-900 text-white'
                      : 'rounded-bl-xs border border-slate-200 bg-white text-slate-800 shadow-sm'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p className="text-[13px] leading-relaxed whitespace-pre-wrap">{msg.text}</p>
                  ) : (
                    renderMessageContent(msg.text)
                  )}

                  {msg.role === 'model' && (
                    <div className="mt-2.5 flex items-center justify-between border-t border-slate-100 pt-1.5 text-[10px] text-slate-400">
                      <span>{msg.time}</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(msg.id, msg.text)}
                        title="Copy text"
                        className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-400 transition-colors hover:text-emerald-800"
                      >
                        {copiedId === msg.id ? (
                          <>
                            <Check className="h-3 w-3 text-emerald-600" />
                            <span className="text-emerald-600">Copied</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>

                {msg.role === 'user' && (
                  <span className="mt-1 px-1 text-[10px] text-slate-400">{msg.time}</span>
                )}
              </div>
            ))}

            {loading && (
              <div className="flex items-center gap-2.5 self-start rounded-2xl rounded-bl-xs border border-slate-200 bg-white px-4 py-3 shadow-xs">
                <div className="flex items-center gap-1">
                  <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800 [animation-delay:-0.3s]"></div>
                  <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800 [animation-delay:-0.15s]"></div>
                  <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800"></div>
                </div>
                <span className="text-xs font-medium text-slate-500">SKU AI is preparing your answer...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Quick Questions Menu */}
          <div className="border-t border-slate-200/80 bg-white px-3 py-2">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1 text-[11px] font-bold tracking-wide text-slate-500 uppercase">
                <Sparkles className="h-3 w-3 text-amber-500" />
                Quick Questions
              </span>
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {QUICK_PROMPTS.map((item, idx) => {
                const Icon = item.icon;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSend(item.query)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-emerald-700 hover:bg-emerald-50 hover:text-emerald-900"
                  >
                    <Icon className="h-3 w-3 text-emerald-800" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Input Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-2.5"
          >
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask about admissions, fees, classes, portals..."
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-900 placeholder-slate-400 transition-all focus:border-emerald-800 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Send message"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-white transition-colors hover:bg-emerald-950 disabled:opacity-40"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
