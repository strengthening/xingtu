/**
 * URL state tests.
 *
 * A shared link has to reproduce the view exactly, including the coordinates
 * that belong to a named site.
 */

import { describe, expect, it } from 'vitest';
import { SITES, defaultState, stateFromUrl, stateToUrl } from '../src/state';

describe('stateFromUrl', () => {
  it('starts from the Shanghai default when the link is empty', () => {
    const state = stateFromUrl('', new Date('2026-12-14T12:00:00Z'));
    expect(state.siteId).toBe('shanghai');
    expect(state.latitude).toBeCloseTo(31.23, 6);
    expect(state.longitude).toBeCloseTo(121.47, 6);
    expect(state.fov).toBe(90);
  });

  it('takes the coordinates of a named site', () => {
    const paranal = SITES.find((site) => site.id === 'paranal')!;
    const state = stateFromUrl('?site=paranal');
    expect(state.siteId).toBe('paranal');
    expect(state.latitude).toBeCloseTo(paranal.latitude, 6);
    expect(state.longitude).toBeCloseTo(paranal.longitude, 6);
    expect(state.height).toBe(paranal.height);
  });

  it('lets an explicit coordinate override the site', () => {
    const state = stateFromUrl('?site=paranal&lat=10');
    expect(state.latitude).toBeCloseTo(10, 6);
    expect(state.longitude).toBeCloseTo(-70.4, 6);
  });

  it('treats coordinates without a site as a custom location', () => {
    const state = stateFromUrl('?lat=-40&lon=20');
    expect(state.siteId).toBeNull();
    expect(state.latitude).toBeCloseTo(-40, 6);
    expect(state.longitude).toBeCloseTo(20, 6);
  });

  it('ignores malformed values', () => {
    const state = stateFromUrl('?fov=wide&az=abc&eq=1');
    expect(state.fov).toBe(90);
    expect(state.azimuth).toBe(180);
    expect(state.equatorialGrid).toBe(true);
  });

  it('reads the instant from an ISO date', () => {
    const state = stateFromUrl('?date=2026-07-15T04:00:00Z');
    expect(new Date(state.jdUtc * 86400000 - 2440587.5 * 86400000).toISOString()).toBe(
      '2026-07-15T04:00:00.000Z',
    );
  });
});

describe('stateToUrl', () => {
  it('round-trips a view, a site and an instant', () => {
    const base = defaultState(new Date('2026-07-15T04:00:00Z'));
    const state = {
      ...base,
      siteId: 'paranal',
      latitude: -24.63,
      longitude: -70.4,
      height: 2635,
      azimuth: 249.6,
      altitude: 74.9,
      fov: 20,
      timeRate: 0,
      culture: 'chinese',
      equatorialGrid: true,
    };
    const restored = stateFromUrl(stateToUrl(state));
    expect(restored.siteId).toBe('paranal');
    expect(restored.latitude).toBeCloseTo(state.latitude, 6);
    expect(restored.longitude).toBeCloseTo(state.longitude, 6);
    expect(restored.azimuth).toBeCloseTo(state.azimuth, 6);
    expect(restored.altitude).toBeCloseTo(state.altitude, 6);
    expect(restored.fov).toBeCloseTo(state.fov, 6);
    expect(restored.timeRate).toBe(0);
    expect(restored.culture).toBe('chinese');
    expect(restored.equatorialGrid).toBe(true);
    expect(restored.jdUtc).toBeCloseTo(state.jdUtc, 6);
  });

  it('omits everything left at its default', () => {
    const query = stateToUrl(defaultState(new Date('2026-12-14T12:00:00Z')));
    const params = new URLSearchParams(query);
    expect([...params.keys()]).toEqual(['date']);
  });
});
