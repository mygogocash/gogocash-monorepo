/**
 * Test-harness stub: expo-haptics pulls expo-modules-core, which Node cannot
 * load. Production fires selectionAsync on bottom-nav presses (fire-and-forget,
 * native only); tests only need the call to exist and resolve.
 */
export async function selectionAsync(): Promise<void> {}
export async function impactAsync(): Promise<void> {}
export async function notificationAsync(): Promise<void> {}
export default { selectionAsync, impactAsync, notificationAsync };
