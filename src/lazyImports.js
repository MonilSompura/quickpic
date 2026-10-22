/**
 * Import factories for the lazily loaded overlays. Module-level constants so
 * `LazyOverlay`'s memo stays stable, and in one module so the shell's idle
 * prefetch and the render sites call the same factory.
 */
export const importAuthModal = () => import('./components/AuthModal');
export const importSurpriseOverlay = () => import('./components/SurpriseOverlay');
export const importProfileMenuPanel = () => import('./components/ProfileMenuPanel');
