/**
 * Writes one benchmark run to reports/runs/<runId>/ and refreshes reports/README.md.
 *
 *   reports/runs/<runId>/
 *     meta.json      run id, week, timestamps, headline numbers
 *     env.json       machine + software versions (so numbers can be compared fairly)
 *     results.json   every computed number (and raw samples where small)
 *     summary.md     human-readable tables + embedded charts
 *     <table>.csv    each summary table, machine-readable
 *     <chart>.svg    charts
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPORTS_DIR = path.join(REPO_ROOT, 'reports');
export const RUNS_DIR = path.join(REPORTS_DIR, 'runs');

export interface RunMeta {
  runId: string;
  week: number;
  kind: string;
  title: string;
  startedAt: string;
  finishedAt?: string;
  durationS?: number;
  headline: string[];
  command: string;
}

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

export async function collectEnv(): Promise<Record<string, unknown>> {
  const versions: Record<string, string | null> = {};
  for (const pkg of ['yjs', 'y-websocket', 'y-protocols', 'ws', 'express', 'react', '@codemirror/view', 'vite', '@playwright/test']) {
    const j = await readJson<{ version: string }>(path.join(REPO_ROOT, 'node_modules', pkg, 'package.json'));
    versions[pkg] = j?.version ?? null;
  }
  const app = await readJson<{ version: string }>(path.join(REPO_ROOT, 'package.json'));
  return {
    appVersion: app?.version,
    node: process.version,
    platform: `${os.platform()} ${os.release()} ${os.arch()}`,
    cpu: os.cpus()[0]?.model,
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 1024 ** 3),
    packages: versions,
  };
}

export class Run {
  readonly dir: string;
  private readonly md: string[] = [];
  private readonly results: Record<string, unknown> = {};
  private readonly started = Date.now();

  private constructor(readonly meta: RunMeta) {
    this.dir = path.join(RUNS_DIR, meta.runId);
  }

  static async create(week: number, kind: string, title: string): Promise<Run> {
    const runId = `w${week}-${kind}-${stamp()}-${randomBytes(2).toString('hex')}`;
    const run = new Run({
      runId,
      week,
      kind,
      title,
      startedAt: new Date().toISOString(),
      headline: [],
      command: `${path.basename(process.argv[1] ?? 'node')} ${process.argv.slice(2).join(' ')}`.trim(),
    });
    await mkdir(run.dir, { recursive: true });
    console.log(`\n▶ run ${runId}\n  writing to ${path.relative(REPO_ROOT, run.dir)}/`);
    return run;
  }

  /** Free-form Markdown paragraph in summary.md. */
  text(markdown: string): void {
    this.md.push(markdown);
  }

  heading(text: string): void {
    this.md.push(`## ${text}`);
  }

  /** Adds a table to summary.md and writes it as <name>.csv. */
  async table(name: string, columns: string[], rows: (string | number)[][]): Promise<void> {
    const line = (cells: (string | number)[]) => `| ${cells.map((c) => String(c).replace(/\|/g, '\\|')).join(' | ')} |`;
    this.md.push([line(columns), line(columns.map(() => '---')), ...rows.map(line)].join('\n'));
    const csvCell = (c: string | number) => {
      const s = String(c);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [columns, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
    await writeFile(path.join(this.dir, `${name}.csv`), csv);
    this.md.push(`<sub>Table data: [\`${name}.csv\`](${name}.csv)</sub>`);
  }

  async chart(name: string, svg: string, caption: string): Promise<void> {
    await writeFile(path.join(this.dir, `${name}.svg`), svg);
    this.md.push(`![${caption}](${name}.svg)\n\n*${caption}*`);
  }

  set(key: string, value: unknown): void {
    this.results[key] = value;
  }

  headline(line: string): void {
    this.meta.headline.push(line);
    console.log(`  • ${line}`);
  }

  async finish(): Promise<void> {
    this.meta.finishedAt = new Date().toISOString();
    this.meta.durationS = Math.round((Date.now() - this.started) / 100) / 10;
    const env = await collectEnv();
    await writeFile(path.join(this.dir, 'meta.json'), JSON.stringify(this.meta, null, 2) + '\n');
    await writeFile(path.join(this.dir, 'env.json'), JSON.stringify(env, null, 2) + '\n');
    await writeFile(path.join(this.dir, 'results.json'), JSON.stringify(this.results, null, 2) + '\n');
    const envLine = `Node ${env.node} · ${env.cpu} (${env.cores} cores, ${env.memoryGB} GB) · ${env.platform}`;
    const summary = [
      `# ${this.meta.title}`,
      `**Run ID:** \`${this.meta.runId}\`  \n**Started (UTC):** ${this.meta.startedAt}  \n**Duration:** ${this.meta.durationS}s  \n**Environment:** ${envLine}`,
      `## Headline\n\n${this.meta.headline.map((h) => `- ${h}`).join('\n')}`,
      ...this.md,
      `---\n*All intervals are 95% confidence intervals. Generated by \`${this.meta.command}\`; raw numbers in [results.json](results.json), machine details in [env.json](env.json).*`,
    ].join('\n\n');
    await writeFile(path.join(this.dir, 'summary.md'), summary + '\n');
    await writeIndex();
    console.log(`✔ done in ${this.meta.durationS}s → ${path.relative(REPO_ROOT, path.join(this.dir, 'summary.md'))}`);
  }
}

/** Rebuilds reports/README.md from every run's meta.json (newest first). */
export async function writeIndex(): Promise<void> {
  await mkdir(RUNS_DIR, { recursive: true });
  const ids = (await readdir(RUNS_DIR, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  const metas: RunMeta[] = [];
  for (const id of ids) {
    const m = await readJson<RunMeta>(path.join(RUNS_DIR, id, 'meta.json'));
    if (m) metas.push(m);
  }
  metas.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const latestByKind = new Map<string, RunMeta>();
  for (const m of metas) if (!latestByKind.has(`${m.week}-${m.kind}`)) latestByKind.set(`${m.week}-${m.kind}`, m);

  const latestRows = [...latestByKind.values()]
    .sort((a, b) => a.week - b.week || a.kind.localeCompare(b.kind))
    .map((m) => `| ${m.week} | ${m.kind} | [\`${m.runId}\`](runs/${m.runId}/summary.md) | ${new Date(m.startedAt).toLocaleDateString('en-CA')} | ${m.headline[0] ?? ''} |`);
  const allRows = metas.map(
    (m) => `| [\`${m.runId}\`](runs/${m.runId}/summary.md) | ${m.title} | ${m.startedAt} | ${m.durationS ?? '?'}s |`,
  );
  const sections = [
    '# Generated reports',
    'Everything under `reports/` is written by code (`bench/` and `e2e/`). Do not edit by hand; re-run the benchmark instead.\n' +
      'Each run lives in `runs/<runId>/` with `summary.md` (tables + charts), `results.json`, CSVs, SVG charts and `env.json`.',
    '## Latest run per benchmark',
    ['| Week | Benchmark | Run ID | Date (local) | Headline |', '| --- | --- | --- | --- | --- |', ...latestRows].join('\n'),
    '## All runs (newest first)',
    ['| Run ID | Title | Started (UTC) | Duration |', '| --- | --- | --- | --- |', ...allRows].join('\n'),
  ];
  await writeFile(path.join(REPORTS_DIR, 'README.md'), sections.join('\n\n') + '\n');
}

