import assert from 'node:assert';
import { SeparatorDetector, LineTerminatorDetector } from '../app/core/Csv.ts';

export function runSeparatorDetectorTests(): { passed: number; failed: number } {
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

  console.log('\n--- Running SeparatorDetector Test Suite ---');

  test('Detects standard comma delimiter (,)', () => {
    const input = 'id,name,email,score\n1,Alice,alice@example.com,95\n2,Bob,bob@example.com,88';
    assert.strictEqual(SeparatorDetector.detect(input), ',');
  });

  test('Detects semicolon delimiter (;)', () => {
    const input = 'id;name;country;active\n1;Jean;France;true\n2;Hans;Germany;false';
    assert.strictEqual(SeparatorDetector.detect(input), ';');
  });

  test('Detects tab delimiter (\\t)', () => {
    const input = 'col1\tcol2\tcol3\nval1\tval2\tval3\n10\t20\t30';
    assert.strictEqual(SeparatorDetector.detect(input), '\t');
  });

  test('Detects pipe delimiter (|)', () => {
    const input = 'id|title|author|year\n101|Book A|Author A|2020\n102|Book B|Author B|2021';
    assert.strictEqual(SeparatorDetector.detect(input), '|');
  });

  test('Quoted semicolons inside cells do NOT mislead comma detection', () => {
    // Semicolons are inside quotes, comma is outside
    const input = 'id,tags,status\n1,"tag1;tag2;tag3;tag4",active\n2,"tagA;tagB;tagC",pending';
    assert.strictEqual(SeparatorDetector.detect(input), ',');
  });

  test('Quoted commas inside cells do NOT mislead semicolon detection', () => {
    // Commas are inside quotes, semicolon is outside
    const input = 'id;description;active\n1;"Item, with, multiple, commas";true\n2;"Another, item, here";false';
    assert.strictEqual(SeparatorDetector.detect(input), ';');
  });

  test('Quoted commas inside cells do NOT mislead tab detection', () => {
    const input = 'name\taddress\tcity\nAlice\t"123 Main St, Apt 4, Building B"\tNew York';
    assert.strictEqual(SeparatorDetector.detect(input), '\t');
  });

  test('Escaped double quotes ("") inside quotes do not break quote tracking', () => {
    const input = 'id,text,val\n1,"He said ""hello;world;test"" to me",100\n2,"Another ""quoted;text""",200';
    assert.strictEqual(SeparatorDetector.detect(input), ',');
  });

  test('Colon (:) is NOT detected as delimiter (timestamps and URLs preserved)', () => {
    const input = 'timestamp,url,action\n10:30:00,https://example.com,login\n11:45:15,https://api.test.org,fetch';
    assert.strictEqual(SeparatorDetector.detect(input), ',');
  });

  test('Empty string falls back to comma (,)', () => {
    assert.strictEqual(SeparatorDetector.detect(''), ',');
  });

  test('Whitespace-only string falls back to comma (,)', () => {
    assert.strictEqual(SeparatorDetector.detect('   \n  \t  \n  '), '\t'); // \t has 1 count, valid
    assert.strictEqual(SeparatorDetector.detect('   \n  \n  '), ','); // No candidate chars, fallback comma
  });

  test('Single column data with no candidate separators falls back to comma (,)', () => {
    const input = 'header\nvalue1\nvalue2\nvalue3';
    assert.strictEqual(SeparatorDetector.detect(input), ',');
  });

  test('Sample limit: handles input exceeding 2000 characters cleanly', () => {
    const row = 'colA,colB,colC\n';
    const longInput = row.repeat(300); // ~4500 chars
    assert.strictEqual(SeparatorDetector.detect(longInput), ',');
  });

  test('Tie-breaking priority: prefers comma > tab > semicolon > pipe when counts are equal', () => {
    assert.strictEqual(SeparatorDetector.detect('a,b;c|d\t'), ',');
    assert.strictEqual(SeparatorDetector.detect('a\tb;c|d'), '\t');
    assert.strictEqual(SeparatorDetector.detect('a;b|c'), ';');
  });

  test('Multiline quoted field with embedded newlines and false delimiters does not mislead detection', () => {
    const input = 'id|notes|status\n1|"Line 1, with, commas\nLine 2, more, commas\nLine 3; semicolons; too"|ok\n2|"Simple"|done';
    assert.strictEqual(SeparatorDetector.detect(input), '|');
  });

  test('UTF-8 BOM prefix (\\uFEFF) and non-ASCII characters do not affect delimiter detection', () => {
    const input = '\uFEFFИмя;Возраст;Город\r\nАлексей;30;Москва\r\n';
    assert.strictEqual(SeparatorDetector.detect(input), ';');
  });

  test('Custom candidate delimiter list is respected', () => {
    const input = 'a~b~c\n1~2~3';
    assert.strictEqual(SeparatorDetector.detect(input, ['~', '^']), '~');
    assert.strictEqual(SeparatorDetector.detect('no_match', ['~', '^']), ',');
  });

  test('Handles null, undefined, or non-string inputs safely by falling back to comma', () => {
    assert.strictEqual(SeparatorDetector.detect(null as any), ',');
    assert.strictEqual(SeparatorDetector.detect(undefined as any), ',');
    assert.strictEqual(SeparatorDetector.detect(12345 as any), ',');
  });

  test('Unquoted mid-field quotes (15" inch marks) do not suppress tab, semicolon, or pipe detection', () => {
    // Unpaired 15" in Row 1 followed by comma-containing descriptions must still detect '\t'
    const tsv = [
      'item_id\tproduct_name\tprice',
      'A1\t15" MacBook Sleeve\t29.99',
      'A2\tUSB-C Cable, 2m, braided\t12.00',
      'A3\tHDMI Adapter, 4K, HDR\t19.00',
      'A4\tPower Bank, 20000mAh\t45.00',
    ].join('\n');
    assert.strictEqual(SeparatorDetector.detect(tsv), '\t');

    // Unpaired 15" in European semicolon CSV with decimal commas must still detect ';'
    const semi = [
      'id;name;price',
      '1;15" Laptop;999,99',
      '2;Cable;12,50',
      '3;Mouse;24,90',
    ].join('\n');
    assert.strictEqual(SeparatorDetector.detect(semi), ';');

    // Unpaired 15" in pipe-delimited CSV must still detect '|'
    const pipe = 'id|name|price\n1|15" Screen|299.00\n2|Stand, Adjustable|49.00\n3|Dock, USB-C|89.00';
    assert.strictEqual(SeparatorDetector.detect(pipe), '|');

    // Leading UTF-8 BOM right before opening quote still treats first field as quoted
    const bomQuoted = '\uFEFF"a,b,c,d";"e,f,g"\n1;2\n3;4';
    assert.strictEqual(SeparatorDetector.detect(bomQuoted), ';');
  });

  test('LineTerminatorDetector: Unquoted mid-field quotes (15") do not swallow LF, CRLF, or CR line endings', () => {
    // Headerless TSV with single unpaired 15" on row 0 must still detect '\n', '\r\n', and '\r'
    assert.strictEqual(
      LineTerminatorDetector.detect('A1\t15" MacBook Sleeve\t29.99\nA2\tUSB-C Cable\t12.00\n', '"', '\t'),
      '\n'
    );
    assert.strictEqual(
      LineTerminatorDetector.detect('A1\t15" MacBook Sleeve\t29.99\r\nA2\tUSB-C Cable\t12.00\r\n', '"', '\t'),
      '\r\n'
    );
    assert.strictEqual(
      LineTerminatorDetector.detect('A1\t15" MacBook Sleeve\t29.99\rA2\tUSB-C Cable\t12.00\r', '"', '\t'),
      '\r'
    );
    // Embedded LF inside genuinely quoted field is still ignored so CRLF record terminator wins
    assert.strictEqual(
      LineTerminatorDetector.detect('\uFEFF"line 1\nline 2\nline 3",ok\r\n"a\nb",done\r\n', '"', ','),
      '\r\n'
    );
  });

  test('Auto-detects Apache Hive Ctrl-A (\\x01) delimiter without false-positives on :, ~, ^', () => {
    const hive = 'id\x01name\x01amount\n1\x01Alice\x01100\n2\x01Bob\x01200\n';
    assert.strictEqual(SeparatorDetector.detect(hive), '\x01');
    assert.strictEqual(SeparatorDetector.detect(hive, undefined, ''), '\x01');

    // Timestamps with colons and prose with ~ / ^ must NOT trigger colon/tilde/caret auto-detection
    const timestamps = 'id,ts,note\n1,12:30:45,a~b^c\n2,14:05:10,x~y^z\n';
    assert.strictEqual(SeparatorDetector.detect(timestamps), ',');
    const singleColTimestamps = '12:30:45\n14:05:10\n16:20:00\n';
    assert.strictEqual(SeparatorDetector.detect(singleColTimestamps), ',');
  });

  test('Respects commentChar preamble lines and single-quote quoteChar in delimiter and EOL detection', () => {
    const commented = '# Generated: 2026-01-01, host=a,b,c\n# Columns: id;name;val\nid;name;val\n1;Alice;10\n2;Bob;20\n';
    assert.strictEqual(SeparatorDetector.detect(commented, undefined, '"', '#'), ';');
    assert.strictEqual(LineTerminatorDetector.detect(commented, '"', ';', '#'), '\n');

    const sqlCommented = '-- note: a,b,c\r\nid|name\r\n1|Alice\r\n2|Bob\r\n';
    assert.strictEqual(SeparatorDetector.detect(sqlCommented, undefined, '"', '--'), '|');
    assert.strictEqual(LineTerminatorDetector.detect(sqlCommented, '"', '|', '--'), '\r\n');

    // Snowflake single-quoted fields containing commas do not fool semicolon detector
    const singleQuoted = "id;desc;qty\n1;'apple, banana, pear';5\n2;'orange, grape, kiwi';8\n";
    assert.strictEqual(SeparatorDetector.detect(singleQuoted, undefined, "'"), ';');
  });

  return { passed, failed };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const result = runSeparatorDetectorTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
