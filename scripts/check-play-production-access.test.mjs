import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  PLAY_PRODUCTION_ACCESS,
  evaluatePlaySubmitGate,
  projectEligibility,
} from './check-play-production-access.mjs';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/**
 * The failure this guard exists to catch, observed twice (#1793).
 *
 * `eas submit --platform android --profile production` fails with
 * `Google Api Error: Invalid request - Precondition check failed.` on 0.6.0 and
 * again on 0.7.0 — different versions, different binaries, same service account
 * that submits the internal track successfully. The Play Console readback on
 * 2026-08-14 (#1805) named the real cause: a personal developer account must run
 * a closed test with 12 testers opted in for 14 continuous days, then apply for
 * production access and be approved, before the production track accepts an API
 * write at all. Nothing about the binary, the credentials, or the retry count
 * can change that answer.
 *
 * Two release cycles were spent re-deriving this from a five-retry failure, so
 * the gate is executable rather than a paragraph sitting next to the command.
 */
const gatedReceipt = Object.freeze({
  status: 'gated',
  readbackOn: '2026-08-14',
  continuousDaysAtReadback: 3,
  requiredContinuousDays: 14,
  optedInTesters: 12,
  requiredTesters: 12,
});

describe('evaluatePlaySubmitGate', () => {
  it('given the gated production track > then the android production profile is refused', () => {
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /Precondition check failed/);
  });

  it('given the gated production track > then it names the lane that does work', () => {
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    // A refusal that does not say what to run instead is how the previous two
    // attempts turned into retries.
    assert.match(verdict.reason, /production-closed/);
  });

  it('given the closed alpha lane > then production-closed is allowed while gated', () => {
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production-closed',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    assert.equal(verdict.allowed, true);
  });

  it('given the open testing lane > then production-open is allowed while production stays gated', () => {
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production-open',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    assert.equal(verdict.allowed, true);
    assert.equal(verdict.track, 'beta');
  });

  it('given iOS > then the production profile is untouched by a Play track gate', () => {
    // `docs/APPSTORE_LAUNCH.md` submits `--platform ios --profile production`,
    // and build 20 reached App Review on 2026-08-14 through exactly that lane. A
    // gate keyed on the profile NAME alone would block a lane that works.
    const verdict = evaluatePlaySubmitGate({
      platform: 'ios',
      profile: 'production',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    assert.equal(verdict.allowed, true);
  });

  it('given --platform all > then it is gated, because that submission reaches Play too', () => {
    // Exempting "not android" rather than "is ios" would open the gate for
    // `--platform all`, an unset platform, and every typo.
    for (const platform of ['all', '', 'andriod']) {
      const verdict = evaluatePlaySubmitGate({
        platform,
        profile: 'production',
        receipt: gatedReceipt,
        today: '2026-08-15',
      });

      assert.equal(verdict.allowed, false, `platform "${platform}" was allowed`);
    }
  });

  it('given 14 continuous days elapsed but no grant > then the gate stays closed', () => {
    // The costly misreading of the runbook. Play requires the tester clock AND a
    // submitted production-access application AND provider approval. Treating the
    // clock as sufficient reproduces the identical five-retry failure on a date
    // that merely looks eligible.
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production',
      receipt: gatedReceipt,
      today: '2026-09-30',
    });

    assert.equal(verdict.allowed, false);
    assert.match(verdict.reason, /approval|approved|grant/i);
  });

  it('given a recorded provider grant > then the android production profile opens', () => {
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production',
      receipt: {
        status: 'granted',
        grantedOn: '2026-08-30',
        readbackOn: '2026-08-30',
      },
      today: '2026-08-31',
    });

    assert.equal(verdict.allowed, true);
  });

  it('given a grant with no provider date > then it fails closed instead of opening', () => {
    // An un-dated "granted" is an unverifiable claim. Opening the only gate that
    // stands between the repo and a five-retry failure on an unsourced string is
    // worse than having no gate, because it reads as verified.
    assert.throws(
      () =>
        evaluatePlaySubmitGate({
          platform: 'android',
          profile: 'production',
          receipt: { status: 'granted', readbackOn: '2026-08-30' },
          today: '2026-08-31',
        }),
      /grantedOn/,
    );
  });

  it('given an unknown submit profile > then it fails closed rather than guessing', () => {
    assert.throws(
      () =>
        evaluatePlaySubmitGate({
          platform: 'android',
          profile: 'production-experiment',
          receipt: gatedReceipt,
          today: '2026-08-15',
        }),
      /production-experiment/,
    );
  });

  it('given another profile aimed at the production track > then it inherits the gate, not an exemption', () => {
    // `production-gogopass` already exists in `apps/app/eas.json` and targets
    // `track: "production"`. A gate that enumerated only the profile literally
    // named "production" would wave it through into the same failure.
    const verdict = evaluatePlaySubmitGate({
      platform: 'android',
      profile: 'production-gogopass',
      receipt: gatedReceipt,
      today: '2026-08-15',
    });

    assert.equal(verdict.allowed, false);
  });
});

