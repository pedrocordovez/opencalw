import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { setupCronServiceSuite, writeCronStoreSnapshot } from "./service.test-harness.js";
import { recomputeNextRuns } from "./service/jobs.js";
import { run } from "./service/ops.js";
import { createCronServiceState } from "./service/state.js";
import { ensureLoaded } from "./service/store.js";
import type { CronJob } from "./types.js";

const { logger: noopLogger, makeStorePath } = setupCronServiceSuite({
  prefix: "openclaw-cron-external-reload-",
  baseTimeIso: "2026-03-19T01:44:00.000Z",
});

function createCronJob(params: {
  id: string;
  expr: string;
  updatedAtMs?: number;
  enabled?: boolean;
  nextRunAtMs?: number;
  scheduleErrorCount?: number;
  lastError?: string;
  lastStatus?: CronJob["state"]["lastStatus"];
  runningAtMs?: number;
}): CronJob {
  return {
    id: params.id,
    name: params.id,
    enabled: params.enabled ?? true,
    createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
    updatedAtMs: params.updatedAtMs ?? Date.parse("2026-03-19T01:44:00.000Z"),
    schedule: { kind: "cron", expr: params.expr, tz: "Asia/Shanghai", staggerMs: 0 },
    sessionTarget: "main",
    wakeMode: "next-heartbeat",
    payload: { kind: "systemEvent", text: "tick" },
    state: {
      nextRunAtMs: params.nextRunAtMs,
      scheduleErrorCount: params.scheduleErrorCount,
      lastError: params.lastError,
      lastStatus: params.lastStatus,
      runningAtMs: params.runningAtMs,
    },
  };
}

