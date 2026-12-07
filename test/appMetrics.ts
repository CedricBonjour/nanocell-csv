/**
 * Pre-build /app Code Size & Complexity CLI BI Reporter.
 *
 * Dynamically discovers ONLY the pre-build source and asset files inside `app/`
 * that compile/bundle into the offline app install (traced from `app/index.html`),
 * analyzes size, SLOC, cyclomatic complexity, nesting depth, module coupling,
 * CSS/HTML structure, and bundled assets using the installed TypeScript AST,
 * and renders a structured CLI BI report.
 *
 * Run via: npm run metrics
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const APP_DIR = path.resolve(ROOT, 'app');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface LineBreakdown {
  totalLines: number;
  sloc: number;
  commentLines: number;
  blankLines: number;
}

export interface FunctionMetric {
  name: string;
  relPath: string;
  line: number;
  endLine: number;
  sloc: number;
  cc: number;
  maxNesting: number;
  params: number;
}

export interface JsTsFileMetric extends LineBreakdown {
  absPath: string;
  relPath: string;
  layer: 'core' | 'js';
  bytes: number;
  classes: number;
  webComponents: number;
  exports: number;
  functions: FunctionMetric[];
  topLevelDecisions: number;
  totalCC: number;
  maxFnCC: number;
  maxFnSloc: number;
  avgFnSloc: number;
  maxNesting: number;
  fanIn: number;
  fanOut: number;
}

export interface CssFileMetric extends LineBreakdown {
  absPath: string;
  relPath: string;
  bytes: number;
  ruleBlocks: number;
  selectors: number;
  customProperties: number;
  mediaQueries: number;
  keyframes: number;
  fontFaces: number;
  importantCount: number;
}

export interface HtmlFileMetric extends LineBreakdown {
  absPath: string;
  relPath: string;
  bytes: number;
  elements: number;
  customElements: number;
}

export interface AssetFileMetric {
  absPath: string;
  relPath: string;
  category: 'font' | 'icon' | 'other';
  bytes: number;
}

export interface AppMetricsReport {
  jsTsFiles: JsTsFileMetric[];
  cssFiles: CssFileMetric[];
  htmlFiles: HtmlFileMetric[];
  assetFiles: AssetFileMetric[];
  unreferencedAppFiles: Array<{ relPath: string; bytes: number }>;
  importEdges: number;
  cycles: string[][];
  externalRuntimeDeps: number;
  analysisMs: number;
  processMs: number;
}

// ---------------------------------------------------------------------------
// Path & Filesystem Helpers
// ---------------------------------------------------------------------------

function toPosixRel(absPath: string): string {
  return path.relative(ROOT, absPath).replace(/\\/g, '/');
}

function isInsideApp(absPath: string): boolean {
  const rel = path.relative(APP_DIR, absPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isFile(absPath: string): boolean {
  try {
    return fs.statSync(absPath).isFile();
  } catch {
    return false;
  }
}

function listAllFilesRecursively(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listAllFilesRecursively(full));
    } else if (entry.isFile()) {
      out.push(path.normalize(full));
    }
  }
  return out;
}

/**
 * Resolves a local JS/TS import specifier relative to `sourceFile`, stripping
 * Vite query suffixes (`?worker`, `?raw`, `?inline`, `?url`) and applying
 * TypeScript ESM `.js` -> `.ts` fallback. Returns null if outside `app/`.
 */
