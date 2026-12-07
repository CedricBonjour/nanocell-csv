---
metaTitle: "Transpose, Deduplicate & Reshape CSVs Offline — NanoCell"
description: "Transpose CSV rows and columns, remove duplicate rows, trim empty rows/columns, expand series, and copy distinct values offline."
category: workflows
tags: [transpose csv, remove duplicates csv, reshape csv, trim empty rows, distinct values]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-transpose-deduplicate-and-reshape-csv-offline.webp"
ogAlt: "NanoCell CSV Remove Duplicate Rows preview linking each duplicate row back to its matching original row index"
sampleCsv: "base-sample.csv"
sampleLabel: "Try Reshaping Sample CSV"
ctaTitle: "Reshape Messy CSV Tables Without Formulas or Scripts"
ctaBody: "Transpose matrices, strip duplicate rows, trim empty margins, and shift columns locally in your browser with full multi-step undo."
related: [filter-and-search-csv-files-regex-offline, convert-csv-to-json-markdown-tsv-offline, keyboard-first-csv-editing-shortcuts-cheat-sheet]
priority: "0.7"
faq:
  - q: "How do I transpose a CSV file (swap rows and columns) offline?"
    a: "Open the CSV in NanoCell, select a range (or leave a single cell selected to transpose the entire sheet), and press Ctrl+Shift+T (or run Transpose from the Command Palette Ctrl+P)."
  - q: "How does NanoCell remove duplicate rows without damaging non-duplicate data?"
    a: "Run Remove Duplicate Rows in the Macros drawer (Ctrl+Shift+M). NanoCell detects exact duplicate rows, links each one to its original row index in a diff preview, and lets you confirm before removing."
  - q: "How do I strip trailing blank rows and completely empty columns from a CSV export?"
    a: "Press Ctrl+Alt+T (or run Trim Empty Rows & Columns in the Macros drawer) to detect and remove completely empty rows and columns across the sheet in one undoable step."
  - q: "Can I extract unique values from a CSV column without writing Python?"
    a: "Yes. Select the column or range, right-click, and click Copy Distinct Values (or run it in Ctrl+P) to copy unique values one per line to your clipboard."
---
# How to Transpose, Deduplicate, and Reshape CSV Files Locally

![NanoCell CSV Remove Duplicate Rows preview linking each duplicate row back to its matching original row index](/screenshot/nanocell-screenshot-transpose-deduplicate-and-reshape-csv-offline.webp)

> Vendor exports often arrive upside-down (months across columns instead of rows), padded with trailing empty columns, or bloated with exact duplicate rows. Learn how to reshape CSVs cleanly without Excel formulas or Python scripts.

Structural CSV cleanup usually forces people into clunky Excel `TRANSPOSE()` array formulas (which corrupt leading zeros along the way) or throwing together a Pandas script just to drop duplicate rows and blank trailing columns.

[NanoCell CSV](https://www.nanocell-csv.com/) includes built-in table reshaping commands that keep every cell verbatim and support full `Ctrl+Z` undo.

## 6 Essential CSV Reshaping Operations

### 1. Matrix Transposition (`Ctrl+Shift+T`)
When a human-readable report puts metrics down Column A and dates across Row 1, databases reject it until you flip rows and columns:
- **Whole Sheet:** Leave a single cell selected and press `Ctrl+Shift+T` (or run **Transpose** in the Command Palette `Ctrl+P`).
- **Selection Only:** Highlight a sub-block and press `Ctrl+Shift+T` to transpose just that range.

### 2. Remove Exact Duplicate Rows (`Ctrl+Shift+M`)
Open the **Macros** drawer (`Ctrl+Shift+M` / `Ctrl+Shift+P`) and click **Remove Duplicate Rows**. Instead of deleting silently, NanoCell lists every duplicate row alongside its matching original row index (`dupOfY`) so you can review and apply in one undoable click.

### 3. Trim Completely Empty Rows & Columns (`Ctrl+Alt+T`)
Spreadsheet exports frequently pad files with trailing `,,,,` columns or blank separator lines. Press `Ctrl+Alt+T` (**Trim Empty Rows & Columns**) to preview and strip every completely empty row and column across the table.

### 4. Shift & Insert Rows or Columns by Keyboard
Reordering columns or inserting staging fields takes four keystrokes—no cut-and-paste juggling:
- **Shift Row / Column:** `Alt+ArrowUp` / `Alt+ArrowDown` / `Alt+ArrowLeft` / `Alt+ArrowRight`
- **Insert Row / Column (4-Way):** `Shift+Alt+ArrowUp` / `ArrowDown` / `ArrowLeft` / `ArrowRight`
- **Duplicate Row / Column:** Run **Duplicate Row** or **Duplicate Col** from the right-click context menu or Command Palette (`Ctrl+P`).

### 5. Series Auto-Expansion (`Ctrl+E`) & Rounding (`Ctrl+$`)
- Select a cell or starting pattern and expand down across your selection with **Expand Row** (`Ctrl+E`).
- Round numeric selections cleanly to 2 decimal places (`Ctrl+$`) or whole integers (via Context Menu &rarr; **Format** or `Ctrl+P`).
- Stamp today's ISO date (`YYYY-MM-DD`) into any cell instantly with `Ctrl+;`.

### 6. Copy Distinct Values from Any Column
Need the unique list of countries, statuses, or SKUs from a 5,000-row column? Select the column, **right-click &rarr; Copy Distinct Values** (or press `Ctrl+P` &rarr; `Copy Distinct Values`), and NanoCell puts one deduplicated value per line on your clipboard.

Try these reshaping tools on our [Base Sample CSV](/app/?sample=base-sample.csv), or combine them with [Regex Filtering & Row Extraction](/article/filter-and-search-csv-files-regex-offline.html) and [Multi-Format Export (JSON, Markdown, TSV)](/article/convert-csv-to-json-markdown-tsv-offline.html).
