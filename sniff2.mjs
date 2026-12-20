import { chromium } from 'playwright';
import fs from 'fs';

const browser = await chromium.launch();
const page = await browser.newPage();
const captured = [];

page.on('response', async (res) => {
  const url = res.url();
  if (url.includes('_nuxt') || url.match(/\.(png|jpg|webp|css|js|svg|woff)/)) return;
  try {
    const text = await res.text();
    if (text.includes('Iron Man') || text.includes('BP01') || text.includes('card')) {
      captured.push({
        method: res.request().method(),
        url,
        postData: res.request().postData() || null,
        sample: text.slice(0, 700),
      });
    }
  } catch {}
});

await page.goto('https://www.marvelherorush.com/en/cards', { waitUntil: 'networkidle' });

// Click Page 2 to trigger the live card API
await page.locator('li.number:has-text("2"), button:has-text("2"), a:has-text("2")').first().click();
await page.waitForTimeout(3000);

fs.writeFileSync('api_log2.json', JSON.stringify(captured, null, 2));
await browser.close();
console.log('Caught', captured.length, 'requests!');
