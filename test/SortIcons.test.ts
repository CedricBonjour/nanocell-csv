import assert from 'node:assert';
import { readFileSync } from 'node:fs';

export function runSortIconsTests(): { passed: number; failed: number } {
  let passed = 0;
  let failed = 0;

  function test(name: string, fn: () => void) {
    try {
      fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err) {
      failed++;
      console.error(`  ✗ ${name}`);
      console.error(err);
    }
  }

  console.log('\n--- Running Sort Icons Test Suite ---');

  test('Ascending and descending icons have opposite bar order without transforms', () => {
    const ascending = readFileSync(new URL('../app/icons/sort.svg', import.meta.url), 'utf8');
    const descending = readFileSync(new URL('../app/icons/sort_reverse.svg', import.meta.url), 'utf8');

    for (const icon of [ascending, descending]) {
      assert.match(icon, /viewBox="0 -960 960 960"/);
      assert.doesNotMatch(icon, /transform\s*[=:]/i);
    }
    assert.match(ascending, /d="M400-240v-80h160v80H400ZM240-440v-80h480v80H240ZM120-640v-80h720v80H120Z"/);
    assert.match(descending, /d="M400-720v80h160v-80H400ZM240-520v80h480v-80H240ZM120-320v80h720v-80H120Z"/);
  });

  return { passed, failed };
}
