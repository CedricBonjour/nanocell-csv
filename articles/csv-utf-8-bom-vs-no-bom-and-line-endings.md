---
metaTitle: "CSV UTF-8 BOM vs No BOM & CRLF vs LF Guide — NanoCell"
description: "Understand when CSV files need a UTF-8 BOM (EF BB BF) for Excel, when ï»¿ breaks Python/SQL, and how to toggle BOM and CRLF/LF offline."
category: dialects-standards
tags: [utf-8 bom, crlf vs lf, csv line endings, excel utf-8, ï»¿]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-csv-utf-8-bom-vs-no-bom-and-line-endings.webp"
ogAlt: "NanoCell CSV File Info panel inspecting eu_team_utf8_bom.csv with UTF-8 encoding, LF line endings, and Byte Order Mark (BOM) toggle"
sampleCsv: "semicolon-eu-utf8.csv"
sampleLabel: "Inspect BOM & EOL in Sample CSV"
ctaTitle: "Toggle UTF-8 BOM & Line Endings in One Click"
ctaBody: "Inspect detected encoding, Byte Order Mark (BOM), delimiter, and CRLF/LF line endings—and convert cleanly offline in NanoCell CSV."
related: [fix-csv-encoding-and-delimiters, rfc-4180-csv-standard-quotes-newlines-guide, postgresql-copy-csv-null-vs-empty-string]
priority: "0.7"
faq:
  - q: "What is ï»¿ at the beginning of my CSV file?"
    a: "ï»¿ is the Windows-1252 display of the 3-byte UTF-8 Byte Order Mark (0xEF 0xBB 0xBF). It appears when a CSV saved as UTF-8 with BOM is opened by a viewer or parser that doesn't strip the BOM."
  - q: "Should my CSV have a UTF-8 BOM or not?"
    a: "Use UTF-8 without BOM for PostgreSQL COPY, Linux CLI tools, Python/Node scripts, and Git diffs. Use UTF-8 with BOM only when double-clicking the file directly in Microsoft Excel on Windows with non-ASCII characters (accents, CJK, Cyrillic)."
  - q: "Should CSV files use CRLF or LF line endings?"
    a: "RFC 4180 specifies CRLF (\\r\\n), which Windows tools and Excel expect. Unix/macOS tools, Git repositories, and most Linux pipelines prefer LF (\\n). NanoCell preserves the file's original line ending or lets you switch between CRLF and LF in File Info (Ctrl+I)."
  - q: "How do I add or remove a UTF-8 BOM in NanoCell CSV?"
    a: "Press Ctrl+I (File Info) to view BOM status and toggle it under Read & Write Settings, or press Ctrl+P and run Toggle Byte Order Mark (BOM), then save with Ctrl+S."
---
# UTF-8 with BOM vs. Without BOM (and `CRLF` vs. `LF`) in CSV Files

![NanoCell CSV File Info panel inspecting eu_team_utf8_bom.csv with UTF-8 encoding, LF line endings, and Byte Order Mark (BOM) toggle](/screenshot/nanocell-screenshot-csv-utf-8-bom-vs-no-bom-and-line-endings.webp)

> Ever seen `ï»¿id` break a SQL import, or watched Excel mangle `é` and `ü` because a file lacked three invisible bytes? Here is the definitive guide to the UTF-8 Byte Order Mark (`EF BB BF`) and `CRLF` vs `LF` line endings—and how to switch both cleanly in NanoCell CSV.

Two invisible metadata markers at the byte level cause an outsized share of CSV bugs: the **Byte Order Mark (BOM)** at byte `0` and **Line Endings (`CRLF` vs `LF`)** at the end of every row.

## What Is the UTF-8 BOM (`0xEF 0xBB 0xBF`)?

A **Byte Order Mark** is a tiny signature at the very start of a text file originally designed to tell `UTF-16` readers whether bytes are little-endian (`FF FE`) or big-endian (`FE FF`). In `UTF-8`, byte order isn't ambiguous—yet Microsoft tools popularized writing a 3-byte UTF-8 BOM (`0xEF 0xBB 0xBF`) anyway.

That creates an annoying split across the ecosystem:

| Consumer | UTF-8 **Without** BOM | UTF-8 **With** BOM (`EF BB BF`) |
| :--- | :--- | :--- |
| **Excel (double-click on Windows)** | **Mangles accents** (`CafÃ©`) by assuming `Windows-1252` | **Displays accents cleanly** (`Café`) |
| **PostgreSQL `COPY` / `psql \copy`** | **Works cleanly** | Older tools / manual scripts may leave `\ufeff` on first header |
| **Python `open(..., encoding="utf-8")`** | Header is `'id'` | Header becomes `'\ufeffid'` unless `encoding="utf-8-sig"` is used |
| **Bash (`head`, `cut`, `awk`) / Node** | Clean first column | First column polluted by invisible `U+FEFF` (`ï»¿`) |
| **NanoCell CSV** | **Auto-detects UTF-8 cleanly** | **Strips BOM transparently & preserves flag in `Ctrl+I`** |

## `CRLF` (`\r\n`) vs. `LF` (`\n`) Line Endings

- **`CRLF` (`\r\n`):** Specified by [RFC 4180](/article/rfc-4180-csv-standard-quotes-newlines-guide.html) and standard on Windows. If you run MySQL `LOAD DATA INFILE` on a `CRLF` file with `LINES TERMINATED BY '\n'`, every last column picks up a stray `\r` carriage return (`"active\r"`).
- **`LF` (`\n`):** Standard on macOS, Linux, Git repositories, and modern data pipelines. Keeping `LF` prevents noisy all-line Git diffs when developers commit CSV fixtures.

## How to Inspect & Toggle BOM and Line Endings in NanoCell CSV

When you open any CSV in [NanoCell CSV](https://www.nanocell-csv.com/app/), NanoCell detects its encoding, BOM presence, delimiter, and line ending (`CRLF` or `LF`) automatically—and **preserves those exact settings on `Ctrl+S`** so you never accidentally introduce a BOM or flip line endings in Git.

When you intentionally need to convert:

1. **Inspect Current State (`Ctrl+I`):** Press `Ctrl+I` (**File Info**) to see the file's detected **Encoding**, **BOM**, **Delimiter**, and **Line Ending** (`CRLF` / `LF`).
2. **Switch via File Info or Command Palette (`Ctrl+P`):**
   - Run **Toggle Byte Order Mark (BOM)** in `Ctrl+P` (supported for `UTF-8`, `UTF-16LE`, and `UTF-16BE`; NanoCell warns you cleanly if the active encoding doesn't support BOM).
   - Run **Set Line Endings: LF** or **Set Line Endings: CRLF** in `Ctrl+P` (or edit in File Info `Ctrl+I`).
3. **Save (`Ctrl+S`):** NanoCell serializes the file with the exact byte header and line endings you selected.

Want to inspect BOM and dialect metadata on a live European UTF-8 export? [Open our Semicolon UTF-8 Sample CSV](/app/?sample=semicolon-eu-utf8.csv), or read our full troubleshooting guide on [Fixing Garbled CSV Encodings & Delimiters](/article/fix-csv-encoding-and-delimiters.html).
