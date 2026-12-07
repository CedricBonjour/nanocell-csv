---
metaTitle: "Convert CSV to JSON, Markdown & TSV Offline — NanoCell"
description: "Convert CSV to JSON, GitHub Markdown tables, TSV, or HTML locally without uploading sensitive data to online converter sites."
category: workflows
tags: [csv to json, csv to markdown, csv to tsv, offline converter, copy distinct]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-convert-csv-to-json-markdown-tsv-offline.webp"
ogAlt: "NanoCell CSV right-click selection context menu showing multi-format Copy options for TSV, JSON, Markdown, CSV, and Distinct Values"
sampleCsv: "base-sample.csv"
sampleLabel: "Try Export Formats with Sample"
ctaTitle: "Convert CSV Without Uploading a Single Byte"
ctaBody: "Export full sheets or copy cell selections as JSON, GitHub Markdown, TSV, or HTML right in your browser—100% offline."
related: [filter-and-search-csv-files-regex-offline, transpose-deduplicate-and-reshape-csv-offline, fix-csv-encoding-and-delimiters]
priority: "0.8"
faq:
  - q: "How do I convert a CSV to a GitHub Markdown table offline?"
    a: "Open your CSV in NanoCell, press Ctrl+P (or Ctrl+K) to open the Command Palette, and run Export as Markdown—or select a cell range, right-click, and choose Copy as Markdown to paste straight into GitHub or Notion."
  - q: "Can I convert only a filtered subset of rows to JSON or Markdown?"
    a: "Yes. Filter your rows with Ctrl+Q, click Extract Filtered to New Sheet, and then run Export as JSON or Export as Markdown on the extracted sheet."
  - q: "Does NanoCell's CSV-to-JSON converter keep leading zeros and long IDs as strings?"
    a: "Yes. Because NanoCell treats every cell as verbatim text rather than auto-casting types, postal codes like 02138 and 64-bit IDs remain exact strings in exported JSON."
  - q: "How do I copy unique values from a single CSV column?"
    a: "Select the column or cell range, right-click (or open the Command Palette Ctrl+P), and choose Copy Distinct Values. NanoCell copies deduplicated values one per line to your clipboard."
---
# How to Convert CSV to JSON, GitHub Markdown, TSV, or HTML Offline

![NanoCell CSV right-click selection context menu showing multi-format Copy options for TSV, JSON, Markdown, CSV, and Distinct Values](/screenshot/nanocell-screenshot-convert-csv-to-json-markdown-tsv-offline.webp)

> Search "CSV to Markdown" or "CSV to JSON" and most top results are ad-packed web apps that upload your file to a remote server. Learn how to convert, copy, and dialect-switch CSVs 100% locally in NanoCell CSV.

Developers convert CSVs constantly: pasting benchmark rows into a GitHub pull request as a Markdown table, turning a vendor spreadsheet into pretty-printed JSON for an API fixture, switching a European semicolon CSV to comma or `TAB` (`.tsv`), or grabbing unique values from a column for a SQL `IN (...)` clause.

Doing that on random online converter websites leaks raw data. With [NanoCell CSV](https://www.nanocell-csv.com/), every export and clipboard conversion runs **entirely client-side** in your browser or offline Desktop PWA.

## All Export & Clipboard Formats in NanoCell CSV

| Format | Sheet Export | Selection Copy |
| :--- | :--- | :--- |
| **JSON** | **Export as JSON** (`.json`) | **Copy as JSON** |
| **GitHub Markdown** | **Export as Markdown** (`.md`) | **Copy as Markdown** |
| **TSV** (`\t`) | **Export as TSV** (`.tsv`) | **Copy as TSV** |
| **RFC 4180 CSV** | **Save / Save As** (`Ctrl+S` / `Ctrl+Shift+S`) | **Copy as CSV** |
| **HTML Table** | — | **Copy as HTML** |
| **Distinct Lines** | — | **Copy Distinct Values** |

## Step-by-Step: Converting Without Uploading Data

### 1. Export an Entire Sheet (`Ctrl+P` / `Ctrl+K`)
1. Open your `.csv` or `.tsv` file in [NanoCell CSV Editor](https://www.nanocell-csv.com/app/) (even if it uses semicolons `;`, pipes `|`, or `Windows-1252` encoding—NanoCell auto-detects the dialect).
2. Confirm whether row 1 is a header (`Ctrl+B` toggles **Header Row** on or off).
3. Press `Ctrl+P` (or `Ctrl+K`) to open the fuzzy **Command Palette** and type `export`:
   - Choose **Export as JSON** for an array of header-keyed objects preserving verbatim strings (leading zeros and 64-bit IDs never turn into rounded floats).
   - Choose **Export as Markdown** for an aligned GitHub-Flavored Markdown table (`| col | ... |`).
   - Choose **Export as TSV** for tab-delimited output.

### 2. Copy a Specific Range Right from the Grid (Right-Click Menu)
Often you don't want the whole 5,000-row table—you just want 8 rows for a pull request description:
1. Select the cells or columns you want (or filter first with `Ctrl+Q` and **Extract Filtered to New Sheet**).
2. **Right-click** inside the selection to open NanoCell's context menu.
3. Choose **Copy as Markdown**, **Copy as JSON**, **Copy as HTML**, **Copy as TSV**, **Copy as CSV**, or **Copy Distinct Values**.

> Tip: Under **Settings** (`Ctrl+,`), toggle **Include Headers on Copy** if you want clipboard exports of cell selections to automatically prepend column headers.

### 3. Convert Semicolon (`;`), Pipe (`|`), or `Shift-JIS` CSVs to UTF-8 Comma CSV
Need to convert a European semicolon file or legacy `Windows-1252` extract to clean `UTF-8` comma CSV?
1. Press `Ctrl+I` to open **File Info**.
2. Under **Read & Write Settings**, click **Edit**, set **Encoding** to `UTF-8` and **Delimiter** to `Comma (,)`.
3. Press `Ctrl+S` (or `Ctrl+Shift+S` for **Save As**)—or run **Save with Defaults** in the Command Palette (`Ctrl+P`).

Want to test exporting right now? [Open our Base Sample CSV in NanoCell](/app/?sample=base-sample.csv), or read our guides on [filtering and extracting CSV rows offline](/article/filter-and-search-csv-files-regex-offline.html) and [transposing & deduplicating CSV tables](/article/transpose-deduplicate-and-reshape-csv-offline.html).
