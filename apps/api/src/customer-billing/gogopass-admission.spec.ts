import {
  createGoGoPassAdmissionOptions,
  resolveGoGoPassAdmission,
  type GoGoPassAdmissionFacts,
  type GoGoPassAdmissionOptions,
} from './gogopass-admission';

const pilot: GoGoPassAdmissionOptions = {
  publicAdmissionEnabled: false,
  salesOpen: null,
};
const publicOpen: GoGoPassAdmissionOptions = {
  publicAdmissionEnabled: true,
  salesOpen: true,
};

const openFacts: GoGoPassAdmissionFacts = {
  hasManualMembership: false,
  inSalesMarket: true,
  pilotEligible: true,
  pilotSeatAvailable: true,
  purchasePending: false,
  purchaseScheduleOpen: true,
  questCompatible: true,
  tierActive: true,
};

describe('createGoGoPassAdmissionOptions', () => {
  it('given no flags > then pilot mode with the sales switch unset', () => {
    expect(createGoGoPassAdmissionOptions({})).toEqual({
      publicAdmissionEnabled: false,
      salesOpen: null,
    });
  });

  it.each(['1', ' true ', 'YES'])(
    'given GOGOPASS_PUBLIC_ADMISSION_ENABLED=%p > then public admission is on',
    (raw) => {
      expect(
        createGoGoPassAdmissionOptions({
          GOGOPASS_PUBLIC_ADMISSION_ENABLED: raw,
        }).publicAdmissionEnabled,
      ).toBe(true);
    },
  );

  it.each(['0', 'false', 'on', 'enabled', 'undefined', ''])(
    'given GOGOPASS_PUBLIC_ADMISSION_ENABLED=%p > then it fails closed to pilot mode',
    (raw) => {
      expect(
        createGoGoPassAdmissionOptions({
          GOGOPASS_PUBLIC_ADMISSION_ENABLED: raw,
        }).publicAdmissionEnabled,
      ).toBe(false);
    },
  );

  it.each([
    ['1', true],
    ['TRUE', true],
    [' yes ', true],
    ['0', false],
    ['false', false],
    [' No ', false],
    ['', null],
    ['   ', null],
    ['undefined', null],
    ['null', null],
  ] as const)(
    'given GOGOPASS_SALES_OPEN=%p > then salesOpen is %p',
    (raw, expected) => {
      expect(
        createGoGoPassAdmissionOptions({ GOGOPASS_SALES_OPEN: raw }).salesOpen,
      ).toBe(expected);
    },
  );

  it.each(['open', 'ture', '2'])(
    'given an unrecognised GOGOPASS_SALES_OPEN=%p > then the kill switch fails closed',
    (raw) => {
      expect(
        createGoGoPassAdmissionOptions({ GOGOPASS_SALES_OPEN: raw }).salesOpen,
      ).toBe(false);
    },
  );
});

