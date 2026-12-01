/**
 * Fixed wording of the `specode describe` document in each output language.
 * Untrusted text (paths, snippets, LLM output) is never part of these
 * strings; callers escape it with markdown-safe.ts.
 * Pure module.
 */

import type { Locale } from './locale.js';
import type { DecisionKind } from './describe.js';

export interface DescribeText {
  readonly title: string;
  readonly descriptionHeading: string;
  readonly draftHeading: string;
  readonly draftIntro: string;
  readonly skippedHeading: string;
  readonly truncatedNote: string;
  readonly noOutline: string;
  readonly unverified: string;
  /** Draft for an exported declaration: pin down its contract. */
  readonly exportDraft: (name: string) => string;
  /** Draft for a decision point (branch / return / throw). */
  readonly decisionDraft: (kind: DecisionKind, snippet: string) => string;
  /** Heading of the directory roll-up shown when no target is given. */
  readonly overviewHeading: string;
  /** File-count wording for one overview node. */
  readonly overviewFiles: (n: number) => string;
  /** Spec-file-count wording for one overview node. */
  readonly overviewSpec: (n: number) => string;
  /** Provenance note appended when LLM summaries decorate the tree. */
  readonly overviewLlmNote: string;
  /** Count of directories never offered to the LLM (cap or budget). */
  readonly overviewOmittedDirs: (n: number) => string;
}

const EN: DescribeText = {
  title: '# specode describe',
  descriptionHeading: '## Description',
  draftHeading: '## Spec draft',
  draftIntro:
    'Candidate spec statements derived from the code structure. Each one is a decision a spec could pin down — review before locking any of them.',
  skippedHeading: '## Skipped',
  truncatedNote: '(truncated)',
  noOutline: 'no exported declarations or decision points found',
  unverified: '(unverified citation)',
  exportDraft: (name) => `specify the public contract of '${name}'`,
  decisionDraft: (kind, snippet) => {
    switch (kind) {
      case 'branch':
        return `decide the required result under '${snippet}'`;
      case 'return':
        return `pin down what '${snippet}' yields`;
      case 'throw':
        return `pin down when '${snippet}' is raised`;
    }
  },
  overviewHeading: '## Overview',
  overviewFiles: (n) => `${n} ${n === 1 ? 'file' : 'files'}`,
  overviewSpec: (n) => `${n} ${n === 1 ? 'spec' : 'specs'}`,
  overviewLlmNote: '_summaries: LLM-generated_',
  overviewOmittedDirs: (n) => `_${n} directories without LLM summary_`,
};

const JA: DescribeText = {
  title: '# specode describe',
  descriptionHeading: '## 説明',
  draftHeading: '## Spec ドラフト',
  draftIntro:
    'コード構造から導いた仕様候補です。それぞれ spec で確定できる判断点なので、lock する前に内容を確認してください。',
  skippedHeading: '## スキップ',
  truncatedNote: '(切り詰め済み)',
  noOutline: 'エクスポート宣言も分岐点も見つかりませんでした',
  unverified: '(未検証の引用)',
  exportDraft: (name) => `'${name}' の公開契約を仕様化する`,
  decisionDraft: (kind, snippet) => {
    switch (kind) {
      case 'branch':
        return `'${snippet}' のときの期待結果を定義する`;
      case 'return':
        return `'${snippet}' が返す値を確定させる`;
      case 'throw':
        return `'${snippet}' が送出される条件を確定させる`;
    }
  },
  overviewHeading: '## 概要',
  overviewFiles: (n) => `${n} ファイル`,
  overviewSpec: (n) => `spec ${n} 件`,
  overviewLlmNote: '_ディレクトリ説明は LLM 生成_',
  overviewOmittedDirs: (n) => `_${n} ディレクトリは LLM 要約の対象外_`,
};

export function describeText(locale: Locale | undefined): DescribeText {
  return locale === 'ja' ? JA : EN;
}
