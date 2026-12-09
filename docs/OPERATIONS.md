# Kundalik ish va muammolar

To‘lov tizimini yuritish uchun: ma’lumotlar bazasidan tez ma’lumot olish, pulni qaytarish,
tez-tez uchraydigan muammolar va ularning yechimi. Tizimning umumiy tuzilishi —
[`PAYMENTS.md`](PAYMENTS.md).

Log'lar: **Workers & Pages → mango-tour → Functions → Real-time logs** (so‘rov kelayotgan paytda
ochiq turishi kerak). Har bir endpoint bitta qisqa qator yozadi: `payme …`, `telegram …`,
`orders …`. Kalit, token, mijoz ismi va checkout havolasi log'ga yozilmaydi.

## 1. D1 Console: tayyor so‘rovlar

**Workers & Pages → D1 SQL Database → `mango-tour` → Console**. Quyidagilarning hammasi faqat
**o‘qiydi** (`SELECT`). `ABCD2345` o‘rniga kerakli hisob kodini yozing (katta harflar bilan).
Vaqtlar bazada UTC millisekundda; so‘rovlar ularni Toshkent vaqtiga (UTC+5) aylantiradi.
Summalar bazada tiyinda; `/ 100` — so‘m.

> Muddat «dangasa» yangilanadi: muddati o‘tgan hisob kimdir uni ochmaguncha bazada `pending`
> bo‘lib turishi mumkin. Shuning uchun so‘rovlarda `holat` ustuni buni hisobga oladi.

### 1.1. Hisobni kod bo‘yicha topish

```sql
SELECT code,
       CASE WHEN status = 'pending' AND payment_lock IS NULL
                 AND expires_at <= strftime('%s', 'now') * 1000
            THEN 'expired' ELSE status END AS holat,
       amount_tiyin / 100 AS summa_som,
       customer_name, description, paid_via, payment_lock, created_by_name,
       datetime(created_at / 1000, 'unixepoch', '+5 hours') AS yaratilgan,
       datetime(expires_at / 1000, 'unixepoch', '+5 hours') AS muddati,
       datetime(paid_at / 1000, 'unixepoch', '+5 hours') AS tolangan,
       datetime(cancelled_at / 1000, 'unixepoch', '+5 hours') AS bekor_qilingan
FROM orders
WHERE code = 'ABCD2345';
```

`payment_lock` bo‘sh bo‘lmasa — hisob bo‘yicha to‘lov jarayonda. `holat = cancelled` va
`tolangan` bor bo‘lsa — pul qaytarilgan.

### 1.2. Oxirgi to‘lovlar

```sql
SELECT code, amount_tiyin / 100 AS summa_som, customer_name, paid_via,
       datetime(paid_at / 1000, 'unixepoch', '+5 hours') AS tolangan,
       CASE WHEN status = 'cancelled' THEN 'pul qaytarilgan' ELSE status END AS holat
FROM orders
WHERE paid_at IS NOT NULL
ORDER BY paid_at DESC
LIMIT 20;
```

### 1.3. To‘lanmagan hisoblar

```sql
SELECT code, amount_tiyin / 100 AS summa_som, customer_name, created_by_name,
       datetime(created_at / 1000, 'unixepoch', '+5 hours') AS yaratilgan,
       datetime(expires_at / 1000, 'unixepoch', '+5 hours') AS muddati,
       CASE WHEN payment_lock IS NOT NULL THEN 'to‘lov jarayonda'
            WHEN expires_at <= strftime('%s', 'now') * 1000 THEN 'muddati o‘tgan'
            ELSE 'kutilmoqda' END AS holat
FROM orders
WHERE status = 'pending'
ORDER BY created_at DESC
LIMIT 50;
```

### 1.4. Bitta hisobning Payme tranzaksiyalari

```sql
SELECT t.payme_id, t.id AS bizdagi_raqam, t.state, t.reason,
       t.amount_tiyin / 100 AS summa_som,
       datetime(t.payme_time / 1000, 'unixepoch', '+5 hours') AS payme_yaratgan,
       datetime(t.perform_time / 1000, 'unixepoch', '+5 hours') AS otkazilgan,
       datetime(t.cancel_time / 1000, 'unixepoch', '+5 hours') AS bekor_qilingan
FROM payme_transactions AS t
JOIN orders AS o ON o.id = t.order_id
WHERE o.code = 'ABCD2345'
ORDER BY t.create_time;
```

