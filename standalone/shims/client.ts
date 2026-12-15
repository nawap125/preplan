// Standalone replacement for @hatch/space-sdk/client: action calls run
// the same handlers from server/src/actions.ts in the browser, backed
// by the localStorage store in ./sdk.ts. No server, no account.
import { QueryClient } from "@tanstack/react-query";
import { makeCtx } from "./sdk";

export const spaceQueryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, staleTime: 30_000 } },
});

type Handler = (ctx: ReturnType<typeof makeCtx>, args: unknown) => Promise<unknown>;
type ActionDef = { handler: Handler };

type Client<T> = {
  [K in keyof T]: T[K] extends {
    handler: (ctx: never, args: infer A) => Promise<infer R>;
  }
    ? (args: A) => Promise<R>
    : never;
};

export function createActionClient<T extends Record<string, ActionDef>>(): Client<T> {
  // Actions are imported lazily to avoid a cycle (api.ts -> actions ->
  // sdk shim). The proxy resolves the handler on first call.
  let actionsPromise: Promise<Record<string, ActionDef>> | null = null;
  const load = () => {
    actionsPromise ??= import("../../server/src/actions").then(
      (m) => (m as { Actions: Record<string, ActionDef> }).Actions,
    );
    return actionsPromise;
  };
  return new Proxy({} as Client<T>, {
    get(_target, prop: string) {
      return async (args: unknown) => {
        const actions = await load();
        const def = actions[prop];
        if (!def) throw new Error(`Unknown action: ${prop}`);
        return def.handler(makeCtx(), args ?? {});
      };
    },
  });
}

export type ApiResponse<T, K extends keyof T> = T[K] extends (
  args: never,
) => Promise<infer R>
  ? R
  : never;
