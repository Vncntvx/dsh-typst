// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RemoteError } from "@deepseek-ai/dsh-typert-protocol";
import { SetupPanel } from "../../src/client/SetupPanel.js";
import { en } from "../../src/client/locales.js";
import { frame } from "./helpers/frame.js";
afterEach(cleanup);
it("reviews setup without hiding manual recovery and reports recheck failure", async () => {
  const value = frame();
  value.toolchain = { state: "missing" };
  const onRequest = vi.fn(),
    recheck = vi.fn(async () => ({
      ok: false as const,
      error: new RemoteError("typst/watch-failed", "lookup failed", {
        code: "TYPST_WATCH_FAILED",
      }),
    }));
  const restart = vi.fn(async () => ({ ok: true as const, value }));
  render(
    <SetupPanel
      frame={value}
      t={(key) => en[key]}
      onRequest={onRequest}
      recheck={recheck}
      restart={restart}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: en["setup.reviewRequest"] }),
  );
  expect(onRequest.mock.calls[0][0].context).toContain("OS unknown");
  expect(onRequest.mock.calls[0][0].context).not.toContain("brew");
  expect(screen.getByRole("button", { name: "Check again" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Check again" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "lookup failed",
  );
  expect(
    screen
      .getByRole("button", { name: "Restart preview" })
      .hasAttribute("disabled"),
  ).toBe(false);
});
