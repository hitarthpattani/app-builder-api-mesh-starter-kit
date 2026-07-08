#!/usr/bin/env tsx
/**
 * Posts a Jest coverage summary (and a breakdown of any uncovered lines) as a
 * comment on the current GitHub pull request.
 *
 * Reads `coverage/coverage-summary.json` and `coverage/coverage-final.json`
 * (produced by Jest's `json-summary`/`json` reporters — see `jest.config.ts`)
 * and posts via the `gh` CLI. Never fails the pipeline: any error here is
 * logged and swallowed so a broken report doesn't block a PR.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';

import type {
  BranchMapEntry,
  CoverageData,
  CoverageMetric,
  CoverageTotals,
  DetailedCoverageData,
  FileCoverage,
  FunctionMapEntry,
  SummaryData,
  UncoveredFile,
  UncoveredInfo,
} from './types';

const CONFIG = {
  coverageFiles: {
    summary: ['coverage/coverage-summary.json', 'coverage-summary.json'],
    detailed: ['coverage/coverage-final.json', 'coverage-final.json'],
  },
  projectPaths: ['src', 'tests'],
  maxDisplayedFiles: 20,
};

/**
 * Extracts uncovered statement/branch/function/line numbers from a single
 * file's Istanbul coverage entry.
 */
function getUncoveredInfo(coverage: FileCoverage): UncoveredInfo {
  const statements = Object.entries(coverage.s ?? {})
    .filter(([, hitCount]) => hitCount === 0)
    .map(([statementId]) => coverage.statementMap[statementId]?.start.line ?? null)
    .filter((line): line is number => line !== null)
    .sort((a, b) => a - b);

  const branchLines: number[] = [];
  Object.entries(coverage.b ?? {}).forEach(([branchId, branchData]) => {
    if (Array.isArray(branchData) && branchData.some((count) => count === 0)) {
      const branch: BranchMapEntry | undefined = coverage.branchMap[branchId];
      if (branch?.loc) {
        branchLines.push(branch.loc.start.line);
      }
    }
  });
  const branches = [...new Set(branchLines)].sort((a, b) => a - b);

  const functions = Object.entries(coverage.f ?? {})
    .filter(([, hitCount]) => hitCount === 0)
    .map(([functionId]) => {
      const fn: FunctionMapEntry | undefined = coverage.fnMap[functionId];
      return fn?.loc.start.line ?? null;
    })
    .filter((line): line is number => line !== null)
    .sort((a, b) => a - b);

  const lines = Object.entries(coverage.l ?? {})
    .filter(([, hitCount]) => hitCount === 0)
    .map(([lineNum]) => parseInt(lineNum, 10))
    .sort((a, b) => a - b);

  const hasUncovered = [statements, branches, functions, lines].some((arr) => arr.length > 0);

  return { statements, branches, functions, lines, hasUncovered };
}

/** Trims an absolute file path down to a project-relative path for display. */
function formatFilePath(fullPath: string): string {
  const pathParts = fullPath.split('/');
  const projectIndex = pathParts.findIndex((part) => CONFIG.projectPaths.includes(part));

  return projectIndex !== -1
    ? pathParts.slice(projectIndex).join('/')
    : pathParts[pathParts.length - 1];
}

/** Groups consecutive line numbers into readable ranges, e.g. ['5', '10-15', '20']. */
function groupConsecutiveLines(lines: number[]): string[] {
  if (lines.length === 0) {
    return [];
  }

  const sorted = [...lines].sort((a, b) => a - b);
  const ranges = sorted.reduce<Array<{ start: number; end: number }>>((acc, current, index) => {
    if (index === 0) {
      return [{ start: current, end: current }];
    }

    const lastRange = acc[acc.length - 1];
    if (current === lastRange.end + 1) {
      lastRange.end = current;
    } else {
      acc.push({ start: current, end: current });
    }

    return acc;
  }, []);

  return ranges.map(({ start, end }) => (start === end ? `${start}` : `${start}-${end}`));
}

