import { describe, it, expect } from "vitest";
import {
  defaultStorePath,
  resolveStorePath,
  storePathFor,
} from "../../src/cli/store-path.js";

describe("resolveStorePath — pick the Store DB for a command invocation", () => {
  it("defaults to the single-target store when neither --db nor --target is given", () => {
    expect(resolveStorePath({})).toBe(defaultStorePath());
    expect(resolveStorePath({})).toBe(".tutor/corpus.db");
  });

  it("uses --target via storePathFor (a stable per-codebase DB)", () => {
    const target = "/Volumes/home-ext/projects/peak6";
    expect(resolveStorePath({ target })).toBe(storePathFor(target));
    expect(resolveStorePath({ target })).toMatch(/^\.tutor\/corpus-[0-9a-f]{12}\.db$/);
  });

  it("lets an explicit --db win over --target (most specific wins)", () => {
    expect(resolveStorePath({ db: "/tmp/explicit.db", target: "/repo/a" })).toBe(
      "/tmp/explicit.db",
    );
  });

  it("keys distinct targets to distinct DBs, and the same target to the same DB", () => {
    const a = resolveStorePath({ target: "/repo/a" });
    const b = resolveStorePath({ target: "/repo/b" });
    expect(a).not.toBe(b);
    expect(resolveStorePath({ target: "/repo/a" })).toBe(a);
  });
});
