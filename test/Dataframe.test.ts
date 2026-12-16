/**
 * @file test/Dataframe.test.ts
 * Tests for Dataframe streaming row ingestion, lock state handling, and view-only support.
 */
import { Dataframe, QUOTED_EMPTY_CELL, displayCellValue } from '../app/core/Dataframe.ts';
import { evaluateFilters } from '../app/core/DataFilter.ts';

interface TestResult {
  passed: number;
  failed: number;
}

export function runDataframeTests(): TestResult {
  let passed = 0;
  let failed = 0;

  function test(name: string, fn: () => void) {
    try {
      fn();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (err: any) {
      failed++;
      console.error(`  ✗ ${name}`);
      console.error(`    ${err.message || err}`);
    }
  }

  function assert(condition: boolean, msg: string) {
    if (!condition) throw new Error(msg);
  }

  function assertEqual(actual: any, expected: any, msg: string) {
    if (actual !== expected) {
      throw new Error(`${msg} - Expected: ${JSON.stringify(expected)}, Actual: ${JSON.stringify(actual)}`);
    }
  }

  console.log('\n--- Dataframe Tests: Streaming, Locking & View-Only ---');

  test('appendRows appends rows when unlocked and marks dirty', () => {
    const df = new Dataframe([['A', 'B'], ['1', '2']]);
    assertEqual(df.height, 2, 'Initial height');
    assertEqual(df.isSaved, true, 'Initial isSaved');

    df.appendRows([['3', '4'], ['5', '6']]);
    assertEqual(df.height, 4, 'Height after append');
    assertEqual(df.get(0, 2), '3', 'Cell (0,2)');
    assertEqual(df.get(1, 3), '6', 'Cell (1,3)');
    assertEqual(df.isSaved, false, 'Should be marked dirty when unlocked');
  });

  test('appendRows rejects rows when locked if bypassLock is false', () => {
    const df = new Dataframe([['A', 'B'], ['1', '2']]);
    df.lock = true;
    assertEqual(df.lock, true, 'Dataframe is locked');

    df.appendRows([['3', '4']]);
    assertEqual(df.height, 2, 'Height must not change when locked');
    assertEqual(df.isSaved, true, 'isSaved remains unchanged');
  });

  test('appendRows succeeds when locked if bypassLock is true (preview streaming)', () => {
    const df = new Dataframe([['A', 'B'], ['1', '2']]);
    df.lock = true;

    // Streaming chunk 2 arrives in viewOnly mode
    df.appendRows([['! [...] !', '! [...] !'], ['3', '4']], true);
    assertEqual(df.height, 4, 'Height should expand with bypassLock=true');
    assertEqual(df.get(0, 2), '! [...] !', 'Ellipsis divider appended');
    assertEqual(df.get(0, 3), '3', 'Row value appended');
    assertEqual(df.lock, true, 'Dataframe remains locked');
    assertEqual(df.isSaved, true, 'Dataframe remains saved when locked');
  });

  test('edit and schema mutations are rejected when locked', () => {
    const df = new Dataframe([['A', 'B'], ['1', '2']]);
    df.lock = true;

    df.editRange({ xmin: 0, xmax: 1, ymin: 0, ymax: 1 }, 'MODIFIED');
    assertEqual(df.get(0, 1), '1', 'Edit must be rejected');

    df.deleteRows(1, 1);
    assertEqual(df.height, 2, 'deleteRows must be rejected');

    df.insertRow(1);
    assertEqual(df.height, 2, 'insertRow must be rejected');

    df.deleteCols(0, 0);
    assertEqual(df.width, 2, 'deleteCols must be rejected');

    df.insertCol(0);
    assertEqual(df.width, 2, 'insertCol must be rejected');
  });

  console.log('\n--- Dataframe Tests: Merge Columns ---');

  test('mergeCols concatenates selected columns row-by-row into one column', () => {
    const df = new Dataframe([['First', 'Last', 'Age'], ['John', 'Smith', '30'], ['Jane', 'Doe', '25']]);
    assertEqual(df.mergeCols(0, 2), true, 'mergeCols must succeed for 2+ columns');
    assertEqual(df.width, 2, 'Width must shrink by merged count - 1');
    assertEqual(JSON.stringify(df.data), JSON.stringify([['FirstLast', 'Age'], ['JohnSmith', '30'], ['JaneDoe', '25']]), 'Each row must join its selected cells in order');
  });

  test('mergeCols undoes and redoes atomically', () => {
    const df = new Dataframe([['a', 'b', 'c'], ['1', '2', '3']]);
    const original = JSON.stringify(df.data);
    assertEqual(df.mergeCols(0, 3), true, 'mergeCols of all columns must succeed');
    const merged = JSON.stringify(df.data);
    assertEqual(merged, JSON.stringify([['abc'], ['123']]), 'All-column merge must leave a single joined column');
    assertEqual(df.undo(), true, 'Undo must succeed after mergeCols');
    assertEqual(JSON.stringify(df.data), original, 'Undo must restore the original columns');
    assertEqual(df.redo(), true, 'Redo must succeed after undoing mergeCols');
    assertEqual(JSON.stringify(df.data), merged, 'Redo must reapply the merge');
  });

  test('mergeCols rejects fewer than 2 columns, locked, and out-of-bounds starts', () => {
    const df = new Dataframe([['A', 'B'], ['1', '2']]);
    assertEqual(df.mergeCols(0, 1), false, 'mergeCols with a single column must be rejected');
    assertEqual(df.mergeCols(5, 2), false, 'mergeCols out of bounds must be rejected');
    assertEqual(df.width, 2, 'Rejected merges must not change width');

    df.lock = true;
    assertEqual(df.mergeCols(0, 2), false, 'mergeCols must be rejected when locked');
    assertEqual(df.width, 2, 'Locked merge must not change width');
  });

  test('mergeCols preserves quoted-empty cells only when every part is quoted-empty', () => {
    const df = new Dataframe([[QUOTED_EMPTY_CELL, QUOTED_EMPTY_CELL, 'x'], [QUOTED_EMPTY_CELL, 'a', 'y']]);
    assertEqual(df.mergeCols(0, 2), true, 'mergeCols must succeed');
    assertEqual(df.get(0, 0), QUOTED_EMPTY_CELL, 'All quoted-empty parts must stay quoted-empty');
    assertEqual(df.get(0, 1), 'a', 'Quoted-empty parts must not leak the sentinel into joined text');
  });

  console.log('\n--- Dataframe Tests: Date Series Expansion (Ctrl+E / fillSeries) ---');

  function expandVertical(seeds: string[], totalLen: number): string[] {
    const rows = Array.from({ length: totalLen }, (_, i) => [seeds[i] ?? '']);
    const df = new Dataframe(rows);
    df.fillSeries({ xmin: 0, xmax: 0, ymin: 0, ymax: totalLen - 1 });
    return Array.from({ length: totalLen }, (_, i) => df.get(0, i));
  }

  function assertSeries<T>(actual: readonly T[], expected: readonly T[], msg: string) {
    assertEqual(JSON.stringify(actual), JSON.stringify(expected), msg);
  }

  test('Single seed: daily progression across standard month and year boundaries', () => {
    assertSeries(
      expandVertical(['2026-04-29'], 4),
      ['2026-04-29', '2026-04-30', '2026-05-01', '2026-05-02'],
      '30-day April to May rollover'
    );
    assertSeries(
      expandVertical(['2026-12-30'], 4),
      ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
      'Year-end rollover'
    );
  });

  test('Single seed: daily progression across leap, non-leap, century, and 400-year Februaries', () => {
    assertSeries(
      expandVertical(['2026-02-27'], 4),
      ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02'],
      'Non-leap year 2026 skips Feb 29'
    );
    assertSeries(
      expandVertical(['2024-02-27'], 4),
      ['2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01'],
      'Leap year 2024 includes Feb 29'
    );
    assertSeries(
      expandVertical(['1900-02-27'], 4),
      ['1900-02-27', '1900-02-28', '1900-03-01', '1900-03-02'],
      'Century non-leap year 1900 skips Feb 29'
    );
    assertSeries(
      expandVertical(['2100-02-27'], 4),
      ['2100-02-27', '2100-02-28', '2100-03-01', '2100-03-02'],
      'Century non-leap year 2100 skips Feb 29'
    );
    assertSeries(
      expandVertical(['2000-02-27'], 4),
      ['2000-02-27', '2000-02-28', '2000-02-29', '2000-03-01'],
      'Quadricentennial leap year 2000 includes Feb 29'
    );
    assertSeries(
      expandVertical(['2400-02-27'], 4),
      ['2400-02-27', '2400-02-28', '2400-02-29', '2400-03-01'],
      'Quadricentennial leap year 2400 includes Feb 29'
    );
    assertSeries(
      expandVertical(['0004-02-28'], 3),
      ['0004-02-28', '0004-02-29', '0004-03-01'],
      'Early 4-digit year 0004 (< 0100) preserves true year without 1900 offset'
    );
  });

  test('Same day-of-month: monthly 1st stays on the 01st across 28, 30, and 31-day months', () => {
    assertSeries(
      expandVertical(['2026-10-01', '2026-11-01'], 9),
      [
        '2026-10-01',
        '2026-11-01',
        '2026-12-01',
        '2027-01-01',
        '2027-02-01',
        '2027-03-01',
        '2027-04-01',
        '2027-05-01',
        '2027-06-01',
      ],
      'Monthly 1st progression never drifts to 02/05/06'
    );
  });

  test('Same day-of-month: bi-monthly, quarterly, yearly, and reverse monthly', () => {
    assertSeries(
      expandVertical(['2026-01-15', '2026-03-15'], 5),
      ['2026-01-15', '2026-03-15', '2026-05-15', '2026-07-15', '2026-09-15'],
      'Bi-monthly on the 15th'
    );
    assertSeries(
      expandVertical(['2026-01-10', '2026-04-10'], 5),
      ['2026-01-10', '2026-04-10', '2026-07-10', '2026-10-10', '2027-01-10'],
      'Quarterly on the 10th'
    );
    assertSeries(
      expandVertical(['2026-06-15', '2027-06-15'], 4),
      ['2026-06-15', '2027-06-15', '2028-06-15', '2029-06-15'],
      'Yearly on June 15th'
    );
    assertSeries(
      expandVertical(['2026-03-01', '2026-02-01'], 5),
      ['2026-03-01', '2026-02-01', '2026-01-01', '2025-12-01', '2025-11-01'],
      'Reverse monthly on the 1st across year boundary'
    );
  });

  test('End-of-Month (EOM) & End-of-Quarter (EOQ) across leap and non-leap years', () => {
    assertSeries(
      expandVertical(['2026-01-31', '2026-02-28'], 6),
      ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30'],
      'Monthly EOM in non-leap year 2026'
    );
    assertSeries(
      expandVertical(['2024-01-31', '2024-02-29'], 6),
      ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31', '2024-06-30'],
      'Monthly EOM in leap year 2024'
    );
    assertSeries(
      expandVertical(['2026-04-30', '2026-05-31'], 5),
      ['2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31'],
      'Monthly EOM starting from 30-day April'
    );
    assertSeries(
      expandVertical(['2026-07-31', '2026-08-31'], 8),
      [
        '2026-07-31',
        '2026-08-31',
        '2026-09-30',
        '2026-10-31',
        '2026-11-30',
        '2026-12-31',
        '2027-01-31',
        '2027-02-28',
      ],
      'Monthly EOM starting on consecutive 31-day months (Jul/Aug)'
    );
    assertSeries(
      expandVertical(['2026-03-31', '2026-06-30'], 6),
      ['2026-03-31', '2026-06-30', '2026-09-30', '2026-12-31', '2027-03-31', '2027-06-30'],
      'End-of-Quarter (EOQ) progression'
    );
    assertSeries(
      expandVertical(['2024-04-30', '2024-03-31'], 6),
      ['2024-04-30', '2024-03-31', '2024-02-29', '2024-01-31', '2023-12-31', '2023-11-30'],
      'Reverse monthly EOM across leap February and year boundary'
    );
  });

  test('Leap-year February EOM and quadrennial leap-day progressions', () => {
    assertSeries(
      expandVertical(['2024-02-29', '2025-02-28'], 6),
      ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29', '2029-02-28'],
      'Yearly February EOM snaps back to Feb 29 on leap years'
    );
    assertSeries(
      expandVertical(['2092-02-29', '2096-02-29'], 5),
      ['2092-02-29', '2096-02-29', '2100-02-28', '2104-02-29', '2108-02-29'],
      'Quadrennial Feb 29 clamps to Feb 28 in century non-leap year 2100 and recovers in 2104'
    );
  });

  test('Short-month clamping and recovery for 29th and 30th of the month', () => {
    assertSeries(
      expandVertical(['2026-01-30', '2026-02-28'], 5),
      ['2026-01-30', '2026-02-28', '2026-03-30', '2026-04-30', '2026-05-30'],
      '30th of month clamped in non-leap Feb recovers to 30th in March'
    );
    assertSeries(
      expandVertical(['2024-01-30', '2024-02-29'], 5),
      ['2024-01-30', '2024-02-29', '2024-03-30', '2024-04-30', '2024-05-30'],
      '30th of month clamped in leap Feb (29) recovers to 30th in March'
    );
    assertSeries(
      expandVertical(['2026-02-28', '2026-03-30'], 5),
      ['2026-02-28', '2026-03-30', '2026-04-30', '2026-05-30', '2026-06-30'],
      'First seed clamped in Feb (28) followed by 30th in March continues on 30th'
    );
    const twentyNinthAcrossYears = expandVertical(['2026-01-29', '2026-02-28'], 27);
    assertEqual(twentyNinthAcrossYears[2], '2026-03-29', 'Recovers to 29th in March 2026');
    assertEqual(twentyNinthAcrossYears[13], '2027-02-28', 'Clamps to 28th in non-leap Feb 2027');
    assertEqual(twentyNinthAcrossYears[25], '2028-02-29', 'Hits 29th in leap Feb 2028');
    assertEqual(twentyNinthAcrossYears[26], '2028-03-29', 'Continues on 29th in March 2028');
  });

  test('Fixed day-interval progressions (weekly, bi-weekly, reverse daily)', () => {
    assertSeries(
      expandVertical(['2024-02-19', '2024-02-26'], 5),
      ['2024-02-19', '2024-02-26', '2024-03-04', '2024-03-11', '2024-03-18'],
      'Weekly (+7 days) across leap February'
    );
    assertSeries(
      expandVertical(['2026-01-31', '2026-02-14'], 5),
      ['2026-01-31', '2026-02-14', '2026-02-28', '2026-03-14', '2026-03-28'],
      'Bi-weekly (+14 days) starting on Jan 31 is not misclassified as monthly'
    );
    assertSeries(
      expandVertical(['2024-03-02', '2024-03-01'], 5),
      ['2024-03-02', '2024-03-01', '2024-02-29', '2024-02-28', '2024-02-27'],
      'Reverse daily across leap February'
    );
    assertSeries(
      expandVertical(['2026-03-02', '2026-03-01'], 5),
      ['2026-03-02', '2026-03-01', '2026-02-28', '2026-02-27', '2026-02-26'],
      'Reverse daily across non-leap February'
    );
  });

  test('Invalid calendar dates are not expanded as dates (treated as plain text)', () => {
    assertSeries(
      expandVertical(['2026-02-29'], 3),
      ['2026-02-29', '2026-02-29', '2026-02-29'],
      'Feb 29 on non-leap year 2026 repeats literally'
    );
    assertSeries(
      expandVertical(['2100-02-29'], 3),
      ['2100-02-29', '2100-02-29', '2100-02-29'],
      'Feb 29 on century non-leap year 2100 repeats literally'
    );
    assertSeries(
      expandVertical(['2026-04-31'], 3),
      ['2026-04-31', '2026-04-31', '2026-04-31'],
      'April 31 repeats literally'
    );
    assertSeries(
      expandVertical(['2026-13-01'], 3),
      ['2026-13-01', '2026-13-01', '2026-13-01'],
      'Month 13 repeats literally'
    );
  });

  test('Horizontal date expansion, multi-column expansion, and undo/redo', () => {
    const dfRow = new Dataframe([['2024-01-31', '2024-02-29', '', '']]);
    dfRow.fillSeries({ xmin: 0, xmax: 3, ymin: 0, ymax: 0 });
    assertSeries(
      [dfRow.get(0, 0), dfRow.get(1, 0), dfRow.get(2, 0), dfRow.get(3, 0)],
      ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30'],
      'Horizontal EOM expansion across leap Feb'
    );

    const dfMulti = new Dataframe([
      ['2026-10-01', '2026-01-31'],
      ['2026-11-01', '2026-02-28'],
      ['', ''],
      ['', ''],
    ]);
    dfMulti.fillSeries({ xmin: 0, xmax: 1, ymin: 0, ymax: 3 });
    assertSeries(
      [dfMulti.get(0, 2), dfMulti.get(0, 3)],
      ['2026-12-01', '2027-01-01'],
      'Multi-column Col 0 (monthly 1st)'
    );
    assertSeries(
      [dfMulti.get(1, 2), dfMulti.get(1, 3)],
      ['2026-03-31', '2026-04-30'],
      'Multi-column Col 1 (monthly EOM)'
    );

    dfMulti.undo();
    assertEqual(dfMulti.get(0, 2), '', 'Undo clears expanded cell (0,2)');
    assertEqual(dfMulti.get(1, 3), '', 'Undo clears expanded cell (1,3)');
    dfMulti.redo();
    assertEqual(dfMulti.get(0, 2), '2026-12-01', 'Redo restores expanded cell (0,2)');
    assertEqual(dfMulti.get(1, 3), '2026-04-30', 'Redo restores expanded cell (1,3)');
  });

  // =========================================================================
  // 8. QUOTED_EMPTY_CELL ('\0') Tracker Behavior
  // =========================================================================
  test('QUOTED_EMPTY_CELL: displayCellValue normalizes tracker byte to empty string', () => {
    assertEqual(displayCellValue(QUOTED_EMPTY_CELL), '', 'displayCellValue(QUOTED_EMPTY_CELL) is ""');
    assertEqual(displayCellValue(''), '', 'displayCellValue("") is ""');
    assertEqual(displayCellValue('abc'), 'abc', 'displayCellValue("abc") is "abc"');
  });

  test('QUOTED_EMPTY_CELL: Sort treats QUOTED_EMPTY_CELL as empty (sorted to bottom alongside unquoted empty)', () => {
    const df = new Dataframe([
      ['header'],
      ['b'],
      [QUOTED_EMPTY_CELL],
      ['a'],
      ['']
    ]);
    df.sort(0, { ascending: true, hasHeader: true });
    assertSeries(
      [df.get(0, 0), df.get(0, 1), df.get(0, 2), df.get(0, 3), df.get(0, 4)],
      ['header', 'a', 'b', QUOTED_EMPTY_CELL, ''],
      'Ascending sort places non-empty values first, and keeps empty / QUOTED_EMPTY_CELL rows at the bottom'
    );

    const mixed = () => new Dataframe([['val'], ['10'], ['Apple'], ['2'], ['']]);
    const beforeDf = mixed();
    beforeDf.sort(0, { ascending: true, hasHeader: true, numberSort: 'before' });
    assertSeries(beforeDf.data.map(r => r[0]), ['val', '2', '10', 'Apple', ''], 'numberSort=before sorts numbers numerically before text');

    const afterDf = mixed();
    afterDf.sort(0, { ascending: true, hasHeader: true, numberSort: 'after' });
    assertSeries(afterDf.data.map(r => r[0]), ['val', 'Apple', '2', '10', ''], 'numberSort=after sorts numbers numerically after text');

    const asTextDf = mixed();
    asTextDf.sort(0, { ascending: true, hasHeader: true, numberSort: 'as_text' });
    assertSeries(asTextDf.data.map(r => r[0]), ['val', '10', '2', 'Apple', ''], 'numberSort=as_text sorts numbers lexicographically as text');
  });

  test('QUOTED_EMPTY_CELL: Find, replaceAll, and evaluateFilters do not match raw \\0 byte on non-empty queries', () => {
    const df = new Dataframe([
      ['col'],
      [QUOTED_EMPTY_CELL],
      ['x'],
      ['']
    ]);

    // Regex matching any 1 character must NOT match QUOTED_EMPTY_CELL
    const oneCharMatches = df.find({ term: '^.$', useRegex: true });
    assertEqual(oneCharMatches.length, 1, 'Regex ^.$ only matches "x", not QUOTED_EMPTY_CELL');
    assertEqual(oneCharMatches[0].y, 2, 'Match is at row 2 ("x")');

    // Empty regex ^$ matches both '' and QUOTED_EMPTY_CELL
    const emptyMatches = df.find({ term: '^$', useRegex: true });
    assertEqual(emptyMatches.length, 2, 'Regex ^$ matches both QUOTED_EMPTY_CELL and ""');

    // evaluateFilters with raw '\0' does not match QUOTED_EMPTY_CELL because displayCellValue normalizes it to ''
    const filteredNullByte = evaluateFilters(df, [{ id: '1', col: 0, enabled: true, kind: 'text', op: 'contains', value: '\0' }], { skipHeader: true }).rowIndices ?? [];
    assertSeries(filteredNullByte, [], 'evaluateFilters("\\0") does not match QUOTED_EMPTY_CELL');

    // evaluateFilters with "x" only keeps row 2
    const filteredRows = evaluateFilters(df, [{ id: '2', col: 0, enabled: true, kind: 'text', op: 'contains', value: 'x' }], { skipHeader: true }).rowIndices ?? [];
    assertSeries(filteredRows, [2], 'evaluateFilters("x") only keeps row 2 ("x")');

    // replaceAll with "^.$" replaces "x" but does not touch QUOTED_EMPTY_CELL
    df.replaceAll({ term: '^.$', useRegex: true }, 'Y');
    assertEqual(df.get(0, 1), QUOTED_EMPTY_CELL, 'QUOTED_EMPTY_CELL untouched by ^.$ replaceAll');
    assertEqual(df.get(0, 2), 'Y', '"x" replaced with "Y"');
  });

  test('QUOTED_EMPTY_CELL: Editing a badged cell completely overwrites \\0 and supports undo/redo', () => {
    const df = new Dataframe([[QUOTED_EMPTY_CELL, 'normal']]);
    df.editRange({ xmin: 0, xmax: 0, ymin: 0, ymax: 0 }, 'edited');
    assertEqual(df.get(0, 0), 'edited', 'Edit overwrites QUOTED_EMPTY_CELL completely');
    assertEqual(df.get(0, 0).includes('\0'), false, 'No \\0 byte remains after edit');

    df.undo();
    assertEqual(df.get(0, 0), QUOTED_EMPTY_CELL, 'Undo restores QUOTED_EMPTY_CELL');

    df.redo();
    assertEqual(df.get(0, 0), 'edited', 'Redo reapplies "edited"');
  });

  test('Undo/Redo respects lock, tracks isSaved across undo/redo/branching, and enforces maxUndoStack cap', () => {
    const df = new Dataframe([['a', 'b'], ['1', '2']]);
    assertEqual(df.isSaved, true, 'Fresh dataframe starts saved');

    df.editRange({ xmin: 0, xmax: 0, ymin: 1, ymax: 1 }, '10');
    assertEqual(df.isSaved, false, 'Edit marks dirty');

    // Locked dataframe must block undo and redo
    df.lock = true;
    df.undo();
    assertEqual(df.get(0, 1), '10', 'Undo must be blocked while locked');
    df.lock = false;

    // Undoing back to initial state restores isSaved = true
    df.undo();
    assertEqual(df.get(0, 1), '1', 'Undo restores initial value');
    assertEqual(df.isSaved, true, 'Undoing back to initial state restores isSaved');

    // Locked redo must be blocked
    df.lock = true;
    assertEqual(df.redo(), false, 'Redo must return false while locked');
    assertEqual(df.get(0, 1), '1', 'Redo blocked while locked');
    df.lock = false;

    // Save at edit #1, make edit #2, undo back to save -> isSaved=true, undo past save -> isSaved=false
    df.redo();
    assertEqual(df.isSaved, false, 'Redo to unsaved edit marks dirty');
    df.isSaved = true;
    df.editRange({ xmin: 1, xmax: 1, ymin: 1, ymax: 1 }, '20');
    assertEqual(df.isSaved, false, 'Second edit marks dirty');
    df.undo();
    assertEqual(df.isSaved, true, 'Undoing back to saved point restores isSaved');
    df.undo();
    assertEqual(df.isSaved, false, 'Undoing past saved point marks dirty');
    df.redo();
    assertEqual(df.isSaved, true, 'Redoing back to saved point restores isSaved');

    // Branching after undoing past save makes old saved state unreachable
    df.undo();
    df.editRange({ xmin: 0, xmax: 0, ymin: 1, ymax: 1 }, '99');
    df.undo();
    assertEqual(df.isSaved, false, 'Old saved state is unreachable after branching');

    // maxUndoStack cap & historyVersion repeat tracking
    const capped = new Dataframe([['0']]);
    capped.maxUndoStack = 3;
    for (let i = 1; i <= 5; i++) {
      const prevVer = capped.historyVersion;
      capped.editRange({ xmin: 0, xmax: 0, ymin: 0, ymax: 0 }, String(i));
      let repeated = false;
      capped.setLastRepeat(() => { repeated = true; }, prevVer);
      assertEqual(capped.undoStack.length <= 3, true, 'undoStack respects maxUndoStack cap');
      if (i === 5) {
        capped.redo();
        assertEqual(repeated, true, 'setLastRepeat still attaches at maxUndoStack capacity');
      }
    }
    // Evicting saved initial state means undoing remaining entries never falsely marks isSaved=true
    while (capped.undoStack.length > 0) capped.undo();
    assertEqual(capped.isSaved, false, 'Evicted initial state must not restore isSaved');
  });

  test('Filter-aware find({ rowIndices }) and goToMatching(..., rowIndices) map accurately to filtered rows', () => {
    const df = new Dataframe([
      ['city', 'country'],
      ['Zurich', 'CH'],
      ['Paris', 'FR'],
      ['Geneva', 'CH'],
      ['Zurich', 'CH'],
      ['Lyon', 'FR']
    ]);
    const chRows = evaluateFilters(df, [{ id: '1', col: 1, enabled: true, kind: 'text', op: 'contains', value: 'CH' }], { skipHeader: true }).rowIndices ?? [];
    assertSeries(chRows, [1, 3, 4], 'Filtered CH rows');

    // Search scoped to filtered rows finds only rows 1 and 4 (not hidden FR rows)
    const matches = df.find({ term: 'Zurich', rowIndices: chRows });
    assertSeries(matches.map(m => m.y), [1, 4], 'find with rowIndices returns data rows inside filter');
    assertSeries(df.find({ term: 'Paris', rowIndices: chRows }), [], 'Hidden rows excluded from filtered find');

    // goToMatching with rowIndices operates in view-row coordinates (0 -> 2 -> 0)
    const next1 = df.goToMatching({ x: 0, y: 0 }, 1, chRows);
    assertEqual(JSON.stringify(next1), JSON.stringify({ x: 0, y: 2 }), 'Forward occurrence jumps from view row 0 to view row 2');
    const prev1 = df.goToMatching({ x: 0, y: 2 }, -1, chRows);
    assertEqual(JSON.stringify(prev1), JSON.stringify({ x: 0, y: 0 }), 'Backward occurrence jumps from view row 2 to view row 0');
  });

  test('Out-of-bounds editRange/pasteMatrix undo restores original dimensions and undo() returns boolean', () => {
    const df = new Dataframe([
      ['a', 'b'],
      ['1', '2'],
    ]);
    assertEqual(df.width, 2, 'Initial width');
    assertEqual(df.height, 2, 'Initial height');
    assertEqual(df.isSaved, true, 'Initial isSaved');
    assertEqual(df.undo(), false, 'Empty undo returns false');

    // Out-of-bounds single cell edit expands grid
    df.editRange({ xmin: 5, xmax: 5, ymin: 4, ymax: 4 }, 'far');
    assertEqual(df.width, 6, 'Expanded width after OOB edit');
    assertEqual(df.height, 5, 'Expanded height after OOB edit');
    assertEqual(df.get(5, 4), 'far', 'OOB cell value written');
    assertEqual(df.isSaved, false, 'Dirty after OOB edit');

    // Locked undo returns false without mutating
    df.lock = true;
    assertEqual(df.undo(), false, 'Locked undo returns false');
    df.lock = false;

    // Undo shrinks dimensions back with no ghost rows/columns
    assertEqual(df.undo(), true, 'Undo returns true when reverting');
    assertEqual(df.width, 2, 'Width restored after OOB undo');
    assertEqual(df.height, 2, 'Height restored after OOB undo');
    assertEqual(df.isSaved, true, 'isSaved restored after OOB undo');
    assertEqual(JSON.stringify(df.data), JSON.stringify([['a', 'b'], ['1', '2']]), 'No ghost rows/cols left behind');

    // Redo cleanly re-expands
    assertEqual(df.redo(), true, 'Redo returns true');
    assertEqual(df.width, 6, 'Redo restores expanded width');
    assertEqual(df.height, 5, 'Redo restores expanded height');
    assertEqual(df.get(5, 4), 'far', 'Redo restores OOB cell value');

    // Out-of-bounds pasteMatrix also restores exact dimensions on undo
    assertEqual(df.undo(), true, 'Undo back to 2x2 before paste');
    df.pasteMatrix(3, 3, [['p', 'q'], ['r', 's']]);
    assertEqual(df.width, 5, 'Expanded width after OOB paste');
    assertEqual(df.height, 5, 'Expanded height after OOB paste');
    assertEqual(df.undo(), true, 'Undo OOB paste returns true');
    assertEqual(df.width, 2, 'Width restored after OOB paste undo');
    assertEqual(df.height, 2, 'Height restored after OOB paste undo');
    assertEqual(df.isSaved, true, 'isSaved restored after OOB paste undo');
  });

  return { passed, failed };
}

if (process.argv.some(arg => arg.includes('Dataframe.test'))) {
  const res = runDataframeTests();
  process.exit(res.failed > 0 ? 1 : 0);
}

