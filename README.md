# KINGTEAM Workers

Bu depo, KINGTEAM sitesinin mevcut HTML arayüzünü ve Steam OpenID oturum Worker'ını içerir.

## GitHub'a yükleme
ZIP'i bilgisayarında aç. İçindeki `kingteam-workers` klasörünün içeriğini yeni GitHub deposunun köküne yükle:
- `wrangler.jsonc`
- `package.json`
- `public/index.html`
- `src/index.js`

## Cloudflare ayarları
1. Cloudflare Workers & Pages projesinde bu GitHub deposunu bağla.
2. Worker için KV namespace oluştur ve binding adını `SESSIONS` yap.
3. `STEAM_API_KEY` değerini Worker Variables and Secrets bölümüne Secret olarak ekle. Anahtarı GitHub'a veya sohbete yazma.
4. `public` klasöründeki `index.html` dosyası statik site olarak sunulur.

## Görsel dosyaları
HTML, `rust-base-background.png` ve `rust-logo.webp` dosyalarını bekliyor. Bunlar elinde varsa `public/` klasörüne aynı adlarla ekle. Bu görseller olmadan sayfa açılır, ancak ilgili görsel alanları eksik görünebilir.

## Önemli
KV namespace binding'i (`SESSIONS`) Cloudflare panelinde oluşturulup bağlanmadan Steam oturumları çalışmaz. Önce dosyaları yükleyip Worker'ı deploy et; ardından KV ve `STEAM_API_KEY` ayarlarını tamamla.