function resolveAppModuleSpecifier(sourceFile: string, rawSpec: string): string | null {
  const spec = rawSpec.split(/[?#]/)[0];
  if (!spec) return null;

  let baseResolved: string;
  if (spec.startsWith('.')) {
    baseResolved = path.resolve(path.dirname(sourceFile), spec);
  } else if (spec.startsWith('/app/')) {
    baseResolved = path.resolve(ROOT, spec.slice(1));
  } else {
    // External package or Vite virtual module (e.g. virtual:pwa-register)
    return null;
  }

  const candidates: string[] = [baseResolved];
  if (baseResolved.endsWith('.js')) {
    candidates.push(baseResolved.slice(0, -3) + '.ts');
  } else if (!path.extname(baseResolved)) {
    candidates.push(
      baseResolved + '.ts',
      baseResolved + '.js',
      path.join(baseResolved, 'index.ts'),
      path.join(baseResolved, 'index.js')
    );
  }

  for (const cand of candidates) {
    const norm = path.normalize(cand);
    if (isInsideApp(norm) && isFile(norm)) {
      return norm;
    }
  }
  return null;
}

/**
 * Expands a simple Vite `import.meta.glob` relative pattern (supporting `*`,
 * `**`, `?`, and `{a,b}`) inside `app/`.
 */
function expandAppGlob(sourceFile: string, rawPattern: string): string[] {
  const pattern = rawPattern.replace(/\\/g, '/');
  let searchRoot: string;
  let globRel: string;

  if (pattern.startsWith('/app/')) {
    searchRoot = APP_DIR;
    globRel = pattern.slice('/app/'.length);
  } else {
    const segments = pattern.split('/');
    let dir = path.dirname(sourceFile);
    let idx = 0;
    while (idx < segments.length && !/[*?{]/.test(segments[idx])) {
      dir = path.resolve(dir, segments[idx]);
      idx++;
    }
    searchRoot = dir;
    globRel = segments.slice(idx).join('/');
  }

  if (!isInsideApp(searchRoot) || !fs.existsSync(searchRoot)) return [];

  const regexStr = '^' + globRel
    .replace(/[.+^$|()[\]\\]/g, '\\$&')
    .replace(/\{([^}]+)\}/g, (_m, group: string) => `(${group.split(',').join('|')})`)
    .replace(/\*\*\//g, '(?:.*/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]') + '$';
  const re = new RegExp(regexStr);

  const matched: string[] = [];
  for (const abs of listAllFilesRecursively(searchRoot)) {
    const rel = path.relative(searchRoot, abs).replace(/\\/g, '/');
    if (re.test(rel) && isInsideApp(abs)) {
      matched.push(abs);
    }
  }
  return matched.sort();
}

// ---------------------------------------------------------------------------
// Dynamic /app Build-Graph Discovery
// ---------------------------------------------------------------------------

interface ParsedSource {
  content: string;
  sourceFile: ts.SourceFile;
}

interface DiscoveredAppFiles {
  htmlFiles: string[];
  cssFiles: string[];
  jsTsFiles: string[];
  parsedSources: Map<string, ParsedSource>;
  assetFiles: Map<string, 'font' | 'icon' | 'other'>;
  importGraph: Map<string, Set<string>>;
  unreferencedAppFiles: Array<{ relPath: string; bytes: number }>;
}

function extractHtmlAppLinks(htmlPath: string): { scripts: string[]; stylesheets: string[] } {
  const raw = fs.readFileSync(htmlPath, 'utf-8');
  const stripped = raw.replace(/<!--[\s\S]*?-->/g, '');
  const scripts: string[] = [];
  const stylesheets: string[] = [];

  const scriptRe = /<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(stripped)) !== null) {
    const resolved = resolveAppModuleSpecifier(htmlPath, match[1]);
    if (resolved) scripts.push(resolved);
  }

  const linkRe = /<link\b[^>]*>/gi;
  while ((match = linkRe.exec(stripped)) !== null) {
    const tag = match[0];
    if (!/\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["']/i.test(tag)) continue;
    const hrefMatch = /\bhref\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!hrefMatch) continue;
    const resolved = resolveAppModuleSpecifier(htmlPath, hrefMatch[1]);
    if (resolved) stylesheets.push(resolved);
  }

  return { scripts, stylesheets };
}

function extractCssReferences(cssPath: string): { imports: string[]; assets: string[] } {
  const raw = fs.readFileSync(cssPath, 'utf-8');
  const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const imports: string[] = [];
  const assets: string[] = [];

  const importRe = /@import\s+(?:url\(\s*)?["']([^"']+)["']\s*\)?/gi;
  let match: RegExpExecArray | null;
  while ((match = importRe.exec(stripped)) !== null) {
    const resolved = resolveAppModuleSpecifier(cssPath, match[1]);
    if (resolved && resolved.endsWith('.css')) imports.push(resolved);
  }

  const urlRe = /url\(\s*(?:["']([^"']+)["']|([^)"'\s]+))\s*\)/gi;
  while ((match = urlRe.exec(stripped)) !== null) {
    const ref = (match[1] || match[2] || '').trim();
    if (!ref || /^(?:data:|https?:|#|\/\/)/i.test(ref)) continue;
    const cleanRef = ref.split(/[?#]/)[0];
    const abs = cleanRef.startsWith('/app/')
      ? path.normalize(path.resolve(ROOT, cleanRef.slice(1)))
      : path.normalize(path.resolve(path.dirname(cssPath), cleanRef));
    if (isInsideApp(abs) && isFile(abs)) {
      assets.push(abs);
    }
  }

  return { imports, assets };
}

function extractJsTsSpecifiers(filePath: string, sourceFile: ts.SourceFile): {
  moduleSpecs: string[];
  globPatterns: string[];
} {
  const moduleSpecs: string[] = [];
  const globPatterns: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      moduleSpecs.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      moduleSpecs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      // Dynamic import('...')
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        moduleSpecs.push(node.arguments[0].text);
      }
      // import.meta.glob('...' | ['...'])
      if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'glob' &&
        ts.isMetaProperty(node.expression.expression) &&
        node.arguments.length > 0
      ) {
        const arg0 = node.arguments[0];
        if (ts.isStringLiteral(arg0)) {
          globPatterns.push(arg0.text);
        } else if (ts.isArrayLiteralExpression(arg0)) {
          for (const el of arg0.elements) {
            if (ts.isStringLiteral(el)) globPatterns.push(el.text);
          }
        }
      }
    } else if (ts.isNewExpression(node)) {
      // new URL('./...', import.meta.url)
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'URL' &&
        node.arguments &&
        node.arguments.length >= 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        ts.isPropertyAccessExpression(node.arguments[1]) &&
        node.arguments[1].name.text === 'url' &&
        ts.isMetaProperty(node.arguments[1].expression)
      ) {
        moduleSpecs.push(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return { moduleSpecs, globPatterns };
}

function classifyAssetCategory(absPath: string): 'font' | 'icon' | 'other' {
  const ext = path.extname(absPath).toLowerCase();
  if (['.ttf', '.woff', '.woff2', '.otf', '.eot'].includes(ext)) return 'font';
  if (ext === '.svg') return 'icon';
  return 'other';
}

function discoverAppBuildFiles(): DiscoveredAppFiles {
  const entryHtml = path.normalize(path.join(APP_DIR, 'index.html'));
  const htmlSet = new Set<string>();
  const cssQueue: string[] = [];
  const cssVisited = new Set<string>();
  const jsQueue: string[] = [];
  const jsVisited = new Set<string>();
  const parsedSources = new Map<string, ParsedSource>();
  const assetFiles = new Map<string, 'font' | 'icon' | 'other'>();
  const importGraph = new Map<string, Set<string>>();

  if (isFile(entryHtml)) {
    htmlSet.add(entryHtml);
    const { scripts, stylesheets } = extractHtmlAppLinks(entryHtml);
    for (const s of scripts) jsQueue.push(s);
    for (const c of stylesheets) cssQueue.push(c);
  }

  // Walk CSS files & discover bundled assets (fonts, etc.)
  while (cssQueue.length > 0) {
    const cssPath = cssQueue.shift()!;
    if (cssVisited.has(cssPath)) continue;
    cssVisited.add(cssPath);
    const { imports, assets } = extractCssReferences(cssPath);
    for (const imp of imports) {
      if (!cssVisited.has(imp)) cssQueue.push(imp);
    }
    for (const asset of assets) {
      assetFiles.set(asset, classifyAssetCategory(asset));
    }
  }

  // Walk JS/TS dependency graph & import.meta.glob assets
  while (jsQueue.length > 0) {
    const modPath = jsQueue.shift()!;
    if (jsVisited.has(modPath)) continue;
    jsVisited.add(modPath);

    const content = fs.readFileSync(modPath, 'utf-8');
    const scriptKind = modPath.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const sf = ts.createSourceFile(modPath, content, ts.ScriptTarget.Latest, true, scriptKind);
    parsedSources.set(modPath, { content, sourceFile: sf });
    const { moduleSpecs, globPatterns } = extractJsTsSpecifiers(modPath, sf);

    const edges = new Set<string>();
    for (const spec of moduleSpecs) {
      const target = resolveAppModuleSpecifier(modPath, spec);
      if (!target) continue;
      if (target.endsWith('.js') || target.endsWith('.ts')) {
        edges.add(target);
        if (!jsVisited.has(target)) jsQueue.push(target);
      } else if (target.endsWith('.css')) {
        if (!cssVisited.has(target)) cssQueue.push(target);
      } else {
        assetFiles.set(target, classifyAssetCategory(target));
      }
    }
    importGraph.set(modPath, edges);

    for (const pattern of globPatterns) {
      for (const matched of expandAppGlob(modPath, pattern)) {
        if (matched.endsWith('.js') || matched.endsWith('.ts')) {
          edges.add(matched);
          if (!jsVisited.has(matched)) jsQueue.push(matched);
        } else {
          assetFiles.set(matched, classifyAssetCategory(matched));
        }
      }
    }
  }

  // Re-drain CSS queue in case a JS file imported a CSS file
  while (cssQueue.length > 0) {
    const cssPath = cssQueue.shift()!;
    if (cssVisited.has(cssPath)) continue;
    cssVisited.add(cssPath);
    const { imports, assets } = extractCssReferences(cssPath);
    for (const imp of imports) {
      if (!cssVisited.has(imp)) cssQueue.push(imp);
    }
    for (const asset of assets) {
      assetFiles.set(asset, classifyAssetCategory(asset));
    }
  }

  // Compare against all files physically present inside app/
  const includedAll = new Set<string>([
    ...htmlSet,
    ...cssVisited,
    ...jsVisited,
    ...assetFiles.keys(),
  ]);
  const unreferencedAppFiles: Array<{ relPath: string; bytes: number }> = [];
  for (const abs of listAllFilesRecursively(APP_DIR)) {
    if (!includedAll.has(abs)) {
      unreferencedAppFiles.push({
        relPath: toPosixRel(abs),
        bytes: fs.statSync(abs).size,
      });
    }
  }
  unreferencedAppFiles.sort((a, b) => b.bytes - a.bytes);

  return {
    htmlFiles: Array.from(htmlSet).sort(),
    cssFiles: Array.from(cssVisited).sort(),
    jsTsFiles: Array.from(jsVisited).sort(),
    parsedSources,
    assetFiles,
    importGraph,
    unreferencedAppFiles,
  };
}

// ---------------------------------------------------------------------------
// JS/TS AST Metrics & Complexity Analyzer
// ---------------------------------------------------------------------------

const BRANCH_BINARY_OPS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function classifyJsTsLines(sourceFile: ts.SourceFile, content: string): {
  breakdown: LineBreakdown;
  codeLineSet: Set<number>;
} {
  const lineStarts = sourceFile.getLineStarts();
  const totalLines = content.length === 0 ? 0 : lineStarts.length;
  const codeLineSet = new Set<number>();
  const commentLineSet = new Set<number>();

  // Monotonic O(N) cursor over sorted lineStarts (tokens arrive in strictly non-decreasing offset order)
  let lineCursor = 0;
  const lineOfOffset = (pos: number): number => {
    while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= pos) {
      lineCursor++;
    }
    return lineCursor + 1; // 1-based
  };

  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, content);
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (
      token !== ts.SyntaxKind.WhitespaceTrivia &&
      token !== ts.SyntaxKind.NewLineTrivia
    ) {
      const startPos = scanner.getTokenPos();
      const endPos = Math.max(startPos, scanner.getTextPos() - 1);
      const startLine = lineOfOffset(startPos);
      const endLine = lineOfOffset(endPos);
      const targetSet =
        token === ts.SyntaxKind.SingleLineCommentTrivia ||
        token === ts.SyntaxKind.MultiLineCommentTrivia
          ? commentLineSet
          : codeLineSet;
      for (let ln = startLine; ln <= endLine; ln++) {
        targetSet.add(ln);
      }
    }
    token = scanner.scan();
  }

  let sloc = 0;
  let commentLines = 0;
  let blankLines = 0;
  for (let ln = 1; ln <= totalLines; ln++) {
    if (codeLineSet.has(ln)) sloc++;
    else if (commentLineSet.has(ln)) commentLines++;
    else blankLines++;
  }

  return {
    breakdown: { totalLines, sloc, commentLines, blankLines },
    codeLineSet,
  };
}

function getPropertyNameText(name: ts.PropertyName | undefined): string {
  if (!name) return '<computed>';
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  if (ts.isPrivateIdentifier(name)) return name.text;
  return '<computed>';
}

/**
 * If a property assignment lives inside an object literal that has a sibling
 * `id: '...'` or `name: '...'` property (e.g. validation rule definitions),
 * returns that identifier to make function hotspot names self-explanatory.
 */
function findSiblingObjectId(propAssign: ts.PropertyAssignment): string | null {
  const obj = propAssign.parent;
  if (!ts.isObjectLiteralExpression(obj)) return null;
  for (const prop of obj.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      (prop.name.text === 'id' || prop.name.text === 'name') &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text;
    }
  }
  // Check if the object literal itself is assigned to a named property (e.g. commands.open = { run: ... })
  if (ts.isPropertyAssignment(obj.parent)) {
    return getPropertyNameText(obj.parent.name);
  }
  if (ts.isVariableDeclaration(obj.parent) && ts.isIdentifier(obj.parent.name)) {
    return obj.parent.name.text;
  }
  return null;
}

function isStandaloneFunctionNode(node: ts.Node): node is ts.FunctionLikeDeclaration {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  ) {
    return Boolean(node.body);
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && parent.initializer === node) return true;
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) return true;
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === node
    ) {
      return true;
    }
    if (ts.isExportAssignment(parent) && parent.expression === node) return true;
  }
  return false;
}

