'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  DESLOP_CORE_GUIDES,
  DESLOP_INSTALL_TABS,
  DESLOP_PACK_GROUP_LABELS,
  DESLOP_PACK_GROUP_ORDER,
  DESLOP_PACKS,
  DESLOP_REPO_URL,
  DESLOP_USAGE_PROMPTS,
  LEGACY_RULE_REDIRECTS,
  RULE_COUNT,
  TAGLINE,
  type DeslopCategory,
  type HighlightedExample,
} from '@/lib/content';
import { Toc, TocMobile, type TocItem } from './toc';
import {
  CopyButton,
  DeslopFooter,
  ExternalArrow,
  HighlightedLines,
  RichText,
  RightArrow,
  Logo,
  ThemeToggle,
} from './shared';
import './page.css';

function RuleDiff({ example }: { example: HighlightedExample }) {
  return (
    <div className="ds-diff" data-lang={example.lang}>
      <div className="ds-diff-pane ds-diff-avoid">
        <div className="ds-diff-head">
          <span className="ds-diff-label">Avoid</span>
          <span className="ds-diff-dash" aria-hidden="true">—</span>
          <span className="ds-diff-caption">
            <RichText text={example.avoidLabel} />
          </span>
        </div>
        <HighlightedLines lines={example.avoid} />
      </div>
      <div className="ds-diff-pane ds-diff-use">
        <div className="ds-diff-head">
          <span className="ds-diff-label">Use</span>
          <span className="ds-diff-dash" aria-hidden="true">—</span>
          <span className="ds-diff-caption">
            <RichText text={example.useLabel} />
          </span>
        </div>
        <HighlightedLines lines={example.use} />
      </div>
    </div>
  );
}

export type LandingPageProps = {
  version: string;
  categories: DeslopCategory[];
  examples: Record<string, HighlightedExample>;
};

