/**
 * Runs before the page draws (root layout, `beforeInteractive`), so the first
 * paint already has the saved light or dark choice and no flash. With nothing
 * saved, the computer's setting decides. `ThemeContext` takes over after load
 * and reads the same choice through `readSavedTheme`.
 *
 * The storage read is in a try/catch (#5705, S5): with site data blocked,
 * reading `localStorage` throws, and a throw here is uncaught and leaves the
 * page with no theme at all. It then falls back to the computer's setting.
 */
export const THEME_INIT_SCRIPT = `(function(){var r=document.documentElement;var t=null;try{t=localStorage.getItem('theme');}catch(e){}var d=t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme:dark)').matches);if(d){r.classList.add('dark');r.style.colorScheme='dark';}else{r.classList.remove('dark');r.style.colorScheme='light';}})();`;
