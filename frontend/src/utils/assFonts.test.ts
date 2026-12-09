import { describe, expect, test } from 'bun:test';
import type { SubtitleFont } from '../api/types';
import { extractAssFontNames, matchAssFonts, toCssFontFamilyString } from './assFonts';

describe('extractAssFontNames', () => {
  test('extracts style Fontname and inline \\fn override fonts including vertical @ and CJK', () => {
    const script = `\uFEFF[Script Info]
Title: Font Test
ScriptType: v4.00+

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic
Style: Default,Gandhi Sans,54,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0
Style: Sign,Cronos Pro Semibold,48,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0
Style: Vertical,@MS Gothic,40,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,0,0

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Hello, {\\fnBebas Neue\\b1}WORLD{\\fn}!
Dialogue: 0,0:00:05.00,0:00:08.00,Default,,0,0,0,,{\\an8\\fn小塚ゴシック Pr6N}Japanese Sign
Dialogue: 0,0:00:09.00,0:00:11.00,Default,,0,0,0,,{\\fn28 Days Later\\fs60}Title Card
`;

    const names = extractAssFontNames(script);
    expect(names).toEqual([
      'Gandhi Sans',
      'Cronos Pro Semibold',
      '@MS Gothic',
      'Bebas Neue',
      '小塚ゴシック Pr6N',
      '28 Days Later',
    ]);
  });
});

describe('matchAssFonts', () => {
  const fonts: SubtitleFont[] = [
    {
      id: '/Anime/Fonts/GandhiSans-Regular.otf',
      fileName: 'GandhiSans-Regular.otf',
      relPath: '/Anime/Fonts/GandhiSans-Regular.otf',
      format: 'otf',
      families: ['Gandhi Sans'],
      fullNames: ['Gandhi Sans Regular'],
      postScriptNames: ['GandhiSans-Regular'],
      weight: 400,
      italic: false,
    },
    {
      id: '/Anime/Fonts/GandhiSans-Bold.otf',
      fileName: 'GandhiSans-Bold.otf',
      relPath: '/Anime/Fonts/GandhiSans-Bold.otf',
      format: 'otf',
      families: ['Gandhi Sans'],
      fullNames: ['Gandhi Sans Bold'],
      postScriptNames: ['GandhiSans-Bold'],
      weight: 700,
      italic: false,
    },
    {
      id: '/Anime/Fonts/CronosPro-Semibold.otf',
      fileName: 'CronosPro-Semibold.otf',
      relPath: '/Anime/Fonts/CronosPro-Semibold.otf',
      format: 'otf',
      families: ['Cronos Pro Semibold', 'Cronos Pro'],
      fullNames: ['Cronos Pro Semibold'],
      postScriptNames: ['CronosPro-Semibold'],
      weight: 600,
      italic: false,
    },
    {
      id: '/Anime/Fonts/msgothic.ttc#0',
      fileName: 'msgothic.ttc',
      relPath: '/Anime/Fonts/msgothic.ttc',
      format: 'ttc',
      collectionIndex: 0,
      families: ['MS Gothic', 'ＭＳ ゴシック'],
      weight: 400,
      italic: false,
    },
    {
      id: '/Anime/Fonts/BebasNeue.woff2',
      fileName: 'BebasNeue.woff2',
      relPath: '/Anime/Fonts/BebasNeue.woff2',
      format: 'woff2',
      families: ['BebasNeue'],
      weight: 400,
      italic: false,
    },
  ];

  test('matches multi-weight families, full names, vertical @ prefix, compact names, and reports missing', () => {
    const res = matchAssFonts(
      ['Gandhi Sans', 'Gandhi Sans Bold', 'Cronos Pro Semibold', '@MS Gothic', 'Bebas Neue', 'MissingFont'],
      fonts,
    );

    expect(res.missing).toEqual(['MissingFont']);
    expect(res.matched).toHaveLength(5);

    const gandhi = res.matched.find((m) => m.requestedName === 'Gandhi Sans');
    expect(gandhi?.fonts).toHaveLength(2);

    const gandhiBold = res.matched.find((m) => m.requestedName === 'Gandhi Sans Bold');
    expect(gandhiBold?.fonts).toHaveLength(1);
    expect(gandhiBold?.fonts[0].weight).toBe(700);

    const vertical = res.matched.find((m) => m.requestedName === '@MS Gothic');
    expect(vertical?.fonts[0].collectionIndex).toBe(0);

    const bebas = res.matched.find((m) => m.requestedName === 'Bebas Neue');
    expect(bebas?.fonts[0].format).toBe('woff2');
  });

  test('quotes special CSS font family names safely', () => {
    expect(toCssFontFamilyString('@MS Gothic')).toBe('"@MS Gothic"');
    expect(toCssFontFamilyString('28 Days Later')).toBe('"28 Days Later"');
  });
});
