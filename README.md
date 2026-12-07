<div align="center">

<a href="https://www.nanocell-csv.com">
  <img src="public/logo.svg" alt="NanoCell CSV Logo" width="76" height="76" />
</a>

# NanoCell CSV

### **The CSV Editor That Never Corrupts Your Data.**

**100% plain-text accuracy—no unwanted type conversions, no surprises.**

[![Launch Live Editor](https://img.shields.io/badge/Launch_Live_Editor-nanocell--csv.com-48a741?style=for-the-badge&logo=googlechrome&logoColor=white)](https://www.nanocell-csv.com/app/)
[![Try with Sample CSV](https://img.shields.io/badge/Try_Sample_CSV-Interactive_Demo-2563eb?style=for-the-badge)](https://www.nanocell-csv.com/app/?sample=base-sample.csv)


[![100% Offline & Local](https://img.shields.io/badge/Privacy-100%25_Offline_%26_Zero_Telemetry-10b981?style=flat-square)](https://www.nanocell-csv.com)
[![RFC 4180 Compliant](https://img.shields.io/badge/Spec-Strict_RFC_4180-6366f1?style=flat-square)](https://www.nanocell-csv.com)
[![Desktop PWA](https://img.shields.io/badge/Install-PWA-0ea5e9?style=flat-square)](https://www.nanocell-csv.com/app/)

<p>
  <a href="https://apps.microsoft.com/detail/9NCS78MC780R">
    <img src="public/ext/microsoft-store-badge.svg" alt="Get it from Microsoft" height="44" />
  </a>
</p>



<a href="https://www.nanocell-csv.com/app/?sample=base-sample.csv">
  <img src="public/screenshot/nanocell-app-screenshot.webp" alt="NanoCell CSV Editor showing verbatim leading-zero ZIP codes (02111), international phone numbers (+4413149601), alphanumeric codes (77E03), purple RFC 4180 quote and comma highlights, centered teal ISO dates, and clickable URLs" width="100%" />
</a>

</div>

## Install

- **Windows (Microsoft Store):** Download [NanoCell CSV on the Microsoft Store](https://apps.microsoft.com/detail/9NCS78MC780R), or install via `winget`:
  ```powershell
  winget install 9NCS78MC780R
  ```
- **Windows, macOS & Linux (Desktop PWA):** Open [nanocell-csv.com/app/](https://www.nanocell-csv.com/app/) in Chrome, Edge, or Brave and click **Install** for an offline desktop app with native `.csv`/`.tsv` file associations (no admin rights required).

## The Killer Feature
After install, **double-click a 5GB file to preview it instantly** using a regular interval sampling of the data (including header and footer).

## Who it's for
- Data professionals (Data Engineers, Data Scientists, Data Analysts).
- Database pipeline import / export workflows (ETL).
- People who think excel is overkill for their use case.
- People who want a fast, lightweight, simple, reliable spreadsheet editor.

## Core Architecture & Visual Tour

### 1. Instant `O(1)` Multi-Gigabyte File Preview

Need to know what is inside a **5 GB+ CSV or TSV dump** before spinning up `pandas`, `PySpark`, or `DuckDB`?
NanoCell samples the **header**, **evenly spaced interval chunks**, and the **footer** inside a background Web Worker in milliseconds—without loading the entire file into RAM—while engaging a safe **View-Only lock** so massive files never freeze your machine.

<div align="center">
  <img src="public/screenshot/nanocell-large-file-sampling-screenshot.webp" alt="Instant O(1) Large CSV File Sampling in NanoCell" width="100%" />
</div>

---

### 2. Import-Ready in One Click (19+ Cleaners & RFC 4180 Validator)

Turn messy vendor exports into clean, database-ready tables in seconds. Open the **Validation & Cleaning Pane** to inspect and fix structural or formatting issues across an entire column or table with a single click:

- **SQL Header Sanitizer**: Converts messy headers (`"Customer Name (USD)!"`) into clean `snake_case` SQL identifiers (`customer_name_usd`).
- **Currency & ISO-4217 Splitter**: Strips or splits `$`, `€`, `£`, `CHF`, and currency codes away from numeric columns.
- **Locale & Accounting Number Normalizer**: Converts `1.234,56`, `1'234.56`, and `(450.00)` accounting negatives into standard decimal notation.
- **Duplicate Row Detector & Null/Error Cleaner**: Highlights duplicate records and cleans `#N/A`, `null`, `NaN`, or stray whitespace.
- **Strict RFC 4180 Save Guard**: Visually highlights unescaped quotes and delimiters in purple and guarantees strict RFC 4180 compliance on save.

Combine steps to build and save your own one-click cleanup macros

<div align="center">
  <img src="public/screenshot/nanocell-filter-validation-screenshot.webp" alt="Column Filtering and RFC 4180 Data Validation in NanoCell CSV" width="100%" />
</div>

---

### 3. Keyboard-First Fuzzy Command Palette & Multi-Format Export

Everything in NanoCell is accessible without lifting your hands from the keyboard. Trigger the **Fuzzy Command Palette** to run transforms, jump to coordinates, switch encodings (`UTF-8`, `UTF-16LE/BE`, `Shift-JIS`, `GB18030`, `Windows-1251/1252`), auto-detect delimiters (`,`, `;`, `TAB`, `|`), transpose matrices, or export directly to **JSON**, **GitHub Markdown tables**, or **TSV**.

<div align="center">
  <img src="public/screenshot/nanocell-fuzzy-command-screenshot.webp" alt="Fuzzy Command Palette in NanoCell CSV" width="100%" />
</div>

---




## Complete Feature Arsenal

### Files, Dialects & Performance
- Instant `O(1)` Multi-GB Preview
- Auto Encoding & BOM Detection (8 encodings)
- Auto Delimiter & EOL Detection (`,`, `;`, `TAB`, `|`)
- File Info & Live Dialect Re-Parse
- Strict RFC 4180 Save Guard
- `""` vs `NULL` Round-Trip Preservation for database imports
- Read-Only & Large-File View-Only Lock
- Offline Desktop/Mobile PWA & Native Share

### Data Cleaning & Validation (19 Rules)
- SQL Header Sanitizer
- Currency Splitter & Inline Normalizer (ISO-4217)
- Locale & Accounting Number Normalizer
- Date (`YYYY-MM-DD`) & Boolean Standardizer
- RFC 4180 Text, Case & Accent Sanitizers
- Duplicate Row Detector
- Null, Error & Invisible-Cell Cleaner
- Empty Row & Column Trimmer
- Reusable Cleanup Macros

### Editing & Transformation
- Multi-Line Cell Inspector & Editor
- Find & Bulk Replace (Sheet or Column)
- Matrix Transposition
- In-Place Integer & Decimal Rounding
- Series Auto-Expansion
- Row/Column Shift & 4-Way Insert
- Instant ISO Date Stamp
- Multi-Step Undo & Redo

### Navigation, Filtering & Display
- Fuzzy Command Palette
- Fast Column Sorting & Filtering
- Frozen Header Row (with Auto-Detection)
- Coordinate & Value-Occurrence Jumper
- Smart Cell Syntax Highlighting
- Smart & Fit-All Column Sizing
- 7 Built-In Themes (Dark & Light)

### Export & Clipboard
- Export to JSON, Markdown & TSV
- Multi-Format Copy (CSV, TSV, JSON, Markdown, HTML)
- Copy Selection Distinct Values

---


## 📄 License & Terms

Copyright © 2021–2026 Cedric Bonjour. Licensed under the **[PolyForm Strict License 1.0.0](LICENSE.md)** — free for personal, educational, nonprofit, public research, and government use. For commercial workplace licensing, OEM inquiries, or a 30-day workplace evaluation, contact `nanocell.csv@gmail.com`. See [LICENSE.md](LICENSE.md) and [TERMS_OF_USE.md](TERMS_OF_USE.md) for full details.

<div align="center">
  <br />
  <a href="https://www.nanocell-csv.com/app/"><b>Launch NanoCell CSV</b></a> •
  <a href="https://apps.microsoft.com/detail/9NCS78MC780R"><b>Microsoft Store</b></a> •
  <a href="https://www.nanocell-csv.com"><b>Website</b></a> •
  <a href="https://github.com/CedricBonjour/nanocell-csv/issues"><b>Report a Bug</b></a>
  <br /><br />
  <sub>If you find NanoCell CSV useful, please consider giving the repository a ⭐ on <a href="https://github.com/CedricBonjour/nanocell-csv">GitHub</a>!</sub>
</div>
