# Click (SHOP API)

Click Payme bilan yonma-yon ishlaydi: bir xil hisoblar (`orders`), bir xil «bitta hisob = bitta
faol to‘lov» qoidasi (`orders.payment_lock = 'click:<click_trans_id>'`), bir xil to‘lov sahifasi.
Hujjat: <https://docs.click.uz/en/?p=15> (Prepare/Complete), <https://docs.click.uz/en/?p=101>
(to‘lov havolasi), <https://docs.click.uz/en/?p=12> (test dasturi).

> ⚠️ Bu **birinchi versiya**. Quyidagi «TAXMIN» belgili joylar Click hujjatida aniq yozilmagan va
> Click test dasturi hamda Click texnik yordami bilan tekshirilishi kerak (5-bo‘lim).

## 1. Oqim

1. Mijoz to‘lov sahifasida «Click orqali to‘lash» ni bosadi (tugma `CLICK_ENABLED=true` bo‘lganda
   ko‘rinadi).
2. `POST /api/orders/<kod>/checkout/click` → server D1'dagi summadan havola quradi:
   `https://my.click.uz/services/pay?service_id=…&merchant_id=…&amount=4500000.00&transaction_param=<kod>&return_url={SITE_URL}/<til>/pay/<kod>`.
3. Click → **`POST /api/click/prepare`** (`action=0`): imzo, `service_id`, hisob, summa
   tekshiriladi; hisob band qilinadi, `click_transactions` ga `prepared` yoziladi; javobda
   `merchant_prepare_id` (bizning qator id'si).
4. Click → **`POST /api/click/complete`** (`action=1`):
   - `error = 0` → `completed`, hisob `paid` (`paid_via = 'click'`), guruhga
     «✅ Hisob №KOD to‘landi — …, Click orqali»;
   - `error < 0` (Click'da to‘lov o‘tmadi) → `cancelled`, band olib tashlanadi, javob `-9`.
5. Mijoz `return_url` orqali to‘lov sahifasiga qaytadi, sahifa holatni so‘rab turadi.

## 2. Javob kodlari

| Kod | Qachon |
|---|---|
| `0` | muvaffaqiyat |
| `-1` | imzo (`sign_string`) yoki `service_id` noto‘g‘ri |
| `-2` | summa hisobdagidan farq qiladi |
| `-3` | endpoint'ga noto‘g‘ri `action` keldi |
| `-4` | hisob allaqachon to‘langan / Complete takrorlandi |
| `-5` | hisob topilmadi |
| `-6` | Complete: `merchant_prepare_id` yoki `click_trans_id` mos emas |
| `-7` | ichki xato (D1 yo‘q yoki kutilmagan xato) |
| `-8` | sozlanmagan, POST emas, IP ruxsat etilmagan, maydonlar noto‘g‘ri |
| `-9` | to‘lov bekor qilingan; hisob bekor qilingan/muddati o‘tgan; boshqa to‘lov jarayonda |

TAXMIN: to‘liq jadval Click'ning namuna integratsiyalaridan olingan (hujjat sahifasida faqat `-4`
va `-9` bor). «Hisob bekor qilingan/muddati o‘tgan» va «boshqa to‘lov jarayonda» uchun Click'da
alohida kod yo‘q — `-9` qaytariladi.

## 3. Javobsiz qolgan Prepare (timeout)

Click'da Payme'dagi kabi «timeout» chaqiruvi yo‘q. Prepare bo‘lib, Complete kelmasa, hisob
abadiy band qolmasligi uchun: `CLICK_PREPARE_TTL_MS` (**1 soat**, TAXMIN) o‘tgach, hisob keyingi
o‘qilganda `prepared` to‘lov `cancelled` bo‘ladi va band olib tashlanadi
(`releaseStaleClickPaymentsStatements`, `functions/lib/orders/repository.ts`). Shundan keyin
kelgan Complete'ga `-9` javob beriladi (Click to‘lovni qaytaradi — TAXMIN, tasdiqlash kerak).

## 4. Env o‘zgaruvchilari (Pages → Variables and Secrets)

| Nomi | Turi | Majburiy | Nima |
|---|---|---|---|
| `CLICK_SERVICE_ID` | Text | ha | Click kabinetidagi service ID |
| `CLICK_MERCHANT_ID` | Text | ha | merchant ID (havola uchun) |
| `CLICK_SECRET_KEY` | **Secret** | ha | imzo tekshirish kaliti |
| `CLICK_MERCHANT_USER_ID` | Text | yo‘q | havoladagi `merchant_user_id` |
| `CLICK_ALLOWED_IPS` | Text | yo‘q (bo‘sh = tekshirilmaydi) | Click so‘rov yuboradigan IP'lar, vergul bilan |
| `CLICK_CHECKOUT_URL` | Text | yo‘q | standart `https://my.click.uz/services/pay` |
| `CLICK_ENABLED` | Text (build) | — | `true` — to‘lov sahifasida Click tugmasi. Yuqoridagilar qo‘yilib, migratsiya qo‘llangandan keyingina yoqing |

Click kabinetida: **Prepare URL** = `{SITE_URL}/api/click/prepare`, **Complete URL** =
`{SITE_URL}/api/click/complete`. Domen almashtirilganda bularni ham yangilang.

## 5. Ishga tushirish tartibi

1. `npm run db:migrate` — `0003_click_transactions` production D1'ga (tekshirish:
   `SELECT name FROM _migrations;`).
2. Pages'ga `CLICK_SERVICE_ID`, `CLICK_MERCHANT_ID`, `CLICK_SECRET_KEY` → Retry deployment.
   `CLICK_ENABLED` hali qo‘yilmaydi — mijozlar tugmani ko‘rmaydi.
3. Click test dasturi (docs.click.uz → Testing) bilan barcha ssenariylarni o‘tkazing, test
   hisobini `npm run invoice:create` bilan yarating. TAXMIN deb belgilangan joylarni Click bilan
   aniqlang.
4. `CLICK_ENABLED=true` → Retry deployment. 1 000 so‘mlik haqiqiy to‘lov bilan tekshiring.

Click texnik guruhi talablari (2026-yil noyabr):

- Kabinet: merchant.click.uz → «Сервисы» → qalam belgisi («Действие») → tekshiruv (Prepare) va
  natija (Complete) URL'lari, keyin guruhga yozish — servisni Click o‘zi yoqadi.
- To‘lovni boshlash usuli: **to‘lov tugmasi/havolasi** (`my.click.uz`) — shuni Click'ga ayting.
- Server TAS-IX'dan tashqarida bo‘lsa, birinchi haqiqiy to‘lovdan oldin IP, domen va port
  whitelist'ga beriladi, IP statik bo‘lishi kerak. Cloudflare Pages'ning bitta statik IP'si yo‘q:
  Click'ga domen (`mango-tour.pages.dev`, keyin `mango-tour.uz`) va port 443 ni bering, IP
  talab qilinsa, Cloudflare'da ekanimizni aytib, yechimni so‘rang.
- Fiskalizatsiya 1 tadan ortiq IKPU bo‘lsa majburiy (docs.click.uz/merchant-api/fiscalization);
  bu versiyada yo‘q.

## 6. Pulni qaytarish

SHOP API'da qaytarish haqida chaqiruv **yo‘q**: Click kabinetida qaytarilgan to‘lov bizga
avtomatik kelmaydi. Qaytargandan keyin hisobni qo‘lda bekor qiling (`docs/OPERATIONS.md`, 2.1).
Avtomatlashtirish uchun keyinroq Click Merchant API (`payment/reversal`) ulanishi mumkin.
