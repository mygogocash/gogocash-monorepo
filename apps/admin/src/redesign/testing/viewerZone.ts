/**
 * A viewer in Manila (UTC+8), for tests of the header's zone note (review M1
 * on #5806). A test file pins it with
 *
 *   vi.mock("<path to redesign>/viewerClock", () => ({
 *     readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
 *   }));
 *
 * (the factory is hoisted, so it spells the clock out), and the note's two
 * wordings then differ in every run zone. The cells keep the run's own clock.
 */
export const MANILA_NOTE = "Times in your device's time zone (Asia/Manila)";
