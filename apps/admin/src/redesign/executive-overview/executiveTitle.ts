/**
 * The Executive overview's name (page 10, #4274): its header and the browser
 * tab. The menu keeps its own line in `frame/frameNav.ts`, and a test pins
 * that it reads the same. A module of its own with no imports, so the
 * route's server `generateMetadata` reads it without loading the page's
 * client code.
 */
export const EXECUTIVE_OVERVIEW_TITLE = "Executive overview";
