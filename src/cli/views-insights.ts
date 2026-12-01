/**
 * Output views for the analysis commands (describe / impact).
 */

import { paint } from './formatter.js';
import { genericOk, JSON_VERSION, toJsonText } from './json-schema.js';
import { describeReportSchema } from './json-schema-reports.js';
import type { View } from './dispatch.js';
import { deepText } from './views-deep-text.js';
import type { DescribeResult } from './commands/describe.js';
import type { ImpactResult } from './commands/impact.js';

export const describeView: View<DescribeResult> = {
  json: (r) =>
    toJsonText(describeReportSchema, {
      version: JSON_VERSION,
      command: 'describe',
      ok: true,
      violations: [],
      stats: {
        files: r.files.length,
        skipped: r.skipped.length,
        drafts: r.drafts.length,
        descriptions: r.descriptions.length,
      },
      llm: r.llm,
      markdown: r.markdown,
      files: [...r.files],
      skipped: [...r.skipped],
      drafts: r.drafts.map((d) => ({ ...d, file: d.file as string })),
      descriptions: r.descriptions.map((d) => ({ ...d, file: d.file as string })),
      ...(r.overview === undefined
        ? {}
        : {
            overview: {
              nodes: r.overview.map((n) => ({
                path: n.path as string,
                depth: n.depth,
                files: n.files,
                specFiles: n.specFiles,
                tier: n.tier,
                ...(n.summary === undefined ? {} : { summary: n.summary }),
              })),
            },
          }),
    }),
  text: (r) => ({ stdout: r.markdown }),
  exitCode: () => 0,
};

export const impactView: View<ImpactResult> = {
  json: (r) =>
    genericOk('impact', {
      stats: {
        scanned: r.scanned,
        targets: r.reports.length,
        dependents: r.reports.reduce((n, x) => n + x.dependents.length, 0),
      },
      reports: r.reports.map((x) => ({ file: x.file, direct: [...x.direct], dependents: [...x.dependents] })),
      ...(r.missing.length > 0 ? { missing: [...r.missing] } : {}),
    }),
  text: (r, color, locale) => {
    const T = deepText(locale);
    const lines = [`${paint(color, 'cyan', '◦')} ${T.impactScanned(r.scanned)}`];
    if (r.reports.length === 0 && r.missing.length === 0) lines.push(`  ${T.impactNoTargets}`);
    const list = (label: 'direct' | 'dependents', items: readonly string[]): string => {
      const shown = items.slice(0, 10);
      const more = items.length > shown.length ? `, … +${items.length - shown.length}` : '';
      return `    ${T.impactList(label, shown.join(', ') + more)}`;
    };
    for (const rep of r.reports) {
      lines.push(`  ${T.impactRow(rep.file, rep.direct.length, rep.dependents.length)}`);
      if (rep.direct.length > 0) lines.push(list('direct', rep.direct));
      if (rep.dependents.length > rep.direct.length) lines.push(list('dependents', rep.dependents));
    }
    if (r.missing.length > 0) lines.push(`  ${T.impactMissing(r.missing.join(', '))}`);
    return { stdout: `${lines.join('\n')}\n` };
  },
  exitCode: () => 0,
};