`state`: `1` — yaratilgan (to‘lov kutilmoqda), `2` — o‘tkazilgan, `-1` — o‘tkazilmasdan bekor
qilingan, `-2` — pul qaytarilgan. `reason`: `4` — 12 soatlik timeout, `5` — pulni qaytarish
(to‘liq ro‘yxat — `PAYMENTS.md`, 4.2). `payme_id` — Payme kabinetidagi tranzaksiya ID'si,
`bizdagi_raqam` — Payme'ga «transaction» sifatida qaytarilgan raqam.

### 1.5. Qo‘llangan migratsiyalar

```sql
SELECT name, datetime(applied_at / 1000, 'unixepoch', '+5 hours') AS qollangan
FROM _migrations
ORDER BY name;
```

Hozir bo‘lishi kerak: `0001_initial`, `0002_invoice_drafts`.

## 2. Pulni qaytarish (refund)

Pul **faqat Payme Business kabineti** orqali qaytariladi. Bizning tizimda «qaytarish» tugmasi
yo‘q, botdagi `/cancel` to‘langan hisobni bekor qilmaydi.

1. Payme kabinetida to‘lovni toping (hisob kodi = `order_id`, yoki 1.4 dagi `payme_id`) va
   qaytarishni bajaring.
2. Payme `/api/payme` ga `CancelTransaction` yuboradi. Bizda avtomatik ravishda:
   - tranzaksiya `state` `2` → `-2`, `reason` — Payme yuborgan sabab (5 — «Возврат денег»);
   - hisob `paid` → `cancelled`, `cancelled_at` yoziladi; `paid_at` va `paid_via` **saqlanib
     qoladi** (to‘langan va qaytarilgani ko‘rinib turadi);
   - guruhga xabar: «⚠️ Hisob №KOD: Payme to‘lovi bekor qilindi (pul qaytarildi) — …».
3. Qo‘lda hech narsa o‘zgartirish shart emas. Tekshirish: 1.1 (`holat = cancelled`, `tolangan`
   bor) va 1.4 (`state = -2`); log'da `payme CancelTransaction … -> ok state=-2`.
4. Mijoz keyin yana to‘lashi kerak bo‘lsa — yangi hisob yarating (`/invoice`); qaytarilgan hisob
   qayta to‘lanmaydi.

Qisman qaytarish tizimda hisobga olinmagan (bitta tranzaksiya = butun hisob summasi).

### 2.1. Click to‘lovini qaytarish

Click SHOP API qaytarish haqida bizga xabar **bermaydi**. Click kabinetida pulni qaytargandan
keyin hisobni D1 Console'da qo‘lda bekor qiling (kodni almashtiring):

```sql
UPDATE orders SET status = 'cancelled', cancelled_at = strftime('%s','now') * 1000
WHERE code = 'ABCD2345' AND status = 'paid' AND paid_via = 'click';
```

Guruhga xabar avtomatik ketmaydi — menejerlarga o‘zingiz yozing. Bitta hisobning Click
to‘lovlari:

```sql
SELECT t.id, t.click_trans_id, t.click_paydoc_id, t.state, t.click_error,
       datetime(t.prepare_time / 1000, 'unixepoch', '+5 hours') AS prepare_toshkent
FROM click_transactions t JOIN orders o ON o.id = t.order_id
WHERE o.code = 'ABCD2345' ORDER BY t.id;
```

## 3. Muammolar va yechimlar

### 3.1. Bot javob bermayapti

Tartib bilan tekshiring:

