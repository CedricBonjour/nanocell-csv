---
metaTitle: "Clean & Prepare CSV Files for SQL Imports — NanoCell CSV"
description: "Fix dirty headers, EU decimal commas, currency symbols, NULLs, and unescaped quotes in CSVs before running PostgreSQL COPY, MySQL LOAD DATA, or BigQuery."
category: sql-cleaning
tags: [sql csv import, postgresql copy, mysql load data, data cleaning, macros]
datePublished: "2026-10-29"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-clean-csv-for-sql-database-import.webp"
ogAlt: "NanoCell CSV Headers and SQL Compliance preview turning Montant (€), 2026 Plan, and duplicate Status columns into snake_case SQL identifiers"
sampleCsv: "postgres-copy-pitfalls.csv"
sampleLabel: "Clean Sample SQL CSV Live"
ctaTitle: "Make Your Next CSV SQL-Ready in Seconds"
ctaBody: "Sanitize headers, locale numbers, currencies, dates, NULLs, and RFC 4180 quotes locally in your browser—with live diff previews and atomic undo."
related: [postgresql-copy-csv-null-vs-empty-string, normalize-european-numbers-and-currency-in-csv, clean-csv-for-bigquery-snowflake-duckdb-pandas]
priority: "0.8"
faq:
  - q: "How do I fix 'extra data after last expected column' during a SQL CSV import?"
    a: "That error is usually caused by unescaped commas, stray double quotes, or embedded line breaks inside text cells, or a delimiter mismatch. Open the file in NanoCell CSV to visually inspect purple non-compliant cells, sanitize quotes/newlines in the Macros drawer, and save as strict RFC 4180."
  - q: "How does NanoCell sanitize column headers for PostgreSQL, MySQL, and Snowflake?"
    a: "Press Ctrl+Shift+H (Headers & SQL Compliance) to convert headers to lowercase snake_case, strip accents and currency symbols, prefix leading digits with an underscore, and disambiguate duplicate header names by column index."
  - q: "Can NanoCell preserve NULL (,,) vs empty string (\"\") for PostgreSQL COPY?"
    a: "Yes. Enable Empty String (\"\") per file in File Info (Ctrl+I) or set Preserve quoted empty strings (\"\") as your global default under Settings -> CSV File Defaults (Ctrl+,). Unquoted ,, stays NULL, while \"\" displays an empty string badge and round-trips safely."
  - q: "Can I save recurring cleanup steps as a one-click macro?"
    a: "Yes. Open the Macros drawer (Ctrl+Shift+M) to chain any sequence of NanoCell's 19 cleaning rules into a reusable Multi-Step macro that previews every change and supports single-step Ctrl+Z undo."
---
# Clean and Prepare Messy CSV Files for SQL Database Imports

![NanoCell CSV Headers and SQL Compliance preview turning Montant (€), 2026 Plan, and duplicate Status columns into snake_case SQL identifiers](/screenshot/nanocell-screenshot-clean-csv-for-sql-database-import.webp)

> Database `COPY` and CSV import pipelines fail constantly due to dirty column headers, European decimal commas, currency symbols, `NULL` strings, and unescaped quotes. Learn how to sanitize messy CSV exports for SQL in seconds with NanoCell CSV.

Anyone who has run `COPY table FROM 'export.csv' WITH (FORMAT csv, HEADER true)` in PostgreSQL, `LOAD DATA LOCAL INFILE` in MySQL, or loaded a vendor file into BigQuery, Snowflake, DuckDB, or Supabase knows the pain: **real-world CSV exports are almost never database-ready**.

