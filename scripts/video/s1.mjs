// 1. The problem (~20 s): the books page, top.
import { BOOKS, warm } from './common.mjs';
export default async cam => {
  await warm(cam.page, BOOKS);
  cam.record(true);
  await cam.hold(10);
  await cam.hold(10);
};
