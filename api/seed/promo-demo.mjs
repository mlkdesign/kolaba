#!/usr/bin/env node
// The promo-recording account (FIX 177): one login with a full creator profile (Milka Lisa) and a full business
// profile (Aruna Villas), plus the people they work with — creators and brands with portfolios, jobs, applications,
// reviews, comments and English chats to scroll through. Built from the promo's own media (promo/source, promo/assets:
// the creator's photos and reels, the villa photos, the Pexels clips) — transcoded, uploaded to R2, rows in D1.
//
//   DEMO_PASSWORD=… node seed/promo-demo.mjs <out-dir>        → <out-dir>/promo-demo.sql, <out-dir>/files/…, uploads.tsv
//   then: wrangler r2 object put kolaba-media/<key> --file … (each line of uploads.tsv), wrangler d1 execute --file
//
// Re-running replaces everything it made (fixed ids: the old rows go first, R2 keys are overwritten). The partners have
// no password (nobody signs in as them) and every promo profile is private: kept out of other people's catalog and
// Reels, while the pages, chats and applications open normally. Dates are relative to the moment it runs.
import { execFileSync } from 'node:child_process';
import { pbkdf2Sync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const PROMO = resolve(here, '../../../promo');
const FF = join(PROMO, 'node_modules/@remotion/compositor-darwin-arm64');
const out = resolve(process.argv[2] ?? join(here, '.promo-demo'));
const password = process.env.DEMO_PASSWORD ?? (() => { throw new Error('DEMO_PASSWORD is required'); })();
const EMAIL = process.env.DEMO_EMAIL ?? 'demo@gmail.com';
mkdirSync(join(out, 'files'), { recursive: true });

const NOW = Date.now();
const MIN = 60_000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const lines = [];
const emit = (s) => lines.push(s);
const q = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const insert = (table, row) => emit(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(q).join(', ')});`);
let seed = 177;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const between = (a, b) => Math.round(a + rand() * (b - a));

// ─── Media: transcode once (cached in <out>/files), describe, list for upload ───
const env = { ...process.env, DYLD_LIBRARY_PATH: FF };
const ff = (args) => execFileSync(join(FF, 'ffmpeg'), ['-loglevel', 'error', '-y', ...args], { env });
const probe = (file) => {
  const text = execFileSync(join(FF, 'ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration',
    '-of', 'default=nw=1', file], { env }).toString();
  const get = (k) => Number(new RegExp(`${k}=([\\d.]+)`).exec(text)?.[1] ?? NaN);
  return { width: get('width'), height: get('height'), duration: get('duration') };
};
const uploads = [];
const mediaRows = [];
const src = (path) => join(PROMO, path);
const videoFile = (name) => existsSync(src(`source/creator-videos/${name}.mp4`)) ? src(`source/creator-videos/${name}.mp4`) : src(`source/pexels/${name}.mp4`);

/** A photo (resized JPEG) → media row; `from` is a file or {video, at} (a still from a clip). */
function photo(id, profileId, purpose, from, extra = {}) {
  const key = `u/${profileId}/${purpose}/${id}.jpg`;
  const file = join(out, 'files', key);
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) {
    if (typeof from === 'string') ff(['-i', from, '-vf', "scale='min(1440,iw)':-2", '-q:v', '3', file]);
    else ff(['-ss', String(from.at ?? 1.5), '-i', from.video, '-frames:v', '1', '-vf', "scale='min(1080,iw)':-2", '-q:v', '3', file]);
  }
  const { width, height } = probe(file);
  uploads.push([key, file, 'image/jpeg']);
  mediaRows.push({ id, owner_profile_id: profileId, kind: 'photo', purpose, provider: 'r2', storage_key: key, mime: 'image/jpeg',
    bytes: statSync(file).size, width, height, status: 'ready', is_public: 1, review_status: 'approved', created_at: NOW - 40 * DAY, ...extra });
  return id;
}

/** A video (720 px wide H.264, ≤ 29 s, fast start) and its poster → media rows. */
function video(id, profileId, purpose, name, extra = {}) {
  const key = `u/${profileId}/${purpose}/${id}.mp4`;
  const file = join(out, 'files', key);
  mkdirSync(dirname(file), { recursive: true });
  if (!existsSync(file)) {
    ff(['-i', videoFile(name), '-t', '29', '-map', '0:v:0', '-map', '0:a:0?', '-vf', 'scale=720:-2', '-r', '30', '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', file]);
  }
  const { width, height, duration } = probe(file);
  const posterId = photo(`${id}_p`, profileId, 'poster', { video: file, at: Math.min(1.2, duration / 3) }, { is_public: 1 });
  uploads.push([key, file, 'video/mp4']);
  mediaRows.push({ id, owner_profile_id: profileId, kind: 'video', purpose, provider: 'r2', storage_key: key, mime: 'video/mp4',
    bytes: statSync(file).size, width, height, duration: Math.round(duration * 100) / 100, poster_media_id: posterId, status: 'ready',
    is_public: 1, review_status: 'approved', created_at: NOW - 30 * DAY, ...extra });
  return id;
}

// ─── People ───
const USER = 'usr_promo_demo';
const MILKA = 'cr_promo_milka';
const ARUNA = 'bz_promo_aruna';
const flag = (cc) => String.fromCodePoint(...[...cc].map((ch) => 127397 + ch.charCodeAt(0)));

const creators = [
  // key, name, niche, city, country, cc, langs, bio, avatar file(s), videos, socials
  ['emma', 'Emma Collins', 'Travel & Lifestyle', 'Ubud', 'Indonesia', 'ID', ['en'],
    'Travel & lifestyle creator based in Bali. Hidden beaches, villa mornings and temple walks — honest, sunlit stories for hotels and travel brands.',
    ['assets/avatars/emma-collins.jpg', 'assets/avatars/emma-cover-alt.jpg'], ['pexels-18680923', 'pexels-38413547', 'pexels-38413585'], { instagram: 119000, tiktok: 169000, youtube: 83900 }],
  ['sofia', 'Sofia Martinez', 'Beauty & Skincare', 'Barcelona', 'Spain', 'ES', ['en', 'es'],
    'Beauty & lifestyle creator. Soft morning light, calm routines and aesthetic edits for skincare brands.',
    ['assets/avatars/sofia-martinez.jpg'], ['pexels-6584521', 'pexels-7597224', 'pexels-7597242'], { instagram: 86400, tiktok: 212000 }],
  ['daniel', 'Daniel Park', 'Tech & Gadgets', 'Seoul', 'South Korea', 'KR', ['en', 'ko'],
    'Clean product shots and punchy unboxings. Tech, gear and gadgets — delivered in 48 hours.',
    ['assets/avatars/daniel-park.jpg'], ['pexels-15728690', 'pexels-30730785', 'pexels-36460762'], { youtube: 54200, tiktok: 98000 }],
  ['olivia', 'Olivia Bennett', 'Fashion', 'London', 'United Kingdom', 'GB', ['en'],
    'Lifestyle and fashion reels. Street style, try-ons and capsule wardrobes for independent labels.',
    ['assets/avatars/olivia-bennett.jpg'], ['pexels-28513743', 'pexels-34213083', 'pexels-5901081', 'pexels-40233173'], { instagram: 143000, tiktok: 77000 }],
  ['alex', 'Alex Morgan', 'Food & Hospitality', 'Sydney', 'Australia', 'AU', ['en'],
    'Food and hospitality content: breakfasts, cocktails, kitchens and slow-living details.',
    ['assets/avatars/alex-morgan.jpg'], ['pexels-13736675', 'pexels-30981708', 'pexels-37313798', 'pexels-7008573'], { instagram: 61800 }],
  ['lena', 'Lena Hoffmann', 'Travel', 'Berlin', 'Germany', 'DE', ['en', 'de'],
    'Travel storyteller — cinematic vertical reels with natural voice-over.',
    ['assets/avatars/lena-hoffmann.jpg'], ['pexels-7845993', 'pexels-6868389', 'pexels-7482042'], { instagram: 95300, youtube: 41000 }],
  ['mia', 'Mia Chen', 'UGC', 'Singapore', 'Singapore', 'SG', ['en', 'zh'],
    'UGC creator with a home studio. Talking-head ads, demos and honest reviews that convert.',
    ['assets/avatars/mia-chen.jpg'], ['pexels-12691874', 'pexels-13929660', 'pexels-9384669'], { tiktok: 156000, instagram: 48700 }],
];
const brands = [
  ['sundown', 'Sundown Beach Club', 'Hospitality', 'Canggu', 'Indonesia', 'ID', 'Beach club on the Canggu coast. Sunsets, live DJs and an infinity pool by the ocean.', 'pexels-39841118', 'sundownbeachclub.example'],
  ['kaia', 'Kaia Skincare', 'Beauty', 'Sydney', 'Australia', 'AU', 'Clean, reef-safe skincare made in small batches. SPF, serums and after-sun care.', 'pexels-7597242', 'kaiaskincare.example'],
  ['nomad', 'Nomad Gear Co.', 'Travel Gear', 'Lisbon', 'Portugal', 'PT', 'Backpacks, action cams and travel tech built for people who never stay still.', 'pexels-36460762', 'nomadgear.example'],
  ['yoga', 'Ubud Yoga House', 'Wellness', 'Ubud', 'Indonesia', 'ID', 'Open-air yoga shala in the jungle. Retreats, sound healing and plant-based kitchen.', 'pexels-38393619', 'ubudyogahouse.example'],
  ['lagoon', 'Blue Lagoon Hotel', 'Hotel', 'Nusa Penida', 'Indonesia', 'ID', 'Cliffside boutique hotel above Crystal Bay. 18 suites, one view.', 'pexels-10432237', 'bluelagoonhotel.example'],
];
const pid = (key) => (key === 'milka' ? MILKA : key === 'aruna' ? ARUNA : creators.some((c) => c[0] === key) ? `cr_promo_${key}` : `bz_promo_${key}`);
const uid = (key) => (key === 'milka' || key === 'aruna' ? USER : `usr_promo_${key}`);
const partnerUsers = [...creators, ...brands].map((p) => uid(p[0]));
const allProfiles = [MILKA, ARUNA, ...creators.map((c) => pid(c[0])), ...brands.map((b) => pid(b[0]))];

// ─── Clean slate (cascades: profiles, media rows, contacts, reviews, notifications, likes, comments…) ───
emit('-- KOLABA promo-recording account (generated by api/seed/promo-demo.mjs — do not edit).');
emit('PRAGMA foreign_keys = ON;');
emit(`DELETE FROM conversations WHERE id LIKE 'cnv_promo_%';`);
emit(`DELETE FROM users WHERE id IN (${[USER, ...partnerUsers].map(q).join(', ')});`);

// ─── Accounts ───
const salt = randomBytes(16).toString('base64');
let material = Buffer.from(password.normalize('NFKC'));
for (let i = 0; i < 6; i++) material = pbkdf2Sync(material, Buffer.from(salt, 'base64'), 100_000, 32, 'sha256');
insert('users', { id: USER, email: EMAIL, password_hash: material.toString('base64'), password_salt: salt, password_scheme: 'pbkdf2-sha256:6x100000',
  email_verified_at: NOW - 120 * DAY, status: 'active', role: 'user', is_demo: 0, terms_accepted_at: NOW - 120 * DAY, terms_version: '2026-11-09',
  created_at: NOW - 120 * DAY, updated_at: NOW - 120 * DAY });
for (const id of partnerUsers) {
  insert('users', { id, email: `${id.replace('usr_promo_', 'promo-')}@demo.kolaba.test`, email_verified_at: NOW - 150 * DAY, status: 'active',
    role: 'user', is_demo: 0, terms_accepted_at: NOW - 150 * DAY, terms_version: '2026-11-09', created_at: NOW - 150 * DAY, updated_at: NOW - 150 * DAY });
}

const profileRows = [];
const profile = (key, type, name, bio, category, city, country, cc, langs, website, daysAgo) => {
  profileRows.push({ id: pid(key), owner_user_id: uid(key), type, display_name: name, username: pid(key), bio, category, country_code: cc, country, city,
    flag: flag(cc), languages: JSON.stringify(langs), website: website ? `https://${website}` : null, status: 'active', visibility: 'private',
    is_demo: 0, created_at: NOW - daysAgo * DAY, updated_at: NOW - daysAgo * DAY });
};
const settings = [];
const links = [];
const socials = [];
const subs = [];
const link = (key, kind, url) => links.push({ id: `lnk_promo_${key}_${kind}`, profile_id: pid(key), kind, url, position: links.filter((l) => l.profile_id === pid(key)).length });
const social = (key, platform, followers) => socials.push({ profile_id: pid(key), platform, handle: null, followers });
const pro = (key, plan) => subs.push({ id: `sub_promo_${key}`, profile_id: pid(key), plan, status: 'active', source: 'admin', started_at: NOW - 60 * DAY, expires_at: null });

