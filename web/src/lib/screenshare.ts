// A shared screen is mostly text: keep it sharp rather than smooth.
// LiveKit's default sends 1080p at 2.5 Mbps (and 30 fps capture), plus a
// 960×540 copy for small pictures and weak links.
//
// Measured on the test server (2569-12-04): a 1440p capture, or a 720p small
// copy, makes the server serve the small copy to ordinary-sized pictures and
// the browser then never sends the full one; keep 1080p and the default copy.
import type { AdaptiveStreamSettings, ScreenShareCaptureOptions, TrackPublishDefaults } from 'livekit-client';

/** Capture: up to 1080p, 15 frames a second, tuned for detail (text and lines). */
export const SCREEN_CAPTURE: ScreenShareCaptureOptions = {
  audio: true,
  selfBrowserSurface: 'include',
  contentHint: 'detail',
  resolution: { width: 1920, height: 1080, frameRate: 15 },
};

/** Sending: more room for detail in the full picture (3.5 Mbps, up from 2.5). */
export const SCREEN_PUBLISH: TrackPublishDefaults = {
  screenShareEncoding: { maxBitrate: 3_500_000, maxFramerate: 15 },
};

/**
 * Receiving: ask for pictures by the screen's real pixels, so a laptop at
 * 125–150% gets the full shared screen in a mid-sized picture instead of the
 * small copy blown up.
 */
export const ADAPTIVE: AdaptiveStreamSettings = { pixelDensity: 'screen' };
