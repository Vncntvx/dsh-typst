import { expect, it } from "vitest";
import {
  bareFontScaleViolations,
  hoverMediaViolations,
  literalColorViolations,
  localTokenViolations,
  unknownTokenViolations,
  type StyleGuard,
} from "../../scripts/style-guard.mjs";

const PALETTE = { dsw: ["--dsw-alias-label-primary"], dsh: [] };

it("rejects a token reference missing from the pinned theme", () => {
  expect(
    unknownTokenViolations(
      {
        file: "x.css",
        css: ".row { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-missing); }",
      },
      PALETTE,
    ).map(({ detail }) => detail),
  ).toEqual(["var(--dsw-alias-missing) names no published token"]);
});

it.each<[string, StyleGuard, string, string]>([
  [
    "a theme token definition",
    localTokenViolations,
    ".row { --dsw-alias-label-primary: currentColor; }",
    ".row { --dsw-elevation-stroke-color: var(--dsw-alias-border-l2); }",
  ],
  [
    "a literal colour",
    literalColorViolations,
    ".row { color: #123abc; }",
    ".row { color: var(--dsw-alias-label-primary); }",
  ],
  [
    "a literal font size",
    bareFontScaleViolations,
    "input { font-size: 16px; }",
    "@media (pointer: coarse) { input { font-size: 16px; } }",
  ],
  [
    "an ungated hover",
    hoverMediaViolations,
    ".row:hover { color: inherit; }",
    "@media (hover: hover) { .row:hover { color: inherit; } }",
  ],
])(
  "rejects %s and accepts the supported form",
  (_name, guard, invalid, valid) => {
    expect(guard({ file: "x.css", css: invalid }, PALETTE)).toHaveLength(1);
    expect(guard({ file: "x.css", css: valid }, PALETTE)).toEqual([]);
  },
);
