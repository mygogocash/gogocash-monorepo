// Guards the deliberate duplication between the API's runtime
// QUEST_BANNER_FIELDS and the canonical @gogocash/contracts registry. The API
// SWC runtime cannot load the source-consumed contracts package, so the list
// lives twice — this spec turns silent drift into a red build.
//
// It also asserts that every slot reaches the places a missed slot causes real
// damage: the multer field list (500 before validation), the media-write role
// enum (mid-saga rejection), and the public field allowlist (upload succeeds
// but the customer never sees the image).
import {
  QUEST_MEDIA_MAX_HEIGHT_MULTIPLE,
  QUEST_MEDIA_MAX_UPLOAD_BYTES,
  QUEST_MEDIA_SLOTS,
} from '../../../../packages/contracts/src/index';

import {
  QUEST_BANNER_FIELDS,
  QUEST_BANNER_MAX_BYTES,
  QUEST_BANNER_MAX_HEIGHT_MULTIPLE,
  QUEST_BANNER_UPLOAD_FIELDS,
  questMediaLiveReferenceClauses,
} from './quest-media.validation';
import { QUEST_MEDIA_WRITE_ROLES } from './schemas/quest-media-write-command.schema';
import { PUBLIC_QUEST_FIELDS } from './quest-public-fields';

describe('quest media slot contract parity', () => {
  it('matches the contracts registry order, keys, labels, and required flags', () => {
    expect(
      QUEST_BANNER_FIELDS.map(({ key, label, required }) => ({
        key,
        label,
        required,
      })),
    ).toEqual(
      QUEST_MEDIA_SLOTS.map(({ key, label, required }) => ({
        key,
        label,
        required,
      })),
    );
  });

  /**
   * Dimensions became load-bearing on 1 Sep 2026: the API refuses an upload
   * that is smaller than its slot's target or the wrong shape. Drift between
   * the two copies would mean the admin printing one spec beside the upload
   * box while the server enforced another — the operator would be told the
   * size that gets their picture rejected.
   */
  it('matches the contracts registry dimensions and height rule', () => {
    expect(
      QUEST_BANNER_FIELDS.map(({ key, width, height, heightFlexible }) => ({
        key,
        width,
        height,
        heightFlexible,
      })),
    ).toEqual(
      QUEST_MEDIA_SLOTS.map(({ key, width, height, heightFlexible }) => ({
        key,
        width,
        height,
        heightFlexible,
      })),
    );
  });

  it('matches the contracts flexible-height ceiling', () => {
    // The admin prints this rule and the API refuses on it. Drift means the
    // operator is told a limit that is not the one applied.
    expect(QUEST_BANNER_MAX_HEIGHT_MULTIPLE).toBe(
      QUEST_MEDIA_MAX_HEIGHT_MULTIPLE,
    );
  });

  it('matches the contracts byte ceiling', () => {
    // The admin prints this number beside the upload box; the API refuses on
    // it. Drift means telling the operator a limit that is not the one applied.
    expect(QUEST_BANNER_MAX_BYTES).toBe(QUEST_MEDIA_MAX_UPLOAD_BYTES);
  });

  it('registers every slot as a multer upload field', () => {
    expect(QUEST_BANNER_UPLOAD_FIELDS.map(({ name }) => name)).toEqual(
      QUEST_MEDIA_SLOTS.map(({ key }) => key),
    );
  });

  it('accepts every slot as a media-write role', () => {
    for (const { key } of QUEST_MEDIA_SLOTS) {
      expect(QUEST_MEDIA_WRITE_ROLES).toContain(key);
    }
  });

  it('exposes every slot on the customer payload', () => {
    for (const { key } of QUEST_MEDIA_SLOTS) {
      expect(PUBLIC_QUEST_FIELDS).toContain(key);
    }
  });

  // The data-loss guard. A slot missing from the cleanup live-reference query
  // lets the worker delete an R2 object a live quest still points at.
  it('guards every slot against media cleanup, on both the flat URL and the asset record', () => {
    const clauses = questMediaLiveReferenceClauses('https://cdn/example.png');

    for (const { key } of QUEST_MEDIA_SLOTS) {
      expect(clauses).toContainEqual({ [key]: 'https://cdn/example.png' });
      expect(clauses).toContainEqual({
        [`banner_assets.${key}.url`]: 'https://cdn/example.png',
      });
    }
    expect(clauses).toHaveLength(QUEST_MEDIA_SLOTS.length * 2);
  });
});
