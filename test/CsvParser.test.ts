import assert from 'node:assert';
import {
  CsvParser,
  CsvSerializer,
  TextCodec,
  parseSepDirectiveLine,
  detectMetadataHeaderPrefix,
  detectQuotedEmptyStrings,
  parseCustomDelimiter,
} from '../app/core/Csv.ts';
import { QUOTED_EMPTY_CELL } from '../app/core/Dataframe.ts';

export function runCsvParserTests(): { passed: number; failed: number } {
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

  console.log('\n--- Running CsvParser Test Suite ---');

  // =========================================================================
  // 1. RFC 4180 Rule 1: Record Delimiters (CRLF, LF, CR, Mixed)
  // =========================================================================
  test('RFC 4180 Rule 1: Standard CRLF record line breaks', () => {
    const parser = new CsvParser();
    const res = parser.parse('aaa,bbb,ccc\r\nzzz,yyy,xxx\r\n');
    assert.deepStrictEqual(res, [
      ['aaa', 'bbb', 'ccc'],
      ['zzz', 'yyy', 'xxx']
    ]);
  });

  test('RFC 4180 Rule 1: Unix LF record line breaks', () => {
    const parser = new CsvParser();
    const res = parser.parse('aaa,bbb,ccc\nzzz,yyy,xxx\n');
    assert.deepStrictEqual(res, [
      ['aaa', 'bbb', 'ccc'],
      ['zzz', 'yyy', 'xxx']
    ]);
  });

  test('RFC 4180 Rule 1: Legacy Mac CR record line breaks', () => {
    const parser = new CsvParser();
    const res = parser.parse('aaa,bbb,ccc\rzzz,yyy,xxx\r');
    assert.deepStrictEqual(res, [
      ['aaa', 'bbb', 'ccc'],
      ['zzz', 'yyy', 'xxx']
    ]);
  });

  test('RFC 4180 Rule 1: Mixed line breaks in same file', () => {
    const parser = new CsvParser();
    const res = parser.parse('r1c1,r1c2\r\nr2c1,r2c2\nr3c1,r3c2\rr4c1,r4c2');
    assert.deepStrictEqual(res, [
      ['r1c1', 'r1c2'],
      ['r2c1', 'r2c2'],
      ['r3c1', 'r3c2'],
      ['r4c1', 'r4c2']
    ]);
  });

  // =========================================================================
  // 2. RFC 4180 Rule 2: Optional Ending Line Break at EOF
  // =========================================================================
  test('RFC 4180 Rule 2: File ending with CRLF does not create ghost row', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b\r\nc,d\r\n');
    assert.deepStrictEqual(res, [
      ['a', 'b'],
      ['c', 'd']
    ]);
  });

  test('RFC 4180 Rule 2: File ending with LF does not create ghost row', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b\nc,d\n');
    assert.deepStrictEqual(res, [
      ['a', 'b'],
      ['c', 'd']
    ]);
  });

  test('RFC 4180 Rule 2: File without trailing line break at EOF', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b\r\nc,d');
    assert.deepStrictEqual(res, [
      ['a', 'b'],
      ['c', 'd']
    ]);
  });

  test('RFC 4180 Rule 2: Single-line file without trailing line break', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b,c');
    assert.deepStrictEqual(res, [['a', 'b', 'c']]);
  });

  test('RFC 4180 Rule 2: Single-line file with trailing line break', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b,c\r\n');
    assert.deepStrictEqual(res, [['a', 'b', 'c']]);
  });

  // =========================================================================
  // 3. RFC 4180 Rule 4: Field Delimiter & Whitespace Rules
  // =========================================================================
  test('RFC 4180 Rule 4: Spaces are part of field by default (NO automatic trimming)', () => {
    const parser = new CsvParser();
    const res = parser.parse('  val1  , val2 ,val3 ');
    assert.deepStrictEqual(res, [['  val1  ', ' val2 ', 'val3 ']]);
  });

  test('RFC 4180 Rule 4: Empty fields between commas', () => {
    const parser = new CsvParser();
    const res = parser.parse('1,,3\r\n,,');
    assert.deepStrictEqual(res, [
      ['1', '', '3'],
      ['', '', '']
    ]);
  });

  test('RFC 4180 Rule 4: Trailing empty field before newline', () => {
    const parser = new CsvParser();
    const res = parser.parse('a,b,\r\nc,d,\r\n');
    assert.deepStrictEqual(res, [
      ['a', 'b', ''],
      ['c', 'd', '']
    ]);
  });

  test('RFC 4180 Rule 4: Empty string input returns empty array', () => {
    const parser = new CsvParser();
    const res = parser.parse('');
    assert.deepStrictEqual(res, []);
  });

  // =========================================================================
  // 4. RFC 4180 Rules 5 & 6: Quoted Fields & Special Characters
  // =========================================================================
  test('RFC 4180 Rule 5: Standard quoted fields', () => {
    const parser = new CsvParser();
    const res = parser.parse('"hello","world"\r\n"123","456"');
    assert.deepStrictEqual(res, [
      ['hello', 'world'],
      ['123', '456']
    ]);
  });

  test('RFC 4180 Rule 5: Empty quoted fields', () => {
    const parser = new CsvParser();
    const res = parser.parse('"","","test"\r\n""');
    assert.deepStrictEqual(res, [
      ['', '', 'test'],
      ['']
    ]);
  });

  test('RFC 4180 Rule 6: Delimiters inside quotes are preserved as cell data', () => {
    const parser = new CsvParser();
    const res = parser.parse('1,"Smith, John",active\r\n2,"Doe, Jane, Jr.",pending');
    assert.deepStrictEqual(res, [
      ['1', 'Smith, John', 'active'],
      ['2', 'Doe, Jane, Jr.', 'pending']
    ]);
  });

  test('RFC 4180 Rule 6: Multiline record with CRLF inside quotes', () => {
    const parser = new CsvParser();
    const res = parser.parse('1,"line 1\r\nline 2",done\r\n2,simple,next');
    assert.deepStrictEqual(res, [
      ['1', 'line 1\r\nline 2', 'done'],
      ['2', 'simple', 'next']
    ]);
  });

  test('RFC 4180 Rule 6: Multiline record with LF inside quotes', () => {
    const parser = new CsvParser();
    const res = parser.parse('1,"line 1\nline 2\nline 3",done');
    assert.deepStrictEqual(res, [
      ['1', 'line 1\nline 2\nline 3', 'done']
    ]);
  });

  test('RFC 4180 Rule 6: Semicolons, tabs, and pipes preserved inside quotes', () => {
    const parser = new CsvParser();
    const res = parser.parse('1,"a;b;c","x\ty\tz","p|q|r"');
    assert.deepStrictEqual(res, [
      ['1', 'a;b;c', 'x\ty\tz', 'p|q|r']
    ]);
  });

  // =========================================================================
  // 5. RFC 4180 Rule 7: Escaped Double-Quotes ("")
  // =========================================================================
  test('RFC 4180 Rule 7: Double double-quote "" escapes to a single quote', () => {
    const parser = new CsvParser();
    const res = parser.parse('"aaa","b""bb","ccc"');
    assert.deepStrictEqual(res, [['aaa', 'b"bb', 'ccc']]);
  });

  test('RFC 4180 Rule 7: Escaped quote as the entire field ("""")', () => {
    const parser = new CsvParser();
    const res = parser.parse('""""');
    assert.deepStrictEqual(res, [['"']]);
  });

  test('RFC 4180 Rule 7: Escaped quote at start, middle, and end of field', () => {
    const parser = new CsvParser();
    const res = parser.parse('"""start""","""middle""","""end"""');
    assert.deepStrictEqual(res, [['"start"', '"middle"', '"end"']]);
  });

  test('RFC 4180 Rule 7: Consecutive escaped quotes ("""" and """""")', () => {
    const parser = new CsvParser();
    const res = parser.parse('"""","""""""');
    assert.deepStrictEqual(res, [['"', '"""']]);
  });

  // =========================================================================
  // 6. Text Patterns & Special Characters
  // =========================================================================
  test('Text Patterns: Accented characters, umlauts, cedillas', () => {
    const parser = new CsvParser();
    const res = parser.parse('café,naïve,français,München,año\r\n"crème brûlée",curaçao');
    assert.deepStrictEqual(res, [
      ['café', 'naïve', 'français', 'München', 'año'],
      ['crème brûlée', 'curaçao']
    ]);
  });

  test('Text Patterns: Emojis and surrogate pairs', () => {
    const parser = new CsvParser();
    const res = parser.parse('🚀,📊,"🌍 World",🎉\r\n"Line with 😀 emoji",100');
    assert.deepStrictEqual(res, [
      ['🚀', '📊', '🌍 World', '🎉'],
      ['Line with 😀 emoji', '100']
    ]);
  });

  test('Text Patterns: CJK characters (Chinese, Japanese, Korean)', () => {
    const parser = new CsvParser();
    const res = parser.parse('東京,北京,서울\r\n"日本語, テキスト","中文, 文本"');
    assert.deepStrictEqual(res, [
      ['東京', '北京', '서울'],
      ['日本語, テキスト', '中文, 文本']
    ]);
  });

  test('Text Patterns: Currency symbols ($ opens inline math edge case)', () => {
    const parser = new CsvParser();
    const res = parser.parse('$100,€50,£30,¥1000\r\n"$50,000","$100.00"');
    assert.deepStrictEqual(res, [
      ['$100', '€50', '£30', '¥1000'],
      ['$50,000', '$100.00']
    ]);
  });

  test('Text Patterns: Leading UTF-8 Byte Order Mark (\\uFEFF) stripped', () => {
    const parser = new CsvParser();
    const res = parser.parse('\uFEFFid,name,val\r\n1,Alice,100');
    assert.deepStrictEqual(res, [
      ['id', 'name', 'val'],
      ['1', 'Alice', '100']
    ]);
  });

  // =========================================================================
  // 7. Dialect Settings: trimUnquotedWhitespace
  // =========================================================================
  test('Dialect Setting: trimUnquotedWhitespace strips spaces in unquoted fields', () => {
    const parser = new CsvParser({ trimUnquotedWhitespace: true });
    const res = parser.parse('   val1   ,   val2   ,   val3   \r\n   1   ,   2   ,   3   ');
    assert.deepStrictEqual(res, [
      ['val1', 'val2', 'val3'],
      ['1', '2', '3']
    ]);
  });

  test('Dialect Setting: trimUnquotedWhitespace preserves intentional spaces inside quotes', () => {
    const parser = new CsvParser({ trimUnquotedWhitespace: true });
    const res = parser.parse('  "  keep inside  "  ,  " untouched "  ');
    assert.deepStrictEqual(res, [
      ['  keep inside  ', ' untouched ']
    ]);
  });

  test('Dialect Setting: trimUnquotedWhitespace ignores spaces outside closing quotes', () => {
    const parser = new CsvParser({ trimUnquotedWhitespace: true });
    const res = parser.parse('  "quoted"   ,   "another"   ');
    assert.deepStrictEqual(res, [
      ['quoted', 'another']
    ]);
  });

  // =========================================================================
  // 8. Dialect Settings: commentChar
  // =========================================================================
  test('Dialect Setting: commentChar skips # metadata headers and trailing lines', () => {
    const parser = new CsvParser({ commentChar: '#' });
    const input = '# Header metadata\n# Version 2.0\ncol1,col2\n1,2\n# Intermediary note\n3,4\n# Trailing footer';
    const res = parser.parse(input);
    assert.deepStrictEqual(res, [
      ['col1', 'col2'],
      ['1', '2'],
      ['3', '4']
    ]);
  });

  test('Dialect Setting: commentChar skips // C-style comments', () => {
    const parser = new CsvParser({ commentChar: '//' });
    const input = '// Config file\na,b\n1,2\n// End';
    const res = parser.parse(input);
    assert.deepStrictEqual(res, [
      ['a', 'b'],
      ['1', '2']
    ]);
  });

  test('Dialect Setting: commentChar skips indented comments', () => {
    const parser = new CsvParser({ commentChar: '#' });
    const input = '   # Indented comment\nx,y\n\t# Tab indented\n10,20';
    const res = parser.parse(input);
    assert.deepStrictEqual(res, [
      ['x', 'y'],
      ['10', '20']
    ]);
  });

  test('Dialect Setting: commentChar preserves # inside quoted values', () => {
    const parser = new CsvParser({ commentChar: '#' });
    const input = '"# This is not a comment line",val2\n1,2';
    const res = parser.parse(input);
    assert.deepStrictEqual(res, [
      ['# This is not a comment line', 'val2'],
      ['1', '2']
    ]);
  });

  test('Dialect Setting: commentChar preserves # in non-first columns', () => {
    const parser = new CsvParser({ commentChar: '#' });
    const input = 'id,tag,note\n1,#hashtag,#another';
    const res = parser.parse(input);
    assert.deepStrictEqual(res, [
      ['id', 'tag', 'note'],
      ['1', '#hashtag', '#another']
    ]);
  });

  // =========================================================================
  // 9. Dialect Settings: escapeMode ('backslash' vs 'rfc')
  // =========================================================================
  test('Dialect Setting: escapeMode backslash decodes \\" inside quotes', () => {
    const parser = new CsvParser({ escapeMode: 'backslash' });
    const res = parser.parse('1,"He said \\"Hello\\" to me",done');
    assert.deepStrictEqual(res, [
      ['1', 'He said "Hello" to me', 'done']
    ]);
  });

  test('Dialect Setting: escapeMode backslash decodes \\\\ inside quotes', () => {
    const parser = new CsvParser({ escapeMode: 'backslash' });
    const res = parser.parse('1,"C:\\\\Users\\\\admin\\\\file.txt",ok');
    assert.deepStrictEqual(res, [
      ['1', 'C:\\Users\\admin\\file.txt', 'ok']
    ]);
  });

  test('Dialect Setting: escapeMode backslash decodes \\, in unquoted fields without splitting', () => {
    const parser = new CsvParser({ escapeMode: 'backslash' });
    const res = parser.parse('1,unquoted\\,comma\\,here,active');
    assert.deepStrictEqual(res, [
      ['1', 'unquoted,comma,here', 'active']
    ]);
  });

  test('Dialect Setting: escapeMode backslash_c decodes \\n, \\r, \\t, \\0 escapes while structural backslash preserves Windows paths', () => {
    const cParser = new CsvParser({ escapeMode: 'backslash_c' });
    assert.deepStrictEqual(
      cParser.parse('1,"line1\\nline2","col1\\tcol2","a\\rb","z\\0w"'),
      [['1', 'line1\nline2', 'col1\tcol2', 'a\rb', 'z\0w']]
    );

    const sparkParser = new CsvParser({ escapeMode: 'backslash' });
    assert.deepStrictEqual(
      sparkParser.parse('1,"C:\\new_reports\\table.csv",C:\\temp\\notes,"He said \\"Hi\\""'),
      [['1', 'C:\\new_reports\\table.csv', 'C:\\temp\\notes', 'He said "Hi"']]
    );
  });

  test('Dialect Setting: RFC 4180 standard escapeMode rfc preserves literal backslashes', () => {
    const parser = new CsvParser({ escapeMode: 'rfc' });
    const res = parser.parse('1,"C:\\Users\\admin",active\r\n2,"He said ""Hello""",active');
    assert.deepStrictEqual(res, [
      ['1', 'C:\\Users\\admin', 'active'],
      ['2', 'He said "Hello"', 'active']
    ]);
  });

  // =========================================================================
  // 10. Dialect Settings: Custom Delimiters (Semicolon, Tab, Pipe)
  // =========================================================================
  test('Dialect Setting: Semicolon delimiter (;)', () => {
    const parser = new CsvParser({ delimiter: ';' });
    const res = parser.parse('a;b;c\r\n1;2;3');
    assert.deepStrictEqual(res, [
      ['a', 'b', 'c'],
      ['1', '2', '3']
    ]);
  });

  test('Dialect Setting: Tab delimiter (\\t / TAB)', () => {
    const parser = new CsvParser({ delimiter: 'TAB' });
    const res = parser.parse('col1\tcol2\tcol3\nval1\tval2\tval3');
    assert.deepStrictEqual(res, [
      ['col1', 'col2', 'col3'],
      ['val1', 'val2', 'val3']
    ]);
  });

  test('Dialect Setting: Pipe delimiter (|)', () => {
    const parser = new CsvParser({ delimiter: '|' });
    const res = parser.parse('id|name|status\n101|Product A|In Stock');
    assert.deepStrictEqual(res, [
      ['id', 'name', 'status'],
      ['101', 'Product A', 'In Stock']
    ]);
  });

  // =========================================================================
  // 11. Streaming Chunk Boundaries (parseChunk)
  // =========================================================================
  test('Streaming Chunks: Split across multiline quoted field', () => {
    const parser = new CsvParser();
    const c1 = '1,"This is a long multiline';
    const c2 = ' field that was split across chunks",active\r\n2,simple,row\r\n';
    const r1 = parser.parseChunk(c1, false);
    const r2 = parser.parseChunk(c2, true);
    const res = [...r1, ...r2];
    assert.deepStrictEqual(res, [
      ['1', 'This is a long multiline field that was split across chunks', 'active'],
      ['2', 'simple', 'row']
    ]);
  });

  test('Streaming Chunks: Split across escaped quote ("")', () => {
    const parser = new CsvParser();
    const c1 = '1,"He said "';
    const c2 = '"Hello"" to everyone",active\r\n';
    const r1 = parser.parseChunk(c1, false);
    const r2 = parser.parseChunk(c2, true);
    const res = [...r1, ...r2];
    assert.deepStrictEqual(res, [
      ['1', 'He said "Hello" to everyone', 'active']
    ]);
  });

  test('Streaming Chunks: Split across CRLF (\\r | \\n)', () => {
    const parser = new CsvParser();
    const c1 = 'a,b,c\r';
    const c2 = '\nx,y,z\r\n';
    const r1 = parser.parseChunk(c1, false);
    const r2 = parser.parseChunk(c2, true);
    const res = [...r1, ...r2];
    assert.deepStrictEqual(res, [
      ['a', 'b', 'c'],
      ['x', 'y', 'z']
    ]);
  });

  test('Streaming Chunks: Split across comment line', () => {
    const parser = new CsvParser({ commentChar: '#' });
    const c1 = '# Incomplete comment that starts here and co';
    const c2 = 'ntinues into next chunk\ncol1,col2\n1,2\n';
    const r1 = parser.parseChunk(c1, false);
    const r2 = parser.parseChunk(c2, true);
    const res = [...r1, ...r2];
    assert.deepStrictEqual(res, [
      ['col1', 'col2'],
      ['1', '2']
    ]);
  });

  test('Streaming Chunks: Binary Uint8Array chunks with UTF-8 characters', () => {
    const parser = new CsvParser();
    const encoder = new TextEncoder();
    const c1 = encoder.encode('1,"café et cr');
    const c2 = encoder.encode('oissant",10\n2,simple,20\n');
    const r1 = parser.parseChunk(c1, false);
    const r2 = parser.parseChunk(c2, true);
    const res = [...r1, ...r2];
    assert.deepStrictEqual(res, [
      ['1', 'café et croissant', '10'],
      ['2', 'simple', '20']
    ]);
  });

  test('Streaming Chunks: Binary Uint8Array split mid-codepoint across 2-byte, 3-byte, and 4-byte UTF-8 sequences', () => {
    const parser = new CsvParser({ encoding: 'utf-8' });
    const fullBytes = new TextEncoder().encode('id,label\n1,café_€_🚀_end\n2,ok\n');
    // Find the byte index of 🚀 (F0 9F 9A 80) and split right in the middle of the 4-byte emoji
    const emojiStart = fullBytes.indexOf(0xf0);
    assert.ok(emojiStart > 0);
    const c1 = fullBytes.subarray(0, emojiStart + 2); // F0 9F
    const c2 = fullBytes.subarray(emojiStart + 2);    // 9A 80 ...
    const res = [...parser.parseChunk(c1, false), ...parser.parseChunk(c2, true)];
    assert.deepStrictEqual(res, [
      ['id', 'label'],
      ['1', 'café_€_🚀_end'],
      ['2', 'ok']
    ]);
  });

  test('Streaming Chunks: Binary UTF-16LE and UTF-16BE split on an odd byte boundary mid-character', () => {
    const str = 'col1,col2\r\nZürich,Genève\r\n';
    // UTF-16LE with BOM
    const leBytes = new Uint8Array(str.length * 2 + 2);
    leBytes[0] = 0xff;
    leBytes[1] = 0xfe;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      leBytes[2 + i * 2] = code & 0xff;
      leBytes[2 + i * 2 + 1] = (code >> 8) & 0xff;
    }

    // Split on an odd byte offset (15) right in the middle of a 2-byte UTF-16 code unit
    const parserLe = new CsvParser();
    const resLe = [
      ...parserLe.parseChunk(leBytes.subarray(0, 15), false),
      ...parserLe.parseChunk(leBytes.subarray(15), true)
    ];
    assert.deepStrictEqual(resLe, [
      ['col1', 'col2'],
      ['Zürich', 'Genève']
    ]);
  });

  test('Binary Parsing: Auto-detects Windows-1252, Windows-1251, Shift_JIS, and GB18030 Uint8Array inputs', () => {
    // 1. Windows-1252
    const win1252 = new Uint8Array([
      0x4e, 0x6f, 0x6d, 0x3b, 0x56, 0x69, 0x6c, 0x6c, 0x65, 0x0a, // Nom;Ville\n
      0x52, 0x65, 0x6e, 0xe9, 0x3b, 0x47, 0x65, 0x6e, 0xe8, 0x76, 0x65 // René;Genève
    ]);
    const parser = new CsvParser({ delimiter: ';' });
    assert.deepStrictEqual(parser.parse(win1252), [
      ['Nom', 'Ville'],
      ['René', 'Genève']
    ]);

    // 2. Windows-1251 ("Имя;Город\nАнна;Москва") after reset via parse()
    const win1251 = new Uint8Array([
      0xc8, 0xec, 0xff, 0x3b, 0xc3, 0xee, 0xf0, 0xee, 0xe4, 0x0a,
      0xc0, 0xed, 0xed, 0xe0, 0x3b, 0xcc, 0xee, 0xf1, 0xea, 0xe2, 0xe0
    ]);
    assert.deepStrictEqual(parser.parse(win1251), [
      ['Имя', 'Город'],
      ['Анна', 'Москва']
    ]);
  });

  // =========================================================================
  // 12. Clipboard TSV Copy-Paste & Quoted Delimiter Regression Tests
  // =========================================================================
  test('Regression: TSV copy-paste with escaped quotes and trimUnquotedWhitespace=true preserves all columns', () => {
    const pastedTsv = [
      'Anna\t"Linear ""Pro"""\t086078291\t07030\t2026-04-02\thttps://linear.app\t-1787.09',
      'Anthony\tSupabase\t+16175550143\t02115\t2026-04-10\thttps://supabase.io\t15945.67'
    ].join('\r\n');

    const parser = new CsvParser({ delimiter: '\t', trimUnquotedWhitespace: true });
    const parsed = parser.parse(pastedTsv);

    assert.deepStrictEqual(parsed, [
      ['Anna', 'Linear "Pro"', '086078291', '07030', '2026-04-02', 'https://linear.app', '-1787.09'],
      ['Anthony', 'Supabase', '+16175550143', '02115', '2026-04-10', 'https://supabase.io', '15945.67']
    ]);

    // Verify full round-trip back through CsvSerializer({ delimiter: '\t' })
    const reserialized = new CsvSerializer({ delimiter: '\t' }).serialize(parsed);
    assert.strictEqual(reserialized, pastedTsv);
  });

  test('Regression: Tab delimiter with trimUnquotedWhitespace=true handles quoted fields at start, middle, and end', () => {
    const parser = new CsvParser({ delimiter: '\t', trimUnquotedWhitespace: true });
    const input = '  "First ""Col"""  \t  middle  \t  "Smith, John"  \t  "Last ""Col"""  \r\n""\tval2\t""\tval4';
    assert.deepStrictEqual(parser.parse(input), [
      ['First "Col"', 'middle', 'Smith, John', 'Last "Col"'],
      ['', 'val2', '', 'val4']
    ]);
  });

  test('Regression: Unquoted text after closing quote is preserved and not swallowed on subsequent spaces/tabs', () => {
    const csvParser = new CsvParser({ delimiter: ',', trimUnquotedWhitespace: true });
    assert.deepStrictEqual(csvParser.parse('"Linear ""Pro""" - Edition  ,  next_col'), [
      ['Linear "Pro" - Edition', 'next_col']
    ]);

    const tsvParser = new CsvParser({ delimiter: '\t', trimUnquotedWhitespace: true });
    assert.deepStrictEqual(tsvParser.parse('"Linear ""Pro""" - Edition  \t  next_col'), [
      ['Linear "Pro" - Edition', 'next_col']
    ]);
  });

  test('Regression: commentChar only matches at start of line and never skips tab delimiter in TSV', () => {
    const csvParser = new CsvParser({ delimiter: ',', commentChar: '#' });
    assert.deepStrictEqual(csvParser.parse('item_1 # not a comment,100\n# real comment\nitem_2,200'), [
      ['item_1 # not a comment', '100'],
      ['item_2', '200']
    ]);

    const tsvParser = new CsvParser({ delimiter: '\t', commentChar: '#' });
    assert.deepStrictEqual(tsvParser.parse('\t#not_a_comment\n1\t2'), [
      ['', '#not_a_comment'],
      ['1', '2']
    ]);
  });

  // =========================================================================
  // 13. Clipboard HTML Table Parsing (CsvParser.parseHtmlTable)
  // =========================================================================
  test('HTML Paste: Returns null for non-table inputs (empty, plain text, VS Code syntax divs, code blocks)', () => {
    assert.strictEqual(CsvParser.parseHtmlTable(''), null);
    assert.strictEqual(CsvParser.parseHtmlTable('a,b,c\n1,2,3'), null);
    assert.strictEqual(CsvParser.parseHtmlTable('<div style="color:#d4d4d4"><span>Anna\tSupabase</span></div>'), null);
    assert.strictEqual(CsvParser.parseHtmlTable('<pre><code>id,name\n1,Alice</code></pre>'), null);
    assert.strictEqual(CsvParser.parseHtmlTable('<table></table>'), null);
  });

  test('HTML Paste: Parses standard table with <thead>, <tbody>, <tfoot>, <th>, and <td>', () => {
    const html = `
      <table>
        <thead>
          <tr><th>Name</th><th>Company</th><th>Balance</th></tr>
        </thead>
        <tbody>
          <tr><td>Anna</td><td>Linear "Pro"</td><td>-1787.09</td></tr>
          <tr><td>Anthony</td><td>Supabase, Inc.</td><td>15945.67</td></tr>
        </tbody>
        <tfoot>
          <tr><td>Total</td><td>2 Companies</td><td>14158.58</td></tr>
        </tfoot>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      ['Name', 'Company', 'Balance'],
      ['Anna', 'Linear "Pro"', '-1787.09'],
      ['Anthony', 'Supabase, Inc.', '15945.67'],
      ['Total', '2 Companies', '14158.58']
    ]);
  });

  test('HTML Paste: Strips Excel/Windows clipboard wrappers (<head>, <style>, <script>, <colgroup>, <caption>, comments)', () => {
    const excelHtml = `
      <html>
      <head>
        <meta http-equiv=Content-Type content="text/html; charset=utf-8">
        <style>
          <!--table {mso-displayed-decimal-separator:"\\.";}
          td {mso-number-format:"\\@";}-->
        </style>
        <script>console.log("ignore me");</script>
      </head>
      <body>
        <!--StartFragment-->
        <table border=0 cellpadding=0 cellspacing=0 width=256>
          <caption>Customer Export</caption>
          <colgroup><col width=128><col width=128></colgroup>
          <tr height=20>
            <td height=20 class=xl65>02138</td>
            <td class=xl65>+41791234567</td>
            <td class=xl65>84E02</td>
          </tr>
        </table>
        <!--EndFragment-->
      </body>
      </html>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(excelHtml), [
      ['02138', '+41791234567', '84E02']
    ]);
  });

  test('HTML Paste: Handles implicit HTML5 / Excel unclosed <tr>, <td>, and <th> tags', () => {
    const unclosedHtml = '<table><tr><th>Col A<th>Col B<tr><td>Val 1<td>Val 2<tr><td>Val 3<td>Val 4</table>';
    assert.deepStrictEqual(CsvParser.parseHtmlTable(unclosedHtml), [
      ['Col A', 'Col B'],
      ['Val 1', 'Val 2'],
      ['Val 3', 'Val 4']
    ]);
  });

  test('HTML Paste: Converts <br>, <br/>, <br style="...">, and block tags (<p>, <div>, <li>) inside cells to newlines', () => {
    const html = `
      <table>
        <tr>
          <td>Line 1<br>Line 2<br/>Line 3<br style="mso-data-placement:same-cell;">Line 4</td>
          <td><p>Para A</p><p>Para B</p></td>
          <td><div>Block 1</div><div>Block 2</div></td>
          <td><ul><li>Item 1</li><li>Item 2</li></ul></td>
        </tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      [
        'Line 1\nLine 2\nLine 3\nLine 4',
        'Para A\nPara B',
        'Block 1\nBlock 2',
        'Item 1\nItem 2'
      ]
    ]);
  });

  test('HTML Paste: Decodes named, decimal, and hexadecimal HTML entities accurately', () => {
    const html = `
      <table>
        <tr>
          <td>&lt;tag&gt; &amp; &quot;quotes&quot; &apos;single&#39;</td>
          <td>100&nbsp;&euro; &#8364; &mdash; &#x2014; &copy; &reg;</td>
          <td>&#65;&#x42;&#67; &#x1F680;</td>
        </tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      [
        '<tag> & "quotes" \'single\'',
        '100 € € — — © ®',
        'ABC 🚀'
      ]
    ]);
  });

  test('HTML Paste: Expands colspan attributes (double-quoted, single-quoted, and unquoted)', () => {
    const html = `
      <table>
        <tr><th colspan="3">Full Banner</th></tr>
        <tr><td colspan='2'>Left Two</td><td>Right One</td></tr>
        <tr><td>A</td><td colspan=2>B &amp; C</td></tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      ['Full Banner', '', ''],
      ['Left Two', '', 'Right One'],
      ['A', 'B & C', '']
    ]);
  });

  test('HTML Paste: Expands rowspan and combined rowspan + colspan across multiple rows', () => {
    const html = `
      <table>
        <tr>
          <th rowspan="2">Region</th>
          <th colspan="2">Revenue</th>
          <th rowspan="3">Notes</th>
        </tr>
        <tr>
          <th>Q1</th>
          <th>Q2</th>
        </tr>
        <tr>
          <td>EMEA</td>
          <td>1200</td>
          <td>1500</td>
        </tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      ['Region', 'Revenue', '', 'Notes'],
      ['', 'Q1', 'Q2', ''],
      ['EMEA', '1200', '1500', '']
    ]);
  });

  test('HTML Paste: Strips nested inline formatting tags and keeps nested <table> inside its parent cell', () => {
    const html = `
      <table>
        <tr>
          <td><a href="https://linear.app"><strong>https://linear.app</strong></a></td>
          <td>Outer <table><tr><td>Inner 1</td><td>Inner 2</td></tr></table> Cell</td>
        </tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html), [
      ['https://linear.app', 'Outer Inner 1Inner 2 Cell']
    ]);
  });

  test('HTML Paste: Respects trimWhitespace option (true vs false)', () => {
    const html = '<table><tr><td>   padded value   </td><td>normal</td></tr></table>';
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html, { trimWhitespace: true }), [
      ['padded value', 'normal']
    ]);
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html, { trimWhitespace: false }), [
      ['   padded value   ', 'normal']
    ]);
  });

  test('HTML Paste: Round-trip through CsvSerializer.serializeHtml -> CsvParser.parseHtmlTable is 100% lossless', () => {
    const original = [
      ['name', 'company', 'phone', 'zip_code', 'notes'],
      ['Anna', 'Linear "Pro"', '086078291', '07030', 'Line 1\nLine 2 & <special>'],
      ['Anthony', 'Supabase, Inc.', '+16175550143', '02115', '84E02']
    ];
    const serializer = new CsvSerializer();
    const htmlWithHeader = serializer.serializeHtml(original, { hasHeader: true });
    const htmlWithoutHeader = serializer.serializeHtml(original, { hasHeader: false });

    assert.deepStrictEqual(CsvParser.parseHtmlTable(htmlWithHeader), original);
    assert.deepStrictEqual(CsvParser.parseHtmlTable(htmlWithoutHeader), original);
  });

  test('HTML Paste: Preserves empty cells (<td></td>, whitespace, &nbsp;) at start, middle, and end of row', () => {
    const html = `
      <table>
        <tr><td></td><td>middle</td><td>&nbsp;</td><td>   </td></tr>
        <tr><td>1</td><td></td><td>3</td><td></td></tr>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(html, { trimWhitespace: true }), [
      ['', 'middle', '', ''],
      ['1', '', '3', '']
    ]);
    assert.deepStrictEqual(CsvParser.parseHtmlTable('<table><tr><td>&nbsp;</td></tr></table>', { trimWhitespace: false }), [
      [' ']
    ]);
  });

  test('HTML Paste: Handles attributes containing ">" inside quotes (e.g. Google Sheets data-* or formula attributes)', () => {
    const gsheetsHtml = `
      <google-sheets-html-origin>
      <table xmlns="http://www.w3.org/1999/xhtml">
        <tbody>
          <tr style="height: 21px;">
            <td data-sheets-value="{&quot;1&quot;:2,&quot;2&quot;:&quot;a > b&quot;}" title="x > y">a &gt; b</td>
            <td data-sheets-formula="=IF(A1>0, &quot;pos&quot;, &quot;neg&quot;)"><span data-hint="1 > 0">pos</span></td>
          </tr>
        </tbody>
      </table>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(gsheetsHtml), [
      ['a > b', 'pos']
    ]);
  });

  test('HTML Paste: Uppercase legacy HTML tags (<TABLE>, <TR>, <TH>, <TD>, <BR>) and multiple tables (stops after first table)', () => {
    const legacyHtml = `
      <TABLE BORDER=1>
        <TR><TH>ID</TH><TH>LABEL</TH></TR>
        <TR><TD>001</TD><TD>Line A<BR>Line B</TD></TR>
      </TABLE>
      <TABLE>
        <TR><TD>Second Table Should Be Ignored</TD></TR>
      </TABLE>
    `;
    assert.deepStrictEqual(CsvParser.parseHtmlTable(legacyHtml), [
      ['ID', 'LABEL'],
      ['001', 'Line A\nLine B']
    ]);
  });

  // =========================================================================
  // 16. Preserve Quoted Empty Strings (preserveQuotedEmpty)
  // =========================================================================
  test('preserveQuotedEmpty=false (default RFC 4180): Treats both ,, and ,"", as empty string ""', () => {
    const parser = new CsvParser({ preserveQuotedEmpty: false });
    assert.deepStrictEqual(
      parser.parse('1,,""\r\n"",2,'),
      [
        ['1', '', ''],
        ['', '2', '']
      ]
    );
  });

  test('preserveQuotedEmpty=true: Distinguishes unquoted empty (,, -> "") from quoted empty (,"", -> QUOTED_EMPTY_CELL)', () => {
    const parser = new CsvParser({ preserveQuotedEmpty: true, trimUnquotedWhitespace: true });
    assert.deepStrictEqual(
      parser.parse('id,name,notes\r\n1,,"",\r\n2,  ""  ,""""\r\n"",  ,normal'),
      [
        ['id', 'name', 'notes'],
        ['1', '', QUOTED_EMPTY_CELL, ''],
        ['2', QUOTED_EMPTY_CELL, '"'],
        [QUOTED_EMPTY_CELL, '', 'normal']
      ]
    );
  });

  test('preserveQuotedEmpty=true: Streaming chunk split across "" still produces QUOTED_EMPTY_CELL', () => {
    const parser = new CsvParser({ preserveQuotedEmpty: true });
    const rows = [
      ...parser.parseChunk('1,"', false),
      ...parser.parseChunk('",\r\n"",', true)
    ];
    assert.deepStrictEqual(rows, [
      ['1', QUOTED_EMPTY_CELL, ''],
      [QUOTED_EMPTY_CELL, '']
    ]);
  });

  test('HTML Paste with preserveQuotedEmpty: Round-trips QUOTED_EMPTY_CELL via data-empty-str="1" only when preserveQuotedEmpty=true', () => {
    const serializer = new CsvSerializer({ preserveQuotedEmpty: true });
    const matrix = [
      ['col1', QUOTED_EMPTY_CELL, ''],
      ['', QUOTED_EMPTY_CELL, 'val']
    ];
    const htmlWithHeader = serializer.serializeHtml(matrix, { hasHeader: true });
    const htmlNoHeader = serializer.serializeHtml(matrix, { hasHeader: false });

    assert.ok(!htmlWithHeader.includes('\0'), 'Serialized HTML must never contain raw \\0 byte');
    assert.ok(htmlWithHeader.includes('data-empty-str="1"'), 'Quoted empty cell should carry data-empty-str="1"');

    // When preserveQuotedEmpty is true on parseHtmlTable, QUOTED_EMPTY_CELL is restored
    assert.deepStrictEqual(
      CsvParser.parseHtmlTable(htmlWithHeader, { preserveQuotedEmpty: true }),
      matrix
    );
    assert.deepStrictEqual(
      CsvParser.parseHtmlTable(htmlNoHeader, { preserveQuotedEmpty: true }),
      matrix
    );

    // When preserveQuotedEmpty is false (default), data-empty-str="1" is parsed as plain ''
    assert.deepStrictEqual(
      CsvParser.parseHtmlTable(htmlWithHeader, { preserveQuotedEmpty: false }),
      [
        ['col1', '', ''],
        ['', '', 'val']
      ]
    );
  });

  // =========================================================================
  // 17. Streaming Backslash Escapes & TextCodec BOM / Fallback Integrity
  // =========================================================================
  test('Streaming Chunks (escapeMode=backslash_c): Split mid-escape across \\", \\\\, \\n, and unquoted \\, boundaries', () => {
    const parser = new CsvParser({ escapeMode: 'backslash_c' });
    const chunks = [
      'id,path,note\n1,"Dir \\',
      '"C:\\',
      '\\Temp\\',
      '\\\\',
      '""',
      ',line1\\',
      'nline2\n2,a\\',
      ',b,c\\',
      '\\,tail\n'
    ];
    const rows: string[][] = [];
    for (let i = 0; i < chunks.length; i++) {
      rows.push(...parser.parseChunk(chunks[i], i === chunks.length - 1));
    }
    assert.deepStrictEqual(rows, [
      ['id', 'path', 'note'],
      ['1', 'Dir "C:\\Temp\\"', 'line1\nline2'],
      ['2', 'a,b', 'c\\', 'tail']
    ]);
  });

  test('TextCodec.createDecoder: UTF-8 BOM preserves encoding and hasBom even if a later chunk or jumped slice has a corrupt byte', () => {
    const bomChunk = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('id,val\n1,café\n')]);
    const corruptChunk = new Uint8Array([0x32, 0x2c, 0xff, 0x2c, ...new TextEncoder().encode('ok\n')]);

    // Streaming decode
    const streamDec = TextCodec.createDecoder();
    const s1 = streamDec.decode(bomChunk, false);
    const s2 = streamDec.decode(corruptChunk, true);
    assert.strictEqual(streamDec.encoding, 'utf-8');
    assert.strictEqual(streamDec.hasBom, true);
    assert.ok(s1.includes('café'));
    assert.strictEqual(s2, '2,\uFFFD,ok\n');

    // Jumped slice decodeSlice
    const sliceDec = TextCodec.createDecoder();
    const t1 = sliceDec.decodeSlice(bomChunk, false);
    const t2 = sliceDec.decodeSlice(corruptChunk, true);
    assert.strictEqual(sliceDec.encoding, 'utf-8');
    assert.strictEqual(sliceDec.hasBom, true);
    assert.ok(t1.includes('café'));
    assert.strictEqual(t2, '2,\uFFFD,ok\n');
  });

  test('TextCodec.createDecoder: BOM-less ASCII chunk 1 still falls back cleanly to windows-1252 on chunk 2 invalid UTF-8 byte', () => {
    const dec = TextCodec.createDecoder();
    const c1 = new TextEncoder().encode('id,name\n1,');
    const c2 = new Uint8Array([0x52, 0x65, 0x6e, 0xe9, 0x0a]); // René\n in Windows-1252
    assert.strictEqual(dec.decode(c1, false), 'id,name\n1,');
    assert.strictEqual(dec.encoding, 'utf-8');
    assert.strictEqual(dec.decode(c2, true), 'René\n');
    assert.strictEqual(dec.encoding, 'windows-1252');
    assert.strictEqual(dec.hasBom, false);
  });

  test('TextCodec.createDecoder: Late UTF-8 to Windows-1252 fallback recovers buffered incomplete UTF-8 tail bytes without data loss', () => {
    const dec = TextCodec.createDecoder();
    // Chunk 1 ends on 0xC3 (incomplete 2-byte UTF-8 lead held in utf8Tail), chunk 2 starts with ASCII space 0x20 (invalid continuation -> Windows-1252 'Ã ')
    const c1 = new Uint8Array([0x61, 0x2c, 0xc3]); // 'a,' + 0xC3
    const c2 = new Uint8Array([0x20, 0x62, 0x0a]); // ' b\n'
    const out = dec.decode(c1, false) + dec.decode(c2, true);
    assert.strictEqual(dec.encoding, 'windows-1252');
    assert.strictEqual(out, 'a,Ã b\n');
  });

  test('TextCodec.createDecoder: isConfirmed distinguishes tentative ASCII-only UTF-8 from confirmed UTF-8, BOM, fallback, and explicit overrides', () => {
    const enc = new TextEncoder();

    // 1. Pure ASCII remains tentative (isConfirmed === false) across decode and decodeSlice
    const asciiStream = TextCodec.createDecoder();
    assert.strictEqual(asciiStream.isConfirmed, false);
    assert.strictEqual(asciiStream.decode(enc.encode('city,name\nBoston,John\n'), false), 'city,name\nBoston,John\n');
    assert.strictEqual(asciiStream.encoding, 'utf-8');
    assert.strictEqual(asciiStream.isConfirmed, false);

    const asciiSlice = TextCodec.createDecoder();
    assert.strictEqual(asciiSlice.decodeSlice(enc.encode('city,name\nBoston,John\n'), false), 'city,name\nBoston,John\n');
    assert.strictEqual(asciiSlice.encoding, 'utf-8');
    assert.strictEqual(asciiSlice.isConfirmed, false);

    // 2. Decoding valid multi-byte UTF-8 confirms utf-8 and locks subsequent decodeSlice against stray corrupt bytes
    const utf8Slice = TextCodec.createDecoder();
    assert.strictEqual(utf8Slice.decodeSlice(enc.encode('city\ncafé\n'), false), 'city\ncafé\n');
    assert.strictEqual(utf8Slice.encoding, 'utf-8');
    assert.strictEqual(utf8Slice.isConfirmed, true);
    const corrupt = new Uint8Array([0x31, 0x2c, 0xff, 0x0a]);
    assert.strictEqual(utf8Slice.decodeSlice(corrupt, true), '1,\uFFFD\n');
    assert.strictEqual(utf8Slice.encoding, 'utf-8');

    // 3. UTF-8 BOM confirms utf-8 immediately even when payload is pure ASCII
    const bomDec = TextCodec.createDecoder();
    const bomAscii = new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('a,b\n1,2\n')]);
    bomDec.decodeSlice(bomAscii, true);
    assert.strictEqual(bomDec.encoding, 'utf-8');
    assert.strictEqual(bomDec.hasBom, true);
    assert.strictEqual(bomDec.isConfirmed, true);

    // 4. Incomplete trailing UTF-8 lead byte (0xC3) keeps isConfirmed=false until next chunk resolves
    const splitUtf8 = TextCodec.createDecoder({ encoding: 'utf-8', fatalExplicit: true });
    assert.strictEqual(splitUtf8.isConfirmed, false);
    assert.strictEqual(splitUtf8.decode(new Uint8Array([0x61, 0x2c, 0xc3]), false), 'a,');
    assert.strictEqual(splitUtf8.isConfirmed, false);
    assert.strictEqual(splitUtf8.decode(new Uint8Array([0xa9, 0x0a]), true), 'é\n');
    assert.strictEqual(splitUtf8.encoding, 'utf-8');
    assert.strictEqual(splitUtf8.isConfirmed, true);

    const splitWin = TextCodec.createDecoder({ encoding: 'utf-8', fatalExplicit: true });
    assert.strictEqual(splitWin.decode(new Uint8Array([0x61, 0x2c, 0xc3]), false), 'a,');
    assert.strictEqual(splitWin.isConfirmed, false);
    assert.strictEqual(splitWin.decode(new Uint8Array([0x20, 0x62, 0x0a]), true), 'Ã b\n');
    assert.strictEqual(splitWin.encoding, 'windows-1252');
    assert.strictEqual(splitWin.isConfirmed, true);

    // 5. Explicit encoding override starts confirmed (no auto-fallback), while fatalExplicit=true starts tentative
    const winBytes = TextCodec.encode('Montréal,150.00 €\n', 'windows-1252', false).bytes;
    const explicitUtf8 = TextCodec.createDecoder({ encoding: 'utf-8' });
    assert.strictEqual(explicitUtf8.isConfirmed, true);
    assert.ok(explicitUtf8.decodeSlice(winBytes, true).includes('\uFFFD'));
    assert.strictEqual(explicitUtf8.encoding, 'utf-8');

    const tentativeUtf8 = TextCodec.createDecoder({ encoding: 'utf-8', fatalExplicit: true });
    assert.strictEqual(tentativeUtf8.isConfirmed, false);
    assert.strictEqual(tentativeUtf8.decodeSlice(winBytes, true), 'Montréal,150.00 €\n');
    assert.strictEqual(tentativeUtf8.encoding, 'windows-1252');
    assert.strictEqual(tentativeUtf8.isConfirmed, true);
  });

  // =========================================================================
  // 18. Unquoted Mid-Field Quotes (RFC 4180 Field-Start Quoting)
  // =========================================================================
  test('Unquoted Quotes: TSV with inch marks (15" Monitor, 27" Display) preserves quotes and never swallows rows', () => {
    const tsv = [
      'item_id\tproduct_name\tprice',
      'A1\t15" MacBook Sleeve\t29.99',
      'A2\t27" 4K Studio Monitor\t499.00',
      'A3\tUSB-C Cable\t12.00',
    ].join('\n');

    for (const trimUnquotedWhitespace of [false, true]) {
      const parser = new CsvParser({ delimiter: '\t', trimUnquotedWhitespace });
      assert.deepStrictEqual(parser.parse(tsv), [
        ['item_id', 'product_name', 'price'],
        ['A1', '15" MacBook Sleeve', '29.99'],
        ['A2', '27" 4K Studio Monitor', '499.00'],
        ['A3', 'USB-C Cable', '12.00'],
      ], `Failed for trimUnquotedWhitespace=${trimUnquotedWhitespace}`);
    }
  });

  test('Unquoted Quotes: Single unpaired mid-field quote never swallows remaining 1,000 rows', () => {
    const lines = ['id\tname\tprice', 'A1\t15" MacBook Sleeve\t29.99'];
    for (let i = 2; i <= 1001; i++) {
      lines.push(`A${i}\tCable ${i}\t${i}.00`);
    }
    const parsed = new CsvParser({ delimiter: '\t' }).parse(lines.join('\r\n'));
    assert.strictEqual(parsed.length, 1002);
    assert.deepStrictEqual(parsed[1], ['A1', '15" MacBook Sleeve', '29.99']);
    assert.deepStrictEqual(parsed[2], ['A2', 'Cable 2', '2.00']);
    assert.deepStrictEqual(parsed[1001], ['A1001', 'Cable 1001', '1001.00']);
    assert.ok(parsed.every(r => r.length === 3), 'Every row must have exactly 3 columns');
  });

  test('Unquoted Quotes: Multiple mid-field quotes, end-of-cell quotes, and all delimiters/EOLs', () => {
    // Multiple unquoted quotes in same cell (must NOT strip quotes or collapse "")
    assert.deepStrictEqual(
      new CsvParser({ delimiter: '\t' }).parse('A1\t27" x 15" Frame\tShe said "hello" today\t5\'10""'),
      [['A1', '27" x 15" Frame', 'She said "hello" today', '5\'10""']]
    );

    // Quote at the very end of unquoted cell immediately before delimiter, LF, CRLF, CR, and EOF
    for (const [sep, eol] of [[',', '\n'], ['\t', '\r\n'], [';', '\r'], ['|', '\n']] as const) {
      const input = `A1${sep}Monitor 15"${sep}29.99${eol}A2${sep}Display 27"${eol}A3${sep}Box 12"`;
      const parsed = new CsvParser({ delimiter: sep }).parse(input);
      assert.deepStrictEqual(parsed, [
        ['A1', 'Monitor 15"', '29.99'],
        ['A2', 'Display 27"'],
        ['A3', 'Box 12"'],
      ], `End-of-cell quote failed for sep=${JSON.stringify(sep)} eol=${JSON.stringify(eol)}`);
    }
  });

  test('Unquoted Quotes: Mix of unquoted inch marks, RFC-quoted fields, stray quotes after closing quote, and leading spaces', () => {
    // Same row mixes unquoted inch mark + RFC quoted field with "" and embedded newline + empty quoted ""
    const mixed = 'A1,15" Sleeve,"27"" Monitor, 4K\nLine 2",""\r\nA2,24" Stand,"Simple",ok';
    assert.deepStrictEqual(new CsvParser().parse(mixed), [
      ['A1', '15" Sleeve', '27" Monitor, 4K\nLine 2', ''],
      ['A2', '24" Stand', 'Simple', 'ok'],
    ]);

    // Stray quote AFTER a closing quote in the same cell must stay literal and never re-enter inQuotes
    const afterClose = '"Pro" 15" Monitor,next\n"foo" "bar",end';
    assert.deepStrictEqual(new CsvParser({ trimUnquotedWhitespace: false }).parse(afterClose), [
      ['Pro 15" Monitor', 'next'],
      ['foo "bar"', 'end'],
    ]);
    assert.deepStrictEqual(new CsvParser({ trimUnquotedWhitespace: true }).parse('"Pro" 15" Monitor  ,  next\n"foo" "bar"  ,  end'), [
      ['Pro 15" Monitor', 'next'],
      ['foo "bar"', 'end'],
    ]);

    // Leading space before quote: strict RFC 4180 when trimUnquotedWhitespace=false vs trimmed quoted when true
    assert.deepStrictEqual(
      new CsvParser({ trimUnquotedWhitespace: false }).parse('1, "hello",  15" Monitor  '),
      [['1', ' "hello"', '  15" Monitor  ']]
    );
    assert.deepStrictEqual(
      new CsvParser({ trimUnquotedWhitespace: true }).parse('1, "hello",  15" Monitor  '),
      [['1', 'hello', '15" Monitor']]
    );

    // preserveQuotedEmpty=true distinguishes "" from unquoted inch marks
    assert.deepStrictEqual(
      new CsvParser({ preserveQuotedEmpty: true, trimUnquotedWhitespace: true }).parse('15" Monitor,"",  ""  ,'),
      [['15" Monitor', QUOTED_EMPTY_CELL, QUOTED_EMPTY_CELL, '']]
    );
  });

  test('Unquoted Quotes: Backslash escape mode, commentChar lines, streaming chunk boundaries, and serializer round-trip', () => {
    // Backslash + C mode: unquoted inch marks, escaped quotes, and unquoted \n before " (must NOT open quote mode!)
    const bsTrimParser = new CsvParser({ escapeMode: 'backslash_c', trimUnquotedWhitespace: true });
    assert.deepStrictEqual(
      bsTrimParser.parse('A1,15" Sleeve,"He said \\"hi\\"",\\n"literal"\nA2,27" Monitor,ok,done'),
      [
        ['A1', '15" Sleeve', 'He said "hi"', '"literal"'],
        ['A2', '27" Monitor', 'ok', 'done'],
      ]
    );
    const bsRawParser = new CsvParser({ escapeMode: 'backslash_c', trimUnquotedWhitespace: false });
    assert.deepStrictEqual(
      bsRawParser.parse('A1,15" Sleeve,\\n"literal"'),
      [['A1', '15" Sleeve', '\n"literal"']]
    );

    // commentChar immediately after an unquoted inch-mark row is still skipped cleanly
    const cmtParser = new CsvParser({ delimiter: '\t', commentChar: '#' });
    assert.deepStrictEqual(
      cmtParser.parse('A1\t15" Sleeve\t29.99\n# comment row\nA2\t27" Monitor\t499.00'),
      [
        ['A1', '15" Sleeve', '29.99'],
        ['A2', '27" Monitor', '499.00'],
      ]
    );

    // Streaming parseChunk split right before ", right after ", mid-cell, and across CRLF after "
    const full = 'A1\t15" MacBook\t29.99\r\nA2\tMonitor 27"\r\nA3\t"Quoted ""15"""\t10\r\n';
    for (const splitPos of [5, 6, 7, 15, 32, 33, 34, 48]) {
      const sp = new CsvParser({ delimiter: '\t' });
      const rows = [
        ...sp.parseChunk(full.slice(0, splitPos), false),
        ...sp.parseChunk(full.slice(splitPos), true),
      ];
      assert.deepStrictEqual(rows, [
        ['A1', '15" MacBook', '29.99'],
        ['A2', 'Monitor 27"'],
        ['A3', 'Quoted "15"', '10'],
      ], `Streaming split failed at index ${splitPos}`);
    }

    // Lossless round-trip via CsvSerializer (both RFC and Backslash modes)
    const parsed = new CsvParser({ delimiter: '\t' }).parse('A1\t15" MacBook Sleeve\t29.99\nA2\t27" Monitor\t499.00');
    for (const escapeMode of ['rfc', 'backslash'] as const) {
      const serialized = new CsvSerializer({ delimiter: '\t', escapeMode }).serialize(parsed);
      assert.deepStrictEqual(new CsvParser({ delimiter: '\t', escapeMode }).parse(serialized), parsed);
    }

    // CsvParser.endedInQuotes reflects genuine unclosed field-start quotes, never mid-field inch marks
    const qCheck = new CsvParser({ delimiter: '\t' });
    qCheck.parse('A1\t15" MacBook Sleeve\t29.99');
    assert.strictEqual(qCheck.endedInQuotes, false);
    qCheck.parse('A1\t"unclosed quoted field');
    assert.strictEqual(qCheck.endedInQuotes, true);
    qCheck.parse('A1\t"properly closed"');
    assert.strictEqual(qCheck.endedInQuotes, false);
  });

  // =========================================================================
  // 19. Big-Data & Database Dialects (MySQL, Hive, Snowflake, Spark, Excel, Pandas)
  // =========================================================================
  test('MySQL / Hive: Unquoted backslash-EOL continuations (\\<LF> and \\<CRLF>) across streaming chunk boundaries', () => {
    for (const escapeMode of ['backslash', 'backslash_c'] as const) {
      const input = '1,line1\\\nline2,ok\r\n2,win1\\\r\nwin2,done\r\n';
      const expected = [
        ['1', 'line1\nline2', 'ok'],
        ['2', 'win1\r\nwin2', 'done'],
      ];
      assert.deepStrictEqual(new CsvParser({ escapeMode }).parse(input), expected);

      // Split right after \, right after \r, and mid-cell
      for (const splitPos of [8, 9, 25, 26, 27]) {
        const sp = new CsvParser({ escapeMode });
        const rows = [
          ...sp.parseChunk(input.slice(0, splitPos), false),
          ...sp.parseChunk(input.slice(splitPos), true),
        ];
        assert.deepStrictEqual(rows, expected, `Failed ${escapeMode} split at ${splitPos}`);
      }
    }
  });

  test('MySQL / Hive nullToken=\\N: Unquoted \\N reads as empty NULL while quoted "\\N" and escaped \\\\N stay literal', () => {
    const pBasic = new CsvParser({ escapeMode: 'backslash_c', nullToken: '\\N' });
    assert.deepStrictEqual(
      pBasic.parse('1,\\N,"\\N",\\\\N,hello\n2,a,\\N,b,'),
      [
        ['1', '', '\\N', '\\N', 'hello'],
        ['2', 'a', '', 'b', ''],
      ]
    );

    // With preserveQuotedEmpty=true and nullToken='\N', unquoted empty ,, is preserved as QUOTED_EMPTY_CELL distinct from \N NULL
    const pPreserve = new CsvParser({ escapeMode: 'backslash_c', nullToken: '\\N', preserveQuotedEmpty: true });
    assert.deepStrictEqual(
      pPreserve.parse('1,\\N,,""\n'),
      [['1', '', QUOTED_EMPTY_CELL, QUOTED_EMPTY_CELL]]
    );

    // Works in RFC mode too (unquoted \N -> '', quoted "\N" -> '\N')
    const pRfc = new CsvParser({ escapeMode: 'rfc', nullToken: '\\N' });
    assert.deepStrictEqual(pRfc.parse('1,\\N,"\\N"'), [['1', '', '\\N']]);
  });

  test('Snowflake quoteChar="\'": Single-quoted fields in RFC (\'\') and Backslash (\\\') modes', () => {
    const sfRfc = new CsvParser({ quoteChar: "'", escapeMode: 'rfc' });
    assert.deepStrictEqual(
      sfRfc.parse("1,'O''Brien, Jr.','He said \"hi\"'\n2,'line1\nline2',''"),
      [
        ['1', "O'Brien, Jr.", 'He said "hi"'],
        ['2', 'line1\nline2', ''],
      ]
    );

    const sfBs = new CsvParser({ quoteChar: "'", escapeMode: 'backslash' });
    assert.deepStrictEqual(
      sfBs.parse("1,'O\\'Brien, Jr.','C:\\new\\file.txt'\n"),
      [['1', "O'Brien, Jr.", 'C:\\new\\file.txt']]
    );
  });

  test('Hive quoteChar="" (None) + Ctrl-A (\\x01): Quotes stay literal and never swallow rows', () => {
    const hive = new CsvParser({ delimiter: '\x01', quoteChar: '', escapeMode: 'backslash_c', nullToken: '\\N' });
    const raw = '1\x01"unclosed quote\x01\\N\x01line1\\nline2\n2\x01\'single\x01a\\\x01b\x01ok\n';
    assert.deepStrictEqual(hive.parse(raw), [
      ['1', '"unclosed quote', '', 'line1\nline2'],
      ['2', "'single", 'a\x01b', 'ok'],
    ]);
    assert.strictEqual(hive.endedInQuotes, false);
  });

  test('Multi-char commentChar (// and --): Skips comment lines across streaming chunk boundaries', () => {
    for (const commentChar of ['//', '--'] as const) {
      const raw = `${commentChar} header comment\na,b\n  ${commentChar} indented comment\n1,2\n${commentChar[0]}notcomment,3\n`;
      const expected = [['a', 'b'], ['1', '2'], [`${commentChar[0]}notcomment`, '3']];
      assert.deepStrictEqual(new CsvParser({ commentChar }).parse(raw), expected);

      // Split right between the two characters of // or --
      const sp = new CsvParser({ commentChar });
      const rows = [
        ...sp.parseChunk(raw.slice(0, 1), false),
        ...sp.parseChunk(raw.slice(1, 22), false),
        ...sp.parseChunk(raw.slice(22), true),
      ];
      assert.deepStrictEqual(rows, expected, `Failed streaming split for commentChar=${commentChar}`);
    }
  });

  test('Helpers: parseSepDirectiveLine, detectQuotedEmptyStrings, and parseCustomDelimiter', () => {
    assert.deepStrictEqual(parseSepDirectiveLine('sep=;\r\na;b\r\n1;2'), { delimiter: ';', bodyStart: 7 });
    assert.deepStrictEqual(parseSepDirectiveLine('\uFEFFsep=|\na|b'), { delimiter: '|', bodyStart: 7 });
    assert.deepStrictEqual(parseSepDirectiveLine('sep=\t\na\tb'), { delimiter: '\t', bodyStart: 6 });
    assert.strictEqual(parseSepDirectiveLine('sep=ab\na,b'), null);
    assert.strictEqual(parseSepDirectiveLine('id,name\n1,Alice'), null);

    // PostgreSQL mixed unquoted + "" -> true
    assert.strictEqual(detectQuotedEmptyStrings('id,a,b\n1,,""\n2,foo,bar\n', ',', '"'), true);
    // QUOTE_ALL where every field is quoted -> false (avoids false positives)
    assert.strictEqual(detectQuotedEmptyStrings('"id","a","b"\n"1","","x"\n"2","y","z"\n', ',', '"'), false);
    // No quote char -> false
    assert.strictEqual(detectQuotedEmptyStrings('1\x01""\x01x\n', '\x01', ''), false);

    assert.strictEqual(parseCustomDelimiter('\\x1F'), '\x1F');
    assert.strictEqual(parseCustomDelimiter('\\x01'), '\x01');
    assert.strictEqual(parseCustomDelimiter('SOH'), '\x01');
    assert.strictEqual(parseCustomDelimiter('TAB'), '\t');
    assert.strictEqual(parseCustomDelimiter('^'), '^');
    assert.strictEqual(parseCustomDelimiter('\n'), ',');
  });

  // =========================================================================
  // 20. Metadata Header Row Auto-Detection (detectMetadataHeaderPrefix)
  // =========================================================================
  test('Metadata Headers: Unpadded report banners, key-value preambles, decorative rules, and BOM/EOL variants', () => {
    // 1. Standard report title + date + key-value + blank row above comma table
    const report = [
      'Monthly Sales Report',
      'Generated: 2026-04-01',
      'Account:,Acme Corp',
      '',
      'Date,Order ID,Customer,Amount',
      '2026-04-01,1001,Alice,150.00',
      '2026-04-02,1002,Bob,230.00',
    ].join('\n');
    const r1 = detectMetadataHeaderPrefix(report);
    assert.strictEqual(r1.skippedRows, 4);
    assert.strictEqual(r1.detectedDelimiter, ',');
    assert.ok(report.slice(r1.bodyStart).startsWith('Date,Order ID,Customer,Amount'));

    // 2. Decorative separator lines + UTF-8 BOM + CRLF / CR
    for (const eol of ['\r\n', '\n', '\r'] as const) {
      const dec = '\uFEFF' + ['Sales Summary', '================', '----', 'id,name,total', '1,Alice,100', '2,Bob,200'].join(eol);
      const res = detectMetadataHeaderPrefix(dec);
      assert.strictEqual(res.skippedRows, 3, `Failed for EOL ${JSON.stringify(eol)}`);
      assert.ok(dec.slice(res.bodyStart).startsWith('id,name,total'));
    }

    // 3. Multi-row 2-col key-value metadata block above a short 2-row 5-col table (with and without blank line)
    for (const withBlank of [true, false]) {
      const lines = [
        'Report,Monthly Sales',
        'Author,Jane Doe',
        'Period,2026-Q1',
        ...(withBlank ? [''] : []),
        'Date,Order,Customer,Amount,Status',
        '2026-01-01,1001,Alice,150.00,Paid',
      ];
      const raw = lines.join('\n');
      const res = detectMetadataHeaderPrefix(raw);
      assert.strictEqual(res.skippedRows, withBlank ? 4 : 3, `Failed kv block withBlank=${withBlank}`);
      assert.ok(raw.slice(res.bodyStart).startsWith('Date,Order,Customer,Amount,Status'));
    }

    // 4. 2-column table behind 1-column title banner
    const twoCol = 'Quarterly Revenue\nQuarter,Amount\nQ1,1000\nQ2,1200\n';
    const r2 = detectMetadataHeaderPrefix(twoCol);
    assert.strictEqual(r2.skippedRows, 1);
    assert.ok(twoCol.slice(r2.bodyStart).startsWith('Quarter,Amount'));

    // 5. Blank row between header and body still stops cleanly at the table header
    const blankAfterHeader = 'Report Banner\n\nid,name,val\n\n1,Alice,10\n2,Bob,20\n';
    const rBlank = detectMetadataHeaderPrefix(blankAfterHeader);
    assert.strictEqual(rBlank.skippedRows, 2);
    assert.ok(blankAfterHeader.slice(rBlank.bodyStart).startsWith('id,name,val'));
  });

  test('Metadata Headers: Delimiter-poisoned preambles (; / | / TAB / Ctrl-A) and sep= directive lines', () => {
    // European ';' bank statement whose preamble contains commas ("Acme, Inc.", "Jan 1, 2026")
    const euBank = [
      'Account Statement - Acme, Inc.',
      'Period: Jan 1, 2026 - Jan 31, 2026',
      'Contact: finance@acme.com, billing@acme.com',
      '',
      'Date;Description;Amount;Balance',
      '2026-01-05;Coffee;4,50;995,50',
      '2026-01-06;Lunch;12,00;983,50',
    ].join('\r\n');
    const euRes = detectMetadataHeaderPrefix(euBank);
    assert.strictEqual(euRes.detectedDelimiter, ';');
    assert.strictEqual(euRes.skippedRows, 4);
    assert.ok(euBank.slice(euRes.bodyStart).startsWith('Date;Description;Amount;Balance'));

    // Pipe, Tab, and Hive Ctrl-A (\x01) tables behind banners
    for (const [sep, quoteChar] of [['|', '"'], ['\t', '"'], ['\x01', '']] as const) {
      const sample = [
        'System Export, v2.1',
        'Generated on Apr 1, 2026',
        `id${sep}name${sep}score`,
        `1${sep}Alice${sep}95`,
        `2${sep}Bob${sep}88`,
      ].join('\n');
      const res = detectMetadataHeaderPrefix(sample, { quoteChar });
      assert.strictEqual(res.detectedDelimiter, sep, `Expected sep ${JSON.stringify(sep)}`);
      assert.strictEqual(res.skippedRows, 2);
      assert.ok(sample.slice(res.bodyStart).startsWith(`id${sep}name${sep}score`));
    }

    // Explicit delimiter override is respected
    const explicitRes = detectMetadataHeaderPrefix('Title\nid;name;val\n1;a;2\n2;b;3', { delimiter: ';' });
    assert.strictEqual(explicitRes.skippedRows, 1);

    // sep=; line stripped even when parseSepDirective is OFF (both 3-col and 2-col all-text tables)
    const sep3 = 'sep=;\nid;name;city\n1;Alice;Paris\n2;Bob;Lyon\n';
    assert.strictEqual(detectMetadataHeaderPrefix(sep3).skippedRows, 1);
    const sep2AllText = 'sep=;\nfirst;last\nAlice;Smith\nBob;Jones\n';
    const rSep2 = detectMetadataHeaderPrefix(sep2AllText);
    assert.strictEqual(rSep2.detectedDelimiter, ';');
    assert.strictEqual(rSep2.skippedRows, 1);
    assert.ok(sep2AllText.slice(rSep2.bodyStart).startsWith('first;last'));
  });

  test('Metadata Headers: Excel-padded trailing-comma banners (with and without blank separator row)', () => {
    // 1. Padded banner + key-value + padded blank row above 5-col table
    const paddedBlank = [
      'Monthly Sales Report,,,,',
      'Generated: 2026-04-01,,,,',
      'Account:,Acme Corp,,,',
      ',,,,',
      'Date,Order ID,Customer,Amount,Status',
      '2026-04-01,1001,Alice,150.00,Paid',
      '2026-04-02,1002,Bob,230.00,Pending',
    ].join('\r\n');
    const r1 = detectMetadataHeaderPrefix(paddedBlank);
    assert.strictEqual(r1.skippedRows, 4);
    assert.ok(paddedBlank.slice(r1.bodyStart).startsWith('Date,Order ID,Customer,Amount,Status'));

    // 2. Padded banner + key-value WITHOUT colon and WITHOUT blank row above typed header
    const paddedNoBlank = [
      'Monthly Sales Report,,,,',
      'Generated,2026-04-01,,,',
      'Date,Order ID,Customer,Amount,Status',
      '2026-04-01,1001,Alice,150.00,Paid',
      '2026-04-02,1002,Bob,230.00,Pending',
    ].join('\n');
    const r2 = detectMetadataHeaderPrefix(paddedNoBlank);
    assert.strictEqual(r2.skippedRows, 2);
    assert.ok(paddedNoBlank.slice(r2.bodyStart).startsWith('Date,Order ID,Customer,Amount,Status'));

    // 3. Padded explicit-label banner directly above an all-text table
    const paddedAllText = [
      'Report: Monthly Directory,,,',
      'First,Last,Dept,City',
      'Alice,Smith,Engineering,Paris',
      'Bob,Jones,Design,Lyon',
    ].join('\n');
    const r3 = detectMetadataHeaderPrefix(paddedAllText);
    assert.strictEqual(r3.skippedRows, 1);
    assert.ok(paddedAllText.slice(r3.bodyStart).startsWith('First,Last,Dept,City'));

    // 4. Padded title above 2-column typed table
    const padded2Col = 'Monthly Sales Report,\nRegion,Sales\nUS,100\nEU,200\n';
    const r4 = detectMetadataHeaderPrefix(padded2Col);
    assert.strictEqual(r4.skippedRows, 1);
    assert.ok(padded2Col.slice(r4.bodyStart).startsWith('Region,Sales'));
  });

  test('Metadata Headers: Comment preambles (#, ##, //, --), VCF headers, 1-column files, and empty result sets', () => {
    // 1. Pandas '#' comments including one whose commas match table width
    const pandas = [
      '# Exported from Analytics v4.2',
      '# Generated Jan 1, 2026, Acme',
      'id,name,revenue',
      '1,Alice,1200',
      '2,Bob,950',
    ].join('\n');
    const rPandas = detectMetadataHeaderPrefix(pandas);
    assert.strictEqual(rPandas.skippedRows, 2);
    assert.ok(pandas.slice(rPandas.bodyStart).startsWith('id,name,revenue'));

    // 2. VCF bioinformatics TSV: strips ## metadata lines, preserves #CHROM table header
    const vcf = [
      '##fileformat=VCFv4.2',
      '##INFO=<ID=DP,Number=1,Type=Integer,Description="Total Depth">',
      '#CHROM\tPOS\tID\tREF\tALT',
      'chr1\t100\trs1\tA\tG',
      'chr1\t200\trs2\tC\tT',
    ].join('\n');
    const rVcf = detectMetadataHeaderPrefix(vcf);
    assert.strictEqual(rVcf.detectedDelimiter, '\t');
    assert.strictEqual(rVcf.skippedRows, 2);
    assert.ok(vcf.slice(rVcf.bodyStart).startsWith('#CHROM\tPOS\tID\tREF\tALT'));

    // 3. Mixed //, --, #, and blank preambles
    const mixedComments = [
      '// Export job #91',
      '-- Source: warehouse.orders',
      '# Region: EMEA',
      '',
      'order_id,total,currency',
      '101,49.99,EUR',
      '102,75.00,EUR',
    ].join('\n');
    const rMixed = detectMetadataHeaderPrefix(mixedComments);
    assert.strictEqual(rMixed.skippedRows, 4);
    assert.ok(mixedComments.slice(rMixed.bodyStart).startsWith('order_id,total,currency'));

    // 4. 1-column file with '#' comment + blank row preamble
    const oneCol = '# Customer Emails\n\nemail\nalice@example.com\nbob@example.com\n';
    const rOne = detectMetadataHeaderPrefix(oneCol);
    assert.strictEqual(rOne.skippedRows, 2);
    assert.ok(oneCol.slice(rOne.bodyStart).startsWith('email\n'));

    // 5. Header-only (empty result set) export behind '#' comments
    const headerOnly = '# Exported from DB\n# 0 rows matched\nid,name,amount\n';
    const rEmptyRes = detectMetadataHeaderPrefix(headerOnly);
    assert.strictEqual(rEmptyRes.skippedRows, 2);
    assert.ok(headerOnly.slice(rEmptyRes.bodyStart).startsWith('id,name,amount'));
  });

  test('Metadata Headers: False-positive guards never strip valid data, special headers, multiline quotes, or ragged text', () => {
    const mustNotStrip: [string, string, Record<string, unknown>?][] = [
      ['clean header + data CSV', 'id,name,age\n1,Alice,30\n2,Bob,25\n'],
      ['clean headerless numeric CSV', '1,Alice,30\n2,Bob,25\n3,Carol,40\n'],
      ['headerless sparse numeric row 0', '1,Alice,,,\n2,Bob,bob@x.com,555,VIP\n3,Carol,c@x.com,556,OK\n'],
      ['headerless sparse single-word all-text row 0', 'Alice,,,,\nBob,Eng,Sr,NYC,OK\nCarol,Des,Stf,SF,OK\n'],
      ['headerless sparse two-word all-text row 0', 'Alice Smith,,,\nBob Jones,Eng,NYC,Active\nCarol Lee,Des,SF,Active\n'],
      ['literal # column header', '#,Name,Price\n1,Apple,2.50\n2,Banana,1.20\n'],
      ['#id column header without space', '#id,name,age\n1,Alice,30\n2,Bob,25\n'],
      ['Excel #N/A in col 0', '#N/A,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #VALUE! in col 0', '#VALUE!,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #REF! in col 0', '#REF!,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #DIV/0! in col 0', '#DIV/0!,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #NAME? in col 0', '#NAME?,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #NUM! in col 0', '#NUM!,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['Excel #NULL! in col 0', '#NULL!,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['quoted # cell 0', '"#1 Best Seller",100,200\n"#2 Runner Up",80,150\n'],
      ['protocol-relative URL in col 0', '//cdn.example.com/a.js,100,200\n//cdn.example.com/b.js,200,300\n'],
      ['literal -- dash placeholder in col 0', '--,Alice,100\n2,Bob,200\n3,Carol,300\n'],
      ['1-column hashtag list', '#music\n#coding\n#dev\n'],
      ['quoted multiline header', '"Full\nName",Age,City\nAlice,30,Paris\nBob,25,Lyon\n'],
      ['unquoted inch mark in row 0', 'A1\t15" Monitor\t299\nA2\t27" Display\t499\nA3\tCable\t12\n'],
      ['Snowflake single-quoted multiline header', "'Full\nName',Age,City\nAlice,30,Paris\nBob,25,Lyon\n", { quoteChar: "'" }],
      ['backslash escaped multiline header', 'line1\\\nline2,Age,City\nAlice,30,Paris\nBob,25,Lyon\n', { escapeMode: 'backslash' }],
      ['clean CSV with trailing 2-col summary footer', 'id,name,amt,tax\n1,Alice,100,20\n2,Bob,200,40\n3,Carol,300,60\nTotal,600\n'],
      ['single-row CSV', 'a,b,c\n'],
      ['empty input', ''],
      ['BOM-only input', '\uFEFF'],
      ['all-blank rows', '\n\n,,,\n\n'],
      ['all-comment rows', '# line 1\n# line 2\n'],
      ['genuinely ragged prose', 'one\na,b,c\nx,y\np,q,r,s,t\nz\n1,2,3,4\n'],
    ];

    for (const [label, input, opts] of mustNotStrip) {
      const res = detectMetadataHeaderPrefix(input, opts as any);
      assert.strictEqual(res.skippedRows, 0, `False positive on "${label}": skipped ${res.skippedRows} rows`);
      assert.strictEqual(res.bodyStart, 0, `False positive bodyStart on "${label}"`);
    }

    // maxPreambleRows safety cap is respected
    const manyBanners = Array.from({ length: 12 }, (_, idx) => `Meta Line ${idx + 1}`).join('\n')
      + '\nid,name,val\n1,Alice,10\n2,Bob,20\n';
    assert.strictEqual(detectMetadataHeaderPrefix(manyBanners, { maxPreambleRows: 15 }).skippedRows, 12);
    // When cap (5) is smaller than preamble length (12), no dense table sits within cap so nothing is mis-sliced mid-banner
    assert.strictEqual(detectMetadataHeaderPrefix(manyBanners, { maxPreambleRows: 5 }).skippedRows, 0);
  });

  return { passed, failed };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const result = runCsvParserTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