describe('projectEligibility', () => {
  it('given the readback date > then the remaining days are computed, never restated', () => {
    // Three docs hand-copied "11 days remaining" on 2026-08-14. By the next
    // morning all three were wrong and none of them knew it.
    const atReadback = projectEligibility(gatedReceipt, '2026-08-14');
    assert.equal(atReadback.remainingDays, 11);
    assert.equal(atReadback.earliestApplicationDate, '2026-08-25');

    const threeDaysLater = projectEligibility(gatedReceipt, '2026-08-17');
    assert.equal(threeDaysLater.remainingDays, 8);
    assert.equal(threeDaysLater.earliestApplicationDate, '2026-08-25');
  });

  it('given the projected date has passed > then it reports elapsed, not negative days', () => {
    const elapsed = projectEligibility(gatedReceipt, '2026-09-30');

    assert.equal(elapsed.remainingDays, 0);
    assert.equal(elapsed.projectionElapsed, true);
  });

  it('given a broken tester cohort > then the projection is void, because the clock restarts', () => {
    // Play counts CONTINUOUS days. Dropping below 12 opted-in testers resets the
    // counter, so a projection built on a broken cohort is fiction.
    assert.throws(
      () =>
        projectEligibility(
          { ...gatedReceipt, optedInTesters: 11 },
          '2026-08-15',
        ),
      /continuous|tester/i,
    );
  });
});

describe('committed provider receipt', () => {
  it('given the receipt in source > then it is internally consistent', () => {
    const receipt = PLAY_PRODUCTION_ACCESS;

    assert.ok(['gated', 'granted'].includes(receipt.status));
    assert.match(receipt.readbackOn, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(Number.isNaN(Date.parse(receipt.readbackOn)), false);

    if (receipt.status === 'gated') {
      assert.ok(
        receipt.continuousDaysAtReadback <= receipt.requiredContinuousDays,
      );
      assert.ok(receipt.optedInTesters >= receipt.requiredTesters);
    } else {
      assert.match(receipt.grantedOn, /^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('given the receipt is human-attested > then it cites the Play Console readback that produced it', () => {
    // The repo cannot query Play. The receipt is a dated human readback, so it
    // must carry its own provenance or it degrades into folklore.
    assert.match(PLAY_PRODUCTION_ACCESS.source, /1793|1805|Play Console/i);
  });

  it('given production is publicly listed > then the committed receipt is granted with the listing URL', () => {
    const receipt = PLAY_PRODUCTION_ACCESS;

    assert.equal(receipt.status, 'granted');
    assert.equal(receipt.grantedOn, '2026-08-22');
    assert.equal(
      receipt.listingUrl,
      'https://play.google.com/store/apps/details?id=co.gogocash.app',
    );
    assert.match(
      receipt.source,
      /play\.google\.com\/store\/apps\/details\?id=co\.gogocash\.app/,
    );
  });
});

describe('release instructions', () => {
  const read = (relativePath) =>
    fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

  it('given the gate is executable > then the runbooks point at it instead of a decaying countdown', () => {
    // DoD #1793: "stop pointing release instructions at a profile that cannot
    // work". Naming the command in the docs is what keeps the guard and the
    // instructions from drifting apart again.
    for (const doc of [
      'docs/store-release-checklist.md',
      'docs/PLAYSTORE_LAUNCH.md',
      'knowledge/delivery/play-production-access.md',
    ]) {
      assert.match(
        read(doc),
        /store-release:play-production-gate/,
        `${doc} does not reference the executable gate`,
      );
    }
  });

  it('given the staging-named SA question is answered > then the runbook records the production identity', () => {
    // #1857 listed the gogocash-staging submit identity as unanswered. GGC-255
    // bound EAS to the production Play SA. Leaving that only on Linear would
    // recreate the "answered in chat, missing from the receipt" drift.
    const runbook = read('knowledge/delivery/play-production-access.md');

    assert.match(
      runbook,
      /eas-play-submit@gogocash-7518f\.iam\.gserviceaccount\.com/,
    );
    assert.match(runbook, /OLD_VERSION_CODE/);
    assert.match(runbook, /does \*\*not\*\* open the production track/i);
  });

  it('given the gate script exists > then npm exposes it and the delivery suite runs its tests', () => {
    const pkg = JSON.parse(read('package.json'));

    assert.match(
      pkg.scripts['store-release:play-production-gate'],
      /check-play-production-access\.mjs/,
    );
    assert.match(
      pkg.scripts['test:delivery-scripts'],
      /check-play-production-access\.test\.mjs/,
    );
  });
});