// Milka Lisa — the creator (the promo's featured creator: her photos and reels).
profile('milka', 'creator', 'Milka Lisa',
  'UGC creator crafting authentic, high-converting content for modern brands. Travel & lifestyle stories from Bali and beyond — villas, temples and hidden beaches. Open to collaborations worldwide.',
  'Travel & Lifestyle', 'Bali', 'Indonesia', 'ID', ['en', 'ru'], null, 120);
pro('milka', 'creator_pro');
link('milka', 'instagram', 'https://instagram.com/milkalisa'); link('milka', 'tiktok', 'https://tiktok.com/@milkalisa');
link('milka', 'youtube', 'https://youtube.com/@milkalisa'); link('milka', 'email', 'mailto:hello@milkalisa.example');
social('milka', 'instagram', 248000); social('milka', 'tiktok', 1200000); social('milka', 'youtube', 125000); social('milka', 'pinterest', 10000);
// Aruna Villas — the business.
profile('aruna', 'business', 'Aruna Villas', 'Boutique luxury villas above the rice terraces of Ubud. Infinity pools, sunsets, slow mornings. We host creators every month — say hi!',
  'Hotel & Villas', 'Ubud', 'Indonesia', 'ID', ['en', 'id'], 'arunavillas.example', 110);
pro('aruna', 'business_pro');
link('aruna', 'website', 'https://arunavillas.example'); link('aruna', 'instagram', 'https://instagram.com/arunavillas');
link('aruna', 'whatsapp', 'https://wa.me/6281234567890'); link('aruna', 'email', 'mailto:stay@arunavillas.example');
social('aruna', 'instagram', 38400); social('aruna', 'tiktok', 12900);
creators.forEach(([key, name, niche, city, country, cc, langs, bio, , , soc], i) => {
  profile(key, 'creator', name, bio, niche, city, country, cc, langs, null, 200 - i * 7);
  if (i % 2 === 0) pro(key, 'creator_pro');
  link(key, 'instagram', `https://instagram.com/${name.toLowerCase().replace(/\s+/g, '')}`);
  Object.entries(soc).forEach(([p, n]) => social(key, p, n));
});
brands.forEach(([key, name, category, city, country, cc, bio, , website], i) => {
  profile(key, 'business', name, bio, category, city, country, cc, ['en'], website, 180 - i * 9);
  link(key, 'website', `https://${website}`);
  social(key, 'instagram', between(9000, 70000));
});
profileRows.forEach((p) => insert('profiles', p));
allProfiles.forEach((id) => insert('profile_settings', { profile_id: id }));
links.forEach((l) => insert('profile_links', l));
socials.forEach((s) => insert('profile_social_accounts', s));
subs.forEach((s) => insert('subscriptions', s));
const externalLinks = [
  ['milka', 'Media kit', 'https://milkalisa.example/media-kit'], ['milka', 'Rates & packages', 'https://milkalisa.example/rates'],
  ['aruna', 'Book a villa', 'https://arunavillas.example/book'], ['aruna', 'Creator programme', 'https://arunavillas.example/creators'],
];
externalLinks.forEach(([key, title, url], i) => insert('profile_external_links', { id: `xln_promo_${key}_${i}`, profile_id: pid(key), title, url, position: i }));

