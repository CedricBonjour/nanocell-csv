/**
 * @file app/core/catalog.ts
 * Zero-dependency declarative catalog shared between /app/ and /web/:
 * theme & dialect options, validation rule descriptors, command metadata,
 * action bar layout, and pure cell syntax classifiers.
 */

export const THEME_BG1: Readonly<Record<string, string>> = {
  nord: '#242933',
  light: '#e7e7e7',
  slate: '#f1f5f9',
  dark: '#111111',
  solarized: '#eee8d5',
  night: '#0d0d0d',
  dracula: '#21222c',
};

export const THEMES = Object.keys(THEME_BG1) as readonly string[];

/**
 * Monospace font stack matching `--font-family-mono` in app/style.css.
 * Uses single quotes so it fits safely inside a double-quoted inline `style`
 * attribute (e.g. Copy as HTML).
 */
export const MONO_FONT_STACK = "'Inconsolata', 'SF Mono', Consolas, 'DejaVu Sans Mono', 'Roboto Mono', 'Courier New', Courier, monospace";

export const ENCODING_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'utf-16le', label: 'UTF-16LE' },
  { value: 'utf-16be', label: 'UTF-16BE' },
  { value: 'windows-1252', label: 'Windows-1252' },
  { value: 'iso-8859-15', label: 'ISO-8859-15' },
  { value: 'windows-1251', label: 'Windows-1251' },
  { value: 'shift_jis', label: 'Shift-JIS' },
  { value: 'gb18030', label: 'GB18030' },
];

export interface DelimiterMeta {
  readonly suffix: string;
  readonly option: string;
  readonly value: string;
  readonly label: string;
  readonly display: string;
}

export const DELIMITER_META: readonly DelimiterMeta[] = [
  { suffix: 'Comma', option: ',', value: ',', label: 'Comma (,)', display: ', (Comma)' },
  { suffix: 'Semicolon', option: ';', value: ';', label: 'Semicolon (;)', display: '; (Semicolon)' },
  { suffix: 'Tab', option: 'TAB', value: '\t', label: 'Tab (\\t)', display: 'TAB (\\t)' },
  { suffix: 'Pipe', option: '|', value: '|', label: 'Pipe (|)', display: '| (Pipe)' },
  { suffix: 'Caret', option: '^', value: '^', label: 'Caret (^)', display: '^ (Caret)' },
  { suffix: 'Tilde', option: '~', value: '~', label: 'Tilde (~)', display: '~ (Tilde)' },
  { suffix: 'Colon', option: ':', value: ':', label: 'Colon (:)', display: ': (Colon)' },
  { suffix: 'Soh', option: 'SOH', value: '\x01', label: 'Ctrl-A (\\x01)', display: 'Ctrl-A (\\x01)' },
];

export const DELIMITER_OPTIONS: readonly { readonly value: string; readonly label: string }[] = [
  ...DELIMITER_META.map(d => ({ value: d.option, label: d.label })),
  { value: 'CUSTOM', label: 'Custom...' },
];
export const EOL_OPTIONS = ['CRLF', 'LF'] as const;

export type QuoteChar = '"' | "'" | '';

export const QUOTE_CHAR_OPTIONS: readonly { readonly value: QuoteChar; readonly label: string }[] = [
  { value: '"', label: 'Double (")' },
  { value: "'", label: "Single (')" },
  { value: '', label: 'None' },
];

export type EscapeMode = 'rfc' | 'backslash' | 'backslash_c';

export const ESCAPE_MODE_OPTIONS: readonly { readonly value: EscapeMode; readonly label: string }[] = [
  { value: 'rfc', label: 'RFC 4180 ("")' },
  { value: 'backslash', label: 'Backslash (\\" \\\\)' },
  { value: 'backslash_c', label: 'Backslash + C (\\n \\t)' },
];

export type NullToken = '' | '\\N';

export const NULL_TOKEN_OPTIONS: readonly { readonly value: NullToken; readonly label: string }[] = [
  { value: '', label: 'Empty (,,)' },
  { value: '\\N', label: '\\N (MySQL / Hive)' },
];

export type CommentChar = '' | '#' | '//' | '--';

export const COMMENT_CHAR_OPTIONS: readonly { readonly value: CommentChar; readonly label: string }[] = [
  { value: '', label: 'None' },
  { value: '#', label: '# (Hash)' },
  { value: '//', label: '// (Slash)' },
  { value: '--', label: '-- (SQL)' },
];

export type PreserveQuotedEmptyMode = 'off' | 'auto' | 'on';

export const PRESERVE_QUOTED_EMPTY_OPTIONS: readonly { readonly value: PreserveQuotedEmptyMode; readonly label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Auto (detect "")' },
  { value: 'on', label: 'On' },
];

