/**
 * Conformance snapshot for tool policy.
 *
 * Security note:
 * - This is static, build-time information (no runtime I/O, no network exposure).
 * - Intended for CI/tools to detect drift between the implementation policy and
 *   the formal models/extractors.
 */

import { TOOL_GROUPS, TOOL_NAME_ALIASES } from "./tool-policy.js";

export const TOOL_POLICY_CONFORMANCE = {
  toolGroups: TOOL_GROUPS,
  toolNameAliases: TOOL_NAME_ALIASES,
} as const;
