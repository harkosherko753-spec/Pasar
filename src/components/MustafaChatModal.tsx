import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Send, Sparkles, Volume2, X } from 'lucide-react';
import { apiFetchJson } from '../utils/api';

interface MustafaChatModalProps {
  open: boolean;
  onClose: () => void;
}

interface ChatMsg {
  role: 'user' | 'mustafa';
  text: string;
}

export function MustafaChatModal({ open, onClose }: MustafaChatModalProps) {
  const [messages, setMessages] = useState<ChatMsg[]>([
    {
      role: 'mustafa',
      text: 'سڵاو هاوڕێ گیان! من «مستەفا»م 😊 یاریدەدەری تایبەتی تۆ لە ئەپی پەسار. چ فیلمێکی ناو پەسارت بۆ هەڵبژێرم یان دەتەوێت باسی کام ڤیدیۆی یوتیوب و زانیارییەی جیهان بکەین؟ 🎬✨',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  if (!open) return null;

  const speakKurdish = (text: string) => {
    try {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = 'ar-IQ';
        utter.rate = 0.95;
        window.speechSynthesis.speak(utter);
      }
    } catch {}
  };

  const handleSend = async (e?: React.FormEvent, quickText?: string) => {
    if (e) e.preventDefault();
    const msgText = (quickText ?? input).trim();
    if (!msgText || loading) return;

    const nextMessages: ChatMsg[] = [...messages, { role: 'user', text: msgText }];
    setMessages(nextMessages);
    if (!quickText) setInput('');
    setLoading(true);

    try {
      const res = await apiFetchJson<{ reply?: string; error?: string }>('/api/mustafa', {
        method: 'POST',
        body: JSON.stringify({
          message: msgText,
          history: nextMessages.slice(-6),
        }),
      });

      const replyText =
        res.reply || res.error || 'ببوورە، ئێستا نەمتوانی وەڵام بدەمەوە.';
      setMessages((prev) => [...prev, { role: 'mustafa', text: replyText }]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          role: 'mustafa',
          text: 'کێشەیەک لە هێڵی ئینتەرنێت هەیە، تکایە دووبارە هەوڵبدەرەوە!',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2.5 backdrop-blur-md sm:p-5">
      <div className="flex h-[85vh] max-h-[680px] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-sky-400/35 bg-[#0A0E1C]/95 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800/80 bg-gradient-to-r from-sky-500/15 via-indigo-500/15 to-purple-600/15 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <svg
              viewBox="0 0 64 64"
              className="h-11 w-11 rounded-full border-2 border-sky-400 bg-sky-200 p-0.5 shadow-lg shadow-sky-500/30"
            >
              <circle cx="32" cy="32" r="30" fill="#bae6fd" />
              <path d="M14 58c2-11 10-16 18-16s16 5 18 16" fill="#2563eb" />
              <circle cx="32" cy="27" r="13" fill="#fed7aa" />
              <path
                d="M19 24c0-9 6-14 13-14s13 5 13 14c-3-4-8-5-13-5s-10 1-13 5z"
                fill="#1e293b"
              />
              <circle cx="27" cy="26" r="1.8" fill="#0f172a" />
              <circle cx="37" cy="26" r="1.8" fill="#0f172a" />
              <path
                d="M27 32c2 3 8 3 10 0"
                stroke="#0f172a"
                strokeWidth="2.2"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
            <div>
              <h2 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-100">
                <span>مستەفا AI</span>
                <Sparkles className="h-3.5 w-3.5 text-sky-400" />
              </h2>
              <p className="text-[11px] text-sky-300">
                هاوڕێی زیرەک، فیلم و زانیاریی جیهانی
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-700/70 text-slate-400 hover:border-sky-400 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.map((m, idx) => (
            <div
              key={idx}
              className={
                m.role === 'user' ? 'flex flex-col items-start' : 'flex flex-col items-end'
              }
            >
              <div
                className={
                  m.role === 'user'
                    ? 'max-w-[85%] rounded-2xl rounded-tr-sm bg-gradient-to-r from-sky-500 to-indigo-600 px-3.5 py-2.5 text-xs leading-relaxed text-white shadow-md sm:text-sm'
                    : 'max-w-[85%] rounded-2xl rounded-tl-sm border border-slate-700/70 bg-slate-900/90 px-3.5 py-2.5 text-xs leading-relaxed text-slate-100 sm:text-sm'
                }
              >
                <div className="whitespace-pre-line">{m.text}</div>
                {m.role === 'mustafa' && (
                  <button
                    type="button"
                    onClick={() => speakKurdish(m.text)}
                    className="mt-2 inline-flex items-center gap-1 rounded-lg bg-sky-500/15 px-2 py-1 text-[10px] font-bold text-sky-300 hover:bg-sky-500/25"
                  >
                    <Volume2 className="h-3 w-3" />
                    <span>خوێندنەوە بە دەنگ</span>
                  </button>
                )}
              </div>
            </div>
          ))}

          {loading && (
            <div className="flex items-center justify-end gap-2 text-xs text-sky-400">
              <span>مستەفا خەریکی وەڵامدانەوەیە...</span>
              <Loader2 className="h-4 w-4 animate-spin" />
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="flex gap-1.5 overflow-x-auto border-t border-slate-800/60 bg-[#070A12] px-3 py-2">
          {[
            'باشترین فیلمی ئەکشنم پێ بڵێ',
            'ڤیدیۆیەکی خۆشی یوتیوبم بۆ پێشنیار بکە',
            'فیلمێکی کۆمیدی خۆشم ئەوێ',
          ].map((q) => (
            <button
              key={q}
              type="button"
              disabled={loading}
              onClick={() => handleSend(undefined, q)}
              className="shrink-0 rounded-lg border border-slate-800 bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:border-sky-400"
            >
              {q}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => handleSend(e)}
          className="flex gap-2 border-t border-slate-800/80 bg-[#060812] p-3"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="قسە لەگەڵ مستەفا بکە..."
            className="flex-1 rounded-xl border border-slate-700/70 bg-slate-900/80 px-3 py-2.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-400 focus:outline-none sm:text-sm"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-r from-sky-500 to-purple-600 text-white shadow-md disabled:opacity-40"
          >
            <Send className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
