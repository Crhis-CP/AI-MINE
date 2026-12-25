// The terms and the privacy notice as they are written (industry/pages/*.md): a title, the version, what stands before the
// first heading, then headings and paragraphs with links. They use nothing else of Markdown (tests/markdown.test.ts).

export type Run = string | { text: string; href: string };

export interface Statement {
  title: string;
  version: string;
  revised: string;
  intro: string;
  blocks: Array<{ level: number; id: string; text: string } | { runs: Run[] }>;
}

/** A line and the links in it. `site` is this site's own address: a link to it stays on the site, whatever domain it runs at. */
export function runsOf(line: string, site: string): Run[] {
  return line.split(/(\[[^\]]+\]\([^)\s]+\))/).flatMap((part): Run[] => {
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (!link) return part ? [part] : [];
    const [text, href] = [link[1]!, link[2]!];
    return [{ text, href: href === site || href.startsWith(`${site}/`) ? href.slice(site.length) || "/" : href }];
  });
}

export function readStatement(source: string, site: string): Statement {
  const start = source.search(/^## /m);
  const head = source.slice(0, start);
  const fact = (name: string) => new RegExp(`^\\| ${name} \\| (.+) \\|$`, "m").exec(head)?.[1] ?? "";
  let headings = 0;
  return {
    title: /^# (.+)$/m.exec(head)?.[1] ?? "",
    version: fact("版本"),
    revised: fact("修订日期"),
    intro: /^> (.+)$/m.exec(head)?.[1] ?? "",
    blocks: source
      .slice(start)
      .trim()
      .split(/\n{2,}/)
      .map((block) => {
        const heading = /^(##+) (.+)$/.exec(block);
        return heading ? { level: heading[1]!.length, id: `s${++headings}`, text: heading[2]! } : { runs: runsOf(block, site) };
      }),
  };
}
