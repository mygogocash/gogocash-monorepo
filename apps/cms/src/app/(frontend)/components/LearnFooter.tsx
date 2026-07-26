import type { LearnBrandShell } from '@/lib/learnBrand'

import { CookieSettingsButton } from './CookiePreferences'

const socialGlyphs: Record<string, string> = {
  Discord: 'DC',
  GitHub: 'GH',
  Line: 'LI',
  LinkedIn: 'in',
  Telegram: 'TG',
  Threads: '@',
  X: '𝕏',
  YouTube: 'YT',
}

export function LearnFooter({ shell }: { shell: LearnBrandShell }) {
  const year = new Date().getFullYear()

  return (
    <footer className="learn-footer" aria-label="GoGoCash footer">
      <div className="footer-shell">
        <div className="footer-top">
          <a className="brand-link footer-brand" href={shell.destinations.home}>
            <img alt="" height="52" src={shell.assets.logoMark.sourceHints.web} width="52" />
            <span>{shell.footer.logoLabel}</span>
          </a>
          <div className="footer-columns">
            {shell.footer.sections.map((section) => (
              <section key={section.title}>
                <h2>{section.title}</h2>
                <div className="footer-links">
                  {section.items.map((item) =>
                    item.destinationId === 'learn-cookie-settings' ? (
                      <CookieSettingsButton key={item.destinationId} />
                    ) : (
                      <a
                        aria-current={item.destinationId === 'learn-home' ? 'page' : undefined}
                        href={item.href}
                        key={item.destinationId}
                        rel={item.external ? 'noopener noreferrer' : undefined}
                        target={item.external ? '_blank' : undefined}
                      >
                        {item.label}
                      </a>
                    ),
                  )}
                </div>
                {section.title === 'Company' ? (
                  <a
                    className="cloudflare-trust"
                    href={shell.footer.cloudflare.href}
                    rel="noopener noreferrer"
                    target="_blank"
                  >
                    <span>{shell.footer.cloudflare.label}</span>
                    <strong>
                      <i aria-hidden="true" /> CLOUDFLARE
                    </strong>
                  </a>
                ) : null}
              </section>
            ))}
          </div>
        </div>
        <div className="footer-bottom">
          <p>{shell.footer.copyrightTemplate.replace('{year}', String(year))}</p>
          <nav className="social-links" aria-label="GoGoCash social links">
            {shell.footer.socialLinks.map((social) => (
              <a
                aria-label={social.label}
                href={social.href}
                key={social.label}
                rel="noopener noreferrer"
                target="_blank"
              >
                {socialGlyphs[social.icon] || social.label.slice(0, 1)}
              </a>
            ))}
          </nav>
        </div>
        <p className="footer-disclaimer">{shell.footer.disclaimer}</p>
      </div>
    </footer>
  )
}
