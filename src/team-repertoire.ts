import {
  type Client,
  type Competency,
  type CompetencyState,
  field,
  inSession,
  isCustomAgent,
  isoDay,
  type Row,
  repertoireSection,
  reportable,
  unplacedCompetencies,
  windowStart,
} from "./repertoire.js";
import { discloses, type TeamEvents, type TeamOptions, type ViewUnavailable } from "./team.js";

/** Per competency, how many of the cohort sit in each state; each row sums to the cohort. */
export interface AdoptionFunnel {
  enabled: true;
  practices: Array<{ name: string } & Record<CompetencyState, number>>;
}

/** Named developers by competency, in their own profile's states. A withheld one is never a row. */
export interface PracticeHeatmap {
  enabled: true;
  competencies: string[];
  engineers: { developer: string; competencies: Competency[] }[];
  engineers_named: number;
  engineers_withheld: number;
}

/** How many developers used each, widest first, then by name. */
export interface Reuse {
  name: string;
  engineers: number;
}

/** `reads` and `writes` are both present once either is true, and both absent when no call named a verb. */
export interface ConnectorReuse extends Reuse {
  reads?: boolean;
  writes?: boolean;
}

/** Every key is optional: a group that cannot be reported is left out, never sent empty. */
export interface TeamStats {
  enabled: true;
  skill_reuse?: Reuse[];
  subagent_reuse?: Reuse[];
  connectors?: ConnectorReuse[];
  /** Repos with session activity in the window: the denominator of the two below. */
  repos?: number;
  artifact_types?: { name: string; repos: number }[];
  mcp_repos_in_use?: number;
}

export type TeamRepertoireSection =
  | ViewUnavailable
  | {
      enabled: true;
      adoption_funnel: AdoptionFunnel | ViewUnavailable;
      practice_heatmap: PracticeHeatmap | ViewUnavailable;
      team_stats: TeamStats | ViewUnavailable;
    };

/**
 * The team's `repertoire` section over the model's trailing 28 days, each developer read by the
 * same rules as their own report.
 */
export function teamRepertoire(events: TeamEvents, options: TeamOptions): TeamRepertoireSection {
  const cohort = [...events].map(([handle, rows]) => readDeveloper(handle, rows, options));
  const active = cohort.filter((d) => d.active);
  if (active.length === 0) return unavailable();

  const clients = new Map<string, Client>();
  for (const row of active.flatMap((d) => d.rows.filter(inSession))) {
    const ai_tool = field(row, "ai_tool") ?? "";
    const version = field(row, "version");
    if (version) clients.set(`${ai_tool}|${version}`, { ai_tool, version });
  }
  const teamClients = [...clients.values()];
  const stats = {
    ...reuseStats(active, options.withheld, teamClients),
    ...connectorStats(cohort, active, options.withheld, teamClients),
    ...repoStats(cohort, options.withheld),
  };

  return {
    enabled: true,
    adoption_funnel: adoptionFunnel(cohort, active, options.withheld),
    practice_heatmap: practiceHeatmap(cohort),
    team_stats: Object.keys(stats).length > 0 ? { enabled: true, ...stats } : unavailable(),
  };
}

const unavailable = (): ViewUnavailable => ({ enabled: false, reason: "insufficient_data" });

interface Developer {
  handle: string;
  withheld: boolean;
  /** Rows inside the window, a manual scan included. */
  rows: Row[];
  active: boolean;
  competencies: Competency[];
}

function readDeveloper(handle: string, rows: readonly unknown[], options: TeamOptions): Developer {
  const since = windowStart(options.today);
  const windowed = rows.filter((value): value is Row => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const at = Date.parse(field(value as Row, "timestamp") ?? "");
    return Number.isFinite(at) && isoDay(new Date(at)) >= since;
  });
  const own = repertoireSection([...rows], options.today, options.windows?.(handle));
  return {
    handle,
    withheld: options.withheld(handle),
    rows: windowed,
    active: windowed.some(inSession),
    // Placement cannot apply to a developer with no session, which is what their own report says.
    competencies: own.enabled ? own.competencies : unplacedCompetencies(),
  };
}

const COMPETENCY_NAMES = unplacedCompetencies().map((c) => c.name);

