#!/usr/bin/env python3
"""Zero-dependency validator for the database-deslop Agent Skill repository."""

from __future__ import annotations

import json
import re
import sys
from collections import deque
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKILL_DIR = ROOT / "skills" / "database-deslop"
SKILL_MD = SKILL_DIR / "SKILL.md"
REFS_DIR = SKILL_DIR / "references"
README_MD = ROOT / "README.md"
CLAUDE_MANIFEST = ROOT / ".claude-plugin" / "marketplace.json"
OPENAI_YAML = SKILL_DIR / "agents" / "openai.yaml"

LINK_RE = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*$")
RULE_ID_RE = re.compile(r"^- `([a-z]+-[a-z0-9-]+)` `\[(audit|design)\]`:", re.MULTILINE)


def slugify_heading(text: str) -> str:
    text = text.strip().lower()
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"[^\w\s-]", "", text)
    return text.replace(" ", "-")


def extract_anchors(md_text: str) -> set[str]:
    anchors: set[str] = set()
    in_code = False
    for line in md_text.splitlines():
        if line.startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        m = HEADING_RE.match(line)
        if m:
            anchors.add(slugify_heading(m.group(2)))
    return anchors


def strip_code_blocks(md_text: str) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    in_code = False
    for idx, line in enumerate(md_text.splitlines(), 1):
        if line.startswith("```"):
            in_code = not in_code
            continue
        if not in_code:
            out.append((idx, line))
    return out


