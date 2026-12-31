// Target: test/team-history.test.ts
import { describe, expect, it } from "vitest";
import { repertoireSection } from "../src/repertoire.js";
import { MAX_HISTORY_DAYS, teamSince } from "../src/team.js";
import { teamJudgement } from "../src/team-judgement.js";
import { teamRepertoire } from "../src/team-repertoire.js";

// A Monday. The repertoire window opens on 09-22.
const TODAY = new Date("2026-10-19T12:00:00Z");
const nobody = () => false;

type Fields = Record<string, unknown>;

describe("teamSince", () => {
  it("reaches back to the window before this one for a long report", () => {
    // 30 days: this window opens 09-19, the one before it on 08-19.
    expect(teamSince(30, TODAY)).toBe("2026-08-19");
  });

  it("still covers the 28-day repertoire window for a short report", () => {
    expect(teamSince(1, TODAY)).toBe("2026-09-22");
    expect(teamSince(10, TODAY)).toBe("2026-09-22");
  });

  it("never asks for more than the server serves", () => {
    expect(MAX_HISTORY_DAYS).toBe(366);
    expect(teamSince(365, TODAY)).toBe("2025-10-18");
  });
});

// Over 10 days this window opens 10-09 and the one before it runs from 09-28 to 10-08.
const NOW = "2026-10-13";
const BEFORE = "2026-09-29";
function accepted(id: string, day: string, lines: number): Fields[] {
  const steps: [string, Fields][] = [
    ["prompt_submitted", { prompt_intent: "task", classifier_version: "cb-test" }],
    ["tool_use_completed", { tool_intent: "edit", lines_changed: lines }],
    ["prompt_submitted", { prompt_intent: "approval", classifier_version: "cb-test" }],
  ];
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T${String(8 + i).padStart(2, "0")}:00:00.000Z`,
    event,
    ai_tool: "claude_code",
    session_id: id,
    codebase: "acme/web",
    ...fields,
  }));
}
const watch = (since: string) =>
  teamJudgement(new Map([["al", [...accepted("a1", NOW, 30), ...accepted("a0", BEFORE, 7)]]]), {
    days: 10,
    today: TODAY,
    gatedClassifiers: new Set(["cb-test"]),
    withheld: nobody,
    since,
  }).wholesale_watch;

describe("wholesale watch over the fetched history", () => {
  it("compares with the window before when the history covers all of it", () => {
    expect(watch("2026-09-28")).toMatchObject({
      sessions: { last_window: { unchallenged: 1, total: 1 } },
      lines: { last_window: { unchallenged: 7, total: 7 } },
    });
  });

  it("leaves the window before out when the history starts inside it", () => {
    const view = watch("2026-09-29");
    if (!view.enabled) throw new Error("expected the view");
    expect(view.sessions).toEqual({ this_window: { unchallenged: 1, total: 1 } });
    expect(view.lines).toEqual({ this_window: { unchallenged: 30, total: 30 } });
  });
});

const WEEKS = ["2026-10-06", "2026-10-13", "2026-10-19"];
function ev(day: string, event: string): Fields {
  return {
    timestamp: `${day}T10:00:00.000Z`,
    source: "hook",
    event,
    codebase: "acme/app",
    ai_tool: "claude_code",
    session_id: `s-${day}`,
    version: "1.4.0",
  };
}
// Active in three weeks of the window, but nothing fetched from before it.
const recent = [
  ev(WEEKS[0], "session_started"),
  ev(WEEKS[1], "subagent_spawned"),
  ev(WEEKS[2], "subagent_spawned"),
];
const longAgo = { ai_tool: "claude_code", version: "1.4.0", first_day: "2026-09-01" };
const states = (section: ReturnType<typeof teamRepertoire>) => {
  if (!section.enabled || !section.practice_heatmap.enabled)
    throw new Error("expected the heatmap");
  return section.practice_heatmap.engineers[0].competencies.map((c) => c.state);
};

describe("the 28-day check reads first-seen days from the caller", () => {
  it("judges a developer whose client was first seen before the window", () => {
    const section = teamRepertoire(new Map([["al", recent]]), {
      today: TODAY,
      withheld: nobody,
      since: "2026-09-22",
      clientVersions: () => [longAgo],
    });
    const own = repertoireSection(recent, TODAY, false, [longAgo]) as {
      competencies: { state: string }[];
    };
    expect(states(section)).toEqual(own.competencies.map((c) => c.state));
    expect(states(section).some((s) => s !== "insufficient_data")).toBe(true);
  });

  it("keeps insufficient data when no first-seen day reaches before the window", () => {
    const section = teamRepertoire(new Map([["al", recent]]), {
      today: TODAY,
      withheld: nobody,
      since: "2026-09-22",
    });
    expect(states(section).every((s) => s === "insufficient_data")).toBe(true);
  });

  it("takes the earliest day when the rows and the caller disagree", () => {
    const rows = [ev("2026-09-01", "session_started"), ...recent];
    const later = { ...longAgo, first_day: "2026-10-01" };
    const own = repertoireSection(rows, TODAY, false, [later]) as {
      competencies: { state: string }[];
    };
    const plain = repertoireSection(rows, TODAY) as { competencies: { state: string }[] };
    expect(own.competencies).toEqual(plain.competencies);
  });
});