// ─── Media ───
const avatars = {};
['milka-04', 'milka-05', 'milka-01', 'milka-03', 'milka-02'].forEach((n, i) =>
  photo(`med_promo_milka_ph${i + 1}`, MILKA, 'avatar', src(`source/creator-photos/${n}.jpg`), { position: i, created_at: NOW - (100 - i) * DAY }));
avatars.milka = 'med_promo_milka_ph1';
avatars.aruna = photo('med_promo_aruna_logo', ARUNA, 'avatar', src('assets/avatars/business-villa.jpg'));
creators.forEach(([key, , , , , , , , files]) => files.forEach((f, i) => {
  const id = photo(`med_promo_${key}_ph${i + 1}`, pid(key), 'avatar', src(f), { position: i });
  if (!i) avatars[key] = id;
}));
brands.forEach(([key, , , , , , , clip]) => { avatars[key] = photo(`med_promo_${key}_logo`, pid(key), 'avatar', { video: videoFile(clip), at: 2 }); });

const milkaVideos = ['milka-reel-05', 'Stockholm', 'milka-reel-06', 'milka-reel-07', 'milka-reel-04', 'milka-reel-08', 'milka-reel-09', 'milka-reel-03',
  'pexels-34793943', 'pexels-10432237', 'milka-reel-01', 'pexels-38393619', 'pexels-11410024', 'milka-reel-02', 'pexels-39841118', 'pexels-8456094'];
