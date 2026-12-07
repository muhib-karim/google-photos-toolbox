import { describe, expect, it } from 'vitest';
import { formatParsedDate, parseDateFromFilename } from '../src/engine/date-parser';

describe('parseDateFromFilename', () => {
  it('fixes GPTK midnight/zero hour and zero minute parsing bug', () => {
    const p1 = parseDateFromFilename('2023-05-15-00-30-45.jpg');
    expect(p1).not.toBeNull();
    expect(p1).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      millisecond: 0,
      hasTime: true,
    });
    expect(formatParsedDate(p1!)).toBe('2023-05-15 00:30:45');

    const p2 = parseDateFromFilename('2023-05-15-00-00-45.png');
    expect(p2).toMatchObject({ hour: 0, minute: 0, second: 45, hasTime: true });
    expect(formatParsedDate(p2!)).toBe('2023-05-15 00:00:45');

    const p3 = parseDateFromFilename('2023-05-15-14-00-05.heic');
    expect(p3).toMatchObject({ hour: 14, minute: 0, second: 5, hasTime: true });

    const p4 = parseDateFromFilename('2023-05-15-00-00-00.jpg');
    expect(p4).toMatchObject({ hour: 0, minute: 0, second: 0, hasTime: true });
  });

  it('parses all common camera, Pixel, WhatsApp, Screenshot, and exiftool patterns', () => {
    // YYYYMMDD_HHMMSS
    expect(parseDateFromFilename('IMG_20230515_143045.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 14,
      minute: 30,
      second: 45,
      hasTime: true,
    });

    // PXL_YYYYMMDD_HHMMSSmmm (Google Pixel)
    expect(parseDateFromFilename('PXL_20230515_003045123.MP.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      millisecond: 123,
      hasTime: true,
    });

    // Screenshot_YYYYMMDD-HHMMSS
    expect(parseDateFromFilename('Screenshot_20230515-003045_Chrome.png')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      hasTime: true,
    });

    // Screenshot with separated ms
    expect(parseDateFromFilename('Screenshot_2023-05-15-00-30-45-789_com.app.png')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      millisecond: 789,
      hasTime: true,
    });

    // IMG-YYYYMMDD-WAxxxx (WhatsApp)
    const wa = parseDateFromFilename('IMG-20230515-WA0042.jpg');
    expect(wa).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 0,
      second: 0,
      hasTime: false,
    });
    expect(formatParsedDate(wa!)).toBe('2023-05-15');

    // YYYY_MM_DD
    expect(parseDateFromFilename('vacation_2023_05_15_edit.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hasTime: false,
    });

    // YYYYMMDD
    expect(parseDateFromFilename('20230515.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hasTime: false,
    });

    // YYYYMMDDHHMMSS (14 digits)
    expect(parseDateFromFilename('VID20230515003045.mp4')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      hasTime: true,
    });
  });

  it('parses ISO-8601 timestamps including timezone offsets and avoids false Z match', () => {
    const utc = parseDateFromFilename('2023-05-15T00:30:45Z.jpg');
    expect(utc).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      timezoneOffsetMinutes: 0,
      timestampMs: Date.parse('2023-05-15T00:30:45Z'),
    });
    expect(formatParsedDate(utc!)).toBe('2023-05-15 00:30:45Z');

    const tz = parseDateFromFilename('photo_2023-05-15T14:30:45.250+02:00.jpg');
    expect(tz).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 14,
      minute: 30,
      second: 45,
      millisecond: 250,
      timezoneOffsetMinutes: 120,
      timestampMs: Date.parse('2023-05-15T14:30:45.250+02:00'),
    });
    expect(formatParsedDate(tz!)).toBe('2023-05-15 14:30:45+02:00');

    const negTz = parseDateFromFilename('2023-05-15T14:30:45-05:30.jpg');
    expect(negTz?.timezoneOffsetMinutes).toBe(-330);
    expect(formatParsedDate(negTz!)).toBe('2023-05-15 14:30:45-05:30');

    // Should NOT treat "Z" in "Zoom" as UTC timezone suffix
    const zoom = parseDateFromFilename('2023-05-15T14:30:45Zoom.jpg');
    expect(zoom).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 14,
      minute: 30,
      second: 45,
      timezoneOffsetMinutes: null,
    });
  });

  it('parses 13-digit epoch ms timestamps in [2000..2100) and rejects out-of-range values', () => {
    const expectedMs = Date.UTC(2023, 4, 15, 14, 30, 45, 123);
    const parsed = parseDateFromFilename(`FB_IMG_${expectedMs}.jpg`);
    expect(parsed).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 14,
      minute: 30,
      second: 45,
      millisecond: 123,
      timezoneOffsetMinutes: 0,
      timestampMs: expectedMs,
      hasTime: true,
    });

    // Out-of-range 13-digit numbers
    expect(parseDateFromFilename('0946684799999.jpg')).toBeNull(); // 1999-12-31T23:59:59.999Z
    expect(parseDateFromFilename('4102444800000.jpg')).toBeNull(); // 2100-01-01T00:00:00.000Z
    expect(parseDateFromFilename('9999999999999.jpg')).toBeNull();
  });

  it('validates leap years, strips directory paths, skips invalid prefix matches, and rejects junk', () => {
    expect(parseDateFromFilename('2024-02-29.jpg')).toMatchObject({
      year: 2024,
      month: 2,
      day: 29,
    });
    expect(parseDateFromFilename('2000-02-29.jpg')).toMatchObject({
      year: 2000,
      month: 2,
      day: 29,
    });
    expect(parseDateFromFilename('2023-02-29.jpg')).toBeNull();
    expect(parseDateFromFilename('1900-02-29.jpg')).toBeNull();
    expect(parseDateFromFilename('2023-04-31.jpg')).toBeNull();
    expect(parseDateFromFilename('2023-13-01.jpg')).toBeNull();
    expect(parseDateFromFilename('2023-05-15-25-00-00.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hasTime: false,
    });

    // Strips path prefixes cleanly
    expect(parseDateFromFilename('/DCIM/Camera/IMG_20230515_003045.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
    });
    expect(parseDateFromFilename('C:\\Photos\\PXL_20230515_003045123.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
      millisecond: 123,
    });

    // Invalid match followed by valid match
    expect(parseDateFromFilename('20239999_20230515_003045.jpg')).toMatchObject({
      year: 2023,
      month: 5,
      day: 15,
      hour: 0,
      minute: 30,
      second: 45,
    });

    // Non-date filenames
    expect(parseDateFromFilename('')).toBeNull();
    expect(parseDateFromFilename('IMG_1234.jpg')).toBeNull();
    expect(parseDateFromFilename('DSC00421.ARW')).toBeNull();
    expect(parseDateFromFilename('vacation_photo.png')).toBeNull();
  });
});
