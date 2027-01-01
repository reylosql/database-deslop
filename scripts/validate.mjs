#!/usr/bin/env node
/**
 * Zero-dependency repository validator for reylosql/database-deslop.
 * Checks SKILL.md frontmatter, contiguous 1..N numbered slug-anchored rules, 1-to-1 README and
 * site/lib/highlight.ts sync, numbered slug-anchored extension packs with Find/Clear clauses,
 * BFS reachability, internal links and GitHub anchors, heading hierarchy, Markdown guardrails,
 * zero executable scripts inside the skill folder, and Claude/Cursor/OpenAI plugin manifests.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const SKILL_DIR = path.join(ROOT, "skills", "database-deslop");
const SKILL_MD = path.join(SKILL_DIR, "SKILL.md");
const REFS_DIR = path.join(SKILL_DIR, "references");
const README_MD = path.join(ROOT, "README.md");
const SITE_CONTENT_TS = path.join(ROOT, "site", "lib", "content.ts");
const SITE_HIGHLIGHT_TS = path.join(ROOT, "site", "lib", "highlight.ts");
const CLAUDE_MANIFEST = path.join(ROOT, ".claude-plugin", "marketplace.json");
const CURSOR_PLUGIN = path.join(ROOT, ".cursor-plugin", "plugin.json");
const CURSOR_MARKETPLACE = path.join(ROOT, ".cursor-plugin", "marketplace.json");
const OPENAI_YAML = path.join(SKILL_DIR, "agents", "openai.yaml");

const SKILL_RULE_RE =
  /^(\d+)\.\s+\*\*(.+?)\*\*\s+`\[(audit|design)\]`\s+`#([a-z0-9]+(?:-[a-z0-9]+)*)`:\s+(.+)$/gm;

const PACK_RULE_H2_RE =
  /^##\s+(\d+)\.\s+(.+?)\s+`\[(audit|design)\]`\s+`#([a-z0-9]+(?:-[a-z0-9]+)*)`\s*$/;

const RESERVED_LANDING_SLUGS = new Set([
  "install",
  "extension-packs",
  "orms",
  "drivers",
  "dialects",
  "platforms",
  "schema--modeling",
  "migrations--ddl",
  "access--tenancy",
  "transactions--concurrency",
  "queries--scale",
]);

const CURSOR_PLUGIN_KEYS = new Set([
  "name",
  "displayName",
  "description",
  "version",
  "minClientVersions",
  "author",
  "publisher",
  "homepage",
  "repository",
  "license",
  "logo",
  "keywords",
  "category",
  "tags",
  "commands",
  "agents",
  "skills",
  "rules",
  "hooks",
  "variables",
  "mcpServers",
]);
const CURSOR_MARKETPLACE_KEYS = new Set(["name", "owner", "metadata", "plugins"]);
const CURSOR_MARKETPLACE_ENTRY_KEYS = new Set(["name", "source", "description", "minClientVersions"]);
const CURSOR_CONTACT_KEYS = new Set(["name", "email"]);
const CURSOR_STRING_OR_ARRAY_PATH_FIELDS = ["rules", "agents", "commands"];

const PLUGIN_NAME_RE = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
const MARKETPLACE_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?$/;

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

/** GitHub-compatible heading slugger shared with `site/lib/loader.ts`. */
function slugifyHeading(text) {
  return text
    .replace(/``([^`]+)``|`([^`]+)`/g, (_, a, b) => a ?? b ?? "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/ /g, "-");
}

function extractAnchors(mdText, isPack = false) {
  const anchors = new Set();
  const counts = new Map();
  let inCode = false;
  for (const line of mdText.split(/\r?\n/)) {
    if (/^`{3,}/.test(line)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (isPack) {
      const ruleM = PACK_RULE_H2_RE.exec(line.trim());
      if (ruleM) {
        anchors.add(ruleM[4]);
      }
    }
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

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonObject(filePath, label, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing ${label}`);
    return null;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    errors.push(`${label} invalid JSON: ${err.message}`);
    return null;
  }
  if (!isPlainObject(data)) {
    errors.push(`${label} must be a JSON object`);
    return null;
  }
  return data;
}

function isSafeRelativePath(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  const normalised = value.replace(/\\/g, "/");
  if (normalised.startsWith("/") || /^[a-z]:/i.test(normalised)) return false;
  return !normalised.split("/").includes("..");
}

function checkAllowedKeys(obj, allowed, label, errors) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) errors.push(`${label}: unexpected property '${key}'`);
  }
}

function checkContact(contact, label, errors) {
  if (!isPlainObject(contact)) {
    errors.push(`${label} must be an object`);
    return;
  }
  checkAllowedKeys(contact, CURSOR_CONTACT_KEYS, label, errors);
  if (typeof contact.name !== "string" || !contact.name.trim()) {
    errors.push(`${label}.name must be a non-empty string`);
  }
}

function resolveManifestPath(baseDir, value, label, errors) {
  if (!isSafeRelativePath(value)) {
    errors.push(`${label}: ${JSON.stringify(value)} is not a safe relative path`);
    return null;
  }
  const resolved = path.resolve(baseDir, value);
  if (!fs.existsSync(resolved)) {
    errors.push(`${label}: '${value}' does not exist`);
    return null;
  }
  return resolved;
}

function collectStringPaths(value, label, errors) {
  if (typeof value === "string") return [value];
  if (!Array.isArray(value)) {
    errors.push(`${label}: must be a string or an array of strings`);
    return [];
  }
  const paths = [];
  for (const item of value) {
    if (typeof item === "string") paths.push(item);
    else errors.push(`${label}: every entry must be a string`);
  }
  return paths;
}

function hasSkillUnder(dirPath) {
  if (!fs.statSync(dirPath).isDirectory()) return false;
  if (fs.existsSync(path.join(dirPath, "SKILL.md"))) return true;
  return fs.readdirSync(dirPath).some((child) => fs.existsSync(path.join(dirPath, child, "SKILL.md")));
}

function validateCursorPlugin(pluginDir, expectedName, skillVersion, label, errors) {
  const plugin = readJsonObject(path.join(pluginDir, ".cursor-plugin", "plugin.json"), label, errors);
  if (!plugin) return;

  checkAllowedKeys(plugin, CURSOR_PLUGIN_KEYS, label, errors);

  if (typeof plugin.name !== "string" || !PLUGIN_NAME_RE.test(plugin.name)) {
    errors.push(`${label}: invalid name ${JSON.stringify(plugin.name)}`);
  } else if (expectedName && plugin.name !== expectedName) {
    errors.push(`${label}: name '${plugin.name}' != '${expectedName}'`);
  }

  if (typeof plugin.version !== "string" || !SEMVER_RE.test(plugin.version)) {
    errors.push(`${label}: invalid semver version ${JSON.stringify(plugin.version)}`);
  } else if (skillVersion && plugin.version !== skillVersion) {
    errors.push(`${label}: version '${plugin.version}' != SKILL.md metadata.version '${skillVersion}'`);
  }

  if (plugin.author !== undefined) checkContact(plugin.author, `${label}: author`, errors);

  if (plugin.logo !== undefined && (typeof plugin.logo !== "string" || !/^https?:\/\//i.test(plugin.logo))) {
    resolveManifestPath(pluginDir, plugin.logo, `${label}: logo`, errors);
  }

  if (plugin.skills !== undefined) {
    const skillPaths = collectStringPaths(plugin.skills, `${label}: skills`, errors);
    if (Array.isArray(plugin.skills) && plugin.skills.length === 0) {
      errors.push(`${label}: skills must list at least one path`);
    }
    for (const skillPath of skillPaths) {
      const resolved = resolveManifestPath(pluginDir, skillPath, `${label}: skills`, errors);
      if (resolved && !hasSkillUnder(resolved)) {
        errors.push(`${label}: skills: no SKILL.md under '${skillPath}'`);
      }
    }
  }

  for (const field of CURSOR_STRING_OR_ARRAY_PATH_FIELDS) {
    if (plugin[field] === undefined) continue;
    for (const value of collectStringPaths(plugin[field], `${label}: ${field}`, errors)) {
      resolveManifestPath(pluginDir, value, `${label}: ${field}`, errors);
    }
  }

  if (plugin.hooks !== undefined && !isPlainObject(plugin.hooks)) {
    resolveManifestPath(pluginDir, plugin.hooks, `${label}: hooks`, errors);
  }

  if (plugin.mcpServers !== undefined && !isPlainObject(plugin.mcpServers)) {
    const entries = Array.isArray(plugin.mcpServers) ? plugin.mcpServers : [plugin.mcpServers];
    for (const entry of entries) {
      if (isPlainObject(entry)) continue;
      resolveManifestPath(pluginDir, entry, `${label}: mcpServers`, errors);
    }
  }
}

function validateCursorMarketplace(skillName, skillVersion, errors) {
  const label = path.relative(ROOT, CURSOR_MARKETPLACE);
  const validatedPluginDirs = new Set();
  const marketplace = readJsonObject(CURSOR_MARKETPLACE, label, errors);

  if (marketplace) {
    checkAllowedKeys(marketplace, CURSOR_MARKETPLACE_KEYS, label, errors);

    if (typeof marketplace.name !== "string" || !MARKETPLACE_NAME_RE.test(marketplace.name)) {
      errors.push(`${label}: invalid name ${JSON.stringify(marketplace.name)}`);
    }

    checkContact(marketplace.owner, `${label}: owner`, errors);

    if (marketplace.metadata !== undefined && !isPlainObject(marketplace.metadata)) {
      errors.push(`${label}: metadata must be an object`);
    }
    const version = marketplace.metadata?.version;
    if (version !== undefined && skillVersion && version !== skillVersion) {
      errors.push(`${label}: metadata.version '${version}' != SKILL.md metadata.version '${skillVersion}'`);
    }

    if (!Array.isArray(marketplace.plugins) || marketplace.plugins.length === 0) {
      errors.push(`${label}: plugins must be a non-empty array`);
    } else {
      const seen = new Set();
      let listsRootPlugin = false;
      for (const [i, entry] of marketplace.plugins.entries()) {
        const entryLabel = `${label}: plugins[${i}]`;
        if (!isPlainObject(entry)) {
          errors.push(`${entryLabel} must be an object`);
          continue;
        }
        checkAllowedKeys(entry, CURSOR_MARKETPLACE_ENTRY_KEYS, entryLabel, errors);

        if (typeof entry.name !== "string" || !PLUGIN_NAME_RE.test(entry.name)) {
          errors.push(`${entryLabel}: invalid name ${JSON.stringify(entry.name)}`);
        } else if (seen.has(entry.name)) {
          errors.push(`${entryLabel}: duplicate name '${entry.name}'`);
        }
        seen.add(entry.name);

        const sourceDir = resolveManifestPath(ROOT, entry.source, `${entryLabel}: source`, errors);
        if (!sourceDir) continue;
        if (!fs.statSync(sourceDir).isDirectory()) {
          errors.push(`${entryLabel}: source '${entry.source}' is not a directory`);
          continue;
        }
        if (sourceDir === ROOT && entry.name === skillName) listsRootPlugin = true;

        validatedPluginDirs.add(sourceDir);
        const pluginLabel = path.relative(ROOT, path.join(sourceDir, ".cursor-plugin", "plugin.json"));
        const expectedPluginName = typeof entry.name === "string" ? entry.name : undefined;
        validateCursorPlugin(sourceDir, expectedPluginName, skillVersion, pluginLabel, errors);
      }

      if (skillName && !listsRootPlugin) {
        errors.push(`${label}: plugins must list '${skillName}' with the repository root as its source`);
      }
    }
  }

  if (!validatedPluginDirs.has(ROOT)) {
    validateCursorPlugin(ROOT, skillName, skillVersion, path.relative(ROOT, CURSOR_PLUGIN), errors);
  }
}

function validate() {
  const errors = [];
  let skillName;
  let skillVersion;

  if (!fs.existsSync(SKILL_MD)) {
    return { errors: [`Missing ${path.relative(ROOT, SKILL_MD)}`], stats: {} };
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
    const versionM = fm.match(/^metadata:[ \t]*\n(?:[ \t]+.*\n)*?[ \t]+version:[ \t]*(.+)$/m);
    skillVersion = versionM?.[1].trim().replace(/^["']|["']$/g, "");

    if (!nameM) {
      errors.push("SKILL.md frontmatter missing 'name'");
    } else {
      skillName = nameM[1].trim().replace(/^["']|["']$/g, "");
      if (skillName !== path.basename(SKILL_DIR)) {
        errors.push(`SKILL.md name '${skillName}' != directory '${path.basename(SKILL_DIR)}'`);
      }
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(skillName) || skillName.length > 64) {
        errors.push(`Invalid skill name '${skillName}'`);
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

    if (!skillVersion) {
      errors.push("SKILL.md frontmatter missing 'metadata.version'");
    }
  }

  // 2. Contiguous numbered, slug-anchored rules in SKILL.md (1..N)
  const body = fmMatch ? skillText.slice(fmMatch[0].length) : skillText;
  const rules = [...body.matchAll(SKILL_RULE_RE)].map((m) => ({
    num: Number(m[1]),
    title: m[2].trim(),
    tag: m[3],
    slug: m[4].trim(),
  }));
  const coreSlugs = new Set();

  if (rules.length === 0) {
    errors.push("SKILL.md has no numbered rules matching '<n>. **Title** `[audit|design]` `#slug`:'");
  } else {
    const nums = rules.map((r) => r.num);
    const expected = Array.from({ length: rules.length }, (_, i) => i + 1);
    if (JSON.stringify(nums) !== JSON.stringify(expected)) {
      errors.push(`SKILL.md rule numbering is not contiguous 1..${rules.length}: ${nums.join(",")}`);
    }
    const seenTitles = new Set();
    for (const r of rules) {
      const k = r.title.toLowerCase();
      if (seenTitles.has(k)) errors.push(`Duplicate rule title in SKILL.md: ${r.title}`);
      seenTitles.add(k);
      if (coreSlugs.has(r.slug)) errors.push(`Duplicate rule slug in SKILL.md: #${r.slug}`);
      if (RESERVED_LANDING_SLUGS.has(r.slug)) {
        errors.push(`Rule slug '#${r.slug}' collides with a landing-page section anchor`);
      }
      coreSlugs.add(r.slug);
    }

    // README rule list must name the same titles in the same order.
    if (fs.existsSync(README_MD)) {
      const readme = fs.readFileSync(README_MD, "utf8");
      const section = readme.split(/^## Rules$/m)[1]?.split(/^## /m)[0] ?? "";
      const listed = [...section.matchAll(/^(\d+)\.\s+(.+)$/gm)].map((m) => `${m[1]}. ${m[2].trim()}`);
      const expectedList = rules.map((r) => `${r.num}. ${r.title}`);
      if (JSON.stringify(listed) !== JSON.stringify(expectedList)) {
        const first = expectedList.findIndex((t, i) => listed[i] !== t);
        errors.push(
          `README.md rule list differs from SKILL.md at '${expectedList[first] ?? listed[first]}' (README has '${listed[first] ?? "nothing"}')`
        );
      }
    }

    // site/lib/content.ts RULE_COUNT must match SKILL.md.
    if (fs.existsSync(SITE_CONTENT_TS)) {
      const contentTs = fs.readFileSync(SITE_CONTENT_TS, "utf8");
      const rcM = contentTs.match(/export const RULE_COUNT = (\d+);/);
      if (!rcM || Number(rcM[1]) !== rules.length) {
        errors.push(
          `site/lib/content.ts RULE_COUNT (${rcM?.[1] ?? "missing"}) != SKILL.md rule count (${rules.length})`
        );
      }
    }

    // site/lib/highlight.ts RAW_EXAMPLES must match SKILL.md slugs 1-to-1 with no duplicates.
    if (fs.existsSync(SITE_HIGHLIGHT_TS)) {
      const hlTs = fs.readFileSync(SITE_HIGHLIGHT_TS, "utf8");
      const exSlugs = [...hlTs.matchAll(/ruleSlug:\s*'([a-z0-9-]+)'/g)].map((m) => m[1]);
      const seenEx = new Set();
      for (const s of exSlugs) {
        if (seenEx.has(s)) errors.push(`site/lib/highlight.ts has duplicate example for '${s}'`);
        seenEx.add(s);
        if (!coreSlugs.has(s)) errors.push(`site/lib/highlight.ts references unknown ruleSlug '${s}'`);
      }
      for (const r of rules) {
        if (!seenEx.has(r.slug)) errors.push(`site/lib/highlight.ts missing example for '#${r.slug}'`);
      }
    }
  }

  // 3. Ensure skills/database-deslop stays pure Markdown + agent manifest (no bundled executable scripts)
  const disallowedScripts = walkFiles(SKILL_DIR).filter((f) => /\.(?:mjs|cjs|js|ts|py|sh)$/.test(f));
  for (const s of disallowedScripts) {
    errors.push(`Unexpected executable script inside skill folder: ${path.relative(ROOT, s)}`);
  }

  // 4. Collect Markdown files & BFS reachability
  const refFiles = walkFiles(REFS_DIR, ".md");
  const extensionPackDirs = new Set(["orm", "driver", "dialect", "platform"]);
  const isPackFile = (f) => {
    const rel = path.relative(REFS_DIR, f);
    return extensionPackDirs.has(rel.split(path.sep)[0]);
  };
  const extensionPacks = refFiles.filter(isPackFile);
  const coreGuides = refFiles.filter((f) => !isPackFile(f));

  const mdFiles = [SKILL_MD, ...refFiles];
  if (fs.existsSync(README_MD)) mdFiles.push(README_MD);

  const anchorsCache = new Map();
  for (const f of mdFiles) {
    anchorsCache.set(path.resolve(f), extractAnchors(fs.readFileSync(f, "utf8"), isPackFile(f)));
  }

  const visited = new Set([path.resolve(SKILL_MD)]);
  const directFromSkill = new Set();
  const queue = [path.resolve(SKILL_MD)];
  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;

  function checkLinks(srcPath, trackBfs) {
    const relSrc = path.relative(ROOT, srcPath);
    const isSkillMd = path.resolve(srcPath) === path.resolve(SKILL_MD);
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
        if (isSkillMd) directFromSkill.add(resolved);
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
  for (const pack of extensionPacks) {
    if (!directFromSkill.has(path.resolve(pack))) {
      errors.push(`Extension pack not directly linked from SKILL.md: ${path.relative(ROOT, pack)}`);
    }
  }

  // Retired numbered rule citations like (#17) or (#1, #7) are banned; cite `#slug` instead.
  const retiredNumCiteRe = /\(#\d+(?:,\s*#\d+)*\)/;
  for (const ref of refFiles) {
    for (const { lineno, line } of stripCodeBlocks(fs.readFileSync(ref, "utf8"))) {
      if (retiredNumCiteRe.test(line)) {
        errors.push(`${path.relative(ROOT, ref)}:${lineno}: cite rules by '#slug', not retired '(#N)'`);
      }
    }
  }

  // 4b. Validate extension packs: contiguous 1..M numbered slug-anchored H2 rules (>= 3),
  // unique slugs per pack, valid core `#slug` citations, and Find + Clear on every rule.
  let totalPackRules = 0;
  for (const pack of extensionPacks) {
    const rel = path.relative(ROOT, pack);
    const nonCode = stripCodeBlocks(fs.readFileSync(pack, "utf8"));
    const packRules = [];
    const appendixH2s = [];
    const seenPackSlugs = new Set();
    let curRule = null;
    let curAppendix = null;
    let sawContentSinceH2 = false;

    for (const { lineno, line } of nonCode) {
      const trimmed = line.trim();
      const ruleM = PACK_RULE_H2_RE.exec(trimmed);
      if (ruleM) {
        if (curAppendix) {
          errors.push(`${rel}:${lineno}: numbered rule appears after unnumbered section '${curAppendix.text}'`);
        }
        const num = Number(ruleM[1]);
        const slug = ruleM[4];
        if (seenPackSlugs.has(slug)) {
          errors.push(`${rel}:${lineno}: duplicate pack rule slug '#${slug}'`);
        }
        seenPackSlugs.add(slug);
        curRule = { lineno, num, title: ruleM[2], tag: ruleM[3], slug, hasFind: false, hasClear: false, h3s: 0 };
        packRules.push(curRule);
        sawContentSinceH2 = false;
        continue;
      }
      if (/^##\s+/.test(trimmed)) {
        curRule = null;
        const h2Slug = slugifyHeading(trimmed.replace(/^##\s+/, ""));
        if (seenPackSlugs.has(h2Slug)) {
          errors.push(`${rel}:${lineno}: section '${trimmed}' collides with rule slug '#${h2Slug}'`);
        }
        curAppendix = { lineno, text: trimmed, h3s: 0 };
        appendixH2s.push(curAppendix);
        sawContentSinceH2 = false;
        continue;
      }
      if (/^###\s+/.test(trimmed)) {
        if (curRule) {
          curRule.h3s += 1;
          errors.push(`${rel}:${lineno}: pack rule #${curRule.num} ('#${curRule.slug}') must not nest H3 headings`);
        } else if (curAppendix) {
          if (curAppendix.h3s === 0 && !sawContentSinceH2) {
            errors.push(`${rel}:${lineno}: H2 '${curAppendix.text}' jumps straight to H3 with no intro prose`);
          }
          curAppendix.h3s += 1;
        }
        continue;
      }
      if (trimmed) sawContentSinceH2 = true;
      if (curRule) {
        if (/^-\s+\*\*Find:\*\*/.test(trimmed)) curRule.hasFind = true;
        if (/^-\s+\*\*Clear:\*\*/.test(trimmed)) curRule.hasClear = true;
        if (/^Core:\s+/.test(trimmed)) {
          for (const sm of trimmed.matchAll(/`#([a-z0-9-]+)`/g)) {
            if (!coreSlugs.has(sm[1])) {
              errors.push(`${rel}:${lineno}: unknown core rule slug '#${sm[1]}'`);
            }
          }
        }
      }
    }

    if (packRules.length < 3) {
      errors.push(`${rel}: has only ${packRules.length} numbered rule(s); restructure into at least 3`);
    } else {
      const nums = packRules.map((r) => r.num);
      const expected = Array.from({ length: packRules.length }, (_, i) => i + 1);
      if (JSON.stringify(nums) !== JSON.stringify(expected)) {
        errors.push(`${rel}: pack rule numbering is not contiguous 1..${packRules.length}: ${nums.join(",")}`);
      }
    }
    for (const r of packRules) {
      if (!r.hasFind) errors.push(`${rel}:${r.lineno}: pack rule #${r.num} ('#${r.slug}') missing '- **Find:**'`);
      if (!r.hasClear) errors.push(`${rel}:${r.lineno}: pack rule #${r.num} ('#${r.slug}') missing '- **Clear:**'`);
    }
    for (const h2 of appendixH2s) {
      if (h2.h3s > 0 && h2.h3s < 3) {
        errors.push(`${rel}:${h2.lineno}: '${h2.text}' has only ${h2.h3s} H3 subsection(s); use 3+, promote to H2, or flatten`);
      }
    }
    totalPackRules += packRules.length;
  }

  // 4c. Heading hierarchy and core-slug checks across core guides:
  for (const guide of coreGuides) {
    const rel = path.relative(ROOT, guide);
    const nonCode = stripCodeBlocks(fs.readFileSync(guide, "utf8"));
    const h2s = [];
    let curH2 = null;
    let sawContentSinceH2 = false;
    for (const { lineno, line } of nonCode) {
      const trimmed = line.trim();
      if (/^Covers\s+/.test(trimmed)) {
        for (const sm of trimmed.matchAll(/`#([a-z0-9-]+)`/g)) {
          if (!coreSlugs.has(sm[1])) {
            errors.push(`${rel}:${lineno}: unknown core rule slug '#${sm[1]}'`);
          }
        }
      }
      if (/^##\s+/.test(trimmed)) {
        curH2 = { lineno, text: trimmed, h3s: 0 };
        h2s.push(curH2);
        sawContentSinceH2 = false;
        continue;
      }
      if (/^###\s+/.test(trimmed)) {
        if (curH2) {
          if (curH2.h3s === 0 && !sawContentSinceH2) {
            errors.push(`${rel}:${lineno}: H2 '${curH2.text}' jumps straight to H3 with no intro prose`);
          }
          curH2.h3s += 1;
        }
        continue;
      }
      if (trimmed) sawContentSinceH2 = true;
    }
    if (h2s.length < 3) {
      errors.push(`${rel}: has only ${h2s.length} H2 section(s); restructure into at least 3`);
    }
    for (const h2 of h2s) {
      if (h2.h3s > 0 && h2.h3s < 3) {
        errors.push(`${rel}:${h2.lineno}: '${h2.text}' has only ${h2.h3s} H3 subsection(s); use 3+, promote to H2, or flatten`);
      }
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

      if (/(?<!`)`(?!\\`)[^`\n]*\\`/.test(line)) {
        errors.push(`${rel}:${lineno}: backslash-escaped backtick breaks GFM — use double backticks`);
      }
      if (/\$\\(?:ge|le|neq|times|approx|infty)\b/.test(line)) {
        errors.push(`${rel}:${lineno}: raw LaTeX expression found outside code block`);
      }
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
      const version = data.metadata?.version;
      if (version && skillVersion && version !== skillVersion) {
        errors.push(`.claude-plugin/marketplace.json: metadata.version '${version}' != SKILL.md metadata.version '${skillVersion}'`);
      }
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

  validateCursorMarketplace(skillName, skillVersion, errors);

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
      skillWords: body.trim().split(/\s+/).length,
      ruleCount: rules.length,
      refCount: refFiles.length,
      extensionPackCount: extensionPacks.length,
      totalPackRules,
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
  `OK: database-deslop valid (${stats.skillWords} words in SKILL.md, ${stats.ruleCount} core rules, ${stats.refCount} reference docs, ${stats.extensionPackCount} extension packs with ${stats.totalPackRules} pack rules, zero scripts inside skill)`
);