function resolveFunctionName(
  node: ts.FunctionLikeDeclaration,
  enclosingClass: string | null,
  enclosingFn: string | null,
  sourceFile: ts.SourceFile
): string {
  const prefix = (base: string): string => (enclosingFn ? `${enclosingFn} › ${base}` : base);

  if (ts.isConstructorDeclaration(node)) {
    return `${enclosingClass || 'Class'}.constructor`;
  }
  if (ts.isMethodDeclaration(node)) {
    const prop = getPropertyNameText(node.name);
    if (enclosingClass) return `${enclosingClass}.${prop}`;
    const parent = node.parent;
    if (ts.isObjectLiteralExpression(parent)) {
      if (ts.isPropertyAssignment(parent.parent)) {
        return `${getPropertyNameText(parent.parent.name)}.${prop}`;
      }
      if (ts.isVariableDeclaration(parent.parent) && ts.isIdentifier(parent.parent.name)) {
        return `${parent.parent.name.text}.${prop}`;
      }
    }
    return prefix(prop);
  }
  if (ts.isGetAccessorDeclaration(node)) {
    return `${enclosingClass || 'Object'}.get ${getPropertyNameText(node.name)}`;
  }
  if (ts.isSetAccessorDeclaration(node)) {
    return `${enclosingClass || 'Object'}.set ${getPropertyNameText(node.name)}`;
  }
  if (ts.isFunctionDeclaration(node)) {
    return prefix(node.name?.text || '<default>');
  }

  // ArrowFunction / FunctionExpression
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return prefix(parent.name.text);
  }
  if (ts.isPropertyAssignment(parent)) {
    const prop = getPropertyNameText(parent.name);
    const owner = findSiblingObjectId(parent);
    return owner ? `${owner}.${prop}` : prefix(prop);
  }
  if (ts.isBinaryExpression(parent)) {
    return prefix(parent.left.getText(sourceFile).trim());
  }
  if (ts.isExportAssignment(parent)) {
    return 'export default';
  }
  if (ts.isFunctionExpression(node) && node.name) {
    return prefix(node.name.text);
  }
  const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  return `<fn>@L${line}`;
}

function isDecisionNode(node: ts.Node): boolean {
  switch (node.kind) {
    case ts.SyntaxKind.IfStatement:
    case ts.SyntaxKind.ForStatement:
    case ts.SyntaxKind.ForInStatement:
    case ts.SyntaxKind.ForOfStatement:
    case ts.SyntaxKind.WhileStatement:
    case ts.SyntaxKind.DoStatement:
    case ts.SyntaxKind.CaseClause:
    case ts.SyntaxKind.CatchClause:
    case ts.SyntaxKind.ConditionalExpression:
      return true;
    case ts.SyntaxKind.BinaryExpression:
      return BRANCH_BINARY_OPS.has((node as ts.BinaryExpression).operatorToken.kind);
    default:
      return false;
  }
}

function incrementsNesting(node: ts.Node): boolean {
  switch (node.kind) {
    case ts.SyntaxKind.IfStatement:
      // Treat `else if` chains at the same nesting level as their parent `if`
      return !(
        node.parent &&
        ts.isIfStatement(node.parent) &&
        node.parent.elseStatement === node
      );
    case ts.SyntaxKind.ForStatement:
    case ts.SyntaxKind.ForInStatement:
    case ts.SyntaxKind.ForOfStatement:
    case ts.SyntaxKind.WhileStatement:
    case ts.SyntaxKind.DoStatement:
    case ts.SyntaxKind.SwitchStatement:
    case ts.SyntaxKind.TryStatement:
      return true;
    default:
      return false;
  }
}