/** Derives summary totals from detailed per-file coverage data. */
function calculateCoverageTotals(detailedData: DetailedCoverageData): SummaryData {
  const metrics = {
    statements: { total: 0, covered: 0 },
    branches: { total: 0, covered: 0 },
    functions: { total: 0, covered: 0 },
    lines: { total: 0, covered: 0 },
  };

  Object.values(detailedData)
    .filter((coverage) => coverage && typeof coverage === 'object' && coverage.s)
    .forEach((coverage) => {
      metrics.statements.total += Object.keys(coverage.s).length;
      metrics.statements.covered += Object.values(coverage.s).filter((count) => count > 0).length;

      metrics.branches.total += Object.values(coverage.b ?? {}).reduce(
        (sum, branchCounts) => sum + branchCounts.length,
        0,
      );
      metrics.branches.covered += Object.values(coverage.b)
        .flat()
        .filter((count) => count > 0).length;

      metrics.functions.total += Object.keys(coverage.f).length;
      metrics.functions.covered += Object.values(coverage.f).filter((count) => count > 0).length;

      const lines = coverage.l ?? {};
      metrics.lines.total += Object.keys(lines).length;
      metrics.lines.covered += Object.values(lines).filter((count) => count > 0).length;
    });

  const calculatePercentage = (covered: number, total: number): string =>
    total ? ((covered / total) * 100).toFixed(2) : '0.00';

  const metricTypes = ['statements', 'branches', 'functions', 'lines'] as const;
  const total = metricTypes.reduce<Partial<CoverageTotals>>((acc, type) => {
    acc[type] = {
      ...metrics[type],
      pct: calculatePercentage(metrics[type].covered, metrics[type].total),
    };
    return acc;
  }, {});

  return { total: total as CoverageTotals };
}

/** Reads the first existing file among a list of candidate paths. */
function loadFileFromPaths<T>(filePaths: string[]): T | null {
  for (const filePath of filePaths) {
    try {
      if (!fs.existsSync(filePath)) {
        continue;
      }
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
    } catch {
      // Silent — try the next candidate path.
    }
  }
  return null;
}

/** Loads coverage summary/detailed data, deriving the summary if only detailed data is present. */
function loadCoverageData(): CoverageData {
  const summaryData = loadFileFromPaths<SummaryData>(CONFIG.coverageFiles.summary);
  const detailedData = loadFileFromPaths<DetailedCoverageData>(CONFIG.coverageFiles.detailed);

  if (summaryData) {
    return { summaryData, detailedData };
  }

  if (detailedData) {
    return { summaryData: calculateCoverageTotals(detailedData), detailedData };
  }

  throw new Error('Unable to load coverage data - no valid coverage files found');
}

/** Whether we have enough context (token + PR number) to post a comment. */
function isEnvironmentReady(): boolean {
  const hasToken = ['GH_TOKEN', 'GITHUB_TOKEN'].some((token) => process.env[token]);
  const hasPrNumber = Boolean(process.env.PR_NUMBER);
  return hasToken && hasPrNumber;
}

/** Renders the top-line coverage metrics as a Markdown table. */
function generateCoverageTable(totals: CoverageTotals): string {
  const metrics: Array<{ icon: string; type: string; metric: CoverageMetric }> = [
    { icon: '🔤', type: 'Statements', metric: totals.statements },
    { icon: '🌿', type: 'Branches', metric: totals.branches },
    { icon: '⚡', type: 'Functions', metric: totals.functions },
    { icon: '📝', type: 'Lines', metric: totals.lines },
  ];

  const rows = metrics
    .map(
      ({ icon, type, metric }) =>
        `| ${icon} ${type} | ${metric.pct}% | ${metric.covered} | ${metric.total} |`,
    )
    .join('\n');

  return `| Type | Coverage | Covered | Total |\n|------|----------|---------|-------|\n${rows}`;
}

