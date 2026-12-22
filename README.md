# MEZON - bozor kuzatuvi

XAU/USD va BTC/USDT uchun OHLCV tekshiradigan, D1/H4/H1/M15 kontekstini solishtiradigan va faqat barcha filtrlardan o'tgan ta'limiy BUY/SELL ssenariysini Telegramga yuboradigan panel va server.

Bot brokerga ulanmaydi va buyurtma bajarmaydi. Foyda kafolati yo'q. Jonli signal yuborish uchun haqiqiy data-feed, Telegram bot va brokerning ijro xarajatlari/spetsifikatsiyasi kerak.

## Ishga tushirish

1. Node.js 20.19+ o'rnating.
2. `.env.example` faylidan `.env` nusxa yarating va `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TWELVE_DATA_API_KEY` qiymatlarini to'ldiring. Kalitlarni brauzerga yoki ochiq repozitoriyga kiritmang.
3. Bir terminalda `node server.mjs` buyrug'ini ishga tushiring.
4. Ikkinchi terminalda `npm run dev` buyrug'ini ishga tushiring va `http://localhost:5173` manzilini oching.
5. Sozlamalarda hisob balansini $20-$1,000 oralig'ida kiriting; risk 1% dan oshmaydi. Har bir instrument uchun broker nomi/turi, tick size, round-trip xarajat, contract size, lot step/min/max va quote konvertatsiyasini kiriting.
6. Telegram test xabarini yuboring, so'ng skanerni ishga tushiring.

Telegram botni BotFather orqali yarating. Shaxsiy chatdan botga avval `/start` yuboring. Kanalga yozish uchun botga post yuborish huquqi bering va kanal chat ID sini sozlang. Test xabari savdo signali emas.

Ishlab chiqarish ko'rinishi: `npm run build` dan so'ng `node server.mjs` buyrug'i `dist/` interfeysini va API ni `http://127.0.0.1:8787` da birga xizmat qiladi.

## Ma'lumot va skan jadvali

- BTC/USDT shamlar: Binance Spot `BTCUSDT` public klines API. Bu brokerning futures/CFD narxi emas.
- XAU/USD shamlar: Twelve Data `XAU/USD` time_series API; API rejasi va kvotasi yetarli bo'lishi kerak.
- D1, H4, H1 va M15 bo'yicha 300 tagacha yopilgan sham olinadi. Har 15 daqiqada, dushanba-juma UTC oralig'ida tekshiriladi. M15 ma'lumoti 20 daqiqadan eski bo'lsa signal bekor qilinadi; dam olish kunlari skan to'xtaydi.
- Narxlar ma'lumot provayderidan olinadi; broker kotirovkasi, spred va ijro bilan farq qilishi mumkin. Telegram xabari oxirgi yopilgan M15 close va vaqt zonasini ko'rsatadi.
- Avtomatik yangilik manbasi yo'q; fundamental holat tasdiqlanmagan deb ko'rsatiladi. Volume mustaqil signal sifatida ishlatilmaydi.

## Risk va signal filtrlari

Balans faqat $20-$1,000 oralig'ida qabul qilinadi. Broker/birja nomi, instrument turi va kontrakt parametrlari to'liq bo'lishi kerak. Default risk 0.5%, server tomonda 1% yuqori chegara bor. Entry, SL va TP strukturadan olinadi; balans ularning narxini o'zgartirmaydi. Balans va risk foizi faqat risk budjeti hamda broker kontrakt parametrlari to'liq bo'lgandagina lotni hisoblaydi.

BUY/SELL uchun D1/H4/H1 bias mosligi, H4 premium/discount va H1 swing/FVG joylashuvi, yopilgan M15 BOS triggeri, strukturaviy stop, ma'lum round-trip xarajat va sof R:R kamida 1:2 bo'lishi shart. Broker maydonlari, shamlar, vaqt yoki xarajat tekshirilmasa BUY/SELL yuborilmaydi. WAIT yoki NO TRADE holatida Entry/SL/TP berilmaydi. Ochiq pozitsiyalar va portfel korrelyatsiyasi brokerga ulanmagani uchun hisobga olinmaydi. Sifat yorlig'i yutuq ehtimoli emas.

## 24/5 ishlashi va xavfsizlik

Brauzer yopilganda server ishlashda davom etadi, lekin kompyuter/host o'chsa skaner ham to'xtaydi. Uzluksiz 24/5 uchun doimiy ishlaydigan VPS yoki xizmat va process supervisor kerak. Sozlamalar lokal `data/runtime-config.json` faylida tokenlarsiz saqlanadi. Bir marta dashboardda ishga tushirgandan so'ng `.env` ichida `AUTO_START=true` qilsangiz, server qayta ishga tushganda faol skaner tiklanadi; dashboarddagi Stop auto-resume holatini o'chiradi. Default `HOST=127.0.0.1`; bu serverni internetga ochmaydi. Public hostingda autentifikatsiya, HTTPS va firewall/proxy sozlamasiz portni ochmang.

API kalitlari `.env` ichida qoladi; dashboard ularni qaytarmaydi. Telegram bot tokenidan boshqa savdo API kalitlari umuman ishlatilmaydi.