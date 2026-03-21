import { existsSync } from "node:fs";
import { hasPotentialConfiguredChannels } from "../channels/config-presence.js";
import { resolveConfigPath } from "../config/paths.js";
import type { HeartbeatEventPayload } from "../infra/heartbeat-events.js";
import { normalizeUpdateChannel, resolveUpdateChannelDisplay } from "../infra/update-channels.js";
import type { RuntimeEnv } from "../runtime.js";
import { scanStatusJsonFast } from "./status.scan.fast-json.js";

let providerUsagePromise: Promise<typeof import("../infra/provider-usage.js")> | undefined;
let securityAuditModulePromise: Promise<typeof import("../security/audit.runtime.js")> | undefined;
let gatewayCallModulePromise: Promise<typeof import("../gateway/call.js")> | undefined;
let statusDaemonModulePromise: Promise<typeof import("./status.daemon.js")> | undefined;

function loadProviderUsage() {
  providerUsagePromise ??= import("../infra/provider-usage.js");
  return providerUsagePromise;
}

function loadSecurityAuditModule() {
  securityAuditModulePromise ??= import("../security/audit.runtime.js");
  return securityAuditModulePromise;
}

function loadGatewayCallModule() {
  gatewayCallModulePromise ??= import("../gateway/call.js");
  return gatewayCallModulePromise;
}

function loadStatusDaemonModule() {
  statusDaemonModulePromise ??= import("./status.daemon.js");
  return statusDaemonModulePromise;
}

type DaemonStatusSummary = {
  label: string;
  installed: boolean | null;
  managedByOpenClaw: boolean;
  externallyManaged: boolean;
  loadedText: string;
  runtimeShort: string | null;
};

function shouldUseLeanDaemonStatus(params: {
  cfg: Parameters<typeof hasPotentialConfiguredChannels>[0];
  all?: boolean;
  deep?: boolean;
  usage?: boolean;
}): boolean {
  if (params.all || params.deep || params.usage) {
    return false;
  }
  if (hasPotentialConfiguredChannels(params.cfg)) {
    return false;
  }
  return !existsSync(resolveConfigPath(process.env));
}

function buildLeanDaemonStatusSummary(serviceLabel: "gateway" | "node"): DaemonStatusSummary {
  return {
    label: serviceLabel === "gateway" ? "Daemon" : "Node",
    installed: null,
    managedByOpenClaw: false,
    externallyManaged: false,
    loadedText: "unknown",
    runtimeShort: null,
  };
}

export async function statusJsonCommand(
  opts: {
    deep?: boolean;
    usage?: boolean;
    timeoutMs?: number;
    all?: boolean;
  },
  runtime: RuntimeEnv,
) {
  const scan = await scanStatusJsonFast({ timeoutMs: opts.timeoutMs, all: opts.all }, runtime);
  const securityAudit = opts.all
    ? await loadSecurityAuditModule().then(({ runSecurityAudit }) =>
        runSecurityAudit({
          config: scan.cfg,
          sourceConfig: scan.sourceConfig,
          deep: false,
          includeFilesystem: true,
          includeChannelSecurity: true,
        }),
      )
    : undefined;

  const usage = opts.usage
    ? await loadProviderUsage().then(({ loadProviderUsageSummary }) =>
        loadProviderUsageSummary({ timeoutMs: opts.timeoutMs }),
      )
    : undefined;
  const gatewayCall = opts.deep
    ? await loadGatewayCallModule().then((mod) => mod.callGateway)
    : null;
  const health =
    gatewayCall != null
      ? await gatewayCall({
          method: "health",
          params: { probe: true },
          timeoutMs: opts.timeoutMs,
          config: scan.cfg,
        }).catch(() => undefined)
      : undefined;
  const lastHeartbeat =
    gatewayCall != null && scan.gatewayReachable
      ? await gatewayCall<HeartbeatEventPayload | null>({
          method: "last-heartbeat",
          params: {},
          timeoutMs: opts.timeoutMs,
          config: scan.cfg,
        }).catch(() => null)
      : null;

  const [daemon, nodeDaemon] = shouldUseLeanDaemonStatus({
    cfg: scan.cfg,
    all: opts.all,
    deep: opts.deep,
    usage: opts.usage,
  })
    ? [buildLeanDaemonStatusSummary("gateway"), buildLeanDaemonStatusSummary("node")]
    : await loadStatusDaemonModule().then(
        async ({ getDaemonStatusSummary, getNodeDaemonStatusSummary }) =>
          await Promise.all([getDaemonStatusSummary(), getNodeDaemonStatusSummary()]),
      );
  const channelInfo = resolveUpdateChannelDisplay({
    configChannel: normalizeUpdateChannel(scan.cfg.update?.channel),
    installKind: scan.update.installKind,
    gitTag: scan.update.git?.tag ?? null,
    gitBranch: scan.update.git?.branch ?? null,
  });

  runtime.log(
    JSON.stringify(
      {
        ...scan.summary,
        os: scan.osSummary,
        update: scan.update,
        updateChannel: channelInfo.channel,
        updateChannelSource: channelInfo.source,
        memory: scan.memory,
        memoryPlugin: scan.memoryPlugin,
        gateway: {
          mode: scan.gatewayMode,
          url: scan.gatewayConnection.url,
          urlSource: scan.gatewayConnection.urlSource,
          misconfigured: scan.remoteUrlMissing,
          reachable: scan.gatewayReachable,
          connectLatencyMs: scan.gatewayProbe?.connectLatencyMs ?? null,
          self: scan.gatewaySelf,
          error: scan.gatewayProbe?.error ?? null,
          authWarning: scan.gatewayProbeAuthWarning ?? null,
        },
        gatewayService: daemon,
        nodeService: nodeDaemon,
        agents: scan.agentStatus,
        secretDiagnostics: scan.secretDiagnostics,
        ...(securityAudit ? { securityAudit } : {}),
        ...(health || usage || lastHeartbeat ? { health, usage, lastHeartbeat } : {}),
      },
      null,
      2,
    ),
  );
}
