---
metaTitle: "Keyboard-First CSV Editing & Shortcuts Guide — NanoCell"
description: "Edit, filter, clean, transpose, and export CSV files without touching the mouse using NanoCell's fuzzy Command Palette and keyboard shortcuts."
category: workflows
tags: [csv keyboard shortcuts, command palette, keyboard csv editor, productivity]
datePublished: "2026-12-06"
dateModified: "2026-12-07"
ogImage: "/screenshot/nanocell-screenshot-keyboard-first-csv-editing-shortcuts-cheat-sheet.webp"
ogAlt: "NanoCell CSV fuzzy Command Palette showing keyboard shortcuts for Shift Row Up, Delete Row, Insert Row, and Toggle Header Row"
sampleCsv: "base-sample.csv"
sampleLabel: "Practice Shortcuts on Sample CSV"
ctaTitle: "Edit CSVs at Keyboard Speed"
ctaBody: "Open NanoCell's fuzzy Command Palette (Ctrl+P or Ctrl+K) and run any transform, export, filter, or dialect switch in milliseconds."
related: [filter-and-search-csv-files-regex-offline, transpose-deduplicate-and-reshape-csv-offline, convert-csv-to-json-markdown-tsv-offline]
priority: "0.7"
faq:
  - q: "How do I open the fuzzy Command Palette in NanoCell CSV?"
    a: "Press Ctrl+P or Ctrl+K (Cmd+P / Cmd+K on macOS) anywhere in NanoCell to fuzzy-search every command, validation rule, dialect switch, and export action."
  - q: "How do I edit multi-line cells without leaving the keyboard?"
    a: "Select any cell and press Alt+Enter to open the Multi-Line Cell Inspector & Editor dialog."
  - q: "Can I jump directly to a specific cell coordinate or value occurrence?"
    a: "Yes. Press Ctrl+G to jump to any coordinate, or press Ctrl+D / Ctrl+Shift+D to jump to the next or previous occurrence of the current cell value."
  - q: "How do I access Single-Step validation rules directly?"
    a: "Press Ctrl+Shift+P to jump straight to Single-Step cleaning rules, or Ctrl+Shift+M to open the full Macros drawer (Multi-Step & Single-Step)."
---
# Keyboard-First CSV Editing: Command Palette & Shortcuts Cheat Sheet

![NanoCell CSV fuzzy Command Palette showing keyboard shortcuts for Shift Row Up, Delete Row, Insert Row, and Toggle Header Row](/screenshot/nanocell-screenshot-keyboard-first-csv-editing-shortcuts-cheat-sheet.webp)

> Everything in NanoCell CSV is built for keyboard-first workflows—from fuzzy-searching 60+ commands with `Ctrl+P` to shifting columns, stacking regex filters, and running SQL cleanups without lifting your hands.

Slow mouse menus make cleaning tabular files tedious. Like modern code editors, [NanoCell CSV](https://www.nanocell-csv.com/) puts a **fuzzy Command Palette** (`Ctrl+P` or `Ctrl+K`) at the center of the editor so you never have to hunt through nested ribbons.

## Try the Fuzzy Command Palette Live

Type `sql`, `currency`, `utf`, `transpose`, or `markdown` below to preview how NanoCell's live Command Palette filters actions:

<div class="article-live-widget">
  <nc-live-command-palette theme="nord" height="340"></nc-live-command-palette>
</div>

## Complete NanoCell CSV Keyboard Shortcuts Reference

*(On macOS, `Cmd` works alongside `Ctrl` for app commands.)*

### Files, Dialect & Workspace

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+P` / `Ctrl+K` | **Command Palette** (fuzzy-search commands, rules, dialects & exports) |
| `Ctrl+O` / `Ctrl+N` | **Open File / New Sheet** |
| `Ctrl+H` | **Recent Files** (reopen, pin, sort & fuzzy-search local file history with zero byte duplication) |
| `Ctrl+S` / `Ctrl+Shift+S` | **Save / Save As** |
| `Ctrl+R` | **Reload File** from last save |
| `Ctrl+I` | **File Info** (inspect & edit Read & Write / Save-Only dialect, `""` preservation, escape standard, EOL, BOM) |
| `Ctrl+,` | **Settings** (Appearance, File Open, CSV File Defaults, Clipboard & Macros) |
| `Alt+T` / `Ctrl+M` | **Cycle Theme** (7 themes) / **Toggle Menu Bar** |

### Filtering, Search & Navigation

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Q` | **Filter Rows** ([Cumulative Filter Drawer](/article/filter-and-search-csv-files-regex-offline.html)) |
| `Ctrl+F` / `Ctrl+Shift+F` | **Find / Advanced Find & Replace** (regex, whole-cell, column scope) |
| `Ctrl+D` / `Ctrl+Shift+D` | **Next / Previous Occurrence** of cell value |
| `Ctrl+G` | **Go to Coordinate** |
| `Ctrl+L` / `Ctrl+Shift+L` | **Sort Ascending / Descending** on active column |
| `Ctrl+B` / `Ctrl+Alt+F` | **Toggle Header Row** / **Display All Columns** |

### Cleaning Macros & Data Validation

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+M` | **Macros Drawer** (Multi-Step & Single-Step pipelines) |
| `Ctrl+Shift+P` | **Single-Step Cleaning Rules** (cell diff previews) |
| `Ctrl+Shift+H` | **Headers & SQL Compliance** (`snake_case` & duplicate disambiguation) |
| `Ctrl+Alt+T` | **Trim Empty Rows & Columns** |

### Cell Editing, Reshaping & Undo

| Shortcut | Action |
| :--- | :--- |
| `Alt+Enter` | **Inspect / Edit Cell** (multi-line cell dialog) |
| `Ctrl+Shift+T` | **[Transpose](/article/transpose-deduplicate-and-reshape-csv-offline.html)** (selection or whole sheet) |
| `Alt+Arrow` | **Shift Row / Column** (Up, Down, Left, Right) |
| `Shift+Alt+Arrow` | **Insert Row / Column** (4-way) |
| `Ctrl+Backspace` / `Ctrl+Shift+Backspace` | **Delete Row / Delete Column** |
| `Ctrl+E` | **Expand Row** down to selection |
| `Ctrl+$` / `Ctrl+;` | **Round to 2 Decimals** / **Insert Today's ISO Date** |
| `Ctrl+Z` / `Ctrl+Shift+Z` (`Ctrl+Y`) | **Undo / Redo** (atomic across edits & macros) |

## Power-User Tips for the Command Palette

- **Switch Encodings & Delimiters Without Clicking:** Open `Ctrl+P` and type `utf`, `shift`, `semicolon`, `tab`, `bom`, or `lf` to re-parse or change save dialect immediately.
- **Instant Clipboard Conversions:** Select cells, press `Ctrl+P`, and type `copy markdown`, `copy json`, `copy html`, or `copy distinct`—zero mouse required. See [Convert CSV to JSON, Markdown & TSV Offline](/article/convert-csv-to-json-markdown-tsv-offline.html).
- **Jump Back Into Pinned Local Files (`Ctrl+H`):** Press `Ctrl+H` to open the **Recent Files** drawer, pin frequently used datasets to the top, sort by last opened/name/size, or fuzzy-filter—reopening even multi-GB files without copying bytes.

Ready to test these shortcuts? [Open our Base Sample CSV in NanoCell](/app/?sample=base-sample.csv) and press `Ctrl+P`!
