/**
 * #1861 — the multipart limits on POST /offer/saveMissingOrder.
 *
 * This is the one part of the evidence path that is LIVE today. The route is
 * authenticated and rate-limited at 10/min, and the service refuses attachments
 * with a 503 — but Multer buffers every field into memory BEFORE any handler or
 * service code runs, so without a `limits.fileSize` an authenticated caller can
 * stream unbounded bytes into API heap and only then be told "no". Every sibling
 * upload route already passes `limits` (user.controller.ts:121-125,
 * app-open-popup-admin.controller.ts, and the createOffer route in this very
 * file) — this one did not.
 *
 * Asserting the wiring rather than the effect: the interceptor is a mixin class
 * built at decoration time and its maxCount lives in a closure, so the only
 * honest way to prove what was configured is to record the factory arguments.
 * The spies delegate to the real implementations, so the controller is built
 * exactly as it is in production.
 */
jest.mock('@nestjs/platform-express', () => {
  const actual = jest.requireActual('@nestjs/platform-express');
  return {
    ...actual,
    FilesInterceptor: jest.fn(actual.FilesInterceptor),
    FileFieldsInterceptor: jest.fn(actual.FileFieldsInterceptor),
  };
});

import { FilesInterceptor } from '@nestjs/platform-express';

import { MISSING_ORDER_EVIDENCE_MAX_FILES } from './missing-order-evidence.constraints';

// Imported for its decorator side effects: `@UseInterceptors(FilesInterceptor(...))`
// runs at class-definition time, which is when the spy records the arguments.
import './offer.controller';

function saveMissingOrderCall(): [string, number, Record<string, any>] {
  const call = (FilesInterceptor as unknown as jest.Mock).mock.calls.find(
    ([fieldName]) => fieldName === 'documents',
  );
  if (!call) {
    throw new Error(
      'No FilesInterceptor("documents", ...) was registered by OfferController',
    );
  }
  return call as [string, number, Record<string, any>];
}

describe('saveMissingOrder multipart limits', () => {
  it('caps the file count at the shared evidence ceiling', () => {
    const [, maxCount] = saveMissingOrderCall();

    expect(maxCount).toBe(MISSING_ORDER_EVIDENCE_MAX_FILES);
  });

  it('caps the per-file size at the multer layer, before any handler runs', () => {
    const [, , options] = saveMissingOrderCall();

    expect(options?.limits?.fileSize).toBe(5 * 1024 * 1024);
  });

  it('opts into multer fieldArrayIndexLimit so GHSA-535w-7cp7-47q4 is closed', () => {
    const [, , options] = saveMissingOrderCall();

    expect(options?.limits?.fieldArrayIndexLimit).toBe(1);
  });
});