function adoptionFunnel(
  cohort: Developer[],
  active: Developer[],
  withheld: TeamOptions["withheld"],
): AdoptionFunnel | ViewUnavailable {
  const present = active.map((d) => d.handle);
  if (!discloses(withheld, present)) return unavailable();
  return {
    enabled: true,
    practices: COMPETENCY_NAMES.map((name, i) => {
      const row = { name, unobserved: 0, adopted: 0, recurring: 0, insufficient_data: 0 };
      for (const d of cohort) row[d.competencies[i].state]++;
      return row;
    }),
  };
}

function practiceHeatmap(cohort: Developer[]): PracticeHeatmap | ViewUnavailable {
  const named = cohort.filter((d) => !d.withheld).sort((a, b) => byName(a.handle, b.handle));
  if (!named.some((d) => d.active)) return unavailable();
  return {
    enabled: true,
    competencies: COMPETENCY_NAMES,
    engineers: named.map((d) => ({ developer: d.handle, competencies: d.competencies })),
    engineers_named: named.length,
    engineers_withheld: cohort.length - named.length,
  };
}

function reuseStats(
  active: Developer[],
  withheld: TeamOptions["withheld"],
  clients: Client[],
): Pick<TeamStats, "skill_reuse" | "subagent_reuse"> {
  const present = active.map((d) => d.handle);
  if (!discloses(withheld, present)) return {};
  const skills = tally(active, (row, developer) => {
    const command = inSession(row) ? field(row, "command_name") : undefined;
    return command ? [command, developer] : undefined;
  });
  const agents = tally(active, (row, developer) => {
    const agent = field(row, "agent_type");
    const spawned = inSession(row) && field(row, "event") === "subagent_spawned";
    return spawned && agent && isCustomAgent(agent) ? [agent, developer] : undefined;
  });
  // Absent, never [], when no client the team ran emits the field: an empty list would read as none.
  return {
    ...(reportable("AR3", clients) && { skill_reuse: widest(skills, "engineers") }),
    ...(reportable("OR3", clients) && { subagent_reuse: widest(agents, "engineers") }),
  };
}

// A server whose name folds to nothing has no name to report it under, so it is not counted.
function mcpCall(row: Row): { connector: string; verb: string } | undefined {
  const tool = field(row, "tool_name") ?? "";
  const parts = tool.startsWith("mcp__") ? tool.split("__") : undefined;
  const connector = connectorName(field(row, "mcp_server_name") || parts?.[1] || "");
  if (!connector) return undefined;
  return { connector, verb: parts ? (parts[2] ?? "") : tool };
}

const CONNECTORS: [RegExp, string][] = [
  [/slack/i, "Slack"],
  [/linear/i, "Linear"],
  [/gmail/i, "Gmail"],
  [/notion/i, "Notion"],
  [/figma/i, "Figma"],
  [/grafana/i, "Grafana"],
  [/calendar/i, "Google Calendar"],
  [/google|gdrive/i, "Google Drive"],
  [/firebase|crashlytics/i, "Firebase"],
  [/supabase/i, "Supabase"],
  [/chrome|browser/i, "Browser"],
  [/playwright/i, "Playwright"],
  [/posthog/i, "PostHog"],
  [/retool/i, "Retool"],
  [/circleci/i, "CircleCI"],
  [/knock/i, "Knock"],
  [/lovable/i, "Lovable"],
  [/gitkraken/i, "GitKraken"],
  [/^[0-9a-f]{8}-/i, "Custom (uuid)"],
];

// One connector reaches the log under many server names, one per harness and install.
function connectorName(server: string): string {
  const known = CONNECTORS.find(([pattern]) => pattern.test(server));
  if (known) return known[1];
  const words = server.match(/[a-z0-9]+/gi) ?? [];
  return words.map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(" ");
}

// Verbs that only look, so a connector called through nothing else is used read-only.
const READS =
  /(?:^|_)(?:get|list|read|search|fetch|view|query|queries|screenshot|console_log|report|eval|evaluate|crashlytics)(?:e?s)?(?:_|$)/;

function isRead(verb: string): boolean {
  const words = verb
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .split(/[^A-Za-z]+/)
    .filter(Boolean);
  return READS.test(words.join("_").toLowerCase());
}

