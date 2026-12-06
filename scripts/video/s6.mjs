// 6. Close (~14 s): back to the books page.
import { BOOKS, warm } from './common.mjs';
export default async cam => {
  await warm(cam.page, BOOKS);
  cam.record(true);
  await cam.hold(13.5);
};
