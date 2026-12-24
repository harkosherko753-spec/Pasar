import { useState } from 'react';
import { ExternalLink, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { isLocalFileContext } from '../utils/api';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled || isLocalFileContext()) {
    return null;
  }

  const inIframe =
    typeof window !== 'undefined' && window.self !== window.top;
  const isTempPreview =
    typeof window !== 'undefined' && /^ais-(dev|pre)-/i.test(window.location.hostname);

  const handleClick = async () => {
    if (isInstallable && !isTempPreview) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D99A26]/70 bg-[#D99A26]/15 px-3 text-xs font-bold text-[#F5C156] transition hover:bg-[#D99A26] hover:text-[#0B0D11]"
      >
        <Smartphone className="h-3.5 w-3.5 shrink-0" />
        <span className="sm:hidden">دامەزراندن</span>
        <span className="hidden sm:inline">دامەزراندنی پەسار</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-[#2A3140] bg-[#13161D] p-5 text-right">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <img
                  src="/pwa-192x192.png"
                  alt="پەسار"
                  className="h-12 w-12 rounded-xl border border-[#D99A26]/40 object-cover"
                />
                <div>
                  <h3 className="text-base font-extrabold text-[#F3F5F8]">
                    پەسار
                  </h3>
                  <p className="text-[11px] text-[#9BA3B4]">
                    دامەزراندن وەک ئەپ لەسەر شاشە
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#2A3140] text-[#9BA3B4] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isTempPreview && (
              <div className="mb-3.5 rounded-xl border border-[#D99A26]/40 bg-[#D99A26]/10 p-3 text-[11px] leading-relaxed text-[#F5C156]">
                ئەم لینکە کاتییە و دوای ماوەیەک دەخەوێت یان داوای هەژمار دەکات. بۆ ئەوەی بەبێ چوونەژوورەوە و بۆ چەندین مانگ (هەمیشەیی) کراوە بێت، سەرەتا جارێک بڵاوی بکەرەوە سەر ڕاژەکاری هەمیشەیی (وەک Cloud Run یان Render)، پاشان لەو لینکە نوێیەوە دایبمەزرێنە.
              </div>
            )}

            {isInstallable ? (
              <div className="space-y-3 text-xs leading-relaxed text-[#CBD5E1]">
                <p>
                  ئێستا دەتوانیت <strong>پەسار</strong> ڕاستەوخۆ وەک ئەپێکی سەربەخۆ لەسەر شاشەکەت دابمەزرێنیت.
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    await install();
                    setShowGuide(false);
                  }}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#D99A26] px-4 py-2.5 text-sm font-extrabold text-[#0B0D11]"
                >
                  <Smartphone className="h-4 w-4" />
                  دامەزراندن ئێستا
                </button>
              </div>
            ) : inIframe ? (
              <div className="space-y-3 text-xs leading-relaxed text-[#CBD5E1]">
                <p>
                  ١. سەرەتا دوگمەی خوارەوە دابگرە تا <strong>پەسار</strong> لە پەڕەیەکی سەربەخۆدا بکرێتەوە.
                  <br />
                  ٢. لەو پەڕە نوێیەدا کلیک لە <strong>دامەزراندنی پەسار</strong> یان مینیوی وێبگەڕ (⋮ → <strong>Install app</strong>) بکە.
                </p>
                <a
                  href={window.location.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setShowGuide(false)}
                  className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#D99A26] px-4 py-2.5 text-sm font-extrabold text-[#0B0D11]"
                >
                  <ExternalLink className="h-4 w-4" />
                  کردنەوەی پەسار بۆ دامەزراندن
                </a>
              </div>
            ) : isIOS ? (
              <div className="space-y-3">
                <ol className="space-y-2 text-xs leading-relaxed text-[#CBD5E1]">
                  <li>١. لە خوارەوەی Safari دوگمەی <strong>Share (هاوبەشکردن)</strong> دابگرە.</li>
                  <li>٢. بڕۆ خوارەوە و <strong>Add to Home Screen</strong> هەڵبژێرە.</li>
                  <li>٣. دوگمەی <strong>Add</strong> دابگرە؛ وەک ئەپی <strong>پەسار</strong> دێتە سەر شاشەکەت.</li>
                </ol>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="w-full rounded-xl bg-[#D99A26] py-2.5 text-xs font-extrabold text-[#0B0D11]"
                >
                  تێگەیشتم
                </button>
              </div>
            ) : (
              <div className="space-y-3">
                <ol className="space-y-2 text-xs leading-relaxed text-[#CBD5E1]">
                  <li>١. لە گۆشەی سەرەوەی Chrome سێ خاڵەکە (⋮) دابگرە.</li>
                  <li>٢. کلیک لە <strong>Install app</strong> یان <strong>Add to Home screen</strong> بکە.</li>
                  <li>٣. ئەپەکە بە ناوی <strong>پەسار</strong> و وێنەکەیەوە دێتە سەر شاشەکەت.</li>
                </ol>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="w-full rounded-xl bg-[#D99A26] py-2.5 text-xs font-extrabold text-[#0B0D11]"
                >
                  باشە
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl border border-amber-500/50 bg-[#1A150B] px-3.5 py-2 text-xs font-semibold text-amber-200 shadow-lg">
      <WifiOff className="h-3.5 w-3.5 text-[#D99A26]" />
      <span>ئینتەرنێت پچڕاوە — پڕۆژە پاشەکەوتکراوەکانت بەردەستن</span>
    </div>
  );
}
