import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('https://www.marvelherorush.com/en/cards', { waitUntil: 'networkidle' });
await page.waitForTimeout(2000);

const cardImgs = await page.locator('img').evaluateAll((els) =>
  els.map((e) => ({ alt: e.alt, src: e.src })).filter((x) => x.src && !x.src.includes('data:image'))
);

console.log(JSON.stringify(cardImgs.slice(0, 10), null, 2));
await browser.close();
