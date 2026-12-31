import { describe, expect, it } from "vitest";
import { repertoireSection } from "../src/repertoire.js";
import { teamSince } from "../src/team.js";
import { teamRepertoire } from "../src/team-repertoire.js";

// A Monday. The window opens on 09-22; a client first seen by 09-21 is observable for a full window.
const TODAY = new Date("2026-10-19T12:00:00Z");
const WEEKS = ["2026-09-29", "2026-10-06", "2026-10-13", "2026-10-19"];

type Fields = Record<string, unknown>;

function ev(day: string, event: string, fields: Fields = {}): Fields {
  return {
    timestamp: `${day}T10:00:00.000Z`,
    source: "hook",
    event,
    codebase: "acme/app",
    ai_tool: "claude_code",
    session_id: `s-${day}`,
    version: "1.4.0",
    ...fields,
  };
}

// Seen long before the window, and active in two weeks of it, so placement applies.
function active(fields: Fields = {}): Fields[] {
  return [
    ev("2026-09-01", "session_started", { session_id: "old", ...fields }),
    ev(WEEKS[1], "session_started", fields),
    ev(WEEKS[2], "subagent_spawned", fields),
    ev(WEEKS[3], "subagent_spawned", fields),
  ];
}

const base = { today: TODAY, since: teamSince(30, TODAY) };
const nobodyWithheld = () => false;
const only =
  (...names: string[]) =>
  (developer: string) =>
    names.includes(developer);