function measureFunctionBody(
  fnNode: ts.FunctionLikeDeclaration,
  sourceFile: ts.SourceFile,
  codeLineSet: Set<number>
): { sloc: number; cc: number; maxNesting: number; line: number; endLine: number } {
  const line = sourceFile.getLineAndCharacterOfPosition(fnNode.getStart(sourceFile)).line + 1;
  const endLine = sourceFile.getLineAndCharacterOfPosition(fnNode.getEnd()).line + 1;

  let sloc = 0;
  for (let ln = line; ln <= endLine; ln++) {
    if (codeLineSet.has(ln)) sloc++;
  }

  let cc = 1;
  let maxNesting = 0;

  const walkBody = (node: ts.Node, depth: number): void => {
    // Do not absorb standalone nested functions (they get their own FunctionMetric)
    if (node !== fnNode && isStandaloneFunctionNode(node)) {
      return;
    }

    if (isDecisionNode(node)) {
      cc++;
    }

    let nextDepth = depth;
    const isInlineBlockCallback =
      node !== fnNode &&
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      ts.isBlock(node.body);

    if (incrementsNesting(node) || isInlineBlockCallback) {
      nextDepth = depth + 1;
      if (nextDepth > maxNesting) maxNesting = nextDepth;
    }

    ts.forEachChild(node, (child) => walkBody(child, nextDepth));
  };

  if (fnNode.body) {
    walkBody(fnNode.body, 0);
  }

  return { sloc, cc, maxNesting, line, endLine };
}

function analyzeJsTsFile(absPath: string, cached?: ParsedSource): JsTsFileMetric {
  const content = cached ? cached.content : fs.readFileSync(absPath, 'utf-8');
  const bytes = Buffer.byteLength(content, 'utf-8');
  const relPath = toPosixRel(absPath);
  const layer: 'core' | 'js' = relPath.startsWith('app/core/') ? 'core' : 'js';
  const scriptKind = absPath.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS;
  const sourceFile =
    cached ? cached.sourceFile : ts.createSourceFile(absPath, content, ts.ScriptTarget.Latest, true, scriptKind);

  const { breakdown, codeLineSet } = classifyJsTsLines(sourceFile, content);

  let classes = 0;
  let webComponents = 0;
  let exports = 0;
  let topLevelDecisions = 0;
  const functions: FunctionMetric[] = [];

  const hasExportModifier = (node: ts.Node): boolean => {
    if (!ts.canHaveModifiers(node)) return false;
    const mods = ts.getModifiers(node);
    return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  };

  const walk = (
    node: ts.Node,
    enclosingClass: string | null,
    enclosingFn: string | null
  ): void => {
    // Count exports
    if (
      ts.isExportDeclaration(node) ||
      ts.isExportAssignment(node) ||
      hasExportModifier(node)
    ) {
      exports++;
    }

    // Count Web Component registrations: defineEl('ui-...', ...) or customElements.define(...)
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === 'defineEl') {
        webComponents++;
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'define' &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === 'customElements'
      ) {
        webComponents++;
      }
    }

    // Classes
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      classes++;
      const className = node.name?.text || '<AnonymousClass>';
      ts.forEachChild(node, (child) => walk(child, className, enclosingFn));
      return;
    }

    // Standalone measurable functions
    if (isStandaloneFunctionNode(node)) {
      const fnName = resolveFunctionName(node, enclosingClass, enclosingFn, sourceFile);
      const measured = measureFunctionBody(node, sourceFile, codeLineSet);
      functions.push({
        name: fnName,
        relPath,
        line: measured.line,
        endLine: measured.endLine,
        sloc: measured.sloc,
        cc: measured.cc,
        maxNesting: measured.maxNesting,
        params: node.parameters.length,
      });
      // Still traverse inside to discover nested standalone functions/classes
      if (node.body) {
        ts.forEachChild(node.body, (child) => walk(child, enclosingClass, fnName));
      }
      return;
    }

    // Top-level decision statements outside any standalone function
    if (!enclosingFn && isDecisionNode(node)) {
      topLevelDecisions++;
    }

    ts.forEachChild(node, (child) => walk(child, enclosingClass, enclosingFn));
  };

  ts.forEachChild(sourceFile, (child) => walk(child, null, null));

  const fnCCSums = functions.reduce((acc, f) => acc + f.cc, 0);
  const totalCC = fnCCSums + topLevelDecisions;
  const maxFnCC = functions.reduce((m, f) => Math.max(m, f.cc), 0);
  const maxFnSloc = functions.reduce((m, f) => Math.max(m, f.sloc), 0);
  const avgFnSloc =
    functions.length > 0
      ? functions.reduce((acc, f) => acc + f.sloc, 0) / functions.length
      : 0;
  const maxNesting = functions.reduce((m, f) => Math.max(m, f.maxNesting), 0);

  return {
    absPath,
    relPath,
    layer,
    bytes,
    ...breakdown,
    classes,
    webComponents,
    exports,
    functions,
    topLevelDecisions,
    totalCC,
    maxFnCC,
    maxFnSloc,
    avgFnSloc,
    maxNesting,
    fanIn: 0,
    fanOut: 0,
  };
}

// ---------------------------------------------------------------------------
// Import Graph Coupling & Cycle Detection
// ---------------------------------------------------------------------------

function analyzeImportGraph(
  files: JsTsFileMetric[],
  graph: Map<string, Set<string>>
): { edges: number; cycles: string[][] } {
  const byAbs = new Map(files.map((f) => [f.absPath, f]));
  let edgeCount = 0;

  for (const [src, targets] of graph.entries()) {
    const srcMetric = byAbs.get(src);
    const validTargets = Array.from(targets).filter((t) => byAbs.has(t));
    if (srcMetric) srcMetric.fanOut = validTargets.length;
    for (const t of validTargets) {
      edgeCount++;
      const tMetric = byAbs.get(t);
      if (tMetric) tMetric.fanIn++;
    }
  }

  // DFS cycle detection
  const cycles: string[][] = [];
  const state = new Map<string, number>(); // 0 unvisited, 1 visiting, 2 visited
  const stack: string[] = [];

  const dfs = (node: string): void => {
    state.set(node, 1);
    stack.push(node);
    const neighbors = graph.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        if (!byAbs.has(next)) continue;
        if (state.get(next) === 1) {
          const idx = stack.indexOf(next);
          cycles.push(stack.slice(idx).concat(next).map(toPosixRel));
        } else if (!state.get(next)) {
          dfs(next);
        }
      }
    }
    stack.pop();
    state.set(node, 2);
  };

  for (const f of files) {
    if (!state.get(f.absPath)) dfs(f.absPath);
  }

  return { edges: edgeCount, cycles };
}

// ---------------------------------------------------------------------------
// CSS & HTML Analyzers
// ---------------------------------------------------------------------------

