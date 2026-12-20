import React, { useEffect, useRef, useState } from 'react';
import { Bot, MessageSquare, Send, X, Sparkles, HelpCircle, ChevronUp } from 'lucide-react';
import { SchoolCrest } from './SchoolCrest';

interface Message {
  id: string;
  role: 'user' | 'model';
  text: string;
  time: string;
}

const QUICK_PROMPTS = [
  'How do I apply for admission?',
  'How do I access my student portal?',
  'I forgot my password. What should I do?',
  'Where is the school located?',
  'How do I contact school administration?'
];

export function SkuAiAssistant() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'model',
      text: "Hello! I'm SKU AI, your Al-Ameen website assistant. I can help you navigate our website, learn about admissions, access portal services, and resolve common website questions. How can I help you today?",
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  const createMsgId = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : 'msg-' + Date.now() + '-' + Math.random().toString(36).slice(2, 9);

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
      const history = messages.slice(-6).map((m) => ({ role: m.role, text: m.text }));
      const res = await fetch('/api/sku-ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: userMsgText, history })
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to get response from SKU AI.');
      }

      const botMsg: Message = {
        id: createMsgId(),
        role: 'model',
        text: data.reply || "I'm sorry, I couldn't process that request right now.",
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch {
      const errorMsg: Message = {
        id: createMsgId(),
        role: 'model',
        text: "I'm currently having trouble connecting to my assistant service. Please check your network connection or contact the school office directly.",
        time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      };
      setMessages((prev) => [...prev, errorMsg]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed bottom-6 right-6 z-50 font-sans">
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="Open SKU AI School Assistant"
          className="group relative flex items-center gap-3 rounded-full bg-emerald-900 px-5 py-3.5 text-white shadow-2xl transition-all duration-300 hover:bg-emerald-950 hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-800"
        >
          <span className="absolute -top-1 -right-1 flex h-3 w-3">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75"></span>
            <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-500"></span>
          </span>
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-800 text-amber-400">
            <Bot className="h-5 w-5" />
          </div>
          <div className="text-left">
            <p className="text-xs font-semibold tracking-wider text-amber-300 uppercase">SKU AI Assistant</p>
            <p className="text-sm font-medium">Ask me anything...</p>
          </div>
        </button>
      )}

      {isOpen && (
        <div className="flex h-[540px] w-[92vw] max-w-[400px] flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl transition-all sm:w-[380px]">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-slate-200 bg-emerald-900 px-4 py-3.5 text-white rounded-t-2xl">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-full bg-emerald-800 text-amber-400 border border-amber-500/30">
                <SchoolCrest className="h-5 w-5" />
              </div>
              <div>
                <div className="flex items-center gap-1.5">
                  <h3 className="font-serif text-base font-semibold">SKU AI</h3>
                  <span className="inline-flex items-center rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                    Online
                  </span>
                </div>
                <p className="text-xs text-emerald-200">Al-Ameen School Support</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close SKU AI Assistant"
              className="rounded-lg p-1.5 text-emerald-200 transition-colors hover:bg-emerald-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Messages Container */}
          <div className="flex-1 overflow-y-auto bg-slate-50 p-4 space-y-4">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-sm ${
                    msg.role === 'user'
                      ? 'rounded-br-sm bg-emerald-900 text-white'
                      : 'rounded-bl-sm border border-slate-200 bg-white text-slate-800'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                </div>
                <span className="mt-1 px-1 text-[10px] text-slate-400">{msg.time}</span>
              </div>
            ))}

            {loading && (
              <div className="flex items-center gap-2 self-start rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 shadow-sm">
                <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800 [animation-delay:-0.3s]"></div>
                <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800 [animation-delay:-0.15s]"></div>
                <div className="h-2 w-2 animate-bounce rounded-full bg-emerald-800"></div>
                <span className="ml-1 text-xs text-slate-500">SKU AI is thinking...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Quick Prompts */}
          {messages.length <= 2 && (
            <div className="border-t border-slate-200 bg-white px-3 py-2">
              <p className="mb-1.5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Suggested questions:</p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((prompt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSend(prompt)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs text-slate-700 transition-colors hover:border-emerald-800 hover:bg-emerald-50 hover:text-emerald-900"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Input Form */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSend();
            }}
            className="flex items-center gap-2 border-t border-slate-200 bg-white p-3 rounded-b-2xl"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask SKU AI a question..."
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-900 placeholder-slate-400 focus:border-emerald-800 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              aria-label="Send message"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-white transition-colors hover:bg-emerald-950 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
