import type { OpenClawPluginApi } from "./plugins/types.js";

type RegistrablePlugin = {
  id: string;
  register: (api: OpenClawPluginApi) => void;
};

type PluginModule = { default: RegistrablePlugin };

const pluginLoaders: Record<string, () => Promise<PluginModule>> = {
  brave: () => import("../extensions/brave/index.js"),
  firecrawl: () => import("../extensions/firecrawl/index.js"),
  google: () => import("../extensions/google/index.js"),
  moonshot: () => import("../extensions/moonshot/index.js"),
  perplexity: () => import("../extensions/perplexity/index.js"),
  tavily: () => import("../extensions/tavily/index.js"),
  xai: () => import("../extensions/xai/index.js"),
};

const pluginCache: Map<string, RegistrablePlugin> = new Map();

async function loadPlugin(id: string): Promise<RegistrablePlugin> {
  const cached = pluginCache.get(id);
  if (cached) {
    return cached;
  }
  const loader = pluginLoaders[id];
  if (!loader) {
    throw new Error(`Unknown bundled web search plugin: ${id}`);
  }
  const mod = await loader();
  pluginCache.set(id, mod.default);
  return mod.default;
}

function getPluginSync(id: string): RegistrablePlugin {
  const cached = pluginCache.get(id);
  if (cached) {
    return cached;
  }
  throw new Error(
    `Bundled web search plugin "${id}" is not loaded yet. Use loadBundledPlugin(id) first.`,
  );
}

export const bundledWebSearchPluginRegistrations: ReadonlyArray<{
  readonly plugin: RegistrablePlugin;
  credentialValue: unknown;
}> = [
  {
    get plugin() {
      return getPluginSync("brave");
    },
    credentialValue: "BSA-test",
  },
  {
    get plugin() {
      return getPluginSync("firecrawl");
    },
    credentialValue: "fc-test",
  },
  {
    get plugin() {
      return getPluginSync("google");
    },
    credentialValue: "AIza-test",
  },
  {
    get plugin() {
      return getPluginSync("moonshot");
    },
    credentialValue: "sk-test",
  },
  {
    get plugin() {
      return getPluginSync("perplexity");
    },
    credentialValue: "pplx-test",
  },
  {
    get plugin() {
      return getPluginSync("tavily");
    },
    credentialValue: "tvly-test",
  },
  {
    get plugin() {
      return getPluginSync("xai");
    },
    credentialValue: "xai-test",
  },
];

export async function loadBundledPlugin(id: string): Promise<RegistrablePlugin> {
  return await loadPlugin(id);
}

export async function loadAllBundledPlugins(): Promise<void> {
  await Promise.all(Object.keys(pluginLoaders).map((id) => loadPlugin(id)));
}

export function getBundledPluginIds(): string[] {
  return Object.keys(pluginLoaders);
}

export function isBundledPluginLoaded(id: string): boolean {
  return pluginCache.has(id);
}

export function getLoadedBundledPluginIds(): string[] {
  return Array.from(pluginCache.keys());
}
