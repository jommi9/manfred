type SharpModule = typeof import("sharp");
type Sharp = SharpModule["default"];

let pending: Promise<Sharp> | undefined;

/**
 * Lazy-loads `sharp` (libvips) on first image operation so the daemon does not
 * load native image libraries at startup, and disables libvips's native C++
 * pixel/file cache while bounding worker thread arenas.
 */
export function loadSharp(): Promise<Sharp> {
  pending ??= import("sharp")
    .then(({ default: sharp }) => {
      // Disabling cache releases file handles on Windows and avoids keeping
      // libvips's 50 MB native pixel cache resident outside V8.
      sharp.cache(false);
      sharp.concurrency(2);
      return sharp;
    })
    .catch((cause) => {
      pending = undefined;
      throw cause;
    });
  return pending;
}