Instead of writing throwaway Python scripts or wrestling with brittle regular expressions for every one-off file, [NanoCell CSV](https://www.nanocell-csv.com/) includes a unified **Macros** drawer (`Ctrl+Shift+M`, with **Single-Step** rules also reachable via `Ctrl+Shift+P` and reusable **Multi-Step** pipelines) designed specifically to make messy CSVs SQL-ready in a single click.

## Before & After: Turning a Vendor Export into SQL-Ready CSV

| Messy Vendor Export | SQL-Ready Output | NanoCell Rule |
| :--- | :--- | :--- |
| `"First Name"`, `"Montant (€)"`, `"2026 Plan"`, `"Status"`, `"Status"` | `first_name`, `montant`, `_2026_plan`, `status`, `status_c5` | **Headers & SQL Compliance** (`Ctrl+Shift+H`) |
| `1.234,56`, `1'250.-`, `(450,00)` | `1234.56`, `1250.00`, `-450.00` | **Format Numbers** |
| `"€1.234,56"`, `"CHF 4'500.-"` | `1234.56` + `EUR`, `4500.00` + `CHF` | **Format & Split Currency** |
| `03/04/2026`, `Yes`, `1`, `On` | `2026-03-04`, `true` | **Format Dates** & **Format Booleans** |
| `NULL`, `#N/A`, `NaN`, `#REF!` | Empty CSV field (`,,`) | **Standardize Null Values** |
| `"Line 1\nLine 2"`, `Said "hi"` | `Line 1|Line 2`, `Said 'hi'` | **Replace Line Returns** / **Double Quotes** |

<div class="article-live-widget">
  <nc-live-validation-pane theme="nord" height="340"></nc-live-validation-pane>
</div>

## The 6 Most Common SQL CSV Import Errors (and How to Fix Them)

### 1. Dirty Column Headers with Spaces, Accents & Duplicates (`Ctrl+Shift+H`)

Vendor exports frequently contain headers like `"First Name"`, `"Montant (€)"`, `"2026 Forecast"`, or duplicate `"Status"` columns that require awkward double-quoting in SQL queries or fail schema validation outright (`ERROR: column "..." specified more than once`).

Press `Ctrl+Shift+H` (or run **Headers & SQL Compliance** in the **Macros** drawer, `Ctrl+Shift+M`) to automatically:
- Convert headers to lowercase `snake_case` (`"First Name"` &rarr; `first_name`)
- Strip accents and diacritics (`"Montant (€)"` &rarr; `montant`)
- Prefix leading digits (`"2026 Forecast"` &rarr; `_2026_forecast`)
- Disambiguate duplicate column names by column index (`status`, `status_c5`)

### 2. European Decimal Commas, Thousand Separators & Accounting Negatives

Databases reject `invalid input syntax for type numeric: "1.234,56"`. Financial exports mix US/EU thousand separators (`1,234.56` or `1.234,56`), Swiss apostrophes and dash cents (`1'234.–`), and parenthesized accounting negatives `(45.00)`.

Run **Format Numbers** in the **Macros** drawer (`Ctrl+Shift+M` / `Ctrl+Shift+P`) to normalize all locale number formats across a column or sheet into clean, SQL-compliant dot-decimal strings—or check our dedicated guide on [normalizing European numbers and currencies](/article/normalize-european-numbers-and-currency-in-csv.html).

### 3. Currency Symbols Mixed Inside Numeric Columns

When a price column contains values like `"$1,250.00"`, `"19,99 €"`, or `"CHF 85.50"`, numeric ingestion fails.

NanoCell's **Format & Split Currency** rule detects 80+ currency symbols and ISO codes across 37 currencies, formats the numeric values to two decimal places (`1250.00`), and automatically **splits the ISO-4217 currency code (`USD`, `EUR`, `CHF`) into a newly inserted companion column** (or use **Format Currency (No Split)** to keep the normalized ISO-4217 code inline in the same cell, e.g. `1250.00 USD`).

### 4. Mixed Date Formats (`MM/DD/YYYY`, `DD.MM.YYYY`) & Booleans

SQL `DATE` columns expect ISO-8601 `YYYY-MM-DD` (otherwise PostgreSQL throws `date/time field value out of range`). NanoCell's **Format Dates** rule analyzes the column to detect unambiguous regional date formats and converts every cell to `YYYY-MM-DD`. Similarly, **Format Booleans** standardizes `Yes/No`, `Y/N`, `1/0`, and `On/Off` into `true` and `false` by default (configurable across 10 target formats in Settings).

Need to verify that every row in a date or number column actually conforms before loading? Use the [Cumulative Filter Drawer (`Ctrl+Q`)](/article/filter-and-search-csv-files-regex-offline.html) with **Invalid date** or **Not a number** to isolate bad rows in seconds.

### 5. Placeholder `NULL` Tokens, Quoted Empty Strings (`""`) & Duplicate Rows

Exports from legacy systems and spreadsheets often litter empty fields with literal strings like `NULL`, `N/A`, `#N/A`, `NaN`, `None`, `undefined`, `#REF!`, or `#VALUE!`, plus cells containing only invisible whitespace or zero-width characters.

Use **Standardize Null Values** and **Clean Empty Cells** in the **Macros** drawer (`Ctrl+Shift+M` / `Ctrl+Shift+P`) to clear placeholder tokens to true empty CSV fields (`,,`), and **Remove Duplicate Rows** to strip exact duplicate records before ingestion.

Need to preserve the difference between an unquoted empty field (`,,` &rarr; SQL `NULL`) and a quoted empty string (`,"",` &rarr; SQL `''`) for PostgreSQL `COPY ... WITH (FORMAT csv)`? Enable **Empty String ("")** per file in **File Info** (`Ctrl+I`, then **Re-parse**) or set **Preserve quoted empty strings ("")** under **Settings &rarr; CSV File Defaults** (`Ctrl+,`). Read our dedicated walkthrough on [PostgreSQL COPY `NULL` vs. empty string (`""`)](/article/postgresql-copy-csv-null-vs-empty-string.html).

### 6. Embedded Newlines, Unescaped Quotes & Strict RFC 4180 Compliance

Unescaped double quotes (`"`), embedded line breaks (`\n`), or stray commas inside text fields trigger `extra data after last expected column` and `unterminated CSV quoted field` errors:

- **Visual Linting:** NanoCell highlights cells containing embedded line returns, double quotes, or commas in purple right in the grid.
- **1-Click Field Sanitizers:** Replace embedded line returns with `|`, double quotes (`"`) with single quotes (`'`), or text commas with `-` (or `;`, `|`, `/`, `_`, `:`).
- **Escape Standard & Newline Save Guard:** Switch between **RFC 4180 (`""`)** and **Backslash (`\"`)** escaping in **File Info** (`Ctrl+I`), and turn off **Line Returns on Save** to abort saving—with exact `(Row, Col)` coordinates—if any cell still contains an embedded newline. See our [RFC 4180 CSV Standard Guide](/article/rfc-4180-csv-standard-quotes-newlines-guide.html).

## Copy-Paste Database Import Commands (Once Your CSV Is Clean)

```sql
-- PostgreSQL (client-side \copy)
\copy staging_orders FROM 'clean_orders.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8');

-- MySQL
LOAD DATA LOCAL INFILE 'clean_orders.csv'
INTO TABLE staging_orders
CHARACTER SET utf8mb4
FIELDS TERMINATED BY ',' OPTIONALLY ENCLOSED BY '"'
LINES TERMINATED BY '\r\n'
IGNORE 1 LINES;
```

Working with Snowflake, BigQuery, DuckDB, or Pandas? Check our companion guide on [cleaning CSV files for BigQuery, Snowflake, DuckDB, and Pandas](/article/clean-csv-for-bigquery-snowflake-duckdb-pandas.html).

## Automate Recurring Vendor Exports with Cleanup Macros (`Ctrl+Shift+M`)

If you receive the same messy report every week, open the **Macros** drawer (`Ctrl+Shift+M`), chain your validation steps (*Headers & SQL Compliance* &rarr; *Standardize Null Values* &rarr; *Format Numbers* &rarr; *Format Dates* &rarr; *Remove Duplicate Rows*), and run the entire pipeline in one undoable keystroke. See [Automating CSV Cleanup with Reusable Macros](/article/automate-csv-cleaning-with-reusable-macros.html) for ready-to-use recipes, or test everything hands-on with our [SQL Pitfalls Sample CSV](/app/?sample=postgres-copy-pitfalls.csv).
