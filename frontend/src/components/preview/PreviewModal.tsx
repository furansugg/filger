import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Link2,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { api } from '../../api/client';
import type { FileEntry } from '../../api/types';
import { formatBytes } from '../../utils/format';
import { FileIcon } from '../common/FileIcon';
import { ArchivePreview, isSupportedArchiveName } from './ArchivePreview';
import { VideoPlayer } from './VideoPlayer';

interface PreviewModalProps {
  mountId?: string;
  publicShareToken?: string;
  entry: FileEntry | null;
  siblings?: FileEntry[];
  canExtract?: boolean;
  onClose: () => void;
  onSelectEntry?: (entry: FileEntry) => void;
  onOpenEditor?: (entry: FileEntry) => void;
  onShare?: (entry: FileEntry) => void;
  onExtract?: (entry: FileEntry, password?: string) => void;
}

export function PreviewModal({
  mountId,
  publicShareToken,
  entry,
  siblings = [],
  canExtract = false,
  onClose,
  onSelectEntry,
  onOpenEditor,
  onShare,
  onExtract,
}: PreviewModalProps) {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    setZoom(1);
    setRotation(0);
  }, [entry?.path]);

  useEffect(() => {
    if (!entry) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const doc = document as Document & { webkitFullscreenElement?: Element | null };
        if (doc.fullscreenElement || doc.webkitFullscreenElement) {
          return;
        }
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [entry, onClose]);

  if (!entry) return null;

  const rawUrl = publicShareToken
    ? api.publicShareRawUrl(publicShareToken, entry.path, false)
    : api.rawUrl(mountId || '', entry.path, false);
  const dlUrl = publicShareToken
    ? api.publicShareRawUrl(publicShareToken, entry.path, true)
    : api.rawUrl(mountId || '', entry.path, true);

  const gallery = entry.category === 'image' ? siblings.filter((s) => s.category === 'image') : [];
  const galleryIdx = gallery.findIndex((s) => s.path === entry.path);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-6">
      <div className="w-full max-w-6xl max-h-[92vh] rounded-2xl border border-[#2E3952] bg-[#0F131C] shadow-2xl overflow-hidden flex flex-col">
        {/* Top Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 py-3 bg-[#131722] border-b border-[#232B3E] text-white shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <FileIcon category={entry.category} ext={entry.ext} size="sm" />
            <div className="min-w-0">
              <div className="text-sm font-bold truncate">{entry.name}</div>
              <div className="text-[11px] font-mono-code text-slate-400 truncate">
                {formatBytes(entry.size)} • {entry.path}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {entry.category === 'image' && (
              <>
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                  className="p-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538]"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
                  className="p-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538]"
                  title="Zoom In"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="p-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538]"
                  title="Rotate 90°"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </>
            )}

            {onOpenEditor && ['code', 'text', 'subtitle'].includes(entry.category) && (
              <button
                onClick={() => {
                  onClose();
                  onOpenEditor(entry);
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold flex items-center gap-1.5"
              >
                <Edit3 className="w-3.5 h-3.5" /> Edit
              </button>
            )}

            {onShare && (
              <button
                onClick={() => onShare(entry)}
                className="hidden sm:flex px-3 py-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-xs font-semibold items-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5" /> Share
              </button>
            )}

            <a
              href={dlUrl}
              className="px-3 py-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-xs font-semibold flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Download</span>
            </a>

            <button
              onClick={onClose}
              className="p-1.5 rounded-lg bg-[#181E2C] border border-[#2E3952] hover:bg-[#1E2538] text-slate-300"
              title="Close (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Preview Stage Body */}
        <div className="flex-1 overflow-hidden flex items-center justify-center bg-[#07090F] relative min-h-[380px]">
          {entry.category === 'video' ? (
            <VideoPlayer
              mountId={mountId}
              publicShareToken={publicShareToken}
              filePath={entry.path}
              fileName={entry.name}
            />
          ) : entry.category === 'image' ? (
            <div className="relative w-full h-[72vh] flex items-center justify-center overflow-auto p-4">
              <img
                src={rawUrl}
                alt={entry.name}
                style={{
                  transform: `scale(${zoom}) rotate(${rotation}deg)`,
                }}
                className="max-w-full max-h-full object-contain transition-transform duration-150 rounded-lg"
              />
              {gallery.length > 1 && onSelectEntry && (
                <>
                  <button
                    onClick={() => onSelectEntry(gallery[(galleryIdx - 1 + gallery.length) % gallery.length])}
                    className="absolute left-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/65 border border-white/20 text-white hover:bg-black/85"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <button
                    onClick={() => onSelectEntry(gallery[(galleryIdx + 1) % gallery.length])}
                    className="absolute right-4 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/65 border border-white/20 text-white hover:bg-black/85"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </>
              )}
            </div>
          ) : entry.category === 'audio' ? (
            <div className="p-10 flex flex-col items-center gap-6 w-full max-w-md">
              <FileIcon category="audio" ext={entry.ext} size="lg" />
              <div className="text-center">
                <div className="text-base font-bold text-white">{entry.name}</div>
                <div className="text-xs text-slate-400 mt-1">{formatBytes(entry.size)} • HTTP Range Streaming</div>
              </div>
              <audio src={rawUrl} controls autoPlay className="w-full" />
            </div>
          ) : entry.category === 'pdf' ? (
            <iframe
              src={rawUrl}
              title={entry.name}
              className="w-full h-[76vh] border-0 bg-white"
            />
          ) : entry.category === 'archive' && isSupportedArchiveName(entry.name) ? (
            <ArchivePreview
              mountId={mountId}
              publicShareToken={publicShareToken}
              filePath={entry.path}
              fileName={entry.name}
              canExtract={canExtract && !publicShareToken}
              onExtract={onExtract ? (pwd) => onExtract(entry, pwd) : undefined}
            />
          ) : (
            <div className="p-10 flex flex-col items-center gap-4 text-center text-slate-300">
              <FileIcon category={entry.category} ext={entry.ext} size="lg" />
              <div className="text-sm font-semibold">{entry.name}</div>
              <p className="text-xs text-slate-400 max-w-sm">
                Inline preview is not available for this binary format. Download the file directly to open it locally.
              </p>
              <a
                href={dlUrl}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-2"
              >
                <Download className="w-4 h-4" /> Download ({formatBytes(entry.size)})
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
