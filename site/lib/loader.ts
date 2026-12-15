// The skill's own Markdown, read at build time (and on each request under the dev server) from
// `skills/database-deslop/` in this repository: SKILL.md for the landing page, `/index.md` and
// `/llms.txt`, and each stack pack for its page and its `.md`. Only route loaders import this, so
// `node:fs` and Shiki never reach the browser's bundle.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DESLOP_PACKS,
  DESLOP_REFS_BASE_URL,
  findDeslopPack,
  RULE_COUNT,
  SITE_URL,
  type DeslopCategory,
  type DeslopRule,
  type PackDocBlock,
  type PackListItem,
  type PackTocItem,
  type ParsedPackPage,
  type RuleTag,
} from './content';
import { highlightCodeBlock } from './highlight';

const PACK_BY_FILE = new Map(DESLOP_PACKS.map((p) => [p.file, p]));

/** The folders of `references/` whose files are stack packs, each with a page of its own. */
const PACK_FOLDERS = ['orm', 'driver', 'dialect', 'runtime'] as const;

/** The skill's folder: the site runs from `site/`, the skill sits beside it under `skills/`. */
function skillDir(): string {
  const dir = path.resolve(process.cwd(), '..', 'skills', 'database-deslop');
  if (!existsSync(path.join(dir, 'SKILL.md'))) {
    throw new Error(`Missing ${path.join(dir, 'SKILL.md')}: run the site from its own folder, site/, in a checkout of the repository.`);
  }
  return dir;
}

function readCanonicalFile(relPath: string): string {
  const full = path.join(skillDir(), relPath);
  if (!existsSync(full)) {
    throw new Error(`Missing Database Deslop file: ${full}`);
  }
  return readFileSync(full, 'utf8');
}

/** Fails when a pack the site lists has no file, or a pack file has no entry in `DESLOP_PACKS`. */
function checkPacks(): void {
  const refs = path.join(skillDir(), 'references');
  for (const pack of DESLOP_PACKS) {
    if (!existsSync(path.join(refs, pack.file))) {
      throw new Error(`lib/content.ts lists the stack pack ${pack.file}, which skills/database-deslop/references/ lacks`);
    }
  }
  for (const folder of PACK_FOLDERS) {
    const dir = path.join(refs, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      if (!PACK_BY_FILE.has(`${folder}/${name}`)) {
        throw new Error(`skills/database-deslop/references/${folder}/${name} is a stack pack with no entry in DESLOP_PACKS (lib/content.ts)`);
      }
    }
  }
}