1. **Webhook holati** — kompyuteringizda (`.env` da `TELEGRAM_BOT_TOKEN`):
   ```bash
   npm run telegram:webhook -- --info
   ```
   Bu Telegram'ning `getWebhookInfo` javobini ko‘rsatadi:
   - `Telegram ko‘rgan URL: (yo‘q)` yoki eski domen → `npm run telegram:webhook` bilan qayta
     o‘rnating (`.env` dagi `SITE_URL` to‘g‘ri bo‘lsin);
   - `Oxirgi xato: Wrong response from the webhook: 401 Unauthorized` → Pages'dagi va
     webhook'dagi `TELEGRAM_WEBHOOK_SECRET` har xil. Pages'dagi qiymatni `.env` ga qo‘yib,
     `npm run telegram:webhook` ni qayta ishga tushiring;
   - `Kutilayotgan yangilanishlar` o‘sib boryapti → endpoint javob bermayapti (4-band).
2. **Real-time logs** da buyruq yozilganda qator chiqadimi:
   - `telegram not_configured: TELEGRAM_WEBHOOK_SECRET is missing` yoki `… missing, update
     ignored` → o‘zgaruvchi Pages'ga kiritilmagan yoki kiritilgandan keyin deploy qilinmagan
     → kiriting va **Retry deployment** (4-bo‘lim);
   - `telegram bad_secret` → 1-banddagi secret farqi;
   - `telegram internal_error: … no such table: invoice_drafts` → migratsiya qo‘llanmagan
     (`npm run db:migrate`, 1.5);
   - `telegram /invoice user=… -> not_allowed` → `INVOICE_ADMIN_IDS` da shu ID yo‘q;
   - umuman qator yo‘q → Telegram so‘rov yubormayapti: 1-band yoki privacy mode.
3. **Privacy mode**: oddiy `/invoice` ga javob yo‘q, `/invoice@BotNomi` ga bor → bot buyruqni
   ko‘rmayapti. `/invoice@BotNomi …` yozing yoki botni guruh admini qiling
   ([`TELEGRAM-BOT.md`](TELEGRAM-BOT.md), 3.2).
4. Guruh supergroup'ga aylangan bo‘lsa (ID o‘zgaradi) → yangi ID ni `TELEGRAM_CHAT_ID` ga yozing,
   Retry deployment.

### 3.2. To‘lov o‘tdi, lekin guruhga xabar kelmadi

1. Avval to‘lov bizda qayd etilganini tekshiring: 1.1 (`holat = paid`) va 1.4 (`state = 2`).
   - Agar hisob hali `pending` bo‘lsa — Payme `PerformTransaction` ni bizga yubormagan yoki u
     xato bilan tugagan: log'da `payme PerformTransaction … tx=<payme_id>` qatorini qidiring
     (`payme_id` — 1.4 so‘rovidan yoki Payme kabinetidan);
     Payme kabinetida to‘lov holatini ko‘ring. Payme o‘tkazilmagan tranzaksiyani 12 soatdan keyin
     bekor qiladi.
2. Hisob `paid` bo‘lsa, muammo faqat xabarda. Log'da:
   - `payme notify_skipped: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing` → o‘zgaruvchilar
     Pages'da yo‘q → kiriting, Retry deployment;
   - `payme notify_failed: order_id=KOD tx=…` → Telegram xabarni qabul qilmadi: bot guruhdan
     chiqarilgan, `TELEGRAM_CHAT_ID` o‘zgargan (supergroup) yoki token almashtirilgan. Ariza
     formasi ham ishlamayotgan bo‘lsa — sabab umumiy (token/chat).
3. Xabar faqat bir marta, to‘lov o‘tgan paytda yuboriladi va keyin qayta yuborilmaydi. Yo‘qolgan
   xabar o‘rniga to‘lovni 1.1 / 1.2 dagi so‘rov bilan tasdiqlang va guruhga qo‘lda yozing.

### 3.3. To‘lov sahifasi «Hisob topilmadi» deyapti

`GET /api/orders/<kod>` bunday kodni topmadi. Sabablar:

1. **Havola buzilgan yoki to‘liq emas.** Kod aynan 8 belgi, faqat `A–Z` va `2–7` (`0`, `1`, `8`,
   `9` ishlatilmaydi); kichik harf bilan yozilsa ham ishlaydi. Messenjer havolaning oxirini kesib
   qo‘ymaganini tekshiring.
