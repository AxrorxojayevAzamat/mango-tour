# Deploy: Cloudflare Pages

Bu hujjat saytni ishga tushirish va keyin qo‘llab-quvvatlash uchun kerak bo‘ladigan hamma narsani
bir joyda jamlaydi: Cloudflare Pages sozlamalari, env o‘zgaruvchilari, Telegram/Turnstile/KV,
o‘z domeningizni ulash, ishga tushirishdan oldingi checklist va muammolarni hal qilish.

Hozirgi manzil: **https://mango-tour.pages.dev** · Repo: `main` branch.

## 1. Qanday ishlaydi

```
GitHub (main) ──push──▶ Cloudflare Pages build ──▶ statik fayllar (CDN) + Pages Function /api/lead
                         npm run build                dist/mango-tour/browser   functions/api/lead.ts
```

- **Sayt** — build paytida prerender qilingan statik HTML (`/uz`, `/en`, `/ru`), JS, CSS, rasmlar.
  Server yo‘q, hammasi Cloudflare CDN'dan beriladi.
- **`/api/lead`** — ariza formasini qabul qiladigan Pages Function. U Turnstile'ni tekshiradi,
  rate-limit uchun KV'dan foydalanadi va arizani Telegram botga yuboradi.
- **To‘lov sahifasi** `/<til>/pay/<kod>` — 1.1-bo‘lim.
- `main` ga har push → **production** deploy. Boshqa branch'lar → **preview** deploy
  (`<branch>.mango-tour.pages.dev`), production'ga ta’sir qilmaydi.

### 1.1. To‘lov sahifasi statik build bilan qanday ishlaydi

Hisoblar ish vaqtida (Telegram `/invoice`, `invoice:create`) yaratiladi, shuning uchun
`/uz/pay/<kod>` sahifasini build paytida prerender qilib bo‘lmaydi:

1. `src/app/app.routes.server.ts` — `:lang/pay/:code` marshruti `RenderMode.Client`: Angular build
   uning uchun HTML yaratmaydi, faqat client-side shell (`index.csr.html`) chiqaradi.
2. `scripts/postbuild.mjs` shell'ni `pay-shell.html` ga aylantiradi va unga
   `<meta name="robots" content="noindex, nofollow">` qo‘shadi (`index.csr.html` o‘chiriladi).
3. `public/_redirects` — `/uz/pay/:code /pay-shell 200` (shuningdek `/en`, `/ru`). Status **200**
   — bu *rewrite*: brauzer manzili `/uz/pay/ABCD2345` bo‘lib qoladi, Pages esa shell'ni beradi.
4. Brauzerda Angular ishga tushadi, kodni oladi va `GET /api/orders/<kod>` dan faqat kod, tavsif,
   summa va holatni o‘qiydi (mijoz ismi chiqmaydi). «Payme orqali to‘lash» →
   `POST /api/orders/<kod>/checkout/payme` — checkout havolasini **server** D1'dagi summadan
   quradi; brauzer faqat tilni yuboradi. Payme'dan qaytish manzili:
   `{SITE_URL}/<til>/pay/<kod>`; qaytgach sahifa holatni 2 daqiqagacha har 3 soniyada tekshiradi.
5. Indekslanmaydi: shell'dagi meta, sahifa o‘zi qo‘yadigan `robots` meta, `_headers` dagi
   `X-Robots-Tag: noindex, nofollow`; `sitemap.xml` ga kirmaydi.

Rate-limit (mavjud KV `LEAD_RATE_LIMIT`): `GET` da faqat **topilmagan** kodlar sanaladi (10
daqiqada IP'ga 30 ta — kod taxmin qilishni to‘xtatadi; haqiqiy hisobni kuzatish KV yozuvi
sarflamaydi), checkout — 10 daqiqada IP'ga 10 ta.

## 2. Pages loyihasi sozlamalari

**Workers & Pages → mango-tour → Settings → Build** (loyiha yaratilganda kiritilgan):

| Sozlama | Qiymat |
|---|---|
| Production branch | `main` |
| Framework preset | **None** |
| Build command | `npm run build` |
| Build output directory | `dist/mango-tour/browser` |
| Root directory | *(bo‘sh)* |

