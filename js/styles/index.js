// The slideshow styles. To add one, write a module that exports an object like
// these (see CLAUDE.md, "Adding a style") and list it here.
import { drift } from './drift.js';
import { magazine } from './magazine.js';

export const STYLES = [drift, magazine];
export const styleById = id => STYLES.find(s => s.id === id) || STYLES[0];