const milkaTitles = {
  'milka-reel-05': 'Sunrise above the clouds', Stockholm: 'Stockholm in 30 seconds', 'milka-reel-06': 'White Temple, Chiang Rai',
  'milka-reel-07': 'Nusa Penida stairs', 'milka-reel-04': 'Low tide walk', 'milka-reel-08': 'Prague old town', 'milka-reel-09': 'Window seat in Amsterdam',
  'milka-reel-03': 'Infinity pool, Dubai', 'pexels-34793943': 'Floating breakfast', 'pexels-10432237': 'Lagoon villa tour', 'milka-reel-01': 'Night drive',
  'pexels-38393619': 'Gates of Heaven', 'pexels-11410024': 'Ocean hat', 'milka-reel-02': 'City lanes', 'pexels-39841118': 'Tanah Lot at dusk',
  'pexels-8456094': 'Beach cocktail hour',
};
const mediaOf = { milka: [] };
milkaVideos.forEach((name, i) => mediaOf.milka.push(video(`med_promo_milka_v${String(i + 1).padStart(2, '0')}`, MILKA, 'portfolio', name,
  { title: milkaTitles[name], position: i, likes_count: between(1200, 24800), views_count: between(18000, 260000), created_at: NOW - (3 + i * 4) * DAY })));
const intro = video('med_promo_milka_intro', MILKA, 'intro', 'milka-reel-05', { title: 'Hi, I\'m Milka', created_at: NOW - 90 * DAY });
creators.forEach(([key, , , , , , , , , vids]) => {
  mediaOf[key] = vids.map((name, i) => video(`med_promo_${key}_v${i + 1}`, pid(key), 'portfolio', name,
    { position: i, likes_count: between(150, 6400), views_count: between(2000, 64000), created_at: NOW - (6 + i * 5) * DAY }));
});
const jobPhotos = {
  j1: ['assets/job/villa-hero-attached.jpg', 'assets/job/v-37537163.jpg', 'assets/job/v-37537190.jpg', 'assets/job/v-37537178.jpg'].map((f, i) =>
    photo(`med_promo_aruna_j1_${i + 1}`, ARUNA, 'job', src(f))),
  j2: ['pexels-38413547', 'pexels-38413585', 'pexels-18680923'].map((v, i) => photo(`med_promo_aruna_j2_${i + 1}`, ARUNA, 'job', { video: videoFile(v), at: 2.5 })),
  j3: ['pexels-34793943', 'pexels-30981708'].map((v, i) => photo(`med_promo_aruna_j3_${i + 1}`, ARUNA, 'job', { video: videoFile(v), at: 2 })),
};
// The two videos Milka sends Sundown in chat (private files, as the app's own chat attachments).
const chatVideos = ['milka-reel-07', 'milka-reel-04'].map((n, i) => video(`med_promo_milka_chat${i + 1}`, MILKA, 'chat', n, { is_public: 0 }));
mediaRows.forEach((m) => insert('media', m));
Object.entries(avatars).forEach(([key, id]) => emit(`UPDATE profiles SET avatar_media_id = ${q(id)} WHERE id = ${q(pid(key))};`));
emit(`UPDATE profiles SET intro_video_media_id = ${q(intro)} WHERE id = ${q(MILKA)};`);

// Collections (PRO).
[['villas', 'Villas & Hotels', 'Stays, pools and slow mornings — filmed for the guests-to-be.', [0, 3, 8, 9, 2]],
 ['europe', 'Europe Stories', 'Old towns, windows and waterfronts.', [1, 5, 6, 13]],
 ['beach', 'Beach & Sunsets', 'Golden hour on the coast.', [4, 7, 12, 14, 15]]].forEach(([k, title, description, idx], i) => {
  const id = `col_promo_milka_${k}`;
  insert('collections', { id, owner_profile_id: MILKA, title, description, cover_media_id: mediaOf.milka[idx[0]], visibility: 'public',
    sort_order: i, created_at: NOW - (50 - i) * DAY, updated_at: NOW - (50 - i) * DAY });
  idx.forEach((m, j) => insert('collection_items', { collection_id: id, media_id: mediaOf.milka[m], position: j }));
});

