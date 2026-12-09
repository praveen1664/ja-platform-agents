import { describe, it, expect } from "vitest";
import { validateServiceKey, extractOnBehalfOf } from "../auth.js";

describe("validateServiceKey", () => {
  it("returns true for matching key", () => {
    expect(validateServiceKey("Bearer my-key", "my-key")).toBe(true);
  });

  it("returns false for wrong key", () => {
    expect(validateServiceKey("Bearer wrong", "my-key")).toBe(false);
  });

  it("returns false for missing Bearer prefix", () => {
    expect(validateServiceKey("my-key", "my-key")).toBe(false);
  });

  it("returns false for empty header", () => {
    expect(validateServiceKey("", "my-key")).toBe(false);
  });

  it("returns false for undefined header", () => {
    expect(validateServiceKey(undefined, "my-key")).toBe(false);
  });
});

describe("extractOnBehalfOf", () => {
  it("returns email from header", () => {
    expect(extractOnBehalfOf("user@test.com")).toBe("user@test.com");
  });

  it("returns null for empty header", () => {
    expect(extractOnBehalfOf("")).toBeNull();
  });

  it("returns null for undefined", () => {
    expect(extractOnBehalfOf(undefined)).toBeNull();
  });
});
