// Development-build requirement message and error for native modules outside Expo Go's built-in
// set (E-05, app half). Every such native module is loaded lazily inside the action that needs it
// and surfaces this message when absent from the host runtime.

export const DEVELOPMENT_BUILD_REQUIRED_MESSAGE =
  "This needs the development build. Stock Expo Go does not include the native module required for check-in.";

export class MissingDevelopmentBuildError extends Error {
  override name = "MissingDevelopmentBuildError";
  readonly moduleName: string;

  constructor(moduleName: string, cause?: unknown) {
    super(
      DEVELOPMENT_BUILD_REQUIRED_MESSAGE,
      cause !== undefined ? { cause } : undefined,
    );
    this.moduleName = moduleName;
  }
}

export function isMissingDevelopmentBuildError(
  err: unknown,
): err is MissingDevelopmentBuildError {
  return (
    err instanceof MissingDevelopmentBuildError ||
    (typeof err === "object" &&
      err !== null &&
      (err as { name?: unknown }).name === "MissingDevelopmentBuildError")
  );
}
