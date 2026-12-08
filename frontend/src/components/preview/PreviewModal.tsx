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
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-5"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-6xl max-h-[92vh] rounded-xl border border-[#2A2A32] bg-[#09090B] shadow-2xl overflow-hidden flex flex-col"
      >
        <div className="h-px w-full bg-[#00E599]/50 shrink-0" />
        {/* Compact 42px Cinema Modal Header */}
        <div className="flex items-center justify-between gap-3 px-3.5 h-[42px] bg-[#0C0C0E] border-b border-[#1D1D22] text-zinc-100 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileIcon category={entry.category} ext={entry.ext} size="xs" />
            <div className="min-w-0">
              <div className="text-[12.5px] font-semibold truncate leading-tight">{entry.name}</div>
              <div className="text-[9.5px] font-mono-code text-zinc-500 truncate leading-tight">
                {formatBytes(entry.size)} · {entry.path}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {entry.category === 'image' && (
              <>
                <button
                  onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                  className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] flex items-center justify-center"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
                  className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] flex items-center justify-center"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => setRotation((r) => (r + 90) % 360)}
                  className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] flex items-center justify-center"
                  title="Rotate 90°"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            {onOpenEditor && ['code', 'text', 'subtitle'].includes(entry.category) && (
              <button
                onClick={() => {
                  onClose();
                  onOpenEditor(entry);
                }}
                className="h-6.5 px-2.5 rounded-[5px] bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B] text-[11px] font-semibold flex items-center gap-1"
              >
                <Edit3 className="w-3 h-3" /> Edit
              </button>
            )}

            {onShare && (
              <button
                onClick={() => onShare(entry)}
                className="hidden sm:flex h-6.5 px-2.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-200 text-[11px] font-medium items-center gap-1"
              >
                <Link2 className="w-3 h-3" /> Share
              </button>
            )}

            <a
              href={dlUrl}
              className="h-6.5 px-2.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-200 text-[11px] font-medium flex items-center gap-1"
            >
              <Download className="w-3 h-3" />
              <span className="hidden sm:inline">Download</span>
            </a>

            <button
              onClick={onClose}
              className="w-6.5 h-6.5 rounded-[5px] bg-[#111114] border border-[#26262E] hover:bg-[#18181D] text-zinc-400 hover:text-zinc-100 flex items-center justify-center"
              title="Close (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Preview Stage Body */}
        <div className="flex-1 overflow-hidden flex items-center justify-center bg-black relative min-h-[380px]">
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
                className="max-w-full max-h-full object-contain transition-transform duration-150 rounded-md"
              />
              {gallery.length > 1 && onSelectEntry && (
                <>
                  <button
                    onClick={() => onSelectEntry(gallery[(galleryIdx - 1 + gallery.length) % gallery.length])}
                    className="absolute left-4 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/75 border border-white/15 text-white hover:bg-black"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    onClick={() => onSelectEntry(gallery[(galleryIdx + 1) % gallery.length])}
                    className="absolute right-4 top-1/2 -translate-y-1/2 p-2 rounded-full bg-black/75 border border-white/15 text-white hover:bg-black"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </>
              )}
            </div>
          ) : entry.category === 'audio' ? (
            <div className="p-8 flex flex-col items-center gap-5 w-full max-w-md">
              <FileIcon category="audio" ext={entry.ext} size="lg" />
              <div className="text-center">
                <div className="text-[14px] font-semibold text-zinc-100">{entry.name}</div>
                <div className="font-mono-code text-[11px] text-zinc-500 mt-1">{formatBytes(entry.size)} · HTTP Range Stream</div>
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
            <div className="p-8 flex flex-col items-center gap-3.5 text-center text-zinc-300">
              <FileIcon category={entry.category} ext={entry.ext} size="lg" />
              <div className="text-[13px] font-semibold">{entry.name}</div>
              <p className="text-[11.5px] text-zinc-500 max-w-sm">
                Inline preview is not available for this binary format. Download the file directly to open it locally.
              </p>
              <a
                href={dlUrl}
                className="h-8 px-3.5 rounded-md bg-[#FAFAFA] hover:bg-[#E4E4E7] text-[#09090B] text-[11.5px] font-semibold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Download ({formatBytes(entry.size)})
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