export type NumberSortMode = 'before' | 'after' | 'as_text';

export const NUMBER_SORT_OPTIONS: readonly { readonly value: NumberSortMode; readonly label: string }[] = [
  { value: 'before', label: 'Before text' },
  { value: 'after', label: 'After text' },
  { value: 'as_text', label: 'As text' },
];

export function formatDelimiterDisplay(sep?: string | null): string {
  if (!sep) return ', (Comma)';
  const match = DELIMITER_META.find(d => d.value === sep || d.option === sep);
  if (match) return match.display;
  const code = sep.charCodeAt(0);
  if (sep.length === 1 && (code < 0x20 || code === 0x7F)) {
    return `\\x${code.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return `'${sep}'`;
}

export const COMMA_REPLACEMENT_META: Record<string, { readonly name: string; readonly desc: string }> = {
  '-': { name: 'Dash', desc: 'hyphens (-)' },
  ';': { name: 'Semicolon', desc: 'semicolons (;)' },
  '|': { name: 'Pipe', desc: 'pipe character (|)' },
  '/': { name: 'Slash', desc: 'slashes (/)' },
  '_': { name: 'Underscore', desc: 'underscores (_)' },
  ':': { name: 'Colon', desc: 'colons (:)' },
};

export const COMMA_REPLACEMENTS = Object.keys(COMMA_REPLACEMENT_META) as readonly string[];

export const BOOLEAN_FORMAT_PAIRS: Record<string, readonly [string, string]> = {
  'true/false': ['true', 'false'],
  'TRUE/FALSE': ['TRUE', 'FALSE'],
  'True/False': ['True', 'False'],
  '1/0': ['1', '0'],
  'Yes/No': ['Yes', 'No'],
  'Y/N': ['Y', 'N'],
  'T/F': ['T', 'F'],
  'On/Off': ['On', 'Off'],
  '✓/✕': ['✓', '✕'],
  '✅/❌': ['✅', '❌'],
};

export const BOOLEAN_FORMATS = Object.keys(BOOLEAN_FORMAT_PAIRS) as readonly string[];

export const CURRENCY_SYMBOL_ENTRIES: readonly (readonly [string, string])[] = [
  ['CLP$', 'CLP'], ['COL$', 'COP'], ['Can$', 'CAD'], ['Mex$', 'MXN'], ['SFr.', 'CHF'],
  ['CA$', 'CAD'], ['AU$', 'AUD'], ['NZ$', 'NZD'], ['HK$', 'HKD'], ['NT$', 'TWD'],
  ['MX$', 'MXN'], ['US$', 'USD'], ['AR$', 'ARS'], ['CN¥', 'CNY'], ['JP¥', 'JPY'],
  ['Fr.', 'CHF'], ['Rs.', 'INR'], ['kr.', 'SEK'],
  ['C$', 'CAD'], ['A$', 'AUD'], ['S$', 'SGD'], ['R$', 'BRL'],
  ['zł', 'PLN'], ['Kč', 'CZK'],
  ['$', 'USD'], ['€', 'EUR'], ['£', 'GBP'], ['¥', 'JPY'], ['￥', 'JPY'],
  ['₹', 'INR'], ['₩', 'KRW'], ['₽', 'RUB'], ['₺', 'TRY'], ['₪', 'ILS'],
  ['฿', 'THB'], ['₱', 'PHP'], ['₫', 'VND'], ['₴', 'UAH'], ['元', 'CNY'],
];

export const CURRENCY_ALPHA_ENTRIES: readonly (readonly [string, string])[] = [
  ['USD', 'USD'], ['EUR', 'EUR'], ['GBP', 'GBP'], ['JPY', 'JPY'], ['CHF', 'CHF'],
  ['CAD', 'CAD'], ['AUD', 'AUD'], ['CNY', 'CNY'], ['RMB', 'CNY'], ['HKD', 'HKD'],
  ['SGD', 'SGD'], ['NZD', 'NZD'], ['INR', 'INR'], ['KRW', 'KRW'], ['BRL', 'BRL'],
  ['MXN', 'MXN'], ['RUB', 'RUB'], ['TRY', 'TRY'], ['ZAR', 'ZAR'], ['SEK', 'SEK'],
  ['NOK', 'NOK'], ['DKK', 'DKK'], ['PLN', 'PLN'], ['THB', 'THB'], ['ILS', 'ILS'],
  ['AED', 'AED'], ['SAR', 'SAR'], ['TWD', 'TWD'], ['MYR', 'MYR'], ['IDR', 'IDR'],
  ['PHP', 'PHP'], ['VND', 'VND'], ['UAH', 'UAH'], ['CZK', 'CZK'], ['HUF', 'HUF'],
  ['CLP', 'CLP'], ['COP', 'COP'], ['ARS', 'ARS'],
  ['SFr', 'CHF'], ['Fr', 'CHF'], ['Rs', 'INR'], ['kr', 'SEK'],
  ['RM', 'MYR'], ['Rp', 'IDR'], ['Ft', 'HUF'],
];

export const CURRENCY_SYMBOL_ALT = CURRENCY_SYMBOL_ENTRIES.map(([k]) => escapeRegex(k)).join('|');
export const CURRENCY_ALPHA_ALT = CURRENCY_ALPHA_ENTRIES.map(([k]) => escapeRegex(k)).join('|');

export const WORD_BOOL_TOKENS: ReadonlySet<string> = new Set([
  'true', 'false', 'yes', 'no', 'vrai', 'faux', 'oui', 'non',
  '✓', '✔', '☑', '✅', '🗙', '✗', '✘', '✕', '✖', '☐', '❌',
]);

export interface RuleFormatOptions {
  readonly commaReplacement?: string;
  readonly booleanFormat?: string;
}

export interface ValidationRuleMeta {
  readonly id: string;
  readonly cmdId: string;
  readonly label: string;
  readonly menuLabel?: string;
  readonly description: string;
  readonly icon: string;
  readonly skipColumns?: boolean;
  readonly key?: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

export const VALIDATION_RULE_DEFS: readonly ValidationRuleMeta[] = [
  { id: 'headers', cmdId: 'validateHeaders', label: 'Headers & SQL Compliance', description: 'Sanitize column headers for SQL identifier standards and duplicates', icon: 'validate_headers', skipColumns: true, key: 'H', ctrl: true, shift: true },
  { id: 'dates', cmdId: 'validateDates', label: 'Format Dates', menuLabel: 'Date (yyyy-mm-dd)', description: 'Standardize date formats across columns to YYYY-mm-dd', icon: 'date_checker' },
  { id: 'currency_split', cmdId: 'validateCurrencySplit', label: 'Format & Split Currency', menuLabel: 'Currency (Split)', description: 'Extract currency symbols/ISO codes to a new column and format numbers', icon: 'decimal' },
  { id: 'currency_inline', cmdId: 'validateCurrencyInline', label: 'Format Currency (No Split)', menuLabel: 'Currency', description: 'Format currency amounts and normalize symbols/ISO codes in-place (e.g. 1234.56 EUR)', icon: 'decimal' },
  { id: 'numbers', cmdId: 'validateNumbers', label: 'Format Numbers', menuLabel: 'Number', description: 'Normalize locale thousand separators, decimal commas, and accounting negatives', icon: '123' },
  { id: 'integers', cmdId: 'validateIntegers', label: 'Format Integers', menuLabel: 'Integer', description: 'Normalize numbers and round decimal values to whole integers', icon: 'integer' },
  { id: 'booleans', cmdId: 'validateBooleans', label: 'Format Booleans (true/false)', menuLabel: 'Boolean', description: 'Standardize boolean values (Yes/No, Y/N, True/False, 1/0, On/Off, ✓/✕, ✅/❌) to true/false', icon: 'true' },
  { id: 'null_literals', cmdId: 'validateNulls', label: 'Standardize Null Values', description: 'Clear placeholder tokens (NULL, \\N, N/A, #N/A, NaN, NaT, None, #NUM!, #NULL!, undefined) to empty cells', icon: 'remove' },
  { id: 'neutralize_formulas', cmdId: 'validateNeutralizeFormulas', label: 'Neutralize Excel Formulas', description: "Prefix cells starting with =, @, or non-numeric +/- with an apostrophe (') to prevent Excel formula injection", icon: 'replace' },
  { id: 'clean_empty', cmdId: 'validateCleanEmpty', label: 'Clean Empty Cells', description: 'Clear cells containing only non-visual characters (spaces, line returns, tabs, zero-width spaces) to empty', icon: 'remove' },
  { id: 'empty_rows_cols', cmdId: 'validateEmptyRowsCols', label: 'Trim Empty Rows & Columns', description: 'Detect and remove completely empty rows and columns across the sheet', icon: 'trim', skipColumns: true, key: 'T', ctrl: true, alt: true },
  { id: 'duplicate_rows', cmdId: 'validateDuplicates', label: 'Remove Duplicate Rows', description: 'Detect and remove exact duplicate rows across the sheet', icon: 'dup_rows', skipColumns: true },
  { id: 'comment_rows_hash', cmdId: 'validateCommentRowsHash', label: 'Remove Comment Rows (#)', description: 'Detect and remove rows whose first cell starts with # (ignoring leading whitespace)', icon: 'remove', skipColumns: true },
  { id: 'comment_rows_slash', cmdId: 'validateCommentRowsSlash', label: 'Remove Comment Rows (//)', description: 'Detect and remove rows whose first cell starts with // (ignoring leading whitespace)', icon: 'remove', skipColumns: true },
  { id: 'trim_whitespace', cmdId: 'validateWhitespace', label: 'Trim Whitespace', menuLabel: 'Trim Whitespace', description: 'Remove edge whitespace, non-breaking spaces, and multiple internal spaces', icon: 'trim' },
  { id: 'strip_accents', cmdId: 'validateAccents', label: 'Strip Accents / Diacritics', description: 'Replace accented and diacritic characters with ASCII equivalents', icon: 'replace' },
  { id: 'line_returns', cmdId: 'validateLineReturns', label: 'Replace Line Returns by Pipe', description: 'Replace embedded newline line breaks with pipe character (|)', icon: 'replace' },
  { id: 'double_quotes', cmdId: 'validateQuotes', label: 'Replace Double Quotes by Single', description: 'Replace double quotation marks (") with single quotes (\')', icon: 'replace' },
  { id: 'text_commas', cmdId: 'validateTextCommas', label: 'Replace Text Commas by Dash', description: 'Replace commas inside text cells with hyphens (-)', icon: 'replace' },
  { id: 'lowercase', cmdId: 'validateLowercase', label: 'Force Lowercase', menuLabel: 'Lowercase', description: 'Convert all text cells to lowercase', icon: 'match_case' },
  { id: 'uppercase', cmdId: 'validateUppercase', label: 'Force Uppercase', menuLabel: 'Uppercase', description: 'Convert all text cells to UPPERCASE', icon: 'match_case' },
  { id: 'titlecase', cmdId: 'validateTitleCase', label: 'Format Title Case', description: 'Capitalize the first letter of each word in text cells', icon: 'match_case' },
];

const FORMAT_MENU_ORDER = ['dates', 'currency_inline', 'currency_split', 'numbers', 'integers', 'booleans', 'lowercase', 'uppercase', 'trim_whitespace', 'text_commas'] as const;
export const FORMAT_MENU_RULES: readonly ValidationRuleMeta[] = FORMAT_MENU_ORDER
  .map((id) => VALIDATION_RULE_DEFS.find((r) => r.id === id)!)
  .filter(Boolean);

function resolveBooleanFormat(opts?: RuleFormatOptions): string {
  return opts?.booleanFormat && BOOLEAN_FORMAT_PAIRS[opts.booleanFormat] ? opts.booleanFormat : 'true/false';
}

function formatRuleField(rule: ValidationRuleMeta, field: 'label' | 'description', opts?: RuleFormatOptions): string {
  if (rule.id === 'booleans') {
    const fmt = resolveBooleanFormat(opts);
    return field === 'label'
      ? `Format Booleans (${fmt})`
      : `Standardize boolean values (Yes/No, Y/N, True/False, 1/0, On/Off, ✓/✕, ✅/❌) to ${fmt}`;
  }
  if (rule.id === 'text_commas') {
    const rep = opts?.commaReplacement || '-';
    const meta = COMMA_REPLACEMENT_META[rep];
    return field === 'label'
      ? `Replace Text Commas by ${meta ? meta.name : `'${rep}'`}`
      : `Replace commas inside text cells with ${meta ? meta.desc : `'${rep}'`}`;
  }
  return rule[field];
}

export const formatRuleLabel = (rule: ValidationRuleMeta, opts?: RuleFormatOptions): string =>
  formatRuleField(rule, 'label', opts);

export const formatRuleMenuLabel = (rule: ValidationRuleMeta, opts?: RuleFormatOptions): string =>
  rule.id === 'booleans' ? `Boolean (${resolveBooleanFormat(opts)})` :
  rule.id === 'text_commas' ? `Replace Commas (${opts?.commaReplacement || '-'})` :
  rule.menuLabel || rule.label;

export const formatRuleDescription = (rule: ValidationRuleMeta, opts?: RuleFormatOptions): string =>
  formatRuleField(rule, 'description', opts);

export interface MacroDefinition {
  id: string;
  title: string;
  description: string;
  steps: string[];
}

export const DEFAULT_MACROS: readonly MacroDefinition[] = [
  {
    id: 'clean_import',
    title: 'Clean Imported CSV',
    description: 'Clean invisible empty cells, trim whitespace, standardize null tokens, and trim empty rows and columns',
    steps: ['clean_empty', 'trim_whitespace', 'null_literals', 'empty_rows_cols'],
  },
];

export interface CommandMeta {
  readonly label: string;
  readonly description: string;
  readonly icon?: string;
  readonly key?: string;
  readonly ctrl?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly whileEditing?: boolean;
}

const BASE_COMMAND_DEFS: Record<string, CommandMeta> = {
  about: { label: 'About', description: 'About' },
  installApp: { label: 'Install Desktop App', description: 'Install NanoCell as standalone desktop app' },
  new: { label: 'New Sheet', key: 'N', ctrl: true, description: 'New sheet' },
  deleteRow: { label: 'Delete Row', key: 'BACKSPACE', ctrl: true, description: 'Delete Row' },
  deleteCol: { label: 'Delete Col', key: 'BACKSPACE', ctrl: true, shift: true, description: 'Delete Col' },
  duplicateRow: { label: 'Duplicate Row', description: 'Duplicate Row' },
  duplicateCol: { label: 'Duplicate Col', description: 'Duplicate Col' },
  mergeCols: { label: 'Merge Columns', description: 'Merge selected full columns into a single column (string concatenation)' },
  delete: { label: 'Delete Selection', key: 'BACKSPACE', description: 'Delete Selection' },
  settings: { label: 'Settings', key: ',', ctrl: true, description: 'Display Settings' },
  cycleTheme: { label: 'Cycle Theme', key: 'T', alt: true, description: 'Cycle and apply color theme' },
  shortcuts: { label: 'Command Palette', key: 'P', ctrl: true, description: 'Command Palette' },
  selectAll: { label: 'Select All', key: 'A', ctrl: true, description: 'Select All' },
  transpose: { label: 'Transpose', key: 'T', ctrl: true, shift: true, description: 'Transpose rows and columns (selection or whole sheet)' },
  integer: { label: 'Round to Integer', description: 'Round selection to integer' },
  decimal: { label: 'Round to Decimal', key: '$', ctrl: true, description: 'Round selection to decimal' },
  emptyString: { label: 'Empty String', description: 'Set selection to empty string ("")' },
  fixTop: { label: 'Toggle Header Row', icon: 'fix_top', key: 'B', ctrl: true, description: 'Toggle Header Row' },
  displayAllCols: { label: 'Display All Columns', icon: 'fit_width', key: 'F', ctrl: true, alt: true, description: 'Display all table columns (toggle back to Auto on repeat)' },
  undo: { label: 'Undo', key: 'Z', ctrl: true, description: 'Undo' },
  redo: { label: 'Redo', key: 'Z', ctrl: true, shift: true, description: 'Redo' },
  date: { label: "Insert Today's Date", key: ';', ctrl: true, description: "Insert today's date" },
  filter: { label: 'Filter Rows', key: 'Q', ctrl: true, whileEditing: true, description: 'Open Filter pane for cumulative column filters' },
  clearFilters: { label: 'Clear All Filters', icon: 'clear', description: 'Clear all active column filters and unlock sheet' },
  toggleFilterPause: { label: 'Pause / Resume Filters', icon: 'edit_square', description: 'Temporarily pause or resume active filters while keeping focus' },
  extractFiltered: { label: 'Extract Filtered to New Sheet', icon: 'new', description: 'Open matching filtered rows in a new editable NanoCell window' },
  find: { label: 'Find & Match', key: 'F', ctrl: true, description: 'Quick find / match' },
  findAdvanced: { label: 'Advanced Find / Replace', key: 'F', ctrl: true, shift: true, description: 'Advanced find / replace' },
  toggleActionBar: { label: 'Toggle Menu Bar', key: 'M', ctrl: true, description: 'Toggle action bar display' },
  open: { label: 'Open File', key: 'O', ctrl: true, whileEditing: true, description: 'Open a CSV file from the file finder' },
  recentFiles: { label: 'Recent Files', icon: 'history', key: 'H', ctrl: true, whileEditing: true, description: 'Open Recent Files drawer (local & online history)' },
  openUrl: { label: 'Open CSV from URL', key: 'O', ctrl: true, shift: true, whileEditing: true, description: 'Open a remote CSV file from an HTTP/HTTPS URL' },
  copyShareLink: { label: 'Copy Shareable NanoCell Link', description: 'Copy direct /app/?link=... URL for the current remote CSV' },
  save: { label: 'Save', key: 'S', ctrl: true, whileEditing: true, description: 'Save' },
  saveWithDefaults: { label: 'Save with Defaults', whileEditing: true, description: 'Save file using global CSV File Defaults settings' },
  setDialectDefaults: { label: 'Set File Settings to Defaults', description: 'Reset file dialect settings to global CSV File Defaults without saving' },
  saveAs: { label: 'Save As', key: 'S', ctrl: true, shift: true, whileEditing: true, description: 'Save As' },
  reloadFile: { label: 'Reload File', icon: 'reload_file', key: 'R', ctrl: true, whileEditing: true, description: 'Reload file from last save' },
  reparseFile: { label: 'Re-parse File', icon: 'reload_file', description: 'Re-parse open file using File Info Read & Write settings' },
  reparseAuto: { label: 'Auto-Detect Dialect (Re-parse)', description: 'Re-parse open file with automatic encoding and delimiter detection' },
  fileInfo: { label: 'File Info', icon: 'info', key: 'I', ctrl: true, whileEditing: true, description: 'Show and edit file dialect, encoding, delimiter, escape standard, empty strings, EOL, BOM, and dimensions' },
  expand: { label: 'Expand Row', key: 'E', ctrl: true, description: 'Expand first row to selection' },
  macros: { label: 'Macros', icon: 'macro', key: 'M', ctrl: true, shift: true, description: 'Open Macros pane (Multi-Step & Single-Step)' },
  nextOccurrence: { label: 'Next Occurrence', key: 'D', ctrl: true, description: 'Go to next occurrence of cell value' },
  prevOccurrence: { label: 'Previous Occurrence', key: 'D', ctrl: true, shift: true, description: 'Go to previous occurrence of cell value' },
  goToCoordinate: { label: 'Go to Coordinate', key: 'G', ctrl: true, description: 'Go to coordinate' },
  cellDialog: { label: 'Inspect / Edit Cell', icon: 'edit_square', key: 'ENTER', alt: true, description: 'Inspect full cell value or edit multi-line cell in dialog' },
  sortAscending: { label: 'Sort Ascending', icon: 'sort', key: 'L', ctrl: true, description: 'Sort rows based on active column (ascending order)' },
  sortDescending: { label: 'Sort Descending', icon: 'sort_reverse', key: 'L', ctrl: true, shift: true, description: 'Sort rows based on active column (descending order)' },
  shiftUp: { label: 'Shift Row Up', key: 'ARROWUP', alt: true, description: 'Shift row up' },
  shiftDown: { label: 'Shift Row Down', key: 'ARROWDOWN', alt: true, description: 'Shift row down' },
  shiftRight: { label: 'Shift Col Right', key: 'ARROWRIGHT', alt: true, description: 'Shift col right' },
  shiftLeft: { label: 'Shift Col Left', key: 'ARROWLEFT', alt: true, description: 'Shift col left' },
  insertUp: { label: 'Insert Row Above', key: 'ARROWUP', shift: true, alt: true, description: 'Insert row above' },
  insertDown: { label: 'Insert Row Below', key: 'ARROWDOWN', shift: true, alt: true, description: 'Insert row below' },
  insertRight: { label: 'Insert Col Right', key: 'ARROWRIGHT', shift: true, alt: true, description: 'Insert col right' },
  insertLeft: { label: 'Insert Col Left', key: 'ARROWLEFT', shift: true, alt: true, description: 'Insert col left' },
  exportJson: { label: 'Export as JSON', description: 'Export current sheet as JSON file' },
  exportTsv: { label: 'Export as TSV', description: 'Export current sheet as Tab-Separated Values (TSV) file' },
  exportMarkdown: { label: 'Export as Markdown', description: 'Export current sheet as GitHub Flavored Markdown table' },
  shareFile: { label: 'Share File', description: 'Share current CSV file via native OS share sheet' },
  copyTsv: { label: 'Copy as TSV', description: 'Copy active selection as TSV to clipboard' },
  copyCsv: { label: 'Copy as CSV', description: 'Copy active selection as CSV to clipboard' },
  copyHtml: { label: 'Copy as HTML', description: 'Copy active selection as HTML table to clipboard' },
  copyMarkdown: { label: 'Copy as Markdown', description: 'Copy active selection as Markdown table to clipboard' },
  copyJson: { label: 'Copy as JSON', description: 'Copy active selection as JSON to clipboard' },
  copyDistinct: { label: 'Copy Distinct Values', description: 'Copy distinct values from selection to clipboard (one per line)' },
};

export interface CommandEntry extends CommandMeta {
  run?: (...args: unknown[]) => unknown;
}

export function buildCommandCatalog(options?: {
  isMobile?: boolean;
  getRuleOptions?: () => RuleFormatOptions;
  onRun?: (id: string, cmd: CommandEntry, args: unknown[]) => unknown;
}): Record<string, CommandEntry> {
  const isMobile = Boolean(options?.isMobile);
  const getRuleOpts = options?.getRuleOptions;
  const catalog: Record<string, CommandEntry> = {};

  for (const [id, def] of Object.entries(BASE_COMMAND_DEFS)) {
    if (id === 'installApp' && isMobile) {
      catalog[id] = {
        ...def,
        label: 'Install App',
        description: 'Install NanoCell as standalone mobile app',
      };
    } else {
      catalog[id] = { ...def };
    }
  }

  for (const r of VALIDATION_RULE_DEFS) {
    const base = { key: r.key, ctrl: r.ctrl, shift: r.shift, alt: r.alt };
    catalog[r.cmdId] = getRuleOpts
      ? { ...base, get label() { return `Macro: ${formatRuleLabel(r, getRuleOpts())}`; }, get description() { return formatRuleDescription(r, getRuleOpts()); } }
      : { ...base, label: `Macro: ${r.label}`, description: r.description };
  }

  for (const { value, label } of ENCODING_OPTIONS) {
    const safeId = value.replace(/[^a-z0-9]/gi, '_');
    catalog[`reopenEncoding_${safeId}`] = {
      label: `Encoding: ${label}`,
      description: `Reopen / Decode or Set Save Encoding: ${label}`,
    };
  }

  for (const { suffix, label: sepLabel } of DELIMITER_META) {
    catalog[`reopenDelimiter${suffix}`] = {
      label: `Re-parse with Delimiter: ${sepLabel}`,
      description: `Re-parse open file with delimiter ${sepLabel}`,
    };
    catalog[`setDelimiter${suffix}`] = {
      label: `Set Save Delimiter: ${sepLabel}`,
      description: `Set file save delimiter to ${sepLabel}`,
    };
  }

  catalog.setEolCrlf = {
    label: 'Set Line Endings: CRLF',
    description: 'Set file save line endings to CRLF (Windows / RFC 4180)',
  };
  catalog.setEolLf = {
    label: 'Set Line Endings: LF',
    description: 'Set file save line endings to LF (Unix)',
  };
  catalog.toggleBom = {
    label: 'Toggle Byte Order Mark (BOM)',
    description: 'Toggle UTF-8 / UTF-16 Byte Order Mark (BOM) for file save',
  };
  for (const { value, label } of ESCAPE_MODE_OPTIONS) {
    catalog[`setEscape_${value}`] = {
      label: `Set Escape Standard: ${label}`,
      description: `Set file escape character standard to ${label}`,
    };
  }
  for (const { value, label } of QUOTE_CHAR_OPTIONS) {
    const idKey = value === '"' ? 'double' : value === "'" ? 'single' : 'none';
    catalog[`setQuote_${idKey}`] = {
      label: `Set Quote Character: ${label}`,
      description: `Set file quote character to ${label}`,
    };
  }
  for (const { value, label } of NULL_TOKEN_OPTIONS) {
    const idKey = value === '\\N' ? 'backslash_n' : 'empty';
    catalog[`setNullToken_${idKey}`] = {
      label: `Set Null Value Token: ${label}`,
      description: `Set file null value token to ${label}`,
    };
  }
  for (const { value, label } of COMMENT_CHAR_OPTIONS) {
    const idKey = value === '#' ? 'hash' : value === '//' ? 'slash' : value === '--' ? 'sql' : 'none';
    catalog[`setCommentChar_${idKey}`] = {
      label: `Set Comment Prefix: ${label}`,
      description: `Set file comment line prefix to ${label}`,
    };
  }
  catalog.togglePreserveQuotedEmpty = {
    label: 'Toggle Quoted Empty Strings ("")',
    description: 'Toggle preserving quoted empty strings ("") distinct from unquoted empty/null cells for this file',
  };
  catalog.toggleParseSepDirective = {
    label: 'Toggle Excel sep= Directive',
    description: 'Toggle parsing and stripping Excel sep=; line-1 delimiter directives for this file',
  };
  catalog.toggleSkipMetadataHeaders = {
    label: 'Toggle Remove Metadata Header Rows',
    description: 'Toggle automatically removing leading metadata, comment, and report banner rows on open for this file',
  };
  catalog.toggleTrailingNewline = {
    label: 'Toggle Final Newline at EOF',
    description: 'Toggle writing a trailing newline at end of file (POSIX / Linux CLI / dbt)',
  };
  catalog.toggleAllowNewlinesOnSave = {
    label: 'Toggle Line Returns on Save',
    description: 'Toggle whether line returns inside cell values are authorized when saving this file',
  };

  if (options?.onRun) {
    const onRun = options.onRun;
    for (const [id, entry] of Object.entries(catalog)) {
      entry.run = (...args: unknown[]) => onRun(id, entry, args);
    }
  }

  return catalog;
}

export const ACTION_BAR_SECTIONS: readonly { readonly cls: string; readonly items: readonly string[] }[] = [
  { cls: 'header-left', items: ['new', 'open', 'recentFiles', 'save', 'reloadFile', 'fileInfo', 'undo', 'redo'] },
  { cls: 'header-center', items: ['fixTop', 'displayAllCols', 'sortAscending', 'sortDescending', 'macros', 'filter', 'find'] },
  { cls: 'header-right', items: ['about', 'settings', 'shortcuts'] },
];

// --- Pure Cell Syntax & Canonical WYSIWYG Type Helpers ---

export function escapeHtml(text: unknown): string {
  const s = typeof text === 'string' ? text : String(text ?? '');
  if (!/[&<>"']/.test(s)) return s;
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasEdgeWhitespace(s: string): boolean {
  const first = s.charCodeAt(0);
  const last = s.charCodeAt(s.length - 1);
  if (first <= 32 || last <= 32) return true;
  if (first >= 127 || last >= 127) return s.trim() !== s;
  return false;
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

export function parseCellNumber(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val !== 'string' || val.length === 0 || hasEdgeWhitespace(val)) return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export function isNumeric(val: unknown): boolean {
  return parseCellNumber(val) !== null;
}

export function daysInMonthUtc(y: number, m: number): number {
  if (m === 2) return ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0) ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonthUtc(year, month);
}

export function formatYmd(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseIsoDateKey(val: unknown): number | null {
  if (typeof val !== 'string' || val.length !== 10) return null;
  if (
    val.charCodeAt(4) !== 45 ||
    val.charCodeAt(7) !== 45 ||
    !isAsciiDigit(val.charCodeAt(0)) ||
    !isAsciiDigit(val.charCodeAt(1)) ||
    !isAsciiDigit(val.charCodeAt(2)) ||
    !isAsciiDigit(val.charCodeAt(3)) ||
    !isAsciiDigit(val.charCodeAt(5)) ||
    !isAsciiDigit(val.charCodeAt(6)) ||
    !isAsciiDigit(val.charCodeAt(8)) ||
    !isAsciiDigit(val.charCodeAt(9))
  ) {
    return null;
  }
  const y = Number(val.slice(0, 4));
  const m = Number(val.slice(5, 7));
  const d = Number(val.slice(8, 10));
  return isValidCalendarDate(y, m, d) ? y * 10000 + m * 100 + d : null;
}

export function isIsoDate(val: unknown): boolean {
  return parseIsoDateKey(val) !== null;
}

const CELL_URL_RE = /^https?:\/\/[^\s]+$/i;

export function isUrl(val: unknown): boolean {
  return typeof val === 'string' && val.length >= 8 && CELL_URL_RE.test(val);
}

const SAFE_SIGNED_NUMBER_RE = /^[+-]\s*(?:[$€£¥₹₩₽₺₪฿₱₫₴]\s*)?(?:\d{1,3}(?:[,\s.'\u00A0\u202F]\d{3})+|\d+)(?:[.,]\d+)?(?:\s*(?:%|[$€£¥₹₩₽₺₪฿₱₫₴]))?$/;

export function isFormulaTrigger(val: unknown): boolean {
  if (typeof val !== 'string' || val.length === 0) return false;
  const trimmed = val.trim();
  if (trimmed.length === 0) return false;
  const c0 = trimmed[0];
  if (c0 === '=' || c0 === '@') return true;
  if ((c0 === '+' || c0 === '-') && trimmed.length > 1 && !isNumeric(trimmed) && !SAFE_SIGNED_NUMBER_RE.test(trimmed)) {
    return true;
  }
  return false;
}

export function classifyCell(
  value: string,
  options?: { readonly activeSep?: string; readonly quoteChar?: string; readonly escapeMode?: EscapeMode; readonly highlightNonCompliant?: boolean }
): string {
  const activeSep = options?.activeSep ?? ',';
  const quoteChar = options?.quoteChar !== undefined ? options.quoteChar : '"';
  const highlightNonCompliant = options?.highlightNonCompliant ?? true;
  const isBackslash = options?.escapeMode === 'backslash' || options?.escapeMode === 'backslash_c';
  let cls = '';
  if (value[0] === '!') cls += ' error';
  if (isNumeric(value)) cls += ' num';
  if (isIsoDate(value)) cls += ' date';
  if (isUrl(value)) cls += ' url';
  if (
    highlightNonCompliant &&
    (value.includes(activeSep) || (quoteChar !== '' && value.includes(quoteChar)) || value.includes('\n') || value.includes('\r') || (isBackslash && value.includes('\\')))
  ) {
    cls += ' non-compliant';
  }
  return cls.trimStart();
}
