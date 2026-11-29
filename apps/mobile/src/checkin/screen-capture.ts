// Lazy screen-capture guard for CheckinPanel (E-05, app half). Loads expo-screen-capture only
// when CheckinPanel mounts, calls preventScreenCaptureAsync so screenshots and the Recents
// snapshot are blocked while the panel is mounted, and calls allowScreenCaptureAsync on unmount.

import { MissingDevelopmentBuildError } from "./dev-build.ts";

interface ScreenCaptureModule {
  preventScreenCaptureAsync(key?: string): Promise<void>;
  allowScreenCaptureAsync(key?: string): Promise<void>;
}

let nextGuardId = 0;

export async function acquireScreenCaptureBlock(): Promise<
  () => Promise<void>
> {
  let mod: Partial<ScreenCaptureModule>;
  try {
    mod = (await import("expo-screen-capture")) as Partial<ScreenCaptureModule>;
  } catch (err) {
    throw new MissingDevelopmentBuildError("expo-screen-capture", err);
  }
  if (
    typeof mod.preventScreenCaptureAsync !== "function" ||
    typeof mod.allowScreenCaptureAsync !== "function"
  ) {
    throw new MissingDevelopmentBuildError("expo-screen-capture");
  }
  const key = `limen-checkin-${++nextGuardId}`;
  try {
    await mod.preventScreenCaptureAsync(key);
  } catch (err) {
    throw new MissingDevelopmentBuildError("expo-screen-capture", err);
  }
  const allow = mod.allowScreenCaptureAsync;
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    await allow(key);
  };
}
