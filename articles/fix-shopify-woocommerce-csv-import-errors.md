---
metaTitle: "Fix Shopify & WooCommerce CSV Import Errors — NanoCell"
description: "Stop Shopify 'Illegal quoting', mangled SKUs, stripped barcode zeros, and UTF-8 accent errors. Edit product CSVs safely without Excel."
category: platforms-teams
tags: [shopify csv, woocommerce csv, illegal quoting, sku leading zeros, ecommerce]
datePublished: "2026-12-06"
dateModified: "2026-12-06"
ogImage: "/screenshot/nanocell-screenshot-fix-shopify-woocommerce-csv-import-errors.webp"
ogAlt: "NanoCell CSV Multi-Line Cell Inspector editing Shopify Body (HTML) safely while keeping leading-zero SKUs and EAN-13 barcodes intact"
sampleCsv: "shopify-products-sample.csv"
sampleLabel: "Open Shopify Sample CSV"
ctaTitle: "Edit Product Catalog CSVs Without Breaking SKUs or Quotes"
ctaBody: "Keep leading-zero SKUs, EAN barcodes, UTF-8 accents, and multi-line HTML descriptions 100% intact—completely offline in your browser."
related: [edit-csv-without-losing-leading-zeros, rfc-4180-csv-standard-quotes-newlines-guide, fix-csv-encoding-and-delimiters]
priority: "0.7"
faq:
  - q: "Why does Shopify throw 'Illegal quoting on line...' when I import a product CSV?"
    a: "Shopify rejects CSV files containing unescaped double quotes, curly smart quotes, or broken quoting inside HTML descriptions (Body HTML), or files saved with semicolon delimiters instead of commas."
  - q: "Why do EAN-13 / UPC barcodes and SKUs like 00123 or 84E02 break in Shopify CSVs?"
    a: "Opening the product export in Excel strips leading zeros from barcodes (0076123456789 -> 76123456789) and converts alphanumeric SKUs like 84E02 into scientific notation (8.40E+03). Edit in a verbatim editor like NanoCell CSV instead."
  - q: "Does Shopify require UTF-8 encoding for product CSV imports?"
    a: "Yes. Both Shopify and WooCommerce expect UTF-8 encoded, comma-delimited RFC 4180 CSVs. Saving as Windows-1252 or ANSI in Excel breaks accented titles and HTML entities."
  - q: "How can I inspect multi-line HTML product descriptions inside a CSV safely?"
    a: "Select any Body (HTML) cell in NanoCell CSV and press Alt+Enter to open the Multi-Line Cell Inspector & Editor—edit clean HTML without accidentally breaking row quotes."
---
# How to Fix Shopify & WooCommerce CSV Import Errors

![NanoCell CSV Multi-Line Cell Inspector editing Shopify Body (HTML) safely while keeping leading-zero SKUs and EAN-13 barcodes intact](/screenshot/nanocell-screenshot-fix-shopify-woocommerce-csv-import-errors.webp)

> Store managers lose hours to the same three Shopify and WooCommerce CSV failures: `"Illegal quoting on line..."`, stripped leading zeros on SKUs/barcodes, and broken UTF-8 accents. Here is how to fix all of them in minutes without fighting Excel.

E-commerce product catalogs pack everything spreadsheets handle worst into a single `.csv` file: zero-padded SKUs (`00123-BK`), 13-digit EAN/UPC barcodes (`0076123456789`), alphanumeric part numbers (`84E02`), multi-line `Body (HTML)` descriptions filled with quotes, and accented vendor names (`Atelier Café`).

The moment you double-click that catalog export in Excel, edit one price, and press `Ctrl+S`, Excel rewrites barcodes into scientific notation, drops SKU leading zeros, and saves the file in legacy `Windows-1252` encoding.

## The 5 Most Common Shopify & WooCommerce CSV Errors

| Import Error / Symptom | Fix in NanoCell |
| :--- | :--- |
| **`Illegal quoting on line ...` (`Body HTML`)** | Purple RFC 4180 linting highlights bad cells; edit with `Alt+Enter` or replace `"` &rarr; `'` |
| **Broken EAN-13 Barcodes (`7.61E+12`)** | Open & edit in verbatim text mode—leading zeros and 13+ digits never mutate |
| **Alphanumeric SKUs (`84E02` &rarr; `8.40E+03`)** | Verbatim text mode keeps `84E02` and `00123-BK` untouched |
| **Garbled Accents (`CafÃ©`, `ZÃ¼rich`)** | Auto-detected on open; convert to `UTF-8` + Comma in File Info (`Ctrl+I`) |
| **Invalid Variant Prices (`"19,90 €"`)** | Run **Format Numbers** or **Format & Split Currency** (`Ctrl+Shift+M`) |

## Step-by-Step: Preparing a Clean Product Catalog CSV

### 1. Open Without Type Casting
Launch [NanoCell CSV Editor](https://www.nanocell-csv.com/app/) (or test with our [Shopify Products Sample CSV](/app/?sample=shopify-products-sample.csv)) and drop your export onto the grid. Leading-zero SKUs, EAN barcodes, and boolean flags (`TRUE`/`FALSE`) remain exact plain text. See [Edit CSV Files Without Losing Leading Zeros](/article/edit-csv-without-losing-leading-zeros.html).

### 2. Edit Multi-Line HTML Descriptions Safely (`Alt+Enter`)
Instead of squashing multi-line `<p>` tags into a cramped formula bar, click any `Body (HTML)` cell and press `Alt+Enter` (**Inspect / Edit Cell**) to edit the full HTML cleanly. NanoCell handles RFC 4180 quote doubling (`""`) automatically on save so embedded quotes inside HTML attributes never cause `Illegal quoting` errors.

If a supplier catalog has curly smart quotes (`“` / `”`) from Microsoft Word, use **Advanced Find / Replace** (`Ctrl+Shift+F`) on the `Body (HTML)` column to replace curly quotes with straight quotes or HTML entities (`&ldquo;`).

### 3. Clean Prices, Booleans & Trailing Whitespace
- Select `Variant Price` and run **Format Numbers** in the **Macros** drawer (`Ctrl+Shift+M`) if a supplier sent European decimal commas (`19,90` &rarr; `19.90`).
- Use **Trim Whitespace** across `Handle` and `Variant SKU` so accidental trailing spaces never create duplicate product handles.
- Use **Filter Rows** (`Ctrl+Q` &rarr; **Text &rarr; Equals** on `Handle` or **Empty**) to verify no variant is missing a required SKU or price.

### 4. Export as Standard UTF-8 Comma CSV (`Ctrl+I`)
Press `Ctrl+I` (**File Info**) and verify your save settings are **Encoding: `UTF-8`**, **Delimiter: `Comma (,)`** (especially important for WooCommerce exports from European Excel installs that default to `;`), and **BOM: Off** (or check your importer). Press `Ctrl+S` and upload straight to Shopify or WooCommerce.

Need more help with dialects or quoting? Read [Fix Garbled CSV Encoding & Delimiters](/article/fix-csv-encoding-and-delimiters.html) and our [RFC 4180 CSV Standard Guide](/article/rfc-4180-csv-standard-quotes-newlines-guide.html).
