/* Local test-only environment. Real values are inserted by protected GitHub Actions. */
declare namespace Cloudflare {
  interface Env extends import("./src/types.ts").Env {}
}
