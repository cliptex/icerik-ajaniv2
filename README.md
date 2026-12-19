# İçerik Ajanı v2

Shorts ağırlıklı YouTube içerik hattı. Başlangıçta 2 kanal (Ayarlar'dan kanal hakkı yükseltilir):

- **Dini Kanal** — her gün bağımsız shortlar (günün hadisi, ayet ve meali, dua, Esmâ-i Hüsnâ, kutsal mekânlar, kıssa),
  Cuma ve kandil günlerinde o güne özel short; uzun videolar YouTube'da en çok izlenen dini videoların analizine göre seçilir.
  Her hadis/ayet kaynağıyla (kitap-numara / sure-ayet) verilir ve yayın öncesi kaynaklarla doğrulanır; geçemeyen elenir.
- **Gizemli Tarih** — çözülmemiş gizemler, tarihte bugün, az bilinen gerçekler, kayıp şehirler, Osmanlı'dan anekdotlar.

Yeni parçalar: `/shorts` sayfası, trend analisti (YouTube Data API), short seri yazarı, short denetçisi, dini takvim.
Kurulum: yeni Supabase projesi → `supabase/migrations/` sırayla → Vercel'de yeni proje (env: `.env.example`) →
`0008` içindeki cron adresi Vercel alan adıyla aynı olmalı.

---

# İçerik Ajanı Paneli (v1 notları)

Next.js 14 (App Router) + Supabase + Claude (web_search) + GitHub Actions (ffmpeg render) + YouTube Data API.

```
Günlük cron / "Konu araştır"  →  research ajanı → topics (pending)
Onayla / Reddet               →  approved / rejected
Doğrula                       →  verify ajanı → claims → verified
Senaryo yaz                   →  script ajanı → scripts → scripted
── Çalışma alanı (/scripts/[id]) ──
1 Görsel plan                 →  visuals ajanı (Pexels arama terimleri, ekran yazıları)
2 Ses                         →  Ses profilinden SENİN SESİNLE otomatik seslendirme (Chatterbox, worker'da)
                                 ya da tarayıcıdan bölüm bölüm kendi kaydın
3 SEO                         →  seo ajanı (başlıklar, açıklama, etiketler, bölümler, kapak yazısı)
4 Shorts                      →  shorts ajanı → kayıt → dikey video
5 Risk                        →  risk ajanı (reklam uygunluğu, iftira, telif, doğruluk) — "high" yayını engeller
6 Video oluştur               →  render_jobs → GitHub Actions worker (ffmpeg) → mp4 + kapak
   Yayın kuyruğu              →  manuel yükleme (kopyala/indir) ya da audit sonrası otomatik YouTube yükleme
```

## Altyapı

| Parça | Nerede |
|---|---|
| Veritabanı + dosyalar | Supabase `icerik-ajaniv2` (yeni proje), bucket `media` (private) |
| Panel + ajan API'leri | Vercel (repo'ya push → otomatik deploy) |
| Günlük araştırma | Vercel Cron `/api/cron/daily` (07:47 TR) |
| Video render + YouTube yükleme | `.github/workflows/worker.yml` (30 dk'da bir veya panelden anında) |
| Promptlar | `prompts/<ajan>.md` — kanal ayarları DB'den `{{channel.*}}` ile gelir |

## Ortam değişkenleri
Tam liste ve açıklamalar: `.env.example`.

## Yapay zekâ sağlayıcıları
Zincir: `LLM_PROVIDER` (varsa) → Anthropic → Gemini (3.5-flash → 3.1-flash-lite) → Groq (gpt-oss-120b).
Biri yoğun/hatalıysa ya da bozuk JSON dönerse sıradaki denenir. Web araması Tavily ile (fonksiyon çağrısı).

## Ses klonu
Ayarlar → Ses profili: 3 kısa metin okunur → `app_settings.voice_profile`. Worker `voice` işinde
`worker/tts.py` (Chatterbox Multilingual, MIT lisans, Türkçe) ile eksik bölümleri ve shorts'ları seslendirir.
Kendi sesini klonlayıp seslendirme YouTube'da beyan gerektirmez; kanal ayarında `synthetic_disclosure=true` ile yine de beyan edilebilir.

## Bilinen sınırlar
- **GitHub Actions dakikaları:** özel (private) repoda ayda 2.000 dk ücretsiz. Seslendirme CPU'da çalıştığı için video başına 20–60 dk sürebilir; repo herkese açık (public) yapılırsa dakika sınırı kalkar (repoda gizli anahtar yok).
- **Supabase Free dosya limiti 50 MB.** Worker bitrate'i buna göre ayarlar (`MAX_UPLOAD_MB=48`); uzun videolar 720p'ye düşebilir. Pro'ya geçince `MAX_UPLOAD_MB` değişkenini yükseltin.
- **YouTube API denetimi:** Denetlenmemiş Google projelerinden yüklenen videolar kalıcı olarak "özel" kilitlenir. Denetim onaylanana kadar `YOUTUBE_UPLOAD_ENABLED=false` kalsın; panel videoyu indirip başlık/açıklama/etiketleri kopyalamanı sağlar.
- **Kota:** Günlük 10.000 birim, video yükleme 1.600 birim → günde ~6 yükleme.
- **Altyazı zamanlaması** kelime sayısına göre orantılı dağıtılır (forced alignment yok); kısa bölümlerde iyi, uzun bölümlerde hafif kayabilir.
- **Para kazanma:** YouTube "inauthentic content" politikası şablon/seri üretim içeriği reklamdan çıkarır. Kendi sesin, kendi yorumun ve konu onayı bu yüzden zorunlu adımlar.

## Geliştirme

```bash
npm install && cp .env.example .env.local && npm run dev
# worker'ı yerelde denemek: (cd worker && npm i) && node worker/render.mjs
```

Migration'lar: `supabase/migrations/`.
