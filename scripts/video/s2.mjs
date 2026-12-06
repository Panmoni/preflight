// 2. Try a check, live (~45 s): a real Standard check of testnet USDC, then its payment on HashScan.
import { BOOKS, warm, scrollTo } from './common.mjs';
export default async cam => {
  const p = cam.page;
  await warm(p, 'https://hashscan.io/testnet/topic/0.0.11750054'); // accept HashScan's banner off-camera
  await warm(p, BOOKS);
  await p.evaluate(() => window.scrollTo(0, 120));
  cam.record(true);
  await cam.hold(2);
  await p.selectOption('#try-kind', 'token');
  for (const ch of '0.0.429274') { await p.type('#try-subject', ch); await cam.hold(0.12); }
  await cam.hold(1.5);
  await p.selectOption('#try-tier', 'standard');
  await cam.hold(3);
  await cam.click('#try-go', 1);
  for (let i = 0; i < 40; i++) {
    if (await p.locator('#try-out a', { hasText: 'payment on HashScan' }).count()) break;
    await cam.hold(1);
  }
  await cam.hold(4);
  await scrollTo(cam, '#try-out', 1.5, 60);
  await cam.hold(9);
  await scrollTo(cam, 'text=Evidence', 1.5, 200);
  await cam.hold(7);
  const href = await p.locator('#try-out a', { hasText: 'payment on HashScan' }).first().getAttribute('href');
  await cam.goto(href, 3);
  await scrollTo(cam, 'text=Token Transfers', 1.5, 300);
  await cam.hold(6);
};
