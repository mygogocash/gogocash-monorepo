import { readFileSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../../app.module';
import { ShutdownModule } from './shutdown.module';

// Pins the production wiring that the shutdown behaviour depends on (#4193).
describe('shutdown wiring (#4193)', () => {
  it('imports ShutdownModule into AppModule', () => {
    const imports: unknown[] = Reflect.getMetadata('imports', AppModule);

    expect(imports).toContain(ShutdownModule);
  });

  it('boots the HTTP app with the draining adapter and return503OnClosing', () => {
    const main = readFileSync(join(__dirname, '../../main.ts'), 'utf8');

    expect(main).toContain('return503OnClosing: true');
    expect(main).toContain('new DrainingExpressAdapter()');
    expect(main).toContain('waitForHandlers');
  });
});
