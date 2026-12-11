import type { LegalDocument } from '@/content/legal';

import { Lockup } from './brand';
import { Footer } from './footer';
import { Container } from './ui';

const dateFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'UTC',
});

/*
 * A document, not a pitch: one readable column, no motion, and a plain header
 * instead of the home page's nav, whose links are that page's sections.
 */
export function LegalPage({ document }: { document: LegalDocument }) {
  return (
    <>
      <header className="border-b border-line">
        <Container className="flex h-20 items-center justify-between">
          <a href="/" aria-label="CoreTask home">
            <Lockup className="h-9 w-auto" />
          </a>
          <a href="/" className="text-[0.92rem] text-muted transition-colors hover:text-fg">
            Back to CoreTask
          </a>
        </Container>
      </header>
      <main id="main" className="py-16 sm:py-24">
        <Container>
          <article className="mx-auto max-w-[68ch]">
            <p className="eyebrow">Legal</p>
            <h1 className="headline mt-4">{document.title}</h1>
            <p className="mt-4 text-[0.92rem] text-faint">
              Last updated{' '}
              <time dateTime={document.updated}>
                {dateFormat.format(new Date(`${document.updated}T00:00:00Z`))}
              </time>
            </p>
            <div className="mt-10 space-y-4 text-[1.02rem] leading-relaxed text-muted">
              {document.intro.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
            {document.sections.map((section) => (
              <section key={section.heading} className="mt-12">
                <h2 className="text-[1.3rem] font-medium tracking-tight text-fg">
                  {section.heading}
                </h2>
                <div className="mt-4 space-y-4 text-[1.02rem] leading-relaxed text-muted">
                  {section.body?.slice(0, section.items ? 1 : undefined).map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                  {section.items && (
                    <ul className="list-disc space-y-2 pl-5 marker:text-faint">
                      {section.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  )}
                  {section.items &&
                    section.body?.slice(1).map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
                </div>
              </section>
            ))}
          </article>
        </Container>
      </main>
      <Footer />
    </>
  );
}
