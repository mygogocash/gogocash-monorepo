import {
  FLOATING_WIDGET_ENABLED_ENV,
  isFloatingWidgetEnabled,
} from './floating-widget-enabled';

describe('floating widget kill switch', () => {
  it('is named FLOATING_WIDGET_ENABLED', () => {
    expect(FLOATING_WIDGET_ENABLED_ENV).toBe('FLOATING_WIDGET_ENABLED');
  });

  it('is fail-closed unless the literal "1" is set', () => {
    expect(isFloatingWidgetEnabled({})).toBe(false);
    expect(isFloatingWidgetEnabled({ FLOATING_WIDGET_ENABLED: '' })).toBe(
      false,
    );
    expect(isFloatingWidgetEnabled({ FLOATING_WIDGET_ENABLED: '0' })).toBe(
      false,
    );
    expect(isFloatingWidgetEnabled({ FLOATING_WIDGET_ENABLED: 'true' })).toBe(
      false,
    );
    expect(isFloatingWidgetEnabled({ FLOATING_WIDGET_ENABLED: ' 1' })).toBe(
      false,
    );
    expect(isFloatingWidgetEnabled({ FLOATING_WIDGET_ENABLED: '1' })).toBe(
      true,
    );
  });

  it('reads process.env at call time so a flip needs no redeploy', () => {
    const previous = process.env.FLOATING_WIDGET_ENABLED;
    try {
      delete process.env.FLOATING_WIDGET_ENABLED;
      expect(isFloatingWidgetEnabled()).toBe(false);
      process.env.FLOATING_WIDGET_ENABLED = '1';
      expect(isFloatingWidgetEnabled()).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.FLOATING_WIDGET_ENABLED;
      else process.env.FLOATING_WIDGET_ENABLED = previous;
    }
  });
});
