import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { escapeMarkup } from './share-escape';

/**
 * The family every share image is drawn in. Anuphan is the customer app's own
 * Thai + Latin face, bundled under `apps/api/assets/fonts` (SIL OFL 1.1).
 */
export const SHARE_FONT_FAMILY = 'Anuphan';

/**
 * Same folder from `src/share` (Jest, scripts) and from `dist/share` (the
 * compiled API): both sit two levels below `apps/api`.
 */
const FONT_DIR = path.resolve(__dirname, '../../assets/fonts');
const REQUIRED_FONT = path.join(FONT_DIR, 'Anuphan-Regular.ttf');

let configured: boolean | undefined;

/**
 * Point fontconfig at the bundled fonts, once per process.
 *
 * sharp renders SVG through librsvg, which finds fonts through fontconfig. The
 * API's runtime image is `node:alpine` with no fonts and no fontconfig file, so
 * left alone every glyph comes out as an empty box. This writes a fontconfig
 * file that lists ONLY the bundled folder and points `FONTCONFIG_FILE` at it,
 * so production and a developer's Mac draw the same pixels.
 * `PANGOCAIRO_BACKEND=fontconfig` makes macOS use fontconfig too instead of
 * CoreText; Linux already does.
 *
 * Fontconfig reads its configuration once, at the first text render in the
 * process. ShareOgImageRenderer calls this from its constructor, at boot,
 * before any request can render. Nothing else in the API draws text: its other
 * sharp work decodes raster uploads.
 *
 * Returns false, and changes nothing, when the fonts are missing (an image
 * built without `apps/api/assets/fonts`). Images still render; their words
 * will not.
 */
export function ensureShareFonts(): boolean {
  if (configured !== undefined) return configured;
  if (!existsSync(REQUIRED_FONT)) {
    configured = false;
    return configured;
  }

  const root = path.join(tmpdir(), 'gogocash-share-fonts');
  mkdirSync(path.join(root, 'cache'), { recursive: true });
  const file = path.join(root, 'fonts.conf');
  const xml = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    '<fontconfig>',
    `  <dir>${escapeMarkup(FONT_DIR)}</dir>`,
    `  <cachedir>${escapeMarkup(path.join(root, 'cache'))}</cachedir>`,
    '</fontconfig>',
    '',
  ].join('\n');
  // Write-then-rename: Jest workers and API replicas on one host share this
  // path, and a reader must never see a half-written file.
  const staging = `${file}.${process.pid}`;
  writeFileSync(staging, xml);
  renameSync(staging, file);

  process.env.FONTCONFIG_FILE = file;
  process.env.PANGOCAIRO_BACKEND = 'fontconfig';
  configured = true;
  return configured;
}
