"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createJiti } = require("jiti");

let channelRuntime = null;
const jitiLoaders = new Map();

function listPluginSdkSubpaths() {
  try {
    const packageRoot = path.resolve(__dirname, "..", "..");
    const pkg = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    return Object.keys(pkg.exports || {})
      .filter((key) => key.startsWith("./plugin-sdk/"))
      .map((key) => key.slice("./plugin-sdk/".length))
      .filter((subpath) => subpath && !subpath.includes("/"))
      .toSorted();
  } catch {
    return [];
  }
}

function buildPluginSdkAliasMap() {
  const aliasMap = {};

  for (const subpath of listPluginSdkSubpaths()) {
    const sourceWrapper = path.join(__dirname, `${subpath}.cjs`);
    const sourceModule = path.join(__dirname, `${subpath}.ts`);
    if (subpath === "channel-runtime" && fs.existsSync(sourceModule)) {
      aliasMap[`openclaw/plugin-sdk/${subpath}`] = sourceModule;
      continue;
    }
    if (fs.existsSync(sourceWrapper)) {
      aliasMap[`openclaw/plugin-sdk/${subpath}`] = sourceWrapper;
      continue;
    }
    if (fs.existsSync(sourceModule)) {
      aliasMap[`openclaw/plugin-sdk/${subpath}`] = sourceModule;
    }
  }

  return aliasMap;
}

function getJiti() {
  if (jitiLoaders.has(false)) {
    return jitiLoaders.get(false);
  }

  const jiti = createJiti(__filename, {
    interopDefault: true,
    tryNative: false,
    extensions: [".ts", ".tsx", ".mts", ".cts", ".mtsx", ".ctsx", ".js", ".mjs", ".cjs", ".json"],
    alias: buildPluginSdkAliasMap(),
  });
  jitiLoaders.set(false, jiti);
  return jiti;
}

function loadChannelRuntime() {
  if (channelRuntime) {
    return channelRuntime;
  }

  channelRuntime = getJiti()(path.join(__dirname, "channel-runtime.ts"));
  return channelRuntime;
}

function tryLoadChannelRuntime() {
  try {
    return loadChannelRuntime();
  } catch {
    return null;
  }
}

function normalizeChatType(raw) {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!value) {
    return undefined;
  }
  if (value === "direct" || value === "dm") {
    return "direct";
  }
  if (value === "group") {
    return "group";
  }
  if (value === "channel") {
    return "channel";
  }
  return undefined;
}

const LEGACY_SEND_DEP_KEYS = {
  whatsapp: "sendWhatsApp",
  telegram: "sendTelegram",
  discord: "sendDiscord",
  slack: "sendSlack",
  signal: "sendSignal",
  imessage: "sendIMessage",
  matrix: "sendMatrix",
  msteams: "sendMSTeams",
};

function resolveOutboundSendDep(deps, channelId) {
  const dynamic = deps == null ? undefined : deps[channelId];
  if (dynamic !== undefined) {
    return dynamic;
  }
  const legacyKey = LEGACY_SEND_DEP_KEYS[channelId];
  return legacyKey && deps ? deps[legacyKey] : undefined;
}

const fastExports = {
  normalizeChatType,
  resolveOutboundSendDep,
};

const target = { ...fastExports };
let runtimeExports = null;

function shouldResolveRuntime(prop) {
  return typeof prop === "string" && prop !== "then";
}

function getRuntimeExports() {
  const loaded = tryLoadChannelRuntime();
  if (loaded && typeof loaded === "object") {
    return loaded;
  }
  return null;
}

function getExportValue(prop) {
  if (Reflect.has(target, prop)) {
    return Reflect.get(target, prop);
  }
  if (!shouldResolveRuntime(prop)) {
    return undefined;
  }
  const loaded = getRuntimeExports();
  if (!loaded) {
    return undefined;
  }
  return Reflect.get(loaded, prop);
}

function getExportDescriptor(prop) {
  const ownDescriptor = Reflect.getOwnPropertyDescriptor(target, prop);
  if (ownDescriptor) {
    return ownDescriptor;
  }
  if (!shouldResolveRuntime(prop)) {
    return undefined;
  }

  const loaded = getRuntimeExports();
  if (!loaded) {
    return undefined;
  }

  const descriptor = Reflect.getOwnPropertyDescriptor(loaded, prop);
  if (!descriptor) {
    return undefined;
  }

  return {
    ...descriptor,
    configurable: true,
  };
}

runtimeExports = new Proxy(target, {
  get(_target, prop, receiver) {
    if (Reflect.has(target, prop)) {
      return Reflect.get(target, prop, receiver);
    }
    return getExportValue(prop);
  },
  has(_target, prop) {
    if (Reflect.has(target, prop)) {
      return true;
    }
    if (!shouldResolveRuntime(prop)) {
      return false;
    }
    const loaded = getRuntimeExports();
    return loaded ? Reflect.has(loaded, prop) : false;
  },
  ownKeys() {
    const keys = new Set(Reflect.ownKeys(target));
    if (channelRuntime && typeof channelRuntime === "object") {
      for (const key of Reflect.ownKeys(channelRuntime)) {
        if (!keys.has(key)) {
          keys.add(key);
        }
      }
    }
    return [...keys];
  },
  getOwnPropertyDescriptor(_target, prop) {
    return getExportDescriptor(prop);
  },
});

Object.defineProperty(target, "__esModule", {
  configurable: true,
  enumerable: false,
  writable: false,
  value: true,
});
Object.defineProperty(target, "default", {
  configurable: true,
  enumerable: false,
  get() {
    return runtimeExports;
  },
});

module.exports = runtimeExports;
