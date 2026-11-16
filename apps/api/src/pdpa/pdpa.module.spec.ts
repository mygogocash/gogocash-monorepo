import { MODULE_METADATA } from '@nestjs/common/constants';

import { PDPA_CONSENT_PORT_PROVIDER } from './pdpa-consent.mongo.adapter';
import { PDPA_EXPORT_PORT_PROVIDER } from './pdpa-export.mongo.adapter';
import { PdpaModule } from './pdpa.module';

/**
 * #6399 Part 3. Nest builds PdpaConsentService and PdpaExportService only
 * when the module provides their ports. Dropping a provider fails this test.
 */
describe('PdpaModule ports (#6399 Part 3)', () => {
  it('provides the consent port and the export port', () => {
    const providers =
      (Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PdpaModule) as
        unknown[] | undefined) ?? [];
    expect(providers).toContain(PDPA_CONSENT_PORT_PROVIDER);
    expect(providers).toContain(PDPA_EXPORT_PORT_PROVIDER);
  });
});