// ─── Contacts ───
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const contact = (from, to, status, hoursAgo) => insert('contact_requests', { id: `crq_promo_${from}_${to}`, sender_profile_id: pid(from),
  recipient_profile_id: pid(to), pair_key: pairKey(pid(from), pid(to)), status, origin: 'request', created_at: NOW - (hoursAgo + 3) * HOUR,
  responded_at: status === 'accepted' ? NOW - hoursAgo * HOUR : null });
[['sundown', 'milka', 400], ['milka', 'kaia', 900], ['nomad', 'milka', 300], ['emma', 'milka', 1500], ['milka', 'lena', 700], ['yoga', 'milka', 1200],
 ['lagoon', 'milka', 1900], ['milka', 'olivia', 2100], ['alex', 'milka', 2600]].forEach(([a, b, h]) => contact(a, b, 'accepted', h));
[['aruna', 'emma', 200], ['sofia', 'aruna', 500], ['aruna', 'daniel', 650], ['lena', 'aruna', 800], ['olivia', 'aruna', 90], ['alex', 'aruna', 1000],
 ['aruna', 'sundown', 2000], ['yoga', 'aruna', 2400]].forEach(([a, b, h]) => contact(a, b, 'accepted', h));
contact('mia', 'milka', 'pending', 2); contact('daniel', 'milka', 'pending', 20); contact('milka', 'lagoon', 'removed', 4000);
contact('mia', 'aruna', 'pending', 5);

// ─── Jobs and applications ───
const job = (id, title, description, photos, extra) => {
  insert('jobs', { id, owner_profile_id: ARUNA, title, description, category: 'Travel & Hospitality', tags: JSON.stringify(['villa', 'travel', 'ugc']),
    location: 'Ubud, Indonesia', country_code: 'ID', city: 'Ubud', flag: flag('ID'), is_worldwide: 0, languages: JSON.stringify(['en']),
    compensation_type: 'not_selected', budget_min: null, budget_max: null, currency: null, deliverables: JSON.stringify([{ kind: 'reel', count: 3 }]),
    deadline: NOW + 30 * DAY, status: 'published', published_at: extra.published, closed_at: null, views_count: extra.views, is_demo: 0,
    places: JSON.stringify([]), created_at: extra.published - HOUR, updated_at: extra.published });
  photos.forEach((m, i) => insert('job_media', { job_id: id, media_id: m, position: i }));
};
job('job_promo_aruna_1', 'UGC Creator for Bali Villa', 'Looking for a travel creator to showcase our luxury villa in Bali.\n\n' +
  'What we need:\n• 3 vertical reels (15–30 s): villa tour, golden-hour pool, slow breakfast\n• 10 edited photos\n• Raw footage for our own ads\n\n' +
  'We cover a 3-night stay for two, airport transfers and meals. Paid fee on top — tell us your rate.', jobPhotos.j1, { published: NOW - 26 * HOUR, views: 1284 });
job('job_promo_aruna_2', 'Sunset pool reels — 3 vertical videos', 'Three short reels of our infinity pool at sunset for Instagram and TikTok. ' +
  'One evening shoot, drone welcome. Stay for one night included.', jobPhotos.j2, { published: NOW - 6 * DAY, views: 642 });
job('job_promo_aruna_3', 'Breakfast in the villa — food & lifestyle content', 'Floating breakfast, coffee rituals and slow mornings. ' +
  'We are looking for a food & lifestyle creator for a morning shoot.', jobPhotos.j3, { published: NOW - 12 * DAY, views: 418 });
const applications = [
  ['emma', 1, 40, "I live in Bali and shoot villa tours every week — golden-hour walkthroughs and pool reels. I can come any day next week, here are three recent villa reels.", true],
  ['sofia', 1, 95, 'Beauty & lifestyle creator. Soft morning light and calm, aesthetic edits are my style. I would love to film a slow-morning routine at the villa.', false],
  ['daniel', 1, 180, 'Short, punchy edits with clean product-style shots of the interiors. Delivery in 48 hours.', false],
  ['olivia', 1, 300, "Hi! I shoot lifestyle and fashion reels and I'm in Bali all of next month. Happy to style a few looks around the pool.", false],
  ['alex', 1, 420, 'Food and hospitality content: breakfasts, cocktails, slow-living details. Your floating breakfast would look amazing on camera.', false],
  ['lena', 1, 600, 'Travel storyteller — cinematic vertical reels with natural voice-over. I can also deliver a 60-second YouTube Short.', true],
  ['mia', 1, 700, 'UGC creator with 150K on TikTok. Talking-head villa review + room tour, delivered in 3 days.', false],
  ['lena', 2, 30, 'Sunsets are my favourite light. I have a drone licence for Indonesia.', false],
  ['olivia', 2, 140, 'I can do the sunset shoot on the 14th or 15th — two looks, one reel each plus a bonus.', false],
  ['alex', 3, 60, 'Breakfast is my thing! Coffee pour, fruit plates and the floating tray from above.', true],
  ['mia', 3, 220, 'Would love to film this — morning routine format with voice-over.', false],
];
applications.forEach(([key, j, minutesAgo, message, shortlisted]) => {
  const id = `app_promo_${key}_${j}`;
  insert('applications', { id, job_id: `job_promo_aruna_${j}`, creator_profile_id: pid(key), message, status: 'submitted',
    shortlisted_at: shortlisted ? NOW - (minutesAgo - 10) * MIN : null, created_at: NOW - minutesAgo * MIN, updated_at: NOW - minutesAgo * MIN, withdrawn_at: null });
  if (['emma', 'lena', 'alex'].includes(key)) mediaOf[key].forEach((m, i) => insert('application_media', { application_id: id, media_id: m, position: i }));
});

