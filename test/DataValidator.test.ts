/**
 * @file test/DataValidator.test.ts
 * Comprehensive unit, integration, edge-case, and performance tests for DataValidator
 * (Currency Column validation, extractCurrency, parseCurrencyNumber, headers, dates, and cell rules).
 */
import assert from 'node:assert';
import { Dataframe, QUOTED_EMPTY_CELL, roundNumericString } from '../app/core/Dataframe.ts';
import { CsvSerializer } from '../app/core/Csv.ts';
import {
  BOOLEAN_FORMATS,
  DataValidator,
  DEFAULT_MACROS,
  VALIDATION_RULES,
  extractCurrency,
  formatRuleDescription,
  formatRuleLabel,
  hasExcessDecimals,
  normalizeNumberString,
  parseCurrencyNumber,
  summarizePrecisionLoss
} from '../app/core/DataValidator.ts';
import { buildCommandCatalog } from '../app/core/catalog.ts';

export function runDataValidatorTests(): { passed: number; failed: number } {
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

  console.log('\n--- Running DataValidator & Currency Column Test Suite ---');

  test('Currency, Date, and Number rules are registered in VALIDATION_RULES with updated labels and standard proposal mode', () => {
    const currencySplitRule = VALIDATION_RULES.find(r => r.id === 'currency_split');
    assert.ok(currencySplitRule, 'currency_split rule should exist in VALIDATION_RULES');
    assert.strictEqual(currencySplitRule!.cmdId, 'validateCurrencySplit');
    assert.strictEqual(currencySplitRule!.label, 'Format & Split Currency');

    const currencyInlineRule = VALIDATION_RULES.find(r => r.id === 'currency_inline');
    assert.ok(currencyInlineRule, 'currency_inline rule should exist in VALIDATION_RULES');
    assert.strictEqual(currencyInlineRule!.cmdId, 'validateCurrencyInline');
    assert.strictEqual(currencyInlineRule!.label, 'Format Currency (No Split)');
    assert.strictEqual(
      VALIDATION_RULES.indexOf(currencyInlineRule!),
      VALIDATION_RULES.indexOf(currencySplitRule!) + 1,
      'currency_inline should appear directly after currency_split'
    );

    const dateRule = VALIDATION_RULES.find(r => r.id === 'dates');
    assert.strictEqual(dateRule!.label, 'Format Dates');

    const numberRule = VALIDATION_RULES.find(r => r.id === 'numbers');
    assert.ok(numberRule, 'numbers rule should exist in VALIDATION_RULES');
    assert.strictEqual(numberRule!.cmdId, 'validateNumbers');
    assert.strictEqual(numberRule!.label, 'Format Numbers');

    const integerRule = VALIDATION_RULES.find(r => r.id === 'integers');
    assert.ok(integerRule, 'integers rule should exist in VALIDATION_RULES');
    assert.strictEqual(integerRule!.cmdId, 'validateIntegers');
    assert.strictEqual(integerRule!.label, 'Format Integers');
  });

  test('Standard prefix and suffix currency symbols ($ € £ ¥ ₹ ₩ ₽ ₺ ₪ ฿ ₱ ₫ ₴ 元)', () => {
    const cases: [string, string, string][] = [
      ['$120', '120.00', 'USD'],
      ['€ 45.5', '45.50', 'EUR'],
      ['45,50 €', '45.50', 'EUR'],
      ['199.95£', '199.95', 'GBP'],
      ['£ 199.95', '199.95', 'GBP'],
      ['¥1500', '1500.00', 'JPY'],
      ['1500￥', '1500.00', 'JPY'],
      ['₹ 500', '500.00', 'INR'],
      ['₩10000', '10000.00', 'KRW'],
      ['500 ₽', '500.00', 'RUB'],
      ['₺ 250,75', '250.75', 'TRY'],
      ['₪ 50', '50.00', 'ILS'],
      ['฿ 1000', '1000.00', 'THB'],
      ['₱ 250', '250.00', 'PHP'],
      ['50000 ₫', '50000.00', 'VND'],
      ['₴ 100', '100.00', 'UAH'],
      ['88 元', '88.00', 'CNY'],
    ];

    for (const [input, expectedNum, expectedIso] of cases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `Number for "${input}"`);
    }
  });

  test('Prefixed multi-char symbols (CA$ AU$ HK$ NZ$ S$ NT$ R$ Mex$ CN¥ JP¥ CLP$ COL$ AR$) resolve to specific ISO3 before generic $ or ¥', () => {
    const cases: [string, string, string][] = [
      ['CA$ 120', '120.00', 'CAD'],
      ['Can$ 120.5', '120.50', 'CAD'],
      ['C$120', '120.00', 'CAD'],
      ['AU$ 85.5', '85.50', 'AUD'],
      ['A$85.5', '85.50', 'AUD'],
      ['HK$ 300', '300.00', 'HKD'],
      ['S$ 50', '50.00', 'SGD'],
      ['NZ$ 40', '40.00', 'NZD'],
      ['NT$ 300', '300.00', 'TWD'],
      ['R$ 99,90', '99.90', 'BRL'],
      ['Mex$ 200', '200.00', 'MXN'],
      ['MX$ 200', '200.00', 'MXN'],
      ['US$ 75', '75.00', 'USD'],
      ['CLP$ 5000', '5000.00', 'CLP'],
      ['COL$ 12000', '12000.00', 'COP'],
      ['AR$ 850,50', '850.50', 'ARS'],
      ['CN¥ 88', '88.00', 'CNY'],
      ['JP¥ 1000', '1000.00', 'JPY'],
    ];

    for (const [input, expectedNum, expectedIso] of cases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `Number for "${input}"`);
    }
  });

  test('Alphabetic currency abbreviations (Fr. SFr. zł Kč kr Rs. RM Rp Ft) and uppercase/lowercase ISO3 codes', () => {
    const cases: [string, string, string][] = [
      ['Fr. 120', '120.00', 'CHF'],
      ['SFr. 120.50', '120.50', 'CHF'],
      ['SFr 120', '120.00', 'CHF'],
      ['50 zł', '50.00', 'PLN'],
      ['200 Kč', '200.00', 'CZK'],
      ['99 kr', '99.00', 'SEK'],
      ['99 kr.', '99.00', 'SEK'],
      ['Rs. 450', '450.00', 'INR'],
      ['Rs 450', '450.00', 'INR'],
      ['RM 65.50', '65.50', 'MYR'],
      ['Rp 15000', '15000.00', 'IDR'],
      ['1000 Ft', '1000.00', 'HUF'],
      ['CHF 1250', '1250.00', 'CHF'],
      ['1250 CHF', '1250.00', 'CHF'],
      ['100.50 eur', '100.50', 'EUR'],
      ['usd 42', '42.00', 'USD'],
      ['rmb 100', '100.00', 'CNY'],
      ['AED 500', '500.00', 'AED'],
      ['SAR 100', '100.00', 'SAR'],
      ['250 NOK', '250.00', 'NOK'],
      ['250 DKK', '250.00', 'DKK'],
      ['500 ZAR', '500.00', 'ZAR'],
      ['100 TRY', '100.00', 'TRY'],
    ];

    for (const [input, expectedNum, expectedIso] of cases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `Number for "${input}"`);
    }
  });

  test('Combined ISO3 + Symbol in same cell ("CAD $50.00", "$100 USD", "EUR 25 €")', () => {
    const cases: [string, string, string][] = [
      ['CAD $50.00', '50.00', 'CAD'],
      ['$50.00 CAD', '50.00', 'CAD'],
      ['$100 USD', '100.00', 'USD'],
      ['USD $100', '100.00', 'USD'],
      ['EUR 25 €', '25.00', 'EUR'],
      ['CNY ¥88', '88.00', 'CNY'],
    ];

    for (const [input, expectedNum, expectedIso] of cases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `Number for "${input}"`);
    }
  });

  test('Locale thousand separators, comma decimals, Swiss dash cents, and accounting negatives', () => {
    const cases: [string, string, string | null][] = [
      // Swiss/French apostrophes, backticks, spaces, NBSP, narrow NBSP
      ["CHF 1'234'567.89", '1234567.89', 'CHF'],
      ['1’234,56 €', '1234.56', 'EUR'],
      ['1`234.50', '1234.50', null],
      ['1 234 567,89 €', '1234567.89', 'EUR'],
      ['1\u00A0234,50 €', '1234.50', 'EUR'],
      ['1\u202F234,50 €', '1234.50', 'EUR'],
      // Comma decimals (,dd and ,d and leading ,99)
      ['1234,56', '1234.56', null],
      ['12,5 €', '12.50', 'EUR'],
      [',99 $', '0.99', 'USD'],
      // US/UK thousand commas with and without cents (#1)
      ['$1,234.56', '1234.56', 'USD'],
      ['$1,234,567.89', '1234567.89', 'USD'],
      ['$1,000', '1000.00', 'USD'],
      ['$1,250,000', '1250000.00', 'USD'],
      ['1,234,56', '1234.56', null],
      // Indian lakh/crore grouping with dot decimal
      ['₹ 12,34,567.89', '1234567.89', 'INR'],
      // German/EU dot thousands with and without cents (#2 & #3)
      ['1.234,56 €', '1234.56', 'EUR'],
      ['1.000.000,00 EUR', '1000000.00', 'EUR'],
      ['1.000.000 €', '1000000.00', 'EUR'],
      // Swiss dash cents (.- / .– / .— / ,-)
      ["CHF 1'250.-", '1250.00', 'CHF'],
      ['45.– €', '45.00', 'EUR'],
      ['100,-', '100.00', null],
      ['25.— CHF', '25.00', 'CHF'],
      // Negative signs (outer, inner, accounting parens #4, trailing minus #5)
      ['-$45.5', '-45.50', 'USD'],
      ['$-45.5', '-45.50', 'USD'],
      ["- 1'200,50 CHF", '-1200.50', 'CHF'],
      ['($1,234.56)', '-1234.56', 'USD'],
      ['(45,00) €', '-45.00', 'EUR'],
      ['-(CHF 100)', '-100.00', 'CHF'],
      ['1,234.56- USD', '-1234.56', 'USD'],
      ['$45.00-', '-45.00', 'USD'],
      // IEEE-754 half-up rounding & -0.00 normalization
      ['$1.005', '1.01', 'USD'],
      ['19.999 €', '20.00', 'EUR'],
      ['-0.001', '0.00', null],
      // Fast-path plain numbers
      ['42', '42.00', null],
      ['3.14159', '3.14', null],
    ];

    for (const [input, expectedNum, expectedIso] of cases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `Number for "${input}"`);
    }
  });

  test('False-positive protection on standalone currency codes, UUIDs, prose, identifiers, invalid groupings, dates, and hex literals', () => {
    const unchangedCases = [
      'EUR',
      'USD',
      '$ TBD',
      '6df1e007-253c-4481-b7f9-6b3e124a4aed',
      'please try again',
      'nice try',
      'User_ID',
      'Card',
      'status',
      'Hello World',
      '2026-10-14',
      '1,23,45',
      '1.23.45.6',
      '0x10',
      '0b10',
      '0o10',
      'Infinity',
      '-Infinity',
      'NaN',
      '',
      '   ',
    ];

    for (const input of unchangedCases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, null, `Should not detect currency in "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), null, `Should not parse number in "${input}"`);
    }
  });

  test('currency_split scoped to a column: inserts ISO3 column to the right, formats numbers, ignores non-numeric cells, and supports atomic Undo/Redo', () => {
    const initial = [
      ['item', 'price', 'qty'],
      ['Apple', '$10', '5'],
      ['Banana', '20,5 €', '12'],
      ['Laptop', "CHF 1'250.-", '1'],
      ['Gift', 'USD', '1'],
      ['Pending', '$ TBD', '0'],
      ['Note', 'free item', '2'],
    ];
    const df = new Dataframe(initial);

    const { proposals } = DataValidator.runRule(df, 'currency_split', { cols: [1] });
    assert.strictEqual(proposals.length, 3);
    assert.strictEqual(proposals.filter(p => Boolean(p.iso3)).length, 3);
    DataValidator.applyProposals(df, 'currency_split', proposals, proposals);
    assert.strictEqual(df.width, 4);

    assert.deepStrictEqual(df.data, [
      ['item', 'price', 'price_currency', 'qty'],
      ['Apple', '10.00', 'USD', '5'],
      ['Banana', '20.50', 'EUR', '12'],
      ['Laptop', '1250.00', 'CHF', '1'],
      ['Gift', 'USD', '', '1'],
      ['Pending', '$ TBD', '', '0'],
      ['Note', 'free item', '', '2'],
    ]);

    // Single-step Undo restores exact initial 3-column state
    df.undo();
    assert.strictEqual(df.width, 3);
    assert.deepStrictEqual(df.data, initial);

    // Single-step Redo reapplies both column edits and column insertion
    df.redo();
    assert.strictEqual(df.width, 4);
    assert.strictEqual(df.get(1, 3), '1250.00');
    assert.strictEqual(df.get(2, 3), 'CHF');
  });

  test('currency_split scoped to a column: handles empty header in row 0 and headerless data in row 0', () => {
    // 1. Empty header in row 0 -> fallback "currency"
    const dfEmptyHeader = new Dataframe([
      [''],
      ['$10'],
    ], { hasHeader: true });
    const p1 = DataValidator.runRule(dfEmptyHeader, 'currency_split', { cols: [0] }).proposals;
    DataValidator.applyProposals(dfEmptyHeader, 'currency_split', p1, p1);
    assert.deepStrictEqual(dfEmptyHeader.data, [
      ['', 'currency'],
      ['10.00', 'USD'],
    ]);

    // 2. Headerless table where row 0 is a currency data cell
    const dfHeaderless = new Dataframe([
      ['$19.99'],
      ['€25.00'],
    ]);
    const p2 = DataValidator.runRule(dfHeaderless, 'currency_split', { cols: [0] }).proposals;
    DataValidator.applyProposals(dfHeaderless, 'currency_split', p2, p2);
    assert.deepStrictEqual(dfHeaderless.data, [
      ['19.99', 'USD'],
      ['25.00', 'EUR'],
    ]);
  });

  test('currency_split scoped to a column: formats numbers in-place without inserting column when no currencies exist, and respects lock', () => {
    const df = new Dataframe([
      ['amount'],
      ["1'200,5"],
      ['42'],
    ]);
    const p = DataValidator.runRule(df, 'currency_split', { cols: [0] }).proposals;
    assert.strictEqual(p.length, 2);
    DataValidator.applyProposals(df, 'currency_split', p, p);
    assert.strictEqual(df.width, 1);
    assert.deepStrictEqual(df.data, [
      ['amount'],
      ['1200.50'],
      ['42.00'],
    ]);

    // Locked dataframe rejects mutation
    const dfLocked = new Dataframe([['amount'], ['$10']]);
    dfLocked.lock = true;
    const lockedProps = DataValidator.runRule(dfLocked, 'currency_split', { cols: [0] }).proposals;
    DataValidator.applyProposals(dfLocked, 'currency_split', lockedProps, lockedProps);
    assert.strictEqual(dfLocked.width, 1);
    assert.strictEqual(dfLocked.get(0, 1), '$10');
  });

  test('Existing and new DataValidator rules (headers, dates, whitespace, numbers, nulls, booleans, duplicate_rows, accents, cases)', () => {
    const dfHeaders = new Dataframe([['First Name!', 'First Name!', '', 'firstName', 'Prénom & Nom', '2026 Sales'], ['a', 'b', 'c', 'd', 'e', 'f']]);
    const headerProps = DataValidator.validateHeaders(dfHeaders);
    assert.strictEqual(headerProps.length, 6);
    assert.strictEqual(headerProps[0].newValue, 'first_name');
    assert.strictEqual(headerProps[1].newValue, 'first_name_c2');
    assert.strictEqual(headerProps[2].newValue, 'col_3');
    assert.strictEqual(headerProps[3].newValue, 'first_name_c4');
    assert.strictEqual(headerProps[4].newValue, 'prenom_nom');
    assert.strictEqual(headerProps[5].newValue, '_2026_sales');

    assert.strictEqual(VALIDATION_RULES.find(r => r.id === 'headers')?.skipColumns, true);
    assert.strictEqual(VALIDATION_RULES.find(r => r.id === 'duplicate_rows')?.skipColumns, true);

    const dfDates = new Dataframe([['date'], ['25/12/2025'], ['2025.01.05']]);
    const dateRes = DataValidator.validateDates(dfDates);
    assert.strictEqual(dateRes.proposals.length, 2);
    assert.strictEqual(dateRes.proposals[0].newValue, '2025-01-05');
    assert.strictEqual(dateRes.proposals[1].newValue, '2025-12-25');

    const dfAmbiguous = new Dataframe([['05/06/2025']]);
    assert.strictEqual(DataValidator.validateDates(dfAmbiguous).reason, 'ambiguous');

    const dfCoexist = new Dataframe([['25/06/2025'], ['06/25/2025']]);
    assert.strictEqual(DataValidator.validateDates(dfCoexist).reason, 'coexistence');

    const dfRules = new Dataframe([['  hello   \u00A0 world  ', '3,14', 'a\nb', 'say "hi"', 'a,b', 'UPPER', 'café naïve ß', 'john doe']]);
    assert.strictEqual(DataValidator.runRule(dfRules, 'trim_whitespace').proposals[0].newValue, 'hello world');
    assert.strictEqual(DataValidator.runRule(dfRules, 'numbers').proposals[0].newValue, '3.14');
    assert.strictEqual(DataValidator.runRule(dfRules, 'line_returns').proposals[0].newValue, 'a|b');
    assert.strictEqual(DataValidator.runRule(dfRules, 'double_quotes').proposals[0].newValue, "say 'hi'");
    assert.strictEqual(DataValidator.runRule(dfRules, 'text_commas').proposals[1].newValue, 'a-b');
    assert.strictEqual(DataValidator.runRule(dfRules, 'lowercase').proposals[0].newValue, 'upper');
    assert.strictEqual(DataValidator.runRule(dfRules, 'uppercase').proposals[0].newValue, '  HELLO   \u00A0 WORLD  ');
    assert.strictEqual(DataValidator.runRule(dfRules, 'strip_accents').proposals[0].newValue, 'cafe naive ss');
    assert.strictEqual(DataValidator.runRule(dfRules, 'titlecase').proposals.find(p => p.x === 7)?.newValue, 'John Doe');

    const dfNulls = new Dataframe([['NULL', 'N/A', '#N/A', 'NaN', 'None', 'undefined', 'valid']]);
    const nullProps = DataValidator.runRule(dfNulls, 'null_literals').proposals;
    assert.strictEqual(nullProps.length, 6);
    assert.ok(nullProps.every(p => p.newValue === ''));

    const dfBools = new Dataframe([
      ['active', 'flag', 'id'],
      ['Yes', '1', '1'],
      ['No', '0', '2'],
      ['Y', '1', '3'],
    ]);
    const boolProps = DataValidator.runRule(dfBools, 'booleans').proposals;
    assert.strictEqual(boolProps.length, 6);
    assert.ok(boolProps.every(p => p.x === 0 || p.x === 1));
    assert.strictEqual(boolProps[0].newValue, 'true');
    assert.strictEqual(boolProps[1].newValue, 'false');

    const dfDups = new Dataframe([
      ['id', 'name'],
      ['1', 'Alice'],
      ['2', 'Bob'],
      ['1', 'Alice'],
      ['2', 'Bob'],
    ]);
    const dupProps = DataValidator.runRule(dfDups, 'duplicate_rows').proposals;
    assert.strictEqual(dupProps.length, 2);
    assert.strictEqual(dupProps[0].y, 3);
    assert.strictEqual(dupProps[0].dupOfY, 1);
    assert.strictEqual(dupProps[1].y, 4);
    assert.strictEqual(dupProps[1].dupOfY, 2);
    DataValidator.applyDeletionProposals(dfDups, dupProps, dupProps);
    assert.strictEqual(dfDups.height, 3);
    dfDups.undo();
    assert.strictEqual(dfDups.height, 5);
    dfDups.redo();
    assert.strictEqual(dfDups.height, 3);

    const dfNumbers = new Dataframe([["1'250,50", '(45)', '1250.-', '42', '3.14']]);
    const numProposals = DataValidator.runRule(dfNumbers, 'numbers').proposals;
    assert.strictEqual(numProposals.length, 3);
    assert.strictEqual(numProposals[0].newValue, '1250.50');
    assert.strictEqual(numProposals[1].newValue, '-45');
    assert.strictEqual(numProposals[2].newValue, '1250.00');

    const dfCurr = new Dataframe([
      ['price', 'label'],
      ['$1,200.5', 'item1'],
      ['45,50 €', 'item2'],
    ]);
    const currProposals = DataValidator.runRule(dfCurr, 'currency_split').proposals;
    assert.strictEqual(currProposals.length, 2);
    assert.strictEqual(currProposals[0].newValue, '1200.50');
    assert.strictEqual(currProposals[0].iso3, 'USD');
    assert.strictEqual(currProposals[1].newValue, '45.50');
    assert.strictEqual(currProposals[1].iso3, 'EUR');
    DataValidator.applyCurrencySplitProposals(dfCurr, currProposals, currProposals);
    assert.strictEqual(dfCurr.width, 3);
    assert.strictEqual(dfCurr.get(0, 1), '1200.50');
    assert.strictEqual(dfCurr.get(1, 1), 'USD');
    assert.strictEqual(dfCurr.get(0, 2), '45.50');
    assert.strictEqual(dfCurr.get(1, 2), 'EUR');
  });

  test('Performance benchmark: validates 100,000 currency rows in < 500ms', () => {
    const rows: string[][] = [['price', 'id']];
    const samples = ['$1,234.56', '45,50 €', "CHF 1'250.-", '1200.50', 'CA$ 99.9'];
    for (let i = 0; i < 100_000; i++) {
      rows.push([samples[i % samples.length], String(i)]);
    }
    const df = new Dataframe(rows);

    const t0 = performance.now();
    const { proposals } = DataValidator.runRule(df, 'currency_split', { cols: [0] });
    DataValidator.applyProposals(df, 'currency_split', proposals, proposals);
    const elapsedMs = performance.now() - t0;

    assert.strictEqual(proposals.length, 80_000);
    assert.strictEqual(df.width, 3);
    assert.strictEqual(df.get(0, 1), '1234.56');
    assert.strictEqual(df.get(1, 1), 'USD');
    assert.strictEqual(df.get(0, 3), '1250.00');
    assert.strictEqual(df.get(1, 3), 'CHF');
    assert.ok(elapsedMs < 500, `Expected < 500ms for 100k rows, took ${Math.round(elapsedMs)}ms`);
  });

  test('line_returns replaces LF, CRLF, CR, and mixed line breaks and passes the save guard', () => {
    const df = new Dataframe([
      ['lf', 'crlf', 'cr', 'mixed', 'number'],
      ['First line\nSecond line', 'First line\r\nSecond line', 'First line\rSecond line', 'a\r\nb\rc\nd', '123.45']
    ]);

    const proposals = DataValidator.runRule(df, 'line_returns').proposals;
    assert.deepStrictEqual(proposals.map(p => p.newValue), [
      'First line|Second line',
      'First line|Second line',
      'First line|Second line',
      'a|b|c|d'
    ]);
    assert.ok(proposals.every(p => p.x !== 4), 'Numeric cells must be left untouched');

    DataValidator.applyProposals(df, 'line_returns', proposals, proposals);
    const serialized = new CsvSerializer({ allowNewlinesOnSave: false }).serialize(df.data);
    assert.strictEqual(
      serialized,
      'lf,crlf,cr,mixed,number\r\nFirst line|Second line,First line|Second line,First line|Second line,a|b|c|d,123.45'
    );
  });

  test('preserveQuotedEmpty mode: Skips QUOTED_EMPTY_CELL across validation rules and macros only when preserveQuotedEmpty is true', () => {
    const opts = { preserveQuotedEmpty: true };

    // clean_empty skips QUOTED_EMPTY_CELL, while clearing whitespace-only / invisible-char cells to ''
    const dfEmpty = new Dataframe([
      ['col1', 'col2'],
      [QUOTED_EMPTY_CELL, '   '],
      ['\u200B', 'val']
    ]);
    const emptyRes = DataValidator.runRule(dfEmpty, 'clean_empty', opts);
    assert.strictEqual(emptyRes.proposals.length, 2, 'Should only propose cleaning whitespace/invisible cells, skipping QUOTED_EMPTY_CELL');
    DataValidator.applyProposals(dfEmpty, 'clean_empty', emptyRes.proposals, emptyRes.proposals);
    assert.strictEqual(dfEmpty.get(0, 1), QUOTED_EMPTY_CELL, 'QUOTED_EMPTY_CELL must be preserved after clean_empty');
    assert.strictEqual(dfEmpty.get(1, 1), '', 'Whitespace-only cell should become unquoted empty');

    // null_literals clears 'NULL' / 'N/A' to '' while preserving QUOTED_EMPTY_CELL
    const dfNulls = new Dataframe([
      ['col1', 'col2'],
      [QUOTED_EMPTY_CELL, 'NULL'],
      ['N/A', 'val']
    ]);
    const nullRes = DataValidator.runRule(dfNulls, 'null_literals', opts);
    assert.strictEqual(nullRes.proposals.length, 2);
    DataValidator.applyProposals(dfNulls, 'null_literals', nullRes.proposals, nullRes.proposals);
    assert.strictEqual(dfNulls.get(0, 1), QUOTED_EMPTY_CELL);
    assert.strictEqual(dfNulls.get(1, 1), '');

    // booleans rule treats QUOTED_EMPTY_CELL as empty/nullable in a boolean column without blocking column detection
    const dfBool = new Dataframe([
      ['is_active'],
      ['yes'],
      [QUOTED_EMPTY_CELL],
      ['no']
    ]);
    const boolRes = DataValidator.runRule(dfBool, 'booleans', opts);
    assert.strictEqual(boolRes.proposals.length, 2);
    DataValidator.applyProposals(dfBool, 'booleans', boolRes.proposals, boolRes.proposals);
    assert.strictEqual(dfBool.get(0, 1), 'true');
    assert.strictEqual(dfBool.get(0, 2), QUOTED_EMPTY_CELL, 'QUOTED_EMPTY_CELL preserved in boolean column');
    assert.strictEqual(dfBool.get(0, 3), 'false');

    // duplicate_rows treats a row containing QUOTED_EMPTY_CELL as non-empty (so duplicate QUOTED_EMPTY_CELL rows are detected, unlike blank ['', ''] rows)
    const dfDup = new Dataframe([
      ['a', 'b'],
      ['', ''],
      ['', ''],
      [QUOTED_EMPTY_CELL, QUOTED_EMPTY_CELL],
      [QUOTED_EMPTY_CELL, QUOTED_EMPTY_CELL]
    ]);
    const dupRes = DataValidator.runRule(dfDup, 'duplicate_rows', opts);
    assert.deepStrictEqual(dupRes.proposals.map(p => p.y), [4], 'Duplicate QUOTED_EMPTY_CELL row (row 4) is detected while blank rows (1, 2) are ignored');

    // currency_split treats QUOTED_EMPTY_CELL as empty/nullable without aborting column currency validation
    const dfCurr = new Dataframe([
      ['price'],
      ['$10.5'],
      [QUOTED_EMPTY_CELL],
      ['$20.00']
    ]);
    const currProposals = DataValidator.runRule(dfCurr, 'currency_split', opts).proposals;
    assert.strictEqual(currProposals.length, 2);
    DataValidator.applyProposals(dfCurr, 'currency_split', currProposals, currProposals);
    assert.strictEqual(dfCurr.width, 2);
    assert.strictEqual(dfCurr.get(0, 2), QUOTED_EMPTY_CELL, 'QUOTED_EMPTY_CELL preserved in currency column');

    // multi-step macro preserves QUOTED_EMPTY_CELL while cleaning headers, booleans, dates, and NULL literals
    const dfMacro = new Dataframe([
      ['User Name', 'ActiveFlag'],
      [QUOTED_EMPTY_CELL, 'yes'],
      ['NULL', 'no']
    ]);
    DataValidator.executeMacro(dfMacro, ['headers', 'clean_empty', 'null_literals', 'dates', 'numbers', 'booleans'], opts);
    assert.strictEqual(dfMacro.get(0, 0), 'user_name');
    assert.strictEqual(dfMacro.get(0, 1), QUOTED_EMPTY_CELL, 'multi-step macro must preserve QUOTED_EMPTY_CELL');
    assert.strictEqual(dfMacro.get(0, 2), '');
    assert.strictEqual(dfMacro.get(1, 1), 'true');

    // 2. When preserveQuotedEmpty is false (default):
    const dfCleanWhenDisabled = new Dataframe([
      ['col'],
      [QUOTED_EMPTY_CELL]
    ]);
    const disabledProposals = DataValidator.runRule(dfCleanWhenDisabled, 'clean_empty').proposals;
    assert.strictEqual(disabledProposals.length, 1, 'When preserveQuotedEmpty is false, clean_empty strips \\0 to ""');
    assert.strictEqual(disabledProposals[0].newValue, '');
  });

  test('Detached-array Undo safety: validator batch mutations undo cleanly even after interleaved sort() and transpose()', () => {
    // 1. Duplicate rows -> sort -> undo(sort) -> undo(dups)
    const initialDups = [
      ['id', 'name'],
      ['2', 'Bob'],
      ['1', 'Alice'],
      ['2', 'Bob'],
    ];
    const dfDups = new Dataframe(initialDups);
    const dupProps = DataValidator.runRule(dfDups, 'duplicate_rows').proposals;
    DataValidator.applyDeletionProposals(dfDups, dupProps, dupProps);
    assert.strictEqual(dfDups.height, 3);
    dfDups.sort(0, { ascending: true, hasHeader: true });
    dfDups.transpose();
    dfDups.undo(); // revert transpose (replaces _data)
    dfDups.undo(); // revert sort
    dfDups.undo(); // revert duplicate row removal (must mutate live _data!)
    assert.deepStrictEqual(dfDups.data, initialDups, 'Duplicate-row undo must restore live _data after transpose/sort');

    // 2. applyCurrencySplitProposals -> transpose -> undo -> undo
    const initialCurr = [
      ['item', 'price'],
      ['A', '$10'],
      ['B', '€20'],
    ];
    const dfCurr = new Dataframe(initialCurr);
    const currProps = DataValidator.runRule(dfCurr, 'currency_split').proposals;
    DataValidator.applyCurrencySplitProposals(dfCurr, currProps, currProps);
    assert.strictEqual(dfCurr.width, 3);
    dfCurr.transpose();
    dfCurr.undo();
    dfCurr.undo();
    assert.deepStrictEqual(dfCurr.data, initialCurr, 'Currency proposals undo must restore live _data after transpose');
  });

  test('ValidationOptions override commaReplacement and preserveQuotedEmpty without mutating module state', () => {
    const df = new Dataframe([['a, b', QUOTED_EMPTY_CELL]]);
    const commaProps = DataValidator.runRule(df, 'text_commas', { commaReplacement: '|' }).proposals;
    assert.strictEqual(commaProps[0].newValue, 'a | b');
    // Default commaReplacement ('-') remains untouched
    const defaultProps = DataValidator.runRule(df, 'text_commas').proposals;
    assert.strictEqual(defaultProps[0].newValue, 'a - b');

    const preservedEmpty = DataValidator.runRule(df, 'clean_empty', { preserveQuotedEmpty: true }).proposals;
    assert.strictEqual(preservedEmpty.length, 0);
  });

  test('DEFAULT_MACROS keeps only clean_import without duplicate_rows and includes empty_rows_cols', () => {
    const ids = DEFAULT_MACROS.map(m => m.id);
    assert.deepStrictEqual(ids, ['clean_import']);
    assert.strictEqual(DEFAULT_MACROS[0].steps.includes('duplicate_rows'), false);
    assert.strictEqual(DEFAULT_MACROS[0].steps.includes('empty_rows_cols'), true);
  });

  test('empty_rows_cols rule: detects/removes empty rows & columns, respects preserveQuotedEmpty, shifts coords, undoes atomically, and runs in clean_import macro', () => {
    const rule = VALIDATION_RULES.find(r => r.id === 'empty_rows_cols');
    assert.ok(rule, 'empty_rows_cols rule must be registered');
    assert.strictEqual(rule!.cmdId, 'validateEmptyRowsCols');
    assert.strictEqual(rule!.skipColumns, true);
    assert.strictEqual(rule!.key, 'T');
    assert.strictEqual(rule!.ctrl, true);
    assert.strictEqual(rule!.alt, true);

    // 1. Detect & apply empty cols and empty rows together, then undo/redo (even after transpose!)
    const initial = [
      ['name', '', 'age', '   '],
      ['', ' ', '', ''],
      ['Alice', '', '30', ''],
      ['', '', '', ''],
      ['Bob', '', '25', ''],
    ];
    const df = new Dataframe(initial);
    const props = DataValidator.runRule(df, 'empty_rows_cols').proposals;
    assert.deepStrictEqual(
      props.map(p => (p.isColDeletion ? `C${p.x}` : `R${p.y}`)),
      ['C1', 'C3', 'R1', 'R3']
    );

    DataValidator.applyProposals(df, 'empty_rows_cols', props, props);
    assert.deepStrictEqual(df.data, [
      ['name', 'age'],
      ['Alice', '30'],
      ['Bob', '25'],
    ]);

    // Interleaved transpose + undo verifies detached-array safety
    df.transpose();
    df.undo();
    df.undo();
    assert.deepStrictEqual(df.data, initial, 'Undo must restore original empty rows & columns exactly');
    df.redo();
    assert.deepStrictEqual(df.data, [
      ['name', 'age'],
      ['Alice', '30'],
      ['Bob', '25'],
    ]);

    // 2. Step-by-step single acceptance shifts remaining proposal indices accurately
    const dfStep = new Dataframe(initial);
    const stepProps = DataValidator.runRule(dfStep, 'empty_rows_cols').proposals;
    DataValidator.applyProposals(dfStep, 'empty_rows_cols', [stepProps[0]], stepProps); // remove col 1
    assert.strictEqual(stepProps[1].x, 2, 'Remaining empty col index shifts left by 1');
    DataValidator.applyProposals(dfStep, 'empty_rows_cols', [stepProps[2]], stepProps); // remove row 1
    assert.strictEqual(stepProps[3].y, 2, 'Remaining empty row index shifts up by 1');
    DataValidator.applyProposals(dfStep, 'empty_rows_cols', [stepProps[1], stepProps[3]], stepProps);
    assert.deepStrictEqual(dfStep.data, [
      ['name', 'age'],
      ['Alice', '30'],
      ['Bob', '25'],
    ]);

    // 3. All-empty table never deletes down to 0x0 (leaves 1x1)
    const dfAllEmpty = new Dataframe([['', ''], ['', '']]);
    const allEmptyProps = DataValidator.runRule(dfAllEmpty, 'empty_rows_cols').proposals;
    assert.deepStrictEqual(
      allEmptyProps.map(p => (p.isColDeletion ? `C${p.x}` : `R${p.y}`)),
      ['C1', 'R1']
    );
    DataValidator.applyProposals(dfAllEmpty, 'empty_rows_cols', allEmptyProps, allEmptyProps);
    assert.deepStrictEqual(dfAllEmpty.data, [['']]);

    // 4. preserveQuotedEmpty treats QUOTED_EMPTY_CELL as non-empty when enabled, empty when disabled
    const dfQuoted = new Dataframe([
      ['a', ''],
      [QUOTED_EMPTY_CELL, ''],
      ['', ''],
    ]);
    const propsPreserve = DataValidator.runRule(dfQuoted, 'empty_rows_cols', { preserveQuotedEmpty: true }).proposals;
    assert.deepStrictEqual(
      propsPreserve.map(p => (p.isColDeletion ? `C${p.x}` : `R${p.y}`)),
      ['C1', 'R2'],
      'Row containing QUOTED_EMPTY_CELL must not be flagged when preserveQuotedEmpty is true'
    );
    const propsNoPreserve = DataValidator.runRule(dfQuoted, 'empty_rows_cols', { preserveQuotedEmpty: false }).proposals;
    assert.deepStrictEqual(
      propsNoPreserve.map(p => (p.isColDeletion ? `C${p.x}` : `R${p.y}`)),
      ['C1', 'R1', 'R2']
    );

    // 5. clean_import macro cleans NULL/whitespace cells and then trims rows/cols that became empty
    const dfMacro = new Dataframe([
      ['name', 'unused'],
      ['  Alice  ', 'NULL'],
      ['N/A', '   '],
      ['Alice', 'null'],
    ]);
    DataValidator.executeMacro(dfMacro, DEFAULT_MACROS[0].steps);
    assert.deepStrictEqual(dfMacro.data, [
      ['name', 'unused'],
      ['Alice', ''],
      ['Alice', ''],
    ]);
    // If header is also empty in an unused column, clean_import trims that column too
    const dfMacroCol = new Dataframe([
      ['name', ''],
      ['  Alice  ', 'NULL'],
      ['N/A', '   '],
    ]);
    DataValidator.executeMacro(dfMacroCol, DEFAULT_MACROS[0].steps);
    assert.deepStrictEqual(dfMacroCol.data, [
      ['name'],
      ['Alice'],
    ]);
  });

  test('normalizeNumberString(): comprehensive international formats, Option B canonicalization, and strict syntax rejections', () => {
    const validCases: [string, string][] = [
      // Plain canonical numbers & whitespace trimming
      ['0', '0'],
      ['42', '42'],
      ['-42', '-42'],
      ['+42', '42'],
      ['3.14159', '3.14159'],
      ['-3.14', '-3.14'],
      ['12.50', '12.50'],
      ['  123.45  ', '123.45'],

      // Option B: consistent leading-zero canonicalization & leading '+' stripping (no domain exceptions)
      ['00', '0'],
      ['-00', '0'],
      ['+00', '0'],
      ['0042', '42'],
      ['-0042', '-42'],
      ['+0042', '42'],
      ['02138', '2138'],
      ['00501', '501'],
      ['024580073', '24580073'],
      ['00.5', '0.5'],
      ['00,5', '0.5'],
      ['0042.50', '42.50'],
      ['0042,50', '42.50'],
      ['+1,234.56', '1234.56'],
      ['+42,5', '42.5'],
      ['+41791234567', '41791234567'],

      // European 3-digit, high-precision, and leading-separator decimals
      ['0,125', '0.125'],
      ['0,005', '0.005'],
      ['-0,250', '-0.250'],
      ['0,000', '0.000'],
      ['-0,000', '0.000'],
      ['00,125', '0.125'],
      ['3,14159', '3.14159'],
      ['1234,567', '1234.567'],
      ['12,5', '12.5'],
      ['12,50', '12.50'],
      [',99', '0.99'],
      ['-,99', '-0.99'],
      ['+,99', '0.99'],
      ['.5', '0.5'],
      ['-.5', '-0.5'],
      ['+.5', '0.5'],

      // US / Indian / EU / Swiss / Space thousands separators
      ['1,000', '1000'],
      ['12,345', '12345'],
      ['999,999', '999999'],
      ['1,234,567', '1234567'],
      ['1,234,567.89', '1234567.89'],
      ['12,34,567', '1234567'],
      ['1,23,45,678', '12345678'],
      ['12,34,567.89', '1234567.89'],
      ['1,23,45,678.9', '12345678.9'],
      ['1,234,56', '1234.56'],
      ['1,234,567,89', '1234567.89'],
      ['1.234.567', '1234567'],
      ['1.000.000', '1000000'],
      ['1.234,56', '1234.56'],
      ['1.234.567,89', '1234567.89'],
      ['1.234,567', '1234.567'],
      ["1'234'567.89", '1234567.89'],
      ["1'234,567", '1234.567'],
      ['1’234,56', '1234.56'],
      ['1‘234.56', '1234.56'],
      ['1`234.50', '1234.50'],
      ['1 234 567', '1234567'],
      ['1 234 567,89', '1234567.89'],
      ['1 234,567', '1234.567'],
      ['1\u00A0234,50', '1234.50'],
      ['1\u202F234,50', '1234.50'],
      ['1\u2009234.50', '1234.50'],

      // Swiss & German dash cents (all valid forms)
      ['100.-', '100.00'],
      ['100,-', '100.00'],
      ['0.-', '0.00'],
      ['0,-', '0.00'],
      ['0042.-', '42.00'],
      ['-100.-', '-100.00'],
      ['(100.-)', '-100.00'],
      ["1'250.-", '1250.00'],
      ["1'250,-", '1250.00'],
      ['1 250.-', '1250.00'],
      ['1 250,-', '1250.00'],
      ['1,234.-', '1234.00'],
      ['12,34,567.-', '1234567.00'],
      ['1.234,-', '1234.00'],
      ['1.234.567,-', '1234567.00'],
      ['45.–', '45.00'],
      ['25.—', '25.00'],
      ['100,\u2212', '100.00'],

      // Signs, Unicode minus, accounting parens, trailing signs, negative zero normalization
      ['\u221242', '-42'],
      ['\u22121,234.56', '-1234.56'],
      ['\u221245,50', '-45.50'],
      ['\u22120', '0'],
      ['(1,234.56)', '-1234.56'],
      ['( 45,00 )', '-45.00'],
      ['-(100)', '-100'],
      ['- (100)', '-100'],
      ['+(100)', '100'],
      ["- 1'200,50", '-1200.50'],
      ['1,234.56-', '-1234.56'],
      ['100-', '-100'],
      ['100+', '100'],
      ['1 234-', '-1234'],
      ['-0', '0'],
      ['-0.00', '0.00'],
      ['(0)', '0'],
      ['(0,00)', '0.00'],
      ['-0.001', '-0.001'],
    ];

    for (const [input, expected] of validCases) {
      assert.strictEqual(normalizeNumberString(input), expected, `normalizeNumberString("${input}")`);
    }

    const rejectedCases: string[] = [
      // Empty / bare tokens
      '', '   ', 'abc', '-', '+', '.', ',', '()', '( )',
      // Invalid space / apostrophe grouping
      '+41 79 123 45 67', '06 12 34 56 78', '0 123', "0'123",
      '2026 03 04', '123 45', '1 2 3 4', "1'2'3'4",
      '1234 567', "1'234 567", '1  234', "1''234",
      '123.45 67', '1 234.5 6', '1 234.', '1 234,',
      '1 234.56.7', '1 234,56.7', '100 -',
      // Scientific, non-decimal, and JS special literals
      '84E02', '1e5', '1.5e-4', '2E+6', '1e308',
      '0x10', '0b10', '0o10', 'Infinity', '-Infinity', 'NaN',
      // Conflicting / double signs / nested parens
      '(-5)', '(+5)', '((5))', '(5-)', '(5+)',
      '-(-5)', '-((5))', '-(5-)', '--5', '++5', '+-5', '-+5', '-5-', '+5-',
      '(100) + (200)',
      // Malformed dots, commas, and Swiss dashes
      '42.', '123,', '1.23.45.6', '1.2.3', '1,23,45',
      '1,23.45', '1.23,45', '1,234.56.7', '1.234,56,7',
      '0.000.000', '0,000,000', '0,123.45', '0.123,45',
      '.-', ',-', '100.--', '12.34.-', '12,34,-',
      '1,234,-', '1.234.-', '0,123.-', '0.123,-',
    ];

    for (const input of rejectedCases) {
      assert.strictEqual(normalizeNumberString(input), null, `normalizeNumberString("${input}") must return null`);
    }

    // Unicode minus support in extractCurrency()
    const unicodeCurrencyCases: [string, string, string][] = [
      ['\u2212$1,234.56', 'USD', '-1234.56'],
      ['\u221245,50 €', 'EUR', '-45.50'],
      ['1,234.56\u2212 USD', 'USD', '-1234.56'],
      ['\u2212(CHF 100)', 'CHF', '-100.00'],
    ];
    for (const [input, expectedIso, expectedNum] of unicodeCurrencyCases) {
      const { iso3, remaining } = extractCurrency(input);
      assert.strictEqual(iso3, expectedIso, `extractCurrency ISO3 for "${input}"`);
      assert.strictEqual(parseCurrencyNumber(remaining), expectedNum, `parseCurrencyNumber for "${input}"`);
    }

    // 1-to-1 consistency between normalizeNumberString() and numbers (formatNumberCell)
    const dfCells = new Dataframe([[
      '0042', '+42', '+41791234567', '0,125', '\u22121 234,56', '-0',
      '42', ' 42 ', '+41 79 123 45 67', '84E02',
    ]]);
    const props = DataValidator.runRule(dfCells, 'numbers').proposals;
    assert.deepStrictEqual(
      props.map(p => [p.x, p.oldValue, p.newValue]),
      [
        [0, '0042', '42'],
        [1, '+42', '42'],
        [2, '+41791234567', '41791234567'],
        [3, '0,125', '0.125'],
        [4, '\u22121 234,56', '-1234.56'],
        [5, '-0', '0'],
        [7, ' 42 ', '42'],
      ]
    );

    // Overflow guard on roundNumericString()
    assert.strictEqual(roundNumericString('1e308', 2), '1e308');
    assert.strictEqual(roundNumericString('-1e308', 2), '-1e308');
  });

  test('Format Currency (No Split): normalizes currency amounts inline without inserting a column and supports undo/redo', () => {
    const initial = [
      ['item', 'amount'],
      ['a', '€1.234,56'],
      ['b', '($3,200.50)'],
      ['c', "CHF 4'500.-"],
      ['d', '1 250,75'],
      ['e', '980.50 GBP'],
      ['f', '950.00'],
      ['g', QUOTED_EMPTY_CELL],
      ['h', 'N/A'],
    ];
    const df = new Dataframe(initial.map(r => [...r]), { hasHeader: true });

    const { proposals } = DataValidator.runRule(df, 'currency_inline', { preserveQuotedEmpty: true });
    assert.deepStrictEqual(
      proposals.map(p => [p.x, p.y, p.oldValue, p.newValue, p.iso3]),
      [
        [1, 1, '€1.234,56', '1234.56 EUR', undefined],
        [1, 2, '($3,200.50)', '-3200.50 USD', undefined],
        [1, 3, "CHF 4'500.-", '4500.00 CHF', undefined],
        [1, 4, '1 250,75', '1250.75', undefined],
      ]
    );

    DataValidator.applyProposals(df, 'currency_inline', proposals, proposals);
    assert.strictEqual(df.width, 2, 'Must not insert a companion currency column');
    assert.deepStrictEqual(df.data, [
      ['item', 'amount'],
      ['a', '1234.56 EUR'],
      ['b', '-3200.50 USD'],
      ['c', '4500.00 CHF'],
      ['d', '1250.75'],
      ['e', '980.50 GBP'],
      ['f', '950.00'],
      ['g', QUOTED_EMPTY_CELL],
      ['h', 'N/A'],
    ]);

    // Idempotency: second run proposes nothing
    assert.strictEqual(
      DataValidator.runRule(df, 'currency_inline', { preserveQuotedEmpty: true }).proposals.length,
      0,
      'Second run of currency_inline must be idempotent'
    );

    // Composability: running Format & Split Currency afterward still extracts ISO codes cleanly
    const splitProps = DataValidator.runRule(df, 'currency_split', { preserveQuotedEmpty: true }).proposals;
    assert.deepStrictEqual(
      splitProps.map(p => [p.y, p.newValue, p.iso3]),
      [
        [1, '1234.56', 'EUR'],
        [2, '-3200.50', 'USD'],
        [3, '4500.00', 'CHF'],
        [5, '980.50', 'GBP'],
      ]
    );

    // Atomic undo/redo
    df.undo();
    assert.deepStrictEqual(df.data, initial);
    df.redo();
    assert.strictEqual(df.get(1, 1), '1234.56 EUR');
    assert.strictEqual(df.width, 2);

    // Works inside executeMacro
    const dfMacro = new Dataframe(initial.map(r => [...r]), { hasHeader: true });
    const macroRes = DataValidator.executeMacro(dfMacro, ['currency_inline'], { preserveQuotedEmpty: true });
    assert.strictEqual(macroRes.totalChanges, 4);
    assert.strictEqual(dfMacro.width, 2);
    assert.strictEqual(dfMacro.get(1, 1), '1234.56 EUR');
  });

  test('3rd-decimal precision-loss detection and atomic macro abort/confirm flow', () => {
    assert.strictEqual(hasExcessDecimals('12'), false);
    assert.strictEqual(hasExcessDecimals('12.3'), false);
    assert.strictEqual(hasExcessDecimals('12.34'), false);
    assert.strictEqual(hasExcessDecimals('12.345'), true);
    assert.strictEqual(hasExcessDecimals('12.340'), true);
    assert.strictEqual(hasExcessDecimals('-0.0001'), true);

    const df = new Dataframe([
      ['item', 'amount'],
      ['a', '€1.234,567'],
      ['b', '$0.125'],
      ['c', 'CHF 12.340'],
      ['d', '€1.234,56'],
      ['e', '$50'],
      ['f', '12.5'],
    ], { hasHeader: true });

    const splitProps = DataValidator.runRule(df, 'currency_split').proposals;
    const splitLoss = summarizePrecisionLoss(splitProps);
    assert.strictEqual(splitLoss.count, 3);
    assert.deepStrictEqual(splitLoss.sample, { oldValue: '€1.234,567', newValue: '1234.57' });
    assert.deepStrictEqual(
      splitProps.map(p => [p.y, Boolean(p.hasPrecisionLoss)]),
      [[1, true], [2, true], [3, true], [4, false], [5, false], [6, false]]
    );

    const inlineProps = DataValidator.runRule(df, 'currency_inline').proposals;
    const inlineLoss = summarizePrecisionLoss(inlineProps);
    assert.strictEqual(inlineLoss.count, 3);
    assert.deepStrictEqual(inlineLoss.sample, { oldValue: '€1.234,567', newValue: '1234.57 EUR' });
    assert.deepStrictEqual(
      inlineProps.map(p => [p.y, Boolean(p.hasPrecisionLoss)]),
      [[1, true], [2, true], [3, true], [4, false], [5, false], [6, false]]
    );

    // Macro abortOnPrecisionLoss rolls back preceding steps cleanly (including undoStack and isSaved)
    const initialMacro = [
      ['label', 'price'],
      ['  hello   world  ', '  $0.125  '],
      ['  ok  ', '€10,50'],
    ];
    const dfMacro = new Dataframe(initialMacro.map(r => [...r]), { hasHeader: true });
    dfMacro.isSaved = true;

    const aborted = DataValidator.executeMacro(dfMacro, ['trim_whitespace', 'currency_inline', 'currency_split'], {
      abortOnPrecisionLoss: true,
    });
    assert.strictEqual(aborted.totalChanges, 0);
    assert.strictEqual(aborted.stepsApplied, 0);
    assert.ok(aborted.precisionLoss, 'Should report precisionLoss on abort');
    assert.strictEqual(aborted.precisionLoss!.count, 1);
    assert.deepStrictEqual(aborted.precisionLoss!.sample, { oldValue: '$0.125', newValue: '0.13 USD' });
    assert.deepStrictEqual(dfMacro.data, initialMacro, 'Preceding trim_whitespace step must be rolled back');
    assert.strictEqual(dfMacro.undoStack.length, 0, 'Aborted macro must not push undo entries');
    assert.strictEqual(dfMacro.isSaved, true, 'Aborted macro must preserve saved state');

    // Confirmed macro runs all steps atomically without further prompts
    const confirmed = DataValidator.executeMacro(dfMacro, ['trim_whitespace', 'currency_inline', 'currency_split']);
    assert.ok(confirmed.totalChanges > 0);
    assert.strictEqual(confirmed.precisionLoss, undefined);
    assert.strictEqual(dfMacro.get(0, 1), 'hello world');
    assert.strictEqual(dfMacro.get(1, 1), '0.13');
    assert.strictEqual(dfMacro.get(2, 1), 'USD');
    assert.strictEqual(dfMacro.undoStack.length, 1);
    dfMacro.undo();
    assert.deepStrictEqual(dfMacro.data, initialMacro);
  });

  test('Format Integers rule and column-scoped validation (options.cols)', () => {
    const dfInt = new Dataframe([
      ['val'],
      ['1,234.56'],
      ['1 250,75'],
      ['(450,50)'],
      ["1'200.-"],
      ['-0.4'],
      ['45 000'],
      ['9007199254740993'],
      ['€1.234,56'],
      [QUOTED_EMPTY_CELL],
      ['84E02'],
    ], { hasHeader: true });

    const intProps = DataValidator.runRule(dfInt, 'integers', { preserveQuotedEmpty: true }).proposals;
    assert.deepStrictEqual(
      intProps.map(p => [p.y, p.oldValue, p.newValue]),
      [
        [1, '1,234.56', '1235'],
        [2, '1 250,75', '1251'],
        [3, '(450,50)', '-451'],
        [4, "1'200.-", '1200'],
        [5, '-0.4', '0'],
        [6, '45 000', '45000'],
      ]
    );
    DataValidator.applyProposals(dfInt, 'integers', intProps, intProps);
    assert.strictEqual(dfInt.get(0, 7), '9007199254740993', '64-bit integer must stay verbatim');
    assert.strictEqual(dfInt.get(0, 8), '€1.234,56', 'Currency string untouched by integers rule');
    assert.strictEqual(dfInt.get(0, 9), QUOTED_EMPTY_CELL, 'QUOTED_EMPTY_CELL preserved');
    assert.strictEqual(DataValidator.runRule(dfInt, 'integers', { preserveQuotedEmpty: true }).proposals.length, 0);

    // Column-scoped validation: French dates in col 0 coexist with US dates in col 1
    const dfScoped = new Dataframe([
      ['fr_date', 'us_date', 'amount', 'flag', 'text'],
      ['19/03/2026', '03/25/2026', '€1.234,567', 'Yes', '  Hello  '],
      ['04/05/2026', '05/06/2026', '1 250,75', 'NO', '  World  '],
    ], { hasHeader: true });

    // Whole-sheet dates hits coexistence, but scoping to col 0 resolves French dates cleanly
    assert.strictEqual(DataValidator.runRule(dfScoped, 'dates').reason, 'coexistence');
    const frRes = DataValidator.runRule(dfScoped, 'dates', { cols: [0] });
    assert.strictEqual(frRes.reason, undefined);
    assert.deepStrictEqual(frRes.proposals.map(p => [p.x, p.y, p.newValue]), [
      [0, 1, '2026-03-19'],
      [0, 2, '2026-05-04'],
    ]);

    // Scoping to col 1 resolves US dates cleanly
    const usRes = DataValidator.runRule(dfScoped, 'dates', { cols: [1] });
    assert.strictEqual(usRes.reason, undefined);
    assert.deepStrictEqual(usRes.proposals.map(p => [p.x, p.y, p.newValue]), [
      [1, 1, '2026-03-25'],
      [1, 2, '2026-05-06'],
    ]);

    // Scoping currency_inline to col 2 flags 3rd-decimal precision loss and ignores other columns
    const curProps = DataValidator.runRule(dfScoped, 'currency_inline', { cols: [2] }).proposals;
    assert.deepStrictEqual(curProps.map(p => [p.x, p.y, p.newValue, Boolean(p.hasPrecisionLoss)]), [
      [2, 1, '1234.57 EUR', true],
      [2, 2, '1250.75', false],
    ]);

    // Scoping booleans, uppercase, lowercase, trim_whitespace to their target columns
    assert.deepStrictEqual(
      DataValidator.runRule(dfScoped, 'booleans', { cols: [3] }).proposals.map(p => [p.x, p.y, p.newValue]),
      [[3, 1, 'true'], [3, 2, 'false']]
    );
    assert.deepStrictEqual(
      DataValidator.runRule(dfScoped, 'trim_whitespace', { cols: [4] }).proposals.map(p => [p.x, p.y, p.newValue]),
      [[4, 1, 'Hello'], [4, 2, 'World']]
    );
    assert.deepStrictEqual(
      DataValidator.runRule(dfScoped, 'uppercase', { cols: [4] }).proposals.map(p => [p.x, p.y, p.newValue]),
      [[4, 1, '  HELLO  '], [4, 2, '  WORLD  ']]
    );
    assert.deepStrictEqual(
      DataValidator.runRule(dfScoped, 'lowercase', { cols: [4] }).proposals.map(p => [p.x, p.y, p.newValue]),
      [[4, 1, '  hello  '], [4, 2, '  world  ']]
    );
  });

  test('Boolean target format setting dynamically updates rule label/description and converts across formats', () => {
    assert.ok(BOOLEAN_FORMATS.includes('true/false'));
    assert.ok(BOOLEAN_FORMATS.includes('1/0'));
    assert.ok(BOOLEAN_FORMATS.includes('✓/✕'));
    assert.ok(BOOLEAN_FORMATS.includes('✅/❌'));
    assert.strictEqual((BOOLEAN_FORMATS as readonly string[]).includes('✓/🗙'), false);

    const boolRule = VALIDATION_RULES.find(r => r.id === 'booleans')!;
    const df = new Dataframe([
      ['flag', 'id'],
      ['Yes', '1'],
      ['No', '2'],
      ['true', '3'],
      ['0', '4'],
    ], { hasHeader: true });

    // ValidationOptions.booleanFormat overrides target without mutating module state
    const symProps = DataValidator.runRule(df, 'booleans', { booleanFormat: '✓/✕' }).proposals;
    assert.deepStrictEqual(
      symProps.map(p => [p.x, p.y, p.newValue]),
      [[0, 1, '✓'], [0, 2, '✕'], [0, 3, '✓'], [0, 4, '✕']]
    );
    assert.strictEqual(boolRule.label, 'Format Booleans (true/false)');

    // Round-trip from ✓/✕ to ✅/❌, 1/0, and Yes/No
    DataValidator.applyProposals(df, 'booleans', symProps, symProps);
    assert.strictEqual(DataValidator.runRule(df, 'booleans', { booleanFormat: '✓/✕' }).proposals.length, 0);

    const emojiProps = DataValidator.runRule(df, 'booleans', { booleanFormat: '✅/❌' }).proposals;
    assert.deepStrictEqual(
      emojiProps.map(p => [p.x, p.y, p.newValue]),
      [[0, 1, '✅'], [0, 2, '❌'], [0, 3, '✅'], [0, 4, '❌']]
    );
    DataValidator.applyProposals(df, 'booleans', emojiProps, emojiProps);
    assert.strictEqual(DataValidator.runRule(df, 'booleans', { booleanFormat: '✅/❌' }).proposals.length, 0);

    assert.strictEqual(formatRuleLabel(boolRule, { booleanFormat: '1/0' }), 'Format Booleans (1/0)');
    assert.ok(formatRuleDescription(boolRule, { booleanFormat: '1/0' }).endsWith('to 1/0'));
    const binProps = DataValidator.runRule(df, 'booleans', { booleanFormat: '1/0' }).proposals;
    assert.deepStrictEqual(
      binProps.map(p => [p.x, p.y, p.newValue]),
      [[0, 1, '1'], [0, 2, '0'], [0, 3, '1'], [0, 4, '0']]
    );

    assert.strictEqual(formatRuleLabel(boolRule, { booleanFormat: 'Yes/No' }), 'Format Booleans (Yes/No)');
    const ynProps = DataValidator.runRule(df, 'booleans', { booleanFormat: 'Yes/No' }).proposals;
    assert.deepStrictEqual(
      ynProps.map(p => [p.x, p.y, p.newValue]),
      [[0, 1, 'Yes'], [0, 2, 'No'], [0, 3, 'Yes'], [0, 4, 'No']]
    );
    assert.strictEqual(boolRule.label, 'Format Booleans (true/false)');
  });

  test('comment_rows_hash and comment_rows_slash remove only matching first-cell comment rows with preview, macro, and undo support', () => {
    const initial = [
      ['name', 'url'],
      ['# metadata', 'x'],
      ['   // note', 'y'],
      ['alice', 'https://example.com/#frag'],
      ['bob', '#N/A'],
      ['https://example.com', 'z'],
      ['#N/A', 'missing'],
    ];
    const df = new Dataframe(initial.map(r => [...r]), { hasHeader: true });

    const hashRule = VALIDATION_RULES.find(r => r.id === 'comment_rows_hash');
    const slashRule = VALIDATION_RULES.find(r => r.id === 'comment_rows_slash');
    assert.strictEqual(hashRule?.skipColumns, true);
    assert.strictEqual(slashRule?.skipColumns, true);
    const commandCatalog = buildCommandCatalog();
    assert.ok(commandCatalog.validateCommentRowsHash, 'Hash rule must appear in Command Palette');
    assert.ok(commandCatalog.validateCommentRowsSlash, 'Slash rule must appear in Command Palette');

    const hashProps = DataValidator.runRule(df, 'comment_rows_hash').proposals;
    assert.deepStrictEqual(hashProps.map(p => [p.y, p.isRowDeletion, p.deleteLabel]), [
      [1, true, 'comment row (#)'],
      [6, true, 'comment row (#)'],
    ]);
    const slashProps = DataValidator.runRule(df, 'comment_rows_slash').proposals;
    assert.deepStrictEqual(slashProps.map(p => [p.y, p.isRowDeletion, p.deleteLabel]), [
      [2, true, 'comment row (//)'],
    ]);

    const macroResult = DataValidator.executeMacro(df, ['comment_rows_hash', 'comment_rows_slash']);
    assert.strictEqual(macroResult.totalChanges, 3);
    assert.deepStrictEqual(df.data, [
      ['name', 'url'],
      ['alice', 'https://example.com/#frag'],
      ['bob', '#N/A'],
      ['https://example.com', 'z'],
    ]);
    df.undo();
    assert.deepStrictEqual(df.data, initial, 'Undo must restore removed comment rows');
  });

  return { passed, failed };
}

if (process.argv[1]?.includes('DataValidator.test')) {
  const res = runDataValidatorTests();
  process.exit(res.failed > 0 ? 1 : 0);
}
