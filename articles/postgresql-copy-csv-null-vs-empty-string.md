---
metaTitle: "PostgreSQL COPY CSV: NULL vs Empty String — NanoCell"
description: "Fix PostgreSQL COPY CSV errors and preserve unquoted NULL (,,) vs quoted empty string (\"\") round-trips locally in NanoCell CSV."
category: sql-cleaning
tags: [postgresql, copy csv, null vs empty string, sql import, rfc 4180]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-postgresql-copy-csv-null-vs-empty-string.webp"
ogAlt: "NanoCell CSV displaying quoted empty string badges distinct from blank NULL cells alongside Standardize Null Values proposals for NULL, NaN, #N/A, and None"
sampleCsv: "postgres-copy-pitfalls.csv"
sampleLabel: "Open Postgres Pitfalls CSV"
ctaTitle: "Round-Trip PostgreSQL CSVs Without Losing NULLs"
ctaBody: "Keep unquoted NULL fields and quoted empty strings (\"\") distinct, sanitize SQL headers, and validate RFC 4180 compliance offline."
related: [clean-csv-for-sql-database-import, csv-utf-8-bom-vs-no-bom-and-line-endings, automate-csv-cleaning-with-reusable-macros]
priority: "0.8"
faq:
  - q: "How does PostgreSQL COPY distinguish NULL from an empty string in CSV?"
    a: "By default, PostgreSQL COPY WITH (FORMAT csv) treats an unquoted empty field (,,) as SQL NULL and a quoted empty field (,\"\",) as an empty string ('')—unless FORCE_NULL or a custom NULL string is specified."
  - q: "Why do most CSV editors destroy the difference between ,, and ,\"\",?"
    a: "Standard RFC 4180 parsers and spreadsheets collapse both ,, and ,\"\", into an empty string in memory, then serialize both back out as ,,—silently turning explicit '' strings into SQL NULLs."
  - q: "How do I preserve quoted empty strings (\"\") in NanoCell CSV?"
    a: "Enable Empty String (\"\") per file in File Info (Ctrl+I) or set Preserve quoted empty strings (\"\") under Settings (Ctrl+,) -> CSV File Defaults. NanoCell marks quoted empty fields with an empty string badge, skips them during cleaning rules, and writes them back as \"\" on save."
  - q: "How do I fix 'extra data after last expected column' in psql \\copy?"
    a: "Look for purple RFC 4180 highlight cells in NanoCell—these mark unescaped commas, double quotes, or embedded newlines inside text values—or verify the file delimiter under File Info (Ctrl+I)."
---
# PostgreSQL `COPY` CSV Errors: Preserving `NULL` vs. Empty Strings (`""`)

