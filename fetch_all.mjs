import fs from 'fs';

const KEYWORDS = [
  'UNIQUE',
  'COUNTER',
  'BLOCK',
  'DOUBLE_ATTACK',
  'ASSAULT',
  'AIR_ATTACK',
  'QUICK_ATTACK',
  'ONSLAUGHT',
];

const allRaw = [];
let page = 1;
let totalPages = 1;

console.log('Fetching all Marvel Hero Rush cards...');
while (page <= totalPages) {
  const res = await fetch(
    `https://server.marvelherorush.com/marvel/card/list?page=${page}&page_size=100&language=en`
  );
  const data = await res.json();
  totalPages = data.page_count || Math.ceil((data.total || 857) / 100);
  if (Array.isArray(data.list)) allRaw.push(...data.list);
  console.log(`Fetched page ${page}/${totalPages} (${allRaw.length} cards)`);
  page++;
}

const mapped = allRaw.map((c) => {
  const cardNo = c.card_no || c.id;
  const setCode = (c.product_series || cardNo.split('-')[0] || 'BP01').toUpperCase();
  const isRush = String(c.card_type || '').toLowerCase() !== 'character';
  const rawRange = String(c.attack_range ?? '').trim();
  const range =
    !isRush && rawRange && rawRange !== '0'
      ? rawRange.startsWith('R')
        ? rawRange
        : `R${rawRange}`
      : undefined;

  const effectText = c.effect || '';
  const upperEffect = effectText.toUpperCase().replace(/\s+/g, '_');
  const keywords = KEYWORDS.filter(
    (kw) => upperEffect.includes(kw) || upperEffect.includes(kw.replace('_', ' '))
  );

  // Use 640px WebP variant for crisp, fast mobile loading
  const imageUrl =
    c.image?.variants?.medium?.url ||
    c.image?.variants?.large?.url ||
    c.image?.url ||
    '';

  const rarity = c.rarity || 'C';
  const uniqueId = `${cardNo}-${rarity}-${String(c.id).slice(-4)}`;
  const characterName = (c.name || '').replace(/「.*?」/, '').trim() || cardNo;

  return {
    id: uniqueId,
    baseId: cardNo,
    name: c.name || cardNo,
    characterName,
    setCode,
    cardType: isRush ? 'RushPoint' : 'Character',
    color: c.attribute || 'Red',
    rarity,
    level: isRush ? undefined : Number(c.level || 1),
    power: isRush ? undefined : Number(c.power || 0),
    range,
    feature: c.feature || '',
    environment: c.environment || '',
    keywords,
    effectText,
    imageUrl,
  };
});

fs.writeFileSync('cards.json', JSON.stringify(mapped, null, 2));
console.log(`\nDONE! Saved ${mapped.length} cards to cards.json`);
