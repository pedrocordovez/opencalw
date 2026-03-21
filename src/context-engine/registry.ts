import type { OpenClawConfig } from "../config/config.js";
import { defaultSlotIdForKey } from "../plugins/slots.js";
import type { ContextEngine, ContextEngineRuntimeContext } from "./types.js";

/**
 * A factory that creates a ContextEngine instance.
 * Supports async creation for engines that need DB connections etc.
 */
export type ContextEngineFactory = () => ContextEngine | Promise<ContextEngine>;
export type ContextEngineRegistrationResult = { ok: true } | { ok: false; existingOwner: string };

type RegisterContextEngineForOwnerOptions = {
  allowSameOwnerRefresh?: boolean;
};

const LEGACY_SESSION_KEY_COMPAT = Symbol.for("openclaw.contextEngine.sessionKeyCompat");
const SESSION_KEY_COMPAT_METHODS = [
  "bootstrap",
  "ingest",
  "ingestBatch",
  "afterTurn",
  "assemble",
  "compact",
] as const;

type SessionKeyCompatMethodName = (typeof SESSION_KEY_COMPAT_METHODS)[number];
const LEGACY_COMPAT_FIELDS = ["sessionKey", "runtimeContext"] as const;
type LegacyCompatFieldName = (typeof LEGACY_COMPAT_FIELDS)[number];
type SessionKeyCompatParams = {
  sessionKey?: string;
  runtimeContext?: ContextEngineRuntimeContext;
};

function isSessionKeyCompatMethodName(value: PropertyKey): value is SessionKeyCompatMethodName {
  return (
    typeof value === "string" && (SESSION_KEY_COMPAT_METHODS as readonly string[]).includes(value)
  );
}

function getOwnLegacyCompatFields(params: unknown): LegacyCompatFieldName[] {
  if (!params || typeof params !== "object") {
    return [];
  }
  return LEGACY_COMPAT_FIELDS.filter((field) =>
    Object.prototype.hasOwnProperty.call(params, field),
  );
}

function hasOwnLegacyCompatFields(params: unknown): params is SessionKeyCompatParams {
  return getOwnLegacyCompatFields(params).length > 0;
}

function withoutLegacyCompatFields<T extends SessionKeyCompatParams>(
  params: T,
  fields: readonly LegacyCompatFieldName[],
): T {
  const legacyParams = { ...params };
  for (const field of fields) {
    delete legacyParams[field];
  }
  return legacyParams;
}

function issueRejectsLegacyFieldStrictly(issue: unknown, field: LegacyCompatFieldName): boolean {
  if (!issue || typeof issue !== "object") {
    return false;
  }

  const issueRecord = issue as {
    code?: unknown;
    keys?: unknown;
    message?: unknown;
  };
  if (
    issueRecord.code === "unrecognized_keys" &&
    Array.isArray(issueRecord.keys) &&
    issueRecord.keys.some((key) => key === field)
  ) {
    return true;
  }

  return isLegacyCompatFieldCompatibilityError(issueRecord.message, field);
}

function* iterateErrorChain(error: unknown) {
  let current = error;
  const seen = new Set<unknown>();
  while (current !== undefined && current !== null && !seen.has(current)) {
    yield current;
    seen.add(current);
    if (typeof current !== "object") {
      break;
    }
    current = (current as { cause?: unknown }).cause;
  }
}

function buildUnknownFieldPatterns(field: LegacyCompatFieldName): readonly RegExp[] {
  return [
    new RegExp(`\\bunrecognized key(?:\\(s\\)|s)? in object:.*['"\`]${field}['"\`]`, "i"),
    new RegExp(`\\badditional propert(?:y|ies)\\b.*['"\`]${field}['"\`]`, "i"),
    new RegExp(`\\bmust not have additional propert(?:y|ies)\\b.*['"\`]${field}['"\`]`, "i"),
    new RegExp(
      `\\b(?:unexpected|extraneous)\\s+(?:property|properties|field|fields|key|keys)\\b.*['"\`]${field}['"\`]`,
      "i",
    ),
    new RegExp(
      `\\b(?:unknown|invalid)\\s+(?:property|properties|field|fields|key|keys)\\b.*['"\`]${field}['"\`]`,
      "i",
    ),
    new RegExp(`['"\`]${field}['"\`].*\\b(?:was|is)\\s+not allowed\\b`, "i"),
    new RegExp(`"code"\\s*:\\s*"unrecognized_keys"[^]*"${field}"`, "i"),
  ] as const;
}

