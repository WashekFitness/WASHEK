// WASHEK brand logos
// App Icon is used everywhere across the app (header, dashboard/home, nav, footer, modals, public pages).
// Primary Logo (with wordmark) is used on the Login page.
export const BRAND_LOGO_FALLBACK_URL = '/washek-fitness-logo.jpg';

export const BRAND_LOGO_SRC = '/assets/aistudio/App_icon_1x_6875ce23.png';

export const PRIMARY_LOGO_SRC = '/assets/aistudio/Primary_logo_1x_d35e8385.png';

export function handleBrandLogoError(e) {
  const img = e?.currentTarget;
  if (!img) return;
  if (img.dataset.fallbackApplied === 'true') return;
  img.dataset.fallbackApplied = 'true';
  img.src = BRAND_LOGO_FALLBACK_URL;
}

export function handlePrimaryLogoError(e) {
  const img = e?.currentTarget;
  if (!img) return;
  if (img.dataset.fallbackApplied === 'true') return;
  img.dataset.fallbackApplied = 'true';
  img.src = BRAND_LOGO_SRC;
}
