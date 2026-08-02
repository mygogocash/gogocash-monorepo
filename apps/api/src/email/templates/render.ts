import type { ReactElement } from 'react';
import { render } from '@react-email/render';

/**
 * Render a react-email component tree to email-safe HTML (table-based, inline
 * styles). react-email ships a CJS build that resolves under this app's node16
 * resolution, so a static import is safe here (see the Phase-0 verification in
 * the ts7-toolchain-constraint note). `render` is async in react-email v2.
 */
export function renderEmailHtml(element: ReactElement): Promise<string> {
  return render(element, { pretty: false });
}