function slugifyHeading(text: string): string {
  return text
    .replace(/``[^`]+``|`([^`]+)`/g, (_, inner: string | undefined) => inner ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/&/g, 'and')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function stripHeadingRuleRefs(text: string): string {
  return text.replace(/\s*\(#\d+(?:,\s*#\d+)*\)\s*$/, '').trim();
}

/** Maps raw Markdown heading anchors (including rule-number suffixes) to cleaned HTML heading ids. */
function packAnchorMap(relFile: string): Map<string, string> {
  const map = new Map<string, string>();
  const usedIds = new Set<string>();
  const raw = readCanonicalFile(`references/${relFile}`);
  let inCode = false;
  for (const line of raw.split(/\r?\n/)) {
    if (/^`{3,}/.test(line.trim())) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = /^#{2,3}\s+(.+?)\s*$/.exec(line.trim());
    if (!m) continue;
    const rawHeading = m[1]!.trim();
    const cleanHeading = stripHeadingRuleRefs(rawHeading);
    const base = slugifyHeading(cleanHeading) || 'section';
    let cleanId = base;
    if (usedIds.has(cleanId)) {
      let n = 2;
      while (usedIds.has(`${base}-${n}`)) n++;
      cleanId = `${base}-${n}`;
    }
    usedIds.add(cleanId);
    map.set(slugifyHeading(rawHeading), cleanId);
  }
  return map;
}

function stripInlineFormatting(text: string): string {
  return text
    .replace(/``\s+``\s*([^`]+`[^`]*`[^`]*?)\s*``\s+``/g, '$1')
    .replace(/``([^`]+)``/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim();
}

/**
 * Rewrites relative `references/...` links in `SKILL.md` so `/index.md` and "Copy for your agent"
 * point at each stack pack's `.md` on this site and at GitHub for the core SQL guides.
 */
function rewriteSkillLinks(raw: string): string {
  return raw.replace(/\]\(references\/([^)#\s]+)(#[^)\s]+)?\)/g, (_match, rel: string, hash: string | undefined) => {
    const suffix = hash ?? '';
    const pack = PACK_BY_FILE.get(rel);
    if (pack) {
      return `](${SITE_URL}/${pack.slug}.md${suffix})`;
    }
    return `](${DESLOP_REFS_BASE_URL}/${rel}${suffix})`;
  });
}

/**
 * Rewrites relative `../...` links inside a stack pack's `.md` file.
 * - For `mode === 'markdown'` (`/<slug>.md` and the Copy button): sibling packs resolve to
 *   `<site>/<other>.md`, and core guides to their GitHub URLs.
 * - For `mode === 'html'` (the rendered `/<slug>` page): sibling packs resolve to `/<other>`
 *   (checked by `darjeeling-check-links`), and core guides to their GitHub URLs.
 */
function rewritePackLinks(raw: string, mode: 'markdown' | 'html'): string {
  return raw.replace(
    /\[([^\]]+)\]\(\.\.\/([^)#\s]+)(#[^)\s]+)?\)/g,
    (_match, label: string, rel: string, hash: string | undefined) => {
      const suffix = hash ?? '';
      const pack = PACK_BY_FILE.get(rel);
      const displayLabel = mode === 'html' ? label.replace(/^\.\.\//, '') : label;
      if (pack) {
        let htmlSuffix = suffix;
        if (mode === 'html' && suffix.startsWith('#')) {
          const mapped = packAnchorMap(pack.file).get(suffix.slice(1));
          if (mapped) htmlSuffix = `#${mapped}`;
        }
        const href = mode === 'html' ? `/${pack.slug}${htmlSuffix}` : `${SITE_URL}/${pack.slug}.md${suffix}`;
        return `[${displayLabel}](${href})`;
      }
      return `[${displayLabel}](${DESLOP_REFS_BASE_URL}/${rel}${suffix})`;
    },
  );
}

/** `SKILL.md` with absolute links, for `/index.md`, `/llms.txt` and "Copy for your agent". */
export function loadSkillMarkdown(): string {
  return rewriteSkillLinks(readCanonicalFile('SKILL.md'));
}

/** A stack pack's Markdown with absolute links, for `/<slug>.md`, `/llms.txt` and its Copy button. */
export function loadPackMarkdown(slug: string): string | null {
  const pack = findDeslopPack(slug);
  if (!pack) return null;
  return rewritePackLinks(readCanonicalFile(`references/${pack.file}`), 'markdown');
}

export type LoadedDeslopIndex = {
  version: string;
  categories: DeslopCategory[];
  skillMarkdown: string;
};

