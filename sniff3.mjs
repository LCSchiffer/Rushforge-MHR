import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage();

page.on('request', (req) => {
  if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch') {
    console.log('API:', req.method(), req.url(), req.postData() || '');
  }
});

await page.goto('https://www.marvelherorush.com/en/cards', { waitUntil: 'networkidle' });

// Print the first 2 card image URLs on the page
const imgs = await page.locator('img').evaluateAll((els) =>
  els.map((e) => e.src).filter((s) => s && !s.includes('logo') && !s.includes('icon')).slice(0, 3)
);
console.log('IMAGES:', imgs);

// Click the "Next" pagination button
await page.locator('.btn-next, .el-pagination__next, button:has-text("2")').first().click().catch(() => {});
await page.waitForTimeout(3000);

await browser.close();
