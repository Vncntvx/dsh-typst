import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { SourceMatch } from "../contract.js";
/** Resolves source matches for a preview selection; throws when the lookup fails. */
export async function resolveSelection(
  locateSource: (
    text: string,
    focus: string | null,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<{ matches: SourceMatch[] }>>,
  text: string,
  focus: string | null = null,
  signal?: AbortSignal,
): Promise<SourceMatch[]> {
  const result = await locateSource(text.trim(), focus, signal);
  if (!result.ok) throw new Error(result.error.message);
  return result.value.matches;
}