/** Parses the categories and their rules verbatim from `SKILL.md`. */
export function loadDeslopIndex(): LoadedDeslopIndex {
  const raw = readCanonicalFile('SKILL.md');
  checkPacks();

  const versionMatch = /^\s*version:\s*"([^"]+)"/m.exec(raw);
  const version = versionMatch?.[1] ?? '0.1.0';

  const rulesHeader = /^## Rules\b.*$/m.exec(raw);
  if (!rulesHeader || rulesHeader.index === undefined) {
    throw new Error('Could not locate "## Rules" section in SKILL.md');
  }
  const rulesSection = raw.slice(rulesHeader.index + rulesHeader[0].length);
  const lines = rulesSection.split(/\r?\n/);

  const categories: DeslopCategory[] = [];
  let current: { title: string; rules: DeslopRule[] } | null = null;

  for (const line of lines) {
    if (/^##\s+/.test(line)) break;
    const catMatch = /^###\s+(.+?)\s*$/.exec(line);
    if (catMatch) {
      if (current) {
        categories.push(finalizeCategory(current.title, current.rules));
      }
      current = { title: catMatch[1]!, rules: [] };
      continue;
    }
    const ruleMatch = /^(\d+)\.\s+\*\*(.+?)\*\*\s+`\[(audit|design)\]`:\s+(.+)$/.exec(line);
    if (ruleMatch && current) {
      current.rules.push({
        number: Number(ruleMatch[1]),
        title: ruleMatch[2]!.trim(),
        tag: ruleMatch[3] as RuleTag,
        body: ruleMatch[4]!.trim(),
      });
    }
  }
  if (current) {
    categories.push(finalizeCategory(current.title, current.rules));
  }

  const totalRules = categories.reduce((sum, cat) => sum + cat.rules.length, 0);
  if (categories.length === 0 || totalRules === 0) {
    throw new Error(`Parsed ${categories.length} categories and ${totalRules} rules from SKILL.md`);
  }
  if (totalRules !== RULE_COUNT) {
    throw new Error(`SKILL.md has ${totalRules} rules, and the site's copy states ${RULE_COUNT}: update RULE_COUNT in lib/content.ts, the count in words in docs.config.ts, and the examples in lib/highlight.ts`);
  }

  return {
    version,
    categories,
    skillMarkdown: rewriteSkillLinks(raw),
  };
}

function finalizeCategory(title: string, rules: DeslopRule[]): DeslopCategory {
  const first = rules[0]?.number ?? 0;
  const last = rules[rules.length - 1]?.number ?? 0;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    id: slugifyHeading(title),
    title,
    range: `${pad(first)}–${pad(last)}`,
    rules,
  };
}

/**
 * Parses a stack pack's Markdown document into structured blocks with Shiki-highlighted
 * code fences and clean internal/external links.
 */
