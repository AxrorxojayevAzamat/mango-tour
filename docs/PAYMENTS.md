# To‘lovlar: umumiy ko‘rinish

Bu hujjat loyihaga yangi qo‘shilgan odam uchun: to‘lov tizimi qanday tuzilgan, qaysi qism nima
qiladi va qayerda nima sozlanadi. Batafsil qo‘llanmalar:

- [`PAYME-TESTING.md`](PAYME-TESTING.md) — Payme sandbox'i, Merchant API metodlari va xatolari;
- [`CLICK.md`](CLICK.md) — Click SHOP API (Prepare/Complete), sozlash va ishga tushirish;
- [`TELEGRAM-BOT.md`](TELEGRAM-BOT.md) — menejerlar boti (`/invoice`, `/invoices`, `/cancel`, `/help`);
- [`DEPLOY.md`](DEPLOY.md) — Cloudflare Pages, to‘lov sahifasining statik build bilan ishlashi (1.1),
  «Production'ga chiqish» va «Domen almashtirilganda» checklist'lari;
- [`OPERATIONS.md`](OPERATIONS.md) — kundalik ish: D1 so‘rovlari, pulni qaytarish, muammolar.

## 1. Asosiy qoidalar

- Mijoz summani o‘zi tanlamaydi: faqat **menejer yaratgan hisob** to‘lanadi.
- **Hisob kodi** — `^[A-Z2-7]{8}$` (8 belgi, base32, kriptografik tasodifiy, ketma-ket emas),
  masalan `ABCD2345`. Mijozga ko‘rinadigan yagona raqam: «Hisob raqami» / «Номер счёта» /
  «Invoice number».
- Payme'dagi **account maydoni** — `order_id`, qiymati shu kod: `{"order_id": "ABCD2345"}`. Kod
  formati va maydon nomi Payme kassasi sozlamalariga yozilgan — **o‘zgartirib bo‘lmaydi**.
- **Summa doim tiyinda** (1 so‘m = 100 tiyin) saqlanadi va uzatiladi: D1, Payme, ichki API. So‘m
  faqat menejer yozganda va ekranda ko‘rsatilganda ishlatiladi. Brauzer summani hech qachon
  yubormaydi — checkout havolasi serverda D1'dagi summadan quriladi.
- **Bitta hisob = bitta faol to‘lov.** To‘lov boshlanganda hisob band qilinadi
  (`orders.payment_lock`); band hisobga ikkinchi to‘lov boshlanmaydi, uni bekor qilib ham, muddati
  o‘tdi deb ham bo‘lmaydi. To‘lov o‘tsa yoki bekor qilinsa, band olib tashlanadi.
- Hisoblar **bir martalik**: to‘langan hisob qayta to‘lanmaydi.
- Barcha kalit va token'lar faqat **Cloudflare Pages → Settings → Variables and Secrets** da.

## 2. Butun oqim

```mermaid
sequenceDiagram
    autonumber
    actor M as Menejer
    participant G as Telegram guruh
    participant B as /api/telegram (bot)
    participant D as D1 (orders, …)
    actor C as Mijoz
    participant P as To‘lov sahifasi /uz/pay/KOD
    participant O as /api/orders
    participant Y as Payme
    participant A as /api/payme

    M->>G: /invoice 4 500 000 Aliyev Samarqand-Buxoro
    G->>B: webhook (secret header)
    B->>D: invoice_drafts: ko‘rinish (pending)
    B->>G: ko‘rinish + «✅ Yaratish» / «❌ Bekor qilish»
    M->>G: ✅
    G->>B: callback_query
    B->>D: createOrder → orders (pending, kod, muddat)
    B->>G: «Hisob №KOD yaratildi» + havola
    M-->>C: havolani yuboradi (Telegram, WhatsApp…)
    C->>P: havolani ochadi
    P->>O: GET /api/orders/KOD
    O->>D: kod, tavsif, summa, holat
    O-->>P: ko‘rsatadi
    C->>P: «Payme orqali to‘lash»
    P->>O: POST /api/orders/KOD/checkout/payme {lang}
    O-->>P: checkout havolasi (summa D1'dan)
    P->>Y: mijoz Payme sahifasiga o‘tadi
    Y->>A: CheckPerformTransaction
    A-->>Y: allow
    Y->>A: CreateTransaction
    A->>D: payme_transactions (state 1), hisob band
    C->>Y: karta bilan to‘laydi
    Y->>A: PerformTransaction
    A->>D: state 2, orders.status = paid
    A->>G: «✅ Hisob №KOD to‘landi — 4 500 000 so‘m, Aliyev, Payme orqali»
    Y-->>P: mijoz qaytadi (/uz/pay/KOD)
    P->>O: holatni tekshiradi (3 s, 2 daqiqagacha)
    O-->>P: paid → «Hisob to‘langan»
```