describe("teamRepertoire", () => {
  it("counts a withheld developer in the funnel but never names them in the heatmap", () => {
    const events = new Map([
      ["bea", active()],
      ["al", active()],
      ["cy", active()],
      ["di", active()],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: only("cy", "di") });
    if (!section.enabled) throw new Error("expected an enabled section");

    const funnel = section.adoption_funnel;
    if (!funnel.enabled) throw new Error("expected the funnel");
    for (const row of funnel.practices) {
      expect(row.unobserved + row.adopted + row.recurring + row.insufficient_data).toBe(4);
    }

    expect(section.practice_heatmap).toEqual({
      enabled: true,
      competencies: (
        repertoireSection(active(), TODAY) as { competencies: { name: string }[] }
      ).competencies.map((c) => c.name),
      engineers: ["al", "bea"].map((developer) => ({
        developer,
        competencies: (repertoireSection(active(), TODAY) as { competencies: unknown[] })
          .competencies,
      })),
      engineers_named: 2,
      engineers_withheld: 2,
    });
  });

  it("reads a developer on Windows as their own report does, never as Unobserved", () => {
    const events = new Map([
      ["al", active()],
      ["bea", active()],
    ]);
    const own = repertoireSection(active(), TODAY, true) as {
      competencies: { name: string; state: string }[];
    };
    expect(own.competencies).toContainEqual(
      expect.objectContaining({ name: "Evals", state: "insufficient_data" }),
    );

    const section = teamRepertoire(events, {
      ...base,
      withheld: nobodyWithheld,
      windows: only("al"),
    });
    expect(section).toMatchObject({
      practice_heatmap: {
        engineers: [
          { developer: "al", competencies: own.competencies },
          {
            developer: "bea",
            competencies: expect.arrayContaining([
              expect.objectContaining({ name: "Evals", state: "unobserved" }),
            ]),
          },
        ],
      },
      adoption_funnel: {
        practices: expect.arrayContaining([
          { name: "Evals", unobserved: 1, adopted: 0, recurring: 0, insufficient_data: 1 },
        ]),
      },
    });
  });

  it("withholds the funnel when exactly one withheld developer has data, rather than sending counts that give them away", () => {
    const one = new Map([
      ["al", active()],
      ["bea", active()],
      ["cy", active()],
    ]);
    expect(teamRepertoire(one, { ...base, withheld: only("cy") })).toMatchObject({
      enabled: true,
      adoption_funnel: { enabled: false, reason: "insufficient_data" },
    });

    // Withheld with no data in the window gives nothing away, so the funnel is shown.
    const idle = new Map<string, Fields[]>([
      ["al", active()],
      ["bea", active()],
      ["cy", []],
    ]);
    expect(teamRepertoire(idle, { ...base, withheld: only("cy") })).toMatchObject({
      adoption_funnel: { enabled: true },
    });
  });

  it("names nobody when every developer with data is withheld", () => {
    const events = new Map<string, Fields[]>([
      ["al", []],
      ["cy", active()],
      ["di", active()],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: only("cy", "di") });
    expect(section).toMatchObject({
      enabled: true,
      practice_heatmap: { enabled: false, reason: "insufficient_data" },
      adoption_funnel: { enabled: true },
    });
  });

  it("has nothing to say when nobody had a session in the window, a manual scan included", () => {
    const events = new Map([
      [
        "al",
        [
          ev("2026-09-01", "session_started"),
          ev(WEEKS[3], "artifact_found", { session_id: "scan", artifact_type: "context_file" }),
        ],
      ],
    ]);
    expect(teamRepertoire(events, { ...base, withheld: nobodyWithheld })).toEqual({
      enabled: false,
      reason: "insufficient_data",
    });
  });

  it("counts skills, custom sub-agents and connectors by engineers, folding one connector's spellings", () => {
    const events = new Map([
      [
        "al",
        [
          ...active(),
          ev(WEEKS[3], "prompt_submitted", { command_name: "review" }),
          ev(WEEKS[3], "prompt_submitted", { command_name: "deploy" }),
          ev(WEEKS[3], "subagent_spawned", { agent_type: "my-reviewer" }),
          ev(WEEKS[3], "subagent_spawned", { agent_type: "Explore" }),
          ev(WEEKS[3], "tool_use_completed", {
            tool_name: "mcp__claude_ai_Slack__slack_read_channel",
          }),
          ev(WEEKS[3], "tool_use_completed", { tool_name: "mcp__linear__create_issue" }),
        ],
      ],
      [
        "bea",
        [
          ...active(),
          ev(WEEKS[3], "prompt_submitted", { command_name: "review" }),
          ev(WEEKS[3], "tool_use_completed", {
            tool_name: "post_message",
            mcp_server_name: "slack",
          }),
        ],
      ],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: nobodyWithheld });
    expect(section).toMatchObject({
      team_stats: {
        enabled: true,
        skill_reuse: [
          { name: "review", engineers: 2 },
          { name: "deploy", engineers: 1 },
        ],
        subagent_reuse: [{ name: "my-reviewer", engineers: 1 }],
        connectors: [
          { name: "Slack", engineers: 2, reads: true, writes: true },
          { name: "Linear", engineers: 1, reads: false, writes: true },
        ],
      },
    });
  });

  it("counts repos with session activity, the artifact types scans found in them, and MCP in use by two engineers", () => {
    const scan = (codebase: string, artifact_type: string) =>
      ev(WEEKS[3], "artifact_found", { session_id: "scan", codebase, artifact_type });
    const mcp = (codebase: string) =>
      ev(WEEKS[3], "tool_use_completed", { codebase, tool_name: "mcp__linear__get_issue" });
    const events = new Map([
      [
        "al",
        [
          ...active(),
          ev(WEEKS[3], "session_started", { codebase: "acme/api" }),
          ev(WEEKS[3], "session_started", { codebase: "local/scratch" }),
          scan("acme/app", "mcp_config"),
          scan("acme/app", "claude_skills"),
          scan("acme/api", "codex_skills"),
          mcp("acme/app"),
        ],
      ],
      ["bea", [...active(), mcp("acme/app")]],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: nobodyWithheld });
    expect(section).toMatchObject({
      team_stats: {
        repos: 2,
        artifact_types: [
          { name: "Skills", repos: 2 },
          { name: "MCP config", repos: 1 },
        ],
        mcp_repos_in_use: 1,
      },
    });
  });

  it("marks a connector called only through read verbs as reads, one with no verb as neither, and skips one with no name", () => {
    const call = (tool_name: string, fields: Fields = {}) =>
      ev(WEEKS[3], "tool_use_completed", { tool_name, ...fields });
    const events = new Map([
      [
        "al",
        [
          ...active(),
          call("mcp__figma__queryDesignTokens"),
          call("mcp__claude_ai_Notion__getHTTPPage"),
          call("mcp__acme_db-2__"),
          call("mcp__---__get_page"),
        ],
      ],
      ["bea", [...active(), call("search_files", { mcp_server_name: "figma-desktop" })]],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: nobodyWithheld });
    if (!section.enabled || !section.team_stats.enabled) throw new Error("expected team stats");
    expect(section.team_stats.connectors).toEqual([
      { name: "Figma", engineers: 2, reads: true, writes: false },
      { name: "Acme Db 2", engineers: 1 },
      { name: "Notion", engineers: 1, reads: true, writes: false },
    ]);
  });

  it("reads a harness name that is an inherited property as an unknown harness", () => {
    const events = new Map([
      ["bea", [ev(WEEKS[3], "session_started", { ai_tool: "__proto__" })]],
      ["al", active()],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: nobodyWithheld });
    if (!section.enabled || !section.team_stats.enabled) throw new Error("expected team stats");
    expect(section.team_stats).toHaveProperty("skill_reuse");
  });

  it("leaves skill reuse out, rather than empty, when no harness the team ran can report it", () => {
    const codex = { ai_tool: "codex" };
    const events = new Map([
      ["al", [...active(codex), ev(WEEKS[3], "prompt_submitted", codex)]],
      ["bea", active(codex)],
    ]);
    const section = teamRepertoire(events, { ...base, withheld: nobodyWithheld });
    if (!section.enabled || !section.team_stats.enabled) throw new Error("expected team stats");
    expect(section.team_stats).not.toHaveProperty("skill_reuse");
    expect(section.team_stats).toHaveProperty("subagent_reuse");
  });
});