// ─── Reviews ───
const review = (author, recipient, daysAgo, score, comment) => insert('reviews', { id: `rev_promo_${author}_${recipient}`, author_profile_id: pid(author),
  author_user_id: uid(author), recipient_profile_id: pid(recipient), quality: score, speed: score, contact: 5, comment, request_id: null, invite_id: null,
  status: 'published', created_at: NOW - daysAgo * DAY });
review('sundown', 'milka', 6, 5, 'Beautiful work. Creative and professional — our sunset reel got 400K views in a week.');
review('kaia', 'milka', 21, 5, 'Natural, honest content that our customers loved. Delivered early with extra hooks.');
review('nomad', 'milka', 35, 5, 'Great field footage of our backpack on Nusa Penida. Easy to work with from brief to delivery.');
review('yoga', 'milka', 48, 5, 'Captured the calm of our shala perfectly. Guests still mention the reel when they book.');
review('lagoon', 'milka', 70, 4, 'Stunning cliff shots and a smooth process. One small revision, then perfect.');
review('emma', 'aruna', 9, 5, 'The most beautiful villa I have filmed this year. Clear brief and a lovely team.');
review('sofia', 'aruna', 30, 5, 'Warm welcome, great light everywhere and fast payment.');
review('daniel', 'aruna', 44, 5, 'Professional hosts — the brief, the schedule and the feedback were spot on.');
review('lena', 'aruna', 62, 5, 'Sunset from the pool deck is unreal. Would come back any time.');
review('alex', 'aruna', 80, 4, 'Delicious breakfast shoot, friendly staff. Morning light could be a bit earlier.');

// ─── Likes and comments on Milka's videos ───
const commenters = ['emma', 'lena', 'sofia', 'sundown', 'olivia', 'yoga', 'alex', 'mia'];
mediaOf.milka.slice(0, 8).forEach((m, i) => commenters.slice(0, 4 + (i % 4)).forEach((k, j) =>
  insert('likes', { media_id: m, profile_id: pid(k), created_at: NOW - (i * 9 + j) * HOUR })));
mediaOf.emma.forEach((m, i) => insert('likes', { media_id: m, profile_id: MILKA, created_at: NOW - (i + 2) * DAY }));
const comments = [
  [0, 'emma', 'This sunrise is unreal 😍 where is this?', 30, [['milka', 'Mount Batur at 5 am — worth every step!', 28]]],
  [0, 'sundown', 'Love the colours. Can we feature this on our page?', 20, [['milka', 'Of course! Sending you the file now.', 19]]],
  [0, 'lena', 'The pacing on this one 👌', 9, []],
  [1, 'olivia', 'Stockholm looks like a movie set!', 50, [['milka', 'It really does in autumn 🍂', 48]]],
  [1, 'alex', 'Saving this for my next trip.', 26, []],
  [2, 'sofia', 'That red dress against the white temple 🔥', 70, []],
  [3, 'yoga', 'Nusa Penida never gets old.', 40, [['milka', 'Those stairs though 😅', 39]]],
];
comments.forEach(([v, author, body, hoursAgo, replies], i) => {
  const id = `cmt_promo_${i}`;
  insert('media_comments', { id, media_id: mediaOf.milka[v], author_profile_id: pid(author), parent_id: null, reply_to_profile_id: null, body,
    status: 'visible', likes_count: between(1, 40), replies_count: replies.length, created_at: NOW - hoursAgo * HOUR, updated_at: NOW - hoursAgo * HOUR });
  replies.forEach(([r, text, h], j) => insert('media_comments', { id: `${id}_r${j}`, media_id: mediaOf.milka[v], author_profile_id: pid(r), parent_id: id,
    reply_to_profile_id: pid(author), body: text, status: 'visible', likes_count: between(0, 12), replies_count: 0, created_at: NOW - h * HOUR, updated_at: NOW - h * HOUR }));
});
emit(`UPDATE media SET comments_count = (SELECT COUNT(*) FROM media_comments c WHERE c.media_id = media.id AND c.status = 'visible') WHERE id LIKE 'med_promo_milka_v%';`);