![NanoCell CSV displaying quoted empty string badges distinct from blank NULL cells alongside Standardize Null Values proposals for NULL, NaN, #N/A, and None](/screenshot/nanocell-screenshot-postgresql-copy-csv-null-vs-empty-string.webp)

> Most CSV editors collapse `,,` and `,"",` into the same empty cell, silently turning PostgreSQL empty strings (`''`) into `NULL` on re-import. Learn how PostgreSQL `COPY` parses empty fields and how to preserve `NULL` vs. `""` round-trips in NanoCell CSV.

If you maintain `NOT NULL` text columns in PostgreSQL and export or edit tables as CSV, you have probably hit one of PostgreSQL's sharpest edge cases: **an unquoted empty field is `NULL`, while a quoted empty field is `''`**.

Open that exported CSV in Excel, Google Sheets, or a standard CSV editor, edit a single unrelated column, press `Ctrl+S`, and suddenly every `,"",` has been rewritten as `,,`. The next `\copy` fails immediately with `ERROR: null value in column "..." violates not-null constraint`.

## How PostgreSQL `COPY` Parses `,,` vs `,"",`

In PostgreSQL's `COPY ... WITH (FORMAT csv)` parser (with default `NULL ''`):

| CSV Row Syntax | PostgreSQL Reads | Spreadsheet on Save |
| :--- | :--- | :--- |
| `102,Claire,,2026-04-10` | SQL `NULL` | Saved as `,,` |
| `102,Claire,"",2026-04-10` | Empty string `''` | **Silently flattened to `,,`** |
| `103,Jonas,NULL,2026-04-18` | Literal text `'NULL'` | Left as literal `'NULL'` text |

To complicate matters further, if you pass `FORCE_NULL (col)` in PostgreSQL, *even* `,"",` is coerced to `NULL`. If you pass `FORCE_NOT_NULL (col)`, unquoted `,,` is coerced to `''`. When you want **mixed `NULL` and `''` values in the same column**—which default PostgreSQL `COPY` supports natively—your CSV editor **must** preserve the distinction between `,,` and `,"",`.

## Preserving Quoted Empty Strings (`""`) in NanoCell CSV

By default, [NanoCell CSV](https://www.nanocell-csv.com/) follows strict RFC 4180 and treats both `,,` and `,"",` as empty cells. For PostgreSQL and SQL round-trips, you can enable explicit `""` preservation in seconds:

1. **Enable Preservation Per File (`Ctrl+I`) or Globally (`Ctrl+,`):** Toggle **Empty String (`""`)** on inside **File Info** (`Ctrl+I` &rarr; **Read & Write**), or enable **Preserve quoted empty strings (`""`)** under **Settings** (`Ctrl+,` &rarr; **CSV File Defaults**) for all newly opened files.
2. **Spot `""` vs `NULL` at a Glance:** Re-open (or click **Re-parse** in `Ctrl+I`) your CSV. Every `,"",` cell renders a subtle **`empty string`** badge in the grid, while unquoted `,,` fields stay blank (`NULL`).
3. **Protected Across Cleaning Macros:** Validation rules and Macros respect preserved `""` cells rather than wiping them.
4. **Insert or Convert Anytime:** Need to turn a blank cell into an explicit `""` empty string? Select the cells, right-click (or open the Command Palette `Ctrl+P`), and run **Empty String** to set the selection to `""`.
5. **Verbatim Save:** Pressing `Ctrl+S` writes preserved cells back as `,"",` and blank cells back as `,,`.

> Tip: PostgreSQL `COPY ... WITH (FORMAT csv)` uses RFC 4180 quote doubling (`""`) by default, while `COPY` text format or MySQL `LOAD DATA INFILE` often uses backslash escaping (`\"`). You can switch **Escape Standard** between **RFC 4180 (`""`)** and **Backslash (`\"`)** directly in **File Info** (`Ctrl+I`).

## Fixing the 4 Other Classic PostgreSQL `COPY` CSV Errors

While you have the file open in NanoCell, you can eliminate the other common `psql \copy` failures in one pass:

### 1. `ERROR: literal "NULL" / "N/A" invalid input syntax for type numeric`
Legacy exports often write literal `"NULL"`, `"N/A"`, `"NaN"`, or `"#N/A"` strings into numeric or date columns. Run **Standardize Null Values** in the **Macros** drawer (`Ctrl+Shift+M` / `Ctrl+Shift+P`) to convert placeholder tokens into true unquoted `,,` fields (`NULL` in PostgreSQL).

### 2. `ERROR: extra data after last expected column` or `unterminated CSV quoted field`
Caused by unescaped double quotes, stray commas, or embedded line breaks—or opening a semicolon `;` file with a `,` delimiter. Check **File Info** (`Ctrl+I`) to confirm delimiter/encoding, look for purple RFC 4180 highlight badges in the grid, or run **Replace Line Returns by Pipe** / **Replace Double Quotes by Single** in `Ctrl+Shift+M`. See our [RFC 4180 Quoting & Newlines Guide](/article/rfc-4180-csv-standard-quotes-newlines-guide.html).

### 3. `ERROR: invalid byte sequence for encoding "UTF8": 0xe9 ...`
Your CSV was exported as `Windows-1252` or `ISO-8859-15` instead of `UTF-8`. Open **File Info** (`Ctrl+I`), switch the save encoding to **UTF-8** (with **BOM** toggled **Off** for PostgreSQL), and press `Ctrl+S`. See [Fix Garbled CSV Encoding & Delimiters](/article/fix-csv-encoding-and-delimiters.html) and [UTF-8 BOM vs No BOM](/article/csv-utf-8-bom-vs-no-bom-and-line-endings.html).

### 4. Dirty Column Headers (`"First Name"`, `"2026 Plan"`, Duplicate `"Status"`)
Press `Ctrl+Shift+H` (**Headers & SQL Compliance**) to normalize column names to lowercase `snake_case`, prefix leading digits (`_2026_plan`), strip accents, and deduplicate column names (`status`, `status_c5`).

## Clean PostgreSQL `\copy` Template

```sql
\copy staging_customers (
  customer_id,
  first_name,
  montant_eur,
  _2026_plan,
  status,
  status_c6,
  middle_name,
  signup_date,
  notes
)
FROM 'postgres-copy-pitfalls-clean.csv'
WITH (
  FORMAT csv,
  HEADER true,
  DELIMITER ',',
  QUOTE '"',
  ESCAPE '"',
  NULL '',
  ENCODING 'UTF8'
);
```

Want to practice on a real broken file containing `,,` vs `,"",`, dirty headers, `N/A` tokens, European numbers, and duplicate rows? [Open the Postgres Pitfalls Sample CSV in NanoCell](/app/?sample=postgres-copy-pitfalls.csv), or read the full [SQL Database CSV Cleaning Pillar Guide](/article/clean-csv-for-sql-database-import.html).