`npm run build` o‘zi ketma-ket bajaradi: `env` (ochiq config) → `images` (WebP o‘lchamlar) →
`ng build` (prerender) → `postbuild` (toza URL'lar, `sitemap.xml`, `robots.txt`).

`functions/` papkasi avtomatik Pages Function sifatida deploy qilinadi. Repoda `wrangler.toml`
**ataylab yo‘q**: u bo‘lsa, panel'dagi o‘zgaruvchilar va binding'larni o‘zgartirib bo‘lmay qoladi.

## 3. O‘zgaruvchilar, secret'lar va KV

**Workers & Pages → mango-tour → Settings → Variables and Secrets**. Production va Preview
uchun alohida kiritiladi (Preview'ga test kalitlari va test chat qo‘yish tavsiya etiladi).

| Nomi | Turi | Qayerda ishlatiladi | Qiymat |
|---|---|---|---|
| `NODE_VERSION` | Text | build | `22.23.4` (allaqachon qo‘shilgan; `.node-version` fayli ham bor) |
| `TURNSTILE_SITE_KEY` | Text | build → brauzer | Turnstile **Site Key** (ochiq kalit, bu normal) |
| `SITE_URL` | Text | build → canonical, hreflang, OG, sitemap | o‘z domeningiz ulanguncha **qo‘ymang** (standart: `https://mango-tour.pages.dev`) |
| `CLICK_ENABLED` | Text | build → to‘lov sahifasi | «Click orqali to‘lash» tugmasi. Click integratsiyasi tayyor bo‘lguncha **qo‘ymang** (standart `false`); faqat `true`/`false` |
| `TELEGRAM_BOT_TOKEN` | **Secret** | faqat `/api/lead` | BotFather bergan token |
| `TELEGRAM_CHAT_ID` | Text | faqat `/api/lead` | arizalar keladigan chat ID (`-100…`) |
| `TURNSTILE_SECRET_KEY` | **Secret** | faqat `/api/lead` | Turnstile **Secret Key** |

**KV binding** — **Settings → Bindings → Add → KV namespace**: Variable name `LEAD_RATE_LIMIT`,
namespace `mango-tour-rate-limit` (pastda 4.3-bo‘lim).

> ⚠️ O‘zgaruvchi qo‘shilgan yoki o‘zgartirilgandan keyin **qayta deploy** qiling:
> **Deployments → oxirgi production deploy → ⋯ → Retry deployment**. `TURNSTILE_SITE_KEY` va
> `SITE_URL` build paytida saytga yoziladi, secret'lar esa yangi deploy'dan boshlab amal qiladi.

To‘lov (Payme) o‘zgaruvchilari va D1 binding — `docs/PAYME-TESTING.md`, 2-bo‘lim; menejerlar
boti (`TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_BOT_USERNAME`, `INVOICE_*`) — `docs/TELEGRAM-BOT.md`, 2.2.

Hech qachon `TELEGRAM_BOT_TOKEN` yoki `TURNSTILE_SECRET_KEY` ni kodga, `.env.example` ga yoki chatga
yozmang. Token oshkor bo‘lsa — BotFather'da `/revoke` qiling va yangisini kiriting.

## 4. Ariza formasini ulash

### 4.1. Telegram bot va chat ID

1. Telegram'da **@BotFather** → `/newbot` → nom va username → BotFather **token** beradi.
2. Arizalar keladigan joy:
   - **Guruh** (tavsiya — butun jamoa ko‘radi): guruh yarating, botni qo‘shing, guruhga
     `/start@sizning_botingiz` deb yozing.
   - **Kanal**: botni kanalga **administrator** qilib qo‘shing.
   - **Shaxsiy chat**: botga `/start` yozing.
3. Chat ID: brauzerda `https://api.telegram.org/bot<TOKEN>/getUpdates` ni oching va javobdan
   `"chat":{"id": …}` ni toping. Guruh/kanal ID si odatda `-100` bilan boshlanadi.
   Bot webhook'i o‘rnatilgan bo‘lsa, `getUpdates` ishlamaydi — `docs/TELEGRAM-BOT.md`, 2.3.
4. Shu bot shu guruhda menejerlarga hisob yaratish buyruqlarini ham beradi (`/invoice` …):
   sozlash — `docs/TELEGRAM-BOT.md`.

### 4.2. Cloudflare Turnstile

1. Cloudflare dashboard → **Turnstile → Add widget**.
2. Name: `mango-tour`. **Hostnames:** `mango-tour.pages.dev` (domen ulanganda uni ham qo‘shasiz).
3. Widget mode: **Managed** → Create → **Site Key** va **Secret Key** ni nusxalang.

### 4.3. KV namespace

1. **Storage & Databases → KV → Create** → nom: `mango-tour-rate-limit`.
2. Pages loyihasida binding qo‘shing (3-bo‘lim). KV ulanmasa ham forma ishlaydi, faqat rate-limit
   o‘chiq bo‘ladi va Function loglarida ogohlantirish chiqadi.

### 4.4. Sinab ko‘rish

Kalitlar kiritilib, qayta deploy qilingach:

1. Saytda formani to‘ldirib yuboring → «Rahmat! Arizangiz qabul qilindi» chiqishi kerak.
2. Telegram chatga xabar keladi: ism, telefon, email, yo‘nalish, izoh, sayt tili, Toshkent vaqti.
3. Kelmasa — 9-bo‘limdagi jadvalga qarang.

## 5. O‘z domeningizni ulash (masalan `mango-tour.uz`)

Cloudflare Pages asosiy domenni (`mango-tour.uz`, ya’ni `www` siz) faqat domen DNS'i **Cloudflare'da**
bo‘lsa ulay oladi. Shuning uchun tavsiya etilgan yo‘l — domenni Cloudflare'ga o‘tkazish (bepul).

### 5.1. Domenni Cloudflare'ga qo‘shish

1. Cloudflare dashboard → **Add a domain** → `mango-tour.uz` → **Free** reja.
2. Cloudflare mavjud DNS yozuvlarini skanerlaydi — tekshirib chiqing (ayniqsa pochta uchun `MX`
   yozuvlari saqlanib qolganiga ishonch hosil qiling).
3. Cloudflare ikkita **nameserver** beradi (masalan `xxx.ns.cloudflare.com`). Domen ro‘yxatdan
   o‘tgan joyda (`.uz` registratori panelida) nameserver'larni shularga almashtiring.
4. Bir necha soatdan 24 soatgacha kuting — Cloudflare'da domen holati **Active** bo‘ladi.

### 5.2. Domenni Pages loyihasiga ulash

1. **Workers & Pages → mango-tour → Custom domains → Set up a custom domain**.
2. `mango-tour.uz` ni kiriting → Cloudflare DNS yozuvini o‘zi yaratadi → holat **Active** bo‘lguncha
   kuting (SSL sertifikat avtomatik beriladi).
3. Xuddi shunday `www.mango-tour.uz` ni ham qo‘shing.
4. `www` → asosiy domenga yo‘naltirish: **Rules → Redirect Rules → Create rule**:
   - *When:* Hostname equals `www.mango-tour.uz`
   - *Then:* Dynamic redirect → `concat("https://mango-tour.uz", http.request.uri.path)`,
     status **301**, «Preserve query string» yoqilgan.

> DNS'ni Cloudflare'ga o‘tkazishning iloji bo‘lmasa, faqat **subdomen** (masalan
> `www.mango-tour.uz`) ulanadi: tashqi DNS'da `www` uchun `CNAME → mango-tour.pages.dev` yozuvi
> qo‘shib, so‘ng 5.2-qadamni bajaring. Asosiy domen (`mango-tour.uz`) bu holda Pages'ga ulanmaydi.

### 5.3. Domen almashtirilganda (majburiy)

Domen Pages'ga ulanib, holati **Active** bo‘lgach (5.2), sayt, to‘lov va bot yangi manzilga
quyidagi tartibda o‘tkaziladi. Tartib muhim: eski `mango-tour.pages.dev` manzili ishlashda davom
etadi, shuning uchun har bir xizmat yangi manzilga o‘tkazilgunga qadar hech narsa to‘xtamaydi.

1. **`SITE_URL`** = `https://mango-tour.uz` (Settings → Variables and Secrets, Production, Text).
   Undan quyidagilar olinadi: canonical, hreflang, Open Graph, JSON-LD, `sitemap.xml`,
   `robots.txt`, mijozga beriladigan to‘lov havolasi (`https://mango-tour.uz/uz/pay/<kod>`) va
   Payme'dan qaytish manzili. Ularning hech biri kodda qattiq yozilmagan.
2. **Turnstile** → widget → **Hostnames**: `mango-tour.uz` va `www.mango-tour.uz` ni qo‘shing
   (`mango-tour.pages.dev` ni hozircha o‘chirmang).
3. **Retry deployment** (Deployments → oxirgi production deploy → ⋯).
4. Yangi domen ishlayotganini tekshiring:
   - `https://mango-tour.uz/` → `/uz` ga o‘tadi;
   - `https://mango-tour.uz/robots.txt` va `/sitemap.xml` yangi domenni ko‘rsatadi;
   - brauzerda `https://mango-tour.uz/api/payme` → JSON `-32300` (404 sahifa emas);
   - saytdan sinov arizasi Telegram'ga keladi (Turnstile yangi hostname'da o‘tadi).
5. **Payme kabineti** → kassa → sozlamalar → **Endpoint URL** =
   `https://mango-tour.uz/api/payme`. Kod va ma’lumotlar bazasi o‘sha-o‘sha, shuning uchun
   jarayondagi tranzaksiyalar yangi manzil orqali davom etadi. Almashtirgandan keyin
   **Real-time logs** da birinchi `payme …` qatori kelishini kuzating
   (`docs/PAYME-TESTING.md`, 6-bo‘lim). `PAYME_CHECKOUT_URL` o‘zgarmaydi.
   Click ulangan bo‘lsa, Click kabinetida **Prepare URL** va **Complete URL** ni ham
   `https://mango-tour.uz/api/click/prepare` / `…/complete` ga almashtiring (`docs/CLICK.md`).
6. **Telegram webhook** (menejerlar boti, `docs/TELEGRAM-BOT.md`): webhook'ni yangi manzilga
   qayta ro‘yxatdan o‘tkazing — `npm run telegram:webhook` (URL `SITE_URL` dan olinadi:
   `https://mango-tour.uz/api/telegram`). Tekshirish: guruhda `/help` javob beradi. Bu qilinmasa,
   Telegram buyruqlarni eski `pages.dev` manziliga yuborishda davom etadi.
   ⚠️ Bu buyruq Pages panelidagi o‘zgaruvchilarni ko‘rmaydi: `SITE_URL` ni **o‘z kompyuteringizdagi
   shell yoki `.env`** dan o‘qiydi. Ishga tushirishdan oldin lokal `.env` da ham
   `SITE_URL=https://mango-tour.uz` qiling, aks holda webhook yana eski manzilga yoziladi.
   `npm run telegram:webhook -- --info` chiqargan URL'ni tekshiring. `npm run invoice:create` ham
   havolalarni lokal `SITE_URL` dan yasaydi.
7. Ixtiyoriy, **faqat 5- va 6-qadamdan keyin**: `mango-tour.pages.dev` ni yangi domenga
   yo‘naltirish — **Bulk Redirects** orqali `mango-tour.pages.dev` → `https://mango-tour.uz`
   (301). ⚠️ Redirect `/api/*` ni ham ushlaydi: Payme va Telegram POST so‘rovlari redirect'dan
   o‘tmaydi, shuning uchun ular hali eski manzilda bo‘lsa, to‘lovlar va bot ishlamay qoladi.
   Redirect'da **Preserve path suffix** (va query string) yoqilgan bo‘lsin: shunda mijozlarga
   oldin yuborilgan `mango-tour.pages.dev/uz/pay/<kod>` havolalari yangi domendagi o‘sha hisobga
   olib boradi. Bu qadam qilinmasa ham eski havolalar ishlayveradi (`pages.dev` o‘sha saytni
   ko‘rsatadi). Canonical teglar baribir yangi domenni ko‘rsatgani uchun bu qadam majburiy emas.
8. Turnstile'dan `mango-tour.pages.dev` hostname'ini faqat 7-qadamdan keyin olib tashlang.
9. Google Search Console'ga yangi domenni qo‘shing va sitemap yuboring (5.4).

### 5.4. Google Search Console

1. https://search.google.com/search-console → **Add property → Domain** → `mango-tour.uz`.
2. Tasdiqlash uchun berilgan `TXT` yozuvini Cloudflare DNS'ga qo‘shing.
3. **Sitemaps** → `https://mango-tour.uz/sitemap.xml` ni yuboring.

## 6. Kundalik ish

| Vazifa | Qanday |
|---|---|
| O‘zgarishni saytga chiqarish | `main` ga push → 1–2 daqiqada production yangilanadi |
| Sinov uchun alohida versiya | boshqa branch'ga push → `<branch>.mango-tour.pages.dev` |
| Avvalgi versiyaga qaytish | **Deployments** → kerakli deploy → **⋯ → Rollback to this deployment** |
| Build xatosini ko‘rish | **Deployments** → deploy → **View details / build log** |
| Forma (Function) loglari | **Deployments** → production deploy → **Functions** → real-time logs |
| Rasm almashtirish | `docs/IMAGES.md` bo‘yicha fayl qo‘yib push qiling (URL avtomatik yangilanadi) |
| Matn o‘zgartirish | `src/content/uz.ts`, `en.ts`, `ru.ts` — uchala tilda bir xil maydon |
| Telefon, email, ijtimoiy tarmoqlar | `src/content/site-config.ts` |

## 7. Production'ga chiqish (Payme)

Payme sandbox ssenariylari o‘tgandan keyin (`docs/PAYME-TESTING.md`, 5-bo‘lim) kassa haqiqiy
pulga quyidagi tartibda o‘tkaziladi. Har bir qadam oldingisiga bog‘liq — ketma-ketlikni
buzmang. Kalitlarni faqat egasi Pages paneliga kiritadi; ular chatga, kodga yoki `.env.example`
ga yozilmaydi.

1. **`PAYME_KEY`** → kassaning haqiqiy kaliti (**key**, TEST_KEY emas; qayerdan olinishi —
   `docs/PAYME-TESTING.md` 1.2). Settings → Variables and Secrets → Production, turi **Secret**.
2. **`PAYME_CHECKOUT_URL`** = `https://checkout.paycom.uz` (Text). `PAYME_MERCHANT_ID` va
   `PAYME_LOGIN` o‘zgarmaydi.
3. Ixtiyoriy, tavsiya etiladi: **`PAYME_ALLOWED_IPS`** — Payme'ning 15 ta manzili
   (`docs/PAYME-TESTING.md`, 2-bo‘lim jadvali).
4. **Retry deployment** (Deployments → oxirgi production deploy → ⋯). Env o‘zgarishi faqat yangi
   deploy'da kuchga kiradi (`docs/OPERATIONS.md`, 4-bo‘lim).
5. Tekshirish: Real-time logs'da `orders WARNING: PAYME_CHECKOUT_URL is the Payme sandbox` qatori
   endi chiqmasligi kerak (to‘lov sahifasida «Payme orqali to‘lash» bosilganda).
6. **Haqiqiy sinov to‘lovi — 1 000 so‘m:**
   - guruhda `/invoice` bilan 1 000 so‘mlik hisob yarating (`docs/TELEGRAM-BOT.md`; 1 000 so‘m —
     standart minimal summa, `INVOICE_MIN_UZS` o‘zgartirilgan bo‘lsa, shunga moslang);
   - botdagi havola (`/uz/pay/<kod>`) orqali o‘z kartangiz bilan to‘lang — checkout sahifasi
     `checkout.paycom.uz` da ochilishi kerak, `test.paycom.uz` da emas;
   - guruhga «to‘landi» xabari keldi; to‘lov sahifasi «Hisob to‘langan» ko‘rsatadi;
   - D1 Console: `docs/OPERATIONS.md` 1.1 (`holat = paid`) va 1.4 (`state = 2`).
7. **Sinov to‘lovini qaytarish:** Payme kabinetida shu to‘lovni qaytaring
   (`docs/OPERATIONS.md`, 2-bo‘lim). Kutiladigan natija: guruhga «⚠️ … pul qaytarildi» xabari,
   D1'da hisob `cancelled`, tranzaksiya `state = -2`, log'da
   `payme CancelTransaction … -> ok state=-2`.
8. **Payme'ga xabar bering** (kassa bo‘yicha kelishilgan aloqa kanali orqali): sandbox
   ssenariylari o‘tgani, endpoint URL (`{SITE_URL}/api/payme`) va haqiqiy to‘lov hamda uni
   qaytarish sinovi muvaffaqiyatli bo‘lgani. Keyingi qadamlarni (kassani tekshirish/faollashtirish)
   Payme belgilaydi. Agar 6-qadamdagi haqiqiy to‘lov kassa faollashtirilmagani sababli o‘tmasa,
   avval shu qadamni bajaring, so‘ng 6–7-qadamlarni takrorlang.

Domen keyinroq ulanadigan bo‘lsa, Payme kabinetidagi Endpoint URL'ni 5.3-dagi tartibda
almashtirish kifoya — kalitlar va `PAYME_CHECKOUT_URL` o‘zgarmaydi.

## 8. Ishga tushirishdan oldingi checklist

- [ ] `src/content/site-config.ts`: telefon (`phoneDisplay` + `phoneHref`), email, Instagram,
      Telegram, WhatsApp havolalari, hero statistikasi (`XXXX+`, `XX`), ommaviy oferta havolasi
- [ ] `src/content/{uz,en,ru}.ts` → `footer.companyDetails`: turoperator litsenziyasi raqami
- [ ] Hero va galereya suratlari (`docs/IMAGES.md`), alt matnlar mos
- [ ] Telegram bot, chat ID, Turnstile kalitlari, KV binding → **Retry deployment**
- [ ] Haqiqiy sinov arizasi Telegram'ga keldi (uchala tildan bittadan)
- [ ] Payme: 7-bo‘limning barcha qadamlari (production kalit, `PAYME_CHECKOUT_URL`, 1 000 so‘mlik haqiqiy to‘lov va uni qaytarish, Payme'ga xabar)
- [ ] Click (agar ulanadigan bo‘lsa): `docs/CLICK.md` 5-bo‘lim (migratsiya `0003`, env, test dasturi, keyin `CLICK_ENABLED=true`)
- [ ] Custom domen → 5.3 dagi barcha qadamlar (`SITE_URL`, Turnstile, Payme endpoint, Telegram webhook)
- [ ] Telefonda tekshirish: menyu, forma, Telegram/WhatsApp tugmalari, galereya
- [ ] Lighthouse (mobil) qayta o‘lchash — haqiqiy suratlar bilan (`docs/AUDIT.md`)
- [ ] Google Search Console + sitemap

Placeholder telefon/email/ijtimoiy tarmoqlar JSON-LD'ga tushmaydi — haqiqiy qiymat yozilishi bilan
avtomatik qo‘shiladi.

## 9. Muammolarni hal qilish

| Belgi | Sabab | Yechim |
|---|---|---|
| Build `Node.js version` xatosi | Eski Node | `NODE_VERSION=22.23.4` borligini tekshiring |
| Forma: «Arizani yuborib bo‘lmadi», Function logida `missing TELEGRAM_BOT_TOKEN…` (javob `not_configured`, 500) | Secret'lar kiritilmagan yoki deploy qilinmagan | 3-bo‘lim → Retry deployment |
| Javob `delivery_failed` (502) | Token noto‘g‘ri, chat ID noto‘g‘ri yoki bot guruhda/kanalda yo‘q | 4.1-bo‘limni qayta tekshiring; kanalda bot admin bo‘lishi shart |
| «Robot emasligingizni tasdiqlang» yo‘qolmaydi (`captcha`, 403) | Site/Secret key juftligi mos emas yoki hostname qo‘shilmagan | Turnstile widget'idagi kalitlar va Hostnames |
| Turnstile vidjeti ko‘rinmaydi | Site key yo‘q (test kalit ishlatilmoqda) yoki brauzer kengaytmasi bloklagan | `TURNSTILE_SITE_KEY` + Retry deployment |
| `rate_limited` (429) | Bir IP'dan 10 daqiqada 5 tadan ortiq ariza | Kuting; sinov paytida boshqa tarmoqdan yuboring |
| Canonical/sitemap eski domenni ko‘rsatadi | `SITE_URL` o‘zgartirilgandan keyin deploy qilinmagan | Retry deployment |
| `/uz/pay/<kod>` → 404 sahifa | `_redirects` yoki `pay-shell.html` deploy'da yo‘q | Build log'ida `postbuild: … pay-shell.html` qatori borligini tekshiring |
| To‘lov sahifasi: «Hozir to‘lovni boshlab bo‘lmadi», log'da `orders checkout payme … -> not_configured (…)` | `PAYME_MERCHANT_ID` / `PAYME_CHECKOUT_URL` yo‘q yoki noto‘g‘ri, yoki D1 binding yo‘q | Qavs ichida nima yetishmasligi yozilgan; `docs/PAYME-TESTING.md` 2-bo‘lim → Retry deployment |
| Log'da `orders WARNING: PAYME_CHECKOUT_URL is the Payme sandbox` | Production'da sandbox kassa | Sinov paytida normal; ishga tushirishda `docs/PAYME-TESTING.md` 7-bo‘lim |
| `/uz/` → `/uz` ga 308 | Pages'ning toza URL qoidasi | Bu to‘g‘ri, o‘zgartirish kerak emas |

Lokal sinash (`npm run build` + `npm run dev:functions`) — `README.md` → «Formani lokal sinash».
