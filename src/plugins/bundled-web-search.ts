import {
  bundledWebSearchPluginRegistrations,
  getBundledPluginIds,
  loadAllBundledPlugins,
} from "../bundled-web-search-registry.js";
import { capturePluginRegistration } from "./captured-registration.js";
import type { PluginLoadOptions } from "./loader.js";
import { loadPluginManifestRegistry } from "./manifest-registry.js";
import type { PluginWebSearchProviderEntry } from "./types.js";

type BundledWebSearchProviderEntry = PluginWebSearchProviderEntry & { pluginId: string };
type BundledWebSearchPluginRegistration = (typeof bundledWebSearchPluginRegistrations)[number];

let bundledWebSearchProvidersCache: BundledWebSearchProviderEntry[] | null = null;
let bundledWebSearchPluginIdsCache: string[] | null = null;

function resolveBundledWebSearchPlugin(
  entry: BundledWebSearchPluginRegistration,
): BundledWebSearchPluginRegistration["plugin"] | null {
  try {
    return entry.plugin;
  } catch {
    return null;
  }
}

function listBundledWebSearchPluginRegistrations() {
  return bundledWebSearchPluginRegistrations
    .map((entry) => {
      const plugin = resolveBundledWebSearchPlugin(entry);
      return plugin ? { ...entry, plugin } : null;
    })
    .filter(
      (
        entry,
      ): entry is BundledWebSearchPluginRegistration & {
        plugin: BundledWebSearchPluginRegistration["plugin"];
      } => Boolean(entry),
    );
}

function loadBundledWebSearchPluginIds(): string[] {
  if (!bundledWebSearchPluginIdsCache) {
    // Use getBundledPluginIds() which returns known IDs without loading plugins
    bundledWebSearchPluginIdsCache = getBundledPluginIds().toSorted((left, right) =>
      left.localeCompare(right),
    );
  }
  return bundledWebSearchPluginIdsCache;
}

export function listBundledWebSearchPluginIds(): string[] {
  return loadBundledWebSearchPluginIds();
}

export function resolveBundledWebSearchPluginIds(params: {
  config?: PluginLoadOptions["config"];
  workspaceDir?: string;
  env?: PluginLoadOptions["env"];
}): string[] {
  const registry = loadPluginManifestRegistry({
    config: params.config,
    workspaceDir: params.workspaceDir,
    env: params.env,
  });
  const bundledWebSearchPluginIdSet = new Set<string>(loadBundledWebSearchPluginIds());
  return registry.plugins
    .filter((plugin) => plugin.origin === "bundled" && bundledWebSearchPluginIdSet.has(plugin.id))
    .map((plugin) => plugin.id)
    .toSorted((left, right) => left.localeCompare(right));
}

export function listBundledWebSearchProviders(): PluginWebSearchProviderEntry[] {
  // Return cached providers if available, otherwise empty array
  return bundledWebSearchProvidersCache ?? [];
}

export async function listBundledWebSearchProvidersAsync(): Promise<
  PluginWebSearchProviderEntry[]
> {
  if (!bundledWebSearchProvidersCache) {
    await loadAllBundledPlugins();
    bundledWebSearchProvidersCache = listBundledWebSearchPluginRegistrations().flatMap(
      ({ plugin }) =>
        capturePluginRegistration(plugin).webSearchProviders.map((provider) => ({
          ...provider,
          pluginId: plugin.id,
        })),
    );
  }
  return bundledWebSearchProvidersCache;
}

export function resolveBundledWebSearchPluginId(
  providerId: string | undefined,
): string | undefined {
  if (!providerId) {
    return undefined;
  }
  // Check if plugin is loaded
  if (!bundledWebSearchProvidersCache) {
    return undefined;
  }
  return bundledWebSearchProvidersCache.find((provider) => provider.id === providerId)?.pluginId;
}

export async function resolveBundledWebSearchPluginIdAsync(
  providerId: string | undefined,
): Promise<string | undefined> {
  if (!providerId) {
    return undefined;
  }
  const providers = await listBundledWebSearchProvidersAsync();
  return providers.find((provider) => provider.id === providerId)?.pluginId;
}