function analyzeCssFile(absPath: string): CssFileMetric {
  const content = fs.readFileSync(absPath, 'utf-8');
  const bytes = Buffer.byteLength(content, 'utf-8');
  const lines = content.split(/\r\n|\n|\r/);
  const totalLines = content.length === 0 ? 0 : lines.length;

  let sloc = 0;
  let commentLines = 0;
  let blankLines = 0;
  let inBlockComment = false;

  for (const rawLine of lines) {
    let i = 0;
    let hasCode = false;
    let hasComment = false;

    while (i < rawLine.length) {
      if (inBlockComment) {
        hasComment = true;
        const end = rawLine.indexOf('*/', i);
        if (end === -1) {
          i = rawLine.length;
        } else {
          inBlockComment = false;
          i = end + 2;
        }
      } else {
        const start = rawLine.indexOf('/*', i);
        if (start === -1) {
          if (rawLine.slice(i).trim().length > 0) hasCode = true;
          i = rawLine.length;
        } else {
          if (rawLine.slice(i, start).trim().length > 0) hasCode = true;
          hasComment = true;
          inBlockComment = true;
          i = start + 2;
        }
      }
    }

    if (hasCode) sloc++;
    else if (hasComment) commentLines++;
    else blankLines++;
  }

  const stripped = content.replace(/\/\*[\s\S]*?\*\//g, '');
  const mediaQueries = (stripped.match(/@media\b/gi) || []).length;
  const keyframes = (stripped.match(/@keyframes\b/gi) || []).length;
  const fontFaces = (stripped.match(/@font-face\b/gi) || []).length;
  const importantCount = (stripped.match(/!important\b/gi) || []).length;
  const customProperties = (stripped.match(/(?:^|[{;\s])--[a-zA-Z0-9_-]+\s*:/gm) || []).length;

  // Count style rule blocks and comma-separated selectors (skipping @media/@keyframes/@font-face wrappers)
  let ruleBlocks = 0;
  let selectors = 0;
  let braceDepth = 0;
  let keyframesDepth: number | null = null;
  let buf = '';

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (ch === '{') {
      const header = buf.trim();
      buf = '';
      braceDepth++;
      if (/^@keyframes\b/i.test(header)) {
        keyframesDepth = braceDepth;
      } else if (
        keyframesDepth === null &&
        header.length > 0 &&
        !header.startsWith('@')
      ) {
        ruleBlocks++;
        // Count top-level commas (outside parens/brackets) in selector list
        let paren = 0;
        let bracket = 0;
        let selCount = 1;
        for (const c of header) {
          if (c === '(') paren++;
          else if (c === ')') paren = Math.max(0, paren - 1);
          else if (c === '[') bracket++;
          else if (c === ']') bracket = Math.max(0, bracket - 1);
          else if (c === ',' && paren === 0 && bracket === 0) selCount++;
        }
        selectors += selCount;
      }
    } else if (ch === '}') {
      if (keyframesDepth === braceDepth) keyframesDepth = null;
      braceDepth = Math.max(0, braceDepth - 1);
      buf = '';
    } else if (ch === ';') {
      buf = '';
    } else {
      buf += ch;
    }
  }

  return {
    absPath,
    relPath: toPosixRel(absPath),
    bytes,
    totalLines,
    sloc,
    commentLines,
    blankLines,
    ruleBlocks,
    selectors,
    customProperties,
    mediaQueries,
    keyframes,
    fontFaces,
    importantCount,
  };
}

function analyzeHtmlFile(absPath: string): HtmlFileMetric {
  const content = fs.readFileSync(absPath, 'utf-8');
  const bytes = Buffer.byteLength(content, 'utf-8');
  const lines = content.split(/\r\n|\n|\r/);
  const totalLines = content.length === 0 ? 0 : lines.length;

  let sloc = 0;
  let commentLines = 0;
  let blankLines = 0;
  let inComment = false;

  for (const rawLine of lines) {
    let i = 0;
    let hasCode = false;
    let hasComment = false;
    while (i < rawLine.length) {
      if (inComment) {
        hasComment = true;
        const end = rawLine.indexOf('-->', i);
        if (end === -1) i = rawLine.length;
        else {
          inComment = false;
          i = end + 3;
        }
      } else {
        const start = rawLine.indexOf('<!--', i);
        if (start === -1) {
          if (rawLine.slice(i).trim().length > 0) hasCode = true;
          i = rawLine.length;
        } else {
          if (rawLine.slice(i, start).trim().length > 0) hasCode = true;
          hasComment = true;
          inComment = true;
          i = start + 4;
        }
      }
    }
    if (hasCode) sloc++;
    else if (hasComment) commentLines++;
    else blankLines++;
  }

  const stripped = content.replace(/<!--[\s\S]*?-->/g, '');
  const tagMatches = stripped.match(/<([a-z][a-z0-9-]*)\b/gi) || [];
  const customElements = tagMatches.filter((t) => t.includes('-')).length;

  return {
    absPath,
    relPath: toPosixRel(absPath),
    bytes,
    totalLines,
    sloc,
    commentLines,
    blankLines,
    elements: tagMatches.length,
    customElements,
  };
}

// ---------------------------------------------------------------------------
// Metric Collection Orchestrator
// ---------------------------------------------------------------------------

export function collectAppMetrics(): AppMetricsReport {
  const t0 = performance.now();

  const discovered = discoverAppBuildFiles();
  const jsTsFiles = discovered.jsTsFiles.map((p) =>
    analyzeJsTsFile(p, discovered.parsedSources.get(p))
  );
  const { edges: importEdges, cycles } = analyzeImportGraph(jsTsFiles, discovered.importGraph);
  const cssFiles = discovered.cssFiles.map(analyzeCssFile);
  const htmlFiles = discovered.htmlFiles.map(analyzeHtmlFile);

  const assetFiles: AssetFileMetric[] = Array.from(discovered.assetFiles.entries())
    .map(([absPath, category]) => ({
      absPath,
      relPath: toPosixRel(absPath),
      category,
      bytes: fs.statSync(absPath).size,
    }))
    .sort((a, b) => b.bytes - a.bytes);

  let externalRuntimeDeps = 0;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
    externalRuntimeDeps = Object.keys(pkg.dependencies || {}).length;
  } catch {
    externalRuntimeDeps = 0;
  }

  const analysisMs = performance.now() - t0;
  const processMs = process.uptime() * 1000;

  return {
    jsTsFiles,
    cssFiles,
    htmlFiles,
    assetFiles,
    unreferencedAppFiles: discovered.unreferencedAppFiles,
    importEdges,
    cycles,
    externalRuntimeDeps,
    analysisMs,
    processMs,
  };
}

// ---------------------------------------------------------------------------
// CLI BI Report Formatter
// ---------------------------------------------------------------------------

const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

function paint(text: string, ...codes: string[]): string {
  if (!USE_COLOR || codes.length === 0) return text;
  return `${codes.join('')}${text}${ANSI.reset}`;
}

