import { readFileSync } from 'fs';
import { join } from 'path';
import { AppModule } from '../../app.module';
import { ShutdownModule } from './shutdown.module';

// Pins the production wiring that the shutdown behaviour depends on (#4193).
// The checks match the statements on their own lines, so a comment that repeats
// a name cannot keep them green.
describe('shutdown wiring (#4193)', () => {
  it('imports ShutdownModule into AppModule', () => {
    const imports: unknown[] = Reflect.getMetadata('imports', AppModule);

    expect(imports).toContain(ShutdownModule);
  });

  it('boots the HTTP app with the draining adapter and return503OnClosing', () => {
    const main = readFileSync(join(__dirname, '../../main.ts'), 'utf8');

    expect(main).toMatch(
      /^\s*const adapter = new DrainingExpressAdapter\(\);$/m,
    );
    expect(main).toMatch(
      /^\s*const app = await NestFactory\.create<NestExpressApplication>\(\s*AppModule,\s*adapter,/m,
    );
    expect(main).toMatch(/^\s*return503OnClosing: true,$/m);
    expect(main).toMatch(
      /^\s*adapter\.waitForHandlers = \(\) => app\.get\(GracefulDrainService\)\.drain\(\);$/m,
    );
  });
});
