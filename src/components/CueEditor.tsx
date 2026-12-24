import { useMemo, useState } from 'react';
import {
  Check,
  Languages,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { SubtitleCue } from '../types';
import { findSubtitleGaps, formatClock, getSpeakerColor } from '../utils/subtitles';

interface CueEditorProps {
  cues: SubtitleCue[];
  currentTime: number;
  totalDuration?: number;
  canFillGaps?: boolean;
  onFillGaps?: (gaps: Array<{ start: number; end: number }>) => void;
  isFillingGaps?: boolean;
  onSeek: (sec: number) => void;
  onUpdateCue: (id: string, patch: Partial<SubtitleCue>) => void;
  onDeleteCue: (id: string) => void;
  onAddCueAtCurrent: () => void;
  onShiftAll: (deltaSec: number) => void;
  onProofreadAll: () => void;
  onTranslateAll: () => void;
  isAiBusy: boolean;
}

export function CueEditor({
  cues,
  currentTime,
  totalDuration = 0,
  canFillGaps = false,
  onFillGaps,
  isFillingGaps = false,
  onSeek,
  onUpdateCue,
  onDeleteCue,
  onAddCueAtCurrent,
  onShiftAll,
  onProofreadAll,
  onTranslateAll,
  isAiBusy,
}: CueEditorProps) {
  const [query, setQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState('all');
  const [editingId, setEditingId] = useState<string | null>(null);

  const speakers = useMemo(() => {
    const set = new Set<string>();
    for (const c of cues) {
      if (c.speaker) set.add(c.speaker);
    }
    return Array.from(set);
  }, [cues]);

  const gaps = useMemo(() => {
    if (!canFillGaps) return [];
    return findSubtitleGaps(cues, totalDuration, 15);
  }, [canFillGaps, cues, totalDuration]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cues.filter((c) => {
      if (speakerFilter !== 'all' && (c.speaker || '') !== speakerFilter) {
        return false;
      }
      if (!q) return true;
      return (
        c.kurdish.toLowerCase().includes(q) ||
        (c.original || '').toLowerCase().includes(q) ||
        (c.speaker || '').toLowerCase().includes(q)
      );
    });
  }, [cues, query, speakerFilter]);

  return (
    <aside className="flex h-[72vh] flex-col overflow-hidden rounded-2xl border border-[#242A36] bg-[#13161D] lg:h-[calc(100vh-140px)]">
      {/* Header & AI Tools */}
      <div className="flex flex-col gap-2.5 border-b border-[#242A36] p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-[#F3F5F8]">
            دەستکاریکردنی ژێرنووس ({cues.length})
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onShiftAll(-0.5)}
              title="دواخستنی هەمووی 0.5 چرکە"
              className="rounded-lg border border-[#2A3140] bg-[#181C25] px-2 py-1 font-mono text-[11px] tabular-nums text-[#CBD5E1] hover:border-[#D99A26]"
            >
              -0.5s
            </button>
            <button
              type="button"
              onClick={() => onShiftAll(0.5)}
              title="پێشخستنی هەمووی 0.5 چرکە"
              className="rounded-lg border border-[#2A3140] bg-[#181C25] px-2 py-1 font-mono text-[11px] tabular-nums text-[#CBD5E1] hover:border-[#D99A26]"
            >
              +0.5s
            </button>
            <button
              type="button"
              onClick={onAddCueAtCurrent}
              title="زیادکردنی دێڕ لەم چرکەیەدا"
              className="inline-flex items-center gap-1 rounded-lg bg-[#D99A26]/20 px-2 py-1 text-[11px] font-bold text-[#F5C156] hover:bg-[#D99A26]/30"
            >
              <Plus className="h-3.5 w-3.5" />
              دێڕ
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={isAiBusy || cues.length === 0}
            onClick={onProofreadAll}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#2D3545] bg-[#181C25] px-2.5 py-2 text-xs font-semibold text-[#F3F5F8] transition hover:border-[#D99A26] disabled:opacity-50"
          >
            <Wand2 className="h-3.5 w-3.5 text-[#D99A26]" />
            باشترکردنی کوردی (AI)
          </button>

          <button
            type="button"
            disabled={isAiBusy || cues.length === 0}
            onClick={onTranslateAll}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[#2D3545] bg-[#181C25] px-2.5 py-2 text-xs font-semibold text-[#F3F5F8] transition hover:border-[#D99A26] disabled:opacity-50"
          >
            <Languages className="h-3.5 w-3.5 text-[#D99A26]" />
            وەرگێڕانەوە
          </button>
        </div>

        {canFillGaps && onFillGaps && gaps.length > 0 && (
          <button
            type="button"
            disabled={isAiBusy || isFillingGaps}
            onClick={() => onFillGaps(gaps)}
            className="flex w-full items-center justify-between gap-2 rounded-lg border border-[#D99A26]/50 bg-[#D99A26]/10 px-2.5 py-1.5 text-right text-[11px] font-bold text-[#F5C156] transition hover:bg-[#D99A26]/20 disabled:opacity-60"
          >
            <span className="truncate">
              {isFillingGaps
                ? 'پشکنین و پڕکردنەوەی بۆشاییەکان...'
                : `بۆشایی دۆزرایەوە: ${gaps
                    .slice(0, 2)
                    .map((g) => `${formatClock(g.start)}–${formatClock(g.end)}`)
                    .join('، ')}${gaps.length > 2 ? ` (+${gaps.length - 2})` : ''}`}
            </span>
            <span className="shrink-0 underline">
              {isFillingGaps ? 'تکایە چاوەڕێ بە' : 'پڕیکەرەوە'}
            </span>
          </button>
        )}

        {/* Search & Speaker filter */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6F7889]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="گەڕان لە دێڕەکاندا..."
              className="w-full rounded-lg border border-[#242A36] bg-[#0B0D11] py-1.5 pr-8 pl-3 text-xs text-[#F3F5F8] placeholder-[#5B6475] focus:border-[#D99A26] focus:outline-none"
            />
          </div>
          {speakers.length > 0 && (
            <select
              value={speakerFilter}
              onChange={(e) => setSpeakerFilter(e.target.value)}
              className="rounded-lg border border-[#242A36] bg-[#0B0D11] px-2 py-1.5 text-xs text-[#CBD5E1] focus:border-[#D99A26] focus:outline-none"
            >
              <option value="all">هەموو ({cues.length})</option>
              {speakers.map((sp) => (
                <option key={sp} value={sp}>
                  {sp}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Cue Rows */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-[#6F7889]">
            <Sparkles className="h-6 w-6 text-[#D99A26]/60" />
            <span>
              {cues.length === 0
                ? 'ژێرنووسەکان هەر لەگەڵ تەواوبوونی یەکەمین بەش لێرە دەردەکەون...'
                : 'هیچ دێڕێک لەگەڵ گەڕانەکەت نەدۆزرایەوە.'}
            </span>
          </div>
        ) : (
          filtered.map((cue) => {
            const isActive = currentTime >= cue.start && currentTime <= cue.end;
            const isEditing = editingId === cue.id;
            return (
              <div
                key={cue.id}
                onClick={() => {
                  if (!isEditing) onSeek(cue.start + 0.05);
                }}
                className={`group cursor-pointer rounded-xl border p-2.5 transition ${
                  isActive
                    ? 'border-[#D99A26] bg-[#1A160D]'
                    : 'border-[#1E2430] bg-[#0F1218] hover:border-[#2E3646]'
                }`}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      dir="ltr"
                      className="font-mono text-[11px] tabular-nums text-[#D99A26]"
                    >
                      {formatClock(cue.start)} → {formatClock(cue.end)}
                    </span>
                    {cue.speaker && (
                      <span
                        className="text-[11px] font-bold"
                        style={{ color: getSpeakerColor(cue.speaker) }}
                      >
                        {cue.speaker}
                      </span>
                    )}
                  </div>

                  <div
                    className="flex items-center gap-1 opacity-80 group-hover:opacity-100"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => setEditingId(isEditing ? null : cue.id)}
                      className="rounded px-1.5 py-0.5 text-[11px] text-[#9BA3B4] hover:bg-[#1E2430] hover:text-white"
                    >
                      {isEditing ? <Check className="h-3.5 w-3.5 text-[#34D399]" /> : 'دەستکاری'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteCue(cue.id)}
                      className="rounded p-1 text-[#6F7889] hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div
                    className="space-y-2 pt-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <textarea
                      rows={2}
                      value={cue.kurdish}
                      onChange={(e) =>
                        onUpdateCue(cue.id, { kurdish: e.target.value })
                      }
                      className="w-full rounded-lg border border-[#323A4A] bg-[#0B0D11] p-2 text-xs text-white focus:border-[#D99A26] focus:outline-none"
                    />
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={cue.speaker || ''}
                        onChange={(e) =>
                          onUpdateCue(cue.id, { speaker: e.target.value })
                        }
                        placeholder="ناوی کارەکتەر..."
                        className="flex-1 rounded-lg border border-[#242A36] bg-[#0B0D11] px-2 py-1 text-xs text-[#CBD5E1] focus:border-[#D99A26] focus:outline-none"
                      />
                      <input
                        type="number"
                        step="0.1"
                        value={cue.start}
                        onChange={(e) =>
                          onUpdateCue(cue.id, {
                            start: Math.max(0, Number(e.target.value) || 0),
                          })
                        }
                        className="w-20 rounded-lg border border-[#242A36] bg-[#0B0D11] px-2 py-1 font-mono text-xs text-[#CBD5E1]"
                      />
                      <input
                        type="number"
                        step="0.1"
                        value={cue.end}
                        onChange={(e) =>
                          onUpdateCue(cue.id, {
                            end: Math.max(cue.start + 0.3, Number(e.target.value) || 0),
                          })
                        }
                        className="w-20 rounded-lg border border-[#242A36] bg-[#0B0D11] px-2 py-1 font-mono text-xs text-[#CBD5E1]"
                      />
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="text-[13px] font-medium leading-relaxed text-[#F3F5F8]">
                      {cue.kurdish}
                    </div>
                    {cue.original && (
                      <div
                        dir="ltr"
                        className="mt-1 text-left text-[11px] leading-snug text-[#848E9F]"
                      >
                        {cue.original}
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
