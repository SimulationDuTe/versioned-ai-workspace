import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { formatSummaryTable, runGateDBenchmark } from './harness.ts';

const baselineCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: process.cwd(),
  encoding: 'utf8',
}).trim();
const report = runGateDBenchmark({ baselineCommit });
const resultsDir = path.resolve(process.cwd(), 'benchmarks/gate-d/results');
fs.mkdirSync(resultsDir, { recursive: true });
const outputPath = path.join(resultsDir, 'gate-d-results.json');
fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

console.log(formatSummaryTable(report));
console.log('');
console.log(`JSON: ${outputPath}`);
console.log(`mode=${report.methodology.mode} cacheMetric=${report.methodology.cacheMetric}`);
