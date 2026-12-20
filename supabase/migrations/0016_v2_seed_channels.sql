-- 0016 (v2): İki başlangıç kanalı. Ad, talimat ve sayılar Ayarlar'dan değiştirilebilir.
insert into channels (slug, name, niche, audience, tone, target_length_min, banned_topics, preferred_sources, settings)
values
(
  'dini', 'Dini Kanal', 'İslami içerik: hadisler, ayetler, dualar, kutsal mekânlar, peygamber ve sahabe kıssaları',
  'Türkiye''deki Müslüman izleyiciler, 18-65 yaş; telefonda kısa ve huzur veren içerik arayanlar',
  'Sakin, saygılı, sıcak. Vaaz vermez, anlatır. Korkutma, abartı ve kesin hüküm yok.',
  10,
  array[
    'mezhep ve tarikat tartışması', 'tekfir', 'siyasi parti ve siyasetçiler', 'diğer dinleri ya da inananları aşağılama',
    'kaynaksız ya da uydurma (mevzu) hadis', 'peygamberlerin ve sahabenin görsel tasviri',
    'kişiye özel helal-haram fetvası', 'kıyamet için tarih vermek', 'mucize şifa / tedavi iddiası'
  ],
  array['kuran.diyanet.gov.tr', 'hadislerleislam.diyanet.gov.tr', 'diyanet.gov.tr', 'islamansiklopedisi.org.tr', 'sunnah.com'],
  jsonb_build_object(
    'autopilot', true,
    'evergreen', true,
    'search_recency', 'any',
    'daily_videos', 1,
    'daily_topics', 4,
    'daily_shorts', 10,
    'long_video', 'manual',
    'shorts_per_video', 1,
    'religious', true,
    'guidance', 'Hedef çok izlenme ve YouTube İş Ortağı Programı. Her hadis ve ayet kaynağıyla (kitap ve numara / sure ve ayet) verilir; zayıf ya da uydurma rivayet kullanılmaz. Ayet meali Diyanet mealine sadık kalır. Peygamberler ve sahabe asla insan figürüyle gösterilmez. Cuma günleri ve kandillerde o güne özel içerik öne alınır.',
    'short_series', jsonb_build_array(
      jsonb_build_object('key', 'hadis', 'label', 'Günün hadisi', 'weight', 3, 'brief', 'Sahih bir hadis, kaynağı (Buhârî/Müslim vb. ve numara) ve iki cümlelik sade açıklaması'),
      jsonb_build_object('key', 'ayet', 'label', 'Ayet ve meali', 'weight', 2, 'brief', 'Bir ayetin Diyanet meali, sure ve ayet numarası, kısa bağlamı'),
      jsonb_build_object('key', 'dua', 'label', 'Kısa dua', 'weight', 2, 'brief', 'Kaynağı belli bir dua (Kur''an ya da sahih hadis), anlamı ve ne zaman okunduğu'),
      jsonb_build_object('key', 'esma', 'label', 'Esmâ-i Hüsnâ', 'weight', 1, 'brief', 'Allah''ın bir ismi, anlamı ve geçtiği ayet'),
      jsonb_build_object('key', 'mekan', 'label', 'Kutsal mekânlar', 'weight', 2, 'brief', 'Kâbe, Mescid-i Nebevî, Mescid-i Aksâ ya da tarihi camiler hakkında az bilinen doğru bir bilgi'),
      jsonb_build_object('key', 'kissa', 'label', 'Kıssadan hisse', 'weight', 2, 'brief', 'Kur''an''daki bir peygamber kıssası ya da sahih kaynaklı sahabe hayatından tek bir an')
    ),
    'trend_queries', jsonb_build_object(
      'long', jsonb_build_array('peygamber kıssaları', 'sahabe hayatı', 'kabir hayatı', 'kıyamet alametleri hadis', 'esmaül hüsna anlamı', 'cennet ehli özellikleri'),
      'short', jsonb_build_array('cuma mesajı', 'hadis-i şerif', 'kabe', 'günün duası', 'ayet meali', 'esmaül hüsna')
    )
  )
),
(
  'tarih', 'Gizemli Tarih', 'Tarihin gizemli olayları, çözülmemiş sırlar, kayıp şehirler ve az bilinen gerçekler',
  'Merak eden genel izleyici, 16-50 yaş',
  'Merak uyandıran, sakin ama gerilimli anlatıcı. Spekülasyonu açıkça spekülasyon diye söyler.',
  10,
  array['komplo teorisini gerçek gibi sunmak', 'güncel siyaset', 'trajedi ve şiddet sömürüsü', 'sahte arkeoloji'],
  array['britannica.com', 'nationalgeographic.com', 'smithsonianmag.com', 'worldhistory.org', 'islamansiklopedisi.org.tr'],
  jsonb_build_object(
    'autopilot', true,
    'evergreen', true,
    'search_recency', 'any',
    'daily_videos', 1,
    'daily_topics', 4,
    'daily_shorts', 10,
    'long_video', 'manual',
    'shorts_per_video', 1,
    'guidance', 'Hedef çok izlenme ve YouTube İş Ortağı Programı. Her bölüm bir merak boşluğuyla biter. Kanıt ile tahmin ayrılır; kanıtı olmayan iddia "bir teoriye göre" diye verilir. Türk ve Osmanlı tarihinden gizemler düzenli yer alır.',
    'short_series', jsonb_build_array(
      jsonb_build_object('key', 'gizem', 'label', 'Çözülmemiş gizem', 'weight', 3, 'brief', 'Hâlâ çözülemeyen tek bir olay: ne oldu, neden açıklanamıyor'),
      jsonb_build_object('key', 'tarihte-bugun', 'label', 'Tarihte bugün', 'weight', 2, 'brief', 'Yayın gününün tarihinde yaşanmış ilginç bir olay (gün ve ay birebir tutmalı)'),
      jsonb_build_object('key', 'bilinmeyen', 'label', 'Az bilinen gerçek', 'weight', 2, 'brief', 'Okulda anlatılmayan, kaynaklı ve şaşırtıcı bir tarih bilgisi'),
      jsonb_build_object('key', 'kayip', 'label', 'Kayıp şehirler ve hazineler', 'weight', 1, 'brief', 'Kaybolmuş bir yer, eser ya da hazine ve bugünkü durumu'),
      jsonb_build_object('key', 'osmanli', 'label', 'Osmanlı''dan', 'weight', 2, 'brief', 'Osmanlı ya da Selçuklu tarihinden kaynaklı, ilginç tek bir anekdot')
    ),
    'trend_queries', jsonb_build_object(
      'long', jsonb_build_array('tarihin çözülemeyen gizemleri', 'kayıp şehir', 'osmanlı sırları', 'antik uygarlık gizemi', 'tarihteki esrarengiz olaylar'),
      'short', jsonb_build_array('tarihte bugün', 'çözülemeyen gizem', 'ilginç tarih bilgileri', 'osmanlı ilginç bilgiler', 'antik mısır gizemi')
    )
  )
)
on conflict (slug) do nothing;
