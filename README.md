<div align="center">

<a href="https://www.nanocell-csv.com">
  <img src="public/logo.svg" alt="NanoCell CSV Logo" width="76" height="76" />
</a>

# NanoCell CSV



**CSV File Editor • 100% Plain-Text Accuracy • Fast File Preview**

[![Launch Live Editor](https://img.shields.io/badge/Launch_Live_Editor-nanocell--csv.com-48a741?style=for-the-badge&logo=googlechrome&logoColor=white)](https://www.nanocell-csv.com/app/)
[![Try with Sample CSV](https://img.shields.io/badge/Try_Sample_CSV-Interactive_Demo-2563eb?style=for-the-badge)](https://www.nanocell-csv.com/app/?sample=base-sample.csv)


[![No Signup • Offline • No Telemetry](https://img.shields.io/badge/Privacy-No_Signup_%E2%80%A2_Offline_%E2%80%A2_No_Telemetry-10b981?style=flat-square)](https://www.nanocell-csv.com)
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

### Default (Recommended for all platforms)
Open [nanocell-csv.com/app/](https://www.nanocell-csv.com/app/) in Chrome, Edge, or Brave and click **Install** for an offline desktop app with native `.csv`/`.tsv` file associations (no admin rights required).

### Alternatives
- **Windows**: Download [NanoCell CSV on the Microsoft Store](https://apps.microsoft.com/detail/9NCS78MC780R), or install via `winget`:
  ```powershell
  winget install 9NCS78MC780R
  ```

- **macOS** & **Linux**: Work in progress for executables and packaging for stores.

## The Killer Feature
After install, **double-click a 5 GB+ file to preview it instantly** using regular-interval sampling of the data (header, evenly spaced slices, and footer) without loading it into RAM. Need to inspect every row? Click **Load Full File** to **stream the entire file on demand straight from disk** in Read-Only mode—no row limit, no freeze.

## Best At
- **Verbatim Text Accuracy:** Every cell is handled as raw text. Leading zeros, `+` signs, dates, SKUs, and 64-bit IDs are never auto-converted, rounded, or silently rewritten.
- **Privacy First, Community Backed:** No server-side logic, zero tracking, zero telemetry. Everything runs 100% offline in your device's memory.
- **Open Anything, Save to Your Standard:** Auto-detects encodings, delimiters, and header rows. Defaults to strict RFC 4180 while letting you customize read and write settings to your liking.
- **File Cleanup for Database Import:** Turn messy spreadsheets into SQL-ready tables in seconds. Fix dirty headers, locale numbers, and dates individually—or chain rules into reusable one-click macros.

## Who it's for
- Data professionals (Data Engineers, Data Scientists, Data Analysts).
- Database pipeline import / export workflows (ETL).
- People who think Excel is overkill for their use case.
- People who want a fast, lightweight, simple, reliable spreadsheet editor.

## Screenshots

<div align="center">
  <img src="public/screenshot/nanocell-large-file-sampling-screenshot.webp" alt="Instant O(1) Large CSV File Sampling in NanoCell" width="100%" />
  <p><em>Instant <code>O(1)</code> multi-gigabyte preview</em></p>
</div>

<div align="center">
  <img src="public/screenshot/nanocell-filter-validation-screenshot.webp" alt="Column Filtering and RFC 4180 Data Validation in NanoCell CSV" width="100%" />
  <p><em>Filtering, RFC 4180 validation &amp; one-click cleanup macros</em></p>
</div>

<div align="center">
  <img src="public/screenshot/nanocell-fuzzy-command-screenshot.webp" alt="Fuzzy Command Palette in NanoCell CSV" width="100%" />
  <p><em>Keyboard-first fuzzy command palette</em></p>
</div>


## License & Terms

Copyright © 2021–2026 Cedric Bonjour. Licensed under the **[PolyForm Strict License 1.0.0](LICENSE.md)** with additional commercial permissions in [TERMS_OF_USE.md](TERMS_OF_USE.md).

In non-legal terms:

**Free for personal, educational, nonprofit, public research, and government use.**

**Commercial / workplace use**
1. Free **30-day workplace evaluation** (no sign-up or prior approval needed).
2. Send a **good-faith notification** to `nanocell.csv@gmail.com` explaining your organization, team size, and use case.
3. Until you get an answer, you can **keep using NanoCell for free** (internally, within the use case you described).
4. **If relevant for your scale, I'll get back to you with a fair offer** to work out a commercial agreement (unlikely for small to medium-sized companies).

> Take the good-faith notification opportunity to give feedback or show support for the project. It will definitely contribute to shaping NanoCell's future.

## Builder Story

> **At first, I just wanted a double-click, instant preview of large CSV files.**

As a data engineer at a multinational insurance company, I constantly received random .csv or .xlsx files containing financial data with all its flaws and inconsistencies. 
A big part of my job was formatting that data to fit into databases. 
I had many big data handling tools to play with (Python, R, Spark, SQL, Excel, Power Query, Power BI, and more).
None of these would give me the double-click, instant preview I needed before deciding which script to run, or which data pipeline to drop it into. 
From that pain point, NanoCell was born. 
It then grew to cover more and more of my real-world use cases. 

I started work on this project in 2020 (pre-AI, COVID spare time) and have poured my heart and soul into it since.
In recent years, AI has helped transition it into a professional, production-grade app.

From coding the core by hand, to polishing the UI with infinite attention to detail, to pitching the product, I fell in love with the journey.
To this day, I keep building and improving NanoCell because I believe in the product.
I wish it to become as widely adopted as the CSV standard itself. 



<div align="center">
  <br />
  <a href="https://www.nanocell-csv.com/app/"><b>Launch NanoCell CSV</b></a> •
  <a href="https://apps.microsoft.com/detail/9NCS78MC780R"><b>Microsoft Store</b></a> •
  <a href="https://www.nanocell-csv.com"><b>Website</b></a> •
  <a href="https://github.com/CedricBonjour/nanocell-csv/issues"><b>Report a Bug</b></a>
  <br /><br />
  <sub>If you find NanoCell CSV useful, please consider giving the repository a ⭐ on <a href="https://github.com/CedricBonjour/nanocell-csv">GitHub</a>!</sub>
</div>
