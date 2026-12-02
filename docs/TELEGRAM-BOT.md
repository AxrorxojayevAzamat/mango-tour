# Telegram bot: hisob-faktura buyruqlari

Arizalar keladigan guruhdagi o‘sha bot menejerlarga hisob (to‘lov havolasi) yaratish imkonini
beradi. Kod: `functions/api/telegram.ts` → `functions/lib/telegram-bot/*`. Testlar:
`functions/lib/telegram-bot/*.test.ts` (haqiqiy D1 ustida, Telegram API soxtalashtirilgan).

## 1. Menejerlar uchun

| Buyruq | Nima qiladi |
|---|---|
| `/invoice <summa> <ism> [izoh]` | Yangi hisob. Bot avval **ko‘rinish** ko‘rsatadi: «✅ Yaratish» / «❌ Bekor qilish». Hisob faqat ✅ bosilgandan keyin yaratiladi va bot to‘lov havolasini beradi: `https://mango-tour.pages.dev/uz/pay/<kod>` |
| `/invoices` | Oxirgi 10 ta to‘lanmagan hisob (kod, summa, mijoz, muddat, havola; to‘lov jarayonda bo‘lsa — «⏳ to‘lov jarayonda») |
| `/cancel <kod>` | To‘lanmagan hisobni bekor qilish (kodni kichik harf bilan yozsa ham bo‘ladi) |
| `/help` | Buyruqlar tavsifi, summa chegaralari, muddat |

Misollar:

```
/invoice 4500000 Aliyev Samarqand-Buxoro, 2 kishi
/invoice 4 500 000 Aliyev Samarqand-Buxoro, 2 kishi
/invoice 1 200 000 "Aliyev Vali" Xiva, 3 kun
```

- **Summa** — butun so‘mda: `4500000`, `4 500 000`, `4.500.000` yoki `4,500,000`.
- **Ism** — bitta so‘z (masalan `Aliyev`). Bir necha so‘z bo‘lsa — qo‘shtirnoqda: `"Aliyev Vali"`
  (yoki `«Aliyev Vali»`). Qolgan hamma narsa — **izoh**.
- Ko‘rinishni tekshiring: summa, ism yoki izoh noto‘g‘ri ajratilgan bo‘lsa — «❌» bosib, qaytadan
  yozing.
- Tugmalarni **faqat buyruqni yozgan menejer** bosa oladi, va **faqat bir marta**. Boshqa odam
  bossa, «Bu tugmalar faqat hisobni boshlagan menejer uchun» chiqadi. Ko‘rinish 24 soatdan keyin
  eskiradi.
- Hisob to‘langanda guruhga xabar keladi: «✅ Hisob №KOD to‘landi — 4 500 000 so‘m, Aliyev, Payme
  orqali». To‘langan hisobni `/cancel` bilan bekor qilib bo‘lmaydi — pul Payme kabineti orqali
  qaytariladi (shunda guruhga ogohlantirish keladi va hisob «bekor qilingan» bo‘ladi).

> **Bot javob bermasa** — buyruqni bot nomi bilan yozing: `/invoice@BotNomi 4500000 Aliyev`.
> Sababi 3.2-bo‘limda.

## 2. Sozlash (bir marta)

### 2.1. Ma’lumotlar bazasi

Bot `invoice_drafts` jadvalini ishlatadi (`migrations/d1/0002_invoice_drafts.sql`). Kod
production'ga chiqishidan **oldin** yoki darhol keyin:

```bash
npm run db:migrate
```

Tekshirish (D1 konsoli): `SELECT name FROM _migrations;` → `0001_initial`, `0002_invoice_drafts`.

### 2.2. Pages → Settings → Variables and Secrets (Production)

| Nomi | Turi | Qiymat |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | **Secret** | BotFather token (arizalar uchun allaqachon bor) |
| `TELEGRAM_CHAT_ID` | Text | menejerlar guruhi ID (`-100…`), arizalar bilan bir xil |
| `TELEGRAM_WEBHOOK_SECRET` | **Secret** | o‘zingiz yaratgan tasodifiy qator: faqat `A–Z a–z 0–9 _ -`, 1–256 belgi. Masalan terminalda `openssl rand -hex 32` |
| `TELEGRAM_BOT_USERNAME` | Text | botning username'i, `@` siz (masalan `MangoTourBot`). Ixtiyoriy, lekin tavsiya: shunda boshqa botlarga yozilgan `/help@BoshqaBot` e’tiborsiz qoladi |
| `INVOICE_TTL_DAYS` | Text | hisob amal qilish muddati, kun. Standart **3** — *mijoz tasdiqlashi kerak* |
| `INVOICE_MIN_UZS` / `INVOICE_MAX_UZS` | Text | summa chegarasi, so‘m. Standart **1 000** / **100 000 000** — *mijoz tasdiqlashi kerak* |
| `INVOICE_ADMIN_IDS` | Text | vergul bilan Telegram user ID'lar. Bo‘sh = guruhning istalgan a’zosi hisob yarata va bekor qila oladi (standart) — *mijoz tasdiqlashi kerak* |

Saqlagach — **Retry deployment**.

### 2.3. Webhook'ni o‘rnatish

