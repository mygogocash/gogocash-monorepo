import { getModelToken } from '@nestjs/mongoose';
import { BotFxOutageService } from './bot-fx-outage.service';
import { FallbackFxRefusalAlertService } from './fallback-fx-refusal-alert.service';
import { FxModule } from './fx.module';
import { FxSourceHealth } from './schemas/fx-source-health.schema';

describe('FxModule (#3097)', () => {
  it('provides the BOT outage alert and registers the model it writes, so the API and worker boot', () => {
    const providers: unknown[] =
      Reflect.getMetadata('providers', FxModule) ?? [];
    const imports: { providers?: { provide?: unknown }[] }[] =
      Reflect.getMetadata('imports', FxModule) ?? [];
    const modelTokens = imports
      .flatMap((entry) => entry.providers ?? [])
      .map((provider) => provider.provide);

    expect(providers).toContain(BotFxOutageService);
    // #5869 review R7: the sustained fallback refusal alert, same model.
    expect(providers).toContain(FallbackFxRefusalAlertService);
    expect(modelTokens).toContain(getModelToken(FxSourceHealth.name));
  });
});
