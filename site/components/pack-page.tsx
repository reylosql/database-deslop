'use client';

import { useState } from 'react';
import {
  DESLOP_PACK_GROUP_LABELS,
  DESLOP_PACK_GROUP_ORDER,
  DESLOP_PACKS,
  DESLOP_REPO_URL,
  RULE_COUNT,
  type PackDocBlock,
  type PackListItem,
  type ParsedPackPage,
} from '@/lib/content';
import { Toc, TocMobile, type TocItem } from './toc';
import {
  BackArrow,
  CopyIcon,
  copyText,
  DeslopFooter,
  ExternalArrow,
  HighlightedLines,
  RichText,
  Logo,
  ThemeToggle,
} from './shared';
import './page.css';

function PackList({ ordered, items }: { ordered: boolean; items: PackListItem[] }) {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag className={ordered ? 'ds-md-ol' : 'ds-md-ul'}>
      {items.map((item, idx) => (
        <li key={idx} className="ds-md-li">
          <span>
            <RichText text={item.text} />
          </span>
          {item.children && item.children.length > 0 ? (
            <PackList ordered={false} items={item.children} />
          ) : null}
        </li>
      ))}
    </Tag>
  );
}

function PackBlock({ block }: { block: PackDocBlock }) {
  switch (block.type) {
    case 'heading':
      if (block.level === 2) {
        return (
          <h2 id={block.id} className="ds-md-h2">
            <a className="ds-heading-link" href={`#${block.id}`}>
              <RichText text={block.text} />
            </a>
          </h2>
        );
      }
      return (
        <h3 id={block.id} className="ds-md-h3">
          <a className="ds-heading-link" href={`#${block.id}`}>
            <RichText text={block.text} />
          </a>
        </h3>
      );
    case 'paragraph':
      return (
        <p className="ds-md-p">
          <RichText text={block.text} />
        </p>
      );
    case 'list':
      return <PackList ordered={block.ordered} items={block.items} />;
    case 'code':
      return (
        <div className="ds-code-block" data-lang={block.lang}>
          {block.lang && block.lang !== 'text' ? (
            <div className="ds-code-block-head">
              <span className="ds-code-block-lang">{block.lang}</span>
            </div>
          ) : null}
          <HighlightedLines lines={block.lines} />
        </div>
      );
    case 'blockquote':
      return (
        <blockquote className="ds-md-quote">
          <RichText text={block.text} />
        </blockquote>
      );
    case 'table':
      return (
        <div className="ds-md-table-wrap">
          <table className="ds-md-table">
            <thead>
              <tr>
                {block.headers.map((h, i) => (
                  <th key={i}>
                    <RichText text={h} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>
                      <RichText text={cell} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

const PACK_GROUP_SINGULAR: Record<(typeof DESLOP_PACK_GROUP_ORDER)[number], string> = {
  orm: 'ORM pack',
  driver: 'Driver pack',
  dialect: 'Dialect pack',
  runtime: 'Runtime pack',
};

/** Drop redundant database dialect lists from tool-specific (ORM / driver) pack targets. */
function stripToolDialects(target: string): string {
  return target
    .replace(/;\s*[^;]*(?:Postgres|MySQL|SQLite)[^;]*$/i, '')
    .replace(/\s+on\s+(?:Postgres|MySQL|SQLite)(?:[\s,&]+(?:and\s+)?(?:Postgres|MySQL|SQLite))*\s*$/i, '')
    .trim();
}

/** Split `*Verified: YYYY-MM-DD (target detail)*` into a crisp date and target note for the spec strip. */
function parseVerified(raw: string, stripDialects: boolean): { date: string | null; target: string | null } {
  const match = /^Verified:\s*(\d{4}-\d{2}-\d{2})(?:\s*\((.+)\))?$/i.exec(raw.trim());
  if (!match) return { date: null, target: null };
  const rawTarget = match[2]?.trim() ?? null;
  const target = rawTarget ? (stripDialects ? stripToolDialects(rawTarget) : rawTarget) : null;
  return { date: match[1] ?? null, target };
}

export function PackPage({ data }: { data: ParsedPackPage }) {
  const [copiedPack, setCopiedPack] = useState(false);
  const isToolPack = data.pack.group === 'orm' || data.pack.group === 'driver';
  const { date: verifiedDate, target: verifiedTarget } = parseVerified(data.verified, isToolPack);

  const hasToc = data.toc.length >= 2;
  const tocItems: TocItem[] = data.toc.map((item) => ({
    title: item.title,
    url: item.url,
    depth: item.depth,
  }));

  const handleCopyPack = () => {
    void copyText(data.rawMarkdown);
    setCopiedPack(true);
    setTimeout(() => setCopiedPack(false), 1800);
  };

  return (
    <div className="ds-root">
      <header className="ds-bar">
        <div className="ds-bar-inner">
          <a className="ds-mark ds-mark-back" href="/">
            <BackArrow className="ds-back-icon" />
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

      <div className={hasToc ? 'ds-shell' : 'ds-shell ds-shell-no-toc'}>
        <main className="ds-main">
          <article className="ds-article">
            <header className="ds-header ds-pack-header">
              <h1>
                <RichText text={data.title} />
              </h1>

              {data.intro ? (
                <p className="ds-subtitle">
                  <RichText text={data.intro} />
                </p>
              ) : null}

              <dl className="ds-spec ds-spec-pack">
                <div>
                  <dt>Category</dt>
                  <dd>{PACK_GROUP_SINGULAR[data.pack.group]}</dd>
                </div>
                {verifiedDate ? (
                  <div>
                    <dt>Verified</dt>
                    <dd>
                      <time dateTime={verifiedDate}>{verifiedDate}</time>
                    </dd>
                  </div>
                ) : null}
                <div>
                  <dt>Target</dt>
                  <dd>
                    <RichText text={verifiedTarget ?? data.pack.scope} />
                  </dd>
                </div>
                <div>
                  <dt>Source</dt>
                  <dd>
                    <a href={data.rawUrl}>Markdown</a>
                  </dd>
                </div>
              </dl>

              <div className="ds-actions">
                <button
                  type="button"
                  className="ds-btn-primary"
                  onClick={handleCopyPack}
                  data-copy-pack={data.pack.slug}
                >
                  <CopyIcon done={copiedPack} className="ds-btn-icon" />
                  <span className="ds-btn-swap">
                    <span data-shown={!copiedPack || undefined}>Copy pack for your agent</span>
                    <span data-shown={copiedPack || undefined} aria-live="polite">
                      Copied ✓
                    </span>
                  </span>
                </button>

                <span className="ds-actions-sep" aria-hidden="true" />

                <a
                  className="ds-action-link"
                  href={data.githubUrl}
                  rel="noreferrer noopener"
                  target="_blank"
                >
                  <span>Source on GitHub</span>
                  <ExternalArrow className="ds-btn-ext-icon" />
                </a>
              </div>
            </header>

            {hasToc ? <TocMobile items={tocItems} /> : null}

            <div className="ds-md-body">
              {data.blocks.map((block, i) => (
                <PackBlock key={i} block={block} />
              ))}
            </div>

            <nav className="ds-switcher" aria-label="Stack packs">
              <div className="ds-switcher-head">
                <span className="ds-switcher-title">Stack packs</span>
                <a className="ds-switcher-all" href="/">
                  <BackArrow className="ds-switcher-back-icon" />
                  <span>All {RULE_COUNT} rules</span>
                </a>
              </div>

              <div className="ds-switcher-groups">
                {DESLOP_PACK_GROUP_ORDER.map((group) => {
                  const packs = DESLOP_PACKS.filter((p) => p.group === group);
                  return (
                    <div key={group} className="ds-switcher-row">
                      <span className="ds-switcher-group-label">{DESLOP_PACK_GROUP_LABELS[group].title}</span>
                      <div className="ds-switcher-links">
                        {packs.map((pack) => {
                          const current = pack.slug === data.pack.slug;
                          return (
                            <a
                              key={pack.slug}
                              href={`/${pack.slug}`}
                              aria-current={current ? 'page' : undefined}
                              className={[
                                'ds-switcher-pill',
                                pack.monoLabel && 'ds-switcher-pill-mono',
                                current && 'ds-switcher-pill-active',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            >
                              {pack.label}
                            </a>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </nav>

            <DeslopFooter />
          </article>
        </main>

        {hasToc ? <Toc items={tocItems} /> : null}
      </div>
    </div>
  );
}
