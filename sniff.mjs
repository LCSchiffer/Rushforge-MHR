import { chromium } from 'playwright';
import fs from 'fs';

const browser = await chromium.launch();
const page = await browser.newPage();
const captured = [];

page.on('response', async (res) => {
  const url = res.url();
  const type = res.headers()['content-type'] || '';
  if (type.includes('application/json')) {
    try {
      const json = await res.json();
      captured.push({ url, sample: JSON.stringify(json).slice(0, 600) });
      console.log('FOUND API:', url);
    } catch {}
  }
});

await page.goto('https://www.marvelherorush.com/en/cards', { waitUntil: 'networkidle' });
fs.writeFileSync('api_log.json', JSON.stringify(captured, null, 2));
await browser.close();
console.log('Done! Open api_log.json');
