import type { SubtitleFont } from '../api/types';

export interface MatchedAssFontFamily {
  requestedName: string;
  fonts: SubtitleFont[];
}

export interface AssFontMatchResult {
  requested: string[];
  matched: MatchedAssFontFamily[];
  missing: string[];
}

export function normalizeAssFontKey(name: string): string {
  return name.trim().replace(/^@+/, '').replace(/\s+/g, ' ').toLowerCase();
}

export function compactAssFontKey(name: string): string {
  return normalizeAssFontKey(name).replace(/[\s\-_]+/g, '');
}

export function toCssFontFamilyString(name: string): string {
  const escaped = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Extracts every unique font family referenced in an ASS/SSA script,
 * covering both [V4+ Styles]/[V4 Styles] Fontname columns and inline {\fn...} override tags.
 */
export function extractAssFontNames(assContent: string): string[] {
  const cleaned = assContent.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = cleaned.split('\n');

  let section = '';
  let styleFontIdx = 1;
  let eventTextIdx = 9;

  const seen = new Set<string>();
  const names: string[] = [];

  const pushName = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    names.push(trimmed);
  };

  const overrideBlockRe = /\{([^}]*)\}/g;
  const fnTagRe = /\\fn([^\\}\r\n]+)/g;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith(';')) continue;

    if (line.startsWith('[') && line.endsWith(']')) {
      section = line.slice(1, -1).trim().toLowerCase();
      continue;
    }

    if (section === 'v4+ styles' || section === 'v4 styles') {
      if (line.startsWith('Format:')) {
        const cols = line
          .slice('Format:'.length)
          .split(',')
          .map((c) => c.trim().toLowerCase());
        const idx = cols.indexOf('fontname');
        if (idx >= 0) styleFontIdx = idx;
      } else if (line.startsWith('Style:')) {
        const fields = line.slice('Style:'.length).split(',');
        if (fields.length > styleFontIdx) {
          pushName(fields[styleFontIdx]);
        }
      }
      continue;
    }

    if (section === 'events') {
      if (line.startsWith('Format:')) {
        const cols = line
          .slice('Format:'.length)
          .split(',')
          .map((c) => c.trim().toLowerCase());
        const idx = cols.indexOf('text');
        if (idx >= 0) eventTextIdx = idx;
      } else if (line.startsWith('Dialogue:')) {
        const payload = line.slice('Dialogue:'.length);
        let textPart = '';
        let commas = 0;
        for (let i = 0; i < payload.length; i++) {
          if (payload[i] === ',') {
            commas++;
            if (commas === eventTextIdx) {
              textPart = payload.slice(i + 1);
              break;
            }
          }
        }
        if (!textPart || !textPart.includes('\\fn')) continue;

        overrideBlockRe.lastIndex = 0;
        let blockMatch: RegExpExecArray | null;
        while ((blockMatch = overrideBlockRe.exec(textPart)) !== null) {
          const tags = blockMatch[1];
          if (!tags.includes('\\fn')) continue;
          fnTagRe.lastIndex = 0;
          let fnMatch: RegExpExecArray | null;
          while ((fnMatch = fnTagRe.exec(tags)) !== null) {
            pushName(fnMatch[1]);
          }
        }
      }
    }
  }

  return names;
}

function fileStemOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/**
 * Matches font names referenced in an ASS script against discovered external font files.
 * Priority: exact Family (NameID 1/16) -> exact Full/PostScript Name -> compact (no space/dash) -> filename stem.
 */
export function matchAssFonts(requestedNames: string[], availableFonts: SubtitleFont[]): AssFontMatchResult {
  if (requestedNames.length === 0) {
    return { requested: [], matched: [], missing: [] };
  }
  if (availableFonts.length === 0) {
    return { requested: requestedNames, matched: [], missing: [...requestedNames] };
  }

  const byFamilyNorm = new Map<string, SubtitleFont[]>();
  const byFullNorm = new Map<string, SubtitleFont[]>();
  const byFamilyCompact = new Map<string, SubtitleFont[]>();
  const byFullCompact = new Map<string, SubtitleFont[]>();
  const byStemCompact = new Map<string, SubtitleFont[]>();

  const addIndex = (map: Map<string, SubtitleFont[]>, key: string, font: SubtitleFont) => {
    if (!key) return;
    const list = map.get(key);
    if (!list) {
      map.set(key, [font]);
    } else if (!list.some((f) => f.id === font.id)) {
      list.push(font);
    }
  };

  for (const font of availableFonts) {
    for (const fam of font.families || []) {
      addIndex(byFamilyNorm, normalizeAssFontKey(fam), font);
      addIndex(byFamilyCompact, compactAssFontKey(fam), font);
    }
    for (const full of font.fullNames || []) {
      addIndex(byFullNorm, normalizeAssFontKey(full), font);
      addIndex(byFullCompact, compactAssFontKey(full), font);
    }
    for (const ps of font.postScriptNames || []) {
      addIndex(byFullNorm, normalizeAssFontKey(ps), font);
      addIndex(byFullCompact, compactAssFontKey(ps), font);
    }
    const stem = fileStemOf(font.fileName);
    addIndex(byStemCompact, compactAssFontKey(stem), font);
  }

  const matched: MatchedAssFontFamily[] = [];
  const missing: string[] = [];

  for (const req of requestedNames) {
    const norm = normalizeAssFontKey(req);
    const compact = compactAssFontKey(req);
    const hits =
      byFamilyNorm.get(norm) ||
      byFullNorm.get(norm) ||
      byFamilyCompact.get(compact) ||
      byFullCompact.get(compact) ||
      byStemCompact.get(compact);

    if (hits && hits.length > 0) {
      matched.push({ requestedName: req, fonts: hits });
    } else {
      missing.push(req);
    }
  }

  return { requested: requestedNames, matched, missing };
}

export function mergeSubtitleFonts(...lists: (SubtitleFont[] | undefined)[]): SubtitleFont[] {
  const out: SubtitleFont[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!list) continue;
    for (const f of list) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
    }
  }
  return out;
}
