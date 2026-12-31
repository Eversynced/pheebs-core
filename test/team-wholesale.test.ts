import { describe, expect, it } from "vitest";
import { teamSince } from "../src/team.js";
import { teamJudgement } from "../src/team-judgement.js";

const TODAY = new Date("2026-10-19T12:00:00Z");
const base = { days: 10, today: TODAY, gatedClassifiers: new Set(["cb-test"]) };
// Over 10 days the window starts 10-09 and the one before it runs from 09-28 to 10-08.
const NOW = "2026-10-13";
const BEFORE = "2026-10-06";

type Fields = Record<string, unknown>;
type Step = [string, Fields?];

function session(id: string, day: string, codebase: string | undefined, ...steps: Step[]) {
  return steps.map(([event, fields], i) => ({
    timestamp: `${day}T${String(8 + i).padStart(2, "0")}:00:00.000Z`,
    event,
    ai_tool: "claude_code",
    session_id: id,
    ...(codebase && { codebase }),
    ...fields,
  }));
}

const prompt = (intent: string, extra: Fields = {}): Step => [
  "prompt_submitted",
  { prompt_intent: intent, classifier_version: "cb-test", ...extra },
];
const edit = (lines: number): Step => [
  "tool_use_completed",
  { tool_intent: "edit", lines_changed: lines },
];
const test: Step = ["tool_use_completed", { tool_intent: "test_run" }];

const accepted = (id: string, day: string, repo: string | undefined, lines: number) =>
  session(id, day, repo, prompt("task"), edit(lines), prompt("approval"));
const checked = (id: string, day: string, repo: string | undefined, lines: number) =>
  session(id, day, repo, prompt("task"), edit(lines), test, prompt("approval"));
const asked = (id: string, day: string, repo: string, lines: number) =>
  session(
    id,
    day,
    repo,
    prompt("task"),
    edit(lines),
    prompt("direction", { requests_verification: "true" }),
  );

const only =
  (...names: string[]) =>
  (developer: string) =>
    names.includes(developer);
const nobody = () => false;

const watch = (
  team: Record<string, Fields[]>,
  withheld: (d: string) => boolean = nobody,
  days = base.days,
) =>
  teamJudgement(new Map(Object.entries(team)), {
    ...base,
    days,
    since: teamSince(days, TODAY),
    withheld,
  }).wholesale_watch;

const UNAVAILABLE = { enabled: false, reason: "insufficient_data" };

describe("teamJudgement wholesale_watch", () => {
  it("sums this window against the one before and says where this window concentrates", () => {
    const team = {
      al: [
        ...accepted("a1", NOW, "acme/web", 30),
        ...checked("a2", NOW, "acme/api", 10),
        ...accepted("a0", BEFORE, "acme/web", 7),
      ],
      bea: [...asked("b1", NOW, "acme/api", 5), ...checked("b0", BEFORE, "acme/old", 3)],
    };
    expect(watch(team)).toEqual({
      enabled: true,
      lines: {
        this_window: { unchallenged: 30, total: 45 },
        last_window: { unchallenged: 7, total: 10 },
      },
      sessions: {
        this_window: { unchallenged: 1, total: 3 },
        last_window: { unchallenged: 1, total: 2 },
      },
      verification_requested_never_ran: 1,
      by_repo: [
        { codebase: "acme/web", unchallenged: 30, total: 30 },
        { codebase: "acme/api", unchallenged: 0, total: 15 },
      ],
    });
  });

  it("answers the same with or without a withheld developer's events, over either window", () => {
    const named = {
      al: [...accepted("a1", NOW, "acme/web", 30), ...accepted("a0", BEFORE, "acme/web", 7)],
    };
    // Dated so that moving `days` from 10 to 18 moves them between windows.
    const theirs = [
      ...asked("c1", "2026-10-06", "acme/secret", 100),
      ...accepted("c2", "2026-09-20", "acme/secret", 50),
      ...accepted("c3", NOW, "acme/web", 9),
    ];
    for (const days of [10, 18]) {
      const withWork = watch({ ...named, cy: theirs }, only("cy"), days);
      expect(withWork).toEqual(watch({ ...named, cy: [] }, only("cy"), days));
      expect(withWork).toMatchObject({ enabled: true });
    }
  });

  it("is off without a named session in this window, whatever came before or was withheld", () => {
    const team = {
      al: accepted("a0", BEFORE, "acme/web", 7),
      cy: accepted("c1", NOW, "acme/web", 9),
    };
    expect(watch(team, only("cy"))).toEqual(UNAVAILABLE);
  });

  it("reads the window before as long as this one, and leaves it out when it is empty", () => {
    const now = accepted("a1", NOW, "acme/web", 30);
    const edge = watch({ al: [...now, ...accepted("a0", "2026-09-28", "acme/web", 4)] });
    expect(edge).toMatchObject({
      sessions: { last_window: { unchallenged: 1, total: 1 } },
      lines: { last_window: { unchallenged: 4, total: 4 } },
    });
    expect(watch({ al: [...now, ...accepted("a0", "2026-09-27", "acme/web", 4)] })).toEqual({
      enabled: true,
      lines: { this_window: { unchallenged: 30, total: 30 } },
      sessions: { this_window: { unchallenged: 1, total: 1 } },
      verification_requested_never_ran: 0,
      by_repo: [{ codebase: "acme/web", unchallenged: 30, total: 30 }],
    });
  });

  it("leaves out lines and repos that have nothing in them rather than showing zeros", () => {
    expect(watch({ al: accepted("a1", NOW, "acme/web", 0) })).toEqual({
      enabled: true,
      sessions: { this_window: { unchallenged: 1, total: 1 } },
      verification_requested_never_ran: 0,
    });
  });

  it("counts a session with no repo in the totals and in no repo row", () => {
    const view = watch({
      al: [...accepted("a1", NOW, undefined, 30), ...accepted("a2", NOW, "acme/web", 2)],
    });
    expect(view).toMatchObject({
      lines: { this_window: { total: 32 } },
      by_repo: [{ codebase: "acme/web", total: 2 }],
    });
  });

  it("names no repo for a local folder, an unknown one or a codebase that is not text", () => {
    const view = watch({
      al: [
        ...accepted("a1", NOW, "local/scratch", 1),
        ...accepted("a2", NOW, "unknown", 2),
        ...session(
          "a3",
          NOW,
          undefined,
          ["tool_use_completed", { codebase: { at: "x" } }],
          edit(4),
        ),
        ...accepted("a4", NOW, "acme/web", 8),
      ],
    });
    expect(view).toHaveProperty("by_repo", [{ codebase: "acme/web", unchallenged: 8, total: 8 }]);
    expect(view).toMatchObject({ sessions: { this_window: { total: 4 } } });
  });

  it("does not say nobody skipped a check when no labeled session edited anything", () => {
    const silent = session("s1", NOW, "acme/web", edit(5));
    const talk = session("s2", NOW, "acme/web", prompt("direction"));
    const view = watch({ al: [...silent, ...talk] });
    expect(view).toMatchObject({ sessions: { this_window: { total: 1 } } });
    expect(view).not.toHaveProperty("verification_requested_never_ran");
  });

  it("takes nothing from a developer whose own report measured nothing in that window", () => {
    const silent = session("s1", NOW, "acme/web", edit(5));
    expect(watch({ al: silent })).toEqual(UNAVAILABLE);
  });
});
