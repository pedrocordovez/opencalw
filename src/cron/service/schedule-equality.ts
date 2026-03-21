import type { CronJob } from "../types.js";

export function schedulesEqual(a: CronJob["schedule"], b: CronJob["schedule"]): boolean {
  if (a.kind !== b.kind) {
    return false;
  }
  if (a.kind === "at" && b.kind === "at") {
    return a.at === b.at;
  }
  if (a.kind === "every" && b.kind === "every") {
    return a.everyMs === b.everyMs && a.anchorMs === b.anchorMs;
  }
  if (a.kind === "cron" && b.kind === "cron") {
    return a.expr === b.expr && a.tz === b.tz && a.staggerMs === b.staggerMs;
  }
  return false;
}
