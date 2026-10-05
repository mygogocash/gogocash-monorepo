import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
import {
  OBSERVATION_FIELDS,
  buildRetentionStampPipeline,
  buildUnmatchedRedactionUpdate,
  immediatelyExpiredBefore,
  retentionStampFilter,
  unmatchedRedactionFilter,
} from '../../scripts/backfill-gototrack-detection-retention';
import {
  GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS,
  GototrackDetectionEvent,
  GototrackDetectionEventSchema,
} from '../gototrack/schemas/gototrack-detection-event.schema';

/**
 * ops-run ships as a slim image without mongoose or the API schemas, so it
 * carries the #973 GoGoTrack detection retention backfill as a declarative
 * manifest instead of running the API script. The backfill is irreversible
 * twice over: the redaction removes observation fields that exist nowhere
 * else, and the stamp arms TTL deletion of every row past the window. Two
 * copies of those filters and updates can drift, so this spec pins the
 * manifest to what the reviewed API script exports: a manifest that matched
 * more documents, unset more fields or stamped an earlier deadline would
 * destroy data the script never would.
 */
type RetentionManifest = {
  ns: string;
  retention_ms: number;
  redaction: { filter: Record<string, unknown>; unset: string[] };
  stamp: { filter: Record<string, unknown>; pipeline: unknown[] };
};

const DAY_MS = 86_400_000;

const MANIFEST_PATH = resolve(
  __dirname,
  '../../../ops-run/manifests/backfill-gototrack-detection-retention.json',
);

function loadManifest(): RetentionManifest {
  return JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as RetentionManifest;
}

describe('ops-run backfill-gototrack-detection-retention manifest parity', () => {
  it('given the manifest > then it has exactly the keys ops-run reads, at every level', () => {
    const manifest = loadManifest();
    expect(Object.keys(manifest).sort()).toEqual([
      'ns',
      'redaction',
      'retention_ms',
      'stamp',
    ]);
    expect(Object.keys(manifest.redaction).sort()).toEqual(['filter', 'unset']);
    expect(Object.keys(manifest.stamp).sort()).toEqual(['filter', 'pipeline']);
  });

  it('given the redaction filter > then it deep-equals unmatchedRedactionFilter()', () => {
    expect(loadManifest().redaction.filter).toEqual(unmatchedRedactionFilter());
  });

  it('given the redaction unset list > then the $unset it builds deep-equals buildUnmatchedRedactionUpdate()', () => {
    const { unset } = loadManifest().redaction;
    // ops-run builds `u` exactly this way (its unit test pins that side), so
    // the two halves together pin the wire update.
    const update = {
      $unset: Object.fromEntries(unset.map((field) => [field, ''])),
    };
    expect(update).toEqual(buildUnmatchedRedactionUpdate());
    expect(unset).toEqual([...OBSERVATION_FIELDS]);
  });

  it('given the stamp filter > then it deep-equals retentionStampFilter()', () => {
    expect(loadManifest().stamp.filter).toEqual(retentionStampFilter());
  });

  it('given the stamp pipeline > then it deep-equals buildRetentionStampPipeline()', () => {
    // ops-run sends this array as the update's `u` unchanged.
    expect(loadManifest().stamp.pipeline).toEqual(
      buildRetentionStampPipeline(),
    );
  });

  it('given retention_ms > then it is the schema retention in milliseconds, and the script expires from the same offset', () => {
    const { retention_ms } = loadManifest();
    expect(retention_ms).toBe(
      GOTOTRACK_DETECTION_EVENT_RETENTION_DAYS * DAY_MS,
    );
    // ops-run counts the rows the stamp expires from the UTC day start minus
    // retention_ms; the script's cutoff is the same offset from its own clock.
    const dayStart = new Date(Date.UTC(2026, 9, 3));
    expect(immediatelyExpiredBefore(dayStart).getTime()).toBe(
      dayStart.getTime() - retention_ms,
    );
  });

  it('given the manifest ns > then it is the collection the API GototrackDetectionEvent model writes', () => {
    const DetectionEventModel =
      mongoose.models[GototrackDetectionEvent.name] ??
      mongoose.model(
        GototrackDetectionEvent.name,
        GototrackDetectionEventSchema,
      );
    expect(loadManifest().ns).toBe(
      DetectionEventModel.collection.collectionName,
    );
  });
});
