// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { en } from "../../src/client/locales.js";
import { OutlinePanel } from "../../src/client/OutlinePanel.js";
import type { OutlineEntry } from "../../src/client/pdf/outline.js";

afterEach(cleanup);

it("keeps a keyboard entry point when the current bookmark is collapsed", () => {
  const parent: OutlineEntry = {
    id: "chapter",
    title: "Chapter",
    pageIndex: 0,
    depth: 1,
    destination: null,
    parentId: null,
    hasChildren: true,
  };
  const child: OutlineEntry = {
    ...parent,
    id: "section",
    title: "Section",
    pageIndex: 1,
    depth: 2,
    parentId: parent.id,
    hasChildren: false,
  };
  const onNavigate = vi.fn();
  render(
    <OutlinePanel
      entries={[parent, child]}
      error={null}
      t={(key) => en[key]}
      currentPage={1}
      onNavigate={onNavigate}
      onRetry={vi.fn()}
      collapsedIds={[parent.id]}
      onCollapsed={vi.fn()}
    />,
  );
  const row = screen.getByRole("treeitem");
  expect(row.tabIndex).toBe(0);
  row.focus();
  fireEvent.keyDown(row, { key: "Enter" });
  expect(onNavigate).toHaveBeenCalledWith(parent);
});
