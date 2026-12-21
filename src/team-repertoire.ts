import {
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

  const clients = new Map<string, { ai_tool: string; version: string }>();
  for (const row of active.flatMap((d) => d.rows.filter(inSession))) {
    const ai_tool = field(row, "ai_tool") ?? "";
    const version = field(row, "version");
    if (version) clients.set(`${ai_tool}|${version}`, { ai_tool, version });
  }
  const stats = {
    ...reuseStats(active, options.withheld, [...clients.values()]),
    ...connectorStats(cohort, active, options.withheld, [...clients.values()]),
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
  const own = repertoireSection([...rows], options.today);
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

type Clients = { ai_tool: string; version: string }[];

function reuseStats(
  active: Developer[],
  withheld: TeamOptions["withheld"],
  clients: Clients,
): Pick<TeamStats, "skill_reuse" | "subagent_reuse"> {
  const present = active.map((d) => d.handle);
  if (!discloses(withheld, present)) return {};
  const skills = new Map<string, Set<string>>();
  const agents = new Map<string, Set<string>>();
  for (const d of active) {
    for (const row of d.rows.filter(inSession)) {
      const command = field(row, "command_name");
      if (command) addTo(skills, command, d.handle);
      const agent = field(row, "agent_type");
      if (field(row, "event") === "subagent_spawned" && agent && isCustomAgent(agent)) {
        addTo(agents, agent, d.handle);
      }
    }
  }
  // Absent, never [], when no client the team ran emits the field: an empty list would read as none.
  return {
    ...(reportable("AR3", clients) && { skill_reuse: widest(skills, "engineers") }),
    ...(reportable("OR3", clients) && { subagent_reuse: widest(agents, "engineers") }),
  };
}

function mcpCall(row: Row): { server: string; verb: string } | undefined {
  const tool = field(row, "tool_name") ?? "";
  const parts = tool.startsWith("mcp__") ? tool.split("__") : undefined;
  const server = field(row, "mcp_server_name") || parts?.[1];
  if (!server) return undefined;
  return { server, verb: parts ? (parts[2] ?? "") : tool };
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
  clients: Clients,
): Pick<TeamStats, "connectors"> {
  const callers = cohort.filter((d) => d.rows.some((row) => mcpCall(row)));
  const population = new Set([...active, ...callers].map((d) => d.handle));
  if (!reportable("MC1", clients) || !discloses(withheld, population)) return {};

  const used = new Map<string, { developers: Set<string>; reads: boolean; writes: boolean }>();
  for (const d of callers) {
    for (const row of d.rows) {
      const call = mcpCall(row);
      if (!call) continue;
      const name = connectorName(call.server);
      const entry = used.get(name) ?? { developers: new Set(), reads: false, writes: false };
      used.set(name, entry);
      entry.developers.add(d.handle);
      const read = isRead(call.verb);
      entry.reads ||= read;
      entry.writes ||= !read && call.verb !== "";
    }
  }
  const byConnector = new Map([...used].map(([name, e]) => [name, e.developers]));
  return {
    connectors: widest(byConnector, "engineers").map(({ name, engineers }) => {
      const { reads, writes } = used.get(name) as { reads: boolean; writes: boolean };
      return { name, engineers, ...((reads || writes) && { reads, writes }) };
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

function repoStats(
  cohort: Developer[],
  withheld: TeamOptions["withheld"],
): Pick<TeamStats, "repos" | "artifact_types" | "mcp_repos_in_use"> {
  const repos = new Set(
    cohort.flatMap((d) => d.rows.filter(inSession).map((row) => field(row, "codebase") ?? "")),
  );
  for (const codebase of repos) if (!isRepo(codebase)) repos.delete(codebase);
  const onRepo = (row: Row) => repos.has(field(row, "codebase") ?? "");
  const population = cohort.filter((d) => d.rows.some(onRepo)).map((d) => d.handle);
  if (repos.size === 0 || !discloses(withheld, population)) return {};

  const artifacts = new Map<string, Set<string>>();
  const configured = new Set<string>();
  const callers = new Map<string, Set<string>>();
  for (const d of cohort) {
    for (const row of d.rows.filter(onRepo)) {
      const codebase = field(row, "codebase") as string;
      const type = field(row, "artifact_type");
      if (field(row, "event") === "artifact_found" && type) {
        addTo(artifacts, ARTIFACT_NAMES.get(type) ?? type, codebase);
        if (type === "mcp_config") configured.add(codebase);
      }
      if (mcpCall(row)) addTo(callers, codebase, d.handle);
    }
  }
  const artifact_types = widest(artifacts, "repos");
  const inUse = [...configured].filter((repo) => (callers.get(repo)?.size ?? 0) >= 2);
  return {
    repos: repos.size,
    artifact_types,
    ...(artifact_types.length > 0 && { mcp_repos_in_use: inUse.length }),
  };
}

function addTo(map: Map<string, Set<string>>, key: string, member: string): void {
  const set = map.get(key);
  if (set) set.add(member);
  else map.set(key, new Set([member]));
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
