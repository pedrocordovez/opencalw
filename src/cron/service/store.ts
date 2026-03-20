import fs from "node:fs";
import { parseAbsoluteTimeMs } from "../parse.js";
import { coerceFiniteScheduleNumber } from "../schedule.js";
import { normalizeStoredCronJobs } from "../store-migration.js";
import { loadCronStore, saveCronStore } from "../store.js";
import type { CronJob } from "../types.js";
import { computeJobNextRunAtMs, recordScheduleComputeError, recomputeNextRuns } from "./jobs.js";
import { schedulesEqual } from "./schedule-equality.js";
import type { CronServiceState } from "./state.js";

async function getFileMtimeMs(path: string): Promise<number | null> {
  try {
    const stats = await fs.promises.stat(path);
    return stats.mtimeMs;
  } catch {
    return null;
  }
}

function resolveExternalRepairComputeBaseMs(params: {
  nowMs: number;
  reloadedUpdatedAtMs: number;
  previousUpdatedAtMs: number;
}): number {
  const { nowMs, reloadedUpdatedAtMs, previousUpdatedAtMs } = params;
  if (!Number.isFinite(reloadedUpdatedAtMs)) {
    return nowMs;
  }
  const normalizedReloadedUpdatedAtMs = Math.max(0, Math.floor(reloadedUpdatedAtMs));
  const normalizedPreviousUpdatedAtMs = Number.isFinite(previousUpdatedAtMs)
    ? Math.max(0, Math.floor(previousUpdatedAtMs))
    : Number.NEGATIVE_INFINITY;
  if (normalizedReloadedUpdatedAtMs <= normalizedPreviousUpdatedAtMs) {
    return nowMs;
  }
  return Math.min(nowMs, normalizedReloadedUpdatedAtMs);
}

function hasPendingErrorBackoff(job: CronJob, nowMs: number): boolean {
  const nextRunAtMs = job.state.nextRunAtMs;
  if (typeof nextRunAtMs !== "number" || !Number.isFinite(nextRunAtMs) || nextRunAtMs <= nowMs) {
    return false;
  }
  const consecutiveErrors = job.state.consecutiveErrors;
  if (
    typeof consecutiveErrors !== "number" ||
    !Number.isFinite(consecutiveErrors) ||
    consecutiveErrors <= 0
  ) {
    return false;
  }
  return job.state.lastStatus === "error";
}

function shouldRepairColdLoadNextRun(params: { job: CronJob; nowMs: number }): boolean {
  const { job, nowMs } = params;
  if (!job.enabled) {
    return false;
  }
  if (typeof job.updatedAtMs !== "number" || !Number.isFinite(job.updatedAtMs)) {
    return false;
  }
  const persistedNextRunAtMs = job.state.nextRunAtMs;
  if (typeof persistedNextRunAtMs !== "number" || !Number.isFinite(persistedNextRunAtMs)) {
    return false;
  }
  const normalizedUpdatedAtMs = Math.max(0, Math.floor(job.updatedAtMs));
  // If a schedule edit happened after the persisted slot, the slot is stale
  // even when it is already overdue at startup.
  if (persistedNextRunAtMs <= nowMs) {
    return normalizedUpdatedAtMs > persistedNextRunAtMs;
  }
  if (hasPendingErrorBackoff(job, nowMs)) {
    return false;
  }
  const computeBaseMs = Math.min(nowMs, normalizedUpdatedAtMs);
  return computeBaseMs < persistedNextRunAtMs;
}

function parseAtScheduleMs(schedule: Extract<CronJob["schedule"], { kind: "at" }>): number | null {
  const legacy = schedule as { at?: string; atMs?: number | string };
  if (typeof legacy.atMs === "number" && Number.isFinite(legacy.atMs) && legacy.atMs > 0) {
    return legacy.atMs;
  }
  if (typeof legacy.atMs === "string") {
    return parseAbsoluteTimeMs(legacy.atMs);
  }
  if (typeof legacy.at === "string") {
    return parseAbsoluteTimeMs(legacy.at);
  }
  return null;
}

function shouldTreatUndefinedNextRunAsScheduleError(job: CronJob): boolean {
  if (!job.enabled) {
    return false;
  }
  if (job.schedule.kind === "every") {
    return coerceFiniteScheduleNumber(job.schedule.everyMs) === undefined;
  }
  if (job.schedule.kind === "at") {
    return parseAtScheduleMs(job.schedule) === null;
  }
  return false;
}

