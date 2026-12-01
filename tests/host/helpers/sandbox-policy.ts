import type { Context } from "@deepseek-ai/cordis";

/** Resolve a session's working directory from its header, as the real service does. */
export function provideSandboxPolicy(ctx: Context): void {
  ctx.provide("sandboxPolicy", {
    resolve: ({ session }: { session?: { header?: { cwd?: string } } }) => ({
      workspaceRoot: session?.header?.cwd ?? process.cwd(),
    }),
  } as never);
}
