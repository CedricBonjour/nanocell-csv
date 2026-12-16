---
metaTitle: "Clean CSVs for BigQuery, Snowflake, DuckDB & Pandas — NanoCell"
description: "Fix BigQuery 'Too many values', Snowflake COPY INTO casts, and Pandas ParserError—and preview multi-GB CSVs in O(1) before loading."
category: sql-cleaning
tags: [bigquery csv, snowflake copy into, duckdb, pandas parsererror, etl]
datePublished: "2026-12-06"
dateModified: "2026-12-07"
ogImage: "/article-assets/csv-data-atlas-pillar.webp"
ogAlt: "Illustration of CSV files supporting data engineering, data science, and databases like Atlas"
sampleCsv: "postgres-copy-pitfalls.csv"
sampleLabel: "Open Warehouse Pitfalls CSV"
ctaTitle: "Debug CSV Ingestion Errors Before Touching SQL or Python"
ctaBody: "Inspect multi-GB schemas in milliseconds, fix dirty headers, decimal commas, and quotes, and validate RFC 4180 compliance offline."
related: [automate-csv-cleaning-with-reusable-macros, open-large-csv-files, postgresql-copy-csv-null-vs-empty-string]
priority: "0.7"
faq:
  - q: "How do I fix Google BigQuery 'Too many values in row' when loading a CSV?"
    a: "This error happens when a cell contains an unescaped comma, stray quote, or unquoted newline—or when the wrong delimiter (semicolon vs comma) is used. Open the file in NanoCell CSV to verify delimiter/encoding (Ctrl+I) and spot purple RFC 4180 highlight cells."
  - q: "Why does Snowflake COPY INTO fail with 'Cast failed for column' on numeric or date fields?"
    a: "Snowflake rejects European decimal commas (1.234,56), currency symbols ($1,250.00), literal 'N/A' tokens, or non-ISO dates. Clean them in NanoCell's Macros drawer (Ctrl+Shift+M) or stage as VARCHAR first."
  - q: "How can I inspect a 5 GB CSV before loading it into DuckDB or Pandas?"
    a: "Drop the 5 GB file into NanoCell CSV. Its O(1) Web Worker interval sampler previews the header, evenly spaced sample rows, and footer in milliseconds without consuming RAM—showing you exact column names, delimiter, encoding, and edge cases. If you need to inspect rows between the sample slices, click Load Full File to stream every row on demand from disk in Read-Only mode."
  - q: "How do I fix Pandas 'ParserError: Error tokenizing data'?"
    a: "Check for wrong separator (e.g. sep=';'), unescaped quotes, or encoding mismatch (e.g. Windows-1252 or UTF-16). NanoCell auto-detects 7 encodings and 4 delimiters on open so you see the exact file dialect immediately."
---
# Cleaning CSV Files for BigQuery, Snowflake, DuckDB & Pandas

![Illustration of CSV files supporting data engineering, data science, and databases like Atlas](/article-assets/csv-data-atlas-pillar.webp)

> Cloud warehouses and Python notebooks fail on the exact same CSV quirks: `Too many values in row`, `Cast failed for column`, `ParserError: Error tokenizing data`, and mismatched `sep`/`encoding` guesses. Here is how to inspect and fix CSVs locally before ingestion.

Whether you are loading into **Google BigQuery**, staging files in **Snowflake**, querying with **DuckDB**, or reading data in **Pandas**, debugging a failed ingestion job is slow when you cannot see the file's raw dialect, headers, and malformed cells clearly.