// ─── Chats (English) ───
// Each line: [sender key, text, minutes ago, attachments?]. `unreadFor`: the promo profile hasn't read the last messages.
const chat = (a, b, messages, { unreadFor = null } = {}) => {
  const id = `cnv_promo_${a}_${b}`;
  const start = NOW - (messages[0][2] + 5) * MIN;
  insert('conversations', { id, kind: 'direct', pair_key: pairKey(pid(a), pid(b)), related_job_id: '', created_at: start, created_by_profile_id: pid(messages[0][0]) });
  [a, b].forEach((k) => insert('conversation_participants', { conversation_id: id, profile_id: pid(k), joined_at: start, muted: 0 }));
  let firstUnread = null;
  messages.forEach(([from, body, minutesAgo, attachments], i) => {
    const mid = `msg_promo_${a}_${b}_${String(i).padStart(2, '0')}`;
    insert('messages', { id: mid, conversation_id: id, sender_profile_id: pid(from), kind: attachments ? 'media' : 'text', body, created_at: NOW - minutesAgo * MIN });
    (attachments ?? []).forEach((m, j) => insert('message_attachments', { message_id: mid, media_id: m, position: j }));
    if (unreadFor && from !== unreadFor && firstUnread === null && i >= messages.length - 2) firstUnread = NOW - minutesAgo * MIN;
  });
  const last = messages[messages.length - 1];
  const lastId = `msg_promo_${a}_${b}_${String(messages.length - 1).padStart(2, '0')}`;
  emit(`UPDATE conversations SET last_message_id = ${q(lastId)}, last_message_at = ${NOW - last[2] * MIN} WHERE id = ${q(id)};`);
  [a, b].forEach((k) => {
    const unread = k === unreadFor && firstUnread !== null;
    insert('conversation_read_state', { conversation_id: id, profile_id: pid(k), last_read_at: unread ? firstUnread - 1 : NOW - last[2] * MIN + 1 });
  });
};
// Milka Lisa (creator)
chat('sundown', 'milka', [
  ['sundown', 'Hi Lisa! We loved your Nusa Penida reel. Are you available for a sunset campaign at Sundown?', 2 * 1440 + 300],
  ['milka', "Hi! Absolutely, I'd love to. What do you have in mind?", 2 * 1440 + 280],
  ['sundown', 'Two vertical reels: golden hour at the infinity pool and the DJ set after dark. Plus a few stories.', 2 * 1440 + 270],
  ['milka', 'Sounds amazing. I can come on Friday — sunset is around 6:10 pm, so I would start at 5.', 2 * 1440 + 250],
  ['sundown', 'Perfect. We will reserve the front daybed for you and a guest.', 2 * 1440 + 240],
  ['milka', 'Thank you! I will bring my drone too if that is ok.', 2 * 1440 + 200],
  ['sundown', 'Drone is fine before 7 pm 👍', 2 * 1440 + 190],
  ['milka', 'Here are the videos!', 1440 + 120, chatVideos],
  ['milka', 'First one is the pool at golden hour, second is the beach walk. Let me know if you want a different hook.', 1440 + 118],
  ['sundown', 'Wow, these are stunning 😍 The team is obsessed.', 95],
  ['sundown', 'Can we post the first one tomorrow and tag you?', 94],
], { unreadFor: 'milka' });
chat('milka', 'kaia', [
  ['milka', 'Hi Kaia team! I tried your reef-safe SPF on my last trip and loved it. Would you be open to a UGC collab?', 9 * 1440],
  ['kaia', 'Hi Lisa! Yes — we were actually about to reach out. We are launching an after-sun gel next month.', 9 * 1440 - 60],
  ['milka', 'Perfect timing. I can film a beach-to-evening routine: SPF in the morning, after-sun at sunset.', 9 * 1440 - 90],
  ['kaia', 'Love that. Could you do 3 reels and 5 photos? We will ship the products to Bali this week.', 8 * 1440],
  ['milka', 'Deal! My address is in Canggu, I will DM it to your email.', 8 * 1440 - 20],
  ['kaia', 'Package is on its way 📦 Tracking: arrives Thursday.', 5 * 1440],
  ['milka', 'Got it today, thank you! The packaging is gorgeous.', 3 * 1440],
]);
chat('nomad', 'milka', [
  ['nomad', 'Hey Lisa, Nomad Gear here. Our new 28L travel backpack drops in December — interested in a field test?', 400],
  ['nomad', 'We can send the pack and an action cam. You keep both 🙂', 398],
], { unreadFor: 'milka' });
chat('emma', 'milka', [
  ['emma', 'Hey! Are you going to the creators meetup in Canggu on Saturday?', 3 * 1440 + 100],
  ['milka', 'Yes! See you there 🙌', 3 * 1440 + 90],
  ['emma', 'Amazing. Also — Aruna Villas is looking for creators, have you seen the job?', 3 * 1440 + 80],
  ['milka', 'Haha, I know them well. Their sunset deck is magic.', 3 * 1440 + 60],
  ['emma', 'Want to share a car to the meetup? I can pick you up at 5.', 1440 + 30],
  ['milka', 'Perfect, thank you! ☀️', 1440 + 10],
]);
chat('milka', 'lena', [
  ['milka', 'Lena, your Berlin reel with the voice-over is so good. What mic do you use?', 6 * 1440],
  ['lena', 'Thank you! Just a small clip-on mic and my phone. Happy to show you my settings.', 6 * 1440 - 40],
  ['milka', 'That would be great. Coffee when you are in Bali?', 6 * 1440 - 60],
  ['lena', "I land on the 12th — it's a date ☕️", 5 * 1440],
]);
chat('yoga', 'milka', [
  ['yoga', 'Thank you again for the beautiful reel, Lisa. Our December retreat is fully booked!', 12 * 1440],
  ['milka', 'That makes me so happy! Let me know when you plan the next one.', 12 * 1440 - 30],
]);
// Aruna Villas (business)
chat('aruna', 'emma', [
  ['aruna', 'Hi Emma! Thanks for applying to our villa campaign — your pool reels are exactly the vibe we want.', 35],
  ['emma', "Thank you so much! I'd love to work with you.", 33],
  ['aruna', 'Could you come for a 3-night stay next week? We cover the villa, transfers and meals.', 31],
  ['emma', 'Next week works. Wednesday to Saturday?', 30],
  ['aruna', 'Perfect. Golden hour by the pool is around 5:30 pm — that would be the hero reel.', 28],
  ['emma', 'Got it. I will also do a slow-morning breakfast reel and a room tour.', 26],
  ['aruna', "Let's make it happen! Sending you the booking confirmation now.", 24],
  ['emma', 'Received ✨ See you on Wednesday!', 12],
]);
chat('sofia', 'aruna', [
  ['sofia', 'Hello Aruna Villas! I applied to your UGC job — happy to answer any questions.', 4 * 1440],
  ['aruna', 'Hi Sofia, thank you! Do you have availability in January?', 4 * 1440 - 120],
  ['sofia', 'Yes, the second half of January is open for me.', 4 * 1440 - 150],
  ['aruna', 'Great — we will get back to you after the December shoot.', 3 * 1440],
  ['sofia', 'Sounds good, thank you! 🌿', 3 * 1440 - 20],
]);
chat('aruna', 'daniel', [
  ['aruna', 'Hi Daniel, we love your clean interior shots. Could you film our new villa wing in January?', 7 * 1440],
  ['daniel', 'Hi! Sure — I can deliver 5 short clips and a 60-second walkthrough.', 7 * 1440 - 80],
  ['aruna', 'Perfect. We will send the brief next week.', 6 * 1440],
]);
chat('olivia', 'aruna', [
  ['olivia', "Hi! I'm in Bali next month and would love to shoot the sunset pool job 🌅", 80],
  ['olivia', 'I can bring two looks and do the shoot on the 14th or 15th.', 78],
], { unreadFor: 'aruna' });
chat('lena', 'aruna', [
  ['lena', 'Hi Aruna team! Thanks for having me last summer, the reel just hit 1M views 🎉', 10 * 1440],
  ['aruna', 'Congratulations Lena! Our bookings from Germany doubled after it.', 10 * 1440 - 60],
  ['lena', 'Amazing! I applied for the sunset job too 😊', 30],
], { unreadFor: 'aruna' });
chat('alex', 'aruna', [
  ['alex', 'Morning! Is the floating breakfast available for every guest or only in the pool villas?', 2 * 1440],
  ['aruna', 'Every villa has its own pool, so every guest can order it 🙂', 2 * 1440 - 30],
  ['alex', 'Perfect, I will plan the shoot around it.', 2 * 1440 - 45],
]);