function fmtInt(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function fmtKB(bytes: number): string {
  return (bytes / 1024).toFixed(1);
}

function fmtPct(part: number, total: number): string {
  if (total <= 0) return '0.0%';
  return `${((part / total) * 100).toFixed(1)}%`;
}

function fmtMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s (${Math.round(ms).toLocaleString('en-US')}ms)` : `${ms.toFixed(1)} ms`;
}

const EIGHTH_BLOCKS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'];

function bar(ratio: number, width = 10): string {
  const clamped = Math.max(0, Math.min(1, ratio));
  const totalEighths = Math.round(clamped * width * 8);
  const full = Math.floor(totalEighths / 8);
  const rem = totalEighths % 8;
  if (full >= width) return '█'.repeat(width);
  const partial = rem > 0 ? EIGHTH_BLOCKS[rem] : '';
  const empty = Math.max(0, width - full - (partial ? 1 : 0));
  return '█'.repeat(full) + partial + '░'.repeat(empty);
}

function padR(str: string, len: number): string {
  return str.length >= len ? str.slice(0, len) : str + ' '.repeat(len - str.length);
}

function padL(str: string, len: number): string {
  return str.length >= len ? str : ' '.repeat(len - str.length) + str;
}

function truncate(str: string, maxLen: number): string {
  if (str.length <= maxLen) return str;
  return str.slice(0, Math.max(1, maxLen - 1)) + '…';
}

function ccColor(cc: number): string[] {
  if (cc >= 21) return [ANSI.bold, ANSI.red];
  if (cc >= 11) return [ANSI.yellow];
  return [ANSI.green];
}

export function printAppMetricsReport(report: AppMetricsReport): void {
  const W = 99;
  const heavyRule = '='.repeat(W);
  const thinRule = '─'.repeat(W);

  // Aggregate totals
  const coreFiles = report.jsTsFiles.filter((f) => f.layer === 'core');
  const jsFiles = report.jsTsFiles.filter((f) => f.layer === 'js');
  const fontAssets = report.assetFiles.filter((a) => a.category === 'font');
  const iconAssets = report.assetFiles.filter((a) => a.category === 'icon');
  const otherAssets = report.assetFiles.filter((a) => a.category === 'other');

  const codeFileCount = report.jsTsFiles.length + report.cssFiles.length + report.htmlFiles.length;
  const assetFileCount = report.assetFiles.length;
  const totalFiles = codeFileCount + assetFileCount;

  const coreBytes = coreFiles.reduce((s, f) => s + f.bytes, 0);
  const jsBytes = jsFiles.reduce((s, f) => s + f.bytes, 0);
  const cssBytes = report.cssFiles.reduce((s, f) => s + f.bytes, 0);
  const htmlBytes = report.htmlFiles.reduce((s, f) => s + f.bytes, 0);
  const fontBytes = fontAssets.reduce((s, f) => s + f.bytes, 0);
  const iconBytes = iconAssets.reduce((s, f) => s + f.bytes, 0);
  const otherAssetBytes = otherAssets.reduce((s, f) => s + f.bytes, 0);

  const codeBytes = coreBytes + jsBytes + cssBytes + htmlBytes;
  const assetBytes = fontBytes + iconBytes + otherAssetBytes;
  const totalBytes = codeBytes + assetBytes;

  const allCodeEntries: LineBreakdown[] = [
    ...report.jsTsFiles,
    ...report.cssFiles,
    ...report.htmlFiles,
  ];
  const totalLines = allCodeEntries.reduce((s, f) => s + f.totalLines, 0);
  const totalSloc = allCodeEntries.reduce((s, f) => s + f.sloc, 0);
  const totalComments = allCodeEntries.reduce((s, f) => s + f.commentLines, 0);
  const totalBlank = allCodeEntries.reduce((s, f) => s + f.blankLines, 0);

  const jsTsSloc = report.jsTsFiles.reduce((s, f) => s + f.sloc, 0);
  const allFunctions = report.jsTsFiles.flatMap((f) => f.functions);
  const totalFunctions = allFunctions.length;
  const totalClasses = report.jsTsFiles.reduce((s, f) => s + f.classes, 0);
  const totalWebComponents = report.jsTsFiles.reduce((s, f) => s + f.webComponents, 0);
  const totalCC = report.jsTsFiles.reduce((s, f) => s + f.totalCC, 0);
  const avgCC = totalFunctions > 0 ? totalCC / totalFunctions : 0;
  const maxCCFn = allFunctions.reduce<FunctionMetric | null>(
    (best, fn) => (!best || fn.cc > best.cc ? fn : best),
    null
  );
  const maxNesting = report.jsTsFiles.reduce((m, f) => Math.max(m, f.maxNesting), 0);

  const dagStatus =
    report.cycles.length === 0
      ? paint(`DAG: 0 cycles, ${report.importEdges} edges`, ANSI.green)
      : paint(`${report.cycles.length} CYCLE(S), ${report.importEdges} edges`, ANSI.bold, ANSI.red);

  // Header
  console.log('\n' + paint(heavyRule, ANSI.cyan));
  console.log(paint('  PRE-BUILD /app — CODE SIZE & COMPLEXITY BI REPORT', ANSI.bold, ANSI.cyan));
  console.log(paint(heavyRule, ANSI.cyan));
  console.log(
    paint(
      '  Scope   : Pre-build files inside app/ bundled into the offline install (traced from app/index.html)',
      ANSI.dim
    )
  );
  console.log(
    paint(
      '  Excluded: Outside app/ (web/, brand/, articles/, public/, test/, dist/) + unreferenced app/ files',
      ANSI.dim
    )
  );

  // 1. Executive KPI Box
  const kpiLines: string[] = [
    `Offline /app Footprint : ${fmtInt(totalFiles)} files | ${fmtKB(totalBytes)} KB (Code ${fmtKB(codeBytes)} KB [${fmtPct(codeBytes, totalBytes)}] | Assets ${fmtKB(assetBytes)} KB [${fmtPct(assetBytes, totalBytes)}])`,
    `Source Code Volume     : ${fmtInt(codeFileCount)} files | ${fmtInt(totalLines)} lines | ${fmtInt(totalSloc)} SLOC | ${fmtInt(totalComments)} cmt (${fmtPct(totalComments, totalSloc + totalComments)}) | ${fmtInt(totalBlank)} blank`,
    `Logic & Architecture   : ${fmtInt(totalFunctions)} fns | ${fmtInt(totalClasses)} classes (${fmtInt(totalWebComponents)} custom elements) | ${report.externalRuntimeDeps} npm runtime deps`,
    `Complexity & Graph     : ${fmtInt(totalCC)} CC | Avg ${avgCC.toFixed(1)}/fn | Max CC ${maxCCFn ? maxCCFn.cc : 0} | Nest ${maxNesting} | ${dagStatus}`,
  ];

  if (report.unreferencedAppFiles.length > 0) {
    const unrefBytes = report.unreferencedAppFiles.reduce((s, f) => s + f.bytes, 0);
    kpiLines.push(
      `Hygiene (Unreferenced) : ${report.unreferencedAppFiles.length} file(s) in app/ NOT bundled (${fmtKB(unrefBytes)} KB — listed under Bundled Assets)`
    );
  } else {
    kpiLines.push(`Hygiene (Unreferenced) : 0 unreferenced files in app/ (100% build utilization)`);
  }

  const maxKpiContent = Math.max(
    W - 4,
    ...kpiLines.map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').length)
  );
  const boxW = maxKpiContent + 4;
  console.log('\n' + paint('┌─ EXECUTIVE KPIs ' + '─'.repeat(boxW - 19) + '┐', ANSI.cyan));
  for (const line of kpiLines) {
    const rawLen = line.replace(/\x1b\[[0-9;]*m/g, '').length;
    const pad = Math.max(0, boxW - 4 - rawLen);
    console.log(paint('│ ', ANSI.cyan) + line + ' '.repeat(pad) + paint(' │', ANSI.cyan));
  }
  console.log(paint('└' + '─'.repeat(boxW - 2) + '┘', ANSI.cyan));

  // 2. Layer & Subsystem Breakdown
  console.log('\n' + paint('▸ BREAKDOWN BY LAYER (Size & Complexity Share)', ANSI.bold, ANSI.cyan));
  const layerHeader =
    `${padR('Layer', 28)} ${padL('Files', 5)} ${padL('KB', 7)}  ${padR('Size Share', 16)} ${padL('SLOC', 7)} ${padL('Fns', 5)} ${padL('TotCC', 6)}  ${padR('CC Share', 15)}`;
  console.log(paint(layerHeader, ANSI.bold));
  console.log(paint(thinRule, ANSI.dim));

  interface LayerRow {
    label: string;
    files: number;
    bytes: number;
    sloc: number | null;
    fns: number | null;
    cc: number | null;
  }

  const layerRows: LayerRow[] = [
    {
      label: 'UI & Worker (app/js)',
      files: jsFiles.length,
      bytes: jsBytes,
      sloc: jsFiles.reduce((s, f) => s + f.sloc, 0),
      fns: jsFiles.reduce((s, f) => s + f.functions.length, 0),
      cc: jsFiles.reduce((s, f) => s + f.totalCC, 0),
    },
    {
      label: 'Bundled Fonts (app/fonts)',
      files: fontAssets.length,
      bytes: fontBytes,
      sloc: null,
      fns: null,
      cc: null,
    },
    {
      label: 'Core Engine (app/core)',
      files: coreFiles.length,
      bytes: coreBytes,
      sloc: coreFiles.reduce((s, f) => s + f.sloc, 0),
      fns: coreFiles.reduce((s, f) => s + f.functions.length, 0),
      cc: coreFiles.reduce((s, f) => s + f.totalCC, 0),
    },
    {
      label: 'Stylesheet (app/style.css)',
      files: report.cssFiles.length,
      bytes: cssBytes,
      sloc: report.cssFiles.reduce((s, f) => s + f.sloc, 0),
      fns: null,
      cc: null,
    },
    {
      label: 'SVG Icons (app/icons)',
      files: iconAssets.length,
      bytes: iconBytes,
      sloc: null,
      fns: null,
      cc: null,
    },
    {
      label: 'HTML Entry (app/index.html)',
      files: report.htmlFiles.length,
      bytes: htmlBytes,
      sloc: report.htmlFiles.reduce((s, f) => s + f.sloc, 0),
      fns: null,
      cc: null,
    },
  ];
  if (otherAssets.length > 0) {
    layerRows.push({
      label: 'Other Bundled Assets',
      files: otherAssets.length,
      bytes: otherAssetBytes,
      sloc: null,
      fns: null,
      cc: null,
    });
  }
  layerRows.sort((a, b) => b.bytes - a.bytes);

  for (const row of layerRows) {
    const sizeShare = `${bar(row.bytes / totalBytes, 9)} ${padL(fmtPct(row.bytes, totalBytes), 5)}`;
    const ccShare =
      row.cc !== null
        ? `${bar(row.cc / totalCC, 8)} ${padL(fmtPct(row.cc, totalCC), 5)}`
        : paint('────────       ', ANSI.dim);
    console.log(
      `${padR(row.label, 28)} ${padL(String(row.files), 5)} ${padL(fmtKB(row.bytes), 7)}  ${sizeShare} ${padL(row.sloc !== null ? fmtInt(row.sloc) : '-', 7)} ${padL(row.fns !== null ? fmtInt(row.fns) : '-', 5)} ${padL(row.cc !== null ? fmtInt(row.cc) : '-', 6)}  ${ccShare}`
    );
  }
  console.log(paint(thinRule, ANSI.dim));
  console.log(
    paint(
      `${padR('TOTAL /app OFFLINE BUILD', 28)} ${padL(String(totalFiles), 5)} ${padL(fmtKB(totalBytes), 7)}  ${padR('100.0%', 16)} ${padL(fmtInt(totalSloc), 7)} ${padL(fmtInt(totalFunctions), 5)} ${padL(fmtInt(totalCC), 6)}  100.0%`,
      ANSI.bold
    )
  );

  // 3. Top 10 JS/TS Modules — Size, Complexity & Coupling
  const sortedModules = [...report.jsTsFiles].sort((a, b) => b.totalCC - a.totalCC || b.sloc - a.sloc);
  const topModules = sortedModules.slice(0, 10);
  const restModules = sortedModules.slice(10);
  const maxModCC = topModules.length > 0 ? topModules[0].totalCC : 1;

  console.log(
    '\n' +
      paint(
        `▸ TOP ${topModules.length} JS/TS MODULES — SIZE, COMPLEXITY & COUPLING (ranked by Total CC; bar relative to #1)`,
        ANSI.bold,
        ANSI.cyan
      )
  );
  const modHeader =
    `${padR('Module', 26)} ${padL('KB', 5)} ${padL('SLOC', 6)} ${padL('Cmt%', 4)} ${padL('Fns', 4)} ${padL('MaxFn', 5)} ${padL('TotCC', 5)} ${padL('MaxCC', 5)} ${padL('Nest', 4)} ${padL('In/Out', 6)}  ${padR('CC Share', 15)}`;
  console.log(paint(modHeader, ANSI.bold));
  console.log(paint(thinRule, ANSI.dim));

  for (const m of topModules) {
    const cmtPct = m.sloc + m.commentLines > 0 ? Math.round((m.commentLines / (m.sloc + m.commentLines)) * 100) : 0;
    const coupling = `${m.fanIn}/${m.fanOut}`;
    const relBar = bar(maxModCC > 0 ? m.totalCC / maxModCC : 0, 8);
    const shareStr = `${relBar} ${padL(fmtPct(m.totalCC, totalCC), 5)}`;
    const maxCcText = paint(padL(String(m.maxFnCC), 5), ...ccColor(m.maxFnCC));
    console.log(
      `${padR(truncate(m.relPath, 26), 26)} ${padL(fmtKB(m.bytes), 5)} ${padL(fmtInt(m.sloc), 6)} ${padL(cmtPct + '%', 4)} ${padL(String(m.functions.length), 4)} ${padL(String(m.maxFnSloc), 5)} ${padL(fmtInt(m.totalCC), 5)} ${maxCcText} ${padL(String(m.maxNesting), 4)} ${padL(coupling, 6)}  ${shareStr}`
    );
  }

  if (restModules.length > 0) {
    const restBytes = restModules.reduce((s, f) => s + f.bytes, 0);
    const restSloc = restModules.reduce((s, f) => s + f.sloc, 0);
    const restCmt = restModules.reduce((s, f) => s + f.commentLines, 0);
    const restCmtPct = restSloc + restCmt > 0 ? Math.round((restCmt / (restSloc + restCmt)) * 100) : 0;
    const restFns = restModules.reduce((s, f) => s + f.functions.length, 0);
    const restMaxFn = restModules.reduce((m, f) => Math.max(m, f.maxFnSloc), 0);
    const restCC = restModules.reduce((s, f) => s + f.totalCC, 0);
    const restMaxCC = restModules.reduce((m, f) => Math.max(m, f.maxFnCC), 0);
    const restMaxNest = restModules.reduce((m, f) => Math.max(m, f.maxNesting), 0);
    const restShare = `${'────────'} ${padL(fmtPct(restCC, totalCC), 5)}`;
    console.log(
      paint(
        `${padR(`+ ${restModules.length} other JS/TS modules`, 26)} ${padL(fmtKB(restBytes), 5)} ${padL(fmtInt(restSloc), 6)} ${padL(restCmtPct + '%', 4)} ${padL(String(restFns), 4)} ${padL(String(restMaxFn), 5)} ${padL(fmtInt(restCC), 5)} ${padL(String(restMaxCC), 5)} ${padL(String(restMaxNest), 4)} ${padL('-', 6)}  ${restShare}`,
        ANSI.dim
      )
    );
  }

  const allJsBytes = coreBytes + jsBytes;
  const allJsCmt = report.jsTsFiles.reduce((s, f) => s + f.commentLines, 0);
  const allJsCmtPct = jsTsSloc + allJsCmt > 0 ? Math.round((allJsCmt / (jsTsSloc + allJsCmt)) * 100) : 0;
  const maxFnSlocAll = report.jsTsFiles.reduce((m, f) => Math.max(m, f.maxFnSloc), 0);
  console.log(paint(thinRule, ANSI.dim));
  console.log(
    paint(
      `${padR(`TOTAL (${report.jsTsFiles.length} JS/TS modules)`, 26)} ${padL(fmtKB(allJsBytes), 5)} ${padL(fmtInt(jsTsSloc), 6)} ${padL(allJsCmtPct + '%', 4)} ${padL(String(totalFunctions), 4)} ${padL(String(maxFnSlocAll), 5)} ${padL(fmtInt(totalCC), 5)} ${padL(String(maxCCFn ? maxCCFn.cc : 0), 5)} ${padL(String(maxNesting), 4)} ${padL(report.importEdges + 'e', 6)}  ${padL('100.0%', 14)}`,
      ANSI.bold
    )
  );

  // 4. CSS & HTML Summary
  console.log('\n' + paint('▸ STYLESHEET & MARKUP METRICS', ANSI.bold, ANSI.cyan));
  console.log(paint(thinRule, ANSI.dim));
  for (const css of report.cssFiles) {
    const cmtPct = fmtPct(css.commentLines, css.sloc + css.commentLines);
    console.log(
      `  ${padR(css.relPath, 18)} ${padL(fmtKB(css.bytes), 5)} KB  |  ${fmtInt(css.totalLines)} lines (${fmtInt(css.sloc)} SLOC, ${cmtPct} cmt)`
    );
    console.log(
      `    Rules: ${fmtInt(css.ruleBlocks)}  |  Selectors: ${fmtInt(css.selectors)}  |  CSS Vars: ${fmtInt(css.customProperties)}  |  @media: ${css.mediaQueries}  |  @keyframes: ${css.keyframes}  |  @font-face: ${css.fontFaces}  |  !important: ${css.importantCount}`
    );
  }
  for (const html of report.htmlFiles) {
    console.log(
      `  ${padR(html.relPath, 18)} ${padL(fmtKB(html.bytes), 5)} KB  |  ${fmtInt(html.totalLines)} lines (${fmtInt(html.sloc)} SLOC)  |  Elements: ${html.elements} (${html.customElements} custom <ui-*> tags)`
    );
  }

  // 5. Complexity Distribution & Top 10 Function Hotspots
  console.log('\n' + paint('▸ FUNCTION COMPLEXITY DISTRIBUTION & TOP 10 HOTSPOTS', ANSI.bold, ANSI.cyan));
  const buckets = [
    { label: 'Simple    (CC  1-5 )', count: allFunctions.filter((f) => f.cc <= 5).length, color: [ANSI.green] },
    { label: 'Moderate  (CC  6-10)', count: allFunctions.filter((f) => f.cc >= 6 && f.cc <= 10).length, color: [ANSI.cyan] },
    { label: 'Complex   (CC 11-20)', count: allFunctions.filter((f) => f.cc >= 11 && f.cc <= 20).length, color: [ANSI.yellow] },
    { label: 'High Risk (CC 21+  )', count: allFunctions.filter((f) => f.cc >= 21).length, color: [ANSI.bold, ANSI.red] },
  ];
  for (const b of buckets) {
    const ratio = totalFunctions > 0 ? b.count / totalFunctions : 0;
    console.log(
      `  ${paint(b.label, ...b.color)}  ${padL(String(b.count), 4)} fns  ${padL(fmtPct(b.count, totalFunctions), 6)}  ${paint(bar(ratio, 26), ...b.color)}`
    );
  }

  const topFns = [...allFunctions]
    .sort((a, b) => b.cc - a.cc || b.sloc - a.sloc)
    .slice(0, 10);

  console.log('');
  const fnHeader =
    `${padL('#', 2)}  ${padR('Function', 38)} ${padR('Location', 33)} ${padL('SLOC', 5)} ${padL('CC', 4)} ${padL('Nest', 4)} ${padL('Args', 4)}`;
  console.log(paint(fnHeader, ANSI.bold));
  console.log(paint(thinRule, ANSI.dim));
  topFns.forEach((fn, idx) => {
    const loc = `${fn.relPath}:${fn.line}`;
    const ccStr = paint(padL(String(fn.cc), 4), ...ccColor(fn.cc));
    console.log(
      `${padL(String(idx + 1), 2)}  ${padR(truncate(fn.name, 38), 38)} ${padR(truncate(loc, 33), 33)} ${padL(String(fn.sloc), 5)} ${ccStr} ${padL(String(fn.maxNesting), 4)} ${padL(String(fn.params), 4)}`
    );
  });

  // Pareto Concentration BI Insights
  const top3Modules = sortedModules.slice(0, 3);
  const top3Sloc = top3Modules.reduce((s, f) => s + f.sloc, 0);
  const top3CC = top3Modules.reduce((s, f) => s + f.totalCC, 0);
  const top10FnCC = topFns.reduce((s, f) => s + f.cc, 0);
  const top3Names = top3Modules.map((m) => path.basename(m.relPath)).join(', ');

  console.log(paint(thinRule, ANSI.dim));
  console.log(
    paint('  Pareto Insight: ', ANSI.bold, ANSI.magenta) +
      `Top 3 files (${top3Names}) hold ${fmtPct(top3Sloc, jsTsSloc)} of JS/TS SLOC & ${fmtPct(top3CC, totalCC)} of CC`
  );
  console.log(
    '                  ' +
      `Top 10 functions (${fmtPct(topFns.length, totalFunctions)} of fns) account for ${fmtPct(top10FnCC, totalCC)} of all branching complexity`
  );

  // 6. Bundled Assets Breakdown
  console.log('\n' + paint('▸ BUNDLED /app ASSETS', ANSI.bold, ANSI.cyan));
  console.log(paint(thinRule, ANSI.dim));
  const fontSummary = fontAssets
    .map((f) => `${path.basename(f.relPath)} (${fmtKB(f.bytes)} KB)`)
    .join(', ');
  console.log(
    `  Fonts (${fontAssets.length}) : ${fmtKB(fontBytes)} KB (${fmtPct(fontBytes, totalBytes)} of /app) — ${fontSummary}`
  );
  if (iconAssets.length > 0) {
    const avgIconBytes = Math.round(iconBytes / iconAssets.length);
    const largestIcon = iconAssets[0];
    console.log(
      `  Icons (${iconAssets.length}): ${fmtKB(iconBytes)} KB (${fmtPct(iconBytes, totalBytes)} of /app) — avg ${avgIconBytes} B, largest: ${path.basename(largestIcon.relPath)} (${largestIcon.bytes} B)`
    );
  }
  if (report.unreferencedAppFiles.length > 0) {
    const unrefList = report.unreferencedAppFiles
      .map((f) => `${f.relPath} (${fmtKB(f.bytes)} KB)`)
      .join(', ');
    console.log(
      paint(`  Excluded (unreferenced in app/): ${unrefList}`, ANSI.yellow)
    );
  }

  // Timing footer
  console.log('\n' + paint(heavyRule, ANSI.cyan));
  console.log(
    paint('  ⏱  Metrics Analysis: ', ANSI.bold) +
      `${fmtMs(report.analysisMs)}  ${paint(`(Total process incl. vite-node startup: ${fmtMs(report.processMs)})`, ANSI.dim)}`
  );
  console.log(paint(heavyRule, ANSI.cyan) + '\n');
}

export function runAppMetricsReport(): AppMetricsReport {
  const report = collectAppMetrics();
  printAppMetricsReport(report);
  return report;
}

// Standalone execution entry point (`npm run metrics` / `vite-node test/appMetrics.ts`)
runAppMetricsReport();
