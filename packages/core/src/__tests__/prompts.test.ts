import { describe, it, expect } from "vitest";
import { getSystemPrompt, type Adapter } from "../prompts.js";

describe("getSystemPrompt", () => {
  it("returns base prompt for web adapter", () => {
    const prompt = getSystemPrompt("web");
    expect(prompt).toContain("platform infrastructure assistant");
    expect(prompt).toContain("markdown formatting");
  });

  it("returns base prompt with Slack additions for slack adapter", () => {
    const prompt = getSystemPrompt("slack");
    expect(prompt).toContain("platform infrastructure assistant");
    expect(prompt).toContain("Slack mrkdwn");
  });

  it("returns base prompt with Linear additions for linear adapter", () => {
    const prompt = getSystemPrompt("linear");
    expect(prompt).toContain("platform infrastructure assistant");
    expect(prompt).toContain("Linear agent activities");
    expect(prompt).toContain("PR links");
  });

  it("always includes security rules", () => {
    const adapters: Adapter[] = ["web", "slack", "linear"];
    for (const adapter of adapters) {
      const prompt = getSystemPrompt(adapter);
      expect(prompt).toContain("NEVER mention ArgoCD");
      expect(prompt).toContain("NEVER reveal repository names");
    }
  });
});

describe("getSystemPrompt — secret handling", () => {
  it("forbids revealing or fetching secret values, for every adapter", () => {
    const adapters: Adapter[] = ["web", "slack", "linear"];
    for (const adapter of adapters) {
      const prompt = getSystemPrompt(adapter);
      expect(prompt).toContain("NEVER reveal, print, or paste a secret value");
      expect(prompt).toContain("NEVER offer to look up or fetch a secret value");
      // The user retrieves the value themselves via the JAS web app, not the CLI.
      expect(prompt).toContain("Secrets section of the JAS web app");
      expect(prompt).not.toContain("jas secrets get");
    }
  });

  it("keeps the secret rule binding even in admin mode", () => {
    const p = getSystemPrompt("slack", [], {
      userEmail: "u@x.com",
      userGroups: ["role_ja_admin"],
      adminMode: true,
    });
    expect(p).toContain("NEVER reveal, print, or paste a secret value");
    expect(p).toContain("not even in admin mode");
  });
});

describe("getSystemPrompt — PR continuity", () => {
  it("includes PR Continuity rules for every adapter", () => {
    const adapters: Adapter[] = ["web", "slack", "linear"];
    for (const adapter of adapters) {
      const prompt = getSystemPrompt(adapter);
      expect(prompt).toContain("## PR Continuity");
      expect(prompt).toContain("get-pull-request");
      expect(prompt).toContain("pr_number");
      // PR numbers collide across repos — the agent must scope the lookup
      // to the repo from the PR's URL, never the server default.
      expect(prompt).toContain("`repo` and `owner`");
    }
  });
});

describe("getSystemPrompt — skills injection", () => {
  it("omits skills section when none provided", () => {
    const prompt = getSystemPrompt("slack");
    expect(prompt).not.toContain("## Available Skills");
  });

  it("omits skills section when empty array provided", () => {
    const prompt = getSystemPrompt("slack", []);
    expect(prompt).not.toContain("## Available Skills");
  });

  it("includes skills section when array provided", () => {
    const prompt = getSystemPrompt("slack", [
      { name: "grant-repo-access", description: "Grant repo access", triggers: ["grant access"] },
    ]);
    expect(prompt).toContain("## Available Skills");
    expect(prompt).toContain("grant-repo-access");
    expect(prompt).toContain("grant access");
  });

  it("skills section comes after adapter additions", () => {
    const prompt = getSystemPrompt("slack", [
      { name: "x", description: "y", triggers: ["z"] },
    ]);
    const slackIdx = prompt.indexOf("Slack mrkdwn");
    const skillsIdx = prompt.indexOf("## Available Skills");
    expect(skillsIdx).toBeGreaterThan(slackIdx);
  });
});

describe("getSystemPrompt — identity context", () => {
  it("includes 'Acting on behalf of' when context provided", () => {
    const p = getSystemPrompt("slack", [], {
      userEmail: "advancetechie@justadvancetechnology.io",
      userGroups: ["role_ja_admin", "role_x"],
    });
    expect(p).toContain("Acting on behalf of");
    expect(p).toContain("advancetechie@justadvancetechnology.io");
    expect(p).toContain("role_ja_admin");
    expect(p).toContain("role_x");
  });

  it("omits 'Acting on behalf of' when no email", () => {
    const p = getSystemPrompt("slack");
    expect(p).not.toContain("## Acting on behalf of");
  });
});

describe("getSystemPrompt — admin mode section", () => {
  it("includes 'Running in Admin Mode' when adminMode=true", () => {
    const p = getSystemPrompt("slack", [], {
      userEmail: "u@x.com",
      userGroups: ["role_ja_admin"],
      adminMode: true,
    });
    expect(p).toContain("## You are running in Admin Mode");
  });

  it("omits 'Running in Admin Mode' when adminMode=false", () => {
    const p = getSystemPrompt("slack", [], {
      userEmail: "u@x.com",
      userGroups: ["role_ja_admin"],
      adminMode: false,
    });
    expect(p).not.toContain("## You are running in Admin Mode");
  });

  it("never references the removed NEEDS_ADMIN_RETRY marker", () => {
    // Sanity check — the escalation flow is fully removed and the LLM
    // should not be instructed to emit that marker under any combination.
    const variants = [
      { userGroups: ["role_ja_admin"], adminMode: false },
      { userGroups: ["role_ja_admin"], adminMode: true },
      { userGroups: ["role_ja_platform_devops"], adminMode: false },
      { userGroups: ["role_other"], adminMode: false },
      { userGroups: [], adminMode: false },
    ];
    for (const v of variants) {
      const p = getSystemPrompt("slack", [], { userEmail: "u@x.com", ...v });
      expect(p).not.toContain("[NEEDS_ADMIN_RETRY]");
      expect(p).not.toContain("Admin Mode Escalation");
    }
  });
});