describe('resolveGoGoPassAdmission', () => {
  describe('pilot mode (public admission off)', () => {
    it('given every pilot gate open > then admitted', () => {
      expect(resolveGoGoPassAdmission(pilot, openFacts)).toEqual({
        enrollmentOpen: true,
      });
    });

    it.each([
      [{ pilotEligible: false }, 'pilot_not_invited'],
      [{ hasManualMembership: true }, 'manual_membership_conflict'],
      [{ tierActive: false }, 'tier_unavailable'],
      [{ purchaseScheduleOpen: false }, 'purchase_not_open'],
      [{ questCompatible: false }, 'quest_incompatible'],
      [{ pilotSeatAvailable: false }, 'pilot_capacity_reached'],
    ] as const)('given %p > then %p closes enrollment', (override, reason) => {
      expect(
        resolveGoGoPassAdmission(pilot, { ...openFacts, ...override }),
      ).toEqual({ admissionReason: reason, enrollmentOpen: false });
    });

    it('keeps the pre-A2 precedence: invited, manual, tier, schedule, quest, capacity', () => {
      expect(
        resolveGoGoPassAdmission(pilot, {
          ...openFacts,
          pilotSeatAvailable: false,
          purchaseScheduleOpen: false,
          questCompatible: false,
        }).admissionReason,
      ).toBe('purchase_not_open');
      expect(
        resolveGoGoPassAdmission(pilot, {
          ...openFacts,
          hasManualMembership: true,
          pilotEligible: false,
        }).admissionReason,
      ).toBe('pilot_not_invited');
    });

    it('given a purchase still reconciling > then pending wins but enrollment stays open for that attempt', () => {
      expect(
        resolveGoGoPassAdmission(pilot, {
          ...openFacts,
          pilotEligible: false,
          purchasePending: true,
        }),
      ).toEqual({
        admissionReason: 'purchase_reconciliation_pending',
        enrollmentOpen: false,
      });
      expect(
        resolveGoGoPassAdmission(pilot, {
          ...openFacts,
          purchasePending: true,
        }),
      ).toEqual({
        admissionReason: 'purchase_reconciliation_pending',
        enrollmentOpen: true,
      });
    });

    it('ignores public-only facts so pilot mode is unchanged', () => {
      expect(
        resolveGoGoPassAdmission(pilot, { ...openFacts, inSalesMarket: false }),
      ).toEqual({ enrollmentOpen: true });
    });

    it('given GOGOPASS_SALES_OPEN explicitly false > then the kill switch closes pilot sales too', () => {
      expect(
        resolveGoGoPassAdmission(
          { ...pilot, salesOpen: false },
          { ...openFacts, purchaseScheduleOpen: false },
        ),
      ).toEqual({ admissionReason: 'sales_closed', enrollmentOpen: false });
    });

    it('given GOGOPASS_SALES_OPEN explicitly true > then pilot gates still apply', () => {
      expect(
        resolveGoGoPassAdmission(
          { ...pilot, salesOpen: true },
          { ...openFacts, pilotEligible: false },
        ),
      ).toEqual({
        admissionReason: 'pilot_not_invited',
        enrollmentOpen: false,
      });
    });
  });

  describe('public admission', () => {
    it('given sales open in Thailand > then admitted without an invite, a seat or Quest compatibility', () => {
      expect(
        resolveGoGoPassAdmission(publicOpen, {
          ...openFacts,
          pilotEligible: false,
          pilotSeatAvailable: false,
          questCompatible: false,
        }),
      ).toEqual({ enrollmentOpen: true });
    });

    it.each([null, false] as const)(
      'given GOGOPASS_SALES_OPEN=%p > then sales are closed (fail closed)',
      (salesOpen) => {
        expect(
          resolveGoGoPassAdmission(
            { publicAdmissionEnabled: true, salesOpen },
            openFacts,
          ),
        ).toEqual({ admissionReason: 'sales_closed', enrollmentOpen: false });
      },
    );

    it.each([
      [{ inSalesMarket: false }, 'not_in_region'],
      [{ hasManualMembership: true }, 'manual_membership_conflict'],
      [{ tierActive: false }, 'tier_unavailable'],
      [{ purchaseScheduleOpen: false }, 'purchase_not_open'],
    ] as const)('given %p > then %p', (override, reason) => {
      expect(
        resolveGoGoPassAdmission(publicOpen, { ...openFacts, ...override }),
      ).toEqual({ admissionReason: reason, enrollmentOpen: false });
    });

    it('orders region before manual, tier, sales and schedule', () => {
      expect(
        resolveGoGoPassAdmission(
          { publicAdmissionEnabled: true, salesOpen: false },
          {
            ...openFacts,
            hasManualMembership: true,
            inSalesMarket: false,
            purchaseScheduleOpen: false,
            tierActive: false,
          },
        ).admissionReason,
      ).toBe('not_in_region');
      expect(
        resolveGoGoPassAdmission(
          { publicAdmissionEnabled: true, salesOpen: false },
          { ...openFacts, purchaseScheduleOpen: false },
        ).admissionReason,
      ).toBe('sales_closed');
    });

    it('given a purchase still reconciling > then pending is reported and enrollment is otherwise open', () => {
      expect(
        resolveGoGoPassAdmission(publicOpen, {
          ...openFacts,
          purchasePending: true,
        }),
      ).toEqual({
        admissionReason: 'purchase_reconciliation_pending',
        enrollmentOpen: true,
      });
    });
  });
});
