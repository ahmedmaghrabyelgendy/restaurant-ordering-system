// Seeds the menu the first time the server runs (or via `npm run seed`).
// Safe to run twice: it does nothing when categories already exist.
// Prices are integer cents: 1 EGP = 100 piasters.
const db = require('./db');

const U = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=800&q=80`;

const CATEGORIES = [
  { id: 1, name: 'المشويات', sort_order: 1 },
  { id: 2, name: 'الأطباق الرئيسية', sort_order: 2 },
  { id: 3, name: 'المقبلات والسلطات', sort_order: 3 },
  { id: 4, name: 'الحلويات والمشروبات', sort_order: 4 },
];

const ITEMS = [
  { category_id: 1, name: 'كفتة مشوية', description: 'كفتة بلدي على الفحم مع عيش بلدي وسلطة طحينة', price_cents: 12000, image_url: U('photo-1555939594-58d7cb561ad1') },
  { category_id: 1, name: 'فراخ مشوية', description: 'فرخة كاملة متبلة على الفحم مع أرز وبطاطس', price_cents: 14000, image_url: U('photo-1562967914-608f82629710') },
  { category_id: 1, name: 'شيش طاووق', description: 'مكعبات فراخ متبلة مشوية مع ثومية وعيش صاج', price_cents: 13000, image_url: U('photo-1544025162-d76694265947') },
  { category_id: 2, name: 'كشري', description: 'كشري مصري أصلي: عدس وأرز ومكرونة وبصل مقرمش ودقة', price_cents: 4500, image_url: U('photo-1585032226651-759b368d7246') },
  { category_id: 2, name: 'ملوخية بالفراخ', description: 'ملوخية خضراء مع فراخ بلدي وأرز أبيض وعيش', price_cents: 9500, image_url: U('photo-1547592180-85f173990554') },
  { category_id: 2, name: 'طاجن بامية باللحمة', description: 'طاجن بامية باللحمة الضاني في الفرن مع أرز', price_cents: 11000, image_url: U('photo-1565557623262-b51c2513a641') },
  { category_id: 3, name: 'بطاطس محمرة', description: 'بطاطس مقرمشة مع كاتشب ومايونيز', price_cents: 3500, image_url: U('photo-1573080496219-bb080dd4f877') },
  { category_id: 3, name: 'سلطة بلدي', description: 'طماطم وخيار وبصل وبقدونس مع ليمون وزيت زيتون', price_cents: 2500, image_url: U('photo-1512621776951-a57141f2eefd') },
  { category_id: 3, name: 'شوربة عدس', description: 'شوربة عدس أصفر مع عيش محمص وليمون', price_cents: 3000, image_url: U('photo-1547592166-23ac45744acd') },
  { category_id: 4, name: 'أم علي', description: 'أم علي بالمكسرات والحليب، تُقدم ساخنة', price_cents: 4000, image_url: U('photo-1488477181946-6428a0291777') },
  { category_id: 4, name: 'كنافة', description: 'كنافة بالقشطة والعسل، قطعة كبيرة', price_cents: 5500, image_url: U('photo-1551024506-0bccd828d307') },
  { category_id: 4, name: 'شاي نعناع', description: 'شاي مصري بالنعناع الطازج', price_cents: 1500, image_url: U('photo-1544787219-7f47ccb76574') },
];

function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM categories').get().n;
  if (count > 0) {
    console.log('Menu already seeded, skipping.');
    return;
  }
  const insCat = db.prepare('INSERT INTO categories (id, name, sort_order) VALUES (?, ?, ?)');
  const insItem = db.prepare(
    'INSERT INTO menu_items (category_id, name, description, price_cents, image_url) VALUES (?, ?, ?, ?, ?)'
  );
  const { transaction } = require('./db');
  transaction(() => {
    for (const c of CATEGORIES) insCat.run(c.id, c.name, c.sort_order);
    for (const it of ITEMS) insItem.run(it.category_id, it.name, it.description, it.price_cents, it.image_url);
  });
  console.log(`Seeded ${CATEGORIES.length} categories, ${ITEMS.length} items.`);
}

if (require.main === module) seed();

module.exports = { seed };