export async function loadPackPage(slug: string): Promise<ParsedPackPage | null> {
  const pack = findDeslopPack(slug);
  if (!pack) return null;

  const raw = readCanonicalFile(`references/${pack.file}`);
  const htmlReady = rewritePackLinks(raw, 'html');
  const lines = htmlReady.split(/\r?\n/);

  let title = `${pack.label} stack pack`;
  let verified = '';
  let intro = '';
  let idx = 0;

  // Skip leading blank lines
  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

  // H1 title
  const h1Match = /^#\s+(.+?)\s*$/.exec(lines[idx] ?? '');
  if (h1Match) {
    title = h1Match[1]!.trim();
    idx++;
  }

  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

  // Optional `*Verified: ...*` subtitle line
  const verifiedMatch = /^\*(Verified:[^*]+)\*\s*$/.exec(lines[idx] ?? '');
  if (verifiedMatch) {
    verified = verifiedMatch[1]!.trim();
    idx++;
  }

  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

  // Optional opening intro paragraph before the first H2
  const introLines: string[] = [];
  while (
    idx < lines.length &&
    lines[idx]!.trim() !== '' &&
    !/^(#{1,6}\s|```|- |\* |\d+\.\s|>|\|)/.test(lines[idx]!)
  ) {
    introLines.push(lines[idx]!.trim());
    idx++;
  }
  if (introLines.length > 0) {
    intro = introLines.join(' ');
  }

  const blocks: PackDocBlock[] = [];
  const toc: PackTocItem[] = [];
  const usedIds = new Set<string>();

  const uniqueId = (headingText: string): string => {
    const base = slugifyHeading(headingText) || 'section';
    if (!usedIds.has(base)) {
      usedIds.add(base);
      return base;
    }
    let n = 2;
    while (usedIds.has(`${base}-${n}`)) n++;
    const id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };

  while (idx < lines.length) {
    const line = lines[idx]!;
    const trimmed = line.trim();

    if (trimmed === '') {
      idx++;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([a-zA-Z0-9_-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || 'text';
      idx++;
      const codeLines: string[] = [];
      while (idx < lines.length && !/^```\s*$/.test(lines[idx]!.trim())) {
        codeLines.push(lines[idx]!);
        idx++;
      }
      if (idx < lines.length) idx++; // consume closing ```
      const rawCode = codeLines.join('\n');
      blocks.push({
        type: 'code',
        lang,
        raw: rawCode,
        lines: await highlightCodeBlock(rawCode, lang),
      });
      continue;
    }

    // H2 / H3 heading
    const headingMatch = /^(#{2,3})\s+(.+?)\s*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 2 | 3;
      const text = stripHeadingRuleRefs(headingMatch[2]!.trim());
      const id = uniqueId(text);
      blocks.push({ type: 'heading', level, id, text });
      toc.push({
        title: stripInlineFormatting(text),
        url: `#${id}`,
        depth: level,
      });
      idx++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (idx < lines.length && lines[idx]!.trim().startsWith('>')) {
        quoteLines.push(lines[idx]!.trim().replace(/^>\s?/, ''));
        idx++;
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join(' ') });
      continue;
    }

    // GFM Table
    if (trimmed.startsWith('|') && idx + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[idx + 1]!.trim())) {
      const parseRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const headers = parseRow(lines[idx]!);
      idx += 2; // skip header + separator
      const rows: string[][] = [];
      while (idx < lines.length && lines[idx]!.trim().startsWith('|')) {
        rows.push(parseRow(lines[idx]!));
        idx++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered or ordered list (with nested bullet items)
    const ulMatch = /^(\s*)[-*]\s+(.+)$/.exec(line);
    const olMatch = /^(\s*)\d+\.\s+(.+)$/.exec(line);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const baseIndent = (ulMatch ?? olMatch)![1]!.length;
      const items: PackListItem[] = [];
      const stack: { indent: number; list: PackListItem[] }[] = [{ indent: baseIndent, list: items }];

      while (idx < lines.length) {
        const cur = lines[idx]!;
        if (cur.trim() === '') break;
        const itemMatch = /^(\s*)(?:[-*]|\d+\.)\s+(.+)$/.exec(cur);
        if (itemMatch) {
          const indent = itemMatch[1]!.length;
          const text = itemMatch[2]!.trim();
          const newItem: PackListItem = { text };
          if (indent > stack[stack.length - 1]!.indent) {
            const parentList = stack[stack.length - 1]!.list;
            const prev = parentList[parentList.length - 1];
            if (prev) {
              prev.children ??= [];
              stack.push({ indent, list: prev.children });
            }
          } else {
            while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) {
              stack.pop();
            }
          }
          stack[stack.length - 1]!.list.push(newItem);
          idx++;
        } else if (/^\s{2,}\S/.test(cur) && items.length > 0) {
          // Continuation line of the most recent list item
          const topList = stack[stack.length - 1]!.list;
          const lastItem = topList[topList.length - 1];
          if (lastItem) lastItem.text = `${lastItem.text} ${cur.trim()}`;
          idx++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (
      idx < lines.length &&
      lines[idx]!.trim() !== '' &&
      !/^(#{1,6}\s|```|\s*[-*]\s|\s*\d+\.\s|>|\|)/.test(lines[idx]!)
    ) {
      paraLines.push(lines[idx]!.trim());
      idx++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    } else {
      idx++;
    }
  }

  return {
    pack,
    title,
    plainTitle: stripInlineFormatting(title),
    verified,
    intro,
    blocks,
    toc,
    rawMarkdown: rewritePackLinks(raw, 'markdown'),
    githubUrl: `${DESLOP_REFS_BASE_URL}/${pack.file}`,
    rawUrl: `/${pack.slug}.md`,
  };
}
