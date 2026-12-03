# Payme: sandbox'da sinash

Bu hujjat Payme Business Merchant API (`POST /api/payme`) ni Payme sandbox'ida
(**https://test.paycom.uz**) sinash tartibini va har bir holatda kutiladigan javobni beradi.
Manba: Payme hujjati «Песочница» — https://developer.help.paycom.uz/pesochnitsa.

Kod: `functions/api/payme.ts` → `functions/lib/payme/*`. Avtomatik testlar haqiqiy D1 (Miniflare)
ustida ishlaydi:

- `functions/lib/payme/sandbox-scenarios.test.ts` — sandbox'ning **ikki ssenariysi** aynan 5-bo‘limdagi
  qadamlar tartibida (har bir Create/Perform/Cancel ikki marta yuboriladi, sandbox kabi);
- `functions/lib/payme/handle-payme.test.ts` — har bir metod, har bir xato, timeout, poyga holatlari.

## 1. Kelishilgan qiymatlar (o‘zgartirilmaydi)

| | |
|---|---|
| Endpoint URL (kassa sozlamasi) | `https://mango-tour.pages.dev/api/payme` (domen ulangach — `https://mango-tour.uz/api/payme`, `docs/DEPLOY.md` 5.3) |
| Account | `{"order_id": "<kod>"}` |
| Kod formati | aynan 8 belgi, RFC 4648 base32, katta harf: `^[A-Z2-7]{8}$` |
| Kiruvchi `order_id` | trim + katta harfga o‘tkaziladi, keyin tekshiriladi; mos kelmasa → -31050 |
| Maydon nomi | uz «Hisob raqami», ru «Номер счёта», en «Invoice number» |
| Summa | har doim **tiyin**da (1 so‘m = 100 tiyin) |
| Hisob turi | **Одноразовый** (bir martalik) — 1.1-ga qarang |

### 1.1. Hisob turi: bir martalik («Одноразовый»)

Payme ikki xil hisob turini ajratadi:

- **накопительный** (to‘ldiriladigan) — pul cheksiz marta tushishi mumkin (masalan, mobil operator
  hisobi);
- **одноразовый** (bir martalik) — pul faqat **bir marta** tushadi (masalan, internet-do‘kondagi
  buyurtma).

Bizning hisoblarimiz (`order_id`) — **bir martalik**: har bir kod faqat bir marta to‘lanadi.
To‘langandan keyin u `-31051`, qaytarilgandan (bekor qilingandan) keyin `-31052` qaytaradi; bitta
hisobga bir vaqtda faqat bitta faol tranzaksiya bo‘lishi mumkin (boshqasi — `-31008`).
Shuning uchun **sandbox'da test tranzaksiya yaratayotganda har doim «Тип счёта: Одноразовый»
tanlang**. «Накопительный» tanlansa, sandbox boshqa xatti-harakatni kutadi va bizning to‘g‘ri
javoblarimizni (masalan `-31008`) xato deb hisoblashi mumkin.

### 1.2. Kalitlar: `key` va `TEST_KEY`

Veb-kassa yaratilganda Payme ikkita kalit beradi:

| Kalit | Qayerda ishlatiladi |
|---|---|
| **TEST_KEY** | sandbox (test.paycom.uz) endpoint'ga so‘rovlarni shu kalit bilan yuboradi |
| **key** | haqiqiy (production) to‘lovlar |

Bizda ikkalasi ham bitta o‘zgaruvchida — **`PAYME_KEY`**: sandbox paytida unga TEST_KEY
qiymatini, sinovlardan keyin haqiqiy key'ni yozasiz. Kod ikkala holatda ham **bir xil** ishlaydi
(login `Paycom`, parol = `PAYME_KEY`); kalitni almashtirish uchun faqat qiymatni o‘zgartirib,
qayta deploy qilish kifoya.

### 1.3. Checkout manzili (`PAYME_CHECKOUT_URL`)

| Muhit | Manzil |
|---|---|
| Sandbox | `https://test.paycom.uz` |
| Production | `https://checkout.paycom.uz` |

Manzil kodda qattiq yozilmaydi — faqat `PAYME_CHECKOUT_URL` env'idan olinadi: undan to‘lov
sahifasidagi «Payme orqali to‘lash» tugmasi (`POST /api/orders/<kod>/checkout/payme`) va
`invoice:create` chiqaradigan test havola quriladi. `checkout.test.paycom.uz` degan manzil
**ishlatilmaydi** — u noto‘g‘ri. Merchant API (`/api/payme`) bu o‘zgaruvchiga bog‘liq emas.

Production saytda (so‘rov `SITE_URL` domeniga kelganda) sandbox manzili ishlatilsa, har bir
checkout'da log'ga ogohlantirish yoziladi (6-bo‘lim): `orders WARNING: PAYME_CHECKOUT_URL is the
Payme sandbox …`. Sandbox sinovi paytida bu kutilgan holat; haqiqiy to‘lovlar boshlanishidan oldin
7-bo‘limdagi almashtirish qilinmasa, mijozlar to‘lay olmaydi. Preview deploy'larda ogohlantirish
chiqmaydi.
## 2. Tayyorgarlik (Cloudflare Pages → mango-tour → Settings)

Kalitlarni faqat Pages paneliga o‘zingiz kiritasiz — repoga yoki `.env.example`ga yozilmaydi.

1. **Bindings → D1 database**: `DB` → `mango-tour` (production'da allaqachon bor).
2. **Migratsiya**: `npm run db:migrate` (yoki Cloudflare D1 konsolida `migrations/d1/0001_initial.sql`).
   Tekshirish: `SELECT name FROM _migrations;` → `0001_initial`.
3. **Variables and Secrets** (Production):

   | Nomi | Turi | Qiymat |
   |---|---|---|
   | `PAYME_MERCHANT_ID` | Text | kassa ID (кабинет → разработчикам) |
   | `PAYME_KEY` | **Secret** | sandbox paytida **TEST_KEY**, sinovdan keyin — haqiqiy **key** (1.2) |
   | `PAYME_CHECKOUT_URL` | Text | sandbox: `https://test.paycom.uz`, production: `https://checkout.paycom.uz` (1.3; 5-bosqichdan keyin kerak) |
   | `PAYME_LOGIN` | Text | ixtiyoriy; bo‘sh = `Paycom` |
   | `PAYME_ALLOWED_IPS` | Text | ixtiyoriy; bo‘sh = IP tekshirilmaydi. Production uchun tavsiya: `185.234.113.1,185.234.113.2,…,185.234.113.15` (Payme hujjatidagi 15 ta manzil) |
   | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Secret | to‘lov xabarlari guruhga borishi uchun (bo‘lmasa to‘lov baribir o‘tadi, log'da `payme notify_skipped`) |

4. O‘zgaruvchilarni saqlagandan keyin **qayta deploy** qiling (Deployments → … → Retry deployment).
5. Payme kabinetida kassa sozlamalarida Endpoint URL ni yuqoridagi manzilga qo‘ying.

> Preview deploy'larda `DB` binding yo‘q: u yerda endpoint har bir to‘g‘ri autentifikatsiyalangan
> so‘rovga **-32400** qaytaradi va log'ga `payme db_missing` yozadi. Sayt o‘zi buzilmaydi.

## 3. Test hisob yaratish

### 3.1. `npm run invoice:create` (asosiy yo‘l)

```bash
npm run invoice:create -- --amount 1000 --name "Test" --description "Sandbox"
```

Skript hisobni **production D1** ga yozadi. Buning uchun Telegram'dagi `/invoice` ishlatadigan
funksiyaning (`createOrder`) o‘zi ishlatiladi: limitlar, kod generatsiyasi va parametrli SQL bir
xil. Natija:

```
Hisob yaratildi (PRODUCTION D1)
  Kod:           6YNBVZJH
  Summa:         1 000 so‘m (100000 tiyin)
  Mijoz:         Test
  Izoh:          Sandbox
  Amal qiladi:   05.12.2026, 15:18 gacha (Toshkent)
  To‘lov sahifasi: https://mango-tour.pages.dev/uz/pay/6YNBVZJH
  Payme checkout (TEST, sandbox): https://test.paycom.uz/bT01ODdm…
```

Sandbox'da **order_id** = chiqqan kod (yuqoridagi misolda `6YNBVZJH`), **summa** = tiyindagi
qiymat (`100000`). Kod har safar tasodifiy; 5-bo‘limdagi `SANDBOX2` o‘rniga shu kodni yozing.

| Parametr | |
|---|---|
| `--amount` | summa butun **so‘m**da: `1000`, `"4 500 000"`, `4.500.000` |
| `--name` | mijoz ismi (majburiy) |
| `--description` | izoh (ixtiyoriy) |
| `--local` | production o‘rniga lokal D1 (`npm run dev:functions` bazasi; avval `npm run db:migrate:local`) |
| `--lang` | to‘lov sahifasi va Payme tili: `uz` (standart), `ru`, `en` |

**Kompyuteringizda kerak bo‘ladi** (faqat terminal sessiyasida yoki git'ga tushmaydigan `.env`
faylida; repoga va `.env.example` ga haqiqiy qiymat yozilmaydi):

1. **Cloudflare'ga kirish** — eng oddiy yo‘li: `npx wrangler login` (brauzer ochiladi).
   Yoki API token: Cloudflare → My Profile → API Tokens → Create Custom Token →
   Account · **D1** · **Edit**, so‘ng
   `export CLOUDFLARE_API_TOKEN=…` va `export CLOUDFLARE_ACCOUNT_ID=…` (Account ID — dashboard'ning
   o‘ng tomonida). Skript production D1'ga wrangler'ning *remote binding*i orqali ulanadi:
   wrangler buning uchun vaqtinchalik proxy ishga tushiradi. Agar u token'da ruxsat yetishmasligini
   aytsa, token'ga **Account · Workers Scripts · Edit** ni ham qo‘shing (`wrangler login` bilan bu
   kerak emas).
2. **Havolalar uchun** (ixtiyoriy, bo‘lmasa hisob baribir yaratiladi, faqat checkout havolasi
   chiqmaydi): `PAYME_MERCHANT_ID` (kassa ID, sir emas) va
   `PAYME_CHECKOUT_URL=https://test.paycom.uz`. Domen ulangandan keyin — `SITE_URL` ham.

Xatolar: `Jadval yo‘q` → migratsiya qilinmagan; `Cloudflare'ga ulanib bo‘lmadi` → 1-band;
`Summa juda kichik/katta` → `INVOICE_MIN_UZS` / `INVOICE_MAX_UZS` (standart 1 000 – 100 000 000
so‘m; skript ularni shell/.env'dan o‘qiydi, Pages'dagi qiymatni emas).

### 3.2. To‘lov sahifasi orqali (mijoz ko‘radigan yo‘l)

1. Hisob yarating (3.1 yoki Telegram'da `/invoice`) va **To‘lov sahifasi** havolasini oching:
   `https://mango-tour.pages.dev/uz/pay/<kod>` (`/ru/…`, `/en/…` ham ishlaydi).
2. Sahifada hisob raqami, tavsif va summa ko‘rinadi → **«Payme orqali to‘lash»**. Brauzer
   havolani serverdan oladi (summa faqat D1'dan, brauzer faqat tilni yuboradi) va
   `test.paycom.uz` ga o‘tadi; Payme sahifasi tanlangan tilda ochiladi.
3. Sandbox'da test karta bilan to‘lang (kartalar sandbox kabinetida ko‘rsatiladi). Payme mijozni
   `{SITE_URL}/<til>/pay/<kod>` ga qaytaradi; sahifa holatni 2 daqiqagacha har 3 soniyada
   tekshiradi va «Hisob to‘langan» ni ko‘rsatadi. Guruhga «✅ Hisob №… to‘landi» xabari keladi.
4. To‘langan, bekor qilingan va muddati o‘tgan hisoblarda tugma chiqmaydi; noto‘g‘ri kodda —
   «Hisob topilmadi».

Sahifa qanday ishlashi (statik build, `_redirects`) — `docs/DEPLOY.md`, 1.1.

### 3.3. Zaxira yo‘l: D1 konsoli

Kompyuterda Node bo‘lmasa — Cloudflare → D1 → `mango-tour` → Console, bitta qator:

```sql
INSERT INTO orders (code, amount_tiyin, customer_name, description, status,
                    created_by_id, created_by_name, created_at, expires_at)
VALUES ('SANDBOX2', 100000, 'Test', 'Sandbox', 'pending', 0, 'sandbox',
        strftime('%s','now') * 1000, strftime('%s','now') * 1000 + 3 * 86400000);
```

Sandbox'da: **order_id** = `SANDBOX2`, **summa** = `100000` (tiyin). Har bir yangi test hisobga
boshqa kod bering (masalan `SANDBOX3`, faqat `A–Z` va `2–7`, aynan 8 belgi).

## 4. Holatlar va kutiladigan javoblar

Barcha javoblar **HTTP 200**, JSON-RPC: `{"result": …, "id": <so‘rov id>}` yoki
`{"error": {"code", "message": {"uz","ru","en"}, "data"?}, "id": …}`.

### 4.1. Noto‘g‘ri avtorizatsiya («Неверная авторизация»)

| So‘rov | Javob |
|---|---|
| Istalgan metod, noto‘g‘ri login/kalit yoki header yo‘q | `-32504` «Недостаточно привилегий…» |
| `PAYME_KEY` yoki `PAYME_MERCHANT_ID` o‘rnatilmagan | har qanday so‘rovga `-32504`, log: `payme not_configured` |
| IP `PAYME_ALLOWED_IPS` ro‘yxatida emas | `-32504`, log: `payme ip_denied` |

Payme manzillaridan bo‘lmagan IP'dan 10 daqiqada 20 ta muvaffaqiyatsiz login → shu IP 10 daqiqa
bloklanadi (to‘g‘ri kalit bilan ham `-32504`). Payme'ning 185.234.113.1–15 manzillari bunga
kirmaydi, shuning uchun sandbox testlari o‘zini bloklab qo‘ymaydi.

### 4.2. To‘g‘ri summa

| Metod | Javob |
|---|---|
| `CheckPerformTransaction {amount: 100000, account: {order_id: "SANDBOX2"}}` | `{"allow": true}` |
| `CreateTransaction {id, time, amount: 100000, account}` | `{"create_time", "transaction": "<raqam>", "state": 1}` — hisob band qilinadi |
| `CheckTransaction {id}` | `{"create_time", "perform_time": 0, "cancel_time": 0, "transaction", "state": 1, "reason": null}` |

### 4.3. Noto‘g‘ri summa («Неверная сумма»)

| Metod | Javob |
|---|---|
| `CheckPerformTransaction` / `CreateTransaction`, summa ≠ hisob summasi (yoki ≤ 0, kasr) | `-31001` «Неверная сумма» |
| `amount` son emas | `-32600` |

### 4.4. Mavjud bo‘lmagan order_id («Несуществующий счёт»)

| Metod | Javob |
|---|---|
| `CheckPerformTransaction` / `CreateTransaction`, `order_id` topilmadi yoki formati noto‘g‘ri | `-31050`, `data: "order_id"`, message: uz «Hisob raqami topilmadi», ru «Номер счёта не найден», en «Invoice number not found» |

Boshqa account xatolari (hammasida `data: "order_id"`):

| Kod | Qachon |
|---|---|
| `-31051` | hisob allaqachon to‘langan |
| `-31052` | hisob bekor qilingan (menejer yoki qaytarish orqali) |
| `-31053` | hisob muddati tugagan |
| `-31054` | `CheckPerformTransaction`: shu hisob bo‘yicha boshqa to‘lov davom etmoqda |

### 4.5. Takroriy CreateTransaction

| So‘rov | Javob |
|---|---|
| Xuddi shu `id` bilan qayta `CreateTransaction` | birinchi javobning aynan o‘zi (`create_time`, `transaction`, `state: 1`) |
| **Yangi** `id` bilan, hisob «В ожидании оплаты» (boshqa tranzaksiya band qilgan) | `-31008` «Невозможно выполнить операцию» |
| Mavjud tranzaksiya, lekin holati 1 emas (2, -1, -2) | `-31008` |

### 4.6. PerformTransaction

| So‘rov | Javob |
|---|---|
| holat 1 | `{"transaction", "perform_time", "state": 2}`; hisob «to‘langan»; guruhga: «✅ Hisob №KOD to‘landi — 1 000 so‘m, Test, Payme orqali» |
| takroriy (holat 2) | birinchi javobning aynan o‘zi; guruhga qayta xabar yuborilmaydi |
| bekor qilingan tranzaksiya (-1/-2) | `-31008` |
| noma’lum `id` | `-31003` «Транзакция не найдена» |

Telegram ishlamasa ham Payme javobi o‘zgarmaydi (log: `payme notify_failed`).

### 4.7. CancelTransaction — Perform'dan OLDIN

| So‘rov | Javob |
|---|---|
| holat 1, `reason` (1, 2, 3, 4, 5, 10) | `{"transaction", "cancel_time", "state": -1}`; hisob band qilinishdan bo‘shaydi va yana to‘lanishi mumkin |
| takroriy | birinchi javobning aynan o‘zi |
| `CheckTransaction` | `state: -1`, `reason: <yuborilgan sabab>` |
| noto‘g‘ri `reason` | `-32600` |

### 4.8. CancelTransaction — Perform'dan KEYIN (pulni qaytarish)

| So‘rov | Javob |
|---|---|
| holat 2 | `{"transaction", "cancel_time", "state": -2}`; hisob «bekor qilingan» (`paid_at`, `paid_via` saqlanadi); guruhga ogohlantirish «⚠️ Hisob №KOD: Payme to‘lovi bekor qilindi (pul qaytarildi) …» |
| takroriy | birinchi javobning aynan o‘zi |

`-31007` hech qachon qaytarilmaydi: qaytarish har doim ruxsat etilgan (kelishilgan qaror).

### 4.9. Timeout (12 soat)

Tranzaksiya Payme yaratgan vaqtdan (`CreateTransaction.params.time`) **43 200 000 ms** dan ko‘p
o‘tgan va hali holat 1 bo‘lsa, Payme undan keyingi `CreateTransaction` yoki
`PerformTransaction` chaqirganda:

- tranzaksiya `state: -1`, `reason: 4` ga o‘tadi, hisob bo‘shatiladi;
- javob: `-31008`.

Aynan 12 soat (=) hali timeout emas. `CheckTransaction` holatni o‘zgartirmaydi.

### 4.10. GetStatement

`{from, to}` → `{"transactions": [...]}`: Payme vaqti `from <= time <= to` bo‘lgan barcha
muvaffaqiyatli yaratilgan tranzaksiyalar, `time` bo‘yicha o‘sish tartibida. Har birida `id`, `time`,
`amount`, `account: {"order_id"}`, `create_time`, `perform_time` (yo‘q bo‘lsa 0), `cancel_time`
(0), `transaction`, `state`, `reason`. Xato bilan tugagan `CreateTransaction`lar ro‘yxatga
kirmaydi.

### 4.11. Umumiy xatolar

| Holat | Kod |
|---|---|
| POST emas | `-32300` |
| JSON buzuq | `-32700` |
| `method`/`params` yo‘q, noto‘g‘ri tur, juda katta so‘rov | `-32600` |
| noma’lum metod (masalan `ChangePassword`) | `-32601`, `data: "<metod nomi>"` |
| D1 yo‘q yoki ma’lumotlar bazasi xatosi | `-32400` (tafsilot javobga chiqmaydi) |

## 5. Sandbox ssenariylari — bosqichma-bosqich

Payme sinovni **ikki ssenariy** bo‘yicha o‘tkazadi; xavfsizlik tekshiruvi 1-ssenariyda, shuning
uchun avval 1-ssenariy, keyin 2-ssenariy. Har ikkalasi avtomatik testda ham bor:
`functions/lib/payme/sandbox-scenarios.test.ts`.

> **Muhim:** sandbox `CreateTransaction`, `PerformTransaction` va `CancelTransaction` so‘rovlarini
> **ikki martadan** yuboradi; ikkinchi javob birinchisi bilan aynan bir xil bo‘lishi shart. Bizda
> shunday: takroriy so‘rov bazani o‘zgartirmaydi va birinchi javobni qaytaradi.

### 5.0. Kirish

1. 2-bo‘limdagi tayyorgarlik bajarilgan bo‘lsin: migratsiya, `PAYME_MERCHANT_ID`,
   `PAYME_KEY` = **TEST_KEY**, qayta deploy, kabinetda Endpoint URL =
   `https://mango-tour.pages.dev/api/payme`.
2. Tekshiring: brauzerda `https://mango-tour.pages.dev/api/payme` ochilganda JSON chiqishi kerak
   (`-32300` — endpoint ishlayapti; GET bo‘lgani uchun xato normal). 404 sahifa chiqsa — kod
   production'ga deploy qilinmagan.
3. 3-bo‘limdagi kabi test hisob yarating (`npm run invoice:create -- --amount 1000 --name "Test"`).
   Quyidagi jadvallarda `SANDBOX2` — shu hisobning kodi; o‘rniga skript chiqargan kodni yozing.
4. **https://test.paycom.uz** ga kiring → **Merchant ID** (kassa ID) va **TEST_KEY** ni kiriting.
5. Test tranzaksiya parametrlarida: **Тип счёта: «Одноразовый»**, account maydoni `order_id`,
   summa **tiyinda** (`100000`).

### 5.1. 1-ssenariy: tasdiqlanmagan tranzaksiyani yaratish va bekor qilish

| # | Sandbox'da nima qilinadi | Kutiladigan javob | Bazada nima bo‘ladi |
|---|---|---|---|
| 1 | «Неверные данные» → **«Неверная авторизация»** → testni ishga tushiring | barcha metodlarga `-32504` «Недостаточно привилегий…» | hech narsa; log: `payme auth_failed` |
| 2 | «Неверные данные» → **«Неверная сумма»**: haqiqiy `order_id` = `SANDBOX2`, **noto‘g‘ri** summa (masalan `200000`) | `CheckPerformTransaction` va `CreateTransaction` → `-31001` «Неверная сумма» | hech narsa |
| 3 | «Неверные данные» → **«Несуществующий счёт»**: to‘g‘ri summa `100000`, **mavjud bo‘lmagan** `order_id` (masalan `ZZZZZZZZ`) | ikkala metod → `-31050`, `data: "order_id"`, «Номер счёта не найден» | hech narsa |
| 4 | «Платежные запросы» → **CheckPerformTransaction**: account `order_id` = `SANDBOX2`, summa `100000` | `{"allow": true}` | hech narsa |
| 5 | «Платежные запросы» → **CreateTransaction**: tur «Одноразовый», holat «Ожидает оплаты» | `{"create_time", "transaction", "state": 1}`; takroriy so‘rovga — aynan shu javob | tranzaksiya `state 1`, hisob band qilinadi |
| 5a | (sandbox o‘zi) **CheckTransaction** | `state: 1`, `perform_time: 0`, `cancel_time: 0`, `reason: null` | — |
| 5b | (sandbox o‘zi) **yangi** id bilan `CreateTransaction`, hisob «В ожидании оплаты» | `-31008` «Невозможно выполнить операцию» | yangi tranzaksiya yozilmaydi |
| 6 | «Платежные запросы» → **CancelTransaction**: tranzaksiya id, holat `1` | `{"transaction", "cancel_time", "state": -1}`; takroriy so‘rovga — aynan shu javob | tranzaksiya `-1`, hisob bo‘shaydi (yana `pending`) |
| 6a | (sandbox o‘zi) **CheckTransaction** | `state: -1`, `reason: <sandbox yuborgan sabab>` | — |

1-ssenariydan keyin Telegram guruhga hech qanday xabar bormaydi (pul tushmagan), `SANDBOX2` esa
yana to‘lanishi mumkin.

### 5.2. 2-ssenariy: yaratish, tasdiqlash va tasdiqlangandan keyin bekor qilish

`SANDBOX2` 1-ssenariydan keyin yana «Ожидает оплаты» holatida — shu hisobni ishlatish mumkin
(yoki 3-bo‘limdagi kabi yangi hisob, masalan `SANDBOX3`).

| # | Sandbox'da nima qilinadi | Kutiladigan javob | Bazada / guruhda nima bo‘ladi |
|---|---|---|---|
| 1 | **CheckPerformTransaction** (account, summa tiyinda) | `{"allow": true}` | — |
| 2 | **CreateTransaction**: tur «Одноразовый», holat «Ожидает оплаты» | `{"create_time", "transaction", "state": 1}`; takroriy — aynan shu | tranzaksiya `state 1`, hisob band |
| 2a | (sandbox o‘zi) **CheckTransaction** | `state: 1` | — |
| 2b | (sandbox o‘zi) yangi id bilan `CreateTransaction` | `-31008` | — |
| 3 | **PerformTransaction**: tranzaksiya id, holat `1` | `{"transaction", "perform_time", "state": 2}`; takroriy — aynan shu | hisob **to‘langan**; guruhga **bitta** xabar: «✅ Hisob №SANDBOX2 to‘landi — 1 000 so‘m, Test, Payme orqali» |
| 3a | (sandbox o‘zi) **CheckTransaction** | `state: 2`, `perform_time` = 3-qadamdagi | — |
| 4 | **CancelTransaction**: tranzaksiya id | `{"transaction", "cancel_time", "state": -2}`; takroriy — aynan shu | hisob **bekor qilingan** (`paid_at`, `paid_via` saqlanadi); guruhga ogohlantirish «⚠️ Hisob №SANDBOX2: Payme to‘lovi bekor qilindi (pul qaytarildi) …» |
| 4a | (sandbox o‘zi) **CheckTransaction** | `state: -2`, `reason: <sabab>`, `perform_time` va `cancel_time` to‘ldirilgan | — |

> Payme hujjatida 4-qadam uchun ham «статус транзакции “1”» deb yozilgan — bu hujjatdagi xato
> bo‘lsa kerak: Perform'dan keyin tranzaksiya holati **2**. Sandbox formasida qaysi raqam
> ko‘rinishidan qat’i nazar, bizning endpoint holatni bazadan oladi va `-2` qaytaradi.

2-ssenariydan keyin `SANDBOX2` **bekor qilingan** va boshqa to‘lanmaydi (bir martalik hisob:
`CheckPerformTransaction` → `-31052`). Qayta sinash uchun yangi kod bilan yangi hisob yarating.

### 5.3. Sandbox «xato» ko‘rsatsa

1. Pages → Functions → **Real-time logs** (6-bo‘lim) — so‘rovning metodi, `order_id` va javob kodi.
2. Eng ko‘p uchraydigan sabablar: `PAYME_KEY` da TEST_KEY emas, boshqa kalit (`-32504`); o‘zgaruvchi
   saqlangandan keyin qayta deploy qilinmagan (`payme not_configured`); hisob turi «Накопительный»
   tanlangan; summa so‘mda kiritilgan (tiyinda bo‘lishi kerak: 1 000 so‘m = `100000`); hisob
   avvalgi sinovda to‘langan yoki bekor qilingan (`-31051` / `-31052`) — yangi hisob yarating.

## 6. Log'lar

Pages → mango-tour → Functions → **Real-time logs**. Har so‘rovga bitta qisqa qator:

```
payme CreateTransaction order_id=SANDBOX2 tx=5305e3bab097f420a62ced0b -> ok state=1
payme CheckPerformTransaction order_id=SANDBOX2 tx=- -> error -31001
payme auth_failed
payme not_configured: PAYME_KEY or PAYME_MERCHANT_ID is missing
```

To‘lov sahifasining endpoint'lari:

```
orders checkout payme order=6YNBVZJH -> ok lang=uz (sandbox)
orders checkout payme order=6YNBVZJH -> not_payable paid
orders checkout payme order=6YNBVZJH -> payment_in_progress
orders WARNING: PAYME_CHECKOUT_URL is the Payme sandbox (test.paycom.uz) on the production site …
orders get -> rate_limited
```

`Authorization` header, kalit, merchant ID, checkout havolasi va mijoz ismi log'ga hech qachon
yozilmaydi.

## 7. Sandbox'dan keyin

1. `PAYME_KEY` ni TEST_KEY'dan haqiqiy **key**ga, `PAYME_CHECKOUT_URL` ni
   `https://checkout.paycom.uz` ga almashtiring, qayta deploy. Log'dagi `orders WARNING:
   PAYME_CHECKOUT_URL is the Payme sandbox` yo‘qolishi kerak.
2. `PAYME_ALLOWED_IPS` ni yoqing (yuqoridagi 15 ta manzil).
3. Test hisoblarni o‘chirish shart emas; xohlasangiz D1 konsolida
   `UPDATE orders SET status = 'cancelled' WHERE code = 'SANDBOX2' AND status = 'pending';`
