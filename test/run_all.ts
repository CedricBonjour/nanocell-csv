/**
 * Master test runner for NanoCell CSV headless engine.
 * Executes all test suites and reports aggregate statistics.
 */
import { runCsvParserTests } from './CsvParser.test.js';
import { runSeparatorDetectorTests } from './SeparatorDetector.test.js';
import { runEncodingDetectorTests } from './EncodingDetector.test.js';
import { runCsvSerializerTests } from './CsvSerializer.test.js';
import { runDataframeTests } from './Dataframe.test.js';
import { runDataValidatorTests } from './DataValidator.test.js';
import { runEnvAndPwaTests } from './EnvAndPwa.test.js';
import { runFileOpenTests } from './FileOpen.test.js';
import { runSortIconsTests } from './SortIcons.test.js';
import { runSecondaryNavTests } from './SecondaryNav.test.js';

interface SuiteResult {
  name: string;
  passed: number;
  failed: number;
  durationMs: number;
}

async function runSuite(
  name: string,
  fn: () => { passed: number; failed: number } | Promise<{ passed: number; failed: number }>
): Promise<SuiteResult> {
  const t0 = performance.now();
  const { passed, failed } = await fn();
  const durationMs = performance.now() - t0;
  return { name, passed, failed, durationMs };
}

function formatDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms.toFixed(1)}ms`;
}

function timingBar(ratio: number, width = 10): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const filled = Math.round(clamped * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

console.log('=============================================================================');
console.log('🚀 NanoCell CSV: Running Complete CSV Test Suite');
console.log('=============================================================================');

const startTime = performance.now();

const suites: SuiteResult[] = [
  await runSuite('CsvParser', runCsvParserTests),
  await runSuite('SeparatorDetector', runSeparatorDetectorTests),
  await runSuite('EncodingDetector', runEncodingDetectorTests),
  await runSuite('CsvSerializer', runCsvSerializerTests),
  await runSuite('Dataframe', runDataframeTests),
  await runSuite('DataValidator', runDataValidatorTests),
  await runSuite('EnvAndPwa', runEnvAndPwaTests),
  await runSuite('FileOpen', runFileOpenTests),
  await runSuite('SortIcons', runSortIconsTests),
  await runSuite('SecondaryNav', runSecondaryNavTests),
];

const durationMs = performance.now() - startTime;
const processMs = process.uptime() * 1000;

const totalPassed = suites.reduce((sum, s) => sum + s.passed, 0);
const totalFailed = suites.reduce((sum, s) => sum + s.failed, 0);
const totalTests = totalPassed + totalFailed;

console.log('\n=============================================================================');
console.log('📊 Test Suite Execution Summary & Timing');
console.log('=============================================================================');
console.log(
  `  ${'Suite'.padEnd(20)} ${'Passed'.padStart(6)} ${'Failed'.padStart(6)} ${'Time'.padStart(10)}   ${'Share'}`
);
console.log('-----------------------------------------------------------------------------');
for (const s of suites) {
  const ratio = durationMs > 0 ? s.durationMs / durationMs : 0;
  const pct = `${(ratio * 100).toFixed(1)}%`.padStart(5);
  console.log(
    `  ${s.name.padEnd(20)} ${String(s.passed).padStart(6)} ${String(s.failed).padStart(6)} ${formatDuration(s.durationMs).padStart(10)}   ${timingBar(ratio)} ${pct}`
  );
}
console.log('-----------------------------------------------------------------------------');
console.log(
  `  ${'TOTAL'.padEnd(20)} ${String(totalPassed).padStart(6)} ${String(totalFailed).padStart(6)} ${formatDuration(durationMs).padStart(10)}   100.0% (${totalPassed}/${totalTests} passed)`
);
console.log(
  `  ⏱  Process wall-clock (incl. vite-node startup): ${formatDuration(processMs)} (${Math.round(processMs).toLocaleString('en-US')}ms)`
);
console.log('=============================================================================');

if (totalFailed > 0) {
  console.error(`\n❌ TEST SUITE FAILED with ${totalFailed} failure(s).\n`);
  process.exit(1);
} else {
  console.log('\n🎉 ALL CSV TESTS PASSED SUCCESSFULLY!\n');
  process.exit(0);
}
