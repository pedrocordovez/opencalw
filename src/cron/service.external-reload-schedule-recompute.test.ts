import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { setupCronServiceSuite, writeCronStoreSnapshot } from "./service.test-harness.js";
import { recomputeNextRuns, recomputeNextRunsForMaintenance } from "./service/jobs.js";
import { remove, run } from "./service/ops.js";
import { createCronServiceState } from "./service/state.js";
import { ensureLoaded } from "./service/store.js";
import type { CronJob } from "./types.js";

const { logger: noopLogger, makeStorePath } = setupCronServiceSuite({
  prefix: "openclaw-cron-external-reload-",
  baseTimeIso: "2026-03-19T01:44:00.000Z",
});

describe("forceReload repairs externally changed cron schedules", () => {
  it("recomputes nextRunAtMs when jobs.json changes schedule outside cron.update", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-schedule-change";
    const staleNextRunAtMs = Date.parse("2026-03-20T00:30:00.000Z");
    const correctedNextRunAtMs = Date.parse("2026-03-19T12:30:00.000Z");

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external schedule change",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: staleNextRunAtMs,
        lastRunAtMs: Date.parse("2026-03-19T00:30:00.000Z"),
        lastStatus: "ok",
        lastRunStatus: "ok",
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8 * * *")],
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
    expect(state.store?.jobs[0]?.state.nextRunAtMs).toBe(staleNextRunAtMs);

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8,20 * * *")],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.schedule).toEqual({
      kind: "cron",
      expr: "30 8,20 * * *",
      tz: "Asia/Shanghai",
      staggerMs: 0,
    });
    expect(reloaded?.state.nextRunAtMs).toBe(correctedNextRunAtMs);

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{ id: string; state?: { nextRunAtMs?: number } }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.state?.nextRunAtMs).toBe(correctedNextRunAtMs);
  });

  it("recomputes from updatedAtMs so delayed reload keeps newly earlier slots due", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const initialUpdatedAtMs = Date.parse("2026-03-19T12:00:00.000Z");
    const editedAtMs = Date.parse("2026-03-19T12:01:00.000Z");
    const jobId = "external-schedule-change-delayed-observe";

    const createJob = (params: { expr: string; updatedAtMs: number }): CronJob => ({
      id: jobId,
      name: "external schedule delayed observe",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: params.updatedAtMs,
      schedule: { kind: "cron", expr: params.expr, tz: "UTC", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob({ expr: "30 23 * * *", updatedAtMs: initialUpdatedAtMs })],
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
      jobs: [createJob({ expr: "* * * * *", updatedAtMs: editedAtMs })],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBeLessThan(nowMs);
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));
  });

  it("repairs stale nextRunAtMs on first load after restart", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const editedAtMs = Date.parse("2026-03-19T12:01:00.000Z");
    const jobId = "external-schedule-change-cold-load";
    const staleNextRunAtMs = Date.parse("2026-03-20T00:30:00.000Z");

    const createJob = (): CronJob => ({
      id: jobId,
      name: "external schedule cold load repair",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: editedAtMs,
      schedule: { kind: "cron", expr: "* * * * *", tz: "UTC", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: staleNextRunAtMs,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob()],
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

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{ id: string; state?: { nextRunAtMs?: number } }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.state?.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));
  });

  it("repairs overdue stale nextRunAtMs on first load when edit happened later", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const staleDueNextRunAtMs = Date.parse("2026-03-19T12:00:00.000Z");
    const editedAtMs = Date.parse("2026-03-19T12:05:00.000Z");
    const jobId = "external-schedule-change-cold-load-overdue";

    const createJob = (): CronJob => ({
      id: jobId,
      name: "external schedule cold load overdue repair",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: editedAtMs,
      schedule: { kind: "cron", expr: "30 23 * * *", tz: "UTC", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: staleDueNextRunAtMs,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob()],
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

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T23:30:00.000Z"));
  });

  it("repairs cold-load stale nextRunAtMs even when consecutiveErrors is set", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T12:10:00.000Z");
    const editedAtMs = Date.parse("2026-03-19T12:01:00.000Z");
    const jobId = "external-schedule-change-cold-load-consecutive-errors";
    const staleNextRunAtMs = Date.parse("2026-03-20T00:30:00.000Z");

    const createJob = (): CronJob => ({
      id: jobId,
      name: "external schedule cold load with consecutiveErrors",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: editedAtMs,
      schedule: { kind: "cron", expr: "* * * * *", tz: "UTC", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: staleNextRunAtMs,
        consecutiveErrors: 2,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob()],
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

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T12:02:00.000Z"));
  });

  it("records schedule errors instead of aborting reload when an external edit is invalid", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule";

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external invalid schedule",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
        lastRunAtMs: Date.parse("2026-03-19T00:30:00.000Z"),
        lastStatus: "ok",
        lastRunStatus: "ok",
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8 * * *")],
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
      jobs: [createJob("not a valid cron")],
    });

    await expect(
      ensureLoaded(state, { forceReload: true, skipRecompute: true }),
    ).resolves.toBeUndefined();

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.state.nextRunAtMs).toBeUndefined();
    expect(reloaded?.state.scheduleErrorCount).toBe(1);
    expect(reloaded?.state.lastError).toMatch(/^schedule error:/);

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{
        id: string;
        state?: { scheduleErrorCount?: number; lastError?: string; nextRunAtMs?: number };
      }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.state?.scheduleErrorCount).toBe(1);
    expect(persistedJob?.state?.lastError).toMatch(/^schedule error:/);
    expect(persistedJob?.state?.nextRunAtMs).toBeUndefined();
  });

  it("does not double-count a reload schedule error during the immediate full recompute", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule-full-recompute";

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external invalid schedule full recompute",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8 * * *")],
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
      jobs: [createJob("not a valid cron")],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRuns(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRuns(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(2);
  });

  it("does not double-count a reload schedule error during immediate maintenance recompute", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule-maintenance";

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external invalid schedule maintenance",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8 * * *")],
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
      jobs: [createJob("not a valid cron")],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRunsForMaintenance(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRunsForMaintenance(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(2);
  });

  it("preserves the one-shot skip across a second forceReload before maintenance recompute", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-invalid-schedule-second-reload";

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external invalid schedule second reload",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {
        nextRunAtMs: Date.parse("2026-03-20T00:30:00.000Z"),
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("30 8 * * *")],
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
      jobs: [createJob("not a valid cron")],
    });

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRunsForMaintenance(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(1);

    recomputeNextRunsForMaintenance(state);
    expect(state.store?.jobs[0]?.state.scheduleErrorCount).toBe(2);
  });

  it("keeps forceReload repairs when manual-run snapshot is merged back", async () => {
    const store = await makeStorePath();
    let nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "manual-run-reload-merge";
    const staleNextRunAtMs = Date.parse("2026-03-19T23:30:00.000Z");

    const createJob = (params: {
      expr: string;
      enabled: boolean;
      nextRunAtMs?: number;
      lastStatus?: CronJob["state"]["lastStatus"];
    }): CronJob => ({
      id: jobId,
      name: "manual run reload merge",
      enabled: params.enabled,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr: params.expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "isolated",
      wakeMode: "next-heartbeat",
      payload: { kind: "agentTurn", message: "tick" },
      state: {
        nextRunAtMs: params.nextRunAtMs,
        lastStatus: params.lastStatus,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createJob({
          expr: "30 23 * * *",
          enabled: true,
          nextRunAtMs: staleNextRunAtMs,
        }),
      ],
    });

    const runIsolatedAgentJob = vi.fn(async () => {
      await writeCronStoreSnapshot({
        storePath: store.storePath,
        jobs: [
          createJob({
            expr: "30 8 * * *",
            enabled: false,
            nextRunAtMs: staleNextRunAtMs,
            lastStatus: "error",
          }),
        ],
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

    const result = await run(state, jobId, "force");
    expect(result).toEqual({ ok: true, ran: true });
    expect(runIsolatedAgentJob).toHaveBeenCalledTimes(1);

    const merged = state.store?.jobs.find((job) => job.id === jobId);
    expect(merged?.schedule).toEqual({
      kind: "cron",
      expr: "30 8 * * *",
      tz: "Asia/Shanghai",
      staggerMs: 0,
    });
    expect(merged?.enabled).toBe(false);
    expect(merged?.state.nextRunAtMs).toBeUndefined();
    expect(merged?.state.lastStatus).toBe("ok");
    expect(merged?.state.lastRunAtMs).toBeDefined();

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{
        id: string;
        enabled?: boolean;
        state?: { nextRunAtMs?: number; lastStatus?: string };
      }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.enabled).toBe(false);
    expect(persistedJob?.state?.nextRunAtMs).toBeUndefined();
    expect(persistedJob?.state?.lastStatus).toBe("ok");
  });

  it("keeps scheduleErrorCount cleared when external reload fixes schedule during force-run", async () => {
    const store = await makeStorePath();
    let nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "manual-run-reload-clears-schedule-error-count";
    const staleNextRunAtMs = Date.parse("2026-03-19T23:30:00.000Z");

    const createJob = (params: {
      expr: string;
      scheduleErrorCount?: number;
      lastError?: string;
      nextRunAtMs?: number;
    }): CronJob => ({
      id: jobId,
      name: "manual run reload clears schedule error count",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr: params.expr, tz: "Asia/Shanghai", staggerMs: 0 },
      sessionTarget: "isolated",
      wakeMode: "next-heartbeat",
      payload: { kind: "agentTurn", message: "tick" },
      state: {
        nextRunAtMs: params.nextRunAtMs,
        scheduleErrorCount: params.scheduleErrorCount,
        lastError: params.lastError,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [
        createJob({
          expr: "30 23 * * *",
          nextRunAtMs: staleNextRunAtMs,
          scheduleErrorCount: 2,
          lastError: "cron: invalid expression",
        }),
      ],
    });

    const runIsolatedAgentJob = vi.fn(async () => {
      await writeCronStoreSnapshot({
        storePath: store.storePath,
        jobs: [
          createJob({
            expr: "30 8 * * *",
            nextRunAtMs: staleNextRunAtMs,
            scheduleErrorCount: 2,
            lastError: "cron: invalid expression",
          }),
        ],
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

    const result = await run(state, jobId, "force");
    expect(result).toEqual({ ok: true, ran: true });
    expect(runIsolatedAgentJob).toHaveBeenCalledTimes(1);

    const merged = state.store?.jobs.find((job) => job.id === jobId);
    expect(merged?.schedule).toEqual({
      kind: "cron",
      expr: "30 8 * * *",
      tz: "Asia/Shanghai",
      staggerMs: 0,
    });
    expect(merged?.state.scheduleErrorCount).toBeUndefined();

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{
        id: string;
        state?: { scheduleErrorCount?: number };
      }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.state?.scheduleErrorCount).toBeUndefined();
  });

  it("keeps one-shot terminal disable state when manual force-run reloads unchanged store", async () => {
    const store = await makeStorePath();
    let nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "manual-run-at-terminal-state";
    const scheduledAtMs = nowMs + 60_000;

    const createJob = (): CronJob => ({
      id: jobId,
      name: "manual run at terminal state",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "at", at: new Date(scheduledAtMs).toISOString() },
      sessionTarget: "isolated",
      wakeMode: "next-heartbeat",
      payload: { kind: "agentTurn", message: "tick" },
      state: {
        nextRunAtMs: scheduledAtMs,
      },
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob()],
    });

    const state = createCronServiceState({
      cronEnabled: true,
      storePath: store.storePath,
      log: noopLogger,
      nowMs: () => nowMs,
      enqueueSystemEvent: vi.fn(),
      requestHeartbeatNow: vi.fn(),
      runIsolatedAgentJob: vi.fn(async () => {
        nowMs += 500;
        return { status: "ok" as const, summary: "done" };
      }),
    });

    const result = await run(state, jobId, "force");
    expect(result).toEqual({ ok: true, ran: true });

    const merged = state.store?.jobs.find((job) => job.id === jobId);
    expect(merged?.enabled).toBe(false);
    expect(merged?.state.nextRunAtMs).toBeUndefined();
    expect(merged?.state.lastStatus).toBe("ok");

    const persisted = JSON.parse(await fs.readFile(store.storePath, "utf8")) as {
      jobs?: Array<{
        id: string;
        enabled?: boolean;
        state?: { nextRunAtMs?: number; lastStatus?: string };
      }>;
    };
    const persistedJob = persisted.jobs?.find((job) => job.id === jobId);
    expect(persistedJob?.enabled).toBe(false);
    expect(persistedJob?.state?.nextRunAtMs).toBeUndefined();
    expect(persistedJob?.state?.lastStatus).toBe("ok");
  });

  it("clears reload-repair skip markers when a job is removed before same-id rebuild", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-reload-skip-marker-id-reuse";

    const createJob = (expr: string): CronJob => ({
      id: jobId,
      name: "external reload skip marker id reuse",
      enabled: true,
      createdAtMs: Date.parse("2026-03-18T00:30:00.000Z"),
      updatedAtMs: Date.parse("2026-03-19T01:44:00.000Z"),
      schedule: { kind: "cron", expr, tz: "UTC", staggerMs: 0 },
      sessionTarget: "main",
      wakeMode: "next-heartbeat",
      payload: { kind: "systemEvent", text: "tick" },
      state: {},
    });

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("*/15 * * * *")],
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
      jobs: [createJob("not a valid cron")],
    });
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    expect(state.skipNextReloadRepairRecomputeJobIds.has(jobId)).toBe(true);

    const removed = await remove(state, jobId);
    expect(removed).toEqual({ ok: true, removed: true });
    expect(state.skipNextReloadRepairRecomputeJobIds.has(jobId)).toBe(false);

    await writeCronStoreSnapshot({
      storePath: store.storePath,
      jobs: [createJob("*/5 * * * *")],
    });
    await ensureLoaded(state, { forceReload: true, skipRecompute: true });
    recomputeNextRunsForMaintenance(state);

    const rebuilt = state.store?.jobs.find((job) => job.id === jobId);
    expect(typeof rebuilt?.state.nextRunAtMs).toBe("number");
    expect(Number.isFinite(rebuilt?.state.nextRunAtMs)).toBe(true);
    expect(rebuilt?.state.scheduleErrorCount).toBeUndefined();
  });

  it("recomputes nextRunAtMs when external every schedule changes", async () => {
    const store = await makeStorePath();
    const nowMs = Date.parse("2026-03-19T01:44:00.000Z");
    const jobId = "external-every-schedule-change";

    const createEveryJob = (everyMs: number): CronJob => ({
      id: jobId,
      name: "external every schedule change",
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

    const reloaded = state.store?.jobs.find((job) => job.id === jobId);
    expect(reloaded?.schedule).toEqual({
      kind: "every",
      everyMs: 60_000,
      anchorMs: Date.parse("2026-03-19T00:00:00.000Z"),
    });
    expect(reloaded?.state.nextRunAtMs).toBe(Date.parse("2026-03-19T01:44:00.000Z"));
  });
});