describe("forceReload repairs externally changed schedules", () => {
  it("recomputes nextRunAtMs when jobs.json changes a cron schedule outside cron.update", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-schedule-change";
    const staleNextRunAtMs = Date.parse("2026-03-20T00:30:00.000Z");
    const correctedNextRunAtMs = Date.parse("2026-03-19T12:30:00.000Z");

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createCronJob({ id: jobId, expr: "30 8 * * *", nextRunAtMs: staleNextRunAtMs })],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createCronJob({ id: jobId, expr: "30 8,20 * * *", nextRunAtMs: staleNextRunAtMs })],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBe(correctedNextRunAtMs);

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{ id: string; state?: { nextRunAtMs?: number } }>;
    };
    expect(persisted.jobs?.find((job) => job.id === jobId)?.state?.nextRunAtMs).toBe(
      correctedNextRunAtMs,
    );
  });

  it("recomputes from updatedAtMs so delayed reload keeps newly earlier slots due", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const jobId = "external-schedule-change-delayed-observe";
    const staleNextRunAtMs = Date.parse("2026-03-20T00:30:00.000Z");

    const createJob = (params: { expr: string; updatedAtMs: number }) =>
      createCronJob({
        id: jobId,
        expr: params.expr,
        updatedAtMs: params.updatedAtMs,
        nextRunAtMs: staleNextRunAtMs,
      });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createJob({ expr: "30 23 * * *", updatedAtMs: Date.parse("2026-03-19T12:00:00.000Z") }),
      ],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob({ expr: "* * * * *", updatedAtMs: Date.parse("2026-03-19T12:01:00.000Z") })],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    expect(state.store?.jobs[0]?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));
  });

  it("records schedule errors instead of aborting reload when an external edit is invalid", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule";

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "30 8 * * *",
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
        }),
      ],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "not a valid cron",
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
        }),
      ],
    });

    await expect(
      ensureLoaded(state, { forceReload: true, skipRecompute: true }),
    ).resolves.toBeUndefined();

    const reloaded = state.store?.jobs[0];
    expect(reloaded?.state.nextRunAtMs).toBeUndefined();
    expect(reloaded?.state.scheduleErrorCount).toBe(1);
    expect(reloaded?.state.lastError).toMatch(/^schedule error:/);
  });

  it("does not double-count a reload schedule error during the immediate recompute", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule-full-recompute";

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "30 8 * * *",
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
        }),
      ],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "not a valid cron",
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
        }),
      ],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRuns(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);
  });

  it("keeps forceReload repairs when manual-run snapshot is merged back", async () => {
    const store = await makeStorePath();
    let nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "manual-run-reload-merge";
    const staleNextRunAtMs = Date.parse("2026-03-19T23:30:00.000Z");

    const createJob = (params: { expr: string; enabled: boolean; nextRunAtMs?: number }) => ({
      ...createCronJob({
        id: jobId,
        expr: params.expr,
        enabled: params.enabled,
        nextRunAtMs: params.nextRunAtMs,
      }),
      sessionTarget: "isolated" as const,
      payload: { kind: "agentTurn", message: "tick" } as const,
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob({ expr: "30 23 * * *", enabled: true, nextRunAtMs: staleNextRunAtMs })],
    });

    const runIsolatedAgentJob = vi.fn(async () => {
      await writeCronStoreSnapshot({
        storePath: store.storePath,
        jobs: [createJob({ expr: "30 8 * * *", enabled: false, nextRunAtMs: staleNextRunAtMs })],
      });
      nowMs += 500;
      return { status: "ok" as const, summary: "done" };
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob,
    });

    expect(await run(state, jobId, "force")).toEqual({ ok: true, ran: true });

    const merged = state.store?.jobs[0];
    expect(merged?.enabled).toBe(false);
    expect(merged?.state.nextRunAtMs).toBeUndefined();
    expect(merged?.state.lastStatus).toBe("ok");
  });

  it("keeps scheduleErrorCount cleared when external reload fixes schedule during force-run", async () => {
    const store = await makeStorePath();
    let nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "manual-run-reload-clears-schedule-error-count";
    const staleNextRunAtMs = Date.parse("2026-03-19T23:30:00.000Z");

    const createJob = (expr: string) => ({
      ...createCronJob({
        id: jobId,
        expr,
        nextRunAtMs: staleNextRunAtMs,
        scheduleErrorCount: 2,
        lastError: "schedule error: invalid expression",
      }),
      sessionTarget: "isolated" as const,
      payload: { kind: "agentTurn", message: "tick" } as const,
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 23 * * *")],
    });

    const runIsolatedAgentJob = vi.fn(async () => {
      await writeCronStoreSnapshot({
        storePath: store.storePath,
        jobs: [createJob("30 8 * * *")],
      });
      nowMs += 500;
      return { status: "ok" as const, summary: "done" };
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob,
    });

    expect(await run(state, jobId, "force")).toEqual({ ok: true, ran: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBeUndefined();
  });

  it("preserves runningAtMs when an external reload comes from a stale file snapshot", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const jobId = "external-running-marker";
    const runningAtMs = Date.parse("2026-03-19T12:00:00.000Z");

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "30 23 * * *",
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
          runningAtMs,
        }),
      ],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createCronJob({
          id: jobId,
          expr: "* * * * *",
          updatedAtMs: Date.parse("2026-03-19T12:01:00.000Z"),
          nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
          runningAtMs: runningAtMs - 60_000,
        }),
      ],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    const reloaded = state.store?.jobs[0];
    expect(reloaded?.state.runningAtMs).toBe(runningAtMs);
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));
  });

  it("recomputes nextRunAtMs when an external every schedule changes", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-every-schedule-change";

    const createEveryJob = (everyMs: number): CronJob => ({
      id: jobId,
      name: jobId,
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:00:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: {
        kind: "every",
        everyMs,
        anchorMs: Date.parse("2026-03-19T00:00:00.000Z"),
      },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:00:00.000Z"),
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createEveryJob(6 * 60_000)],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => ({ status: "ok" as const })),
    });

    await ensureLoaded(state, { skipRecompute: true });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createEveryJob(60_000)],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    expect(state.store?.jobs[0]?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T01:44:00.000Z"));
  });
});
