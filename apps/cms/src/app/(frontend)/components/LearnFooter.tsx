import { brandSocialIconPaths, type BrandSocialIconName } from '@gogocash/brand-shell'

import type { LearnBrandShell } from '@/lib/learnBrand'

import { CookieSettingsButton } from './CookiePreferences'
import { ThemeToggle } from './ThemeToggle'

function SocialIcon({ name }: { name: string }) {
  const path = brandSocialIconPaths[name as BrandSocialIconName]
  if (!path) return <span>{name.slice(0, 1)}</span>
  return (
    <svg aria-hidden="true" fill="currentColor" height="18" viewBox="0 0 24 24" width="18">
      <path d={path} />
    </svg>
  )
}

export function LearnFooter({ shell }: { shell: LearnBrandShell }) {
  const year = new Date().getFullYear()
  const cloudflareSrc = shell.assets.cloudflareLogo.sourceHints.web

  return (
    <footer className="learn-footer" aria-label="GoGoCash footer">
      <div className="footer-shell">
        <div className="footer-top">
          <a className="brand-link footer-brand" href={shell.destinations.home}>
            <img alt="" height="56" src={shell.assets.logoMark.sourceHints.web} width="56" />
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
                    {cloudflareSrc ? (
                      <img
                        alt={shell.assets.cloudflareLogo.alt}
                        height="32"
                        src={cloudflareSrc}
                        width="96"
                      />
                    ) : null}
                  </a>
                ) : null}
              </section>
            ))}
          </div>
        </div>
        <div className="footer-bottom">
          <p>{shell.footer.copyrightTemplate.replace('{year}', String(year))}</p>
          <div className="footer-bottom__meta">
            <ThemeToggle />
            <nav className="social-links" aria-label="GoGoCash social links">
              {shell.footer.socialLinks.map((social) => (
                <a
                  aria-label={social.label}
                  href={social.href}
                  key={social.label}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <SocialIcon name={social.icon} />
                </a>
              ))}
            </nav>
          </div>
        </div>
        <p className="footer-disclaimer">{shell.footer.disclaimer}</p>
      </div>
    </footer>
  )
}
