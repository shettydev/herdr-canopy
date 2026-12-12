export type OutcomeStatus = "nothing" | "report" | "needs-you" | "error" | "killed" | "skipped";

export interface Outcome {
  status: OutcomeStatus;
  summary: string;
  details?: string;
  resultPath?: string;
  exitCode?: number | null;
  source?: "result-file" | "screen-fallback" | "precheck" | "runner";
}

export interface RunHandle {
  terminal?: string | null;
  space?: string | null;
  tab?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  done: Promise<Outcome>;
}

export interface TriggerEvent {
  trigger: string;
  at: number;
  manual?: boolean;
  chainDepth?: number;
  sourceTerminal?: string;
  sourceSpace?: string;
  sourceSpaceName?: string;
  sourceTab?: string;
  sourceApp?: string;
  sourceTitle?: string;
  sourceCwd?: string;
  sourceStatus?: string;
  payload?: Record<string, unknown>;
}

export interface TriggerSpec {
  id: string;
  cfg: Record<string, unknown>;
}

export interface ActionSpec {
  id: string;
  cfg: Record<string, unknown>;
}

export interface TargetSpec {
  folder?: string | null;
  worktree?: "per-run" | "none" | boolean | null;
  machine?: string | null;
  space?: string | null;
}

export interface GuardsSpec {
  cooldown?: string;
  max_per_day?: number;
  chain_depth?: number;
  timeout?: string;
}

export interface SinkSpec {
  id: string;
  cfg: Record<string, unknown>;
}

export interface AutomationDef {
  id: string;
  file: string;
  name: string;
  enabled: boolean;
  triggers: TriggerSpec[];
  precheck?: string | null;
  action: ActionSpec;
  target: TargetSpec;
  guards: GuardsSpec;
  results: SinkSpec[];
  keep_tabs?: number;
  body: string;
  rawFrontmatter: Record<string, unknown>;
  parseError?: string | null;
  mtimeMs?: number;
}

export interface RunRecord {
  id: string;
  automationId: string;
  automationName: string;
  bot?: string | null;
  trigger: string;
  manual?: boolean;
  startedAt: number;
  finishedAt?: number | null;
  state: "running" | "finished";
  deleted?: boolean;
  outcome?: Outcome | null;
  terminal?: string | null;
  space?: string | null;
  tab?: string | null;
  cwd?: string | null;
  worktreePath?: string | null;
  branch?: string | null;
  machine?: string | null;
  chainDepth: number;
  runDir: string;
  resultPath?: string | null;
}

export interface RunnerConfig {
  paused: boolean;
  maxConcurrency: number;
  keepTabs: number;
}

export interface Logger {
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export interface StateStorage {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface ModuleContext {
  appHome: string;
  coreHome: string;
  dataDir: string;
  automation: AutomationDef;
  runId?: string;
  runDir?: string;
  hc: (args: string[], opts?: { timeout?: number }) => Promise<ExecResult>;
  exec: (
    cmd: string,
    args?: string[],
    opts?: { cwd?: string; on?: string | null; timeout?: number; env?: Record<string, string> },
  ) => Promise<ExecResult>;
  log: Logger;
  state: StateStorage;
  subscribeHcEvents: (listener: (ev: HcEventMessage) => void) => () => void;
  getNextFireReporter: (fn: (ts: number | null) => void) => void;
  /** Actions call this once the run's terminal exists, before their handle resolves, so the
   *  UI can show where a run is while its agent is still starting up. */
  reportLaunched?: (where: { terminal?: string | null; space?: string | null; tab?: string | null }) => void;
}

export interface TriggerModule {
  kind: "trigger";
  id: string;
  start(
    ctx: ModuleContext,
    cfg: Record<string, unknown>,
    fire: (event: Partial<TriggerEvent>) => void,
  ): () => void;
}

export interface ActionModule {
  kind: "action";
  id: string;
  run(
    ctx: ModuleContext,
    cfg: Record<string, unknown>,
    event: TriggerEvent,
  ): Promise<RunHandle>;
}

export interface SinkModule {
  kind: "sink";
  id: string;
  deliver(
    ctx: ModuleContext,
    cfg: Record<string, unknown>,
    run: RunRecord,
    outcome: Outcome,
  ): Promise<void>;
}

export type RunnerModule = TriggerModule | ActionModule | SinkModule;

export interface HcTerminalSnapshot {
  address: string;
  argv?: string[];
  cwd?: string;
  foreground?: { argv?: string[]; cwd?: string; name?: string; pid?: number };
  keep?: boolean;
  labels?: Record<string, string>;
  name?: string | null;
  parent?: string | null;
  pid?: number;
  state: "live" | "finished" | string;
  status?: { app?: string; state?: string } | string | null;
  status_ms?: number | null;
  template?: string | null;
  title?: string;
  turn?: number;
  exit_code?: number | null;
  finished_ms?: number | null;
  created_ms?: number | null;
}

export interface HcEventMessage {
  seq?: number;
  terminals?: HcTerminalSnapshot[];
  terminal?: HcTerminalSnapshot;
  event?: string;
  [key: string]: unknown;
}