Kompyuteringizda, shell yoki git'ga tushmaydigan `.env` faylida `TELEGRAM_BOT_TOKEN` va
`TELEGRAM_WEBHOOK_SECRET` (Pages'dagi **aynan o‘sha** qiymatlar), domen ulangan bo‘lsa `SITE_URL`:

```bash
npm run telegram:webhook
```

Natija:

```
Bot: @MangoTourBot
Webhook o‘rnatildi: https://mango-tour.pages.dev/api/telegram
Telegram ko‘rgan URL: https://mango-tour.pages.dev/api/telegram
Kutilayotgan yangilanishlar: 0

Pages → Variables: TELEGRAM_BOT_USERNAME = MangoTourBot (…)
Privacy mode: yoqilgan. …
```

Boshqa variantlar: `-- --info` (faqat holatni ko‘rsatadi), `-- --delete` (webhook'ni o‘chiradi),
`-- --drop-pending` (yig‘ilib qolgan eski yangilanishlarni tashlab yuboradi).

> ⚠️ Webhook o‘rnatilgandan keyin `https://api.telegram.org/bot<TOKEN>/getUpdates` **ishlamaydi**
> (DEPLOY.md 4.1 dagi chat ID topish usuli). Chat ID kerak bo‘lsa: `npm run telegram:webhook --
> --delete`, `getUpdates`, so‘ng yana `npm run telegram:webhook`.

### 2.4. Tekshirish

1. Guruhga `/help@BotNomi` yozing → bot buyruqlar ro‘yxati bilan javob beradi.
2. `/invoice@BotNomi 1000 Test Sinov` → ko‘rinish → «✅ Yaratish» → havola keladi.
3. `/invoices` → yangi hisob ro‘yxatda; `/cancel <kod>` → bekor qilinadi.
4. Pages → Functions → **Real-time logs** da har buyruqqa bitta qator:

```
telegram /invoice user=123456789 -> preview
telegram button create user=123456789 -> created ASLUGSMH
telegram /invoices user=123456789 -> listed 1
telegram bad_secret
```

Log'ga mijoz ismi, izoh, token va secret yozilmaydi.

## 3. Qanday ishlaydi

### 3.1. Xavfsizlik

- Telegram har so‘rovda `X-Telegram-Bot-Api-Secret-Token` header'ini yuboradi; u
  `TELEGRAM_WEBHOOK_SECRET` bilan timing-safe taqqoslanadi. Mos kelmasa — **401**, so‘rov
  bajarilmaydi, IP KV'da sanaladi: 10 daqiqada 20 marta xato secret → shu IP 10 daqiqaga
  bloklanadi (Telegram'ning o‘zi hech qachon xato qilmaydi, unga ta’sir qilmaydi).
- Faqat `TELEGRAM_CHAT_ID` guruhidagi xabar va tugmalar qabul qilinadi; boshqa chatlar va botlar
  e’tiborsiz.
- Webhook doim tez **200** qaytaradi; ish `waitUntil` ichida bajariladi, ichki xatolar faqat
  log'ga yoziladi (`telegram internal_error: …`) — Telegram qayta yubormaydi.
- Foydalanuvchi yozgan har bir qiymat (ism, izoh, kod) xabarda HTML-escape qilinadi.
- Hisob `createOrder` orqali yaratiladi — `npm run invoice:create` ishlatadigan o‘sha funksiya:
  limitlar, kod generatsiyasi va parametrli SQL bitta joyda. Limitlar ko‘rinishda ham, ✅ bosilganda
  ham tekshiriladi.
- Tugma bir marta ishlashi D1'da bitta shartli `UPDATE … WHERE status = 'pending' AND
  initiator_id = ?` bilan ta’minlanadi: bir vaqtda ikki marta bosilsa ham faqat bitta hisob
  yaratiladi.

### 3.2. Privacy mode

Yangi botlarda **privacy mode** yoqilgan. Telegram hujjatiga ko‘ra, bunday bot guruhda faqat
quyidagilarni oladi: unga atalgan buyruqlar (`/command@bot_nomi`), oddiy buyruqlar (`/command`) —
**faqat guruhga oxirgi xabarni shu bot yozgan bo‘lsa**, va bot xabarlariga javoblar.
Ya’ni oddiy `/invoice` ba’zan botga yetib bormaydi. Yechimlar (birini tanlang):

1. Buyruqni `/invoice@BotNomi …` ko‘rinishida yozish (bot har doim oladi) — eng oddiy;
2. Botni guruhda **administrator** qilish (adminlar hamma xabarni oladi);
3. BotFather → `/setprivacy` → Disable, so‘ng botni guruhdan chiqarib, qayta qo‘shish
   (bot guruhdagi hamma xabarni ko‘radi — kerak bo‘lmasa tavsiya etilmaydi).

`npm run telegram:webhook` privacy mode holatini ko‘rsatadi.

## 4. Muammolar

| Belgi | Sabab | Yechim |
|---|---|---|
| Bot umuman javob bermaydi, `--info` da `Wrong response from the webhook: 401` | Pages va webhook'dagi `TELEGRAM_WEBHOOK_SECRET` har xil | Pages'dagi qiymatni shell'ga qo‘yib, `npm run telegram:webhook` ni qayta ishga tushiring |
| Log'da `telegram not_configured: TELEGRAM_WEBHOOK_SECRET is missing` | Secret Pages'ga kiritilmagan yoki deploy qilinmagan | 2.2 → Retry deployment |
| Oddiy `/invoice` ga javob yo‘q, `/invoice@BotNomi` ga bor | Privacy mode | 3.2 |
| Log'da `telegram internal_error: … no such table: invoice_drafts` | Migratsiya qo‘llanmagan | 2.1 |
| «Sizda … huquqi yo‘q» | `INVOICE_ADMIN_IDS` da sizning ID yo‘q | ID ni qo‘shing: u Real-time logs'dagi `telegram /invoice user=<ID> -> not_allowed` qatorida ko‘rinadi |
| Guruh supergroup'ga aylangandan keyin bot jim | Guruh ID o‘zgargan | yangi ID ni `TELEGRAM_CHAT_ID` ga yozing, Retry deployment |
