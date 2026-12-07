---
metaTitle: "Normalize EU Numbers & Currencies in CSV — NanoCell CSV"
description: "Convert European decimal commas (1.234,56), Swiss apostrophes (1'250.-), accounting negatives, and currency symbols into clean SQL decimals offline."
category: sql-cleaning
tags: [european numbers, decimal comma, currency split, iso 4217, accounting negatives]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-normalize-european-numbers-and-currency-in-csv.webp"
ogAlt: "NanoCell CSV Format and Split Currency diff preview normalizing CHF, EUR, USD accounting negatives, GBP, JPY, INR, SEK, and BRL into clean decimals and ISO-4217 codes"
sampleCsv: "multi-currency-invoices.csv"
sampleLabel: "Test Multi-Currency CSV Live"
ctaTitle: "Clean Multi-Locale Financial CSVs in One Click"
ctaBody: "Normalize European, Swiss, US, and Indian numbers and split 80+ currency symbols into ISO-4217 columns—100% offline with diff previews."
related: [clean-csv-for-sql-database-import, fix-csv-encoding-and-delimiters, automate-csv-cleaning-with-reusable-macros]
priority: "0.8"
faq:
  - q: "How do I convert European decimal commas (1.234,56) to dot decimals (1234.56) in a CSV?"
    a: "Open the CSV in NanoCell, open the Macros drawer (Ctrl+Shift+M or Ctrl+Shift+P), select Format Numbers, review the old -> new diff preview, and apply in one undoable step."
  - q: "Can NanoCell separate currency symbols from numeric amounts into a new column?"
    a: "Yes. Run Format & Split Currency to extract 80+ currency symbols and codes across 37 currencies into an adjacent ISO-4217 column (USD, EUR, CHF, GBP, etc.) while formatting the numeric amount to two decimal places."
  - q: "What if I want to normalize currencies without adding a new column?"
    a: "Run Format Currency (No Split) instead. It normalizes messy symbols and locale separators inline into clean standard strings like 1234.56 EUR."
  - q: "Does NanoCell handle Swiss apostrophes (1'250.-) and accounting negatives like ($3,200.50)?"
    a: "Yes. Both Format Numbers and Format & Split Currency normalize Swiss apostrophes, dash-cent suffixes (.- / ,-), Unicode minus signs, Indian lakh groupings (1,23,456.78), and parenthesized accounting negatives into standard signed decimals (-3200.50)."
---
# How to Normalize Multi-Locale Currencies & European Numbers in CSV

![NanoCell CSV Format and Split Currency diff preview normalizing CHF, EUR, USD accounting negatives, GBP, JPY, INR, SEK, and BRL into clean decimals and ISO-4217 codes](/screenshot/nanocell-screenshot-normalize-european-numbers-and-currency-in-csv.webp)

> European decimal commas (`1.234,56`), Swiss apostrophe groupings (`CHF 4'500.–`), Indian lakhs (`₹1,23,456.78`), and parenthesized negatives `($3,200.50)` routinely crash SQL, Python, and BI numeric parsers. Learn how to normalize them in one click inside NanoCell CSV.

International finance, ERP, and Stripe/billing exports rarely use clean SQL-friendly floats. Instead, a single CSV column often mixes regional thousands separators, trailing currency symbols, and accounting parentheses—forcing analysts into fragile `str.replace()` chains that break whenever a new locale appears.

[NanoCell CSV](https://www.nanocell-csv.com/) ships with dedicated locale-aware **Number** and **Currency** normalizers built directly into the **Macros** drawer (`Ctrl+Shift+M` / `Ctrl+Shift+P`), plus interactive cell-by-cell diff previews before anything is modified.

## Try It Live: Raw Messy Currencies vs. Format & Split

Toggle between **Raw** and **Format & Split** below to see how NanoCell normalizes international currency formats and extracts ISO-4217 codes:

<div class="article-live-widget">
  <nc-live-currency-split theme="nord" height="340"></nc-live-currency-split>
</div>

## Every Regional Number & Currency Format Supported

| Raw Value | Normalized Number | ISO-4217 |
| :--- | :--- | :--- |
| `€1.234,56` | `1234.56` | `EUR` |
| `15 400,50 EUR` | `15400.50` | `EUR` |
| `CHF 4'500.-` / `SFr. 2'400.–` | `4500.00` / `2400.00` | `CHF` |
| `($3,200.50)` / `(€1.420,00)` | `-3200.50` / `-1420.00` | `USD` / `EUR` |
| `850,25-` / `−1 450,20` | `-850.25` / `-1450.20` | *(preserved/extracted)* |
| `₹1,23,456.78` | `123456.78` | `INR` |
| `CA$ 4,800.00` / `kr. 12 500,00` | `4800.00` / `12500.00` | `CAD` / `SEK` |

NanoCell's currency engine recognizes **80+ currency symbols and alphabetic tokens across 37 ISO-4217 currencies** (including `USD`, `EUR`, `GBP`, `CHF`, `JPY`, `CAD`, `AUD`, `INR`, `CNY`, `SEK`, `PLN`, `BRL`, `KRW`, `MXN`, and more).

## Step-by-Step: Choosing the Right Cleaning Rule (`Ctrl+Shift+M`)

Open the **Macros** drawer (`Ctrl+Shift+M`, or `Ctrl+Shift+P` for Single-Step rules) or right-click a column header &rarr; **Format** to run the exact rule your schema expects:

1. **Format & Split Currency (Recommended for SQL & BI):** Cleans the numeric column to standard dot-decimal notation (`1234.56`) and inserts a companion column immediately to the right populated with clean ISO-4217 codes (`EUR`, `CHF`, `USD`). If a column contains mixed currencies (`EUR` + `CHF` + `USD`), splitting ensures you never sum apples and oranges!
2. **Format Currency (No Split):** Keeps the amount and normalized ISO-4217 code in a single column (`1234.56 EUR`) when you cannot alter the column count.
3. **Format Numbers:** Normalizes pure numeric columns with mixed decimal commas, thousand separators, Swiss dash cents, and accounting negatives without currency parsing.
4. **Format Integers / Round to Decimal (`Ctrl+$`):** Rounds normalized values to whole integers or 2 decimal places when needed—with built-in **precision-loss warnings** inside Multi-Step Macros if rounding would discard 3+ decimal places.

## Safe Diff Previews & Single-Step Undo

Every transformation in NanoCell's Macros drawer shows exact `old → new` proposals before applying—letting you review, accept, or reject individual cells—and applies cleanly with full atomic `Ctrl+Z` undo.

Practice on real European, Swiss, US, UK, Japanese, and Indian invoice rows right now: [Open the Multi-Currency Invoices Sample CSV](/app/?sample=multi-currency-invoices.csv), or continue with our [SQL CSV Cleaning Pillar Guide](/article/clean-csv-for-sql-database-import.html) and [Reusable Cleanup Macros Guide](/article/automate-csv-cleaning-with-reusable-macros.html).