def validate() -> list[str]:
    errors: list[str] = []

    if not SKILL_MD.exists():
        return [f"Missing {SKILL_MD}"]

    skill_text = SKILL_MD.read_text(encoding="utf-8")

    # 1. Frontmatter validation (agentskills.io spec)
    fm_match = re.match(r"^---\n(.*?)\n---\n", skill_text, re.DOTALL)
    if not fm_match:
        errors.append("SKILL.md missing YAML frontmatter block")
    else:
        fm = fm_match.group(1)
        name_m = re.search(r"^name:\s*(.+)$", fm, re.MULTILINE)
        desc_m = re.search(r"^description:\s*(.+)$", fm, re.MULTILINE)
        lic_m = re.search(r"^license:\s*(.+)$", fm, re.MULTILINE)
        if not name_m:
            errors.append("SKILL.md frontmatter missing 'name'")
        else:
            name = name_m.group(1).strip().strip('"').strip("'")
            if name != SKILL_DIR.name:
                errors.append(f"SKILL.md name '{name}' != directory '{SKILL_DIR.name}'")
            if not re.match(r"^[a-z0-9]+(?:-[a-z0-9]+)*$", name) or len(name) > 64:
                errors.append(f"Invalid skill name '{name}'")
        if not desc_m:
            errors.append("SKILL.md frontmatter missing 'description'")
        else:
            desc = desc_m.group(1).strip().strip('"').strip("'")
            if not desc:
                errors.append("SKILL.md description is empty")
            if len(desc) > 1024:
                errors.append(f"SKILL.md description exceeds 1024 chars ({len(desc)})")
            if "`" in desc:
                errors.append("SKILL.md description must not contain inline code backticks")
        if not lic_m:
            errors.append("SKILL.md frontmatter missing 'license'")

    # 2. Word budget on SKILL.md
    body = skill_text[fm_match.end():] if fm_match else skill_text
    word_count = len(body.split())
    if word_count > 2000:
        errors.append(f"SKILL.md body is {word_count} words (max 2000)")

    # 3. Rule ID uniqueness in SKILL.md
    rule_ids = [m.group(1) for m in RULE_ID_RE.finditer(body)]
    if not rule_ids:
        errors.append("SKILL.md has no rule IDs matching '- `<id>` `[audit|design]`:'")
    seen_ids: set[str] = set()
    for rid in rule_ids:
        if rid in seen_ids:
            errors.append(f"Duplicate rule ID in SKILL.md: {rid}")
        seen_ids.add(rid)

    # 4. BFS reference graph & link/anchor validation
    md_files = [SKILL_MD, *sorted(REFS_DIR.glob("*.md"))]
    if README_MD.exists():
        md_files.append(README_MD)

    anchors_cache = {p: extract_anchors(p.read_text(encoding="utf-8")) for p in md_files}
    visited: set[Path] = {SKILL_MD.resolve()}
    queue: deque[Path] = deque([SKILL_MD.resolve()])

    def check_links(src: Path, track_bfs: bool) -> None:
        for lineno, line in strip_code_blocks(src.read_text(encoding="utf-8")):
            for m in LINK_RE.finditer(line):
                target = m.group(1)
                if target.startswith(("http://", "https://", "mailto:")):
                    if "raw.githubusercontent.com/reylosql/database-deslop" in target:
                        errors.append(f"{src.relative_to(ROOT)}:{lineno}: avoid hardcoded raw.githubusercontent.com link to self")
                    continue
                if target.startswith("#"):
                    anchor = target[1:]
                    if anchor not in anchors_cache.get(src, set()):
                        errors.append(f"{src.relative_to(ROOT)}:{lineno}: broken local anchor '{target}'")
                    continue
                rel_path, _, anchor = target.partition("#")
                resolved = (src.parent / rel_path).resolve()
                if not resolved.exists():
                    errors.append(f"{src.relative_to(ROOT)}:{lineno}: broken link '{target}'")
                    continue
                if anchor and resolved in anchors_cache and anchor not in anchors_cache[resolved]:
                    errors.append(f"{src.relative_to(ROOT)}:{lineno}: broken anchor '{target}'")
                if track_bfs and resolved.suffix == ".md" and resolved not in visited:
                    visited.add(resolved)
                    queue.append(resolved)

    while queue:
        cur = queue.popleft()
        check_links(cur, track_bfs=True)

    if README_MD.exists():
        check_links(README_MD, track_bfs=False)

    for ref in sorted(REFS_DIR.glob("*.md")):
        if ref.resolve() not in visited:
            errors.append(f"Orphan reference file not reachable from SKILL.md: {ref.relative_to(ROOT)}")

    # 5. Vendor neutrality + markdown formatting checks
    for p in md_files:
        text = p.read_text(encoding="utf-8")
        rel = p.relative_to(ROOT)
        reylo_hits = re.findall(r"reylo\w*", text, flags=re.IGNORECASE)
        if str(rel).startswith("skills/") and reylo_hits:
            errors.append(f"{rel}: forbidden vendor mention(s) inside skills/: {reylo_hits}")
        if p == README_MD:
            for lineno, line in enumerate(text.splitlines(), 1):
                for m in re.finditer(r"reylo\w*", line, flags=re.IGNORECASE):
                    allowed = (
                        "reylosql/database-deslop" in line
                        or "skills.sh/reylosql/database-deslop" in line
                        or (line.lstrip().startswith("|") and "TypeScript" in line)
                    )
                    if not allowed:
                        errors.append(f"README.md:{lineno}: unexpected vendor mention '{m.group(0)}'")

        # Stacked code blocks & code-opening sentences
        lines = text.splitlines()
        in_code = False
        prev_was_close = False
        for idx, line in enumerate(lines, 1):
            if line.startswith("```"):
                if not in_code and prev_was_close:
                    errors.append(f"{rel}:{idx}: stacked code blocks with no spacer sentence")
                if in_code:
                    prev_was_close = True
                in_code = not in_code
                continue
            if not in_code and line.strip():
                prev_was_close = False
            if in_code:
                continue
            if re.match(r"^`[^`]+`", line):
                errors.append(f"{rel}:{idx}: line opens with inline code")
            if re.search(r"(?<!\bvs)\.\s+`[^`]+`", line):
                errors.append(f"{rel}:{idx}: sentence opens with inline code")

    # 6. Cross-harness manifests
    if not CLAUDE_MANIFEST.exists():
        errors.append("Missing .claude-plugin/marketplace.json")
    else:
        try:
            data = json.loads(CLAUDE_MANIFEST.read_text(encoding="utf-8"))
            for plugin in data.get("plugins", []):
                for skill_path in plugin.get("skills", []):
                    if not (ROOT / skill_path / "SKILL.md").exists():
                        errors.append(f".claude-plugin/marketplace.json: missing SKILL.md under '{skill_path}'")
        except json.JSONDecodeError as exc:
            errors.append(f".claude-plugin/marketplace.json invalid JSON: {exc}")

    if not OPENAI_YAML.exists():
        errors.append("Missing skills/database-deslop/agents/openai.yaml")
    else:
        oy = OPENAI_YAML.read_text(encoding="utf-8")
        for key in ("display_name:", "short_description:", "default_prompt:"):
            if key not in oy:
                errors.append(f"agents/openai.yaml missing '{key}'")

    return errors


def main() -> int:
    errors = validate()
    if errors:
        print("VALIDATION FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1
    body = SKILL_MD.read_text(encoding="utf-8").split("---\n", 2)[2]
    rule_count = len(RULE_ID_RE.findall(body))
    print(f"OK: database-deslop valid ({len(body.split())} words in SKILL.md, {rule_count} unique rule IDs, all references & manifests verified)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