function repairNextRunsAfterExternalReload(params: {
  state: CronServiceState;
  previousJobs: CronJob[] | undefined;
}): boolean {
  const { state, previousJobs } = params;
  const skipRecomputeJobIds = state.skipNextReloadRepairRecomputeJobIds;
  if (!state.store) {
    return false;
  }
  if (skipRecomputeJobIds.size > 0) {
    const currentJobIds = new Set(state.store.jobs.map((job) => job.id));
    for (const jobId of skipRecomputeJobIds) {
      if (!currentJobIds.has(jobId)) {
        skipRecomputeJobIds.delete(jobId);
      }
    }
  }

  const previousById = new Map((previousJobs ?? []).map((job) => [job.id, job]));
  const now = state.deps.nowMs();
  let changed = false;

  for (const job of state.store.jobs) {
    const previous = previousById.get(job.id);
    const coldLoadRepairCandidate =
      previousJobs === undefined && shouldRepairColdLoadNextRun({ job, nowMs: now });
    const scheduleChanged = previous ? !schedulesEqual(previous.schedule, job.schedule) : false;
    const enabledChanged = previous ? previous.enabled !== job.enabled : false;
    if (!scheduleChanged && !enabledChanged && !coldLoadRepairCandidate) {
      continue;
    }

    skipRecomputeJobIds.delete(job.id);
    const computeBaseMs = coldLoadRepairCandidate
      ? Math.min(now, Math.max(0, Math.floor(job.updatedAtMs)))
      : resolveExternalRepairComputeBaseMs({
          nowMs: now,
          reloadedUpdatedAtMs: job.updatedAtMs,
          previousUpdatedAtMs: previous?.updatedAtMs ?? Number.NEGATIVE_INFINITY,
        });
    let nextRunAtMs: number | undefined;
    try {
      nextRunAtMs = job.enabled ? computeJobNextRunAtMs(job, computeBaseMs) : undefined;
      if (nextRunAtMs === undefined && shouldTreatUndefinedNextRunAsScheduleError(job)) {
        const err =
          job.schedule.kind === "every"
            ? new Error("invalid every schedule: everyMs must be a finite number")
            : new Error("invalid at schedule: at must be a valid absolute timestamp");
        if (recordScheduleComputeError({ state, job, err })) {
          changed = true;
        }
        skipRecomputeJobIds.add(job.id);
        continue;
      }
      if (job.state.scheduleErrorCount !== undefined) {
        job.state.scheduleErrorCount = undefined;
        changed = true;
      }
    } catch (err) {
      if (recordScheduleComputeError({ state, job, err })) {
        changed = true;
      }
      skipRecomputeJobIds.add(job.id);
      continue;
    }
    if (job.state.nextRunAtMs !== nextRunAtMs) {
      job.state.nextRunAtMs = nextRunAtMs;
      changed = true;
    }
    if (!job.enabled && job.state.runningAtMs !== undefined) {
      job.state.runningAtMs = undefined;
      changed = true;
    }

    state.deps.log.debug(
      {
        jobId: job.id,
        scheduleChanged,
        enabledChanged,
        coldLoadRepairCandidate,
        computeBaseMs,
        nextRunAtMs: job.state.nextRunAtMs,
      },
      "cron: repaired nextRunAtMs after external reload",
    );
  }

  return changed;
}

export async function ensureLoaded(
  state: CronServiceState,
  opts?: {
    forceReload?: boolean;
    /** Skip recomputing nextRunAtMs after load so the caller can run due
     *  jobs against the persisted values first (see onTimer). */
    skipRecompute?: boolean;
  },
) {
  // Fast path: store is already in memory. Other callers (add, list, run, …)
  // trust the in-memory copy to avoid a stat syscall on every operation.
  if (state.store && !opts?.forceReload) {
    return;
  }
  // Force reload always re-reads the file to avoid missing cross-service
  // edits on filesystems with coarse mtime resolution.

  const previousJobs = state.store?.jobs;
  const fileMtimeMs = await getFileMtimeMs(state.deps.storePath);
  const loaded = await loadCronStore(state.deps.storePath);
  const jobs = (loaded.jobs ?? []) as unknown as Array<Record<string, unknown>>;
  const { mutated } = normalizeStoredCronJobs(jobs);
  state.store = { version: 1, jobs: jobs as unknown as CronJob[] };
  state.storeLoadedAtMs = state.deps.nowMs();
  state.storeFileMtimeMs = fileMtimeMs;
  const repairedExternalReload = repairNextRunsAfterExternalReload({
    state,
    previousJobs,
  });

  if (!opts?.skipRecompute) {
    recomputeNextRuns(state);
  }

  if (mutated || repairedExternalReload) {
    await persist(state, { skipBackup: true });
  }
}

export function warnIfDisabled(state: CronServiceState, action: string) {
  if (state.deps.cronEnabled) {
    return;
  }
  if (state.warnedDisabled) {
    return;
  }
  state.warnedDisabled = true;
  state.deps.log.warn(
    { enabled: false, action, storePath: state.deps.storePath },
    "cron: scheduler disabled; jobs will not run automatically",
  );
}

export async function persist(state: CronServiceState, opts?: { skipBackup?: boolean }) {
  if (!state.store) {
    return;
  }
  await saveCronStore(state.deps.storePath, state.store, opts);
  // Update file mtime after save to prevent immediate reload
  state.storeFileMtimeMs = await getFileMtimeMs(state.deps.storePath);
}
