import { expect, type Locator } from "@playwright/test";

export async function expectVerticallyAligned(left: Locator, right: Locator) {
  await expect
    .poll(async () => {
      const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
      if (!a || !b) return Infinity;
      return Math.abs(a.y + a.height / 2 - b.y - b.height / 2);
    })
    .toBeLessThanOrEqual(1);
}

export async function expectNextRow(above: Locator, below: Locator) {
  await expect
    .poll(async () => {
      const [first, second] = await Promise.all([above.boundingBox(), below.boundingBox()]);
      return first && second ? second.y - first.y - first.height : -1;
    })
    .toBeGreaterThanOrEqual(7.5);
}
