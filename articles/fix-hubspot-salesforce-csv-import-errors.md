---
metaTitle: "Fix HubSpot & Salesforce CSV Import Errors — NanoCell CSV"
description: "Fix E.164 + phone #NAME? errors, stripped ZIP zeros, flipped DD/MM dates, duplicates, and UTF-8 issues in HubSpot and Salesforce CSVs."
category: platforms-teams
tags: [hubspot csv, salesforce data loader, phone number csv, remove duplicates, crm import]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-fix-hubspot-salesforce-csv-import-errors.webp"
ogAlt: "NanoCell CSV preserving + E.164 phone numbers and leading-zero postal codes while standardizing Marketing Opt-In booleans to true/false"
sampleCsv: "crm-contacts-sample.csv"
sampleLabel: "Clean Sample CRM CSV Live"
ctaTitle: "Clean CRM Contact Lists Offline Without Leaking PII"
ctaBody: "Keep customer emails and phone numbers strictly on your machine while fixing + prefixes, postal codes, dates, booleans, and duplicates."
related: [edit-csv-without-losing-leading-zeros, free-offline-csv-editor-and-validator, transpose-deduplicate-and-reshape-csv-offline]
priority: "0.7"
faq:
  - q: "Why do international phone numbers (+41 79...) break when preparing a HubSpot or Salesforce CSV?"
    a: "Excel treats any cell starting with + as a mathematical formula, turning +41 79 123 45 67 into #NAME? or stripping the + sign. NanoCell CSV stores every cell as verbatim text so E.164 phone numbers stay intact."
  - q: "How do I standardize mixed date formats before importing into Salesforce Data Loader or HubSpot?"
    a: "Open the Macros drawer (Ctrl+Shift+M) in NanoCell CSV and run Format Dates on your date column to convert unambiguous regional dates into standard ISO YYYY-MM-DD."
  - q: "How do I remove duplicate contact rows from a CSV offline?"
    a: "Run Remove Duplicate Rows in NanoCell's Macros drawer (Ctrl+Shift+M). It highlights exact duplicates alongside their original row index and removes them in one undoable step."
  - q: "Is it safe to clean customer PII lists in NanoCell CSV?"
    a: "Yes. NanoCell executes 100% locally in your browser or Desktop PWA with zero server uploads and zero telemetry."
---
# Fixing HubSpot & Salesforce Data Loader CSV Import Errors

![NanoCell CSV preserving + E.164 phone numbers and leading-zero postal codes while standardizing Marketing Opt-In booleans to true/false](/screenshot/nanocell-screenshot-fix-hubspot-salesforce-csv-import-errors.webp)

> RevOps teams importing lead lists into HubSpot or Salesforce Data Loader hit the same recurring failures: `+` phone numbers turning into `#NAME?`, dropped postal-code zeros, flipped `MM/DD` vs `DD/MM` dates, and duplicate contacts. Here is how to clean CRM CSVs 100% locally without leaking PII.

Customer contact lists contain sensitive personally identifiable information (emails, phone numbers, addresses). Uploading those lists to random online CSV cleaners creates an unnecessary GDPR and privacy risk—while opening them in Excel introduces silent data corruption before upload.

[NanoCell CSV](https://www.nanocell-csv.com/) runs **100% client-side offline**, treats every cell as verbatim text, and packs the exact cleaning rules CRM imports require.

## The 6 CRM Import Traps (and One-Click Fixes)

| CRM Import Failure | Fix in NanoCell |
| :--- | :--- |
| **`#NAME?` or stripped `+` in `Phone Number`** | Open & edit in verbatim mode—`+` prefixes stay intact |
| **Dropped Postal Zeros (`02138` &rarr; `2138`)** | Verbatim text preservation on open and `Ctrl+S` |
| **Mixed `DD/MM/YYYY` & `MM/DD/YYYY` Dates** | Run **Format Dates** (`Ctrl+Shift+M`) &rarr; `YYYY-MM-DD` |
| **Rejected `Marketing Opt-In` Booleans (`Yes`/`1`/`TRUE`)** | Run **Format Booleans** &rarr; `true/false` (or `TRUE/FALSE` in Settings) |
| **Duplicate Contact Imports** | Run **Remove Duplicate Rows** (`Ctrl+Shift+M`) |
| **Garbled Names (`RenÃ© MÃ¼ller`, `Windows-1252`)** | Auto-detected; save as `UTF-8` comma CSV in File Info (`Ctrl+I`) |

## Step-by-Step CRM Pre-Import Workflow

1. **Load the Contact List Locally:** Open [NanoCell CSV Editor](https://www.nanocell-csv.com/app/) (or practice with our [CRM Contacts Sample CSV](/app/?sample=crm-contacts-sample.csv)) and drop your `.csv`. Verify that `Postal Code` (`08001`, `02138`) and `+` `Phone Number` columns appear intact immediately.
2. **Deduplicate & Trim (`Ctrl+Shift+M`):** Open the **Macros** drawer (`Ctrl+Shift+M`) and run:
   - **Trim Whitespace** to clean stray edge spaces on emails and names.
   - **Remove Duplicate Rows** to strip exact duplicate contact records.
3. **Standardize Dates & Booleans:** Select `Signup Date` and run **Format Dates** (`YYYY-MM-DD`), then select `Marketing Opt-In` and run **Format Booleans** (configure target format such as `true/false` or `TRUE/FALSE` for Salesforce Data Loader under **Settings** `Ctrl+,`).
4. **Audit Before Upload (`Ctrl+Q`):** Open the [Filter Drawer (`Ctrl+Q`)](/article/filter-and-search-csv-files-regex-offline.html):
   - Filter `Email` with **Empty &rarr; Is empty** or **Text &rarr; Regex** (`^[^@\s]+@[^@\s]+\.[^@\s]+$`, or use Find/Filter to spot malformed emails).
   - Filter `Signup Date` with **Date &rarr; Invalid date** to make sure zero broken dates remain.
5. **Save as UTF-8 Comma CSV (`Ctrl+I`):** Confirm `UTF-8` encoding and `Comma (,)` delimiter in **File Info** (`Ctrl+I`) and save with `Ctrl+S`.

For more on keeping customer data strictly on-device, read [Private, Offline CSV Editor for Sensitive Data](/article/free-offline-csv-editor-and-validator.html), or explore [Reusable Cleanup Macros](/article/automate-csv-cleaning-with-reusable-macros.html) to save your CRM cleanup pipeline as a single-click workflow.
