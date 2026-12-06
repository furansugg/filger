import { describe, expect, test } from 'bun:test';
import { formatBitrate, formatBytes, formatDuration } from './format';

describe('format utilities', () => {
  test('formatBytes formats SI/IEC sizes cleanly', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.00 KB');
    expect(formatBytes(15 * 1024 * 1024)).toBe('15.0 MB');
    expect(formatBytes(4.82 * 1024 * 1024 * 1024)).toBe('4.82 GB');
  });

  test('formatDuration handles seconds, minutes, and hours', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(65)).toBe('01:05');
    expect(formatDuration(8045)).toBe('02:14:05');
  });

  test('formatBitrate displays kbps and Mbps', () => {
    expect(formatBitrate(600)).toBe('600 kbps');
    expect(formatBitrate(2500)).toBe('2.5 Mbps');
  });
});
