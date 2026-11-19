import { describe, expect, it } from 'vitest';
import type { AttendanceSettings } from './api';
import { areaM2, areaStatus, contains, distanceToEdgeM, perimeterM, selfIntersects, type LatLng } from './geo';

// The same ~100 m square around รพ.สีชมพู as the server tests.
const C: LatLng = [16.797, 102.1872];
const mLat = (m: number) => m / 111320;
const mLng = (m: number) => m / (111320 * Math.cos((C[0] * Math.PI) / 180));
const sq: LatLng[] = [
  [C[0] + mLat(50), C[1] - mLng(50)],
  [C[0] + mLat(50), C[1] + mLng(50)],
  [C[0] - mLat(50), C[1] + mLng(50)],
  [C[0] - mLat(50), C[1] - mLng(50)],
];
const east = (m: number): LatLng => [C[0], C[1] + mLng(m)];

const base: AttendanceSettings = {
  workStart: '08:00',
  workEnd: '17:00',
  graceMinutes: 5,
  workdays: [1, 2, 3, 4, 5],
  allowedNetworks: [],
  officeLat: null,
  officeLng: null,
  officeRadiusM: 0,
  areaMode: 'none',
  areaPolygon: [],
  areaMarginM: 20,
  photoRequired: false,
  faceRequired: false,
  faceThreshold: 80,
};
const at = (p: LatLng, accuracy = 10) => ({ lat: p[0], lng: p[1], accuracy });

describe('area geometry', () => {
  it('tells inside from outside and measures to the edge', () => {
    expect(contains(sq, C)).toBe(true);
    expect(contains(sq, east(100))).toBe(false);
    expect(distanceToEdgeM(sq, east(100))).toBeGreaterThan(45);
    expect(distanceToEdgeM(sq, east(100))).toBeLessThan(55);
    expect(distanceToEdgeM(sq, east(50))).toBeLessThan(1);
  });
  it('measures area and perimeter like a map tool', () => {
    expect(areaM2(sq)).toBeGreaterThan(9800);
    expect(areaM2(sq)).toBeLessThan(10200);
    expect(perimeterM(sq)).toBeGreaterThan(395);
    expect(perimeterM(sq)).toBeLessThan(405);
  });
  it('detects a crossing boundary', () => {
    expect(selfIntersects(sq)).toBe(false);
    expect(selfIntersects([sq[0], sq[2], sq[1], sq[3]])).toBe(true);
  });
});

describe('clock-in button state', () => {
  const poly = { ...base, areaMode: 'polygon' as const, areaPolygon: sq };
  it('is free when no area is set', () => {
    expect(areaStatus(base, null).kind).toBe('free');
  });
  it('waits for a GPS fix', () => {
    expect(areaStatus(poly, null).kind).toBe('waiting');
  });
  it('opens inside the boundary and within the margin', () => {
    expect(areaStatus(poly, at(C)).kind).toBe('inside');
    expect(areaStatus(poly, at(east(60))).kind).toBe('inside');
  });
  it('stays closed outside and says how far', () => {
    const s = areaStatus(poly, at(east(100), 5000));
    expect(s.kind).toBe('outside');
    expect(s.distanceM).toBeGreaterThan(45);
    expect(s.distanceM).toBeLessThan(55);
  });
  it('keeps the circle rule (radius + accuracy up to 100 m)', () => {
    const circle = { ...base, areaMode: 'circle' as const, officeLat: C[0], officeLng: C[1], officeRadiusM: 100 };
    expect(areaStatus(circle, at(east(150), 60)).kind).toBe('inside');
    expect(areaStatus(circle, at(east(250), 500)).kind).toBe('outside');
  });
});
