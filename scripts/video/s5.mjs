// 5. Integrate (~21 s): the npm package (from the registry: npmjs.com blocks headless browsers), then the snippet.
import { PAGES, warm } from './common.mjs';
export default async cam => {
  await warm(cam.page, PAGES + '/npm.html', 500);
  cam.record(true);
  await cam.hold(10);
  await cam.goto(PAGES + '/snippet.html', 10.5);
};
