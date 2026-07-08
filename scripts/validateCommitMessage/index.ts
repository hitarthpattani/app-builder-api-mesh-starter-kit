#!/usr/bin/env tsx
/**
 * Validates that a commit message contains a FAM issue key (e.g. `FAM-1234`).
 *
 * Usage:
 *   tsx scripts/validateCommitMessage/index.ts [commit-message-file]
 *
 * Called from `.husky/commit-msg` with the path git provides (`$1`), which
 * contains the message currently being committed. Run with no argument, it
 * falls back to checking the most recent commit already made.
 */

import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const ISSUE_KEY_REGEX = /FAM-[0-9]+/;

/** Reads the commit message from the given file, or falls back to `git log`. */
function readCommitMessage(messageFile: string | undefined): string {
  if (messageFile) {
    return fs.readFileSync(messageFile, 'utf8');
  }

  try {
    return execFileSync('git', ['log', '-1', '--pretty=%B', 'HEAD'], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

function main(): void {
  const commitMessage = readCommitMessage(process.argv[2]).trim();

  if (!commitMessage) {
    console.error('❌ ERROR: Empty commit message');
    process.exit(1);
  }

  if (!ISSUE_KEY_REGEX.test(commitMessage)) {
    console.error('');
    console.error('❌ COMMIT MESSAGE VALIDATION FAILED');
    console.error('');
    console.error('Commit message must contain a FAM issue key (e.g., FAM-1234)');
    console.error('');
    console.error('Current message:');
    console.error(`  ${commitMessage}`);
    console.error('');
    console.error('Examples of valid messages:');
    console.error('  FAM-1234: Add user authentication feature');
    console.error('  FAM-5678: Fix login bug and update tests');
    console.error('  FAM-9999: Refactor database connection logic');
    console.error('');
    console.error('Please update your commit message and try again.');
    console.error('');
    process.exit(1);
  }

  console.log('✅ Commit message validation passed: Found FAM issue key');
}

main();
