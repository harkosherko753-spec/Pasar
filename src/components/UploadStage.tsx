import React, { useRef, useState } from 'react';
import {
  Clapperboard,
  FileText,
  FolderOpen,
  Languages,
  Link2,
  Sparkles,
  Upload,
  Users,
} from 'lucide-react';
import type { Dialect, SavedProject } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface UploadStageProps {
  dialect: Dialect;
  onChangeDialect: (d: Dialect) => void;
  bilingual: boolean;
  onToggleBilingual: () => void;
  diarize: boolean;
  onToggleDiarize: () => void;
  onStartLink: (url: string) => void;
  onStartMediaFile: (file: File) => void;
  onStartSubtitleFile: (file: File) => void;
  uploadPercent: number | null;
  busyMessage: string | null;
  errorMessage: string | null;
  recentProjects: SavedProject[];
  onOpenGallery: () => void;
  onOpenPlex: () => void;
}

export function UploadStage({
  dialect,
  onChangeDialect,
  bilingual,
  onToggleBilingual,
  diarize,
  onToggleDiarize,
  onStartLink,
  onStartMediaFile,
  onStartSubtitleFile,
  uploadPercent,
  busyMessage,
  errorMessage,
  recentProjects,
  onOpenGallery,
  onOpenPlex,
}: UploadStageProps) {
  const [linkInput, setLinkInput] = useState('');
  const [dragging, setDragging] = useState(false);
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const srtInputRef = useRef<HTMLInputElement | null>(null);

  const isBusy = Boolean(busyMessage || uploadPercent !== null);

  const handleSubmitLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!linkInput.trim() || isBusy) return;
    onStartLink(linkInput.trim());
  };

  const handleFile = (file: File) => {
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.txt')) {
      onStartSubtitleFile(file);
    } else {
      onStartMediaFile(file);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-8 sm:py-16">
      {/* Simple, Calm Heading */}
      <div className="flex flex-col gap-2 text-center">
        <h1 className="text-2xl font-extrabold tracking-tight text-[#F3F5F8] sm:text-4xl">
          ژێرنووسی کوردی بە خێرایی
        </h1>
        <p className="text-sm text-[#9BA3B4] sm:text-base">
          لینکی یوتیوب یان گۆگڵ دابنێ، یان ڤیدیۆکەت هەڵبژێرە
        </p>
      </div>

      {/* Unified Clean Workspace Card */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f && !isBusy) handleFile(f);
        }}
        className={`flex flex-col gap-4 rounded-2xl border p-5 transition sm:p-6 ${
          dragging
            ? 'border-[#D99A26] bg-[#D99A26]/10'
            : 'border-[#242A36] bg-[#13161D]'
        }`}
      >
        {/* YouTube + Google Link Form */}
        <form onSubmit={handleSubmitLink} className="flex flex-col gap-3">
          <div className="relative">
            <Link2 className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6F7889]" />
            <input
              type="text"
              dir="ltr"
              value={linkInput}
              disabled={isBusy}
              onChange={(e) => setLinkInput(e.target.value)}
              placeholder="YouTube, Plex, Tubi, Pluto, Archive, Anime, Korean, Google..."
              className="w-full rounded-xl border border-[#2A3140] bg-[#0B0D11] py-3.5 pr-10 pl-4 text-left font-mono text-sm text-[#F3F5F8] placeholder-[#5B6475] focus:border-[#D99A26] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            disabled={isBusy || !linkInput.trim()}
            className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#D99A26] px-5 py-3 text-sm font-extrabold text-[#0B0D11] transition hover:bg-[#E7AA36] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            دروستکردنی ژێرنووس
          </button>
        </form>

        {/* Subtle Divider */}
        <div className="flex items-center gap-3 text-xs text-[#5B6475]">
          <div className="h-px flex-1 bg-[#222834]" />
          <span>یان</span>
          <div className="h-px flex-1 bg-[#222834]" />
        </div>

        {/* Clean Local Media & Subtitle File Buttons */}
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => mediaInputRef.current?.click()}
            className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl border border-[#323A4A] bg-[#1A1F29] px-4 py-2.5 text-sm font-bold text-[#F3F5F8] transition hover:border-[#D99A26] disabled:opacity-50"
          >
            <Upload className="h-4 w-4 text-[#D99A26]" />
            هەڵبژاردنی ڤیدیۆ / دەنگ
          </button>

          <button
            type="button"
            disabled={isBusy}
            onClick={() => srtInputRef.current?.click()}
            className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-[#262D3B] bg-[#0B0D11] px-4 py-2.5 text-xs font-semibold text-[#CBD5E1] transition hover:border-[#D99A26] disabled:opacity-50"
          >
            <FileText className="h-4 w-4" />
            فایلی SRT / VTT
          </button>
        </div>

        <input
          ref={mediaInputRef}
          type="file"
          accept="video/*,audio/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onStartMediaFile(f);
            e.target.value = '';
          }}
        />
        <input
          ref={srtInputRef}
          type="file"
          accept=".srt,.vtt,.txt"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onStartSubtitleFile(f);
            e.target.value = '';
          }}
        />
      </div>

      {/* Compact Options Row */}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <div className="flex items-center gap-1 rounded-xl border border-[#242A36] bg-[#13161D] p-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onChangeDialect('sorani')}
            className={`min-h-[34px] rounded-lg px-3 text-xs font-bold transition ${
              dialect === 'sorani'
                ? 'bg-[#D99A26] text-[#0B0D11]'
                : 'text-[#9BA3B4] hover:text-white'
            }`}
          >
            سۆرانی
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onChangeDialect('kurmanji')}
            className={`min-h-[34px] rounded-lg px-3 text-xs font-bold transition ${
              dialect === 'kurmanji'
                ? 'bg-[#D99A26] text-[#0B0D11]'
                : 'text-[#9BA3B4] hover:text-white'
            }`}
          >
            کورمانجی
          </button>
        </div>

        <button
          type="button"
          disabled={isBusy}
          onClick={onToggleBilingual}
          className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
            bilingual
              ? 'border-[#D99A26]/60 bg-[#D99A26]/15 text-[#F5C156]'
              : 'border-[#242A36] bg-[#13161D] text-[#9BA3B4] hover:text-white'
          }`}
        >
          <Languages className="h-3.5 w-3.5" />
          دوو زمانە
        </button>

        <button
          type="button"
          disabled={isBusy}
          onClick={onToggleDiarize}
          className={`inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
            diarize
              ? 'border-[#D99A26]/60 bg-[#D99A26]/15 text-[#F5C156]'
              : 'border-[#242A36] bg-[#13161D] text-[#9BA3B4] hover:text-white'
          }`}
        >
          <Users className="h-3.5 w-3.5" />
          ناوی کارەکتەرەکان
        </button>
      </div>

      {/* Busy / Upload / Error Status */}
      {isBusy && (
        <div className="rounded-xl border border-[#D99A26]/40 bg-[#18150E] p-4">
          <div className="flex items-center justify-between gap-3 text-sm font-semibold text-[#F5C156]">
            <span>{busyMessage || 'ئامادەکردن...'}</span>
            {uploadPercent !== null && (
              <span className="font-mono tabular-nums">{uploadPercent}%</span>
            )}
          </div>
          {uploadPercent !== null && (
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#2A2418]">
              <div
                className="h-full bg-[#D99A26] transition-all"
                style={{ width: `${uploadPercent}%` }}
              />
            </div>
          )}
        </div>
      )}

      {errorMessage && (
        <div className="rounded-xl border border-red-500/40 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {errorMessage}
        </div>
      )}

      {/* Subtle Quick Links Below Card */}
      {!isBusy && (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={onOpenPlex}
            className="inline-flex items-center gap-2 rounded-xl border border-[#242A36] bg-[#13161D]/70 px-4 py-2 text-xs font-semibold text-[#CBD5E1] transition hover:border-[#D99A26]/60 hover:text-[#F5C156]"
          >
            <Clapperboard className="h-3.5 w-3.5 text-[#D99A26]" />
            <span>فلیمە خۆڕاییەکان (٦ وێبسایت)</span>
          </button>

          {recentProjects.length > 0 && (
            <button
              type="button"
              onClick={onOpenGallery}
              className="inline-flex items-center gap-2 rounded-xl border border-[#242A36] bg-[#13161D]/70 px-4 py-2 text-xs font-semibold text-[#9BA3B4] transition hover:border-[#D99A26]/60 hover:text-[#F3F5F8]"
            >
              <FolderOpen className="h-3.5 w-3.5 text-[#D99A26]" />
              <span>پڕۆژە پاشەکەوتکراوەکان ({recentProjects.length})</span>
            </button>
          )}

          <PWAInstallButton />
        </div>
      )}
    </div>
  );
}
