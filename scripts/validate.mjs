#!/usr/bin/env node
/**
 * Zero-dependency validator for the reylosql/database-deslop repository.
 * Checks SKILL.md frontmatter, BFS reachability of every reference doc & inspect SQL file,
 * internal links and GitHub anchors, Node script syntax, Markdown guardrails, and plugin manifests.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const SKILL_DIR = path.join(ROOT, "skills", "database-deslop");
const SKILL_MD = path.join(SKILL_DIR, "SKILL.md");
const REFS_DIR = path.join(SKILL_DIR, "references");
const INSPECT_DIR = path.join(SKILL_DIR, "inspect");
const SCRIPTS_DIR = path.join(SKILL_DIR, "scripts");
const README_MD = path.join(ROOT, "README.md");
const CLAUDE_MANIFEST = path.join(ROOT, ".claude-plugin", "marketplace.json");
const OPENAI_YAML = path.join(SKILL_DIR, "agents", "openai.yaml");

function walkFiles(dir, extFilter) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full, extFilter));
    else if (!extFilter || full.endsWith(extFilter)) out.push(full);
  }
  return out.sort();
}

function slugifyHeading(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-");
}

function extractAnchors(mdText) {
  const anchors = new Set();
  const counts = new Map();
  let inCode = false;
  for (const line of mdText.split(/\r?\n/)) {
    if (/^`{3,}/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const m = line.match(/^(#{1,6})\s+(.+?)\s*$/);
    if (m) {
      const base = slugifyHeading(m[2]);
      const seen = counts.get(base) || 0;
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
      counts.set(base, seen + 1);
    }
  }
  return anchors;
}

function stripCodeBlocks(mdText) {
  const out = [];
  let inCode = false;
  const lines = mdText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^`{3,}/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (!inCode) out.push({ lineno: i + 1, line });
  }
  return out;
}

function validate() {
  const errors = [];

  if (!fs.existsSync(SKILL_MD)) {
    return [`Missing ${path.relative(ROOT, SKILL_MD)}`];
  }

  const skillText = fs.readFileSync(SKILL_MD, "utf8");

  // 1. Frontmatter validation (agentskills.io spec)
  const fmMatch = skillText.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fmMatch) {
    errors.push("SKILL.md missing YAML frontmatter block");
  } else {
    const fm = fmMatch[1];
    const nameM = fm.match(/^name:\s*(.+)$/m);
    const descM = fm.match(/^description:\s*(.+)$/m);
    const licM = fm.match(/^license:\s*(.+)$/m);

    if (!nameM) {
      errors.push("SKILL.md frontmatter missing 'name'");
    } else {
      const name = nameM[1].trim().replace(/^["']|["']$/g, "");
      if (name !== path.basename(SKILL_DIR)) {
        errors.push(`SKILL.md name '${name}' != directory '${path.basename(SKILL_DIR)}'`);
      }
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64) {
        errors.push(`Invalid skill name '${name}'`);
      }
    }

    if (!descM) {
      errors.push("SKILL.md frontmatter missing 'description'");
    } else {
      const desc = descM[1].trim().replace(/^["']|["']$/g, "");
      if (!desc) errors.push("SKILL.md description is empty");
      if (desc.length > 1024) errors.push(`SKILL.md description exceeds 1024 chars (${desc.length})`);
      if (desc.includes("`")) errors.push("SKILL.md description must not contain inline code backticks");
    }

    if (!licM) {
      errors.push("SKILL.md frontmatter missing 'license'");
    }
  }

  // 2. Collect Markdown, SQL, and bundled script files
  const refFiles = walkFiles(REFS_DIR, ".md");
  const inspectFiles = walkFiles(INSPECT_DIR, ".sql");
  const bundledScripts = walkFiles(SCRIPTS_DIR, ".mjs");
  const mdFiles = [SKILL_MD, ...refFiles];
  if (fs.existsSync(README_MD)) mdFiles.push(README_MD);

  const anchorsCache = new Map();
  for (const f of mdFiles) {
    anchorsCache.set(path.resolve(f), extractAnchors(fs.readFileSync(f, "utf8")));
  }

  // 3. BFS reachability & link/anchor validation
  const visited = new Set([path.resolve(SKILL_MD)]);
  const queue = [path.resolve(SKILL_MD)];
  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;

  function checkLinks(srcPath, trackBfs) {
    const relSrc = path.relative(ROOT, srcPath);
    for (const { lineno, line } of stripCodeBlocks(fs.readFileSync(srcPath, "utf8"))) {
      let m;
      linkRe.lastIndex = 0;
      while ((m = linkRe.exec(line)) !== null) {
        const target = m[1].trim();
        if (/^(?:https?:|mailto:)/i.test(target)) {
          if (target.includes("raw.githubusercontent.com/reylosql/database-deslop")) {
            errors.push(`${relSrc}:${lineno}: avoid hardcoded raw.githubusercontent.com self-link`);
          }
          if (target.includes("skills.sh/b/")) {
            errors.push(`${relSrc}:${lineno}: broken skills.sh badge URL is not allowed`);
          }
          continue;
        }
        if (target.startsWith("#")) {
          const anchor = target.slice(1);
          if (!anchorsCache.get(path.resolve(srcPath))?.has(anchor)) {
            errors.push(`${relSrc}:${lineno}: broken local anchor '${target}'`);
          }
          continue;
        }
        const [relPart, anchor] = target.split("#");
        const resolved = path.resolve(path.dirname(srcPath), relPart);
        if (!fs.existsSync(resolved)) {
          errors.push(`${relSrc}:${lineno}: broken link '${target}'`);
          continue;
        }
        if (anchor && anchorsCache.has(resolved) && !anchorsCache.get(resolved).has(anchor)) {
          errors.push(`${relSrc}:${lineno}: broken anchor '${target}'`);
        }
        if (trackBfs && !visited.has(resolved)) {
          visited.add(resolved);
          if (resolved.endsWith(".md")) queue.push(resolved);
        }
      }
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift();
    checkLinks(cur, true);
  }
  if (fs.existsSync(README_MD)) {
    checkLinks(README_MD, false);
  }

  for (const ref of refFiles) {
    if (!visited.has(path.resolve(ref))) {
      errors.push(`Orphan reference file not reachable from SKILL.md: ${path.relative(ROOT, ref)}`);
    }
  }
  for (const sqlFile of inspectFiles) {
    if (!visited.has(path.resolve(sqlFile))) {
      errors.push(`Orphan inspect SQL file not linked from SKILL.md: ${path.relative(ROOT, sqlFile)}`);
    }
  }

  // 4. Verify bundled scripts are referenced in SKILL.md and parse cleanly with `node --check`
  for (const script of bundledScripts) {
    const name = path.basename(script);
    if (!skillText.includes(name)) {
      errors.push(`Bundled script not referenced in SKILL.md: ${path.relative(ROOT, script)}`);
    }
    try {
      execFileSync(process.execPath, ["--check", script], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      errors.push(`Syntax error in ${path.relative(ROOT, script)}: ${err.stderr?.toString().trim() || err.message}`);
    }
  }

  // 5. Anti-promotion & Markdown hygiene across all Markdown files
  const promoRe = /\b(?:switch to|try|use|migrate to)\s+reylo\b|reylo\.dev/i;
  for (const p of mdFiles) {
    const text = fs.readFileSync(p, "utf8");
    const rel = path.relative(ROOT, p);
    const lines = text.split(/\r?\n/);

    let inCode = false;
    let prevWasClose = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineno = i + 1;

      if (promoRe.test(line)) {
        errors.push(`${rel}:${lineno}: promotional vendor pitch detected`);
      }

      if (/^`{3,}/.test(line)) {
        if (!inCode && prevWasClose) {
          errors.push(`${rel}:${lineno}: stacked code blocks with no spacer sentence`);
        }
        prevWasClose = inCode;
        inCode = !inCode;
        continue;
      }
      if (!inCode && line.trim()) prevWasClose = false;
      if (inCode) continue;

      // Catch backslash-escaped backticks inside single-backtick inline spans (breaks GFM!)
      if (/(?<!`)`[^`]*\\`/.test(line)) {
        errors.push(`${rel}:${lineno}: backslash-escaped backtick breaks GFM — use double backticks`);
      }
      // Catch raw LaTeX math like $\ge 0$
      if (/\$\\(?:ge|le|neq|times|approx|infty)\b/.test(line)) {
        errors.push(`${rel}:${lineno}: raw LaTeX expression found outside code block`);
      }
      // Only enforce no-inline-code-sentence-openers on README.md (public landing page)
      if (p === README_MD) {
        if (/^`[^`]+`/.test(line)) {
          errors.push(`${rel}:${lineno}: README line opens with inline code`);
        }
        if (/(?<!\bvs)\.\s+`[^`]+`/.test(line)) {
          errors.push(`${rel}:${lineno}: README sentence opens with inline code`);
        }
      }
    }
  }

  // 6. Cross-harness manifests
  if (!fs.existsSync(CLAUDE_MANIFEST)) {
    errors.push("Missing .claude-plugin/marketplace.json");
  } else {
    try {
      const data = JSON.parse(fs.readFileSync(CLAUDE_MANIFEST, "utf8"));
      for (const plugin of data.plugins || []) {
        for (const skillPath of plugin.skills || []) {
          if (!fs.existsSync(path.join(ROOT, skillPath, "SKILL.md"))) {
            errors.push(`.claude-plugin/marketplace.json: missing SKILL.md under '${skillPath}'`);
          }
        }
      }
    } catch (err) {
      errors.push(`.claude-plugin/marketplace.json invalid JSON: ${err.message}`);
    }
  }

  if (!fs.existsSync(OPENAI_YAML)) {
    errors.push("Missing skills/database-deslop/agents/openai.yaml");
  } else {
    const oy = fs.readFileSync(OPENAI_YAML, "utf8");
    for (const key of ["display_name:", "short_description:", "default_prompt:"]) {
      if (!oy.includes(key)) errors.push(`agents/openai.yaml missing '${key}'`);
    }
  }

  return {
    errors,
    stats: {
      skillWords: (fmMatch ? skillText.slice(fmMatch[0].length) : skillText).trim().split(/\s+/).length,
      refCount: refFiles.length,
      inspectCount: inspectFiles.length,
      scriptCount: bundledScripts.length,
    },
  };
}

const { errors, stats } = validate();
if (errors.length > 0) {
  console.error("VALIDATION FAILED:");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
console.log(
  `OK: database-deslop valid (${stats.skillWords} words in SKILL.md, ${stats.refCount} reference packs, ${stats.inspectCount} inspect SQL files, ${stats.scriptCount} Node scripts)`
);
