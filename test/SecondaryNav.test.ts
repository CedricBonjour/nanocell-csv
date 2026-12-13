import assert from 'node:assert';
import { renderSecondaryNav } from '../webpage-factory.js';

export function runSecondaryNavTests(): { passed: number; failed: number } {
  let passed = 0;
  let failed = 0;

  function test(name: string, fn: () => void) {
    try {
      fn();
      passed++;
      console.log(`  \u2713 ${name}`);
    } catch (err) {
      failed++;
      console.error(`  \u2717 ${name}`);
      console.error(err);
    }
  }

  console.log('\n--- Running Secondary Nav Test Suite ---');

  test('Article header has no Home back link, keeps logo, Guides, and Launch Editor', () => {
    const html = renderSecondaryNav({ active: 'article' });
    assert.doesNotMatch(html, /&larr;\s*Home/);
    assert.doesNotMatch(html, />Home</);
    assert.match(html, /class="nav-brand" href="\//);
    assert.match(html, /href="\/articles\.html">Guides</);
    assert.match(html, /href="\/app\/"[^>]*>Launch Editor/);
  });

  test('Articles and brand headers have no Home back link', () => {
    for (const active of ['articles', 'brand'] as const) {
      const html = renderSecondaryNav({ active });
      assert.doesNotMatch(html, /&larr;\s*Home/);
      assert.doesNotMatch(html, />Home</);
      assert.match(html, /class="nav-brand" href="\//);
      assert.match(html, /href="\/app\/"[^>]*>Launch Editor/);
      assert.doesNotMatch(html, /href="\/articles\.html">Guides</);
    }
  });

  return { passed, failed };
}
