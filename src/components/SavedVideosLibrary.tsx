import { useEffect, useRef, useState } from 'react';
import {
  FileText,
  Film,
  PlayCircle,
  Trash2,
  X,
} from 'lucide-react';
import type { SavedProject } from '../types';
import { loadProjectMedia } from '../utils/storage';
import { formatClock } from '../utils/subtitles';

interface SavedVideosLibraryProps {
  open: boolean;
  onClose: () => void;
  projects: SavedProject[];
  onOpenProject: (proj: SavedProject) => void;
  onDeleteProject: (id: string) => void;
  onDownloadSrt: (proj: SavedProject) => void;
  onExportSubtitledVideo: (proj: SavedProject, customFile?: File) => Promise<void>;
  exportingProjectId: string | null;
  exportProgressPct: number | null;
}

export function SavedVideosLibrary({
  open,
  onClose,
  projects,
  onOpenProject,
  onDeleteProject,
  onDownloadSrt,
  onExportSubtitledVideo,
  exportingProjectId,
  exportProgressPct,
}: SavedVideosLibraryProps) {
  const [cachedMediaIds, setCachedMediaIds] = useState<Set<string>>(new Set());
  const [pendingPickProject, setPendingPickProject] = useState<SavedProject | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || projects.length === 0) return;
    let cancelled = false;
    Promise.all(
      projects.map(async (p) => {
        const blob = await loadProjectMedia(p.id);
        return blob ? p.id : null;
      })
    ).then((ids) => {
      if (cancelled) return;
      setCachedMediaIds(new Set(ids.filter((x): x is string => Boolean(x))));
    });
    return () => {
      cancelled = true;
    };
  }, [open, projects]);

  if (!open) return null;

  const handleVideoDownloadClick = async (proj: SavedProject) => {
    if (exportingProjectId) return;
    const hasCached = cachedMediaIds.has(proj.id) || (await loadProjectMedia(proj.id)) !== null;
    if (hasCached) {
      await onExportSubtitledVideo(proj);
      return;
    }
    setPendingPickProject(proj);
    fileInputRef.current?.click();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[#2A3140] bg-[#13161D]">
        <div className="flex items-center justify-between border-b border-[#242A36] px-5 py-4">
          <div>
            <h2 className="text-base font-extrabold text-[#F3F5F8]">
              گەلەری و پڕۆژە پاشەکەوتکراوەکان
            </h2>
            <p className="text-xs text-[#9BA3B4]">
              سەیرکردن، دابەزاندنی ڤیدیۆی ژێرنووسکراو، یان فایلی SRT بە خۆکار
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2A3140] text-[#9BA3B4] hover:border-[#D99A26] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            const proj = pendingPickProject;
            e.target.value = '';
            setPendingPickProject(null);
            if (file && proj) {
              await onExportSubtitledVideo(proj, file);
            }
          }}
        />

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {projects.length === 0 ? (
            <div className="py-12 text-center text-sm text-[#6F7889]">
              هێشتا هیچ پڕۆژەیەک لە گەلەریدا پاشەکەوت نەکراوە.
            </div>
          ) : (
            projects.map((p) => {
              const pct =
                p.duration > 0
                  ? Math.min(100, Math.round((p.completedUntilSec / p.duration) * 100))
                  : 100;
              const isExportingThis = exportingProjectId === p.id;
              const hasLocalBlob = cachedMediaIds.has(p.id);
              return (
                <div
                  key={p.id}
                  className="flex flex-col gap-2.5 rounded-xl border border-[#242A36] bg-[#0B0D11] p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[#181C25]">
                        {p.thumbnail ? (
                          <img
                            src={p.thumbnail}
                            alt={p.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <PlayCircle className="h-5 w-5 text-[#D99A26]" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-bold text-[#F3F5F8]">
                          {p.title}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums text-[#9BA3B4]">
                          <span>{p.cues.length} دێڕ</span>
                          <span>•</span>
                          <span>{formatClock(p.duration)}</span>
                          <span>•</span>
                          <span className="text-[#D99A26]">{pct}%</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onOpenProject(p);
                          onClose();
                        }}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#D99A26] px-3 text-xs font-bold text-[#0B0D11] hover:bg-[#E7AA36]"
                      >
                        <PlayCircle className="h-3.5 w-3.5" />
                        کردنەوە
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(exportingProjectId)}
                        onClick={() => handleVideoDownloadClick(p)}
                        title={
                          hasLocalBlob
                            ? 'دابەزاندنی ڤیدیۆکە بە ژێرنووسەوە'
                            : 'فایلی ڤیدیۆکە هەڵبژێرە بۆ دابەزاندن بە ژێرنووسەوە'
                        }
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D99A26]/50 bg-[#D99A26]/15 px-3 text-xs font-bold text-[#F5C156] hover:bg-[#D99A26]/25 disabled:opacity-50"
                      >
                        <Film className="h-3.5 w-3.5" />
                        {isExportingThis
                          ? `هەناردەکردن ${exportProgressPct ?? 0}%`
                          : 'ڤیدیۆی ژێرنووسکراو'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onDownloadSrt(p)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#2D3545] bg-[#181C25] px-3 text-xs font-medium text-[#E2E8F0] hover:border-[#D99A26]"
                      >
                        <FileText className="h-3.5 w-3.5" />
                        SRT
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteProject(p.id)}
                        title="سڕینەوە"
                        className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg border border-[#2D3545] bg-[#181C25] text-[#9BA3B4] hover:border-red-500/60 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {isExportingThis && exportProgressPct !== null && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#1E2430]">
                      <div
                        className="h-full bg-[#D99A26] transition-all"
                        style={{ width: `${exportProgressPct}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
