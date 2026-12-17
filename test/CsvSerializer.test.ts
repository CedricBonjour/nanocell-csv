import assert from 'node:assert';
import { CsvParser, CsvSerializer, CsvChunkWriter, TextCodec } from '../app/core/Csv.ts';
import { QUOTED_EMPTY_CELL } from '../app/core/Dataframe.ts';

export function runCsvSerializerTests(): { passed: number; failed: number } {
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

  console.log('\n--- Running CsvSerializer Test Suite ---');

  // =========================================================================
  // 1. RFC 4180 Rule 1: Default CRLF Line Endings
  // =========================================================================
  test('RFC 4180 Rule 1: Serializes rows with CRLF (\\r\\n) by default', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['a', 'b', 'c'],
      ['x', 'y', 'z']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'a,b,c\r\nx,y,z');
  });

  // =========================================================================
  // 2. RFC 4180 Rules 5 & 6: Selective Minimal Quoting
  // =========================================================================
  test('RFC 4180 Rule 5: Plain alphanumeric values and spaces remain unquoted', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['id', 'full name', 'score'],
      ['101', 'Alice Johnson', '95.5']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'id,full name,score\r\n101,Alice Johnson,95.5');
  });

  test('RFC 4180 Rule 6: Quotes fields containing comma delimiters', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['Smith, John', 'active'],
      ['Doe, Jane', 'pending']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '"Smith, John",active\r\n"Doe, Jane",pending');
  });

  test('RFC 4180 Rule 6: Quotes fields containing CRLF and LF line returns', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['line 1\r\nline 2', 'simple'],
      ['line A\nline B', 'simple 2']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '"line 1\r\nline 2",simple\r\n"line A\nline B",simple 2');
  });

  test('RFC 4180 Rule 5 & 6: Empty strings and nulls remain unquoted commas', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['a', '', 'c'],
      ['', null as any, 'z']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'a,,c\r\n,,z');
  });

  // =========================================================================
  // 3. RFC 4180 Rule 7: Double-Quote Escaping ("")
  // =========================================================================
  test('RFC 4180 Rule 7: Quotes fields containing quotes and escapes them as ""', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['He said "Hello"', 'val'],
      ['Single " quote', '10']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '"He said ""Hello""",val\r\n"Single "" quote",10');
  });

  test('RFC 4180 Rule 7: Cell consisting solely of a double quote', () => {
    const serializer = new CsvSerializer();
    const data = [['"']];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '""""');
  });

  // =========================================================================
  // 4. Dialect Settings: quoteAlways
  // =========================================================================
  test('Dialect Setting: quoteAlways quotes all fields including numbers and empty cells', () => {
    const serializer = new CsvSerializer({ quoteAlways: true });
    const data = [
      ['name', 'age', 'note'],
      ['Alice', '30', '']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '"name","age","note"\r\n"Alice","30",""');
  });

  // =========================================================================
  // 5. Dialect Settings: lineTerminator
  // =========================================================================
  test('Dialect Setting: lineTerminator "\\n" serializes Unix LF endings', () => {
    const serializer = new CsvSerializer({ lineTerminator: '\n' });
    const data = [
      ['1', '2'],
      ['3', '4']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '1,2\n3,4');
  });

  // =========================================================================
  // 6. Dialect Settings: escapeMode ('backslash' vs 'rfc')
  // =========================================================================
  test('Dialect Setting: escapeMode backslash escapes quotes as \\" and backslashes as \\\\', () => {
    const serializer = new CsvSerializer({ escapeMode: 'backslash' });
    const data = [
      ['He said "Hello"', 'normal'],
      ['C:\\Users\\admin', 'path']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '"He said \\"Hello\\"",normal\r\nC:\\\\Users\\\\admin,path');

    const rfcRes = new CsvSerializer({ escapeMode: 'rfc' }).serialize(data);
    assert.strictEqual(rfcRes, '"He said ""Hello""",normal\r\nC:\\Users\\admin,path');
  });

  // =========================================================================
  // 7. Dialect Settings: Delimiters (Semicolon, Tab, Pipe)
  // =========================================================================
  test('Dialect Setting: Semicolon delimiter (;)', () => {
    const serializer = new CsvSerializer({ delimiter: ';' });
    const data = [
      ['a', 'b;c', 'd'],
      ['1', '2', '3']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'a;"b;c";d\r\n1;2;3');
  });

  test('Dialect Setting: Tab delimiter (TAB / \\t)', () => {
    const serializer = new CsvSerializer({ delimiter: 'TAB' });
    const data = [
      ['col1', 'col2'],
      ['val1', 'val2']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'col1\tcol2\r\nval1\tval2');
  });

  test('Dialect Setting: Pipe delimiter (|)', () => {
    const serializer = new CsvSerializer({ delimiter: '|' });
    const data = [
      ['a', 'b|c'],
      ['1', '2']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, 'a|"b|c"\r\n1|2');
  });

  // =========================================================================
  // 8. Dialect Settings: fixedWidth and allowNewlinesOnSave
  // =========================================================================
  test('Dialect Setting: fixedWidth pads fields with leading spaces', () => {
    const serializer = new CsvSerializer({ fixedWidth: 5 });
    const data = [
      ['1', '22'],
      ['333', '4444']
    ];
    const res = serializer.serialize(data);
    assert.strictEqual(res, '    1,   22\r\n  333, 4444');
  });

  test('Dialect Setting: allowNewlinesOnSave=false allows commas/quotes but throws exact (Row X, Col Y) on LF or CR', () => {
    const serializer = new CsvSerializer({ allowNewlinesOnSave: false });
    assert.strictEqual(
      serializer.serialize([['comma,here', 'quote"here']]),
      '"comma,here","quote""here"'
    );

    assert.throws(() => {
      serializer.serialize([
        ['id', 'notes'],
        ['1', 'clean'],
        ['2', 'multi\nline']
      ]);
    }, /Line return in value is not authorized on save \(Row 3, Col 2\): save aborted/);

    assert.throws(() => {
      serializer.serialize([
        ['cr\rhere', 'ok']
      ]);
    }, /Line return in value is not authorized on save \(Row 1, Col 1\): save aborted/);
  });

  // =========================================================================
  // 9. Format Serialization: JSON Export (serializeJson)
  // =========================================================================
  test('JSON Export: serializeJson with headers produces array of objects', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['id', 'name', 'score'],
      ['1', 'Alice', '95'],
      ['2', 'Bob', '88']
    ];
    const res = serializer.serializeJson(data, { hasHeader: true, pretty: false });
    const parsed = JSON.parse(res);
    assert.deepStrictEqual(parsed, [
      { id: '1', name: 'Alice', score: '95' },
      { id: '2', name: 'Bob', score: '88' }
    ]);
  });

  test('JSON Export: serializeJson without headers produces array of arrays', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['1', 'Alice'],
      ['2', 'Bob']
    ];
    const res = serializer.serializeJson(data, { hasHeader: false, pretty: false });
    const parsed = JSON.parse(res);
    assert.deepStrictEqual(parsed, [
      ['1', 'Alice'],
      ['2', 'Bob']
    ]);
  });

  test('JSON Export: deduplicates identical header names', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['tag', 'tag', 'tag'],
      ['val1', 'val2', 'val3']
    ];
    const res = serializer.serializeJson(data, { hasHeader: true, pretty: false });
    const parsed = JSON.parse(res);
    assert.deepStrictEqual(parsed, [
      { tag: 'val1', tag_2: 'val2', tag_3: 'val3' }
    ]);
  });

  // =========================================================================
  // 10. Format Serialization: Markdown & TSV Export
  // =========================================================================
  test('Markdown Export: serializeMarkdown creates GFM table', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['Name', 'Role'],
      ['Alice', 'Admin'],
      ['Bob', 'Editor']
    ];
    const md = serializer.serializeMarkdown(data);
    assert.ok(md.includes('| Name  | Role   |'));
    assert.ok(md.includes('| ----- | ------ |'));
    assert.ok(md.includes('| Alice | Admin  |'));
    assert.ok(md.includes('| Bob   | Editor |'));
  });

  test('Markdown Export: escapes pipe character (|) and converts newlines to <br>', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['col1', 'col2'],
      ['val|with|pipes', 'multiline\ntext']
    ];
    const md = serializer.serializeMarkdown(data);
    assert.ok(md.includes('val\\|with\\|pipes'));
    assert.ok(md.includes('multiline<br>text'));
  });

  test('TSV Export: serializeTsv shortcut serializes with tabs', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['a', 'b'],
      ['c', 'd']
    ];
    const tsv = serializer.serializeTsv(data);
    assert.strictEqual(tsv, 'a\tb\r\nc\td');
  });

  // =========================================================================
  // 11. Format Serialization: HTML Table Export (serializeHtml)
  // =========================================================================
  test('HTML Export: serializeHtml with hasHeader=true renders <thead><th> and <tbody><td> with Excel text format', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['name', 'zip_code', 'phone'],
      ['Alice', '02138', '+41791234567']
    ];
    const html = serializer.serializeHtml(data, { hasHeader: true });
    assert.ok(html.startsWith('<table '));
    assert.ok(html.includes('<thead><tr><th '));
    assert.ok(html.includes('>name</th><th '));
    assert.ok(html.includes('<tbody><tr><td '));
    assert.ok(html.includes('>02138</td>'));
    assert.ok(html.includes('>+41791234567</td>'));
    assert.ok(html.includes("mso-number-format:'\\@'"));
  });

  test('HTML Export: serializeHtml with hasHeader=false renders all rows in <tbody> without <thead>', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['row1_c1', 'row1_c2'],
      ['row2_c1', 'row2_c2']
    ];
    const html = serializer.serializeHtml(data, { hasHeader: false });
    assert.ok(!html.includes('<thead>'));
    assert.ok(html.includes('<tbody><tr><td'));
    assert.ok(html.includes('>row1_c1</td>'));
    assert.ok(html.includes('>row2_c2</td>'));
  });

  test('HTML Export: escapes HTML entities and converts newlines to same-cell <br>', () => {
    const serializer = new CsvSerializer();
    const data = [
      ['<script>&"test\'</script>', 'line 1\r\nline 2\nline 3']
    ];
    const html = serializer.serializeHtml(data);
    assert.ok(html.includes('&lt;script&gt;&amp;&quot;test&#39;&lt;/script&gt;'));
    assert.ok(html.includes('line 1<br style="mso-data-placement:same-cell;">line 2<br style="mso-data-placement:same-cell;">line 3'));
  });

  test('HTML Export: empty matrix returns empty string', () => {
    const serializer = new CsvSerializer();
    assert.strictEqual(serializer.serializeHtml([]), '');
    assert.strictEqual(serializer.serializeHtml([[]]), '');
  });

  // =========================================================================
  // 11. Preserve Quoted Empty Strings (preserveQuotedEmpty)
  // =========================================================================
  test('preserveQuotedEmpty=true: Serializes QUOTED_EMPTY_CELL as "" and never writes \\0 to output', () => {
    const serializer = new CsvSerializer({ preserveQuotedEmpty: true });
    const csv = serializer.serialize([
      ['id', 'name', 'notes'],
      ['1', '', QUOTED_EMPTY_CELL],
      [QUOTED_EMPTY_CELL, 'Alice', '']
    ]);
    assert.strictEqual(csv, 'id,name,notes\r\n1,,""\r\n"",Alice,');
    assert.strictEqual(csv.includes('\0'), false, 'Output must never contain raw \\0 byte');
  });

  test('preserveQuotedEmpty=false (default): Normalizes QUOTED_EMPTY_CELL to unquoted empty and never writes \\0', () => {
    const serializer = new CsvSerializer({ preserveQuotedEmpty: false });
    const csv = serializer.serialize([
      ['1', QUOTED_EMPTY_CELL, '']
    ]);
    assert.strictEqual(csv, '1,,');
    assert.strictEqual(csv.includes('\0'), false, 'Output must never contain raw \\0 byte');
  });

  test('preserveQuotedEmpty=true with allowNewlinesOnSave=false: Permits QUOTED_EMPTY_CELL "" while still rejecting embedded newlines', () => {
    const guardedSerializer = new CsvSerializer({ preserveQuotedEmpty: true, allowNewlinesOnSave: false });
    assert.strictEqual(guardedSerializer.serialize([['1', QUOTED_EMPTY_CELL]]), '1,""');
    assert.throws(
      () => guardedSerializer.serialize([['1', QUOTED_EMPTY_CELL], ['2', 'bad\nline']]),
      /Line return in value is not authorized on save \(Row 2, Col 2\): save aborted/
    );
  });

  test('preserveQuotedEmpty=true with fixedWidth=4: Accounts for 2-char "" width when aligning columns', () => {
    const fwSerializer = new CsvSerializer({ preserveQuotedEmpty: true, fixedWidth: 4 });
    const csv = fwSerializer.serialize([
      ['a', 'b'],
      [QUOTED_EMPTY_CELL, 'x']
    ]);
    assert.strictEqual(csv, '   a,   b\r\n  "",   x');
    assert.strictEqual(csv.includes('\0'), false);
  });

  test('Non-CSV Exports (JSON, Markdown, HTML): Normalize QUOTED_EMPTY_CELL to empty string and never leak \\0', () => {
    const serializer = new CsvSerializer({ preserveQuotedEmpty: true });
    const data = [
      ['id', 'nullable_col', 'empty_str_col'],
      ['1', '', QUOTED_EMPTY_CELL]
    ];

    const json = serializer.serializeJson(data);
    assert.strictEqual(json.includes('\0'), false);
    assert.strictEqual(json.includes('\\u0000'), false);
    assert.deepStrictEqual(JSON.parse(json), [
      { id: '1', nullable_col: '', empty_str_col: '' }
    ]);

    const md = serializer.serializeMarkdown(data);
    assert.strictEqual(md.includes('\0'), false);
    assert.ok(md.includes('| 1   |              |               |'));

    const html = serializer.serializeHtml(data, { hasHeader: true });
    assert.strictEqual(html.includes('\0'), false);
    assert.ok(html.includes('<td data-empty-str="1"'));
  });

  test('Dialect Setting: custom quoteChar is respected for quoting, escaping, and QUOTED_EMPTY_CELL', () => {
    const serializer = new CsvSerializer({ quoteChar: "'", preserveQuotedEmpty: true });
    const csv = serializer.serialize([
      ["it's,fine", QUOTED_EMPTY_CELL, 'plain']
    ]);
    assert.strictEqual(csv, "'it''s,fine','',plain");
  });

  test('TextCodec.encode UTF-8: lazily allocates .bytes only when accessed while returning textPayload immediately', () => {
    const desc = Object.getOwnPropertyDescriptor(TextCodec.encode('a,b\r\n1,2', 'utf-8', true), 'bytes');
    assert.strictEqual(typeof desc?.get, 'function', 'UTF-8 EncodeResult.bytes should be a lazy getter');

    const res = TextCodec.encode('café,1', 'utf-8', true);
    assert.strictEqual(res.textPayload, '\uFEFFcafé,1');
    const b1 = res.bytes;
    const b2 = res.bytes;
    assert.strictEqual(b1, b2, 'Lazy .bytes getter should cache Uint8Array instance');
    assert.deepStrictEqual(Array.from(b1.slice(0, 3)), [0xef, 0xbb, 0xbf]);
  });

  // =========================================================================
  // 12. Backslash Round-Trip, Multi-Encoding Binary Round-Trip, & CsvChunkWriter
  // =========================================================================
  test('Backslash Escape Mode: Lossless serialize + parse round-trip on trailing backslashes, quotes, paths, commas, newlines, and QUOTED_EMPTY_CELL', () => {
    const matrix = [
      ['Dir "C:\\Temp\\"', 'C:\\new\\tab', 'a,b\\c', '\\', QUOTED_EMPTY_CELL, ''],
      ['line1\nline2', '""quoted""', 'end\\', 'plain', '', QUOTED_EMPTY_CELL]
    ];
    const dialect = { escapeMode: 'backslash' as const, preserveQuotedEmpty: true };
    const serialized = new CsvSerializer(dialect).serialize(matrix);
    assert.strictEqual(serialized.includes('\0'), false, 'Output must never leak raw \\0');
    const parsed = new CsvParser(dialect).parse(serialized);
    assert.deepStrictEqual(parsed, matrix);
  });

  test('TextCodec + CsvSerializer + CsvParser: Lossless binary encode/decode round-trip across all supported encodings', () => {
    const cases: Array<{ encoding: string; hasBom: boolean; matrix: string[][] }> = [
      { encoding: 'utf-8', hasBom: false, matrix: [['Nom', 'Note'], ['François', 'Zürich, "🚀"\nLine 2']] },
      { encoding: 'utf-8', hasBom: true, matrix: [['Nom', 'Note'], ['René', '€100, Москва']] },
      { encoding: 'utf-16le', hasBom: true, matrix: [['Col1', 'Col2'], ['Genève', '日本語, "test"']] },
      { encoding: 'utf-16le', hasBom: false, matrix: [['Col1', 'Col2'], ['Alice', 'Zürich']] },
      { encoding: 'utf-16be', hasBom: true, matrix: [['Col1', 'Col2'], ['Genève', '日本語, "test"']] },
      { encoding: 'utf-16be', hasBom: false, matrix: [['Col1', 'Col2'], ['Alice', 'Zürich']] },
      { encoding: 'windows-1252', hasBom: false, matrix: [['Nom', 'Prix'], ['François', '€50, "don’t"']] },
      { encoding: 'iso-8859-15', hasBom: false, matrix: [['Nom', 'Prix'], ['François', '€50, cœur']] },
      { encoding: 'windows-1251', hasBom: false, matrix: [['Имя', 'Город'], ['Алексей', 'Москва, "центр"']] },
      { encoding: 'shift_jis', hasBom: false, matrix: [['名前', '都市'], ['田中太郎', '東京都, "区"']] },
      { encoding: 'gb18030', hasBom: false, matrix: [['姓名', '城市'], ['张三', '北京, "海淀"']] },
    ];

    for (const c of cases) {
      const csvText = new CsvSerializer({ delimiter: ',' }).serialize(c.matrix);
      const encoded = TextCodec.encode(csvText, c.encoding, c.hasBom);
      assert.strictEqual(encoded.fallbackUsed, false, `${c.encoding} should encode without fallback`);
      assert.strictEqual(encoded.hasBom, c.hasBom, `${c.encoding} hasBom mismatch`);

      const dec = TextCodec.createDecoder({ encoding: c.encoding });
      const decodedText = dec.decode(encoded.bytes, true);
      assert.strictEqual(dec.hasBom, c.hasBom, `${c.encoding} decoded hasBom mismatch`);
      const parsed = new CsvParser({ delimiter: ',', encoding: c.encoding }).parse(decodedText);
      assert.deepStrictEqual(parsed, c.matrix, `${c.encoding} round-trip corrupted cells`);
    }
  });

  test('CsvChunkWriter: Multi-chunk join preserves exact lineTerminator and global 1-based Row/Col on allowNewlinesOnSave=false', () => {
    const writer = new CsvChunkWriter({ lineTerminator: '\n', allowNewlinesOnSave: false }, { preferBinaryUtf8: false });
    const c1 = writer.encodeChunk([['a', 'b'], ['1', '2']], { isFirst: true, isLast: false });
    assert.strictEqual(c1.payload, 'a,b\n1,2');
    assert.strictEqual(c1.needsRestart, false);

    assert.throws(
      () => writer.encodeChunk([['3', '4'], ['5', 'bad\nval']], { isFirst: false, isLast: true }),
      /Line return in value is not authorized on save \(Row 4, Col 2\): save aborted/
    );

    // Calling with isFirst=true resets global rowOffset back to 0
    const resetChunk = writer.encodeChunk([['h1', 'h2'], ['ok', 'v']], { isFirst: true, isLast: false });
    assert.strictEqual(resetChunk.payload, 'h1,h2\nok,v');
    const c2 = writer.encodeChunk([['x', 'y']], { isFirst: false, isLast: true });
    assert.strictEqual(c2.payload, '\nx,y');
  });

  test('CsvChunkWriter: Unrepresentable char on chunk 1 falls back in-place; on chunk 2 requests clean restart (preventing mixed-encoding corruption)', () => {
    // 1. Chunk 1 fallback (no restart needed)
    const w1 = new CsvChunkWriter({ encoding: 'windows-1252' }, { preferBinaryUtf8: true });
    const r1 = w1.encodeChunk([['id', 'v'], ['1', '🚀']], { isFirst: true, isLast: true });
    assert.strictEqual(r1.fallbackUsed, true);
    assert.strictEqual(r1.needsRestart, false);
    assert.strictEqual(r1.appliedEncoding, 'utf-8');
    assert.strictEqual(r1.appliedHasBom, false);
    assert.strictEqual(r1.unrepresentableSample, '🚀');
    assert.strictEqual(new TextDecoder('utf-8').decode(r1.payload as Uint8Array), 'id,v\r\n1,🚀');

    // 2. Chunk 2 fallback (MUST trigger needsRestart=true so caller aborts partial legacy bytes)
    const w2 = new CsvChunkWriter({ encoding: 'windows-1252' }, { preferBinaryUtf8: true });
    const p1 = w2.encodeChunk([['id', 'v'], ['1', 'café']], { isFirst: true, isLast: false });
    assert.strictEqual(p1.needsRestart, false);
    assert.strictEqual(p1.appliedEncoding, 'windows-1252');

    const p2 = w2.encodeChunk([['2', '日本語']], { isFirst: false, isLast: true });
    assert.strictEqual(p2.needsRestart, true);
    assert.strictEqual(p2.fallbackUsed, true);
    assert.strictEqual(p2.appliedEncoding, 'utf-8');
    assert.strictEqual(p2.unrepresentableSample, '日');
  });

  test('CsvChunkWriter: Emits BOM strictly on chunk 1 only across utf-8, utf-16le, and utf-16be multi-chunk writes', () => {
    for (const encoding of ['utf-8', 'utf-16le', 'utf-16be']) {
      const writer = new CsvChunkWriter({ encoding, hasBom: true, lineTerminator: '\n' }, { preferBinaryUtf8: true });
      const parts = [
        writer.encodeChunk([['a', 'b']], { isFirst: true, isLast: false }).payload as Uint8Array,
        writer.encodeChunk([['1', 'é']], { isFirst: false, isLast: false }).payload as Uint8Array,
        writer.encodeChunk([['2', 'z']], { isFirst: false, isLast: true }).payload as Uint8Array,
      ];
      const totalLen = parts.reduce((sum, p) => sum + p.byteLength, 0);
      const merged = new Uint8Array(totalLen);
      let off = 0;
      for (const p of parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
      const decoded = new TextDecoder(encoding, { ignoreBOM: true }).decode(merged);
      assert.strictEqual(decoded.charCodeAt(0), 0xFEFF, `${encoding} must begin with BOM`);
      const body = decoded.slice(1);
      assert.strictEqual(body.includes('\uFEFF'), false, `${encoding} must not emit duplicate BOM on later chunks`);
      assert.strictEqual(body, 'a,b\n1,é\n2,z');
    }
  });

  test('TextCodec + CsvChunkWriter (GB18030): Lossless 4-byte BMP & supplementary encoding without UTF-8 fallback', () => {
    // 1. Round-trip 2-byte Hanzi + €/— + 4-byte BMP (™, ©, ®, £, ¥, ñ, 䶵, U+E7C7, U+FFFD) + 4-byte supplementary (𠮷, 𠀀, 🚀, 📊, U+10FFFF)
    const sample = '姓名,符号,罕见字,Emoji\r\n张三,€—™©®£¥ñ,䶵\uE7C7\uFFFD𠮷𠀀,🚀📊\u{10FFFF}\r\n';
    const encoded = TextCodec.encode(sample, 'gb18030', false);
    assert.strictEqual(encoded.fallbackUsed, false, 'GB18030 must encode all 4-byte characters without UTF-8 fallback');
    assert.strictEqual(encoded.encoding, 'gb18030');
    assert.strictEqual(encoded.hasBom, false);
    const decoded = new TextDecoder('gb18030', { fatal: true }).decode(encoded.bytes);
    assert.strictEqual(decoded, sample, 'Fatal gb18030 decode must match original string 100%');

    // Verify specific 4-byte BMP and supplementary lengths
    assert.strictEqual(TextCodec.encode('™', 'gb18030', false).bytes.length, 4);
    assert.strictEqual(TextCodec.encode('䶵', 'gb18030', false).bytes.length, 4);
    assert.strictEqual(TextCodec.encode('𠮷', 'gb18030', false).bytes.length, 4);
    assert.strictEqual(TextCodec.encode('🚀', 'gb18030', false).bytes.length, 4);
    // Verify 2-byte GBK mappings still take precedence over 4-byte alternatives
    assert.deepStrictEqual(Array.from(TextCodec.encode('€', 'gb18030', false).bytes), [0xa2, 0xe3]);
    assert.deepStrictEqual(Array.from(TextCodec.encode('—', 'gb18030', false).bytes), [0xa1, 0xaa]);

    // 2. Buffer growth stress test: 100% 4-byte BMP payload (1 UTF-16 code unit -> 4 bytes, exceeding 2x initial capacity)
    const fourByteHeavy = '©™£¥䶵'.repeat(200); // 1,000 UTF-16 code units -> 4,000 GB18030 bytes
    const heavyEnc = TextCodec.encode(fourByteHeavy, 'gb18030', false);
    assert.strictEqual(heavyEnc.fallbackUsed, false);
    assert.strictEqual(heavyEnc.bytes.byteLength, 4000);
    assert.strictEqual(new TextDecoder('gb18030', { fatal: true }).decode(heavyEnc.bytes), fourByteHeavy);

    // 3. CsvChunkWriter multi-chunk GB18030 save with 4-byte characters never triggers fallback or restart
    const writer = new CsvChunkWriter({ encoding: 'gb18030', lineTerminator: '\r\n' }, { preferBinaryUtf8: true });
    const c1 = writer.encodeChunk([['姓名', '价格', '备注'], ['张三', '€150', '品牌™']], { isFirst: true, isLast: false });
    const c2 = writer.encodeChunk([['𠮷田', '¥200', '🚀 䶵 — 正常']], { isFirst: false, isLast: true });
    assert.strictEqual(c1.fallbackUsed, false);
    assert.strictEqual(c1.needsRestart, false);
    assert.strictEqual(c1.appliedEncoding, 'gb18030');
    assert.strictEqual(c2.fallbackUsed, false);
    assert.strictEqual(c2.needsRestart, false);
    assert.strictEqual(c2.appliedEncoding, 'gb18030');

    const b1 = c1.payload as Uint8Array;
    const b2 = c2.payload as Uint8Array;
    const merged = new Uint8Array(b1.byteLength + b2.byteLength);
    merged.set(b1, 0);
    merged.set(b2, b1.byteLength);
    assert.strictEqual(
      new TextDecoder('gb18030', { fatal: true }).decode(merged),
      '姓名,价格,备注\r\n张三,€150,品牌™\r\n𠮷田,¥200,🚀 䶵 — 正常'
    );
  });

  // =========================================================================
  // 13. Big-Data & Database Ecosystem Serialization (MySQL, Hive, Snowflake, POSIX EOF)
  // =========================================================================
  test('MySQL round-trip: nullToken=\\N + escapeMode=backslash_c + preserveQuotedEmpty distinguishes NULL, literal \\N, and ""', () => {
    const dialect = {
      delimiter: ',',
      quoteChar: '"',
      escapeMode: 'backslash_c' as const,
      nullToken: '\\N',
      preserveQuotedEmpty: true,
      lineTerminator: '\n' as const,
    };
    const rows = [
      ['id', 'nullable_col', 'empty_str', 'literal_token', 'multiline'],
      ['1', '', QUOTED_EMPTY_CELL, '\\N', 'line1\nline2\ttab'],
    ];
    const serialized = new CsvSerializer(dialect).serialize(rows);
    assert.strictEqual(
      serialized,
      'id,nullable_col,empty_str,literal_token,multiline\n1,\\N,"",\\\\N,line1\\nline2\\ttab'
    );
    assert.deepStrictEqual(new CsvParser(dialect).parse(serialized), rows);

    // RFC mode with nullToken='\N' quotes literal '\N' so it round-trips distinctly from unquoted \N NULL
    const rfcDialect = { delimiter: ',', escapeMode: 'rfc' as const, nullToken: '\\N', lineTerminator: '\n' as const };
    const rfcRows = [['1', '', '\\N']];
    const rfcCsv = new CsvSerializer(rfcDialect).serialize(rfcRows);
    assert.strictEqual(rfcCsv, '1,\\N,"\\N"');
    assert.deepStrictEqual(new CsvParser(rfcDialect).parse(rfcCsv), rfcRows);
  });

  test('Hive Ctrl-A (\\x01) + quoteChar="" (None) + backslash_c + nullToken=\\N round-trips losslessly', () => {
    const dialect = {
      delimiter: '\x01',
      quoteChar: '',
      escapeMode: 'backslash_c' as const,
      nullToken: '\\N',
      lineTerminator: '\n' as const,
    };
    const rows = [
      ['1', '15" Monitor', '', 'a\x01b', 'line1\nline2\ttab', '\\N'],
    ];
    const out = new CsvSerializer(dialect).serialize(rows);
    assert.strictEqual(out, '1\x0115" Monitor\x01\\N\x01a\\\x01b\x01line1\\nline2\\ttab\x01\\\\N');
    assert.deepStrictEqual(new CsvParser(dialect).parse(out), rows);
  });

  test('Snowflake single-quote (quoteChar="\'"): Round-trips in both rfc and backslash escape modes', () => {
    for (const escapeMode of ['rfc', 'backslash'] as const) {
      const dialect = { delimiter: ',', quoteChar: "'", escapeMode, lineTerminator: '\n' as const };
      const rows = [
        ['1', "O'Brien, Jr.", 'He said "hi"', 'C:\\new\\file.txt'],
      ];
      const out = new CsvSerializer(dialect).serialize(rows);
      assert.deepStrictEqual(new CsvParser(dialect).parse(out), rows, `Snowflake round-trip failed for ${escapeMode}`);
    }
  });

  test('POSIX trailingNewline=true: CsvSerializer and multi-chunk CsvChunkWriter emit exactly one EOF newline and round-trip cleanly', () => {
    const rows = [['a', 'b'], ['1', '2'], ['3', '4']];
    const lfOut = new CsvSerializer({ lineTerminator: '\n', trailingNewline: true }).serialize(rows);
    assert.strictEqual(lfOut, 'a,b\n1,2\n3,4\n');
    assert.deepStrictEqual(new CsvParser().parse(lfOut), rows);

    const crlfOut = new CsvSerializer({ lineTerminator: '\r\n', trailingNewline: true }).serialize(rows);
    assert.strictEqual(crlfOut, 'a,b\r\n1,2\r\n3,4\r\n');
    assert.deepStrictEqual(new CsvParser().parse(crlfOut), rows);

    // Multi-chunk CsvChunkWriter writes trailing newline strictly once on isLast
    const writer = new CsvChunkWriter({ lineTerminator: '\n', trailingNewline: true }, { preferBinaryUtf8: false });
    const p1 = writer.encodeChunk([['a', 'b'], ['1', '2']], { isFirst: true, isLast: false }).payload as string;
    const p2 = writer.encodeChunk([['3', '4']], { isFirst: false, isLast: true }).payload as string;
    assert.strictEqual(p1 + p2, 'a,b\n1,2\n3,4\n');

    // Single-column empty last row preserves row count on round-trip with trailingNewline=true
    const oneCol = [['header'], ['val'], ['']];
    const oneColOut = new CsvSerializer({ lineTerminator: '\n', trailingNewline: true }).serialize(oneCol);
    assert.strictEqual(oneColOut, 'header\nval\n\n');
    assert.deepStrictEqual(new CsvParser().parse(oneColOut), oneCol);
  });

  return { passed, failed };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  const result = runCsvSerializerTests();
  process.exit(result.failed > 0 ? 1 : 0);
}
