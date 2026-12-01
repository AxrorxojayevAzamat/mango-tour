# Payme: sandbox'da sinash

Bu hujjat Payme Business Merchant API (`POST /api/payme`) ni Payme sandbox'ida
(**https://test.paycom.uz**) sinash tartibini va har bir holatda kutiladigan javobni beradi.
Kod: `functions/api/payme.ts` → `functions/lib/payme/*`. Avtomatik testlar xuddi shu holatlarni
haqiqiy D1 (Miniflare) ustida tekshiradi: `functions/lib/payme/handle-payme.test.ts`.

## 1. Kelishilgan qiymatlar (o‘zgartirilmaydi)

| | |
|---|---|
| Endpoint URL (kassa sozlamasi) | `https://mango-tour.pages.dev/api/payme` |
| Account | `{"order_id": "<kod>"}` |
| Kod formati | aynan 8 belgi, RFC 4648 base32, katta harf: `^[A-Z2-7]{8}$` |
| Kiruvchi `order_id` | trim + katta harfga o‘tkaziladi, keyin tekshiriladi; mos kelmasa → -31050 |
| Maydon nomi | uz «Hisob raqami», ru «Номер счёта», en «Invoice number» |
| Summa | har doim **tiyin**da (1 so‘m = 100 tiyin) |
| Hisob turi | **Одноразовый** (bir martalik) |

## 2. Tayyorgarlik (Cloudflare Pages → mango-tour → Settings)

Kalitlarni faqat Pages paneliga o‘zingiz kiritasiz — repoga yoki `.env.example`ga yozilmaydi.

1. **Bindings → D1 database**: `DB` → `mango-tour` (production'da allaqachon bor).
2. **Migratsiya**: `npm run db:migrate` (yoki Cloudflare D1 konsolida `migrations/d1/0001_initial.sql`).
   Tekshirish: `SELECT name FROM _migrations;` → `0001_initial`.
3. **Variables and Secrets** (Production):

   | Nomi | Turi | Qiymat |
   |---|---|---|
   | `PAYME_MERCHANT_ID` | Text | kassa ID (кабинет → разработчикам) |
   | `PAYME_KEY` | **Secret** | sandbox paytida **TEST_KEY**, sinovdan keyin — haqiqiy **key** |
   | `PAYME_LOGIN` | Text | ixtiyoriy; bo‘sh = `Paycom` |
   | `PAYME_ALLOWED_IPS` | Text | ixtiyoriy; bo‘sh = IP tekshirilmaydi. Production uchun tavsiya: `185.234.113.1,185.234.113.2,…,185.234.113.15` (Payme hujjatidagi 15 ta manzil) |
   | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Secret | to‘lov xabarlari guruhga borishi uchun (bo‘lmasa to‘lov baribir o‘tadi, log'da `payme notify_skipped`) |

4. O‘zgaruvchilarni saqlagandan keyin **qayta deploy** qiling (Deployments → … → Retry deployment).
5. Payme kabinetida kassa sozlamalarida Endpoint URL ni yuqoridagi manzilga qo‘ying.

> Preview deploy'larda `DB` binding yo‘q: u yerda endpoint har bir to‘g‘ri autentifikatsiyalangan
> so‘rovga **-32400** qaytaradi va log'ga `payme db_missing` yozadi. Sayt o‘zi buzilmaydi.

## 3. Test hisob yaratish

**3-bosqichdan keyin** (skript tayyor bo‘lganda):

```bash
npm run invoice:create -- --amount 1000 --name "Test" --description "Sandbox"
```

U production D1 ga yozadi va kod, summa (1 000 so‘m = 100 000 tiyin) hamda test checkout
havolasini chiqaradi. `--local` — lokal D1 ga.

**Hozircha** (skript yo‘q paytda) — Cloudflare → D1 → `mango-tour` → Console, bitta qator:

```sql
INSERT INTO orders (code, amount_tiyin, customer_name, description, status,
                    created_by_id, created_by_name, created_at, expires_at)
VALUES ('SANDBOX2', 100000, 'Test', 'Sandbox', 'pending', 0, 'sandbox',
        strftime('%s','now') * 1000, strftime('%s','now') * 1000 + 3 * 86400000);
```

Sandbox'da: **order_id** = `SANDBOX2`, **summa** = `100000` (tiyin). Har bir yangi test hisobga
boshqa kod bering (masalan `SANDBOX3`, faqat `A–Z` va `2–7`).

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

## 5. Sandbox ssenariylari ketma-ketligi

1. **1-ssenariy** (yaratish va bekor qilish): yangi test hisob → «Неверная авторизация» →
   «Неверная сумма» → «Несуществующий счёт» → CheckPerform → Create (2 marta) → CheckTransaction →
   yangi id bilan Create (`-31008`) → CancelTransaction (holat 1) → CheckTransaction.
2. **2-ssenariy** (yaratish, tasdiqlash, bekor qilish): xuddi shu hisob yana to‘lanishi mumkin
   (1-ssenariyda bekor qilingan), yoki yangi test hisob → CheckPerform → Create → Perform (2 marta)
   → CheckTransaction → CancelTransaction (holat 2 → -2) → CheckTransaction.
   Shundan keyin hisob «bekor qilingan» — keyingi sinov uchun yangi hisob yarating.

## 6. Log'lar

Pages → mango-tour → Functions → **Real-time logs**. Har so‘rovga bitta qisqa qator:

```
payme CreateTransaction order_id=SANDBOX2 tx=5305e3bab097f420a62ced0b -> ok state=1
payme CheckPerformTransaction order_id=SANDBOX2 tx=- -> error -31001
payme auth_failed
payme not_configured: PAYME_KEY or PAYME_MERCHANT_ID is missing
```

`Authorization` header, kalit va mijoz ismi log'ga hech qachon yozilmaydi.

## 7. Sandbox'dan keyin

1. `PAYME_KEY` ni TEST_KEY'dan haqiqiy **key**ga almashtiring, qayta deploy.
2. `PAYME_ALLOWED_IPS` ni yoqing (yuqoridagi 15 ta manzil).
3. Test hisoblarni o‘chirish shart emas; xohlasangiz D1 konsolida
   `UPDATE orders SET status = 'cancelled' WHERE code = 'SANDBOX2' AND status = 'pending';`