const LEGACY_UNKNOWN_FIELD_PATTERNS = {
  sessionKey: buildUnknownFieldPatterns("sessionKey"),
  runtimeContext: buildUnknownFieldPatterns("runtimeContext"),
} as const satisfies Record<LegacyCompatFieldName, readonly RegExp[]>;

function isLegacyCompatFieldUnknownFieldValidationMessage(
  message: string,
  field: LegacyCompatFieldName,
): boolean {
  return LEGACY_UNKNOWN_FIELD_PATTERNS[field].some((pattern) => pattern.test(message));
}

function isLegacyCompatFieldCompatibilityError(
  error: unknown,
  field: LegacyCompatFieldName,
): boolean {
  for (const candidate of iterateErrorChain(error)) {
    if (Array.isArray(candidate)) {
      if (candidate.some((entry) => issueRejectsLegacyFieldStrictly(entry, field))) {
        return true;
      }
      continue;
    }

    if (typeof candidate === "string") {
      if (isLegacyCompatFieldUnknownFieldValidationMessage(candidate, field)) {
        return true;
      }
      continue;
    }

    if (!candidate || typeof candidate !== "object") {
      continue;
    }

    const issueContainer = candidate as {
      message?: unknown;
      issues?: unknown;
      errors?: unknown;
    };

    if (
      Array.isArray(issueContainer.issues) &&
      issueContainer.issues.some((issue) => issueRejectsLegacyFieldStrictly(issue, field))
    ) {
      return true;
    }

    if (
      Array.isArray(issueContainer.errors) &&
      issueContainer.errors.some((issue) => issueRejectsLegacyFieldStrictly(issue, field))
    ) {
      return true;
    }

    if (
      typeof issueContainer.message === "string" &&
      isLegacyCompatFieldUnknownFieldValidationMessage(issueContainer.message, field)
    ) {
      return true;
    }
  }

  return false;
}

function collectLegacyCompatRejectedFields(error: unknown): LegacyCompatFieldName[] {
  return LEGACY_COMPAT_FIELDS.filter((field) =>
    isLegacyCompatFieldCompatibilityError(error, field),
  );
}

async function invokeWithLegacySessionKeyCompat<TResult, TParams extends SessionKeyCompatParams>(
  method: (params: TParams) => Promise<TResult> | TResult,
  params: TParams,
  opts?: {
    onLegacyModeDetected?: (fields: LegacyCompatFieldName[]) => void;
  },
): Promise<TResult> {
  if (!hasOwnLegacyCompatFields(params)) {
    return await method(params);
  }

  let currentParams = params;
  while (true) {
    try {
      return await method(currentParams);
    } catch (error) {
      const presentRejectedFields = collectLegacyCompatRejectedFields(error).filter((field) =>
        getOwnLegacyCompatFields(currentParams).includes(field),
      );
      if (presentRejectedFields.length === 0) {
        throw error;
      }
      opts?.onLegacyModeDetected?.(presentRejectedFields);
      currentParams = withoutLegacyCompatFields(currentParams, presentRejectedFields);
    }
  }
}

function wrapContextEngineWithSessionKeyCompat(engine: ContextEngine): ContextEngine {
  const marked = engine as ContextEngine & {
    [LEGACY_SESSION_KEY_COMPAT]?: boolean;
  };
  if (marked[LEGACY_SESSION_KEY_COMPAT]) {
    return engine;
  }

  let isLegacy = false;
  const legacyFields = new Set<LegacyCompatFieldName>();
  const proxy: ContextEngine = new Proxy(engine, {
    get(target, property, receiver) {
      if (property === LEGACY_SESSION_KEY_COMPAT) {
        return true;
      }

      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") {
        return value;
      }

      if (!isSessionKeyCompatMethodName(property)) {
        return value.bind(target);
      }

      return (params: SessionKeyCompatParams) => {
        const method = value.bind(target) as (params: SessionKeyCompatParams) => unknown;
        const compatFieldsInParams = getOwnLegacyCompatFields(params);
        const knownLegacyFields = compatFieldsInParams.filter((field) => legacyFields.has(field));
        const hasUntestedCompatFields = compatFieldsInParams.some(
          (field) => !legacyFields.has(field),
        );
        if (isLegacy && knownLegacyFields.length > 0 && !hasUntestedCompatFields) {
          return method(withoutLegacyCompatFields(params, knownLegacyFields));
        }
        const retryParams =
          isLegacy && knownLegacyFields.length > 0
            ? withoutLegacyCompatFields(params, knownLegacyFields)
            : params;
        return invokeWithLegacySessionKeyCompat(method, retryParams, {
          onLegacyModeDetected: (detectedFields) => {
            isLegacy = true;
            for (const field of detectedFields) {
              legacyFields.add(field);
            }
          },
        });
      };
    },
  });
  return proxy;
}

