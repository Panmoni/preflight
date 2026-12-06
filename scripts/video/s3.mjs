// 3. The books (~57 s): the four numbers, the check just run, builder revenue, the ledger, the HCS topic.
import { BOOKS, PAGES, warm, scrollTo } from './common.mjs';
export default async cam => {
  const p = cam.page;
  await warm(p, 'https://hashscan.io/testnet/topic/0.0.11750054');
  await warm(p, BOOKS);
  await scrollTo(cam, 'h2:text("Testnet")', 0.1, 40);
  cam.record(true);
  await cam.hold(6);
  await scrollTo(cam, 'text=Recent checks', 1.5, 60);
  await cam.hold(4);
  await scrollTo(cam, 'text=Builder-controlled revenue', 1.5, 300);
  await cam.hold(21); // George's take of this line runs ~23 s
  await cam.goto(PAGES + '/ledger.html', 6);
  await cam.scroll(350, 3);
  await cam.hold(3);
  await cam.goto('https://hashscan.io/testnet/topic/0.0.11750054', 1.5);
  await cam.click('text=Messages', 7);
};
