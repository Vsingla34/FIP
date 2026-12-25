// Order + duration rules for the home page slider, shared by the home page
// and the admin "Hero Slides" tab.

// The two slides built into the code. Their order/duration are saved in
// site_settings under BUILTIN_KEY; image slides use the `slides` table.
export const BUILTIN_KEY = 'hero_builtin_slides';

const DEFAULTS = {
    exec: { order: 1, duration: 8 },
    hero: { order: 2, duration: 5 },
};

export const MIN_SECONDS = 3;
export const MAX_SECONDS = 60;

export const toSeconds = (value, fallback = 5) => {
    const n = Math.round(Number(value));
    return n > 0 ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, n)) : fallback;
};

export const toOrder = (value, fallback) => {
    const n = Math.round(Number(value));
    return n > 0 ? n : fallback;
};

export const readBuiltins = (saved) => {
    const read = (key) => ({
        order: toOrder(saved?.[key]?.order, DEFAULTS[key].order),
        duration: toSeconds(saved?.[key]?.duration, DEFAULTS[key].duration),
    });
    return { exec: read('exec'), hero: read('hero') };
};

// Lowest order first. On a tie: Executive Committee, main hero, then images.
const RANK = { exec: 0, hero: 1, image: 2 };
export const sortSlides = (list) =>
    [...list].sort((a, b) => (a.order - b.order) || (RANK[a.type] - RANK[b.type]));