function connectorStats(
  cohort: Developer[],
  active: Developer[],
  withheld: TeamOptions["withheld"],
  clients: Client[],
): Pick<TeamStats, "connectors"> {
  const calls = (verbs: (verb: string) => boolean) =>
    tally(cohort, (row, developer) => {
      const call = mcpCall(row);
      return call && verbs(call.verb) ? [call.connector, developer] : undefined;
    });
  const used = calls(() => true);
  const reads = calls(isRead);
  const writes = calls((verb) => verb !== "" && !isRead(verb));
  const callers = [...used.values()].flatMap((developers) => [...developers]);
  const population = new Set([...active.map((d) => d.handle), ...callers]);
  if (!reportable("MC1", clients) || !discloses(withheld, population)) return {};

  return {
    connectors: widest(used, "engineers").map(({ name, engineers }) => {
      const read = reads.has(name);
      const write = writes.has(name);
      return { name, engineers, ...((read || write) && { reads: read, writes: write }) };
    }),
  };
}

const ARTIFACT_NAMES = new Map([
  ["claude_skills", "Skills"],
  ["codex_skills", "Skills"],
  ["cursor_commands", "Slash commands"],
  ["claude_agents", "Sub-agents"],
  ["mcp_config", "MCP config"],
  ["context_file", "Context files"],
  ["claude_md", "Context files"],
  ["eval_harness", "Eval harness"],
  ["hook_config", "Hooks"],
  ["plugin_enabled", "Plugins"],
]);

// A repo is one a session worked in, so a scan of a checkout nobody opened adds no repo.
const isRepo = (codebase: string) =>
  codebase !== "" && codebase !== "unknown" && !codebase.startsWith("local/");

const codebaseOf = (row: Row) => field(row, "codebase") ?? "";

function repoStats(
  cohort: Developer[],
  withheld: TeamOptions["withheld"],
): Pick<TeamStats, "repos" | "artifact_types" | "mcp_repos_in_use"> {
  const repos = new Set(
    cohort.flatMap((d) => d.rows.filter(inSession).map(codebaseOf)).filter(isRepo),
  );
  const onRepo = (row: Row) => repos.has(codebaseOf(row));
  const population = cohort.filter((d) => d.rows.some(onRepo)).map((d) => d.handle);
  if (repos.size === 0 || !discloses(withheld, population)) return {};

  const byType = tally(cohort, (row) => {
    const type = field(row, "event") === "artifact_found" ? field(row, "artifact_type") : undefined;
    return type && onRepo(row) ? [type, codebaseOf(row)] : undefined;
  });
  const artifacts = new Map<string, Set<string>>();
  for (const [type, found] of byType) {
    const name = ARTIFACT_NAMES.get(type) ?? type;
    artifacts.set(name, new Set([...(artifacts.get(name) ?? []), ...found]));
  }
  const callers = tally(cohort, (row, developer) =>
    onRepo(row) && mcpCall(row) ? [codebaseOf(row), developer] : undefined,
  );
  const artifact_types = widest(artifacts, "repos");
  const configured = [...(byType.get("mcp_config") ?? [])];
  return {
    repos: repos.size,
    artifact_types,
    ...(artifact_types.length > 0 && {
      mcp_repos_in_use: configured.filter((repo) => (callers.get(repo)?.size ?? 0) >= 2).length,
    }),
  };
}

function tally(
  cohort: Developer[],
  pick: (row: Row, developer: string) => [name: string, member: string] | undefined,
): Map<string, Set<string>> {
  const found = new Map<string, Set<string>>();
  for (const d of cohort) {
    for (const row of d.rows) {
      const hit = pick(row, d.handle);
      if (!hit) continue;
      const members = found.get(hit[0]);
      if (members) members.add(hit[1]);
      else found.set(hit[0], new Set([hit[1]]));
    }
  }
  return found;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function widest<K extends string>(
  members: Map<string, Set<string>>,
  key: K,
): ({ name: string } & Record<K, number>)[] {
  return [...members]
    .map(([name, set]) => [name, set.size] as const)
    .sort(([a, m], [b, n]) => n - m || byName(a, b))
    .map(([name, size]) => ({ name, [key]: size }) as { name: string } & Record<K, number>);
}
