// The skill's own Markdown, read at build time (and on each request under the dev server) from
// `skills/database-deslop/` in this repository: SKILL.md for the landing page, `/index.md`,
// `/llms.txt`, and `/llms-full.txt`; each core guide for `/guides/<file>`; and each extension pack
// for its page (`/<slug>`) and its `.md`. Only route loaders import this, so `node:fs` and Shiki
// never reach the browser's bundle.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  DESLOP_CORE_GUIDES,
  DESLOP_PACKS,
  DESLOP_REFS_BASE_URL,
  findCoreGuide,
  findDeslopPack,
  RULE_COUNT,
  SITE_URL,
  type DeslopCategory,
  type DeslopRule,
  type PackDocBlock,
  type PackListItem,
  type PackRule,
  type PackTocItem,
  type ParsedPackPage,
  type RuleTag,
} from './content';
import { highlightCodeBlock } from './highlight';

const PACK_BY_FILE = new Map(DESLOP_PACKS.map((p) => [p.file, p]));
const GUIDE_BY_FILE = new Map(DESLOP_CORE_GUIDES.map((g) => [g.file, g]));

/** The folders of `references/` whose files are extension packs, each with a page of its own. */
const PACK_FOLDERS = ['orm', 'driver', 'dialect', 'platform'] as const;

const SKILL_RULE_RE =
  /^(\d+)\.\s+\*\*(.+?)\*\*\s+`\[(audit|design)\]`\s+`#([a-z0-9]+(?:-[a-z0-9]+)*)`(?:\s+\(((?:`#[a-z0-9]+(?:-[a-z0-9]+)*`(?:,\s*)?)+)\))?:\s+(.+)$/;

const PACK_RULE_H2_RE =
  /^##\s+(\d+)\.\s+(.+?)\s+`\[(audit|design)\]`\s+`#([a-z0-9]+(?:-[a-z0-9]+)*)`\s*$/;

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
      throw new Error(`lib/content.ts lists the extension pack ${pack.file}, which skills/database-deslop/references/ lacks`);
    }
  }
  for (const folder of PACK_FOLDERS) {
    const dir = path.join(refs, folder);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      if (!PACK_BY_FILE.has(`${folder}/${name}`)) {
        throw new Error(`skills/database-deslop/references/${folder}/${name} is an extension pack with no entry in DESLOP_PACKS (lib/content.ts)`);
      }
    }
  }
}