2. **Hisob boshqa bazada yaratilgan.** `npm run invoice:create -- --local` lokal bazaga yozadi —
   production sahifasi uni ko‘rmaydi. 1.1 so‘rovi bilan production D1'da tekshiring.
3. **Preview deploy** (`<branch>.mango-tour.pages.dev`) — Preview muhitining D1 binding'i
   production bazasi bo‘lmasligi mumkin. Mijozga faqat production manzilini bering.
4. Hisob bekor qilingan, to‘langan yoki muddati o‘tgan bo‘lsa sahifa «topilmadi» emas, o‘sha
   holatni ko‘rsatadi; «Ma’lumotlarni yuklab bo‘lmadi» esa tarmoq xatosi, D1 binding'i yo‘qligi
   (log'da `orders not_configured: DB binding missing`) yoki bir IP'dan juda ko‘p noto‘g‘ri kod
   (log'da `orders get -> rate_limited`, 10 daqiqadan keyin o‘tadi).

### 3.4. Sandbox'da hamma test `-32504` («Access denied» / «Invalid auth credentials») qaytaradi

Belgilari: sandbox (`https://test.paycom.uz`) barcha testlarda `-32504` ko‘rsatadi, xabar matni
esa bizniki emas. Bizning `-32504` matni — «Недостаточно привилегий для выполнения метода».

1. **Real-time logs** ni oching va testni qayta ishga tushiring.
   - Log'da **hech qanday** `payme …` qatori yo‘q → so‘rovlar bizning endpoint'ga **yetib
     kelmayapti**. Bu sandbox sessiyasi bilan bog‘liq: sandbox'da **«Выйти»** ni bosing, so‘ng
     **Merchant ID** (kassa ID) va **test key** (TEST_KEY) bilan qayta kiring va testni
     takrorlang. Yordam bermasa — Payme texnik yordamiga murojaat qiling (Merchant ID'ni va
     sandbox ko‘rsatgan xabarni yuboring; kalitni yubormang).
   - Log'da `payme auth_failed` → so‘rov keldi, lekin login/kalit mos emas: Pages'dagi
     `PAYME_KEY` sandbox'ga kiritilgan TEST_KEY bilan bir xilmi, `PAYME_LOGIN` bo‘shmi
     (standart `Paycom`). O‘zgartirgandan keyin Retry deployment.
   - Log'da `payme not_configured: PAYME_KEY or PAYME_MERCHANT_ID is missing` → o‘zgaruvchilar
     yo‘q yoki deploy qilinmagan.
   - Log'da `payme ip_denied` → `PAYME_ALLOWED_IPS` sandbox manzilini o‘tkazmayapti; sinov
     paytida bo‘sh qoldiring.
2. Payme kabinetida Endpoint URL `https://mango-tour.pages.dev/api/payme` ekanini tekshiring
   (domen ulangach — `https://mango-tour.uz/api/payme`). Brauzerda shu manzil JSON (`-32300`)
   qaytarishi kerak, 404 sahifa emas.

Sandbox sinovlari bosqichma-bosqich — [`PAYME-TESTING.md`](PAYME-TESTING.md), 5.

## 4. Env o‘zgaruvchisi o‘zgartirilganda — qayta deploy shart

Pages'dagi o‘zgaruvchi, secret yoki binding saqlangani bilan ishlayotgan saytga ta’sir
qilmaydi: u faqat **keyingi deploy'dan** boshlab amal qiladi.

1. Settings → Variables and Secrets (yoki Bindings) → qiymatni saqlang.
2. **Deployments → oxirgi production deploy → ⋯ → Retry deployment**.
3. Deploy tugagach tekshiring (masalan Real-time logs'da yangi qiymat bilan ishlayotganini).

Build paytida saytga yoziladigan qiymatlar (`SITE_URL`, `TURNSTILE_SITE_KEY`, `CLICK_ENABLED`)
uchun ham, Functions o‘qiydigan secret'lar uchun ham shunday. Botning webhook secret'i
o‘zgartirilsa, deploy'dan keyin `npm run telegram:webhook` ni ham qayta ishga tushiring.