Boshqa yo‘llar:

- **Bekor qilish (to‘lanmagan hisob):** guruhda `/cancel KOD` → `orders.status = cancelled`.
  To‘lov jarayonida (band) yoki to‘langan hisobni bot bekor qilmaydi.
- **Pulni qaytarish:** faqat Payme kabineti orqali → Payme `CancelTransaction` yuboradi →
  tranzaksiya `-2`, hisob `cancelled`, guruhga ogohlantirish ([`OPERATIONS.md`](OPERATIONS.md), 2).
- **Muddat:** `INVOICE_TTL_DAYS` (standart 3 kun) o‘tgan, band bo‘lmagan hisob `expired` bo‘ladi.
  Cron yo‘q: holat hisob o‘qilganda (sahifa, bot, Payme) yangilanadi.
- **Terminaldan hisob:** `npm run invoice:create` (botdagi o‘sha `createOrder`), sinov uchun.

## 3. Endpoint'lar

Hammasi Cloudflare Pages Functions (`functions/api/…`, mantiq `functions/lib/…`).

| Endpoint | Kim chaqiradi | Vazifasi |
|---|---|---|
| `POST /api/lead` | sayt formasi | ariza → Telegram (to‘lovga aloqasi yo‘q) |
| `POST /api/telegram` | Telegram (webhook) | menejerlar boti: `/invoice`, `/invoices`, `/cancel`, `/help`, tugmalar. `X-Telegram-Bot-Api-Secret-Token` = `TELEGRAM_WEBHOOK_SECRET` tekshiriladi; har doim tez 200, ish fonda |
| `POST /api/payme` | Payme | Merchant API (JSON-RPC): `CheckPerformTransaction`, `CreateTransaction`, `PerformTransaction`, `CancelTransaction`, `CheckTransaction`, `GetStatement`. Basic Auth (`Paycom:PAYME_KEY`), ixtiyoriy IP ro‘yxati. Har doim HTTP 200 |
| `POST /api/click/prepare`, `POST /api/click/complete` | Click | SHOP API: `sign_string` (MD5) imzosi, ixtiyoriy IP ro‘yxati. Har doim HTTP 200 + JSON. Batafsil: [`CLICK.md`](CLICK.md) |
| `GET /api/orders/<kod>` | to‘lov sahifasi | faqat kod, tavsif, summa (tiyin), holat. Mijoz ismi chiqmaydi |
| `POST /api/orders/<kod>/checkout/payme` | to‘lov sahifasi | `{lang}` → `{url}`: Payme checkout havolasi (summa D1'dan, qaytish manzili `{SITE_URL}/<til>/pay/<kod>`) |
| `POST /api/orders/<kod>/checkout/click` | to‘lov sahifasi | `{lang}` → `{url}`: Click havolasi (`my.click.uz/services/pay`, summa D1'dan) |
| `/<til>/pay/<kod>` (sahifa) | mijoz | to‘lov sahifasi (uz/en/ru), indekslanmaydi |

Rate-limit (KV `LEAD_RATE_LIMIT`, IP xeshi bo‘yicha, KV ishlamasa cheklov o‘chadi):

| Joy | Qoida |
|---|---|
| `/api/lead` | 10 daqiqada 5 ta ariza |
| `/api/telegram` | noto‘g‘ri secret: 10 daqiqada 20 ta, keyin IP bloklanadi |
| `/api/payme` | noto‘g‘ri avtorizatsiya: 10 daqiqada 20 ta (Payme'ning 185.234.113.1–15 manzillari bundan mustasno) |
| `GET /api/orders/<kod>` | faqat topilmagan kodlar: 10 daqiqada 30 ta |
| `POST …/checkout/payme`, `…/checkout/click` | 10 daqiqada 10 ta (har biri alohida emas, umumiy) |

## 4. D1 jadvallari va holatlar

Ma’lumotlar bazasi: D1 `mango-tour`, binding `DB`. Sxema faqat `migrations/d1/NNNN_name.sql`
orqali o‘zgaradi; har fayl o‘zini `_migrations` jadvaliga yozadi. Vaqtlar — Unix millisekund,
summalar — tiyin.

| Jadval | Migratsiya | Nima saqlanadi |
|---|---|---|
| `_migrations` | `0001_initial` | qo‘llangan migratsiyalar ro‘yxati |
| `orders` | `0001_initial` | hisoblar (provayderga bog‘liq emas: Payme va Click) |
| `payme_transactions` | `0001_initial` | Payme tranzaksiyalari |
| `click_transactions` | `0003_click_transactions` | Click to‘lovlari: `prepared` → `completed` / `cancelled` ([`CLICK.md`](CLICK.md)) |
| `invoice_drafts` | `0002_invoice_drafts` | `/invoice` ko‘rinishlari (✅/❌ kutayotgan); 30 kundan eskilari o‘chiriladi |

### 4.1. `orders.status`

```
pending ──(Payme PerformTransaction)──▶ paid ──(pul qaytarildi: CancelTransaction)──▶ cancelled
   │                                                   (paid_at / paid_via saqlanib qoladi)
   ├──(/cancel, band emas)──────────────▶ cancelled
   └──(muddat o‘tdi, band emas)─────────▶ expired
```

| Holat | Ma’nosi | To‘lab bo‘ladimi |
|---|---|---|
| `pending` | to‘lanmagan. `payment_lock` bo‘sh bo‘lmasa — to‘lov jarayonda | ha (band bo‘lmasa) |
| `paid` | to‘langan; `paid_via` = `payme` yoki `click`, `paid_at` — vaqti | yo‘q |
| `cancelled` | menejer bekor qilgan yoki pul qaytarilgan (`paid_at` bor bo‘lsa — qaytarilgan) | yo‘q |
| `expired` | muddati o‘tgan | yo‘q — yangi hisob kerak |

`payment_lock` — `'payme:<Payme tranzaksiya id>'` yoki `'click:<click_trans_id>'` to‘lov
jarayonida, aks holda `NULL`. Click'ning javobsiz qolgan Prepare'i 1 soatdan keyin o‘zi
bo‘shatiladi ([`CLICK.md`](CLICK.md), 3).

### 4.2. `payme_transactions.state` (Payme hujjati, «Типы данных»)

| `state` | Ma’nosi | Hisobga ta’siri |
|---|---|---|
| `1` | yaratilgan, to‘lov kutilmoqda | hisob band |
| `2` | o‘tkazilgan (pul yechildi) | hisob `paid`, guruhga xabar |
| `-1` | o‘tkazilmasdan bekor qilingan (shu jumladan 12 soatlik timeout) | band olib tashlanadi, hisob yana `pending` |
| `-2` | o‘tkazilgandan keyin bekor qilingan (pul qaytarildi) | hisob `cancelled`, guruhga ogohlantirish |

`reason` (bekor qilish sababi): `1` — oluvchi topilmadi yoki faol emas; `2` — debet operatsiyasi
xatosi; `3` — tranzaksiya xatosi; `4` — timeout (12 soat); `5` — pulni qaytarish; `10` — noma’lum
xato. Bitta hisobda bir vaqtda `state = 1` dagi faqat bitta tranzaksiya bo‘lishi mumkin
(`payme_transactions_one_active` indeksi).

### 4.3. `invoice_drafts.status`

`pending` (tugma kutilmoqda, 24 soat) → `confirmed` (hisob yaratildi, `order_id` to‘ldirildi) /
`rejected` (❌) / `failed` (✅ bosildi, lekin hisob yaratilmadi, masalan limit o‘zgargan).

## 5. Env o‘zgaruvchilari

Pages → **Settings → Variables and Secrets** (Production; Preview uchun alohida). Har qanday
o‘zgarishdan keyin **qayta deploy** shart ([`OPERATIONS.md`](OPERATIONS.md), 4).
«Build» — qiymat build paytida saytga (brauzerga) yoziladi; «runtime» — Pages Functions o‘qiydi.

| Nomi | Turi | Majburiy | Qayerda ishlatiladi |
|---|---|---|---|
| `NODE_VERSION` | Text | ha | build (Node versiyasi) |
| `SITE_URL` | Text | domen ulanganda | build: canonical, sitemap, robots; runtime: bot havolalari, Payme'dan qaytish manzili. Bo‘sh = `https://mango-tour.pages.dev` |
| `TURNSTILE_SITE_KEY` | Text | ariza formasi uchun | build → brauzer (ochiq kalit). Bo‘sh = Cloudflare test kaliti |
| `TURNSTILE_SECRET_KEY` | **Secret** | ariza formasi uchun | `/api/lead` |
| `CLICK_ENABLED` | Text | yo‘q (standart `false`) | build → to‘lov sahifasidagi Click tugmasi. Click sozlanib, test o‘tgandan keyin yoqing |
| `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID` | Text | Click uchun ha | `/api/click/*`, Click havolasi |
| `CLICK_SECRET_KEY` | **Secret** | Click uchun ha | `/api/click/*`: `sign_string` tekshiruvi |
| `CLICK_MERCHANT_USER_ID`, `CLICK_ALLOWED_IPS`, `CLICK_CHECKOUT_URL` | Text | yo‘q | [`CLICK.md`](CLICK.md), 4 |
| `TELEGRAM_BOT_TOKEN` | **Secret** | ha | `/api/lead`, `/api/telegram`, `/api/payme` (guruhga xabar) |
| `TELEGRAM_CHAT_ID` | Text | ha | arizalar, bot buyruqlari qabul qilinadigan va to‘lov xabarlari boradigan guruh |
| `TELEGRAM_WEBHOOK_SECRET` | **Secret** | bot uchun ha | `/api/telegram`: webhook so‘rovini tekshirish (`npm run telegram:webhook` bilan bir xil) |
| `TELEGRAM_BOT_USERNAME` | Text | yo‘q | `/api/telegram`: boshqa botga yozilgan `/help@…` ni e’tiborsiz qoldirish |
| `INVOICE_TTL_DAYS` | Text | yo‘q (standart 3) | hisob muddati, kun (bot) |
| `INVOICE_MIN_UZS` / `INVOICE_MAX_UZS` | Text | yo‘q (1 000 / 100 000 000) | hisob summasi chegarasi, so‘m (bot) |
| `INVOICE_ADMIN_IDS` | Text | yo‘q (bo‘sh = guruhning hammasi) | hisob yaratish/bekor qilish huquqi, Telegram user ID'lar vergul bilan |
| `PAYME_MERCHANT_ID` | Text | ha | `/api/payme` (bo‘lmasa hamma so‘rovga `-32504`), checkout havolasi |
| `PAYME_KEY` | **Secret** | ha | `/api/payme` Basic Auth. Sandbox'da TEST_KEY, keyin production kaliti |
| `PAYME_CHECKOUT_URL` | Text | ha | checkout havolasi: `https://test.paycom.uz` (sandbox) yoki `https://checkout.paycom.uz` |
| `PAYME_LOGIN` | Text | yo‘q (standart `Paycom`) | `/api/payme` Basic Auth login |
| `PAYME_ALLOWED_IPS` | Text | yo‘q (bo‘sh = tekshirilmaydi) | `/api/payme`: ruxsat berilgan IP'lar, vergul bilan |
| `PAYME_FISCAL_IKPU`, `PAYME_FISCAL_PACKAGE_CODE`, `PAYME_FISCAL_VAT_PERCENT` | Text | yo‘q (hammasi berilsa yoqiladi) | `CheckPerformTransaction` javobidagi fiskal chek (`detail`); 7-bo‘lim |
| `PAYME_FISCAL_UNITS`, `PAYME_FISCAL_TITLE` | Text | yo‘q | fiskal chekning qo‘shimcha maydonlari |

**Binding'lar** (Settings → Bindings, o‘zgaruvchi emas):

| Nomi | Turi | Qayerda |
|---|---|---|
| `DB` | D1 → `mango-tour` | `/api/payme`, `/api/click/*`, `/api/telegram`, `/api/orders` |
| `LEAD_RATE_LIMIT` | KV namespace | barcha rate-limit'lar (3-bo‘lim) |

**Faqat kompyuteringizda** (shell yoki git'ga tushmaydigan `.env`; Pages'ga kiritilmaydi):
`CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` (yoki `npx wrangler login`) —
`npm run db:migrate`, `npm run invoice:create` uchun; `TELEGRAM_BOT_TOKEN` +
`TELEGRAM_WEBHOOK_SECRET` (+ `SITE_URL`) — `npm run telegram:webhook` uchun.
`TELEGRAM_API_BASE`, `TURNSTILE_VERIFY_URL` — faqat lokal sinov uchun soxta server; production'da
qo‘yilmaydi.

## 6. Kod qayerda

| Qism | Fayllar |
|---|---|
| Umumiy qoidalar (brauzer + server) | `src/app/core/payments/`: `order-code.ts`, `money.ts`, `order-status.ts`, `order-api.ts` |
| Hisoblar | `functions/lib/orders/`: `repository.ts` (D1, band qilish), `config.ts` (`INVOICE_*`), `handle-orders.ts` (`/api/orders`) |
| Payme | `functions/lib/payme/`: `handle-payme.ts`, `merchant-api.ts` (6 metod), `transactions.ts`, `auth.ts`, `checkout.ts`, `fiscal.ts`, `notify.ts` |
| Click | `functions/lib/click/`: `handle-click.ts` (Prepare/Complete), `protocol.ts` (maydonlar, imzo, xato kodlari), `transactions.ts`, `config.ts` (env, havola), `md5.ts` |
| Bot | `functions/lib/telegram-bot/` |
| To‘lov sahifasi | `src/app/pages/pay/` |
| CLI | `scripts/invoice-create.mts`, `scripts/telegram-webhook.mts`, `scripts/d1-migrate.mjs` |
| Testlar | `*.test.ts` haqiqiy D1 (Miniflare) ustida; `functions/lib/payme/sandbox-scenarios.test.ts` — Payme'ning ikki sandbox ssenariysi |

## 7. Hal qilinmagan

- **Fiskal chek** (MXIK/IKPU, o‘ram kodi, QQS foizi) talab qilinadimi — noma’lum, buxgalter bilan
  aniqlash kerak. Kodda joyi tayyor: `PAYME_FISCAL_*` o‘zgaruvchilari berilsa,
  `CheckPerformTransaction` javobiga `detail` qo‘shiladi (`functions/lib/payme/fiscal.ts`).
  Hozir o‘chiq.
- **Mijoz tasdiqlashi kerak:** `INVOICE_TTL_DAYS` (hozir 3 kun), summa chegaralari
  `INVOICE_MIN_UZS` / `INVOICE_MAX_UZS` (1 000 – 100 000 000 so‘m) va `INVOICE_ADMIN_IDS` (hozir
  guruhning istalgan a’zosi hisob yarata oladi).
- **Click** — birinchi versiya yozilgan ([`CLICK.md`](CLICK.md)), lekin hali Click test dasturi
  bilan tekshirilmagan; xato kodlari jadvali, 1 soatlik Prepare timeout'i va kech kelgan
  Complete'ga `-9` javobi TAXMIN. Qaytarish avtomatik emas (SHOP API'da chaqiruv yo‘q). Rasmiy
  Click logotipi yo‘q — tugma hozircha faqat matn.
- **Ariza formasi uchun Turnstile kalitlari** (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`)
  production'ga hali qo‘yilmagan — forma hozir Cloudflare'ning test kaliti bilan ishlaydi.