export function LandingPage({ categories, examples }: LandingPageProps) {
  const [activeInstallId, setActiveInstallId] = useState(DESLOP_INSTALL_TABS[0]!.id);

  // Redirect legacy `#rule-1`..`#rule-33` URLs to their permanent semantic slug anchors.
  useEffect(() => {
    const resolveLegacyHash = () => {
      const raw = window.location.hash.replace(/^#/, '');
      const targetSlug = LEGACY_RULE_REDIRECTS[raw];
      if (!targetSlug) return;
      const el = document.getElementById(targetSlug);
      window.history.replaceState(null, '', `#${targetSlug}`);
      el?.scrollIntoView();
    };
    resolveLegacyHash();
    window.addEventListener('hashchange', resolveLegacyHash);
    return () => window.removeEventListener('hashchange', resolveLegacyHash);
  }, []);

  const activeInstall = DESLOP_INSTALL_TABS.find((t) => t.id === activeInstallId) ?? DESLOP_INSTALL_TABS[0]!;

  const tocItems = useMemo<TocItem[]>(
    () => [
      { title: 'Install', url: '#install', depth: 2 },
      { title: 'Extension packs', url: '#extension-packs', depth: 2 },
      ...DESLOP_PACK_GROUP_ORDER.map((group) => ({
        title: DESLOP_PACK_GROUP_LABELS[group].title,
        url: `#${DESLOP_PACK_GROUP_LABELS[group].title.toLowerCase()}`,
        depth: 3,
      })),
      ...categories.map((cat) => ({
        title: cat.title,
        url: `#${cat.id}`,
        depth: 2,
      })),
    ],
    [categories],
  );

  return (
    <div className="ds-root">
      <header className="ds-bar">
        <div className="ds-bar-inner">
          <a className="ds-mark" href="/">
            <Logo className="ds-logo" />
            <span>Database Deslop</span>
          </a>
          <div className="ds-bar-right">
            <a className="ds-bar-link" href={DESLOP_REPO_URL} rel="noreferrer noopener" target="_blank">
              GitHub
            </a>
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="ds-shell">
        <main className="ds-main">
          <article className="ds-article">
            <header className="ds-header">
              <h1>Database Deslop</h1>
              <p className="ds-subtitle">{TAGLINE}</p>

              <dl className="ds-spec">
                <div>
                  <dt>Rules</dt>
                  <dd>{RULE_COUNT} core rules</dd>
                </div>
                <div>
                  <dt>Extension packs</dt>
                  <dd>
                    <a href="#extension-packs">Dialects, ORMs, drivers, and platforms</a>
                  </dd>
                </div>
                <div>
                  <dt>License</dt>
                  <dd>MIT</dd>
                </div>
                <div>
                  <dt>Source</dt>
                  <dd>
                    <a href="/index.md" rel="noreferrer noopener" target="_blank">
                      Markdown
                    </a>
                  </dd>
                </div>
              </dl>

              <div className="ds-actions">
                <a
                  className="ds-btn-primary"
                  href="/index.md"
                  rel="noreferrer noopener"
                  target="_blank"
                  data-view-markdown=""
                >
                  <span>View as Markdown</span>
                  <ExternalArrow className="ds-btn-ext-icon" />
                </a>
              </div>
            </header>

            <TocMobile items={tocItems} />

            <section className="ds-section ds-section-install" aria-labelledby="install">
              <div className="ds-section-head">
                <h2 id="install">
                  <a className="ds-heading-link" href="#install">
                    Install
                  </a>
                </h2>
              </div>

              <p className="ds-section-intro">
                Install as a skill for Claude Code, Codex, Cursor, or any agent that reads <code>SKILL.md</code>, or
                fetch the rulebook directly.
              </p>

              <div className="ds-install-box">
                <div className="ds-install-tabs" role="tablist" aria-label="Install methods">
                  {DESLOP_INSTALL_TABS.map((tab) => {
                    const selected = tab.id === activeInstall.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className={selected ? 'ds-install-tab ds-install-tab-active' : 'ds-install-tab'}
                        onClick={() => {
                          setActiveInstallId(tab.id);
                        }}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
                <div className="ds-install-cmd-row">
                  <code className="ds-install-cmd">{activeInstall.command}</code>
                  <CopyButton
                    text={activeInstall.command}
                    className="ds-install-copy"
                    ariaLabel="Copy install command"
                    resetKey={activeInstall.id}
                  />
                </div>
                <p className="ds-install-note">{activeInstall.note}</p>
              </div>

              <div className="ds-usage">
                <div className="ds-usage-head">
                  <span className="ds-usage-label">Example prompts</span>
                  <CopyButton
                    text={DESLOP_USAGE_PROMPTS}
                    className="ds-usage-copy"
                    ariaLabel="Copy example prompts"
                  />
                </div>
                <pre className="ds-usage-pre">
                  <code>{DESLOP_USAGE_PROMPTS}</code>
                </pre>
              </div>
            </section>

            <section className="ds-section ds-section-packs" aria-labelledby="extension-packs">
              <div className="ds-section-head">
                <h2 id="extension-packs">
                  <a className="ds-heading-link" href="#extension-packs">
                    Extension packs
                  </a>
                </h2>
              </div>

              <p className="ds-section-intro">
                Each dialect, ORM, driver, and platform pack holds its own numbered rules and <code>.md</code>{' '}
                endpoint, so agents load only what the repository uses.
              </p>

              <div className="ds-pack-groups" data-pack-directory="">
                {DESLOP_PACK_GROUP_ORDER.map((group) => {
                  const packs = DESLOP_PACKS.filter((p) => p.group === group);
                  const groupId = DESLOP_PACK_GROUP_LABELS[group].title.toLowerCase();
                  return (
                    <div key={group} id={groupId} className="ds-pack-group">
                      <h3 className="ds-pack-group-head">
                        <a className="ds-heading-link ds-pack-group-label" href={`#${groupId}`}>
                          {DESLOP_PACK_GROUP_LABELS[group].title}
                        </a>
                      </h3>
                      <div className="ds-pack-grid">
                        {packs.map((pack) => (
                          <a key={pack.slug} className="ds-pack-card" href={`/${pack.slug}`}>
                            <span className="ds-pack-card-top">
                              <span
                                className={
                                  pack.monoLabel
                                    ? 'ds-pack-card-name ds-pack-card-name-mono'
                                    : 'ds-pack-card-name'
                                }
                              >
                                {pack.label}
                              </span>
                              <RightArrow className="ds-pack-card-arrow" />
                            </span>
                            <span className="ds-pack-card-scope">{pack.scope}</span>
                          </a>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="ds-core-guides">
                <span className="ds-core-guides-label">Core SQL reference guides (Markdown):</span>
                <div className="ds-core-guides-list">
                  {DESLOP_CORE_GUIDES.map((guide) => (
                    <a
                      key={guide.file}
                      className="ds-core-guide-link"
                      href={guide.rawUrl}
                      rel="noreferrer noopener"
                      target="_blank"
                    >
                      {guide.label}
                    </a>
                  ))}
                </div>
              </div>
            </section>

            {categories.map((category, categoryIdx) => (
              <section key={category.id} className="ds-section ds-section-chapter" aria-labelledby={category.id}>
                <div className="ds-section-head">
                  <h2 id={category.id}>
                    <a className="ds-heading-link" href={`#${category.id}`}>
                      {category.title}
                    </a>
                  </h2>
                  <span className="ds-section-range">{category.range}</span>
                </div>

                {categoryIdx === 0 ? (
                  <p className="ds-section-intro">
                    Rules marked <span className="ds-rule-scope-inline">design</span> apply to new tables and columns;
                    all other rules apply to existing code as well.
                  </p>
                ) : null}

                <ol className="ds-rule-list">
                  {category.rules.map((rule) => {
                    const num = String(rule.number).padStart(2, '0');
                    const example = examples[rule.slug];
                    return (
                      <li key={rule.slug} id={rule.slug} data-scope={rule.tag} className="ds-rule">
                        {rule.subSlugs.map((sub) => (
                          <span key={sub} id={sub} className="ds-rule-alias" aria-hidden="true" />
                        ))}
                        <a className="ds-rule-top" href={`#${rule.slug}`}>
                          <span className="ds-rule-title">
                            <RichText text={rule.title} />
                          </span>
                          <span className="ds-rule-meta">
                            {rule.tag === 'design' ? (
                              <span
                                className="ds-rule-scope"
                                title="Applies to new tables and columns, not existing schema"
                              >
                                design
                              </span>
                            ) : null}
                            <span className="ds-rule-num" aria-label={`Rule ${rule.number}`}>
                              #{num}
                            </span>
                          </span>
                        </a>
                        <p className="ds-rule-text">
                          <RichText text={rule.body} />
                        </p>
                        {example ? <RuleDiff example={example} /> : null}
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}

            <DeslopFooter />
          </article>
        </main>

        <Toc items={tocItems} />
      </div>
    </div>
  );
}