// ---------------------------------------------------------------------------
// Registry (module-level singleton)
// ---------------------------------------------------------------------------

const CONTEXT_ENGINE_REGISTRY_STATE = Symbol.for("openclaw.contextEngineRegistryState");
const CORE_CONTEXT_ENGINE_OWNER = "core";
const PUBLIC_CONTEXT_ENGINE_OWNER = "public-sdk";

type ContextEngineRegistryState = {
  engines: Map<
    string,
    {
      factory: ContextEngineFactory;
      owner: string;
    }
  >;
};

// Keep context-engine registrations process-global so duplicated dist chunks
// still share one registry map at runtime.
function getContextEngineRegistryState(): ContextEngineRegistryState {
  const globalState = globalThis as typeof globalThis & {
    [CONTEXT_ENGINE_REGISTRY_STATE]?: ContextEngineRegistryState;
  };
  if (!globalState[CONTEXT_ENGINE_REGISTRY_STATE]) {
    globalState[CONTEXT_ENGINE_REGISTRY_STATE] = {
      engines: new Map(),
    };
  }
  return globalState[CONTEXT_ENGINE_REGISTRY_STATE];
}

function requireContextEngineOwner(owner: string): string {
  const normalizedOwner = owner.trim();
  if (!normalizedOwner) {
    throw new Error(
      `registerContextEngineForOwner: owner must be a non-empty string, got ${JSON.stringify(owner)}`,
    );
  }
  return normalizedOwner;
}

/**
 * Register a context engine implementation under an explicit trusted owner.
 */
export function registerContextEngineForOwner(
  id: string,
  factory: ContextEngineFactory,
  owner: string,
  opts?: RegisterContextEngineForOwnerOptions,
): ContextEngineRegistrationResult {
  const normalizedOwner = requireContextEngineOwner(owner);
  const registry = getContextEngineRegistryState().engines;
  const existing = registry.get(id);
  if (
    id === defaultSlotIdForKey("contextEngine") &&
    normalizedOwner !== CORE_CONTEXT_ENGINE_OWNER
  ) {
    return { ok: false, existingOwner: CORE_CONTEXT_ENGINE_OWNER };
  }
  if (existing && existing.owner !== normalizedOwner) {
    return { ok: false, existingOwner: existing.owner };
  }
  if (existing && opts?.allowSameOwnerRefresh !== true) {
    return { ok: false, existingOwner: existing.owner };
  }
  registry.set(id, { factory, owner: normalizedOwner });
  return { ok: true };
}

/**
 * Public SDK entry point for third-party registrations.
 *
 * This path is intentionally unprivileged: it cannot claim core-owned ids and
 * it cannot safely refresh an existing registration because the caller's
 * identity is not authenticated.
 */
export function registerContextEngine(
  id: string,
  factory: ContextEngineFactory,
): ContextEngineRegistrationResult {
  return registerContextEngineForOwner(id, factory, PUBLIC_CONTEXT_ENGINE_OWNER);
}

/**
 * Return the factory for a registered engine, or undefined.
 */
export function getContextEngineFactory(id: string): ContextEngineFactory | undefined {
  return getContextEngineRegistryState().engines.get(id)?.factory;
}

/**
 * List all registered engine ids.
 */
export function listContextEngineIds(): string[] {
  return [...getContextEngineRegistryState().engines.keys()];
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/**
 * Resolve which ContextEngine to use based on plugin slot configuration.
 *
 * Resolution order:
 *   1. `config.plugins.slots.contextEngine` (explicit slot override)
 *   2. Default slot value ("legacy")
 *
 * Throws if the resolved engine id has no registered factory.
 */
export async function resolveContextEngine(config?: OpenClawConfig): Promise<ContextEngine> {
  const slotValue = config?.plugins?.slots?.contextEngine;
  const engineId =
    typeof slotValue === "string" && slotValue.trim()
      ? slotValue.trim()
      : defaultSlotIdForKey("contextEngine");

  const entry = getContextEngineRegistryState().engines.get(engineId);
  if (!entry) {
    throw new Error(
      `Context engine "${engineId}" is not registered. ` +
        `Available engines: ${listContextEngineIds().join(", ") || "(none)"}`,
    );
  }

  return wrapContextEngineWithSessionKeyCompat(await entry.factory());
}
