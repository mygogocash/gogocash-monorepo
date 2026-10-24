/**
 * Deliberately correct for the redesign folder, and the counterpart the gate
 * must stay silent on. The path matters: it contains `/src/redesign/`, so the
 * gate judges it by the redesign guide instead of the owner's set.
 *
 * Present on purpose: every guide size, every guide colour, a `text-` word that
 * sets neither size nor colour, a variant prefix, an opacity modifier, the
 * important marker, and a text shadow.
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
export function OnGuideFixture() {
  return (
    <div className="text-center">
      <h1 className="text-ggc-page-title text-ggc-ink">Page title</h1>
      <h2 className="text-ggc-section-title text-ggc-ink">Section title</h2>
      <h3 className="text-ggc-card-title text-ggc-ink">Card title</h3>
      <p className="text-ggc-body text-ggc-ink-muted">Body</p>
      <p className="text-ggc-caption text-ggc-ink-faint">Caption</p>
      <p className="text-ggc-stat-large text-ggc-ink">32</p>
      <p className="text-ggc-stat text-ggc-ink">550.00</p>
      <code className="text-ggc-id text-ggc-ink-muted">66f1c2a9e4b07d3a</code>
      <code className="text-ggc-id-body text-ggc-ink">1234567890120001</code>

      <span className="text-ggc-page text-ggc-surface text-ggc-surface-raised" />
      <span className="text-ggc-field text-ggc-subtle text-ggc-line" />
      <span className="text-ggc-line-strong text-ggc-ink-disabled" />
      <span className="text-ggc-accent text-ggc-accent-strong text-ggc-on-accent" />
      <span className="text-ggc-accent-tint text-ggc-accent-tint-line" />
      <span className="text-ggc-accent-soft text-ggc-warning text-ggc-warning-soft" />
      <span className="text-ggc-notice text-ggc-notice-line text-ggc-notice-ink" />
      <span className="text-ggc-danger text-ggc-danger-strong text-ggc-danger-soft" />
      <span className="text-ggc-info text-ggc-info-soft text-ggc-gold" />
      <span className="text-ggc-gold-soft text-ggc-violet text-ggc-violet-soft" />
      <span className="text-ggc-plus text-ggc-plus-soft text-ggc-focus" />
      <span className="text-ggc-chart-green text-ggc-chart-blue text-ggc-chart-grey" />
      <span className="text-ggc-chart-mint text-ggc-chart-red text-ggc-chart-gold" />
      <span className="text-ggc-chart-violet" />

      <a className="text-ggc-body text-ggc-accent hover:text-ggc-accent-strong">
        A variant prefix on a guide colour
      </a>
      <span className="text-ggc-caption text-ggc-ink/70 text-ellipsis">
        Faded, truncated, still on the guide
      </span>
      <span className="!text-ggc-card-title text-ggc-ink text-shadow-sm">
        Important, with a shadow that is neither a size nor a colour
      </span>
    </div>
  );
}
