/**
 * Shapes for Istanbul/Jest coverage output (`coverage-final.json`,
 * `coverage-summary.json`) and the derived report used to build the PR comment.
 */

export interface SourceLocation {
  line: number;
  column: number;
}

export interface RangeLocation {
  start: SourceLocation;
  end: SourceLocation;
}

export type StatementMap = Record<string, RangeLocation>;

export interface BranchMapEntry {
  loc: RangeLocation;
}

export type BranchMap = Record<string, BranchMapEntry>;

export interface FunctionMapEntry {
  loc: RangeLocation;
}

export type FunctionMap = Record<string, FunctionMapEntry>;

/** Per-file entry inside Istanbul's `coverage-final.json`. */
export interface FileCoverage {
  statementMap: StatementMap;
  branchMap: BranchMap;
  fnMap: FunctionMap;
  s: Record<string, number>;
  b: Record<string, number[]>;
  f: Record<string, number>;
  l?: Record<string, number>;
}

export type DetailedCoverageData = Record<string, FileCoverage>;

export interface CoverageMetric {
  total: number;
  covered: number;
  pct: string;
}

export interface CoverageTotals {
  statements: CoverageMetric;
  branches: CoverageMetric;
  functions: CoverageMetric;
  lines: CoverageMetric;
}

/** Shape of Istanbul's `coverage-summary.json` (only the fields we use). */
export interface SummaryData {
  total: CoverageTotals;
}

export interface UncoveredInfo {
  statements: number[];
  branches: number[];
  functions: number[];
  lines: number[];
  hasUncovered: boolean;
}

export interface UncoveredFile {
  path: string;
  issues: string;
  totalUncovered: number;
}

export interface CoverageData {
  summaryData: SummaryData;
  detailedData: DetailedCoverageData | null;
}
