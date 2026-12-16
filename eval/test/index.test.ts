import { describe, expect, it } from "vitest";
import { ALL_TASKS, DEFAULT_REGISTRY, PACKAGE_NAME } from "../src/index.ts";

describe("@freefall/eval", () => {
  it("exposes its package name, apps and tasks", () => {
    expect(PACKAGE_NAME).toBe("@freefall/eval");
    expect(DEFAULT_REGISTRY.native.size).toBe(8);
    expect(DEFAULT_REGISTRY.web.size).toBe(4);
    expect(ALL_TASKS.length).toBe(50);
  });
});
