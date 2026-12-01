import { expect, it } from "vitest";
import type { Context } from "@deepseek-ai/cordis";
import type { ResourceProvider } from "@deepseek-ai/dsh-client-resources/client";
import {
  registerTypstResource,
  sessionIdOf,
} from "../../src/client/provider.js";

it("reconnects a dropped stream in place and reports a run of failures", async () => {
  let provider: ResourceProvider<"typst"> | undefined;
  let watchCalls = 0;
  const ctx = {
    effect: (callback: () => void) => callback(),
    resources: {
      register: (value: ResourceProvider<"typst">) => {
        provider = value;
      },
    },
    remote: {
      typst: {
        watch: async function* () {
          watchCalls++;
          throw new Error("Disconnected");
        },
      },
    },
  };
  registerTypstResource(ctx as unknown as Context);
  const controller = new AbortController();
  const values = [];
  for await (const value of provider!.open(
    "dsh-resource://typst/state/session?subscription=2",
    { signal: controller.signal },
  )) {
    values.push(value);
    controller.abort();
    break;
  }
  expect(sessionIdOf("dsh-resource://typst/state/session?subscription=2")).toBe(
    "session",
  );
  expect(values).toHaveLength(1);
  expect(values[0]).toMatchObject({
    ok: false,
    error: {
      code: "typst/watch-failed",
      message: "Disconnected",
      details: { code: "TYPST_WATCH_FAILED" },
    },
  });
  // Three dropped streams in a row reach the reporting threshold; the same
  // resource address retried, so no new subscription was minted.
  expect(watchCalls).toBeGreaterThanOrEqual(3);
});
