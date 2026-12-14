# Terms of Use

Welcome to NanoCell CSV! These Terms of Use ("Terms") govern your access to the hosted web application at `nanocell-csv.com` and related services, alongside the software license below. By accessing or using NanoCell CSV ("Software"), you agree to be bound by these Terms. If you do not agree, please refrain from using the Software.

### I - Software License & Commercial Licensing

The Software is licensed under the **[PolyForm Strict License 1.0.0](https://polyformproject.org/licenses/strict/1.0.0)** (included in full below):

- **Free Noncommercial, Academic, Nonprofit & Public-Sector Use:** Free for personal use, study, public research, educational institutions, charitable organizations, public research organizations, public health/safety or environmental organizations, and government institutions under the PolyForm Strict License 1.0.0.
- **No Redistribution or Derivative Works:** You may not redistribute copies of the Software or make or distribute modified versions or derivative works without explicit written permission.

Separate from and in addition to that license, Cedric Bonjour expressly grants the following limited permissions, which govern commercial evaluation and good-faith notification use (subject to the disclaimers and limitations in these Terms):

- **30-Day Commercial Workplace Evaluation (Additional Permission):** For-profit businesses and commercial organizations are expressly granted a free, non-transferable, internal-use-only license to evaluate the Software in the workplace for up to **30 calendar days** without prior approval.
- **Good-Faith Notification & Provisional Continued Use (Additional Permission):** Before the 30-day evaluation ends, send a **good-faith notification** to **nanocell.csv@gmail.com** from a valid work email honestly describing your organization, approximate number of users, and intended internal use case. From the time you send that good-faith notification, you are expressly permitted to continue using the Software internally for free **strictly within the use case and scope described** for as long as Cedric Bonjour has not replied.
- **Commercial Agreement & Scope Changes:** If Cedric Bonjour responds to propose a commercial agreement tailored to your use case, you have **30 calendar days** from that response to enter into an agreement or discontinue commercial use. Any material expansion in user count or use case requires a new good-faith notification.
- **Exclusions:** Neither the 30-day evaluation nor provisional continued use grants any right to redistribute, resell, white-label, embed in a SaaS/OEM product, or distribute modified/derivative works—all of which require a separate signed written agreement.

### II - Acceptable Use & Trademarks

You are responsible for ensuring that your use of the Software complies with applicable laws and regulations. The **NanoCell CSV** name, domain (`nanocell-csv.com`), and logos are proprietary trademarks of Cedric Bonjour; nothing in these Terms or the Software license grants any right to use them to brand, endorse, or promote third-party products or services.

### III - Contributions & Feedback

Forking the public [GitHub repository](https://github.com/CedricBonjour/nanocell-csv) solely to test bug fixes and submit pull requests back to that repository is expressly permitted.

If you submit any code, pull requests, assets, documentation, bug reports, or feature suggestions ("Contributions"), you agree that:

- **License Grant:** You grant Cedric Bonjour a perpetual (for the full statutory duration of applicable intellectual property rights), worldwide, irrevocable, non-exclusive, royalty-free, transferable, and sublicensable copyright and patent license to use, reproduce, modify, display, distribute, and relicense your Contributions under any license terms, including commercial licenses. You retain ownership of the copyright in your own Contributions.
- **Voluntary & No Claim:** All Contributions are voluntary and unpaid. Submitting or having a Contribution merged does not grant you any ownership interest, co-authorship claim over the Software as a whole, equity, royalties, revenue share, or other claim over NanoCell CSV or its commercial licensing or monetization, nor does it create any employment, agency, or partnership relationship. Cedric Bonjour has no obligation to review, accept, merge, maintain, or credit any Contribution.
- **Originality & Authority:** You represent that each Contribution is your own original creation (or that any third-party material is clearly identified and under a compatible license) and that you have the legal right and authority to grant the license above (including where created in the course of employment).

### IV - Disclaimer of Warranties

THE SOFTWARE IS PROVIDED "AS IS," WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT.

AUTHORS AND COPYRIGHT HOLDERS SHALL NOT BE HELD RESPONSIBLE FOR ANY LOSS OF DATA, CORRUPTION OF DATA, OR ANY OTHER INCIDENTS RESULTING FROM THE USE OF THE SOFTWARE. USERS ASSUME FULL RESPONSIBILITY FOR BACKING UP DATA AND ENSURING DATA INTEGRITY WHILE USING THE SOFTWARE.

YOU USE THE SOFTWARE AT YOUR OWN RISK.

### V - Limitation of Liability

UNLESS OTHERWISE MUTUALLY AGREED TO BY THE PARTIES IN WRITING AND TO THE FULLEST EXTENT PERMITTED BY APPLICABLE LAW, WE OFFER THE SOFTWARE AND OUR SERVICES AS-IS AND MAKE NO REPRESENTATIONS OR WARRANTIES OF ANY KIND CONCERNING THOSE, EXPRESS, IMPLIED, STATUTORY OR OTHERWISE, INCLUDING, WITHOUT LIMITATION, WARRANTIES OF TITLE, MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, NON INFRINGEMENT, OR THE ABSENCE OF LATENT OR OTHER DEFECTS, ACCURACY, OR THE PRESENCE OF ABSENCE OF ERRORS, WHETHER OR NOT DISCOVERABLE. SOME JURISDICTIONS DO NOT ALLOW THE EXCLUSION OF IMPLIED WARRANTIES, SO THIS EXCLUSION MAY NOT APPLY TO YOU.

EXCEPT TO THE EXTENT REQUIRED BY APPLICABLE LAW, IN NO EVENT WILL WE BE LIABLE TO YOU ON ANY LEGAL THEORY FOR ANY SPECIAL, INCIDENTAL, CONSEQUENTIAL, PUNITIVE OR EXEMPLARY DAMAGES, LOSS OR CORRUPTION OF DATA ARISING OUT OF THIS LICENSE OR THE USE OF THE SOFTWARE AND OUR SERVICES, EVEN IF YOU HAVE BEEN ADVISED OF THE POSSIBILITY OF SUCH DAMAGES.

SAVE FOR ANY CLAIM THAT CANNOT BE LIMITED OR EXCLUDED BY APPLICABLE LAW, DEATH OR PERSONAL INJURY CAUSED BY OUR NEGLIGENCE OR FRAUD, YOU AGREE THAT OUR LIABILITY SHALL AT ALL TIMES BE LIMITED TO THE GREATER OF TOTAL FEES PAID BY YOU FOR THE SOFTWARE IN THE PRECEDING TWELVE (12) MONTHS OR EUR 50.

Should a clause be deemed invalid, such clause shall be deemed modified to the minimum extent necessary to make it valid whilst keeping its intended meaning.

<h3 id="privacy">VI - Privacy &amp; Data Processing</h3>

NanoCell separates the **Editor Application** from the **Marketing Website** so you know exactly what network activity occurs in each:

#### 1. The Application (`/app/` & Installed Desktop / Store PWA)
- **100% Local File Processing:** Every CSV and TSV file you open, inspect, validate, or save is processed exclusively in your device's memory. Your file contents are never uploaded to any server.
- **Zero Telemetry & Zero Third-Party APIs:** The application sets no tracking cookies, collects no analytics or usage telemetry, and makes no calls to third-party APIs (including GitHub).
- **Local Device Storage:** Your display preferences, default CSV dialect, and custom validation macros are stored locally in your browser's `localStorage`, and static application files are cached via a Service Worker for offline use (plus temporary local Cache Storage when receiving a file via OS Web Share Target). This data never leaves your device and can be cleared at any time via **About → Clear cache & reload** or your browser settings.
- **Static Asset Delivery & Updates:** When first loading `/app/` or checking for an application update while online, your browser requests static application files from our hosting provider (**Vercel Inc.**), which processes standard HTTP request metadata (IP address, user-agent) in transient server logs strictly for content delivery and network security. When running offline, the installed PWA makes zero network requests.

#### 2. The Website (`nanocell-csv.com`, `/articles`, `/brand/`)
- **Hosting & Delivery Logs:** When you visit `nanocell-csv.com`, our hosting provider (**Vercel Inc.**) processes standard HTTP request metadata (such as your IP address and user-agent) in transient server logs strictly for content delivery, network security, and abuse prevention.
- **Public GitHub Star Counter (Homepage `/` only):** On the marketing homepage (`/`), your browser makes one read-only request to the public GitHub API (`api.github.com`) solely to display the repository's live star count, governed by [GitHub's Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
- **No Tracking Cookies or Ads:** The website sets no advertising or analytics cookies and loads no third-party tracking scripts.

### VII - Modifications and Updates

We reserve the right to modify or discontinue the Software at any time, with or without notice.
Updates to the Software may include changes to these Terms, and continued use of the Software after such changes constitutes your acceptance of the updated Terms.

### VIII - Governing Law

These Terms shall be governed by and construed in accordance with the laws of **France**, without regard to its conflict of law provisions.

### IX - Third-Party Components

The PolyForm Strict License 1.0.0 applies to NanoCell CSV's original code. Bundled third-party assets remain governed by their respective licenses:

- **Inconsolata Font** (`Copyright 2006 The Inconsolata Project Authors`) — licensed under the [SIL Open Font License 1.1](https://openfontlicense.org/).
- **Material Design Icons & Symbols** (`Copyright Google LLC`) — licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
- **Workbox Service Worker Runtime** (`Copyright Google LLC`) — licensed under the [MIT License](https://opensource.org/license/mit).

### X - Legal Notice (*Mentions Légales*) & Contact

Pursuant to Article 6-III of French Law No. 2004-575 of 21 June 2004 (*LCEN*):

- **Publisher (*Éditeur*) & Publication Director:** Cedric Bonjour (individual acting in a non-professional capacity under Article 6-III-2 *LCEN*; personal contact details registered with the hosting provider) — Email: **nanocell.csv@gmail.com**.
- **Hosting Provider (*Hébergeur*):** Vercel Inc., 440 N Barranca Ave #4133, Covina, CA 91723, United States — Website: [https://vercel.com](https://vercel.com) (`privacy@vercel.com`).