[NanoCell CSV](https://www.nanocell-csv.com/) acts as the fast local pre-flight workbench right in front of your warehouse or Python workflow:
- **For multi-gigabyte extracts (1 GB–20 GB+):** Instant `O(1)` preview—plus one-click **Load Full File** disk streaming when you need every row—reveals headers, delimiter, encoding, and footer completeness in ~50 ms so you pass the exact options to DuckDB, Pandas, or `COPY INTO` on the first try.
- **For editable vendor/staging files:** One-click cleaning macros fix dirty headers, EU numbers, currencies, `NULL` tokens, and RFC 4180 quotes before upload.

## Platform-by-Platform Failure Matrix

| Engine | Classic Failure Message | Fix in NanoCell |
| :--- | :--- | :--- |
| **BigQuery** | `Too many values in row` | Inspect purple RFC 4180 highlights; run **Replace Line Returns** or disable **Line Returns on Save**; confirm `,` in `Ctrl+I` |
| **BigQuery** | `Could not parse 'N/A' as INT64/FLOAT64` | Run **Standardize Null Values** (`Ctrl+Shift+M`) |
| **Snowflake** | `Number of columns in file does not match table` | Press `Ctrl+Shift+H` (**Headers & SQL**) & `Ctrl+Alt+T` (**Trim Empty Rows & Columns**) |
| **Snowflake** | `Cast failed for column` (`DATE` / `NUMBER`) | Run **Format Dates**, **Format Numbers**, or **Format & Split Currency** |
| **Pandas** | `ParserError: Error tokenizing data` / `UnicodeDecodeError` | Read exact detected delimiter & encoding in **File Info** (`Ctrl+I`) |
| **DuckDB** | `Invalid Input Error` in `read_csv` | Audit outliers with **Filter Rows** (`Ctrl+Q` &rarr; **Not a number** / **Invalid date**) |

## Step 1: Instant `O(1)` Pre-Flight Check for Massive Exports

![NanoCell CSV sampling a 4.62 GB warehouse events export with File Info displaying UTF-8 encoding, comma delimiter, and LF line endings](/screenshot/nanocell-screenshot-clean-csv-for-bigquery-snowflake-duckdb-pandas.webp)

Before launching a warehouse load or notebook on a multi-gigabyte CSV:
1. Drag the file into [NanoCell CSV](https://www.nanocell-csv.com/app/)—it opens in safe **View-Only** mode in milliseconds via [O(1) interval sampling](/article/open-large-csv-files.html) (and you can click **Load Full File** anytime to stream every row on demand from disk in Read-Only mode).
2. Press `Ctrl+I` (**File Info**) to read the exact detected **Encoding**, **Delimiter**, **BOM**, and **Line Ending** (`CRLF` vs `LF`).
3. Plug those verified parameters straight into DuckDB or Pandas:

```python
# Parameters verified in NanoCell File Info (Ctrl+I)
import pandas as pd
df = pd.read_csv("export.csv", sep=";", encoding="cp1252", dtype={"zip_code": str})
```

```sql
-- Snowflake verified file format
COPY INTO analytics.raw_orders
FROM @my_stage/clean_orders.csv
FILE_FORMAT = (
  TYPE = 'CSV'
  FIELD_DELIMITER = ','
  FIELD_OPTIONALLY_ENCLOSED_BY = '"'
  SKIP_HEADER = 1
  NULL_IF = ('', 'NULL')
);
```

## Step 2: Sanitize Editable Vendor Drops in One Pass

For smaller staging CSVs under your editable threshold, clean the entire file in NanoCell's **Macros** drawer (`Ctrl+Shift+M`) before uploading to GCS/S3:
1. `Ctrl+Shift+H` — Sanitize headers to lowercase `snake_case` with zero duplicate names.
2. **Standardize Null Values** — Clear `NULL`, `N/A`, `#N/A`, `NaN`, `None`, and `#REF!`.
3. **Format Numbers** / **Format & Split Currency** / **Format Dates** — Normalize EU decimals, accounting negatives, currencies, and dates (`YYYY-MM-DD`).
4. **Filter QA (`Ctrl+Q`)** — Verify zero remaining **Invalid date** or **Not a number** rows.

Test the entire pipeline on our [Warehouse Pitfalls Sample CSV](/app/?sample=postgres-copy-pitfalls.csv), or dive deeper into our [SQL Database CSV Cleaning Pillar](/article/clean-csv-for-sql-database-import.html) and [Reusable Cleanup Macros Guide](/article/automate-csv-cleaning-with-reusable-macros.html).
