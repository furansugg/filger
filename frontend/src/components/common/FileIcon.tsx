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
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export function FileIcon({ category, ext, size = 'md' }: FileIconProps) {
  const boxCls =
    size === 'xs'
      ? 'w-5 h-5 rounded'
      : size === 'sm'
        ? 'w-6 h-6 rounded-[5px]'
        : size === 'lg'
          ? 'w-10 h-10 rounded-lg'
          : 'w-7 h-7 rounded-md';
  const icCls =
    size === 'xs'
      ? 'w-3 h-3'
      : size === 'sm'
        ? 'w-3.5 h-3.5'
        : size === 'lg'
          ? 'w-5 h-5'
          : 'w-3.5 h-3.5';

  switch (category) {
    case 'folder':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-amber-500/12 text-amber-400 border border-amber-500/25 shrink-0`}>
          <Folder className={`${icCls} fill-amber-400/25`} />
        </div>
      );
    case 'video':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-violet-500/12 text-violet-400 border border-violet-500/25 shrink-0`}>
          <Play className={`${icCls} fill-violet-400`} />
        </div>
      );
    case 'image':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-sky-500/12 text-sky-400 border border-sky-500/25 shrink-0`}>
          <FileImage className={icCls} />
        </div>
      );
    case 'code':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-cyan-500/12 text-cyan-400 border border-cyan-500/25 shrink-0`}>
          <FileCode2 className={icCls} />
        </div>
      );
    case 'pdf':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-rose-500/12 text-rose-400 border border-rose-500/25 shrink-0`}>
          <span className="font-mono-code font-bold text-[8.5px] tracking-tight">PDF</span>
        </div>
      );
    case 'archive':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-orange-500/12 text-orange-400 border border-orange-500/25 shrink-0`}>
          <FileArchive className={icCls} />
        </div>
      );
    case 'audio':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-emerald-500/12 text-emerald-400 border border-emerald-500/25 shrink-0`}>
          <FileAudio className={icCls} />
        </div>
      );
    case 'subtitle':
      return (
        <div className={`${boxCls} flex items-center justify-center bg-emerald-500/12 text-[var(--accent)] border border-[var(--accent-border)] shrink-0`}>
          <Subtitles className={icCls} />
        </div>
      );
    default:
      return (
        <div className={`${boxCls} flex items-center justify-center bg-[var(--bg-hover)] text-[var(--text-secondary)] border border-[var(--border-subtle)] shrink-0`}>
          {ext && ext.length <= 5 ? (
            <span className="font-mono-code font-bold text-[8px] uppercase">{ext.replace('.', '')}</span>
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
      return 'Archive';
    case 'subtitle':
      return 'Subtitle';
    case 'code':
      return `${(ext || '').replace('.', '').toUpperCase() || 'Code'} Source`;
    case 'text':
      return 'Text';
    default:
      return 'File';
  }
}
