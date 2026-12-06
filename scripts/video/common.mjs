// Shared helpers for the demo video's shot lists (run by the explainer skill's capture.mjs).
export const BOOKS = 'https://preflight.panmoni.com/books';
export const PAGES = 'file://' + (process.env.PREFLIGHT_VIDEO_PAGES || '');
// Dismiss cookie and analytics banners before recording; consent sticks for the rest of the scene.
export async function dismiss(page) {
  for (const name of ['REJECT', 'No thanks', 'Reject All', 'Reject all']) {
    const b = page.getByRole('button', { name, exact: true });
    if (await b.count()) { await b.first().click().catch(() => {}); await page.waitForTimeout(600); }
  }
}
export async function warm(page, url, wait = 3500) {
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(wait);
  await dismiss(page);
}
// Scroll so the element matching `selector` sits `pad` px below the top, over `seconds`.
export async function scrollTo(cam, selector, seconds = 1.5, pad = 120) {
  const dy = await cam.page.locator(selector).first().evaluate((e, pad) => e.getBoundingClientRect().top - pad, pad);
  if (Math.abs(dy) > 4) await cam.scroll(dy, seconds);
}
