// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import type { ComponentProps } from "react";
import { en } from "../../src/client/locales.js";
import { frame } from "./helpers/frame.js";
import {
  MainFileMenu,
  type DocumentPortal,
} from "../../src/client/MainFileMenu.js";

const Portal: DocumentPortal = ({ children }) =>
  createPortal(children, document.body);
const noDiscovery = vi.fn(async () => ({
  ok: true as const,
  value: { candidates: 0, includeExcluded: false, errors: [] },
}));
const noSetMain = vi.fn(async () => ({
  ok: true as const,
  value: { main: "main.typ" },
}));

function Menu(props: Omit<ComponentProps<typeof MainFileMenu>, "Portal">) {
  return <MainFileMenu {...props} Portal={Portal} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("opens the menu card, filters rows and picks a file", async () => {
  const setMain = vi.fn(async () => ({
    ok: true as const,
    value: { main: "slides.typ" },
  }));
  const discover = vi.fn(async () => ({
    ok: true as const,
    value: { candidates: 2, includeExcluded: false, errors: [] },
  }));
  const value = frame();
  render(
    <Menu
      frame={value}
      discover={discover}
      setMain={setMain}
      t={(key) => en[key]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "main.typ" }));
  expect(screen.getByRole("searchbox")).toBeDefined();
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "slides" },
  });
  const rows = screen.getAllByRole("menuitem");
  expect(rows).toHaveLength(1);
  fireEvent.click(rows[0]!);
  expect(setMain).toHaveBeenCalledWith("slides.typ");
});

it("anchors the portaled card to the trigger through a CSS anchor name", () => {
  render(
    <Menu
      frame={frame()}
      discover={noDiscovery}
      setMain={noSetMain}
      t={(key) => en[key]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "main.typ" });
  fireEvent.click(trigger);
  const card = screen.getByRole("dialog", { name: en["main.choose"] });
  // The trigger publishes the anchor name and the card names it as its
  // position anchor, so the harness's CSS anchor positioning places the
  // card instead of a JS measurement.
  const anchor = trigger.style.getPropertyValue("anchor-name");
  expect(anchor).not.toBe("");
  expect(card.style.getPropertyValue("position-anchor")).toBe(anchor);
});

it("does not show a defensive recompile notice in the card", () => {
  render(
    <Menu
      frame={frame()}
      discover={noDiscovery}
      setMain={noSetMain}
      t={(key) => en[key]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "main.typ" }));
  expect(screen.queryByText(/recompile/i)).toBeNull();
});

it("keeps form controls outside the menu role and leaves editing keys alone", () => {
  const value = frame();
  render(
    <Menu
      frame={value}
      discover={noDiscovery}
      setMain={noSetMain}
      t={(key) => en[key]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "main.typ" }));
  const card = screen.getByRole("dialog", { name: en["main.choose"] });
  const list = screen.getByRole("menu", { name: en["main.choose"] });
  const search = screen.getByRole("searchbox");
  expect(card.contains(search)).toBe(true);
  expect(list.contains(search)).toBe(false);
  expect(
    screen.getAllByRole("menuitem").every((row) => list.contains(row)),
  ).toBe(true);
  // Home/End in a text field must move the caret, not focus a menu row.
  fireEvent.keyDown(search, { key: "End" });
  expect(document.activeElement).toBe(search);
  const path = screen.getByRole("textbox", { name: en["main.path"] });
  path.focus();
  fireEvent.keyDown(path, { key: "Home" });
  expect(document.activeElement).toBe(path);
});

it("moves focus between candidate rows from the list's own key handler", () => {
  const value = frame();
  render(
    <Menu
      frame={value}
      discover={noDiscovery}
      setMain={noSetMain}
      t={(key) => en[key]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "main.typ" }));
  const list = screen.getByRole("menu", { name: en["main.choose"] });
  const rows = screen.getAllByRole("menuitem");
  fireEvent.keyDown(list, { key: "End" });
  expect(document.activeElement).toBe(rows.at(-1));
  fireEvent.keyDown(list, { key: "Home" });
  expect(document.activeElement).toBe(rows[0]);
});

it("focuses search on open and returns focus on Escape", () => {
  render(
    <Menu
      frame={frame()}
      discover={noDiscovery}
      setMain={noSetMain}
      t={(key) => en[key]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "main.typ" });
  fireEvent.click(trigger);
  const search = screen.getByRole("searchbox");
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("dismisses when focus leaves and keeps outside focus after a pending pick", async () => {
  const result = Promise.withResolvers<{
    ok: true;
    value: { main: string };
  }>();
  const setMain = vi.fn(() => result.promise);
  render(
    <>
      <Menu
        frame={frame()}
        discover={noDiscovery}
        setMain={setMain}
        t={(key) => en[key]}
      />
      <button type="button">Outside</button>
    </>,
  );
  fireEvent.click(screen.getByRole("button", { name: "main.typ" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "slides.typ" }));
  const outside = screen.getByRole("button", { name: "Outside" });
  act(() => outside.focus());
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () =>
    result.resolve({ ok: true, value: { main: "slides.typ" } }),
  );
  expect(document.activeElement).toBe(outside);
});