// ─── Notifications ───
const note = (id, to, type, actor, minutesAgo, payload, read = false) => insert('notifications', { id: `ntf_promo_${id}`, recipient_user_id: uid(to), recipient_profile_id: pid(to), scope: 'profile', type,
  actor_profile_id: actor ? pid(actor) : null, payload: JSON.stringify(payload), created_at: NOW - minutesAgo * MIN, read_at: read ? NOW - (minutesAgo - 5) * MIN : null });
note('milka_crq_mia', 'milka', 'contact_request', 'mia', 120, { requestId: 'crq_promo_mia_milka' });
note('milka_crq_daniel', 'milka', 'contact_request', 'daniel', 1200, { requestId: 'crq_promo_daniel_milka' });
note('milka_like_emma', 'milka', 'liked_video', 'emma', 60, { mediaId: mediaOf.milka[0] });
note('milka_like_olivia', 'milka', 'liked_video', 'olivia', 300, { mediaId: mediaOf.milka[1] });
note('milka_rev_sundown', 'milka', 'new_review', 'sundown', 6 * 1440, { reviewId: 'rev_promo_sundown_milka' }, true);
note('milka_reply_emma', 'milka', 'comment_reply', 'emma', 1800, { mediaId: mediaOf.milka[0], commentId: 'cmt_promo_0' }, true);
note('milka_acc_lena', 'milka', 'contact_accepted', 'lena', 700 * 60, { requestId: 'crq_promo_milka_lena' }, true);
applications.filter(([, j]) => j === 1).forEach(([key, , minutesAgo]) => note(`aruna_app_${key}`, 'aruna', 'application_received', key, minutesAgo,
  { jobId: 'job_promo_aruna_1', applicationId: `app_promo_${key}_1`, jobTitle: 'UGC Creator for Bali Villa' }, minutesAgo > 200));
note('aruna_crq_mia', 'aruna', 'contact_request', 'mia', 300, { requestId: 'crq_promo_mia_aruna' });
note('aruna_rev_emma', 'aruna', 'new_review', 'emma', 9 * 1440, { reviewId: 'rev_promo_emma_aruna' }, true);

writeFileSync(join(out, 'promo-demo.sql'), `${lines.join('\n')}\n`);
writeFileSync(join(out, 'uploads.tsv'), `${[...new Map(uploads.map((u) => [u[0], u])).values()].map((u) => u.join('\t')).join('\n')}\n`);
const bytes = uploads.reduce((n, u) => n + statSync(u[1]).size, 0);
console.log(`promo-demo.sql: ${lines.length} statements, ${mediaRows.length} media (${uploads.length} files, ${(bytes / 1048576).toFixed(1)} MB) → ${out}`);
