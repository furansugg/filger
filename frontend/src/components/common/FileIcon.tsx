import {
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  Play,
  Subtitles,
} from 'lucide-react';
import type { FileCategory } from '../../api/types';

interface FileIconProps {
  category: FileCategory;
  ext?: string;
  size?: 'sm' | 'md' | 'lg';
}

export function FileIcon({ category, ext, size = 'md' }: FileIconProps) {
  const boxCls =
    size === 'sm'
      ? 'w-7 h-7 rounded-md'
      : size === 'lg'
        ? 'w-12 h-12 rounded-xl'
        : 'w-8 h-8 rounded-lg';
  const icCls = size === 'sm' ? 'w-3.5 h-3.5' : size === 'lg' ? 'w-6 h-6' : 'w-4 h-4';

  switch (category) {
    case 'folder':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-amber-500/15 text-amber-500 border border-amber-500/25 shrink-0`}>
          <Folder className={`${icCls} fill-amber-500/30`} />
        </div>
      );
    case 'video':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-purple-500/15 text-purple-400 border border-purple-500/30 shrink-0`}>
          <Play className={`${icCls} fill-purple-400`} />
        </div>
      );
    case 'image':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-emerald-500/15 text-emerald-400 border border-emerald-500/25 shrink-0`}>
          <FileImage className={icCls} />
        </div>
      );
    case 'code':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-sky-500/15 text-sky-400 border border-sky-500/25 shrink-0`}>
          <FileCode2 className={icCls} />
        </div>
      );
    case 'pdf':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-rose-500/15 text-rose-400 border border-rose-500/30 shrink-0`}>
          <span className="font-bold text-[10px] tracking-tight">PDF</span>
        </div>
      );
    case 'archive':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-orange-500/15 text-orange-400 border border-orange-500/25 shrink-0`}>
          <FileArchive className={icCls} />
        </div>
      );
    case 'audio':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-pink-500/15 text-pink-400 border border-pink-500/25 shrink-0`}>
          <FileAudio className={icCls} />
        </div>
      );
    case 'subtitle':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-slate-500/15 text-slate-400 border border-slate-500/25 shrink-0`}>
          <Subtitles className={icCls} />
        </div>
      );
    default:
      return (
        <div className={`${boxCls} flex items-center justify-center bg-slate-500/10 text-slate-400 border border-[var(--border-subtle)] shrink-0`}>
          {ext && ext.length <= 5 ? (
            <span className="font-mono-code font-bold text-[9px] uppercase">{ext.replace('.', '')}</span>
          ) : (
            <FileText className={icCls} />
          )}
        </div>
      );
  }
}

export function categoryLabel(category: FileCategory, ext?: string): string {
  switch (category) {
    case 'folder':
      return 'Folder';
    case 'video':
      return `${(ext || '').replace('.', '').toUpperCase() || 'Video'} Video`;
    case 'image':
      return `${(ext || '').replace('.', '').toUpperCase() || 'Image'} Image`;
    case 'audio':
      return `${(ext || '').replace('.', '').toUpperCase() || 'Audio'} Audio`;
    case 'pdf':
      return 'PDF Document';
    case 'archive':
      return 'ZIP Archive';
    case 'subtitle':
      return 'Subtitle';
    case 'code':
      return `${(ext || '').replace('.', '').toUpperCase() || 'Code'} Source`;
    case 'text':
      return 'Text Document';
    default:
      return 'File';
  }
}