/** Finds files with any uncovered statements/branches/functions/lines, worst first. */
function analyzeUncoveredFiles(detailedData: DetailedCoverageData | null): UncoveredFile[] {
  if (!detailedData) {
    return [];
  }

  return Object.entries(detailedData)
    .filter(([, coverage]) => coverage && typeof coverage === 'object')
    .map(([filePath, coverage]) => {
      const uncoveredInfo = getUncoveredInfo(coverage);

      if (!uncoveredInfo.hasUncovered) {
        return null;
      }

      const issues: string[] = [];
      if (uncoveredInfo.statements.length > 0) {
        issues.push(
          `${uncoveredInfo.statements.length} statements (lines: ${groupConsecutiveLines(uncoveredInfo.statements).join(', ')})`,
        );
      }
      if (uncoveredInfo.branches.length > 0) {
        issues.push(
          `${uncoveredInfo.branches.length} branches (lines: ${groupConsecutiveLines(uncoveredInfo.branches).join(', ')})`,
        );
      }
      if (uncoveredInfo.functions.length > 0) {
        issues.push(
          `${uncoveredInfo.functions.length} functions (lines: ${groupConsecutiveLines(uncoveredInfo.functions).join(', ')})`,
        );
      }
      if (uncoveredInfo.lines.length > 0) {
        issues.push(
          `${uncoveredInfo.lines.length} lines: ${groupConsecutiveLines(uncoveredInfo.lines).join(', ')}`,
        );
      }

      const uncoveredFile: UncoveredFile = {
        path: formatFilePath(filePath),
        issues: issues.join(', '),
        totalUncovered:
          uncoveredInfo.statements.length +
          uncoveredInfo.branches.length +
          uncoveredInfo.functions.length +
          uncoveredInfo.lines.length,
      };
      return uncoveredFile;
    })
    .filter((file): file is UncoveredFile => file !== null)
    .sort((a, b) => b.totalUncovered - a.totalUncovered);
}

/** Renders either a "perfect coverage" callout or a list of uncovered files. */
function generateUncoveredSection(
  detailedData: DetailedCoverageData | null,
  totals: CoverageTotals,
): string {
  const uncoveredFiles = analyzeUncoveredFiles(detailedData);

  const isPerfectMetric = (metric: CoverageMetric): boolean => parseFloat(metric.pct) === 100;
  const isPerfectCoverage =
    isPerfectMetric(totals.statements) &&
    isPerfectMetric(totals.branches) &&
    isPerfectMetric(totals.functions) &&
    isPerfectMetric(totals.lines);

  if (isPerfectCoverage && uncoveredFiles.length === 0) {
    return '\n\n### 🎉 Perfect Coverage!\n\n**All lines are covered!** Great job maintaining excellent test coverage.\n';
  }

  const displayFiles = uncoveredFiles.slice(0, CONFIG.maxDisplayedFiles);
  const filesSections = displayFiles
    .map((file) => `**${file.path}**\n- Uncovered: ${file.issues}\n`)
    .join('\n');

  const remainingFilesText =
    uncoveredFiles.length > CONFIG.maxDisplayedFiles
      ? `\n*... and ${uncoveredFiles.length - CONFIG.maxDisplayedFiles} more files*\n`
      : '';

  return `\n\n### 🔍 Files with Uncovered Code\n\n${filesSections}${remainingFilesText}`;
}

/** Assembles the final Markdown comment body. */
function generateComment(coverageTable: string, uncoveredSection: string): string {
  return `## 📊 Test Coverage Report\n\n${coverageTable}${uncoveredSection}\n\n*Report generated at ${new Date().toISOString()}*`;
}

/**
 * Posts the comment via `gh pr comment --body-file`, writing the body to a
 * temp file rather than interpolating it into a shell string — avoids any
 * shell-escaping/injection concerns entirely.
 *
 * Uses `--edit-last --create-if-none` so repeated workflow runs update the
 * bot's existing coverage comment instead of piling up a new one each time.
 */
function postCommentToPR(comment: string): void {
  const token = process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '';
  const prNumber = process.env.PR_NUMBER ?? '';

  const tmpFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-comment-')),
    'comment.md',
  );
  fs.writeFileSync(tmpFile, comment, 'utf8');

  try {
    execFileSync(
      'gh',
      ['pr', 'comment', prNumber, '--body-file', tmpFile, '--edit-last', '--create-if-none'],
      {
        env: { ...process.env, GH_TOKEN: token },
        stdio: 'ignore',
      },
    );
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

/** Entry point: loads coverage data, builds the comment, and posts it. Never throws. */
function run(): void {
  try {
    if (!isEnvironmentReady() && process.env.NODE_ENV !== 'development') {
      return;
    }

    const { summaryData, detailedData } = loadCoverageData();

    const coverageTable = generateCoverageTable(summaryData.total);
    const uncoveredSection = generateUncoveredSection(detailedData, summaryData.total);
    const comment = generateComment(coverageTable, uncoveredSection);

    postCommentToPR(comment);
  } catch (err) {
    // Log but never fail the pipeline over a reporting hiccup.
    const message = err instanceof Error ? err.message : String(err);
    console.error('Coverage report failed:', message);
  }
}

run();
