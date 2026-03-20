import type { SessionSystemPromptReport } from "../../config/sessions/types.js";

export type EmbeddedAssembleRuntimeContext = {
  systemPromptChars?: number;
  systemPromptTokensEstimate?: number;
  skillsPromptChars?: number;
  toolListChars?: number;
  toolSchemaChars?: number;
  currentPromptChars?: number;
  currentPromptTokensEstimate?: number;
  reservedContextCharsEstimate?: number;
  reservedContextTokensEstimate?: number;
};

type AssembleRuntimePromptReport = {
  systemPrompt?: Pick<SessionSystemPromptReport["systemPrompt"], "chars"> | null;
  skills?: Pick<SessionSystemPromptReport["skills"], "promptChars"> | null;
  tools?: Pick<SessionSystemPromptReport["tools"], "listChars" | "schemaChars"> | null;
};

function normalizeChars(value: unknown): number {
  if (!Number.isFinite(value) || Number(value) <= 0) {
    return 0;
  }
  return Math.max(0, Math.floor(Number(value)));
}

function estimateTokensFromChars(chars: number): number {
  if (chars <= 0) {
    return 0;
  }
  return Math.max(1, Math.ceil(chars / 4));
}

export function buildEmbeddedAssembleRuntimeContext(params: {
  systemPromptText?: string | null;
  prompt?: string | null;
  systemPromptReport?: AssembleRuntimePromptReport | null;
}): EmbeddedAssembleRuntimeContext {
  const report = params.systemPromptReport ?? undefined;
  const systemPromptChars = normalizeChars(
    report?.systemPrompt?.chars ?? params.systemPromptText?.length ?? 0,
  );
  const currentPromptChars = normalizeChars(params.prompt?.length ?? 0);
  const reservedContextCharsEstimate = Math.max(0, systemPromptChars + currentPromptChars);
  return {
    systemPromptChars,
    systemPromptTokensEstimate: estimateTokensFromChars(systemPromptChars),
    skillsPromptChars: normalizeChars(report?.skills?.promptChars ?? 0),
    toolListChars: normalizeChars(report?.tools?.listChars ?? 0),
    toolSchemaChars: normalizeChars(report?.tools?.schemaChars ?? 0),
    currentPromptChars,
    currentPromptTokensEstimate: estimateTokensFromChars(currentPromptChars),
    reservedContextCharsEstimate,
    reservedContextTokensEstimate: estimateTokensFromChars(reservedContextCharsEstimate),
  };
}
