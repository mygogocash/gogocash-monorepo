import { Mongoose } from 'mongoose';

import { AppOpenPopupSetSchema } from './app-open-popup.schema';

/**
 * #5117 — the popup row must keep `platforms`. Mongoose strict mode drops a
 * path the schema does not declare, on documents and on the `$set` the
 * replace-set writes with, so a missing declaration would silently store every
 * popup as "all platforms" while every service test still passed.
 */
describe('AppOpenPopupSetSchema platforms (#5117)', () => {
  const mongoose = new Mongoose();
  const AppOpenPopupSetModel = mongoose.model(
    'AppOpenPopupSetSchemaSpec',
    AppOpenPopupSetSchema,
  );

  function row(overrides: Record<string, unknown> = {}) {
    return {
      popup_id: 'p1',
      order: 1,
      duration: '5',
      ...overrides,
    };
  }

  it('keeps the chosen platforms on a popup row', () => {
    const doc = new AppOpenPopupSetModel({
      popups: [row({ platforms: ['web'] })],
    });
    expect([...doc.popups[0].platforms]).toEqual(['web']);
    expect(doc.validateSync()).toBeUndefined();
  });

  it('gives a row cast without platforms every platform, matching how rows saved before #5117 read', () => {
    const doc = new AppOpenPopupSetModel({ popups: [row()] });
    expect([...doc.popups[0].platforms]).toEqual(['web', 'ios', 'android']);
  });

  it('refuses a platform outside web, ios and android', () => {
    const doc = new AppOpenPopupSetModel({
      popups: [row({ platforms: ['web', 'desktop'] })],
    });
    const error = doc.validateSync();
    expect(error).toBeDefined();
    expect(Object.keys(error?.errors ?? {}).join(' ')).toMatch(
      /popups\.0\.platforms/,
    );
  });
});
