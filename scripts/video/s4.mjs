// 4. Trust (~45 s): agent card, preflight.eth records, the guard's over-cap refusal in the logs.
import { PAGES, warm, scrollTo } from './common.mjs';
const TX = 'https://eth-sepolia.blockscout.com/tx/0x81e6f719c1ae5b3afe1c6938837ef366cb151fcc034ede56c8dd9e4b5cc9d631';
export default async cam => {
  const p = cam.page;
  await warm(p, 'https://sepolia.app.ens.domains/preflight.eth', 5000);
  await warm(p, TX);
  await warm(p, PAGES + '/agent-card.html', 500);
  cam.record(true);
  await cam.hold(4);
  await scrollTo(cam, '#registrations', 2, 80);
  await cam.hold(8);
  await cam.goto('https://sepolia.app.ens.domains/preflight.eth', 3);
  await scrollTo(cam, 'text=Agents', 2, 160);
  await cam.hold(8);
  await cam.goto(TX, 6);
  await cam.click('text="Logs"', 2);
  await scrollTo(cam, 'text="329"', 2, 40);
  await cam.hold(6);
  await scrollTo(cam, 'text="331"', 2, 40);
  await cam.hold(6);
};
