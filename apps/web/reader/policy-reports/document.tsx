// One document in a report: every copy of it that belongs to the issue, what each says, whom it touches, and on what
// words that rests.
import { Facts } from "../parts/facts.tsx";
import { IntentLink } from "../parts/link.tsx";
import { Opens } from "../parts/opens.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Icon } from "../shell/icons.tsx";
import { Name, useLawReports } from "./frame.tsx";
import type { ReportDocument, ReportVersion } from "./view.ts";

function Version({ version }: { version: ReportVersion }) {
  const { words, lang, marked, to } = useLawReports();
  const { facts, summary, points, impacts, evidence } = version;
  return (
    <div data-stays="" className="mt-3">
      <Facts facts={marked(facts)} />
      {summary && (
        <p lang={lang(summary)} className="mt-1.5 max-w-[44em] text-[17px] leading-7 text-ink-2">
          {summary}
        </p>
      )}
      {points.length > 0 && (
        <ul className="mt-2 max-w-[47em] list-disc pl-5 text-[15px] leading-6 text-ink-2 marker:text-ink-4">
          {points.map(({ clause, text }) => (
            <li key={`${clause}|${text}`} lang={lang(text)} className="mt-1">
              <span className="text-ink-3">{words.clause(clause)}</span>
              {text}
            </li>
          ))}
        </ul>
      )}
      {impacts.map(({ id, who, what, facts }) => (
        <div key={id} className="mt-3 max-w-[47em]">
          <p lang={lang(what)} className="text-[15px] font-semibold leading-6 text-ink">
            {words.clause(who)}
            {what}
          </p>
          <dl className="mt-1 grid gap-x-3 text-[15px] leading-6 grid-cols-[max-content_minmax(0,1fr)]">
            {facts.map(([name, value]) => (
              <div key={name} className="contents">
                <dt className="text-ink-4">{name}</dt>
                <dd lang={lang(value)} className="num mb-1 text-ink-3">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {evidence.length > 0 && (
        <Opens name={`evidence|${version.key}`} label={words.evidence} className="mt-1">
          <ul className="max-w-[47em] pb-2 text-[15px] leading-6 text-ink-3">
            {evidence.map(({ id, url, title, place, excerpt }) => (
              <li key={id} className="mt-1.5">
                <a href={url} target="_blank" rel="noopener noreferrer" lang={lang(title)} className="font-semibold text-accent hover:text-accent-ink">
                  {title}
                  <span className="sr-only">{words.opensNew}</span>
                </a>{" "}
                · {words.clause(place)}
                {excerpt}
              </li>
            ))}
          </ul>
        </Opens>
      )}
      <IntentLink to={to(version.to)} className={TEXT_BUTTON}>
        {words.check} <Icon name="arrowRight" size={16} />
      </IntentLink>
    </div>
  );
}

export function DocumentInIssue({ document: { id, title, part, original, facts, versions } }: { document: ReportDocument }) {
  const { words, marked, to } = useLawReports();
  return (
    <li className="px-4 py-4 lg:px-[22px] lg:py-5">
      <h3 className="text-[17px] font-semibold leading-[25px] text-ink">
        <IntentLink to={to(`/policies/${encodeURIComponent(id)}`)} className="hit inline-block hover:text-accent">
          <Name title={title} part={part} />
        </IntentLink>
      </h3>
      {original && <p className="mt-0.5 text-[13px] leading-[18px] text-ink-4">{original}</p>}
      <Facts className="mt-[3px]" facts={marked(facts)} />
      {versions.length > 1 && <p className="mt-2 text-[13px] leading-[18px] text-ink-4">{words.copies(versions.length)}</p>}
      {versions.map((version) => (
        <Version key={version.key} version={version} />
      ))}
    </li>
  );
}