/** GitHub-compatible heading slugger shared with `scripts/validate.mjs`. */
export function slugifyHeading(text: string): string {
  return text
    .replace(/``([^`]+)``|`([^`]+)`/g, (_, a: string | undefined, b: string | undefined) => a ?? b ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/ /g, '-');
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

/** Splits a GFM table row into cells while preserving pipes inside backtick code spans and `\|`. */
function parseTableRow(row: string): string[] {
  const trimmed = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Rewrites relative `references/...` links in `SKILL.md` so `/index.md` points at each extension
 * pack's `/<slug>.md` and each core guide's `/guides/<file>` on this site.
 */
function rewriteSkillLinks(raw: string): string {
  return raw.replace(/\]\(references\/([^)#\s]+)(#[^)\s]+)?\)/g, (_match, rel: string, hash: string | undefined) => {
    const suffix = hash ?? '';
    const pack = PACK_BY_FILE.get(rel);
    if (pack) {
      return `](${SITE_URL}/${pack.slug}.md${suffix})`;
    }
    const guide = GUIDE_BY_FILE.get(rel);
    if (guide) {
      return `](${SITE_URL}${guide.rawUrl}${suffix})`;
    }
    return `](${DESLOP_REFS_BASE_URL}/${rel}${suffix})`;
  });
}

/** Rewrites relative links inside a core guide (`/guides/<file>`) to absolute `.md` URLs on this site. */
function rewriteGuideLinks(raw: string): string {
  return raw.replace(/\]\((?!https?:|mailto:|#)([^)#\s]+)(#[^)\s]+)?\)/g, (_match, rel: string, hash: string | undefined) => {
    const suffix = hash ?? '';
    const pack = PACK_BY_FILE.get(rel);
    if (pack) {
      return `](${SITE_URL}/${pack.slug}.md${suffix})`;
    }
    const guide = GUIDE_BY_FILE.get(rel);
    if (guide) {
      return `](${SITE_URL}${guide.rawUrl}${suffix})`;
    }
    return `](${DESLOP_REFS_BASE_URL}/${rel}${suffix})`;
  });
}

/**
 * Rewrites relative `../...` links inside an extension pack's `.md` file.
 * - `mode === 'markdown'` (`/<slug>.md`): sibling packs resolve to `<site>/<other>.md`, core guides
 *   resolve to `<site>/guides/<file>`.
 * - `mode === 'html'` (`/<slug>`): sibling packs resolve to `/<other>`, core guides resolve to
 *   `/guides/<file>` (checked by `darjeeling-check-links`).
 */
function rewritePackLinks(raw: string, mode: 'markdown' | 'html'): string {
  return raw.replace(
    /\[([^\]]+)\]\(\.\.\/([^)#\s]+)(#[^)\s]+)?\)/g,
    (_match, label: string, rel: string, hash: string | undefined) => {
      const suffix = hash ?? '';
      const pack = PACK_BY_FILE.get(rel);
      const guide = GUIDE_BY_FILE.get(rel);
      const displayLabel = mode === 'html' ? label.replace(/^\.\.\//, '') : label;
      if (pack) {
        const href = mode === 'html' ? `/${pack.slug}${suffix}` : `${SITE_URL}/${pack.slug}.md${suffix}`;
        return `[${displayLabel}](${href})`;
      }
      if (guide) {
        const href = mode === 'html' ? `${guide.rawUrl}${suffix}` : `${SITE_URL}${guide.rawUrl}${suffix}`;
        return `[${displayLabel}](${href})`;
      }
      return `[${displayLabel}](${DESLOP_REFS_BASE_URL}/${rel}${suffix})`;
    },
  );
}

/** `SKILL.md` with absolute `.md` links, for `/index.md` and `/llms-full.txt`. */
export function loadSkillMarkdown(): string {
  return rewriteSkillLinks(readCanonicalFile('SKILL.md'));
}

/** A core SQL guide's Markdown with absolute `.md` links, for `/guides/<file>` and `/llms-full.txt`. */
export function loadGuideMarkdown(fileOrSlug: string): string | null {
  const guide = findCoreGuide(fileOrSlug);
  if (!guide) return null;
  return rewriteGuideLinks(readCanonicalFile(`references/${guide.file}`));
}

/** An extension pack's Markdown with absolute `.md` links, for `/<slug>.md` and `/llms-full.txt`. */
export function loadPackMarkdown(slug: string): string | null {
  const pack = findDeslopPack(slug);
  if (!pack) return null;
  return rewritePackLinks(readCanonicalFile(`references/${pack.file}`), 'markdown');
}

export type LoadedDeslopIndex = {
  version: string;
  categories: DeslopCategory[];
};

/** Parses the categories and their slug-anchored rules verbatim from `SKILL.md`. */
export function loadDeslopIndex(): LoadedDeslopIndex {
  const raw = readCanonicalFile('SKILL.md');
  checkPacks();

  const versionMatch = /^\s*version:\s*"([^"]+)"/m.exec(raw);
  const version = versionMatch?.[1] ?? '0.3.0';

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
    const ruleMatch = SKILL_RULE_RE.exec(line);
    if (ruleMatch && current) {
      const subSlugs = ruleMatch[5]
        ? [...ruleMatch[5].matchAll(/`#([a-z0-9]+(?:-[a-z0-9]+)*)`/g)].map((m) => m[1]!)
        : [];
      current.rules.push({
        number: Number(ruleMatch[1]),
        title: ruleMatch[2]!.trim(),
        tag: ruleMatch[3] as RuleTag,
        slug: ruleMatch[4]!.trim(),
        subSlugs,
        body: ruleMatch[6]!.trim(),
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
    throw new Error(
      `SKILL.md has ${totalRules} rules, and the site's copy states ${RULE_COUNT}: update RULE_COUNT in lib/content.ts and examples in lib/highlight.ts`,
    );
  }

  return {
    version,
    categories,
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

async function parseBlocks(
  lines: string[],
  usedIds: Set<string>,
  toc: PackTocItem[],
): Promise<PackDocBlock[]> {
  const blocks: PackDocBlock[] = [];
  let idx = 0;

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
      if (idx < lines.length) idx++;
      const rawCode = codeLines.join('\n');
      blocks.push({
        type: 'code',
        lang,
        raw: rawCode,
        lines: await highlightCodeBlock(rawCode, lang),
      });
      continue;
    }

    // Unnumbered H2 / H3 heading (appendix sections like Diagnostics)
    const headingMatch = /^(#{2,3})\s+(.+?)\s*$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1]!.length as 2 | 3;
      const text = headingMatch[2]!.trim();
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
      const headers = parseTableRow(lines[idx]!);
      idx += 2;
      const rows: string[][] = [];
      while (idx < lines.length && lines[idx]!.trim().startsWith('|')) {
        rows.push(parseTableRow(lines[idx]!));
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

  return blocks;
}

/**
 * Parses an extension pack's Markdown into numbered, slug-anchored rules plus any trailing appendix
 * sections (such as `## Diagnostics`) with Shiki-highlighted code fences.
 */
export async function loadPackPage(slug: string): Promise<ParsedPackPage | null> {
  const pack = findDeslopPack(slug);
  if (!pack) return null;

  const raw = readCanonicalFile(`references/${pack.file}`);
  const htmlReady = rewritePackLinks(raw, 'html');
  const lines = htmlReady.split(/\r?\n/);

  let title = `${pack.label} extension pack`;
  let verified = '';
  let intro = '';
  let idx = 0;

  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

  const h1Match = /^#\s+(.+?)\s*$/.exec(lines[idx] ?? '');
  if (h1Match) {
    title = h1Match[1]!.trim();
    idx++;
  }

  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

  const verifiedMatch = /^\*(Verified:[^*]+)\*\s*$/.exec(lines[idx] ?? '');
  if (verifiedMatch) {
    verified = verifiedMatch[1]!.trim();
    idx++;
  }

  while (idx < lines.length && lines[idx]!.trim() === '') idx++;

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

  const rules: PackRule[] = [];
  const appendixRawLines: string[] = [];
  const toc: PackTocItem[] = [];
  const usedIds = new Set<string>();

  let currentRule: { number: number; title: string; tag: RuleTag; slug: string; lines: string[] } | null = null;
  let inAppendix = false;
  let inCode = false;

  const flushRule = async () => {
    if (!currentRule) return;
    usedIds.add(currentRule.slug);

    // Extract leading `Core: \`#slug1\`, \`#slug2\`.` for quiet HTML backlinks while keeping prose clean.
    const coreSlugs: string[] = [];
    const ruleLines = [...currentRule.lines];
    for (let i = 0; i < ruleLines.length; i++) {
      const trimmed = ruleLines[i]!.trim();
      if (trimmed === '') continue;
      const coreMatch = /^Core:\s+((?:`#[a-z0-9-]+`(?:,\s*)?)+)\.\s*(.*)$/.exec(trimmed);
      if (coreMatch) {
        for (const m of coreMatch[1]!.matchAll(/`#([a-z0-9-]+)`/g)) {
          coreSlugs.push(m[1]!);
        }
        ruleLines[i] = coreMatch[2]!;
      }
      break;
    }

    const rawBlocks = await parseBlocks(ruleLines, usedIds, []);

    // Keep agent-facing Find/Clear grep checklists in `/<slug>.md`, and strip them from the human HTML view.
    const blocks: PackDocBlock[] = [];
    for (const block of rawBlocks) {
      if (block.type === 'list') {
        const kept = block.items.filter((item) => !/^\*\*(?:Find|Clear):\*\*/.test(item.text.trim()));
        if (kept.length === 0) {
          const prev = blocks[blocks.length - 1];
          if (prev?.type === 'paragraph' && prev.text.endsWith(':')) {
            prev.text = `${prev.text.slice(0, -1)}.`;
          }
          continue;
        }
        blocks.push({ ...block, items: kept });
      } else {
        blocks.push(block);
      }
    }

    rules.push({
      number: currentRule.number,
      slug: currentRule.slug,
      title: currentRule.title,
      tag: currentRule.tag,
      coreSlugs,
      blocks,
    });
    toc.push({
      title: stripInlineFormatting(currentRule.title),
      url: `#${currentRule.slug}`,
      depth: 2,
    });
    currentRule = null;
  };

  for (; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const trimmed = line.trim();
    if (/^`{3,}/.test(trimmed)) {
      inCode = !inCode;
    }

    if (!inCode) {
      const ruleH2 = PACK_RULE_H2_RE.exec(trimmed);
      if (ruleH2) {
        await flushRule();
        inAppendix = false;
        currentRule = {
          number: Number(ruleH2[1]),
          title: ruleH2[2]!.trim(),
          tag: ruleH2[3] as RuleTag,
          slug: ruleH2[4]!.trim(),
          lines: [],
        };
        continue;
      }
      if (/^##\s+/.test(trimmed)) {
        await flushRule();
        inAppendix = true;
      }
    }

    if (currentRule) {
      currentRule.lines.push(line);
    } else if (inAppendix || trimmed !== '') {
      appendixRawLines.push(line);
    }
  }
  await flushRule();

  const appendixBlocks = appendixRawLines.length > 0 ? await parseBlocks(appendixRawLines, usedIds, toc) : [];

  return {
    pack,
    title,
    plainTitle: stripInlineFormatting(title),
    verified,
    intro,
    rules,
    appendixBlocks,
    toc,
    githubUrl: `${DESLOP_REFS_BASE_URL}/${pack.file}`,
    rawUrl: `/${pack.slug}.md`,
  };
}
